use axum::{
    Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderValue, StatusCode, header::CACHE_CONTROL},
    response::IntoResponse,
    routing::get,
};
use design_collaboration_3d::{
    valid_room,
    wire::{Input, Join, board_client::BoardClient, input::Kind},
};
use futures_util::{SinkExt, StreamExt};
use std::{env, time::Duration};
use tokio::{net::TcpListener, sync::mpsc};
use tokio_stream::wrappers::ReceiverStream;
use tonic::transport::{Channel, Endpoint};
use tonic_health::pb::{HealthCheckRequest, health_client::HealthClient};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let channel =
        Endpoint::from_shared(env::var("ROOMS_URL").unwrap_or("http://localhost:50051".into()))?
            .connect_timeout(Duration::from_secs(4))
            .connect_lazy();
    let app = Router::new()
        .merge(design_collaboration_3d::mcp::http::routes()?)
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(ready))
        .route(
            "/api/blend",
            axum::routing::post(blend)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/python",
            axum::routing::post(script).layer(axum::extract::DefaultBodyLimit::max(1024 * 1024)),
        )
        .route(
            "/api/render",
            axum::routing::post(render)
                .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/api/render/{id}", get(render_status))
        .route("/api/render/{id}/{frame}", get(render_frame))
        .route("/ws/{room}", get(upgrade))
        .fallback_service(ServeDir::new("public"))
        .layer(axum::middleware::from_fn(isolate_blender))
        .layer(SetResponseHeaderLayer::if_not_present(
            CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .with_state(channel);
    println!("3D-Design-Collaboration gateway listening on :8080");
    axum::serve(TcpListener::bind("0.0.0.0:8080").await?, app)
        .with_graceful_shutdown(design_collaboration_3d::shutdown())
        .await?;
    Ok(())
}

// The Blender port starts WebAssembly workers backed by SharedArrayBuffer.
// Scope isolation to that workspace. GPUI runs single-threaded at the root.
async fn isolate_blender(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let isolate = request.uri().path().starts_with("/native/");
    let mut response = next.run(request).await;
    if isolate {
        let headers = response.headers_mut();
        headers.insert(
            "cross-origin-opener-policy",
            HeaderValue::from_static("same-origin"),
        );
        headers.insert(
            "cross-origin-embedder-policy",
            HeaderValue::from_static("require-corp"),
        );
    }
    response
}

// The input is a bounded data-only triangle list. No scripts, filesystem
// names, URLs or Blender commands are supplied by the caller.
async fn blend(headers: axum::http::HeaderMap, body: axum::body::Bytes) -> impl IntoResponse {
    use tokio::{fs, io::AsyncWriteExt, process::Command, sync::Semaphore};
    static SLOTS: Semaphore = Semaphore::const_new(1);
    if headers.get("content-type").and_then(|v| v.to_str().ok()) != Some("application/json") {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let Ok(permit) = SLOTS.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    // Own cleanup independently of the HTTP connection lifetime.
    let task = tokio::spawn(async move {
        let _permit = permit;
        let folder = std::env::temp_dir().join(format!("studio-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).await.ok()?;
        let file = folder.join("scene.blend");
        let job = async {
            let mut child = Command::new("blender")
                .args([
                    "-b",
                    "--factory-startup",
                    "--disable-autoexec",
                    "-t",
                    "2",
                    "--python-exit-code",
                    "1",
                    "--python",
                    "/app/export_blend.py",
                    "--",
                ])
                .arg(&file)
                .env("HOME", &folder)
                .kill_on_drop(true)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .spawn()
                .ok()?;
            let mut input = child.stdin.take()?;
            input.write_all(&body).await.ok()?;
            drop(input);
            if !child.wait().await.ok()?.success() {
                return None;
            }
            fs::read(&file).await.ok()
        };
        let result = tokio::time::timeout(Duration::from_secs(45), job)
            .await
            .ok()
            .flatten();
        let _ = fs::remove_dir_all(&folder).await;
        result
    });
    match task.await {
        Ok(Some(bytes)) => (
            [
                ("content-type", "application/octet-stream"),
                ("content-disposition", "attachment; filename=scene.blend"),
            ],
            bytes,
        )
            .into_response(),
        _ => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
    }
}

// Only expose these four operations. Worker leases and uploads stay private.
type Reply = axum::response::Response;
async fn job(
    service: &str,
    path: &str,
    body: Option<(axum::http::HeaderMap, axum::body::Bytes)>,
) -> Reply {
    let Ok(endpoint) = env::var(service) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
    else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let url = format!("{endpoint}/{path}");
    let req = if let Some((headers, bytes)) = body {
        if headers.get("content-type").and_then(|v| v.to_str().ok()) != Some("application/json") {
            return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
        }
        if let Some(o) = headers.get("origin")
            && o.to_str()
                .ok()
                .and_then(|s| s.split_once("://"))
                .map(|(_, h)| h)
                != headers.get("host").and_then(|h| h.to_str().ok())
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        client
            .post(url)
            .header("content-type", "application/json")
            .body(bytes)
    } else {
        client.get(url)
    };
    let Ok(resp) = req.send().await else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let status = resp.status();
    let mime = match resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
    {
        Some("image/png") => "image/png",
        Some("application/json") => "application/json",
        _ => return StatusCode::BAD_GATEWAY.into_response(),
    };
    if resp.content_length().is_none_or(|n| n > 4 * 1024 * 1024) {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match resp.bytes().await {
        Ok(data) => (
            status,
            [
                ("content-type", mime),
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            data,
        )
            .into_response(),
        Err(_) => StatusCode::BAD_GATEWAY.into_response(),
    }
}
async fn script(h: axum::http::HeaderMap, b: axum::body::Bytes) -> Reply {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let Ok(_permit) = SLOTS.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    job("PYTHON_URL", "python", Some((h, b))).await
}
async fn render(h: axum::http::HeaderMap, b: axum::body::Bytes) -> Reply {
    job("RENDER_URL", "render", Some((h, b))).await
}
async fn render_status(Path(id): Path<String>) -> Reply {
    let Ok(uid) = uuid::Uuid::parse_str(&id) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    job("RENDER_URL", &format!("render/{uid}"), None).await
}
async fn render_frame(Path((id, n)): Path<(String, u32)>) -> Reply {
    let Ok(uid) = uuid::Uuid::parse_str(&id) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    job("RENDER_URL", &format!("render/{uid}/{n}"), None).await
}

async fn ready(State(channel): State<Channel>) -> StatusCode {
    let mut client = HealthClient::new(channel);
    let check = client.check(HealthCheckRequest {
        service: String::new(),
    });
    match tokio::time::timeout(Duration::from_secs(2), check).await {
        Ok(Ok(response)) if response.get_ref().status == 1 => StatusCode::OK,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
}

async fn upgrade(
    State(channel): State<Channel>,
    Path(room): Path<String>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
    ws: WebSocketUpgrade,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    if !valid_room(&room) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if let Some(origin) = headers.get("origin") {
        let authority = origin
            .to_str()
            .ok()
            .and_then(|s| s.split_once("://"))
            .map(|(_, a)| a);
        if authority.is_none() || authority != headers.get("host").and_then(|v| v.to_str().ok()) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    // Allow bounded triangle buffers plus the outer edit envelope.
    let replay = params.get("replay").cloned().unwrap_or_default();
    ws.max_message_size(512 * 1024)
        .on_upgrade(move |socket| bridge(socket, channel, room, replay))
}

async fn bridge(socket: WebSocket, channel: Channel, room: String, replay: String) {
    let (mut sink, mut source) = socket.split();
    let (tx, rx) = mpsc::channel(32);
    if tx
        .send(Input {
            kind: Some(Kind::Join(Join { room, replay })),
        })
        .await
        .is_err()
    {
        return;
    }
    let Ok(response) = BoardClient::new(channel)
        .sync_board(ReceiverStream::new(rx))
        .await
    else {
        return;
    };
    let mut stream = response.into_inner();
    let inbound = async {
        while let Some(Ok(message)) = source.next().await {
            match message {
                Message::Text(data) => {
                    let Ok(
                        kind @ (Kind::Edit(_)
                        | Kind::Presence(_)
                        | Kind::Claim(_)
                        | Kind::Motion(_)
                        | Kind::Suggest(_)),
                    ) = serde_json::from_str(&data)
                    else {
                        break;
                    };
                    if tx.send(Input { kind: Some(kind) }).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) | Message::Binary(_) => break,
                _ => {}
            }
        }
    };
    let outbound = async {
        let mut ping = tokio::time::interval(Duration::from_secs(20));
        loop {
            let message = tokio::select! {
                event = stream.message() => {
                    let Ok(Some(event)) = event else {break;};
                    let Ok(data) = serde_json::to_string(&event.kind) else {break;};
                    Message::Text(data.into())
                }
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if sink.send(message).await.is_err() {
                break;
            }
        }
    };
    tokio::select! { _ = inbound => {}, _ = outbound => {} }
}
