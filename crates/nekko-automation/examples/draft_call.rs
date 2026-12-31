//! What `scripts/automation-drafts/run.mjs` measures a model against: the real
//! tool list and system prompt of a chat (`tools`), and one `propose_automation` call read by the
//! real drafter (`call`, a JSON object on stdin). It saves and runs nothing.

use nekko_automation::draft::{Context, Outcome, propose};
use serde_json::{Value, json};
use std::cell::Cell;

fn main() {
    if std::env::args().nth(1).as_deref() == Some("tools") {
        let session = json!({ "id": "s", "messages": [], "workspaceId": "w" });
        let tools = nekko_turn::plan::turn_tools(&json!({ "session": session, "automations": true }));
        let system = nekko_turn::plan::turn_system_prompt(&json!({
            "tools": tools, "settings": {}, "platform": "win32", "workspaces": [{ "name": "shop", "path": "/code/shop" }],
        }));
        println!("{}", json!({ "tools": tools, "system": system }));
        return;
    }
    let input: Value = serde_json::from_reader(std::io::stdin()).expect("a JSON object on stdin");
    let workflows = input["workflows"].as_array().cloned().unwrap_or_default();
    let zone: chrono_tz::Tz = input["zone"].as_str().unwrap_or("UTC").parse().expect("a time zone");
    let n = Cell::new(0);
    let ids = || {
        n.set(n.get() + 1);
        format!("new{}", n.get())
    };
    let ctx = Context {
        now: input["now"].as_f64().expect("now"),
        workflows: &workflows,
        workspace_id: Some("w"),
        model: Some(("p", "m")),
        refused: None,
        github: true,
        fix: None,
        ids: &ids,
    };
    let out = match propose(&zone, &input["input"], &ctx) {
        Ok(Outcome::Ready { text, proposal }) => json!({ "output": text, "proposal": proposal }),
        Ok(Outcome::Unknown { text, missing }) => json!({ "output": text, "missing": missing }),
        Ok(Outcome::Current { text }) => json!({ "output": text }),
        Err(e) => json!({ "output": format!("{e} Fix that and call propose_automation again."), "error": true }),
    };
    println!("{out}");
}
