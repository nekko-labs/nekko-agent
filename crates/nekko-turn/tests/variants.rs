//! Compaction, image turns and starting a queued prompt against the TS
//! functions: `golden/variants.json` is a frozen record of the deleted TS
//! functions (edit it by hand per docs/runbooks/golden-fixtures.md), inputs
//! and outputs side by side, and every input must give the same output here,
//! compared as JSON text so key order counts.

use nekko_turn::variants::*;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Mutex;

#[test]
fn compaction_keeps_the_cut_and_measures_only_live_history() {
    let messages = vec![
        json!({"role":"user", "content":"archived".repeat(500)}),
        summary_message("old", "previous", 1, &json!(1)),
        json!({"role":"assistant", "content":"work ".repeat(200), "createdAt":2}),
        json!({"role":"user", "content":"recent question", "createdAt":3}),
    ];
    let plan = CompactionPlan {
        base: 1,
        summarized: 3,
        recent: messages[3..].to_vec(),
        text: String::new(),
        created_at: Some(json!(2)),
    };
    let marker = compaction_result(&messages, &plan, "new", "summary", json!(4));
    let result = &marker["compaction"];
    assert_eq!(marker["createdAt"], 2);
    assert_eq!(result["completedAt"], 4);
    assert_eq!(result["estimated"], true);
    assert_eq!(result["tokensBefore"], estimate_transcript_tokens(&messages[1..]));
    let (_, continued) = continued_chat("Title", &marker, &plan.recent);
    let compacted = compacted_transcript(&messages, &plan, &marker).unwrap();
    assert_eq!(result["tokensAfter"], estimate_transcript_tokens(&continued));
    assert_eq!(result["tokensAfter"], estimate_transcript_tokens(&compacted));
    assert!(estimate_transcript_tokens(&continued) > estimate_transcript_tokens(&continued[..1]));
}

#[test]
fn compaction_reduces_attachment_heavy_history_in_place() {
    let messages = vec![
        json!({"role":"user", "content":"Read this."}),
        json!({"role":"assistant", "content":"", "attachments":[{"name":"notes.txt", "text":"Detail. ".repeat(500)}]}),
    ];
    let plan = compaction_plan(&messages, 8_000.0).unwrap();
    let marker = compaction_result(&messages, &plan, "summary", "The notes describe the review in detail.", json!(4));
    let compacted = compacted_transcript(&messages, &plan, &marker).unwrap();
    assert_eq!(&compacted[..messages.len()], messages.as_slice());
    assert_eq!(compacted.last(), Some(&marker));
    assert!(marker["compaction"]["tokensBefore"].as_u64() > marker["compaction"]["tokensAfter"].as_u64());
}

fn golden() -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden").join("variants.json");
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn cases<'a>(all: &'a Value, key: &str) -> &'a Vec<Value> {
    let list = all[key].as_array().unwrap_or_else(|| panic!("no {key} cases"));
    assert!(list.len() >= 2, "too few {key} cases");
    list
}

fn text(v: &Value) -> String {
    serde_json::to_string(v).unwrap()
}

fn list(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

fn err(e: impl Into<String>) -> Value {
    json!({ "error": e.into() })
}

#[test]
fn the_summary_instructions_match() {
    assert_eq!(golden()["system"], SUMMARY_SYSTEM);
}

#[test]
fn transcripts_clips_and_splits_match() {
    let all = golden();
    for (i, c) in cases(&all, "transcripts").iter().enumerate() {
        assert_eq!(json!(transcript_text(&list(&c["input"]))), c["output"], "transcript {i}");
    }
    for (i, c) in cases(&all, "clips").iter().enumerate() {
        let got = clip(c["input"]["text"].as_str().unwrap(), c["input"]["max"].as_u64().unwrap() as usize);
        assert_eq!(json!(got), c["output"], "clip {i}");
    }
    for (i, c) in cases(&all, "splits").iter().enumerate() {
        let got = split_transcript(c["input"]["text"].as_str().unwrap(), c["input"]["max"].as_u64().unwrap() as usize);
        assert_eq!(json!(got), c["output"], "split {i}");
    }
    for (i, c) in cases(&all, "sizes").iter().enumerate() {
        assert_eq!(text(&compaction_sizes_json(c["input"].as_f64().unwrap())), text(&c["output"]), "sizes {i}");
    }
}

#[test]
fn plans_refusals_edits_and_usage_match() {
    let all = golden();
    for (i, c) in cases(&all, "plans").iter().enumerate() {
        let got = match compaction_plan(&list(&c["input"]["messages"]), c["input"]["window"].as_f64().unwrap()) {
            Ok(p) => p.to_json(),
            Err(e) => err(e),
        };
        assert_eq!(text(&got), text(&c["output"]), "plan {i}");
    }
    for (i, c) in cases(&all, "refusals").iter().enumerate() {
        let got = compaction_refusal(
            Some(&c["input"]["session"]),
            c["input"].get("provider"),
            c["input"]["offlineAllowed"].as_bool().unwrap(),
        );
        assert_eq!(got.map_or(Value::Null, |s| json!(s)), c["output"], "refusal {i}");
    }
    for (i, c) in cases(&all, "edits").iter().enumerate() {
        let messages = list(&c["input"]["messages"]);
        // The plan is replayed as recorded (the plans case above checks how it is made).
        let plan = plan_from(&c["input"]["plan"]);
        let marker = &c["input"]["marker"];
        let here = match compacted_transcript(&messages, &plan, marker) {
            Ok(m) => json!({ "messages": m }),
            Err(e) => err(e),
        };
        assert_eq!(text(&here), text(&c["output"]["here"]), "edit {i}");
        let (title, m) = continued_chat(c["input"]["title"].as_str().unwrap(), marker, &plan.recent);
        assert_eq!(text(&json!({ "title": title, "messages": m })), text(&c["output"]["next"]), "new chat {i}");
    }
    for (i, c) in cases(&all, "usage").iter().enumerate() {
        let x = &c["input"];
        let got = compaction_usage_record(
            &x["config"],
            x["model"].as_str().unwrap(),
            x["sessionId"].as_str().unwrap(),
            &x["item"],
            x["ts"].as_f64().unwrap(),
        );
        assert_eq!(text(&got), text(&c["output"]), "usage {i}");
    }
}

fn plan_from(p: &Value) -> CompactionPlan {
    CompactionPlan {
        base: p["base"].as_u64().unwrap() as usize,
        summarized: p["summarized"].as_u64().unwrap() as usize,
        recent: list(&p["recent"]),
        text: p["text"].as_str().unwrap().to_string(),
        created_at: p.get("createdAt").cloned(),
    }
}

/// The TS test's scripted model: each summary a shorter digest of its chunk.
fn digest(chunk: &str) -> String {
    let n = chunk.encode_utf16().count();
    format!("  S{n}:{}  ", "z".repeat(n / 3))
}

#[tokio::test]
async fn summary_passes_match() {
    let all = golden();
    for (i, c) in cases(&all, "summaries").iter().enumerate() {
        let x = &c["input"];
        let reply = x["reply"].as_str().unwrap().to_string();
        let prompts = Mutex::new(Vec::<String>::new());
        let progress = Mutex::new(Vec::<Vec<usize>>::new());
        let calls = Mutex::new(0usize);
        let call = |chunk: String| {
            prompts.lock().unwrap().push(summary_prompt(&chunk));
            let n = {
                let mut c = calls.lock().unwrap();
                *c += 1;
                *c
            };
            let reply = reply.clone();
            async move {
                match reply.as_str() {
                    "empty" => Ok(" \n ".to_string()),
                    "throw" => Err("Model request failed (HTTP 500): boom".to_string()),
                    "blank-second" if n == 2 => Ok(String::new()),
                    _ => Ok(digest(&chunk)),
                }
            }
        };
        let out = summarize_with(x["text"].as_str().unwrap(), x["window"].as_f64().unwrap(), call, |d, t| {
            progress.lock().unwrap().push(vec![d, t])
        })
        .await;
        let got = match out {
            Ok(s) => {
                json!({ "summary": s, "prompts": *prompts.lock().unwrap(), "progress": *progress.lock().unwrap() })
            }
            Err(e) => err(e),
        };
        assert_eq!(text(&got), text(&c["output"]), "summary {i}");
    }
}

#[test]
fn image_turns_match() {
    let all = golden();
    for (i, c) in cases(&all, "imageSizes").iter().enumerate() {
        assert_eq!(json!(image_size(&c["input"])), c["output"], "size {i}");
    }
    for (i, c) in cases(&all, "imageLabels").iter().enumerate() {
        let got = image_stage_label(c["input"]["stage"].as_str().unwrap(), c["input"]["size"].as_str().unwrap());
        assert_eq!(json!(got), c["output"], "label {i}");
    }
    for (i, c) in cases(&all, "images").iter().enumerate() {
        let x = &c["input"];
        let mut session = x["session"].clone();
        let opts = json!({ "sessionId": session["id"], "prompt": x["prompt"], "params": x["params"] });
        let started =
            match start_image_turn(&mut session, &opts, x["now"].as_u64().unwrap(), x["seed"].as_u64().unwrap()) {
                Ok(s) => json!({ "request": s.request, "text": s.text, "seed": s.seed }),
                Err(e) => err(e),
            };
        assert_eq!(text(&started), text(&c["output"]["started"]), "image start {i}");
        assert_eq!(text(&session), text(&c["output"]["session"]), "image session {i}");
    }
    for (i, c) in cases(&all, "replies").iter().enumerate() {
        let x = &c["input"];
        let got =
            image_reply(&x["result"], &x["params"], &x["seed"], x["ms"].as_u64().unwrap(), x["now"].as_u64().unwrap());
        assert_eq!(text(&got), text(&c["output"]), "reply {i}");
    }
    for (i, c) in cases(&all, "failures").iter().enumerate() {
        let x = &c["input"];
        let got =
            image_failure(x["stopped"].as_bool().unwrap(), x["message"].as_str().unwrap(), x["now"].as_u64().unwrap());
        assert_eq!(text(&got), text(&c["output"]), "failure {i}");
    }
}

#[test]
fn sandbox_repositories_follow_the_folders_named_by_their_repository() {
    let session = json!({ "sandbox": { "sourceWorkspaceIds": ["w1"], "sourceRepos": [
        { "provider": "github", "fullName": "me/app", "cloneUrl": "https://github.com/me/app.git", "webUrl": "https://github.com/me/app" }
    ] } });
    let w = sandbox_workspaces(&session);
    assert_eq!(w.len(), 2);
    assert_eq!(w[1]["path"], "folder-1");
    assert_eq!(w[1]["repo"]["fullName"], "me/app");
    assert!(w[1]["repo"].get("cloneUrl").is_none());
}

#[test]
fn sandbox_turns_compose_alike() {
    let all = golden();
    for (i, c) in cases(&all, "sandboxTurns").iter().enumerate() {
        let (session, settings) = (&c["input"]["session"], &c["input"]["settings"]);
        // As nekkod composes a sandbox turn (turns.rs): the turn's tools kept
        // to the container's, the copied folders, and no host context.
        let tools: Vec<Value> = nekko_turn::turn_tools(&json!({
            "session": session,
            "offline": nekko_js::truthy(session.get("offline")),
            "orchestration": settings.get("orchestration").cloned().unwrap_or(Value::Null),
            "allowBrowserControl": true,
            "mcpTools": [],
            "decide": false,
        }))
        .into_iter()
        .filter(|t| SANDBOX_TOOLS.contains(&nekko_turn::catalog::name(t)))
        .collect();
        let workspaces = sandbox_workspaces(session);
        let block = nekko_context::render_block(&nekko_context::assemble(nekko_context::AssembleInput::default()));
        let system = nekko_turn::turn_system_prompt(&json!({
            "workspaces": workspaces,
            "tools": tools,
            "settings": settings,
            "sandbox": true,
            "executionMode": "sandbox",
            "worktreeNotices": [],
            "contextBlock": block,
            "platform": "linux",
        }));
        let names: Vec<&str> = tools.iter().map(nekko_turn::catalog::name).collect();
        assert_eq!(json!(names), c["output"]["tools"], "sandbox tools {i}");
        assert_eq!(text(&json!(workspaces)), text(&c["output"]["workspaces"]), "sandbox folders {i}");
        assert_eq!(json!(system), c["output"]["system"], "sandbox prompt {i}");
    }
    for (i, c) in cases(&all, "sandboxRefusals").iter().enumerate() {
        let got = sandbox_admission_refusal(&c["input"]["session"], &c["input"]["opts"]);
        assert_eq!(got.map_or(Value::Null, |s| json!(s)), c["output"], "sandbox refusal {i}");
    }
    for (i, c) in cases(&all, "sandboxTools").iter().enumerate() {
        let got = match sandbox_tool_check(c["input"].as_str().unwrap()) {
            Ok((reason, severity)) => json!({ "reason": reason, "severity": severity }),
            Err(e) => err(e),
        };
        assert_eq!(text(&got), text(&c["output"]), "sandbox tool {i}");
    }
}

#[test]
fn starting_a_queued_prompt_matches() {
    let all = golden();
    let chats = list(&all["queuedChats"]);
    for (i, c) in cases(&all, "indices").iter().enumerate() {
        let chat = &chats[c["input"]["chat"].as_u64().unwrap() as usize];
        // An absent index (`undefined`) crossed JSON as null.
        let got = queued_index_valid(chat, &c["input"]["index"]).is_some();
        assert_eq!(json!(got), c["output"], "index {i}: {}", c["input"]);
    }
    for (i, c) in cases(&all, "interrupts").iter().enumerate() {
        let x = &c["input"];
        let chat = &chats[x["chat"].as_u64().unwrap() as usize];
        let brain = x.get("brain").cloned().unwrap_or(Value::Null);
        let got = match interrupt_queued_plan(chat, x["index"].as_u64().unwrap() as usize, &brain, &x["defaults"]) {
            Ok((opts, item)) => json!({ "opts": opts, "index": x["index"], "item": item }),
            Err(e) => err(e),
        };
        assert_eq!(text(&got), text(&c["output"]), "interrupt {i}");
    }
}

#[test]
fn an_image_turn_with_pictures_edits_them_and_keeps_them_in_the_transcript() {
    let photo = "data:image/jpeg;base64,/9j/4AAQ";
    let mut session = json!({ "id": "s", "title": "New chat", "messages": [] });
    let opts = json!({ "sessionId": "s", "prompt": "make the sky orange", "images": [photo], "params": { "modelId": "m", "width": 1024, "height": 768, "steps": 4, "cfgScale": 1 } });
    let started = start_image_turn(&mut session, &opts, 1_000, 42).unwrap();
    assert_eq!(started.request["refImages"], json!([photo]));
    assert_eq!((started.request["width"].clone(), started.request["height"].clone()), (json!(1024), json!(768)));

    // An edit's own size is the request's for this turn; the chat keeps its size.
    let mut sized = json!({ "id": "s", "title": "New chat", "messages": [] });
    let mut tall = opts.clone();
    tall["size"] = json!({ "width": 768, "height": 1024 });
    let started = start_image_turn(&mut sized, &tall, 1_000, 42).unwrap();
    assert_eq!((started.request["width"].clone(), started.request["height"].clone()), (json!(768), json!(1024)));
    assert_eq!(
        (sized["imageParams"]["width"].clone(), sized["imageParams"]["height"].clone()),
        (json!(1024), json!(768))
    );
    let user = &session["messages"][0];
    assert_eq!(
        (user["role"].clone(), user["content"].clone(), user["images"].clone()),
        (json!("user"), json!("make the sky orange"), json!([photo]))
    );

    // `once`: another model makes this one picture, and the chat keeps its own.
    let mut kept = json!({ "id": "s", "title": "New chat", "messages": [], "modelId": "own", "imageParams": { "modelId": "own", "steps": 20 } });
    let mut once = opts.clone();
    once["once"] = json!(true);
    let started = start_image_turn(&mut kept, &once, 1_000, 42).unwrap();
    assert_eq!(started.request["modelId"], json!("m"));
    assert_eq!(
        (kept["modelId"].clone(), kept["imageParams"].clone()),
        (json!("own"), json!({ "modelId": "own", "steps": 20 }))
    );

    // Without pictures, nothing about the turn changes.
    let mut plain = json!({ "id": "s", "title": "New chat", "messages": [] });
    let started =
        start_image_turn(&mut plain, &json!({ "prompt": "a cat", "params": { "modelId": "m" } }), 1_000, 42).unwrap();
    assert_eq!(started.request.get("refImages"), None);
    assert_eq!(plain["messages"][0].get("images"), None);
}

#[test]
fn a_clip_reply_carries_the_clip_and_how_it_plays() {
    let result = json!({ "output_format": "webp", "mime_type": "image/webp", "fps": 16, "frame_count": 33, "b64_json": "UklGR" });
    let params = json!({ "modelId": "wan", "width": 832, "height": 480, "steps": 20, "cfgScale": 6 });
    let reply = video_reply(&result, &params, &json!(5), 61_000, 1_000);
    assert_eq!(reply["images"], json!(["data:image/webp;base64,UklGR"]));
    assert_eq!(reply["generated"]["video"], json!({ "frames": 33, "fps": 16 }));
    assert_eq!((reply["generated"]["width"].clone(), reply["generated"]["ms"].clone()), (json!(832), json!(61_000)));
    assert_eq!(reply["role"], "assistant");
}

#[test]
fn a_clip_says_what_it_is_doing() {
    assert_eq!(clip_stage_label("loading", "832×480"), "Loading the video model");
    assert_eq!(clip_stage_label("generating", "832×480"), "Making a 832×480 clip");
    assert_eq!(clip_stage_label("step:7/20", "832×480"), "Making a 832×480 clip · step 7 of 20");
}
