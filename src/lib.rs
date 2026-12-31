pub mod wire {
    tonic::include_proto!("nexus.v1");
}

pub mod mcp;
pub mod motion;
pub mod scene;
pub mod store;

// PID 1 in a container must handle SIGTERM. Stop accepting new connections,
// then bound the drain because a WebSocket or RPC could otherwise live forever.
pub async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("register SIGTERM");
        tokio::select! {
            _ = term.recv() => {},
            _ = tokio::signal::ctrl_c() => {},
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_secs(6)).await;
        std::process::exit(0);
    });
}

pub fn valid_room(room: &str) -> bool {
    (1..=48).contains(&room.len())
        && room
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[test]
fn room_names_are_url_safe() {
    assert!(valid_room("design-20"));
    for room in ["", "../", "other room", "HELLO", &"x".repeat(49)] {
        assert!(!valid_room(room));
    }
}