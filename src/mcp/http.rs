//! Stateless JSON-response mode of MCP Streamable HTTP. No sticky sessions
//! or long-lived server event stream required across gateway replicas.
use super::{Agent, Destination, Scene, VERSIONS, name_ok, scene_ok};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use std::{env, sync::Arc};
use subtle::ConstantTimeEq;
use tonic::transport::Channel;

struct Policy {
    token: String,
    scene: Option<String>,
    slots: tokio::sync::Semaphore,
}

pub fn routes() -> Result<Router<Channel>, &'static str> {
    let token = env::var("STUDIO_MCP_TOKEN").unwrap_or_default();
    if token.is_empty() {
        return Ok(Router::new());
    }
    if !(32..=256).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("STUDIO_MCP_TOKEN must be 32-256 printable ASCII characters without spaces");
    }
    let scene = env::var("STUDIO_MCP_SCENE").ok().filter(|s| !s.is_empty());
    if scene.as_deref().is_some_and(|s| !scene_ok(s)) {
        return Err("Invalid STUDIO_MCP_SCENE");
    }
    let policy = Arc::new(Policy {
        token,
        scene,
        slots: tokio::sync::Semaphore::new(16),
    });
    Ok(Router::new()
        .route("/mcp/{scene}", post(handle))
        .layer(Extension(policy))
        .layer(DefaultBodyLimit::max(512 * 1024)))
}

async fn handle(
    State(channel): State<Channel>,
    Extension(policy): Extension<Arc<Policy>>,
    Path(scene): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let header = |key: &str| headers.get(key).and_then(|h| h.to_str().ok());
    if headers.contains_key("origin")
        && !header("origin").is_some_and(|o| {
            o.split_once("://").is_some_and(|(scheme, host)| {
                matches!(scheme, "https" | "http") && Some(host) == header("host")
            })
        })
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let token = header("authorization")
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    if !bool::from(token.as_bytes().ct_eq(policy.token.as_bytes())) {
        return (
            StatusCode::UNAUTHORIZED,
            [("www-authenticate", "Bearer realm=\"studio-mcp\"")],
        )
            .into_response();
    }
    if policy.scene.as_deref().is_some_and(|s| s != scene) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let name = header("x-studio-agent").unwrap_or("StudioBot");
    if !scene_ok(&scene)
        || !name_ok(name)
        || header("mcp-protocol-version").is_some_and(|p| !VERSIONS.contains(&p))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if !header("content-type").is_some_and(|s| {
        s.split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/json")
    }) {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    if header("accept").is_some_and(|s| {
        !s.split(',').any(|mime| {
            matches!(
                mime.split(';').next().unwrap_or("").trim(),
                "application/json" | "*/*" | "application/*"
            )
        })
    }) {
        return StatusCode::NOT_ACCEPTABLE.into_response();
    }
    let Ok(_slot) = policy.slots.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let Ok(msg) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}))).into_response();
    };
    // Responses to server requests (we issue none) do not receive another response.
    if msg["jsonrpc"] == "2.0"
        && msg.get("method").is_none()
        && msg.get("id").is_some()
        && (msg.get("result").is_some() || msg.get("error").is_some())
    {
        return StatusCode::ACCEPTED.into_response();
    }
    let mut agent = Agent {
        scene: Scene::new(&scene),
        name: name.into(),
        dest: Destination::Rooms(channel),
        link: None,
    };
    let mut response = match agent.dispatch(msg).await {
        Some(v) => Json(v).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    };
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static("no-store"),
    );
    response
}
