use super::{Destination, Result};
use crate::wire::{
    Event, Input, Join, board_client::BoardClient, event::Kind as Out, input::Kind as In,
};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, tungstenite::Message};

enum Transport {
    Ws(Box<WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>>),
    Grpc(mpsc::Sender<Input>, Box<tonic::Streaming<Event>>),
}
pub(super) struct Link {
    transport: Transport,
    failed: bool,
}
const LOST: &str = "Connection lost. Read the scene before retrying.";

impl Link {
    pub(super) async fn open(dest: &Destination, room: &str) -> Result<Self> {
        let transport = match dest {
            Destination::Socket(url) => {
                let (socket, _) = tokio_tungstenite::connect_async(url.as_str())
                    .await
                    .map_err(|e| format!("WebSocket unavailable: {e}"))?;
                Transport::Ws(Box::new(socket))
            }
            Destination::Rooms(channel) => {
                let (tx, rx) = mpsc::channel(8);
                tx.send(Input {
                    kind: Some(In::Join(Join {
                        room: format!("nx3-{room}"),
                        replay: "compact".into(),
                    })),
                })
                .await
                .map_err(|_| LOST)?;
                let stream = BoardClient::new(channel.clone())
                    .sync_board(ReceiverStream::new(rx))
                    .await
                    .map_err(|_| "Room service unavailable")?
                    .into_inner();
                Transport::Grpc(tx, Box::new(stream))
            }
        };
        Ok(Self {
            transport,
            failed: false,
        })
    }
    pub(super) fn failed(&self) -> bool {
        self.failed
    }
    pub(super) async fn send(&mut self, kind: In) -> Result<()> {
        let sent = match &mut self.transport {
            Transport::Ws(ws) => ws
                .send(Message::Text(serde_json::to_string(&kind).unwrap().into()))
                .await
                .is_ok(),
            Transport::Grpc(tx, _) => tx.send(Input { kind: Some(kind) }).await.is_ok(),
        };
        self.failed = !sent;
        sent.then_some(()).ok_or_else(|| LOST.into())
    }
    pub(super) async fn receive(&mut self) -> Result<Out> {
        let result = match &mut self.transport {
            Transport::Ws(ws) => loop {
                match ws.next().await {
                    Some(Ok(Message::Text(s))) => break serde_json::from_str(&s).ok(),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break None,
                }
            },
            Transport::Grpc(_, rx) => rx.message().await.ok().flatten().and_then(|e| e.kind),
        };
        self.failed = result.is_none();
        result.ok_or_else(|| LOST.into())
    }
}
