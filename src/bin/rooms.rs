use async_stream::try_stream;
use base64::{Engine, engine::general_purpose::STANDARD};
use design_collaboration_3d::{
    valid_room,
    wire::{
        Edit, Event, Input, Peer, Record,
        board_server::{Board, BoardServer},
        event::Kind as Out,
        input::Kind as In,
    },
};
use futures_util::Stream;
use std::{
    collections::HashMap,
    pin::Pin,
    sync::{Arc, Weak},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Mutex, broadcast};
use tonic::{Request, Response, Status, Streaming, transport::Server};
use tonic_health::ServingStatus;
use uuid::Uuid;
use yrs::{Update, updates::decoder::Decode};

use design_collaboration_3d::store::Store;

// Keep each object's last two edits, including deletions, so agents can undo.
// Keep the last revision so the next client knows where to resume.
fn compact(rows: &[Record]) -> Vec<Record> {
    let mut seen = HashMap::<String, u8>::new();
    let mut result = vec![];
    for r in rows.iter().rev() {
        let e = r.edit.as_ref().unwrap();
        if !e.update.is_empty() {
            #[derive(serde::Deserialize)]
            struct Key {
                target: String,
            }
            let Ok(key) = serde_json::from_str::<Key>(&e.update) else {
                return rows.to_vec();
            };
            let count = seen.entry(key.target).or_default();
            if *count >= 2 {
                continue;
            }
            *count += 1;
        } else if !result.is_empty() {
            continue;
        }
        result.push(r.clone());
    }
    result.reverse();
    result
}
struct Room {
    through: u64,
    guard: design_collaboration_3d::scene::Guard,
    history: Vec<Record>,
    by_id: HashMap<String, usize>,
    peers: HashMap<String, Peer>,
    live: broadcast::Sender<Out>,
    stale: bool,
}

impl Room {
    fn new(history: Vec<Record>) -> Self {
        let by_id = history
            .iter()
            .enumerate()
            .map(|(i, r)| (r.edit.as_ref().unwrap().id.clone(), i))
            .collect();
        Self {
            through: 0,
            guard: design_collaboration_3d::scene::Guard::restore(&history),
            history,
            by_id,
            peers: HashMap::new(),
            live: broadcast::channel(512).0,
            stale: false,
        }
    }

    // Serialize durable writes per room. A failed response may still mean a
    // committed insert, so force everyone to re-read the log on reconnect.
    async fn commit(
        &mut self,
        db: &Store,
        name: &str,
        edit: Edit,
        session: &str,
    ) -> Result<Option<Out>, Status> {
        if self.stale {
            return Err(Status::unavailable("reload room"));
        }
        if let Some(&index) = self.by_id.get(&edit.id) {
            return Ok(Some(Out::Record(self.history[index].clone())));
        }
        if self.through > 0
            && let Some(prior) = db
                .lookup(name, &edit.id)
                .await
                .map_err(|_| Status::unavailable("retry lookup"))?
        {
            return Ok(Some(Out::Record(prior)));
        }
        let target = if name.starts_with("nx3-") {
            match self.guard.check(&edit, session) {
                Ok(t) => t,
                Err(event) => return Ok(Some(event)),
            }
        } else {
            String::new()
        };
        let id = edit.id.clone();
        let record = Record {
            seq: self.history.last().map_or(1, |r| r.seq + 1),
            edit: Some(edit),
            time: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        };
        if let Err(err) = db.append(name, &record).await {
            eprintln!("append: {err}");
            self.stale = true;
            self.live = broadcast::channel(512).0;
            return Err(Status::unavailable("append failed"));
        }
        self.guard.record(target.clone(), &id);
        self.by_id.insert(id, self.history.len());
        self.history.push(record.clone());
        if name.starts_with("nx3-") && (target.is_empty() || record.seq % 50 == 0) {
            let seed = compact(&self.history);
            match db.checkpoint(name, &seed).await {
                Ok(()) => {
                    self.through = record.seq;
                    self.history = seed;
                    self.by_id = self
                        .history
                        .iter()
                        .enumerate()
                        .map(|(i, r)| (r.edit.as_ref().unwrap().id.clone(), i))
                        .collect();
                }
                Err(e) => eprintln!("checkpoint cache skipped, full log retained: {e}"),
            }
        }
        let _ = self.live.send(Out::Record(record));
        if !target.is_empty() && self.guard.owner(&target) == Some(session) {
            for lease in self.guard.release(session) {
                let _ = self.live.send(Out::Lease(lease));
            }
        }
        Ok(None)
    }
}

fn valid_edit(edit: &Edit) -> bool {
    if Uuid::parse_str(&edit.id).is_err()
        || edit.author.len() > 96
        || edit.label.len() > 160
        || edit.update.len() > 96 * 1024
    {
        return false;
    }
    if edit.update.is_empty() {
        return !edit.label.trim().is_empty();
    }
    STANDARD
        .decode(&edit.update)
        .is_ok_and(|data| Update::decode_v1(&data).is_ok())
}

type Shared = Arc<Mutex<Room>>;
type Slot = Mutex<Weak<Mutex<Room>>>;
struct Rooms {
    db: Store,
    slots: Mutex<HashMap<String, Arc<Slot>>>,
}

impl Rooms {
    async fn open(&self, name: &str) -> Result<Shared, Status> {
        let slot = {
            let mut slots = self.slots.lock().await;
            slots.retain(|_, s| {
                Arc::strong_count(s) > 1 || s.try_lock().map_or(true, |r| r.strong_count() > 0)
            });
            slots.entry(name.to_string()).or_default().clone()
        };
        let mut weak = slot.lock().await;
        if let Some(room) = weak.upgrade() {
            if !room.lock().await.stale {
                return Ok(room);
            }
        }
        let mut history = if name.starts_with("nx3-") {
            self.db.seed(name).await.unwrap_or_else(|e| {
                eprintln!("checkpoint fallback: {e}");
                vec![]
            })
        } else {
            vec![]
        };
        let through = history.last().map_or(0, |r| r.seq);
        let tail = self
            .db
            .load(name, through, i64::MAX as u64, false)
            .await
            .map_err(|err| {
                eprintln!("load: {err}");
                Status::unavailable("load failed")
            })?;
        history.extend(tail);
        let mut restored = Room::new(history);
        restored.through = through;
        let room = Arc::new(Mutex::new(restored));
        *weak = Arc::downgrade(&room);
        Ok(room)
    }
}

struct Member(Shared, String);
impl Member {
    async fn handle(&self, db: &Store, name: &str, frame: Input) -> Result<Option<Out>, Status> {
        match frame.kind {
            Some(In::Presence(p))
                if p.name.len() <= 96
                    && p.selection.as_ref().is_none_or(|s| s.len() <= 96)
                    && p.preview.as_ref().is_none_or(|s| s.len() <= 512)
                    && p.role.as_ref().is_none_or(|s| s == "agent" || s == "human")
                    && p.color.len() <= 16
                    && p.x.is_finite()
                    && p.y.is_finite() =>
            {
                let peer = Peer {
                    session: self.1.clone(),
                    presence: Some(p),
                };
                let mut state = self.0.lock().await;
                state.peers.insert(self.1.clone(), peer.clone());
                let _ = state.live.send(Out::Peer(peer));
                Ok(None)
            }
            Some(In::Claim(claim)) if name.starts_with("nx3-") => {
                let mut state = self.0.lock().await;
                match state.guard.claim(claim, &self.1) {
                    Ok(events) => {
                        for lease in events {
                            let _ = state.live.send(Out::Lease(lease));
                        }
                        Ok(None)
                    }
                    Err(event) => Ok(Some(event)),
                }
            }
            Some(In::Edit(edit))
                if if name.starts_with("nx3-") {
                    Uuid::parse_str(&edit.id).is_ok()
                        && edit.author.len() <= 96
                        && edit.label.len() <= 160
                        && edit.update.len() <= design_collaboration_3d::scene::MAX_CHANGE
                } else {
                    valid_edit(&edit)
                } =>
            {
                let session = self.1.clone();
                let (db, room, name) = (db.clone(), self.0.clone(), name.to_owned());
                // Finish this write even if the request goes away mid-commit.
                let direct = tokio::spawn(async move {
                    room.lock().await.commit(&db, &name, edit, &session).await
                })
                .await
                .map_err(|_| Status::internal("commit task"))??;
                // Fresh records arrive on the broadcast stream. Only the retrying
                // client needs another acknowledgement for an earlier write.
                Ok(direct)
            }
            _ => Err(Status::invalid_argument("bad frame")),
        }
    }
}
impl Drop for Member {
    fn drop(&mut self) {
        let (room, session) = (self.0.clone(), self.1.clone());
        tokio::spawn(async move {
            let mut state = room.lock().await;
            state.peers.remove(&session);
            for lease in state.guard.release(&session) {
                let _ = state.live.send(Out::Lease(lease));
            }
            let _ = state.live.send(Out::Peer(Peer {
                session,
                presence: None,
            }));
        });
    }
}

#[tonic::async_trait]
impl Board for Rooms {
    type SyncBoardStream = Pin<Box<dyn Stream<Item = Result<Event, Status>> + Send>>;
    async fn sync_board(
        &self,
        request: Request<Streaming<Input>>,
    ) -> Result<Response<Self::SyncBoardStream>, Status> {
        let mut input = request.into_inner();
        let Some(In::Join(join)) = input.message().await?.and_then(|i| i.kind) else {
            return Err(Status::invalid_argument("join first"));
        };
        if !valid_room(&join.room) {
            return Err(Status::invalid_argument("invalid room"));
        }
        let room = self.open(&join.room).await?;
        let session = Uuid::new_v4().to_string();
        let member = Member(room.clone(), session.clone());
        // Start listening for new edits before we release the room lock.
        let (mut history, through, head, peers, leases, mut tail) = {
            let state = room.lock().await;
            if state.stale {
                return Err(Status::unavailable("reconnect"));
            }
            (
                if join.replay == "compact" || (state.through == 0 && join.replay != "summary") || !join.room.starts_with("nx3-") {
                    state.history.clone()
                } else {
                    vec![]
                },
                state.through,
                state.history.last().map_or(0, |r| r.seq),
                state.peers.values().cloned().collect::<Vec<_>>(),
                state.guard.leases(),
                state.live.subscribe(),
            )
        };
        let db = self.db.clone();
        let summary = join.replay == "summary" && join.room.starts_with("nx3-");
        let sparse = join.replay == "compact";
        if summary || (!sparse && through > 0) {
            history = db.load(&join.room, 0, head, summary).await.map_err(|e| {
                eprintln!("history: {e}");
                Status::unavailable("history unavailable")
            })?;
            if history.len() as u64 != head {
                return Err(Status::unavailable("incomplete history"));
            }
        }
        let stream = try_stream! {
            let member = member;
            for record in history {
                let seed=sparse && record.seq<=through;
                yield Event { kind: Some(if seed{Out::Seed(record)}else{Out::Record(record)}) };
            }
            for peer in peers {
                yield Event { kind: Some(Out::Peer(peer)) };
            }
            for lease in leases{yield Event{kind:Some(Out::Lease(lease))};}
            yield Event { kind: Some(Out::Ready(session)) };
            if summary {return;}
            loop {
                let next = tokio::select! {
                    received = tail.recv() => received
                        .map(Some)
                        .map_err(|_| Status::unavailable("replay required")),
                    frame = input.message() => match frame {
                        Ok(None) => break,
                        Err(e) => Err(e),
                        Ok(Some(frame)) => member.handle(&db, &join.room, frame).await,
                    }
                };
                if let Some(kind) = next? {
                    yield Event { kind: Some(kind) };
                }
            }
        };
        Ok(Response::new(Box::pin(stream)))
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db = Store::new();
    while let Err(err) = db.init().await {
        eprintln!("waiting for SurrealDB: {err}");
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    let (reporter, health) = tonic_health::server::health_reporter();
    let probe = db.clone();
    tokio::spawn(async move {
        loop {
            let status = if probe.ping().await {
                ServingStatus::Serving
            } else {
                ServingStatus::NotServing
            };
            reporter.set_service_status("", status).await;
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
    println!("3D-Design-Collaboration rooms listening on :50051");
    Server::builder()
        .add_service(health)
        .add_service(BoardServer::new(Rooms {
            db,
            slots: Mutex::new(HashMap::new()),
        }))
        .serve_with_shutdown(
            "0.0.0.0:50051".parse()?,
            design_collaboration_3d::shutdown(),
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_payloads_and_named_snapshots() {
        let mut edit = Edit {
            id: Uuid::new_v4().to_string(),
            ..Default::default()
        };
        assert!(!valid_edit(&edit));
        edit.label = "Draft".into();
        assert!(valid_edit(&edit));
        edit.update = "AA==".into();
        assert!(!valid_edit(&edit));
        edit.update = STANDARD.encode([0, 0]);
        assert!(valid_edit(&edit));
        edit.update = "A".repeat(100_000);
        assert!(!valid_edit(&edit));
    }
    #[tokio::test]
    async fn subscribe_then_append_has_no_gap() {
        let room = Room::new(vec![]);
        let mut tail = room.live.subscribe();
        room.live.send(Out::Ready("first".into())).unwrap();
        assert!(matches!(tail.recv().await, Ok(Out::Ready(_))));
    }
}