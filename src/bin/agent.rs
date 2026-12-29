//! Newline-delimited MCP over standard IO. Logs go to stderr only.
use design_collaboration_3d::mcp::Agent;
use serde_json::json;
use std::env;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut scene = "beacon-point".to_string();
    let mut name = "StudioBot".to_string();
    let mut demo = false;
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--scene" => scene = args.next().ok_or("Missing scene")?,
            "--name" => name = args.next().ok_or("Missing name")?,
            "--demo" => demo = true,
            _ => {
                return Err(
                    "Usage: agent [--scene beacon-point] [--name StudioBot] [--demo]".into(),
                );
            }
        }
    }
    let url = env::var("STUDIO_URL")
        .or_else(|_| env::var("NEXUS_URL"))
        .unwrap_or_else(|_| "http://127.0.0.1:8787".into());
    let mut agent = Agent::local(&url, &scene, &name)?;
    if demo {
        println!("{}",agent.call("create_object",&json!({"kind":"sphere","name":"Agent marker","position":[1.9,1.5,2.1],"color":"#c37aff"})).await?);
        return Ok(());
    }
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    loop {
        let line = tokio::select! {
            line=lines.next_line()=>match line?{Some(l)=>l,None=>break},
            _=agent.idle()=>continue,
        };
        let response = match serde_json::from_str(&line) {
            Ok(msg) => agent.dispatch(msg).await,
            Err(_) => Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ),
        };
        if let Some(value) = response {
            out.write_all(format!("{value}\n").as_bytes()).await?;
            out.flush().await?;
        }
    }
    Ok(())
}
