//! Animation uses the scene's room lock and an independent revision history.
//! Each revision stores a patch against its first parent. A merge has two parents.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, Instant},
};

pub const LAST: u32 = 10000;
const TTL: u64 = 12000;
const MAIN: &str = "main";
type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Pose {
    position: [f64; 3],
    rotation: [f64; 3],
    scale: [f64; 3],
}
impl Pose {
    fn valid(&self) -> bool {
        self.position
            .iter()
            .chain(&self.rotation)
            .all(|x| x.abs() <= 10000.)
            && self.scale.iter().all(|x| (0.001..=1000.).contains(x))
    }
}
type Keys = BTreeMap<String, Pose>;
type Patch = BTreeMap<String, Option<Pose>>;
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Revision {
    pub rev: u64,
    branch: String,
    parent: u64,
    merge: u64,
    author: String,
    label: String,
    time: u64,
    changes: Patch,
}
impl Revision {
    fn summary(&self) -> Value {
        json!({"rev":self.rev,"branch":self.branch,"parent":self.parent,"merge":self.merge,
        "author":self.author,"label":self.label,"time":self.time,"count":self.changes.len()})
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Range {
    target: String,
    bone: String,
    start: u32,
    end: u32,
}
fn valid_track(target: &str, bone: &str) -> bool {
    (1..=64).contains(&target.len())
        && target
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && bone.len() <= 63
        && !bone.contains('|')
        && !bone.chars().any(char::is_control)
}
impl Range {
    fn valid(&self) -> bool {
        valid_track(&self.target, &self.bone)
            && self.start > 0
            && self.start <= self.end
            && self.end <= LAST
    }
    fn key(s: &str) -> Result<Self> {
        let mut parts = s.split('|');
        let target = parts.next().unwrap_or_default();
        let bone = parts.next().unwrap_or_default();
        let frame = parts
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or_default();
        let r = Self {
            target: target.into(),
            bone: bone.into(),
            start: frame,
            end: frame,
        };
        if !r.valid() || bone == "*" || format!("{target}|{bone}|{frame}") != s {
            return Err("Invalid keyframe address".into());
        }
        Ok(r)
    }
    fn overlaps(&self, other: &Self) -> bool {
        self.target == other.target
            && (self.bone == other.bone || self.bone == "*" || other.bone == "*")
            && self.start <= other.end
            && other.start <= self.end
    }
}
struct Lock {
    branch: String,
    range: Range,
    owner: String,
    name: String,
    expires: Instant,
}
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Command {
    pub op: String,
    pub id: String,
    branch: String,
    base: Option<u64>,
    source: String,
    revision: Option<u64>,
    changes: Patch,
    range: Option<Range>,
    frame: u32,
    playing: bool,
    end: u32,
    resolve: String,
    label: String,
}
pub enum Response {
    Direct(Value),
    Broadcast(Value),
    Save(Revision),
}
pub struct Timeline {
    log: Vec<Revision>,
    heads: BTreeMap<String, u64>,
    tracks: BTreeMap<String, Keys>,
    locks: Vec<Lock>,
    frame: u32,
    end: u32,
    playing: bool,
    since: Instant,
}
fn apply(keys: &mut Keys, patch: &Patch) {
    for (k, v) in patch {
        if let Some(p) = v {
            keys.insert(k.clone(), p.clone());
        } else {
            keys.remove(k);
        }
    }
}
fn diff(old: &Keys, new: &Keys) -> Patch {
    old.keys()
        .chain(new.keys())
        .filter(|k| old.get(*k) != new.get(*k))
        .map(|k| (k.clone(), new.get(k).cloned()))
        .collect()
}
impl Timeline {
    pub fn new(log: Vec<Revision>) -> Result<Self> {
        let mut s = Self {
            log: vec![],
            heads: BTreeMap::from([(MAIN.to_string(), 0)]),
            tracks: BTreeMap::from([(MAIN.to_string(), Keys::new())]),
            locks: vec![],
            frame: 1,
            end: 250,
            playing: false,
            since: Instant::now(),
        };
        for r in log {
            if r.rev != s.log.len() as u64 + 1
                || r.parent >= r.rev
                || r.merge >= r.rev
                || s.heads.get(&r.branch).is_some_and(|h| *h != r.parent)
            {
                return Err("Corrupt animation history".into());
            }
            s.insert(r);
        }
        // Reopen long takes with their last key in the playback range.
        s.end = s.end.max(
            s.tracks
                .values()
                .flat_map(|keys| keys.keys())
                .filter_map(|key| Range::key(key).ok())
                .map(|r| r.end)
                .max()
                .unwrap_or(1),
        );
        Ok(s)
    }
    pub fn deletion_blocked(&self, id: &str, session: &str) -> bool {
        self.locks
            .iter()
            .any(|l| l.owner != session && l.range.target == id && l.expires > Instant::now())
    }
    fn at(&self, mut n: u64) -> Keys {
        let mut path = vec![];
        while n != 0 {
            let r = &self.log[n as usize - 1];
            path.push(r);
            n = r.parent;
        }
        let mut keys = Keys::new();
        for r in path.into_iter().rev() {
            apply(&mut keys, &r.changes);
        }
        keys
    }
    fn insert(&mut self, r: Revision) {
        if !self.heads.contains_key(&r.branch) {
            self.tracks.insert(r.branch.clone(), self.at(r.parent));
        }
        self.heads.insert(r.branch.clone(), r.rev);
        apply(self.tracks.get_mut(&r.branch).unwrap(), &r.changes);
        self.log.push(r);
    }
    pub fn accepted(&mut self, r: Revision) -> Value {
        let event = json!({"op":"revision","entry":r.summary(),"changes":r.changes});
        self.insert(r);
        event
    }
    fn ancestors(&self, rev: u64) -> BTreeSet<u64> {
        let mut ids = BTreeSet::new();
        let mut todo = vec![rev];
        while let Some(n) = todo.pop() {
            if ids.insert(n) && n > 0 {
                let r = &self.log[n as usize - 1];
                todo.extend([r.parent, r.merge]);
            }
        }
        ids
    }
    fn common_base(&self, a: u64, b: u64) -> Result<u64> {
        let left = self.ancestors(a);
        let right = self.ancestors(b);
        let common = left.intersection(&right).copied().collect::<BTreeSet<_>>();
        let rev = *common.last().unwrap();
        if !common.is_subset(&self.ancestors(rev)) {
            return Err(
                "Multiple merge bases. Fork one version and resolve the changes there.".into(),
            );
        }
        Ok(rev)
    }
    fn locks(&self) -> Value {
        json!({"op":"locks","locks":self.locks.iter().filter(|l|l.expires>Instant::now()).map(|l|
          json!({"owner":l.owner,"name":l.name,"branch":l.branch,"range":l.range,"ttl":l.expires.saturating_duration_since(Instant::now()).as_millis()})).collect::<Vec<_>>()})
    }
    pub fn release(&mut self, session: &str) -> Option<Value> {
        let len = self.locks.len();
        self.locks
            .retain(|l| l.owner != session && l.expires > Instant::now());
        (len != self.locks.len()).then(|| self.locks())
    }
    fn check_range(&self, branch: &str, range: &Range, session: &str) -> Result<()> {
        for l in &self.locks {
            if l.branch == branch
                && l.owner != session
                && l.expires > Instant::now()
                && range.overlaps(&l.range)
            {
                return Err(format!(
                    "{} locked {} · {} · frames {}–{}",
                    l.name, l.range.target, l.range.bone, l.range.start, l.range.end
                ));
            }
        }
        Ok(())
    }
    fn clock(&self) -> Value {
        let frame = if self.playing {
            1 + ((self.frame as u128 - 1 + self.since.elapsed().as_millis() * 24 / 1000)
                % self.end as u128) as u32
        } else {
            self.frame
        };
        json!({"op":"clock","frame":frame,"end":self.end,"playing":self.playing})
    }
    fn history(&self, before: u64) -> Vec<Value> {
        self.log
            .iter()
            .rev()
            .filter(|r| r.rev < before)
            .take(50)
            .map(Revision::summary)
            .collect()
    }
    pub fn command(
        &mut self,
        c: Command,
        session: &str,
        author: &str,
        time: u64,
    ) -> Result<Response> {
        use Response::*;
        let branch = &c.branch;
        if c.op == "sync" {
            return Ok(Direct(
                json!({"op":"sync","heads":self.heads,"tracks":self.tracks,"clock":self.clock(),"locks":self.locks()["locks"],"history":self.history(u64::MAX)}),
            ));
        }
        if c.op == "history" {
            return Ok(Direct(
                json!({"op":"history","history":self.history(c.revision.unwrap_or(u64::MAX))}),
            ));
        }
        if c.op == "inspect" {
            let n = c
                .revision
                .filter(|n| *n <= self.log.len() as u64)
                .ok_or("Unknown revision")?;
            return Ok(Direct(
                json!({"op":"inspect","revision":n,"keys":self.at(n)}),
            ));
        }
        if c.op == "clock" {
            if !(1..=LAST).contains(&c.end) || !(1..=c.end).contains(&c.frame) {
                return Err("Choose a frame from 1 through the end frame".into());
            }
            self.frame = c.frame;
            self.playing = c.playing;
            self.end = c.end;
            self.since = Instant::now();
            return Ok(Broadcast(self.clock()));
        }
        if c.op == "release" {
            self.release(session);
            return Ok(Broadcast(self.locks()));
        }
        let head = *self.heads.get(branch).ok_or("Unknown branch")?;
        if c.op == "lock" {
            let range = c
                .range
                .filter(Range::valid)
                .ok_or("Choose a valid object and frame range")?;
            self.check_range(branch, &range, session)?;
            self.release(session);
            self.locks.push(Lock {
                branch: branch.clone(),
                range,
                owner: session.into(),
                name: author.into(),
                expires: Instant::now() + Duration::from_millis(TTL),
            });
            return Ok(Broadcast(self.locks()));
        }
        let stale = "The animation changed. Review the latest keys and try again.";
        let base = c.base.ok_or(stale)?;
        let mut dest = branch.clone();
        let mut parent = head;
        let mut merge = 0;
        let keys = &self.tracks[branch];
        let mut changes = Patch::new();
        if c.op != "keys" && base != head {
            return Err(stale.into());
        }
        let label = match c.op.as_str() {
            "keys" => {
                if c.changes.is_empty() {
                    return Err("Select a keyframe".into());
                }
                if base != head {
                    // Let concurrent authors save disjoint keys, even after a merge.
                    let mut n = head;
                    while n != base {
                        if n == 0 {
                            return Err(stale.into());
                        }
                        let entry = &self.log[n as usize - 1];
                        if entry.changes.keys().any(|k| c.changes.contains_key(k)) {
                            return Err(stale.into());
                        }
                        n = entry.parent;
                    }
                }
                changes = c.changes;
                if changes.iter().any(|(k, v)| keys.get(k) == v.as_ref()) {
                    return Err("No change to this keyframe".into());
                }
                format!("Edited {} keyframe(s)", changes.len())
            }
            "fork" => {
                if !crate::mcp::scene_ok(&c.source)
                    || self.heads.contains_key(&c.source)
                    || self.heads.len() >= 12
                {
                    return Err("Choose a new branch name. Each scene supports 12 branches.".into());
                }
                parent = c.revision.unwrap_or(head);
                if !self.ancestors(head).contains(&parent) {
                    return Err("Choose a revision from this branch".into());
                }
                dest = c.source;
                format!("Branched from {branch} at {parent}")
            }
            "restore" => {
                let rev = c
                    .revision
                    .filter(|n| *n <= self.log.len() as u64)
                    .ok_or("Unknown revision")?;
                changes = diff(keys, &self.at(rev));
                format!("Restored revision {rev}")
            }
            "merge" => {
                merge = *self.heads.get(&c.source).ok_or("Unknown source branch")?;
                if Some(merge) != c.revision || branch == &c.source {
                    return Err(stale.into());
                }
                let common = self.common_base(head, merge)?;
                if common == merge {
                    return Err("This branch is already merged".into());
                }
                let old = self.at(common);
                let incoming = &self.tracks[&c.source];
                let mut conflicts = vec![];
                for (k, v) in diff(&old, incoming) {
                    if keys.get(&k) == v.as_ref() {
                        continue;
                    }
                    if keys.get(&k) != old.get(&k) {
                        match c.resolve.as_str() {
                            "ours" => continue,
                            "theirs" => {}
                            _ => {
                                conflicts.push(k);
                                continue;
                            }
                        }
                    }
                    changes.insert(k, v);
                }
                if !conflicts.is_empty() {
                    return Ok(Direct(
                        json!({"op":"conflicts","keys":conflicts,"source":c.source,"revision":merge,"base":head,"branch":branch}),
                    ));
                }
                format!("Merged {} at {merge}", c.source)
            }
            "mark" if !c.label.trim().is_empty() && c.label.len() <= 100 => c.label,
            _ => return Err("Unknown animation command or invalid label".into()),
        };
        for (k, value) in &changes {
            self.check_range(&dest, &Range::key(k)?, session)?;
            if value.as_ref().is_some_and(|v| !v.valid()) {
                return Err("Invalid position, rotation or scale".into());
            }
        }
        let mut next = if dest == *branch {
            keys.clone()
        } else {
            self.at(parent)
        };
        apply(&mut next, &changes);
        if next.len() > 1024
            || self
                .tracks
                .iter()
                .filter(|(k, _)| **k != dest)
                .map(|(_, t)| t.len())
                .sum::<usize>()
                + next.len()
                > 4096
        {
            return Err("Limit of 1,024 keys per branch and 4,096 per scene".into());
        }
        Ok(Save(Revision {
            rev: self.log.len() as u64 + 1,
            branch: dest,
            parent,
            merge,
            author: author.into(),
            label,
            time,
            changes,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn step(s: &mut Timeline, command: Value) -> Result<Value> {
        match s.command(serde_json::from_value(command).unwrap(), "a", "Ada", 0)? {
            Response::Save(r) => Ok(s.accepted(r)),
            Response::Broadcast(v) | Response::Direct(v) => Ok(v),
        }
    }
    fn key(branch: &str, base: u64, x: f64) -> Value {
        json!({"op":"keys","branch":branch,"base":base,"changes":{"mesh|arm|3":{"position":[x,0,0],"scale":[1,1,1],"rotation":[0,0,0]}}})
    }
    #[test]
    fn merge_preserves_both_parents_and_checks_conflicts_again() {
        let mut s = Timeline::new(vec![]).unwrap();
        step(&mut s, key("main", 0, 1.)).unwrap();
        step(
            &mut s,
            json!({"op":"fork","branch":"main","base":1,"source":"walk"}),
        )
        .unwrap();
        step(&mut s, key("main", 1, 2.)).unwrap();
        step(&mut s, key("walk", 2, 3.)).unwrap();
        let mut merge = json!({"op":"merge","branch":"main","base":3,"source":"walk","revision":4});
        assert_eq!(
            step(&mut s, merge.clone()).unwrap()["keys"],
            json!(["mesh|arm|3"])
        );
        assert_eq!(s.log.len(), 4);
        merge["resolve"] = json!("theirs");
        step(&mut s, merge.clone()).unwrap();
        assert!(step(&mut s, merge).is_err());
        let s = Timeline::new(s.log).unwrap();
        assert_eq!(s.common_base(5, 4).unwrap(), 4);
        assert_eq!(s.at(5)["mesh|arm|3"].position[0], 3.);
        assert_eq!(s.at(3)["mesh|arm|3"].position[0], 2.);
    }
    #[test]
    fn range_boundaries_and_atomic_rejection() {
        let mut s = Timeline::new(vec![]).unwrap();
        let lock = json!({"op":"lock","branch":"main","range":{"target":"mesh","bone":"arm","start":3,"end":5}});
        s.command(serde_json::from_value(lock).unwrap(), "b", "Bo", 0)
            .unwrap();
        assert!(s.deletion_blocked("mesh", "a"));
        let mut batch = key("main", 0, 1.);
        batch["changes"]["mesh|leg|1"] = batch["changes"]["mesh|arm|3"].clone();
        assert!(step(&mut s, batch.clone()).is_err());
        assert!(s.log.is_empty());
        s.locks[0].expires = Instant::now();
        assert!(!s.deletion_blocked("mesh", "a"));
        step(&mut s, batch).unwrap();
        for address in [
            "mesh|arm|03",
            "mesh|arm|0",
            "mesh|arm|10001",
            "mesh|*|4",
            "mesh||3|4",
        ] {
            assert!(Range::key(address).is_err());
        }
        assert!(step(&mut s, key("main", 1, 1e10)).is_err());
    }
}
