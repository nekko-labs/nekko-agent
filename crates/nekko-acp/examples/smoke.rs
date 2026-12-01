//! Run one real app over ACP and print what Nekko would show:
//! `cargo run -p nekko-acp --example smoke -- <app id> "<prompt>" [folder]`.
//!
//! Permission requests are refused, `fs/*` is limited to the folder, and no
//! terminal is offered, so nothing the app asks for changes anything. Only for
//! checking an installed app by hand; the tests use the fake agent.

use nekko_acp::{Agent, ClientCaps, Host, HostFuture, Launch, Mapped, Mapper, RpcError, TurnInput, run_turn};
use nekko_loop::{Cancel, Steering};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

struct Refuse {
    root: String,
}

impl Host for Refuse {
    fn call(&self, method: &str, params: Value) -> HostFuture {
        match method {
            "session/request_permission" => {
                let title = params["toolCall"]["title"].as_str().unwrap_or("?").to_string();
                let reject = params["options"]
                    .as_array()
                    .and_then(|o| o.iter().find(|o| o["kind"].as_str().is_some_and(|k| k.starts_with("reject"))))
                    .and_then(|o| o["optionId"].as_str())
                    .map(str::to_string);
                eprintln!("[permission asked: {title}; refusing]");
                Box::pin(async move {
                    Ok(match reject {
                        Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                        None => json!({ "outcome": { "outcome": "cancelled" } }),
                    })
                })
            }
            "fs/read_text_file" | "fs/write_text_file" => {
                let root = self.root.to_lowercase().replace(char::from(92), "/");
                let check = move |p: &str| {
                    if p.to_lowercase().replace(char::from(92), "/").starts_with(&root) {
                        Ok(())
                    } else {
                        Err("Outside the folder.".into())
                    }
                };
                eprintln!("[{method} {}]", params["path"]);
                let r = if method == "fs/read_text_file" {
                    nekko_acp::read_text_file(&params, &check)
                } else {
                    Err(RpcError::invalid_params("Writes are off in the smoke check."))
                };
                Box::pin(async move { r })
            }
            other => {
                let e = RpcError::method_not_found(other);
                Box::pin(async move { Err(e) })
            }
        }
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let id = args.next().expect("app id");
    let prompt = args.next().expect("prompt");
    let folder = args.next().unwrap_or_else(|| ".".into());
    let folder = std::fs::canonicalize(&folder)
        .expect("folder")
        .to_string_lossy()
        .trim_start_matches(&format!("{0}{0}?{0}", char::from(92)))
        .to_string();
    let app = nekko_acp::app(&id).expect("a catalog id");
    let launch = Launch {
        command: app.command.iter().map(|s| s.to_string()).collect(),
        cwd: folder.clone().into(),
        env: Vec::new(),
    };
    let started = std::time::Instant::now();
    let mut agent = match Agent::start(app.name, launch, ClientCaps { fs: true, terminal: false }, None).await {
        Ok(a) => a,
        Err(e) => return println!("START FAILED: {e}"),
    };
    println!("started in {:?}: {:?}, loadSession={}", started.elapsed(), agent.info, agent.caps["loadSession"]);
    println!("modes: {}", agent.modes.as_ref().map_or("none".into(), |m| m.to_string()));
    println!("models: {}", agent.models.as_ref().map_or("none".into(), |m| m.to_string()));
    let mut mapper = Mapper::new("smoke", app.id);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let stopper = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(170)).await;
        stopper.cancel();
    });
    let input = TurnInput {
        prompt: nekko_acp::prompt_blocks(&json!({ "content": prompt }), false),
        cancel: &cancel,
        steering: &steering,
        cancel_grace: Duration::from_secs(5),
    };
    let host = Arc::new(Refuse { root: folder });
    let exit = run_turn(&mut agent, &mut mapper, input, host, &mut |m| match m {
        Mapped::Event(e) if e["type"] == "text" => print!("{}", e["delta"].as_str().unwrap_or_default()),
        Mapped::Event(e) if e["type"] == "reasoning" => {}
        Mapped::Event(e) => println!(
            "\n[{} {}]",
            e["type"],
            e.get("call").map_or(String::new(), |c| format!("{} {}", c["name"], c["input"]))
        ),
        Mapped::Plan(p) => println!("\n[plan: {} steps]", p.len()),
        Mapped::Message(m) if m["role"] == "tool" => println!(
            "[tool result: {}]",
            m["toolResult"]["output"].as_str().unwrap_or_default().chars().take(120).collect::<String>()
        ),
        Mapped::Commands(c) => println!("\n[{} slash commands]", c.len()),
        other => println!("\n[{other:?}]"),
    })
    .await;
    println!("\nexit: {exit:?}");
    agent.kill();
}
