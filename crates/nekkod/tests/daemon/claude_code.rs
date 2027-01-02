//! Claude Agent chats end to end: the real `nekkod`, with this test binary
//! re-run as a fake `claude` (behind a `.cmd` / sh wrapper on a PATH that
//! holds nothing else of the user's), so the dispatch, the saved transcript
//! and session id, permission prompts on the stream, the tool bridge and Stop
//! are exercised without ever starting the real Claude Code or touching
//! anyone's sign-in.

use crate::common::*;
use std::io::Write;
use std::path::{Path, PathBuf};

const FAKE_CLAUDE: &str = "NEKKOD_TEST_FAKE_CLAUDE";
/// What the fake reports for a Nekko tool call in a chat with no tool bridge.
const NO_BRIDGE: &str = "This chat has no Nekko tool bridge.";

/// Not a test of its own: with the env var set, this process is `claude -p`.
pub fn fake_claude() {
    if std::env::var(FAKE_CLAUDE).is_err() {
        return;
    }
    if std::env::var_os("FAKE_CLAUDE_AUTH_GATE").is_some() {
        let dir = PathBuf::from(std::env::var_os("CLAUDE_CONFIG_DIR").unwrap());
        std::fs::write(dir.join("fake-auth-started"), "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while dir.join("fake-auth-hold").exists() {
            assert!(Instant::now() < deadline, "auth fixture was not released");
            std::thread::sleep(Duration::from_millis(10));
        }
        return;
    }
    let args = split_args(&std::env::var("FAKE_CLAUDE_ARGS").unwrap_or_default());
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let session = flag("--session-id").or_else(|| flag("--resume")).unwrap_or_default();
    // Which Claude Code folder each launch ran on, and whether it resumed.
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from) {
        let _ = std::fs::create_dir_all(&dir);
        let how = if flag("--resume").is_some() { "resume" } else { "new" };
        let mut log =
            std::fs::OpenOptions::new().create(true).append(true).open(dir.join("fake-launches.log")).unwrap();
        let _ = writeln!(log, "{how} {session}");
        if !session.is_empty() {
            let mut efforts =
                std::fs::OpenOptions::new().create(true).append(true).open(dir.join("fake-efforts.log")).unwrap();
            let _ = writeln!(efforts, "{}", flag("--effort").unwrap_or_else(|| "none".into()));
            let mut sources =
                std::fs::OpenOptions::new().create(true).append(true).open(dir.join("fake-sources.log")).unwrap();
            let _ = writeln!(sources, "{}", flag("--setting-sources").unwrap_or_else(|| "all".into()));
        }
    }
    let (token, url) = flag("--mcp-config")
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .map(|c| {
            let server = &c["mcpServers"]["nekko_bridge"];
            let a = &server["args"];
            let at = |name: &str| {
                a.as_array()
                    .and_then(|v| v.iter().position(|x| x == name))
                    .and_then(|i| a[i + 1].as_str())
                    .unwrap_or_default()
                    .to_string()
            };
            (server["env"]["NEKKO_BRIDGE_TOKEN"].as_str().unwrap_or_default().to_string(), at("--url"))
        })
        .unwrap_or_default();
    // The Nekko tools the bridge would list (`--tools a,b` in its args).
    let offered: Vec<String> = flag("--mcp-config")
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|c| {
            let a = c["mcpServers"]["nekko_bridge"]["args"].as_array()?.clone();
            let i = a.iter().position(|x| x == "--tools")?;
            Some(a.get(i + 1)?.as_str()?.split(',').map(str::to_string).collect())
        })
        .unwrap_or_default();
    let down = token.is_empty() || std::env::var("FAKE_CLAUDE_BRIDGE_DOWN").is_ok();
    let bridge = if down { "failed" } else { "connected" };
    // libtest has printed "test fake_claude ... " with no newline: end that line first.
    println!();
    let out = |v: Value| {
        let mut o = std::io::stdout().lock();
        let _ = writeln!(o, "{v}");
        let _ = o.flush();
    };
    let result = |text: &str, reason: &str| {
        json!({
            "type": "result", "subtype": if reason == "completed" { "success" } else { "error_during_execution" },
            "is_error": reason != "completed", "terminal_reason": reason, "session_id": session,
            "num_turns": 1, "total_cost_usd": 0.01, "result": text,
            "usage": { "input_tokens": 3, "output_tokens": 5, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0 },
            "modelUsage": { "claude-opus-5-5": { "inputTokens": 3, "outputTokens": 5, "contextWindow": 1_000_000 } },
        })
    };
    // Each call reports what it sent: Claude Code's ~20k of system prompt and tools plus the turn.
    let usage = json!({ "input_tokens": 2, "cache_read_input_tokens": 20_000, "cache_creation_input_tokens": 1_000, "output_tokens": 5 });
    let assistant = |id: &str, content: Value| json!({ "type": "assistant", "message": { "id": id, "role": "assistant", "content": content, "usage": usage }, "parent_tool_use_id": null, "session_id": session });
    let rt = tokio::runtime::Runtime::new().unwrap();
    let stdin = std::io::stdin();
    let lines = std::cell::RefCell::new(stdin.lock().lines());
    let prompt_tool = flag("--permission-prompt-tool").unwrap_or_default();
    let next_line = || lines.borrow_mut().next();
    // The model and permission mode the session runs on: launched with, then
    // as `set_model` / `set_permission_mode` change them live.
    let model = std::cell::RefCell::new(flag("--model").unwrap_or_default());
    let mode = std::cell::RefCell::new(flag("--permission-mode").unwrap_or_default());
    let effort = std::cell::RefCell::new(flag("--effort").unwrap_or_else(|| "none".into()));
    let asked = std::cell::Cell::new(0u32);
    // One of Nekko's tools through the chat's tool bridge. A chat offered none
    // has no bridge, so there is nothing to call.
    let call_tool = |name: &str, input: Value| -> Value {
        if url.is_empty() {
            return json!({ "ok": false, "error": NO_BRIDGE });
        }
        rt.block_on(async {
            reqwest::Client::new()
                .post(format!("{url}/harness/tool"))
                .bearer_auth(&token)
                .json(&json!({ "name": name, "input": input }))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap()
        })
    };
    // A permission prompt on the stream (`--permission-prompt-tool stdio`), as
    // Claude Code sends it: a `can_use_tool` control request, then nothing
    // until the host's `control_response` comes back on stdin.
    let ask_for = |tool: &str, input: Value, id: &str| -> Value {
        assert_eq!(prompt_tool, "stdio", "permission prompts go on Claude Code's own stream");
        asked.set(asked.get() + 1);
        let request_id = format!("cc-ask-{}", asked.get());
        out(json!({ "type": "control_request", "request_id": request_id, "request": {
            "subtype": "can_use_tool", "tool_name": tool, "input": input, "tool_use_id": id,
            "permission_suggestions": [] } }));
        loop {
            let Some(Ok(line)) = next_line() else { return json!({ "behavior": "deny", "message": "stdin closed" }) };
            let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
            if msg["type"] == "control_response" && msg["response"]["request_id"] == request_id.as_str() {
                assert_eq!(msg["response"]["subtype"], "success", "{msg}");
                return msg["response"]["response"].clone();
            }
            if msg["type"] == "control_request" {
                out(
                    json!({ "type": "control_response", "response": { "subtype": "success", "request_id": msg["request_id"], "response": {} } }),
                );
            }
        }
    };
    let ask = |id: &str| ask_for("Bash", json!({ "command": "rm -rf build" }), id);
    // A read of `path` outside the project.
    let ask_read = |id: &str, path: &str| ask_for("Read", json!({ "file_path": path }), id);
    let init = || {
        json!({
            "type": "system", "subtype": "init", "session_id": session, "model": "claude-opus-5-5",
            "mcp_servers": [{ "name": "nekko_bridge", "status": bridge }], "claude_code_version": "2.1.303",
            "apiKeySource": "ANTHROPIC_API_KEY", "cwd": std::env::current_dir().unwrap().to_string_lossy(),
        })
    };
    let replay = args.iter().any(|a| a == "--replay-user-messages");
    while let Some(Ok(line)) = next_line() {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        if msg["type"] == "control_request" {
            match msg["request"]["subtype"].as_str() {
                Some("apply_flag_settings") => {
                    *effort.borrow_mut() = msg["request"]["settings"]["effortLevel"].as_str().unwrap_or("none").into()
                }
                Some("set_model") => *model.borrow_mut() = msg["request"]["model"].as_str().unwrap_or("default").into(),
                Some("set_permission_mode") => {
                    *mode.borrow_mut() = msg["request"]["mode"].as_str().unwrap_or_default().into()
                }
                _ => {}
            }
            out(
                json!({ "type": "control_response", "response": { "subtype": "success", "request_id": msg["request_id"], "response": {} } }),
            );
            continue;
        }
        // What nekkod wrote, and the user's own words in it: where the Claude
        // policy allows a context note, Nekko's notes follow the message.
        // With a photo it is a list, the words in its text block.
        let content = &msg["message"]["content"];
        let words = content.as_array().into_iter().flatten().find_map(|b| b["text"].as_str());
        let raw = content.as_str().or(words).unwrap_or_default().to_string();
        // A new session on a chat with messages: the handoff goes before them.
        let (handoff, body) = match raw.strip_prefix("Nekko handoff note: ").and_then(|r| r.split_once("\n\n---\n\n")) {
            Some((note, body)) => (Some(note.to_string()), body.to_string()),
            None => (None, raw.clone()),
        };
        let text = body.split("\n\nNekko chat naming note").next().unwrap_or_default().trim_end().to_string();
        let lifecycle =
            |state: &str| json!({ "type": "command_lifecycle", "command_uuid": msg["uuid"], "state": state });
        if replay && msg["uuid"].is_string() {
            out(lifecycle("queued"));
            out(lifecycle("started"));
        }
        out(init());
        if text == "cut off" {
            // Partway through a reply, with the notice Claude Code logs for a model newer than it.
            eprintln!("[claude-code:unrecognized_model] {{\"model\":\"claude-opus-9\",\"query_source\":\"sdk\"}}");
            out(assistant("m_cut", json!([{ "type": "text", "text": "half a reply" }])));
            std::fs::write("cut-ready", "").unwrap();
            std::thread::sleep(std::time::Duration::from_secs(60));
        } else if text.starts_with("title probe") {
            let probe = json!({
                "offered": offered.iter().any(|t| t == "set_chat_title"),
                "note": raw.contains("Nekko chat naming note:"),
                // Claude Code's own prompt replaced: never, on any auth.
                "systemFlag": args.iter().any(|a| a == "--system-prompt"),
            });
            if text.starts_with("title probe hold") {
                std::fs::write("title-ready", probe.to_string()).unwrap();
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                while !Path::new("title-continue").exists() {
                    assert!(std::time::Instant::now() < deadline, "title fixture was not released");
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
            // Call even if unoffered: the daemon must enforce the same gates.
            let title = if text.starts_with("title probe blank") { "  " } else { "  Fix   chat naming  " };
            let answer: Value = call_tool("set_chat_title", json!({ "title": title }));
            let reply = json!({ "probe": probe, "answer": answer }).to_string();
            out(assistant("m_title", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "switch probe" {
            // Which process answers, on which model and permission mode.
            let reply =
                json!({ "pid": std::process::id(), "model": *model.borrow(), "mode": *mode.borrow() }).to_string();
            out(assistant("m_switch", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text.starts_with("privacy probe") {
            // What this process keeps of the chat, and whether it knew of it.
            let reply = json!({
                "pid": std::process::id(), "session": session, "effort": *effort.borrow(),
                "unsaved": args.iter().any(|a| a == "--no-session-persistence"),
                "noMemory": std::env::var("CLAUDE_CODE_DISABLE_AUTO_MEMORY").is_ok_and(|v| v == "1"),
                "resumed": flag("--resume").is_some(), "handoff": handoff,
            })
            .to_string();
            out(assistant("m_priv", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "launch probe" {
            // How permission prompts and Nekko's tools were wired at launch.
            let reply =
                json!({ "promptTool": prompt_tool, "mcpConfig": flag("--mcp-config").is_some(), "offered": offered })
                    .to_string();
            out(assistant("m_launch", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "shared directory probe" {
            let directories: Vec<&str> =
                args.windows(2).filter(|pair| pair[0] == "--add-dir").map(|pair| pair[1].as_str()).collect();
            let reply = json!({ "cwd": std::env::current_dir().unwrap(), "directories": directories }).to_string();
            out(assistant("m_shared", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "picture probe" {
            // The picture tools: whether the bridge lists them, and what a call
            // gets (made even when unoffered: the daemon must refuse it itself).
            let offered =
                ["generate_image", "edit_image", "media_models"].iter().all(|t| offered.iter().any(|o| o == t));
            let answer: Value = call_tool("generate_image", json!({ "prompt": "a red kite", "size": "256x256" }));
            let reply = json!({ "offered": offered, "answer": answer }).to_string();
            out(assistant("m_pic", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "clip probe" {
            let answer: Value = call_tool("generate_video", json!({ "prompt": "waves" }));
            out(assistant("m_clip", json!([{ "type": "text", "text": answer.to_string() }])));
            out(result("clip", "completed"));
        } else if text == "background" || text == "background-slow" {
            // Start a background command, end the turn, then wake when it
            // finishes, with nothing written: a turn of Claude Code's own
            // whose command needs a person to approve it. The slow one gives
            // a test time to change the chat between the two.
            out(assistant("m_bg", json!([{ "type": "text", "text": "started" }])));
            out(result("started", "completed"));
            out(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [{ "task_id": "b1" }] }));
            let wait = if text == "background" { 300 } else { 2_000 };
            std::thread::sleep(std::time::Duration::from_millis(wait));
            out(
                json!({ "type": "system", "subtype": "task_updated", "task_id": "b1", "patch": { "status": "completed" } }),
            );
            out(json!({ "type": "system", "subtype": "task_notification", "task_id": "b1", "status": "completed" }));
            out(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [] }));
            out(init());
            out(assistant(
                "m_w1",
                json!([{ "type": "tool_use", "id": "toolu_wake", "name": "Bash", "input": { "command": "rm -rf build" } }]),
            ));
            let decision = ask("toolu_wake");
            let allowed = decision["behavior"] == "allow";
            out(json!({ "type": "user", "message": { "role": "user", "content": [{
                "type": "tool_result", "tool_use_id": "toolu_wake",
                "content": if allowed { "removed" } else { "denied" }, "is_error": !allowed,
            }] }, "parent_tool_use_id": null }));
            let reply = format!("woke: {}", decision["behavior"].as_str().unwrap_or("?"));
            out(assistant("m_w2", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "/compact" {
            // What Claude Code prints for a typed `/compact`: no model call of the chat's own.
            out(json!({ "type": "system", "subtype": "compact_boundary", "session_id": session,
                "compact_metadata": { "trigger": "manual", "pre_tokens": 21_002, "post_tokens": 4_600 } }));
            out(json!({ "type": "user", "isSynthetic": true, "parent_tool_use_id": null, "session_id": session,
                "message": { "role": "user", "content": "This session is being continued from a previous conversation.\n\nSummary:\nWe said hello." } }));
            out(result("", "completed"));
        } else if text == "plan" {
            // Claude Code's own plan: two tasks, the first started.
            let tool = |id: &str, name: &str, input: Value, output: &str| {
                out(assistant(
                    &format!("m_{id}"),
                    json!([{ "type": "tool_use", "id": id, "name": name, "input": input }]),
                ));
                out(json!({ "type": "user", "message": { "role": "user", "content": [{
                    "type": "tool_result", "tool_use_id": id, "content": output,
                }] }, "parent_tool_use_id": null }));
            };
            let created = |n: u8, subject: &str| format!("Task #{n} created successfully: {subject}");
            tool(
                "toolu_t1",
                "TaskCreate",
                json!({ "subject": "Read the code", "description": "Find the parser" }),
                &created(1, "Read the code"),
            );
            tool("toolu_t2", "TaskCreate", json!({ "subject": "Fix it", "description": "" }), &created(2, "Fix it"));
            tool("toolu_t3", "TaskUpdate", json!({ "taskId": "1", "status": "in_progress" }), "Updated task #1 status");
            out(assistant("m_p", json!([{ "type": "text", "text": "planned" }])));
            out(result("planned", "completed"));
        } else if text == "shell" {
            // A shell command and a file read: only the command reaches the chat's command log.
            for (id, name, input, output) in [
                ("toolu_sh", "Bash", json!({ "command": "npm test" }), "3 passed"),
                ("toolu_rd", "Read", json!({ "file_path": "notes.txt" }), "not a command"),
            ] {
                out(assistant(
                    &format!("m_{id}"),
                    json!([{ "type": "tool_use", "id": id, "name": name, "input": input }]),
                ));
                out(json!({ "type": "user", "message": { "role": "user", "content": [{
                    "type": "tool_result", "tool_use_id": id, "content": output,
                }] }, "parent_tool_use_id": null }));
            }
            out(assistant("m_sh", json!([{ "type": "text", "text": "tested" }])));
            out(result("tested", "completed"));
        } else if text == "compact first" {
            // Claude Code compacting before it answers, as it prints the status around it.
            out(json!({ "type": "system", "subtype": "status", "status": "compacting", "session_id": session }));
            out(
                json!({ "type": "system", "subtype": "status", "status": null, "compact_result": "success", "session_id": session }),
            );
            out(assistant("m_cf", json!([{ "type": "text", "text": "compacted" }])));
            out(result("compacted", "completed"));
        } else if text == "keep waiting" {
            // A background command as Claude Code runs one: it leads a session of
            // its own and writes to a file, so it does not need Claude Code to live.
            let output = std::env::current_dir().unwrap().join("b7.output");
            let input = json!({ "command": "./wait-for-ci", "description": "Wait for CI", "run_in_background": true });
            out(assistant("m_kw", json!([{ "type": "tool_use", "id": "toolu_kw", "name": "Bash", "input": input }])));
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                let file = std::fs::File::create(&output).unwrap();
                let script = "echo $$ >> started; echo waiting; i=0; until [ -f ci-done ]; do i=$((i+1)); [ $i -lt 1200 ] || exit 1; sleep 0.1; done; echo CI passed";
                let mut cmd = std::process::Command::new("/bin/sh");
                cmd.args(["-c", script]).stdin(std::process::Stdio::null());
                cmd.stdout(file.try_clone().unwrap()).stderr(file);
                // SAFETY: setsid is async-signal-safe and takes nothing.
                unsafe {
                    cmd.pre_exec(|| {
                        libc::setsid();
                        Ok(())
                    })
                };
                // Not waited for: it is meant to outlive this process.
                #[allow(clippy::zombie_processes)]
                cmd.spawn().unwrap();
            }
            out(json!({ "type": "user", "message": { "role": "user", "content": [{
                "type": "tool_result", "tool_use_id": "toolu_kw",
                "content": format!("Command running in background with ID: b7. Output is being written to: {}. You will be notified when it completes.", output.display()),
            }] }, "parent_tool_use_id": null }));
            out(
                json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [{ "task_id": "b7", "task_type": "local_bash", "description": "Wait for CI" }] }),
            );
            out(assistant("m_kw2", json!([{ "type": "text", "text": "waiting for CI" }])));
            out(result("waiting for CI", "completed"));
        } else if text == "watch until stopped" {
            // A watcher that never ends by itself. Stopped between turns, Claude Code
            // says so and starts no turn (2.1.339).
            let input = json!({ "command": "until [ -f flag ]; do sleep 1; done", "description": "Wait for the deploy", "run_in_background": true });
            out(assistant("m_wu", json!([{ "type": "tool_use", "id": "toolu_wu", "name": "Bash", "input": input }])));
            out(
                json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [{ "task_id": "b9", "task_type": "local_bash", "description": "Wait for the deploy" }] }),
            );
            out(
                json!({ "type": "system", "subtype": "task_started", "task_id": "b9", "tool_use_id": "toolu_wu", "task_type": "local_bash" }),
            );
            out(assistant("m_wu2", json!([{ "type": "text", "text": "watching" }])));
            out(result("watching", "completed"));
            while let Some(Ok(line)) = next_line() {
                let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
                if m["type"] != "control_request" {
                    continue;
                }
                let stop = m["request"]["subtype"] == "stop_task" && m["request"]["task_id"] == "b9";
                if stop {
                    out(
                        json!({ "type": "system", "subtype": "task_updated", "task_id": "b9", "patch": { "status": "killed" } }),
                    );
                    out(
                        json!({ "type": "system", "subtype": "task_notification", "task_id": "b9", "tool_use_id": "toolu_wu", "status": "stopped" }),
                    );
                    out(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [] }));
                }
                out(
                    json!({ "type": "control_response", "response": { "subtype": "success", "request_id": m["request_id"], "response": {} } }),
                );
                if stop {
                    break;
                }
            }
        } else if text == "background later" || text == "watch later" {
            // A background task that finishes only once the test says so (a
            // `wake-now` file in the workspace), so the chat can change first.
            if text == "watch later" {
                let input = json!({ "command": "gh pr checks 1 --watch", "description": "Watch the PR" });
                out(assistant(
                    "m_mon",
                    json!([{ "type": "tool_use", "id": "toolu_mon", "name": "Monitor", "input": input }]),
                ));
                out(json!({ "type": "user", "message": { "role": "user", "content": [{
                    "type": "tool_result", "tool_use_id": "toolu_mon", "content": "Monitor started",
                }] }, "parent_tool_use_id": null }));
            }
            out(assistant("m_bl", json!([{ "type": "text", "text": "started" }])));
            out(result("started", "completed"));
            out(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [{ "task_id": "b2" }] }));
            while !Path::new("wake-now").exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            out(
                json!({ "type": "system", "subtype": "task_notification", "task_id": "b2", "tool_use_id": "toolu_mon", "status": "completed" }),
            );
            out(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [] }));
            out(init());
            out(assistant("m_bl2", json!([{ "type": "text", "text": "woke later" }])));
            out(result("woke later", "completed"));
        } else if text == "watch" || text == "watch anyway" {
            // Claude Code arms Nekko's watch through the bridge when it was
            // listed; "watch anyway" calls it even if not, as a misbehaving
            // client could.
            let listed = offered.iter().any(|t| t == "agent_watch");
            let reply = if listed || text == "watch anyway" {
                let input =
                    json!({ "action": "create", "kind": "timer", "prompt": "Check the deploy.", "delay_seconds": 60 });
                let answer: Value = call_tool("agent_watch", input.clone());
                if answer["ok"] == true {
                    format!("armed: {}", answer["text"].as_str().unwrap_or_default())
                } else {
                    format!("refused: {}", answer["error"].as_str().unwrap_or_default())
                }
            } else {
                "no watch tool".to_string()
            };
            out(assistant("m_w", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "design probe" {
            // Report exactly what arrived, so a test can tell a note from a passthrough.
            let reply = json!({
                "raw": raw,
                // The note is the launch's last flag; this fixture's splitter breaks it at spaces.
                "appended": args.iter().position(|a| a == "--append-system-prompt").map(|i| args[i + 1..].join(" ")),
                "replaced": args.iter().any(|a| a == "--system-prompt"),
            })
            .to_string();
            out(assistant("m_design", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if matches!(text.as_str(), "usage" | "usage personal") {
            let fraction = if text == "usage personal" { 0.31 } else { 0.62 };
            // Plan usage Claude Code reports on its own while it works. The reset is
            // far off: a window past its reset reads as fresh.
            out(json!({ "type": "rate_limit_event", "rate_limit_info": {
                "status": "allowed_warning", "resetsAt": 4_102_444_800_u64, "utilization": fraction,
            } }));
            out(assistant("m_u", json!([{ "type": "text", "text": "used" }])));
            out(result("used", "completed"));
            if text == "usage personal" {
                std::thread::sleep(Duration::from_millis(400));
                out(json!({ "type": "rate_limit_event", "rate_limit_info": {
                    "status": "allowed", "resetsAt": 4_102_444_800_u64, "utilization": 0.21,
                } }));
            }
        } else if text == "run rm" {
            // A prompt only a person may answer in guardrails mode, through the bridge.
            out(assistant(
                "m1",
                json!([{ "type": "tool_use", "id": "toolu_rm", "name": "Bash", "input": { "command": "rm -rf build" } }]),
            ));
            let decision = ask("toolu_rm");
            let allowed = decision["behavior"] == "allow";
            out(json!({ "type": "user", "message": { "role": "user", "content": [{
                "type": "tool_result", "tool_use_id": "toolu_rm",
                "content": if allowed { "removed" } else { "denied" }, "is_error": !allowed,
            }] }, "parent_tool_use_id": null }));
            let reply = format!("done: {}", decision["behavior"].as_str().unwrap_or("?"));
            out(assistant("m2", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "control pages" {
            let command = r#"osascript -e 'tell application "Pages" to quit'"#;
            let decision = ask_for("Bash", json!({ "command": command }), "toolu_pages");
            out(assistant("m_app", json!([{ "type": "text", "text": decision.to_string() }])));
            out(result(&decision.to_string(), "completed"));
        } else if text == "read outside" {
            // One read per path the test lists in `outside-paths` (the project folder is this child's cwd).
            let listed = std::fs::read_to_string(std::env::current_dir().unwrap().join("outside-paths")).unwrap();
            let mut answers = Vec::new();
            for (n, path) in listed.lines().filter(|l| !l.is_empty()).enumerate() {
                let id = format!("toolu_out{n}");
                out(assistant(
                    &format!("m_out{n}"),
                    json!([{ "type": "tool_use", "id": id, "name": "Read", "input": { "file_path": path } }]),
                ));
                let decision = ask_read(&id, path);
                let allowed = decision["behavior"] == "allow";
                out(json!({ "type": "user", "message": { "role": "user", "content": [{
                    "type": "tool_result", "tool_use_id": id,
                    "content": if allowed { "read" } else { "denied" }, "is_error": !allowed,
                }] }, "parent_tool_use_id": null }));
                answers.push(decision["behavior"].as_str().unwrap_or("?").to_string());
            }
            let reply = format!("done: {}", answers.join(" "));
            out(assistant("m_outside", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        } else if text == "delegate" || text == "delegate and stop" || text == "delegate in the background" {
            let background = text.ends_with("background");
            let sub = |content: Value, role: &str| {
                let id = if role == "user" { "" } else { "m_sub" };
                json!({ "type": role, "message": { "id": id, "role": role, "model": "claude-haiku-5-5", "content": content }, "parent_tool_use_id": "toolu_agent", "session_id": session })
            };
            let input = json!({ "description": "Read the notes", "prompt": "Read notes.txt and report back", "run_in_background": background });
            out(assistant(
                "m_d1",
                json!([{ "type": "tool_use", "id": "toolu_agent", "name": "Agent", "input": input }]),
            ));
            let notes = json!([{ "type": "tool_use", "id": "toolu_read", "name": "Read", "input": { "file_path": "notes.txt" } }]);
            let read = json!([{ "type": "tool_result", "tool_use_id": "toolu_read", "content": "hello" }]);
            let answer = json!([{ "type": "text", "text": "The notes say hello." }]);
            let delegated = |output: &str| {
                json!({ "type": "user", "message": { "role": "user", "content": [{
                "type": "tool_result", "tool_use_id": "toolu_agent", "content": output }] }, "parent_tool_use_id": null, "session_id": session })
            };
            if background {
                out(delegated("Async agent launched"));
                out(assistant("m_d2", json!([{ "type": "text", "text": "started it" }])));
                out(result("started it", "completed"));
            }
            out(sub(notes, "assistant"));
            out(sub(read, "user"));
            // A test watches the child run, until it says to go on.
            let gate = std::env::current_dir().unwrap().join("go-on");
            while text == "delegate" && !gate.exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            if text == "delegate and stop" {
                while let Some(line) = next_line() {
                    let Ok(m) = serde_json::from_str::<Value>(&line.unwrap_or_default()) else { continue };
                    if m["type"] == "control_request" {
                        out(
                            json!({ "type": "control_response", "response": { "subtype": "success", "request_id": m["request_id"], "response": { "still_queued": [] } } }),
                        );
                        break;
                    }
                }
                out(result("", "aborted_streaming"));
                continue;
            }
            let mut sub_answer = sub(answer, "assistant");
            sub_answer["message"]["id"] = json!("m_sub2");
            out(sub_answer);
            if background {
                out(
                    json!({ "type": "system", "subtype": "task_notification", "task_id": "a1", "tool_use_id": "toolu_agent", "status": "completed", "summary": "" }),
                );
                out(init());
            } else {
                out(delegated("The notes say hello."));
            }
            out(assistant("m_d3", json!([{ "type": "text", "text": "They say hello." }])));
            out(result("They say hello.", "completed"));
        } else if text == "delegate by default and open a PR" {
            // As Claude Code runs an Agent call when sub-agents go to the
            // background by default (#2645): no `run_in_background`, then
            // `task_started` backgrounds it. One of its lines streams before the
            // turn ends; the rest only reach its saved transcript.
            let call = "toolu_bgpr";
            let input = json!({ "description": "Open the PR", "prompt": "Open a PR for the fix" });
            out(assistant("m_b1", json!([{ "type": "tool_use", "id": call, "name": "Agent", "input": input }])));
            out(
                json!({ "type": "system", "subtype": "task_started", "task_id": "a9", "tool_use_id": call, "is_backgrounded": true, "session_id": session }),
            );
            out(
                json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": call,
                "content": "Async agent launched successfully. agentId: a9" }] }, "parent_tool_use_id": null, "session_id": session }),
            );
            let read = json!([{ "type": "tool_use", "id": "toolu_sread", "name": "Read", "input": { "file_path": "notes.txt" } }]);
            out(
                json!({ "type": "assistant", "message": { "id": "m_s1", "role": "assistant", "model": "claude-haiku-5-5", "content": read },
                "parent_tool_use_id": call, "session_id": session }),
            );
            out(assistant("m_b2", json!([{ "type": "text", "text": "Started it." }])));
            out(result("Started it.", "completed"));
            // Claude Code's own copy of the sub-agent's conversation.
            let config = PathBuf::from(std::env::var_os("CLAUDE_CONFIG_DIR").unwrap());
            let dir = config.join("projects").join("C--work-project").join(&session).join("subagents");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("agent-a9.meta.json"), json!({ "toolUseId": call, "finished": true }).to_string())
                .unwrap();
            let at = "2026-11-12T03:55:14.000Z";
            let saved = [
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": "Open a PR for the fix" } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s1", "role": "assistant", "content": read } }),
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_sread", "content": "fix it" }] } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s2", "role": "assistant", "content": [
                    { "type": "tool_use", "id": "toolu_spr", "name": "Bash", "input": { "command": "git push -u origin fix && gh pr create --fill" } }] } }),
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_spr",
                    "content": "https://github.com/owner/repo/pull/21" }] } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s3", "role": "assistant", "content": [{ "type": "text", "text": "Opened it." }] } }),
            ];
            let body: Vec<String> = saved.iter().map(Value::to_string).collect();
            std::fs::write(dir.join("agent-a9.jsonl"), body.join("\n") + "\n").unwrap();
            // The test checks the child still runs after the turn, then says to go on.
            let gate = std::env::current_dir().unwrap().join("go-on");
            while !gate.exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            out(
                json!({ "type": "system", "subtype": "task_notification", "task_id": "a9", "tool_use_id": call, "status": "completed", "summary": "Opened the PR", "session_id": session }),
            );
            out(init());
            out(assistant("m_b3", json!([{ "type": "text", "text": "The PR is open." }])));
            out(result("The PR is open.", "completed"));
        } else if text == "delegate, hit the limit and resume" {
            // A background sub-agent fails on the usage limit; the chat wakes it
            // again with `SendMessage`. As Claude Code 2.1.312 printed it live, its
            // lines still carry the `Agent` call and its notification the `SendMessage` call.
            let (call, send) = ("toolu_lim", "toolu_send");
            let input = json!({ "description": "Part B", "prompt": "Write part B" });
            out(assistant("m_l1", json!([{ "type": "tool_use", "id": call, "name": "Agent", "input": input }])));
            out(
                json!({ "type": "system", "subtype": "task_started", "task_id": "a7", "tool_use_id": call, "is_backgrounded": true, "session_id": session }),
            );
            out(
                json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": call,
                "content": "Async agent launched successfully. agentId: a7" }] }, "parent_tool_use_id": null, "session_id": session }),
            );
            let read = json!([{ "type": "tool_use", "id": "toolu_lread", "name": "Read", "input": { "file_path": "plan.md" } }]);
            out(
                json!({ "type": "assistant", "message": { "id": "m_s1", "role": "assistant", "model": "claude-haiku-5-5", "content": read },
                "parent_tool_use_id": call, "session_id": session }),
            );
            let config = PathBuf::from(std::env::var_os("CLAUDE_CONFIG_DIR").unwrap());
            let dir = config.join("projects").join("C--work-project").join(&session).join("subagents");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("agent-a7.meta.json"), json!({ "toolUseId": call }).to_string()).unwrap();
            let at = "2026-11-24T02:07:20.000Z";
            let mut saved = vec![
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": "Write part B" } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s1", "role": "assistant", "content": read } }),
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_lread", "content": "the plan" }] } }),
            ];
            let write = |saved: &[Value]| {
                let body: Vec<String> = saved.iter().map(Value::to_string).collect();
                std::fs::write(dir.join("agent-a7.jsonl"), body.join("\n") + "\n").unwrap();
            };
            write(&saved);
            out(
                json!({ "type": "system", "subtype": "task_notification", "task_id": "a7", "tool_use_id": call, "status": "failed", "summary": "You've hit your 5-hour limit", "session_id": session }),
            );
            // Hours pass before the chat wakes it: the test has seen it fail.
            let seen = std::env::current_dir().unwrap().join("limit-seen");
            while !seen.exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let message = json!({ "to": "a7", "summary": "Resume part B", "message": "Carry on from the tests." });
            out(assistant(
                "m_l2",
                json!([{ "type": "tool_use", "id": send, "name": "SendMessage", "input": message }]),
            ));
            out(
                json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": send,
                "content": "{\"success\":true,\"message\":\"Resuming agent a7\",\"resumedAgentId\":\"a7\"}" }] }, "parent_tool_use_id": null, "session_id": session }),
            );
            let test = json!([{ "type": "tool_use", "id": "toolu_ltest", "name": "Bash", "input": { "command": "npm test" } }]);
            out(
                json!({ "type": "assistant", "message": { "id": "m_s2", "role": "assistant", "model": "claude-haiku-5-5", "content": test },
                "parent_tool_use_id": call, "session_id": session }),
            );
            saved.extend([
                json!({ "type": "user", "isMeta": true, "timestamp": at, "origin": { "kind": "coordinator" }, "message": { "role": "user",
                    "content": "The coordinator sent a message while you were working:\nCarry on from the tests." } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s2", "role": "assistant", "content": test } }),
                json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_ltest", "content": "passed" }] } }),
                json!({ "type": "assistant", "timestamp": at, "message": { "id": "m_s3", "role": "assistant", "content": [{ "type": "text", "text": "Finished." }] } }),
            ]);
            write(&saved);
            // The test checks the reopened child runs, then says to go on.
            let gate = std::env::current_dir().unwrap().join("go-on");
            while !gate.exists() {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            out(
                json!({ "type": "system", "subtype": "task_notification", "task_id": "a7", "tool_use_id": send, "status": "completed", "summary": "Finished", "session_id": session }),
            );
            out(assistant("m_l3", json!([{ "type": "text", "text": "Part B is done." }])));
            out(result("Part B is done.", "completed"));
        } else if text == "out of tokens" {
            out(result("You've hit your usage limit.", "model_error"));
        } else if text == "hang" {
            out(
                json!({ "type": "stream_event", "event": { "type": "message_start", "message": { "id": "m_h" } }, "parent_tool_use_id": null }),
            );
            out(
                json!({ "type": "stream_event", "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "1\n2" } }, "parent_tool_use_id": null }),
            );
            // Until the interrupt arrives.
            while let Some(line) = next_line() {
                let Ok(m) = serde_json::from_str::<Value>(&line.unwrap_or_default()) else { continue };
                if m["type"] == "control_request" {
                    out(
                        json!({ "type": "control_response", "response": { "subtype": "success", "request_id": m["request_id"], "response": { "still_queued": [] } } }),
                    );
                    break;
                }
            }
            out(
                json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "text", "text": "[Request interrupted by user]" }] }, "parent_tool_use_id": null }),
            );
            out(result("", "aborted_streaming"));
            // As Claude Code 2.1 does about 1.6 s after a fresh launch: a
            // bookkeeping line that lands between turns when the first was stopped.
            std::thread::sleep(std::time::Duration::from_millis(300));
            out(json!({ "type": "system", "subtype": "commands_changed", "session_id": session }));
        } else if text == "task output" {
            // Simulates a Claude Code bash task that streams output via get_task_output.
            // The daemon should poll with control_requests and emit tool_output_chunk events.
            let call_id = "toolu_task1";
            let task_id = "t-stream-1";
            out(assistant(
                "m_to1",
                json!([{ "type": "tool_use", "id": call_id, "name": "Bash", "input": { "command": "npm test" } }]),
            ));
            // task_started tells the daemon to begin polling get_task_output.
            out(json!({ "type": "system", "subtype": "task_started", "task_id": task_id,
                "tool_use_id": call_id, "description": "npm test", "session_id": session }));
            // Respond to get_task_output polls as Claude Code 2.1.333 does: the
            // payload under `response.response`, the last bytes of the output
            // as `output` and the whole size as `total_bytes`. The third reply's
            // window has rolled past "line 1" (a stand-in for the 8 KiB limit).
            let mut written = String::new();
            let mut polls = 0;
            while let Some(line) = next_line() {
                let Ok(m) = serde_json::from_str::<Value>(&line.unwrap_or_default()) else { continue };
                if m["type"] != "control_request" {
                    continue;
                }
                let subtype = m["request"]["subtype"].as_str().unwrap_or_default();
                if subtype == "get_task_output" {
                    let req_id = m["request_id"].as_str().unwrap_or_default();
                    polls += 1;
                    written.push_str(&format!("line {polls}\n"));
                    let window = if polls == 3 { written["line 1\n".len()..].to_string() } else { written.clone() };
                    out(json!({
                        "type": "control_response",
                        "response": { "subtype": "success", "request_id": req_id, "response": {
                            "output": window, "total_bytes": written.len(), "truncated": polls == 3 } }
                    }));
                    if polls == 3 {
                        break;
                    }
                } else {
                    // Any other control_request (stop, etc.): generic success.
                    out(json!({ "type": "control_response",
                        "response": { "subtype": "success", "request_id": m["request_id"], "response": {} } }));
                }
            }
            // Task finished: notify and send the tool result.
            out(json!({ "type": "system", "subtype": "task_notification",
                "task_id": task_id, "tool_use_id": call_id, "status": "completed", "session_id": session }));
            out(json!({ "type": "user", "message": { "role": "user", "content": [{
                "type": "tool_result", "tool_use_id": call_id, "content": "2 passed",
            }] }, "parent_tool_use_id": null }));
            out(assistant("m_to2", json!([{ "type": "text", "text": "tests passed" }])));
            out(result("tests passed", "completed"));
        } else if text.starts_with("handoff probe") {
            let probe = json!({ "handoff": handoff.is_some(), "note": handoff.unwrap_or_default() }).to_string();
            out(assistant("m_h", json!([{ "type": "text", "text": probe }])));
            out(result(&probe, "completed"));
        } else {
            let reply = format!("echo {}: {text}", std::process::id());
            out(assistant("m_e", json!([{ "type": "text", "text": reply }])));
            out(result(&reply, "completed"));
        }
    }
}

/// `%*` / `$*` back into arguments (paths here have no spaces or quotes).
fn split_args(s: &str) -> Vec<String> {
    s.split_whitespace().map(|a| a.trim_matches('"').to_string()).collect()
}

/// A folder with only a fake `claude` (and, with `cli`, a fake `nekko-agent`
/// for the bridge command to find), and the PATH to run nekkod with.
fn fake_bin(name: &str, cli: bool) -> (PathBuf, String) {
    let dir = std::env::temp_dir().join(format!("nekkod-fake-claude-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let exe = std::env::current_exe().unwrap();
    let exe = exe.to_string_lossy();
    let libtest = "--exact fake_claude --nocapture --test-threads=1";
    if cfg!(windows) {
        let script = format!(
            "@echo off\r\nif \"%~1\"==\"--version\" goto version\r\nif \"%~1\"==\"auth\" if exist \"%CLAUDE_CONFIG_DIR%\\fake-auth.json\" goto auth\r\nset {FAKE_CLAUDE}=1\r\nset \"FAKE_CLAUDE_ARGS=%*\"\r\n\"{exe}\" {libtest}\r\nexit /b %errorlevel%\r\n:version\r\necho 2.1.284 (Claude Code)\r\nexit /b 0\r\n:auth\r\nif exist \"%CLAUDE_CONFIG_DIR%\\fake-auth-hold\" (\r\nset {FAKE_CLAUDE}=1\r\nset FAKE_CLAUDE_AUTH_GATE=1\r\n\"{exe}\" {libtest} >nul || exit /b 1\r\n)\r\ntype \"%CLAUDE_CONFIG_DIR%\\fake-auth.json\"\r\n"
        );
        std::fs::write(dir.join("claude.cmd"), script).unwrap();
        if cli {
            std::fs::write(dir.join("nekko-agent.cmd"), "@exit /b 1\r\n").unwrap();
        }
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        (dir.clone(), format!("{};{system}\\System32;{system}", dir.display()))
    } else {
        let script = format!(
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"2.1.284 (Claude Code)\"; exit 0; fi\nif [ \"$1\" = auth ] && [ -f \"$CLAUDE_CONFIG_DIR/fake-auth.json\" ]; then\n  if [ -f \"$CLAUDE_CONFIG_DIR/fake-auth-hold\" ]; then {FAKE_CLAUDE}=1 FAKE_CLAUDE_AUTH_GATE=1 \"{exe}\" {libtest} >/dev/null || exit 1; fi\n  exec cat \"$CLAUDE_CONFIG_DIR/fake-auth.json\"\nfi\n{FAKE_CLAUDE}=1 FAKE_CLAUDE_ARGS=\"$*\" exec \"{exe}\" {libtest}\n"
        );
        write_exec(&dir.join("claude"), &script);
        if cli {
            write_exec(&dir.join("nekko-agent"), "#!/bin/sh\nexit 1\n");
        }
        (dir.clone(), format!("{}:/usr/bin:/bin", dir.display()))
    }
}

#[cfg(unix)]
fn write_exec(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(not(unix))]
fn write_exec(path: &Path, body: &str) {
    std::fs::write(path, body).unwrap();
}

/// A turn rig (the daemon, its data dir and its recorded events) plus the
/// fake `claude` on its PATH.
struct Rig {
    t: TurnRig,
    bin: PathBuf,
}

impl std::ops::Deref for Rig {
    type Target = TurnRig;
    fn deref(&self) -> &TurnRig {
        &self.t
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        // The daemon first, so nothing still runs from the fake's folder.
        let _ = self.t.d.child.kill();
        let _ = self.t.d.child.wait();
        let _ = std::fs::remove_dir_all(&self.bin);
    }
}

fn rig(name: &str, mode: &str, cli: bool) -> Rig {
    rig_env(name, mode, cli, &[])
}

fn rig_env(name: &str, mode: &str, cli: bool, extra: &[(&str, Option<&str>)]) -> Rig {
    rig_with(name, mode, cli, json!({}), extra)
}

/// [`rig_env`], with config for the daemon (a fake GitHub, say).
fn rig_with(name: &str, mode: &str, cli: bool, daemon: Value, extra: &[(&str, Option<&str>)]) -> Rig {
    rig_with_settings(name, mode, cli, daemon, extra, None)
}

fn rig_with_settings(
    name: &str,
    mode: &str,
    cli: bool,
    daemon: Value,
    extra: &[(&str, Option<&str>)],
    settings: Option<Value>,
) -> Rig {
    let data = std::env::temp_dir().join(format!("nekkod-cc-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let workspace = data.join("project");
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::create_dir_all(&workspace).unwrap();
    let session = json!({ "id": "s_cc", "title": "cc", "messages": [], "mode": mode, "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_cc.json"), session.to_string()).unwrap();
    let settings_dir = if let Some(settings) = settings {
        std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
        data.join("profiles/p_personal")
    } else {
        data.clone()
    };
    let (bin, path) = fake_bin(name, cli);
    // An isolated config dir as well: if anything ever ran a real `claude`, it would be signed out.
    let config = data.join("claude-config").to_string_lossy().into_owned();
    let mut env: Vec<(&str, Option<&str>)> =
        vec![("PATH", Some(&path)), ("CLAUDE_CONFIG_DIR", Some(&config)), ("ANTHROPIC_API_KEY", None)];
    env.extend_from_slice(extra);
    let d = start_with_env(&data, daemon, &env);
    let events = record_events(d.port);
    // As in turn_rig_env: boot also writes providers, so let it finish before
    // a fixture replaces them with its Claude account's policy settings.
    boot_settled(&settings_dir);
    Rig { t: TurnRig { data, workspace, d, events }, bin }
}

fn spec(rig: &Rig, turn_id: &str, text: &str) -> Value {
    let provider =
        json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true });
    spec_on(rig, turn_id, text, provider)
}

fn spec_on(rig: &Rig, turn_id: &str, text: &str, provider: Value) -> Value {
    json!({
        "turnId": turn_id,
        "opts": { "sessionId": "s_cc", "providerId": provider["id"], "modelId": "opus", "text": text },
        "allowBrowserControl": false,
        "settings": { "providers": [provider], "defaultChatMode": "guardrails", "unattendedQuestionMinutes": 0 },
        "facts": {
            "workspaces": [{ "id": "w1", "name": "project", "path": rig.workspace.to_string_lossy() }],
            "decide": false, "hooks": false, "connectorSnippets": [], "indexSnippets": [],
            "platform": std::env::consts::OS, "provider": provider, "headers": false,
        },
    })
}

fn saved(rig: &Rig) -> Value {
    serde_json::from_str(&std::fs::read_to_string(rig.data.join("sessions/s_cc.json")).unwrap()).unwrap()
}

fn kinds(events: &[Value]) -> Vec<String> {
    events.iter().filter_map(|e| e["type"].as_str().map(str::to_string)).collect()
}

fn assistant_texts(session: &Value) -> Vec<String> {
    session["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "assistant")
        .filter_map(|m| m["content"].as_str().map(str::to_string))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_turns_on_one_claude_code_process_and_keeps_its_session() {
    let rig = rig("plain", "guardrails", true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "cc1", "hello")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "cc1", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    let k = kinds(&events);
    assert!(k.ends_with(&["usage".into(), "done".into()]), "{k:?}");
    let first = saved(&rig);
    let session_id = first["claudeCodeSessionId"].as_str().expect("the session id is saved").to_string();
    assert_eq!(session_id.len(), 36);
    let replies = assistant_texts(&first);
    assert_eq!(replies.len(), 1);
    assert!(replies[0].ends_with(": hello"), "{replies:?}");
    assert!(first["messages"].as_array().unwrap().last().unwrap()["turnStats"].is_object());
    // What the context gauge shows: Claude Code's own figures, not Nekko's transcript estimate.
    assert_eq!(
        first["claudeCodeContext"],
        json!({ "used": 21_002, "window": 1_000_000, "model": "claude-opus-5-5", "modelId": "opus" })
    );

    // The second turn reuses the same child (same pid) and the same Claude Code session.
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "cc2", "again")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "cc2", "s_cc").await;
    let second = saved(&rig);
    assert_eq!(second["claudeCodeSessionId"], session_id.as_str());
    let replies = assistant_texts(&second);
    let pid = |r: &str| r.split(':').next().unwrap().to_string();
    assert_eq!(pid(&replies[0]), pid(&replies[1]), "{replies:?}");
}

/// Archiving a chat ends its Claude Code child at once, as Delete does, rather
/// than leaving it resident until the idle reap (#4220). Restored, the chat's
/// next message starts a new child that resumes the same Claude Code session.
#[tokio::test(flavor = "multi_thread")]
async fn archiving_a_chat_ends_its_claude_code_child() {
    let rig = rig("archive", "guardrails", true);
    let launches = || std::fs::read_to_string(rig.data.join("claude-config/fake-launches.log")).unwrap_or_default();
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ca1", "hello")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "ca1", "s_cc").await;
    let session_id = saved(&rig)["claudeCodeSessionId"].as_str().unwrap().to_string();
    assert_eq!(launches(), format!("new {session_id}\n"));

    let archive = |at: Value| json!(["s_cc", { "archivedAt": at }]);
    let (status, body) = post(rig.d.port, "session:setOptions", archive(json!(42)), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = post(rig.d.port, "session:setOptions", archive(Value::Null), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");

    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ca2", "again")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ca2", "s_cc").await;
    let after = saved(&rig);
    assert_eq!(after["claudeCodeSessionId"], session_id.as_str(), "the same Claude Code session");
    let replies = assistant_texts(&after);
    let pid = |r: &str| r.split(':').next().unwrap().to_string();
    assert_ne!(pid(&replies[0]), pid(&replies[1]), "the archived child was ended: {replies:?}");
    assert_eq!(launches(), format!("new {session_id}\nresume {session_id}\n"));
}

/// Claude Code's shell commands reach the chat's command log, the agent
/// window's Logs drawer (#3067), with their output; its other tools do not.
#[tokio::test(flavor = "multi_thread")]
async fn claude_codes_shell_commands_reach_the_chats_command_log() {
    let rig = rig("shell", "yolo", true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "sh1", "shell")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "sh1", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    // The log is written on its own thread: give it a moment.
    let path = rig.data.join("sessions/s_cc.commands.log");
    let mut log = String::new();
    for _ in 0..50 {
        log = std::fs::read_to_string(&path).unwrap_or_default();
        if log.contains("3 passed") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(log, "$ npm test\r\n3 passed\r\n");
}

/// Claude Code builds its own system prompt, so the engine's context block
/// never reaches it: an attached file rides in the user message instead, once
/// per Claude Code session.
#[tokio::test(flavor = "multi_thread")]
async fn an_attached_file_reaches_claude_code_once() {
    let rig = rig("attached", "guardrails", true);
    let file = rig.data.join("attachments/s_cc/text-A6CD62CB0B3B-1.txt");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "the attached quarterly numbers").unwrap();
    let file = file.to_string_lossy().to_string();
    let chat = json!({ "id": "s_cc", "title": "cc", "messages": [], "mode": "guardrails", "createdAt": 1, "updatedAt": 1, "attachedPaths": [file] });
    std::fs::write(rig.data.join("sessions/s_cc.json"), chat.to_string()).unwrap();

    let (status, body) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "cc1", "Attached text-A6CD62CB0B3B-1.txt")]), Some(TOKEN))
            .await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "cc1", "s_cc").await;
    let first = saved(&rig);
    let replies = assistant_texts(&first);
    assert!(replies[0].contains("the attached quarterly numbers"), "{replies:?}");
    assert!(replies[0].ends_with("Attached text-A6CD62CB0B3B-1.txt"), "{replies:?}");
    // The transcript keeps what the user sent, not the inlined file.
    let users: Vec<&Value> = first["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user").collect();
    assert_eq!(users[0]["content"], "Attached text-A6CD62CB0B3B-1.txt");
    assert_eq!(first["claudeCodeAttached"], json!({ "session": first["claudeCodeSessionId"], "paths": [file] }));

    // The same Claude Code session already has it.
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "cc2", "and now?")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "cc2", "s_cc").await;
    let replies = assistant_texts(&saved(&rig));
    assert!(!replies[1].contains("the attached quarterly numbers"), "{replies:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_codes_own_plan_is_the_chats_plan() {
    let rig = rig("plan", "guardrails", true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "cp1", "plan")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "cp1", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    assert!(kinds(&events).contains(&"session_meta".into()), "the plan sheet hears of each change");
    let plan = saved(&rig)["agentPlan"].clone();
    let steps: Vec<_> = plan
        .as_array()
        .expect("the plan is saved")
        .iter()
        .map(|s| (s["id"].clone(), s["title"].clone(), s["status"].clone()))
        .collect();
    assert_eq!(
        steps,
        [
            (json!("task_1"), json!("Read the code"), json!("active")),
            (json!("task_2"), json!("Fix it"), json!("pending")),
        ]
    );
    assert_eq!(plan[0]["note"], "Find the parser");
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_codes_compaction_lands_as_the_chats_divider() {
    let rig = rig("compact", "guardrails", true);
    for (turn, text) in [("cm1", "hello"), ("cm2", "/compact")] {
        let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, turn, text)]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let (_, end) = turn_record(&rig, turn, "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
    }
    let session = saved(&rig);
    let messages = session["messages"].as_array().unwrap();
    let divider = messages.iter().find(|m| m["compaction"].is_object()).expect("the compaction is in the transcript");
    assert_eq!(divider["content"], "We said hello.");
    // The first turn's question and reply, and the `/compact` itself.
    assert_eq!(divider["compaction"]["summarized"], 3, "{divider}");
    assert_eq!(
        (divider["compaction"]["by"].clone(), divider["compaction"]["tokensAfter"].clone()),
        (json!("claude-code"), json!(4_600))
    );
    assert!(divider.get("turnStats").is_none(), "a summary is not the turn's reply");
    // The gauge drops to the size after the compaction, with no model call to report it.
    assert_eq!(session["claudeCodeContext"]["used"], 4_600);
}

#[tokio::test(flavor = "multi_thread")]
async fn plan_usage_claude_code_printed_is_its_limits() {
    let rig = rig("usage", "guardrails", true);
    let provider = |id: &str, auth: Value| json!({ "id": id, "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": auth });
    // `cc` has a sign-in nekkod has not read yet (`unknown`), which fails closed.
    let settings = json!({ "providers": [
        provider("cc", json!({})),
        provider("cc_key", json!({ "authSource": "nekko-anthropic-key" })),
    ] });
    write_settings(&rig, settings.clone()).await;
    let port = rig.d.port;
    let read = |id: &'static str| async move {
        post(port, "limits:get", json!([format!("claude-code:{id}")]), Some(TOKEN)).await.1
    };
    assert_eq!(read("cc_key").await, Value::Null, "nothing until Claude Code reports");

    for (turn, configured) in [("cu1", &settings["providers"][0]), ("cu2", &settings["providers"][1])] {
        let spec = spec_on(&rig, turn, "usage", configured.clone());
        let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let (_, end) = turn_record(&rig, turn, "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
    }
    let limits = read("cc_key").await;
    let window = &limits["windows"][0];
    assert_eq!((window["id"].clone(), window["status"].clone()), (json!("session"), json!("warning")), "{limits}");
    assert_eq!(window["usedPercent"].as_f64(), Some(62.0));
    assert_eq!(read("cc").await, Value::Null, "an unread sign-in shows no plan usage");
}

/// One Claude account is connected once, whichever client saves it.
#[tokio::test(flavor = "multi_thread")]
async fn the_same_claude_account_is_not_saved_twice() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let rig = rig_env("same-login", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    let auth = |dir: &Path, org: &str, plan: &str| {
        std::fs::create_dir_all(dir).unwrap();
        let login = json!({ "loggedIn": true, "authMethod": "claude.ai", "email": "me@example.test", "orgId": org, "orgName": org, "subscriptionType": plan });
        std::fs::write(dir.join("fake-auth.json"), login.to_string()).unwrap();
    };
    auth(&rig.data.join("claude-config"), "personal", "max");
    auth(&home.path().join(".claude-account-2"), "personal", "max");
    auth(&home.path().join(".claude-account-3"), "acme", "team");
    let login = |id: &str, account: &str| json!({ "id": id, "kind": "claude-code", "label": id, "baseUrl": "", "enabled": true, "claudeCode": { "account": account } });
    write_settings(&rig, json!({ "providers": [login("usual", "")] })).await;
    let port = rig.d.port;
    for (id, account) in [("same-folder", ""), ("same-login", "account-2")] {
        let (_, body) = post(port, "providers:save", json!([login(id, account)]), Some(TOKEN)).await;
        assert!(body.to_string().contains("already connected"), "{body}");
    }
    // The same email in an organization is another account, and a saved one can still be changed.
    post(port, "providers:save", json!([login("work", "account-3")]), Some(TOKEN)).await;
    let mut off = login("usual", "");
    off["enabled"] = json!(false);
    post(port, "providers:save", json!([off]), Some(TOKEN)).await;
    let (_, list) = post(port, "providers:list", json!([]), Some(TOKEN)).await;
    let mut ids: Vec<&str> = list.as_array().unwrap().iter().filter_map(|p| p["id"].as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["usual", "work"], "{list}");
}

/// Both calls check against the same starting list. The slower call must
/// revalidate against the winner instead of adding the same login again.
#[tokio::test(flavor = "multi_thread")]
async fn concurrent_saves_cannot_add_the_same_claude_login() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let rig = rig_env("concurrent-login", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    let slow_folder = home.path().join(".claude-account-2");
    fake_plan_login(&rig.data.join("claude-config"), "personal");
    fake_plan_login(&slow_folder, "work");
    fake_plan_login(&home.path().join(".claude-account-3"), "work");
    write_settings(&rig, json!({ "providers": [plan_provider("usual", "")] })).await;

    let (port, slow) = (rig.d.port, plan_provider("slow", "account-2"));
    std::fs::write(slow_folder.join("fake-auth-hold"), "").unwrap();
    let slow = tokio::spawn(async move { post(port, "providers:save", json!([slow]), Some(TOKEN)).await });
    wait_for_auth_probe(&slow_folder).await;
    let (status, body) = post(port, "providers:save", json!([plan_provider("first", "account-3")]), Some(TOKEN)).await;
    std::fs::remove_file(slow_folder.join("fake-auth-hold")).unwrap();
    assert_eq!(status, 200, "{body}");
    let (_, refused) = slow.await.unwrap();
    assert!(refused.to_string().contains("already connected"), "{refused}");
    let (_, settings) = post(port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["providers"], json!([plan_provider("usual", ""), plan_provider("first", "account-3")]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_save_stays_in_its_original_profile_during_auth() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let rig = rig_with_settings(
        "profile-login",
        "guardrails",
        true,
        json!({}),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))],
        Some(json!({ "experimental": { "profiles": true } })),
    );
    let slow_folder = home.path().join(".claude-account-2");
    fake_plan_login(&rig.data.join("claude-config"), "personal");
    fake_plan_login(&slow_folder, "work");
    let port = rig.d.port;
    let (status, made) = post(port, "profiles:create", json!([{ "name": "Work", "color": 1 }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{made}");
    let original = made["activeProfileId"].as_str().unwrap();
    let work = made["profile"]["id"].as_str().unwrap();
    write_settings(&rig, json!({ "providers": [plan_provider("usual", "")] })).await;

    std::fs::write(slow_folder.join("fake-auth-hold"), "").unwrap();
    let save = tokio::spawn(async move {
        post(port, "providers:save", json!([plan_provider("new", "account-2")]), Some(TOKEN)).await
    });
    wait_for_auth_probe(&slow_folder).await;
    let (status, switched) = post(port, "profiles:setActive", json!([work]), Some(TOKEN)).await;
    std::fs::remove_file(slow_folder.join("fake-auth-hold")).unwrap();
    assert_eq!(status, 200, "{switched}");
    assert_eq!(switched["activeProfileId"], work);
    let (status, body) = save.await.unwrap();
    assert_eq!(status, 200, "{body}");
    let (_, from) = post(port, "settings:get", json!([{ "profileId": original }]), Some(TOKEN)).await;
    let (_, to) = post(port, "settings:get", json!([{ "profileId": work }]), Some(TOKEN)).await;
    assert_eq!(from["providers"], json!([plan_provider("usual", ""), plan_provider("new", "account-2")]));
    assert_eq!(to["providers"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_save_cannot_recreate_a_profile_deleted_during_auth() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let rig = rig_with_settings(
        "deleted-profile-login",
        "guardrails",
        true,
        json!({}),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))],
        Some(json!({ "experimental": { "profiles": true } })),
    );
    let slow_folder = home.path().join(".claude-account-2");
    fake_plan_login(&slow_folder, "work");
    let port = rig.d.port;
    let (status, made) = post(port, "profiles:create", json!([{ "name": "Work", "color": 1 }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{made}");
    let work = made["profile"]["id"].as_str().unwrap();
    let work_dir = rig.data.join("profiles").join(work);
    let (_, original) = post(port, "settings:get", json!([]), Some(TOKEN)).await;
    let (status, switched) = post(port, "profiles:setActive", json!([work]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{switched}");
    assert!(work_dir.is_dir());
    fake_plan_login(&home.path().join(".claude-personal"), "personal");
    write_settings(&rig, json!({ "providers": [plan_provider("existing", "personal")] })).await;

    let hold = slow_folder.join("fake-auth-hold");
    std::fs::write(&hold, "").unwrap();
    let save = tokio::spawn(async move {
        post(port, "providers:save", json!([plan_provider("new", "account-2")]), Some(TOKEN)).await
    });
    wait_for_auth_probe(&slow_folder).await;
    let (status, deleted) = post(port, "profiles:delete", json!([work]), Some(TOKEN)).await;
    std::fs::remove_file(hold).unwrap();
    assert_eq!(status, 200, "{deleted}");
    let (status, refused) = save.await.unwrap();
    assert_ne!(status, 200, "{refused}");
    assert!(refused.to_string().contains("That profile is gone."), "{refused}");
    assert!(!work_dir.exists(), "the save must not recreate the deleted folder");
    let (_, settings) = post(port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["providers"], original["providers"], "the remaining profile is unchanged");
}

fn plan_provider(id: &str, account: &str) -> Value {
    json!({ "id": id, "kind": "claude-code", "label": id, "baseUrl": "", "enabled": true, "claudeCode": { "account": account } })
}

fn fake_plan_login(dir: &Path, org: &str) {
    std::fs::create_dir_all(dir).unwrap();
    let login = json!({ "loggedIn": true, "authMethod": "claude.ai", "email": "me@example.test", "orgId": org, "subscriptionType": "max" });
    std::fs::write(dir.join("fake-auth.json"), login.to_string()).unwrap();
}

async fn wait_for_auth_probe(dir: &Path) {
    until("Claude Code auth check in progress", Duration::from_secs(10), || async {
        dir.join("fake-auth-started").exists().then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_plan_usage_pushes_and_survives_restart_per_account() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let mut rig = rig_env("usage-restart", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    let config = rig.data.join("claude-config");
    let personal_config = home.path().join(".claude-personal");
    let auth = |dir: &Path, org: &str, plan: &str| {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            dir.join("fake-auth.json"),
            json!({
                "loggedIn": true, "authMethod": "claude.ai", "email": "shared@example.test",
                "orgId": org, "orgName": org, "subscriptionType": plan,
            })
            .to_string(),
        )
        .unwrap();
    };
    auth(&config, "Team", "team");
    auth(&personal_config, "Personal", "max");
    let provider = |id: &str, account: Value| json!({ "id": id, "kind": "claude-code", "label": id, "baseUrl": "", "enabled": true, "claudeCode": account });
    let team = provider("team", json!({}));
    let personal = provider("personal", json!({ "account": "personal" }));
    write_settings(&rig, json!({ "providers": [team.clone(), personal.clone()] })).await;
    let port = rig.d.port;
    let (_, providers) = post(port, "providers:list", json!([]), Some(TOKEN)).await;
    assert_eq!(providers[0]["account"]["scope"], "organization", "{providers}");
    assert_eq!(providers[1]["account"]["scope"], "personal", "{providers}");
    let push = record_channel(port, "limits:updated");
    for (turn, prompt, provider) in [("team-use", "usage", team), ("personal-use", "usage personal", personal)] {
        let (status, body) = post(port, "chat:turn", json!([spec_on(&rig, turn, prompt, provider)]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let (_, end) = turn_record(&rig, turn, "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
    }
    let read = |port, id: &'static str| async move {
        post(port, "limits:get", json!([format!("claude-code:{id}")]), Some(TOKEN)).await.1
    };
    let deadline = Instant::now() + Duration::from_secs(5);
    while push.lock().unwrap().len() < 3 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let events = push.lock().unwrap().clone();
    assert_eq!(events.len(), 3, "{events:?}");
    let team = read(port, "team").await;
    let personal = read(port, "personal").await;
    assert_eq!(team["windows"][0]["usedPercent"].as_f64(), Some(62.0));
    assert_eq!(personal["windows"][0]["usedPercent"].as_f64(), Some(21.0));
    assert_eq!(events[0], json!({ "tokenKey": "claude-code:team", "limits": team }));
    assert_eq!(events[1]["tokenKey"], "claude-code:personal");
    assert_eq!(events[1]["limits"]["windows"][0]["usedPercent"].as_f64(), Some(31.0));
    assert_eq!(events[2], json!({ "tokenKey": "claude-code:personal", "limits": personal }));

    let cached = std::fs::read_to_string(rig.data.join("harness/plan-usage.json")).unwrap();
    assert!(!cached.contains("shared@example.test"));
    let path = if cfg!(windows) {
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        format!("{};{system}\\System32;{system}", rig.bin.display())
    } else {
        format!("{}:/usr/bin:/bin", rig.bin.display())
    };
    let config = config.to_string_lossy();
    let env = [
        ("HOME", Some(h.as_ref())),
        ("USERPROFILE", Some(h.as_ref())),
        ("PATH", Some(path.as_str())),
        ("CLAUDE_CONFIG_DIR", Some(config.as_ref())),
        ("ANTHROPIC_API_KEY", None),
    ];
    drop(rig.t.d.child.stdin.take());
    let _ = rig.t.d.child.wait();
    rig.t.d = start_with_env(&rig.data, json!({}), &env);
    assert_eq!(read(rig.d.port, "team").await, team);
    assert_eq!(read(rig.d.port, "personal").await, personal);
    auth(&personal_config, "Other org", "team");
    post(rig.d.port, "claude:codeStatus", json!(["personal"]), Some(TOKEN)).await;
    assert_eq!(read(rig.d.port, "personal").await, Value::Null, "another login cannot inherit the old snapshot");
    assert_eq!(read(rig.d.port, "team").await, team);
}

fn title_provider(key: bool) -> Value {
    json!({ "id": "cc_title", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true,
        "claudeCode": if key { json!({ "authSource": "nekko-anthropic-key" }) } else { json!({}) } })
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_title_bridge_gates_offering_note_and_execution() {
    let rig = rig("title-gates", "guardrails", true);
    let key = title_provider(true);
    let unknown = title_provider(false);
    for (i, (provider, fields, text, offered, updated)) in [
        (unknown, json!({ "titleAuto": true }), "title probe", false, false),
        (key.clone(), json!({ "titleAuto": false }), "title probe", false, false),
        (key.clone(), json!({}), "title probe", false, false),
        (key.clone(), json!({ "titleAuto": true, "parentSessionId": "parent" }), "title probe", false, false),
        (key.clone(), json!({ "titleAuto": true, "trainingRunId": "training" }), "title probe", false, false),
        (key.clone(), json!({ "titleAuto": true }), "title probe blank", true, false),
        (key, json!({ "titleAuto": true }), "title probe", true, true),
    ]
    .into_iter()
    .enumerate()
    {
        write_settings(&rig, json!({ "providers": [provider.clone()] })).await;
        let mut session =
            json!({ "id": "s_cc", "title": "Placeholder", "messages": [], "createdAt": 1, "updatedAt": 1 });
        session.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        std::fs::write(rig.data.join("sessions/s_cc.json"), session.to_string()).unwrap();
        let turn = format!("title-{i}");
        let (status, body) =
            post(rig.d.port, "chat:turn", json!([spec_on(&rig, &turn, text, provider)]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let (events, end) = turn_record(&rig, &turn, "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
        let saved = saved(&rig);
        let texts = assistant_texts(&saved);
        let reply = texts.last().unwrap_or_else(|| panic!("case {i}: no reply; events={events:?}; saved={saved}"));
        let answer: Value = serde_json::from_str(reply).unwrap();
        assert_eq!(
            answer["probe"],
            json!({ "offered": offered, "note": offered, "systemFlag": false }),
            "case {i}: {answer}"
        );
        assert_eq!(answer["answer"]["ok"], updated, "case {i}: {answer}");
        assert_eq!(saved["title"], if updated { "Fix chat naming" } else { "Placeholder" });
        if updated {
            assert_eq!(saved["titleAuto"], false);
            assert!(events.iter().any(|e| e["type"] == "session_meta"), "{events:?}");
        }
        let users: Vec<_> = saved["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user").collect();
        assert_eq!(users.len(), 1, "no extra naming turn");
        assert_eq!(users[0]["content"], text, "note must not rewrite the saved user prompt");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_title_bridge_rechecks_rename_privacy_and_policy_at_dispatch() {
    for change in ["rename", "incognito", "offline", "policy"] {
        let rig = rig(&format!("title-recheck-{change}"), "guardrails", true);
        let key = title_provider(true);
        write_settings(&rig, json!({ "providers": [key.clone()] })).await;
        let mut session = saved(&rig);
        session["titleAuto"] = json!(true);
        std::fs::write(rig.data.join("sessions/s_cc.json"), session.to_string()).unwrap();
        post(rig.d.port, "chat:turn", json!([spec_on(&rig, "title-held", "title probe hold", key)]), Some(TOKEN)).await;
        let probe: Value = until("the title call to wait", Duration::from_secs(30), || async {
            std::fs::read_to_string(rig.workspace.join("title-ready"))
                .ok()
                .and_then(|text| serde_json::from_str(&text).ok())
        })
        .await;
        assert_eq!(probe["offered"], true, "{change}: {probe}");
        assert_eq!(probe["note"], true, "{change}: {probe}");
        if change == "policy" {
            write_settings(&rig, json!({ "providers": [title_provider(false)] })).await;
        } else {
            let mut session = saved(&rig);
            if change == "rename" {
                session["title"] = json!("My chosen title");
                session["titleAuto"] = json!(false);
            } else {
                session[change] = json!(true);
            }
            std::fs::write(rig.data.join("sessions/s_cc.json"), session.to_string()).unwrap();
        }
        std::fs::write(rig.workspace.join("title-continue"), "go").unwrap();
        turn_record(&rig, "title-held", "s_cc").await;
        let saved = saved(&rig);
        let answer: Value = serde_json::from_str(assistant_texts(&saved).last().unwrap()).unwrap();
        assert_eq!(answer["answer"]["ok"], false, "{change}: {answer}");
        assert_eq!(saved["title"], if change == "rename" { "My chosen title" } else { "cc" });
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn nekkos_note_rides_on_claude_codes_system_prompt_only_where_the_policy_allows() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().to_string_lossy();
    let rig = rig_env("system-note", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    // The default login is a Claude plan; the `unread` account's sign-in cannot be read (`unknown`).
    let config = rig.data.join("claude-config");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("fake-auth.json"),
        json!({ "loggedIn": true, "authMethod": "claude.ai", "email": "me@example.test", "subscriptionType": "max" })
            .to_string(),
    )
    .unwrap();
    let provider = |id: &str, auth: Value| json!({ "id": id, "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": auth });
    let plan = provider("cc", json!({}));
    let key = provider("cc_key", json!({ "authSource": "nekko-anthropic-key" }));
    let unread = provider("cc_unread", json!({ "account": "unread" }));
    write_settings(&rig, json!({ "providers": [plan.clone(), key.clone(), unread.clone()] })).await;
    // Nekko reads the plan sign-in as the app does when it shows the provider.
    let (_, status) = post(rig.d.port, "claude:codeStatus", json!(["cc"]), Some(TOKEN)).await;
    assert_eq!(status["auth"], "subscription", "{status}");
    let received = |turn: &'static str, provider: Value| {
        let rig = &rig;
        async move {
            let (status, body) =
                post(rig.d.port, "chat:turn", json!([spec_on(rig, turn, "design probe", provider)]), Some(TOKEN)).await;
            assert_eq!(status, 200, "{body}");
            let (_, end) = turn_record(rig, turn, "s_cc").await;
            assert_eq!(end["aborted"], false, "{end}");
            serde_json::from_str::<Value>(assistant_texts(&saved(rig)).last().unwrap()).unwrap()
        }
    };

    // On a plan and on an API key, Claude Code's own prompt gains Nekko's note
    // (never replaced), and the message arrives exactly as typed.
    for (turn, provider) in [("sn1", plan), ("sn2", key.clone()), ("sn3", key)] {
        let got = received(turn, provider).await;
        assert_eq!(got["raw"], "design probe", "{turn}: {got}");
        assert_eq!(got["replaced"], false, "{turn}: {got}");
        let note = got["appended"].as_str().unwrap_or_else(|| panic!("{turn}: no note: {got}"));
        assert!(note.starts_with("Nekko note: You are the user's own Claude Code."), "{note}");
        assert!(note.contains("Speak as Claude Code: never call yourself Nekko"), "{note}");
        assert!(note.contains("nekko-designs/") && note.contains("never in reports/") && note.contains("-v2.html"));
        assert!(note.contains("Never sketch an interface, layout or diagram in ASCII"), "{note}");
        assert!(!note.contains('\n'), "one line, for the claude.cmd shim");
    }
    // An unread sign-in fails closed: nothing is added.
    let got = received("sn4", unread).await;
    assert_eq!(got["raw"], "design probe", "{got}");
    assert_eq!(got["appended"], Value::Null, "{got}");
    let users: Vec<String> = saved(&rig)["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "user")
        .map(|m| m["content"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(users, ["design probe"; 4]);
}

#[tokio::test(flavor = "multi_thread")]
async fn nekkos_watch_is_offered_to_claude_code_only_where_the_policy_allows() {
    let rig = rig("watch", "guardrails", true);
    let provider = |id: &str, auth: Value| json!({ "id": id, "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": auth });
    // `cc` has a sign-in nekkod has not read (`unknown`, treated as a plan); `cc_key` runs on an API key.
    let plan = provider("cc", json!({}));
    let key = provider("cc_key", json!({ "authSource": "nekko-anthropic-key" }));
    write_settings(&rig, json!({ "providers": [plan.clone(), key.clone()] })).await;
    let reply = |turn: &'static str| {
        let rig = &rig;
        async move {
            let (_, end) = turn_record(rig, turn, "s_cc").await;
            assert_eq!(end["aborted"], false, "{end}");
            assistant_texts(&saved(rig)).last().cloned().unwrap_or_default()
        }
    };

    // Not offered on a plan, and refused even when called anyway.
    let (status, body) =
        post(rig.d.port, "chat:turn", json!([spec_on(&rig, "cw1", "watch", plan.clone())]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(reply("cw1").await, "no watch tool");
    post(rig.d.port, "chat:turn", json!([spec_on(&rig, "cw2", "watch anyway", plan)]), Some(TOKEN)).await;
    let refused = reply("cw2").await;
    assert_eq!(refused, format!("refused: {NO_BRIDGE}"), "nothing offered, so no bridge to call");
    assert_eq!(post(rig.d.port, "session:watches", json!(["s_cc"]), Some(TOKEN)).await.1, json!([]));

    // On an API key it is offered, arms a durable watch, and the chat lists it.
    post(rig.d.port, "chat:turn", json!([spec_on(&rig, "cw3", "watch", key)]), Some(TOKEN)).await;
    let armed = reply("cw3").await;
    assert!(armed.starts_with("armed: Watch armed: "), "{armed}");
    let watches = post(rig.d.port, "session:watches", json!(["s_cc"]), Some(TOKEN)).await.1;
    assert_eq!(
        (watches[0]["kind"].clone(), watches[0]["status"].clone()),
        (json!("timer"), json!("active")),
        "{watches}"
    );

    // Only a live bridge token reaches it, never the daemon's own or a browser.
    let client = reqwest::Client::new();
    let url = format!("http://127.0.0.1:{}/harness/tool", rig.d.port);
    let res = client.post(&url).bearer_auth(TOKEN).json(&json!({ "name": "agent_watch" })).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 401);
    let res = client.post(&url).bearer_auth("x").header("Origin", "null").json(&json!({})).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 403);
}

/// Reads outside the project come to the bridge as prompts. An approval holds
/// for the rest of the chat: the same file is not asked again.
#[tokio::test(flavor = "multi_thread")]
async fn an_approved_outside_read_stays_allowed_for_the_chat() {
    let rig = rig("outside-grant", "guardrails", true);
    let outside = rig.data.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let a = outside.join("a.txt");
    std::fs::write(&a, "a").unwrap();
    std::fs::write(rig.workspace.join("outside-paths"), format!("{0}\n{0}\n", a.display())).unwrap();
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccO", "read outside")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let asked = wait_pending(rig.d.port, "s_cc", "approval", "toolu_out0").await;
    assert_eq!(asked["call"]["name"], "Read");
    assert!(asked["reason"].as_str().unwrap_or_default().contains("outside this chat's folders"), "{asked}");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_out0", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "ccO", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "done: allow allow");
    // Only the first read was asked; the second, the same file, ran on the grant.
    let (_, trail) = post(rig.d.port, "audit:read", json!(["s_cc"]), Some(TOKEN)).await;
    let decided: Vec<&Value> = trail.as_array().unwrap().iter().filter(|e| e["type"] == "permission").collect();
    assert_eq!(decided.len(), 2, "{trail}");
    assert_eq!(decided[0]["decision"], "approved");
    assert_eq!(decided[1]["decision"], "allowed");
    assert_eq!(decided[1]["by"], json!({ "via": "mode" }));
}

/// "Allow all this session" on an outside prompt opens the chat's other
/// outside paths too, without another prompt.
#[tokio::test(flavor = "multi_thread")]
async fn allow_all_this_session_opens_the_chats_outside_paths() {
    let rig = rig("outside-open", "guardrails", true);
    let outside = rig.data.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let (a, b) = (outside.join("a.txt"), outside.join("b.txt"));
    std::fs::write(&a, "a").unwrap();
    std::fs::write(&b, "b").unwrap();
    std::fs::write(rig.workspace.join("outside-paths"), format!("{}\n{}\n", a.display(), b.display())).unwrap();
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccP", "read outside")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    wait_pending(rig.d.port, "s_cc", "approval", "toolu_out0").await;
    let (status, body) =
        post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_out0", true, "session"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "ccP", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "done: allow allow");
    let (_, trail) = post(rig.d.port, "audit:read", json!(["s_cc"]), Some(TOKEN)).await;
    let decided: Vec<&Value> = trail.as_array().unwrap().iter().filter(|e| e["type"] == "permission").collect();
    assert_eq!(decided.len(), 2, "{trail}");
    assert_eq!(decided[1]["decision"], "allowed", "the other file runs with the boundary off");
}

/// Claude Code's own shell: a command that controls a Mac app is held in No
/// restrictions too, and a no in macOS reaches Claude Code as the reason.
#[tokio::test(flavor = "multi_thread")]
async fn a_claude_code_command_that_controls_an_app_asks_in_the_chat_first() {
    for (macos, word) in [("allow", "allow"), ("deny", "deny")] {
        let rig = rig_env(&format!("app-control-{macos}"), "yolo", true, &[("NEKKO_FAKE_APP_CONTROL", Some(macos))]);
        let (status, body) =
            post(rig.d.port, "chat:turn", json!([spec(&rig, "ccM", "control pages")]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let card = wait_permission(rig.d.port, "s_cc", "ask").await;
        assert_eq!(card["call"]["executedBy"], "claude-code");
        post(rig.d.port, "tool:approve", json!(["s_cc", card["call"]["id"], true]), Some(TOKEN)).await;
        let (_, end) = turn_record(&rig, "ccM", "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
        let said: Value = serde_json::from_str(assistant_texts(&saved(&rig)).last().unwrap()).unwrap();
        assert_eq!(said["behavior"], word, "{said}");
        if macos == "deny" {
            assert!(said["message"].as_str().unwrap().contains("in the macOS window"), "{said}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn permission_prompts_reach_nekko_approvals() {
    let rig = rig("approve", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccA", "run rm")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let approval = wait_pending(rig.d.port, "s_cc", "approval", "toolu_rm").await;
    assert_eq!(approval["call"]["name"], "Bash");
    assert_eq!(approval["call"]["executedBy"], "claude-code");
    assert_eq!(approval["severity"], "high");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_rm", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "ccA", "s_cc").await;
    assert_eq!(end["aborted"], false);
    let k = kinds(&events);
    for kind in ["tool_call", "tool_approval_required", "step", "tool_result", "done"] {
        assert!(k.contains(&kind.to_string()), "{kind} in {k:?}");
    }
    let s = saved(&rig);
    assert_eq!(assistant_texts(&s).last().unwrap(), "done: allow");
    let tool = s["messages"].as_array().unwrap().iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(tool["toolResult"]["output"], "removed");

    // The chat's audit trail keeps the permission, how it was decided and who answered.
    let (_, trail) = post(rig.d.port, "audit:read", json!(["s_cc"]), Some(TOKEN)).await;
    let asked: Vec<&Value> = trail.as_array().unwrap().iter().filter(|e| e["type"] == "permission").collect();
    assert_eq!(asked.len(), 1, "{trail}");
    assert_eq!(asked[0]["tool"], "Bash");
    assert_eq!(asked[0]["executedBy"], "claude-code");
    assert_eq!(asked[0]["decision"], "approved");
    assert_eq!(asked[0]["by"], json!({ "via": "this computer" }));
    assert_eq!(asked[0]["detail"], json!({}), "a Claude Code command line is never kept");

    // Prompts came on Claude Code's own stream: there is no approval route to call.
    let url = format!("http://127.0.0.1:{}/harness/approve", rig.d.port);
    let res = reqwest::Client::new().post(&url).bearer_auth("x").json(&json!({})).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_interrupts_claude_code_and_keeps_the_partial_reply() {
    let rig = rig("stop", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccS", "hang")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    until("the reply to start streaming", Duration::from_secs(30), || async {
        let streamed = rig.events.lock().unwrap().iter().any(|e| e["sessionId"] == "s_cc" && e["type"] == "text");
        streamed.then_some(())
    })
    .await;
    let (status, body) = post(rig.d.port, "chat:abort", json!(["s_cc"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "ccS", "s_cc").await;
    assert_eq!(end["aborted"], true, "{end}");
    let all = &events;
    assert_eq!(all.last().unwrap()["message"], "Stopped", "{all:?}");
    let s = saved(&rig);
    let last = s["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["interrupted"], true, "{last}");
    assert!(last["content"].as_str().unwrap().starts_with("1\n2"));
    assert_eq!(s["turnFailure"]["providerId"], "cc", "{s}");
}

/// Continue after a Stop tells Claude Code to carry on, since its session
/// already holds the prompt. A Stop on another provider's reply, or one that
/// left nothing after the prompt, sends the prompt.
#[tokio::test(flavor = "multi_thread")]
async fn continue_after_a_stop_carries_on_instead_of_resending_the_prompt() {
    let rig = rig("stop-continue", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccC1", "do the work")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccC1", "s_cc").await;
    let resume = |turn: &str| {
        let mut s = spec(&rig, turn, "");
        s["opts"]["resume"] = json!(true);
        s
    };
    for (turn, provider, carries_on) in [("ccC2", "cc", true), ("ccC3", "other", false)] {
        let last = saved(&rig)["messages"].as_array().unwrap().last().unwrap()["id"].clone();
        let stopped = json!({ "message": "Stopped", "afterMessageId": last, "providerId": provider });
        let patch = json!(["s_cc", { "turnFailure": stopped }]);
        let (status, _) = post(rig.d.port, "session:setOptions", patch, Some(TOKEN)).await;
        assert_eq!(status, 200);
        let (status, _) = post(rig.d.port, "chat:turn", json!([resume(turn)]), Some(TOKEN)).await;
        assert_eq!(status, 200);
        turn_record(&rig, turn, "s_cc").await;
        let text = assistant_texts(&saved(&rig)).last().cloned().unwrap_or_default();
        assert_eq!(text.contains("I stopped you before you finished"), carries_on, "{turn}: {text}");
        assert_eq!(text.contains("do the work"), !carries_on, "{turn}: {text}");
    }
}

/// A bookkeeping line Claude Code prints after a Stop's `result` is not work
/// of its own: it opens no wake-up turn, so the chat's next message is
/// answered instead of waiting behind a turn that never ends.
#[tokio::test(flavor = "multi_thread")]
async fn the_message_after_a_stop_is_answered() {
    let rig = rig("stop-next", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccS1", "hang")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    until("the reply to start streaming", Duration::from_secs(30), || async {
        let streamed = rig.events.lock().unwrap().iter().any(|e| e["sessionId"] == "s_cc" && e["type"] == "text");
        streamed.then_some(())
    })
    .await;
    let (status, body) = post(rig.d.port, "chat:abort", json!(["s_cc"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "ccS1", "s_cc").await;
    assert_eq!(end["aborted"], true, "{end}");
    // Past the late `commands_changed`, so the idle watch has read it.
    tokio::time::sleep(Duration::from_millis(800)).await;

    let (status, body) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "ccS2", "after the stop")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    // `aborted` would still read the first turn's Stop: the reply is the check.
    let (_, end) = turn_record(&rig, "ccS2", "s_cc").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let replies = assistant_texts(&saved(&rig));
    assert!(replies.last().is_some_and(|r| r.ends_with(": after the stop")), "{replies:?}");
    assert!(saved(&rig).get("activeRun").is_none_or(Value::is_null), "no turn is left running");
}

/// The chats on disk that are not `s_cc`, for what a sub-agent left.
fn children(rig: &Rig) -> Vec<Value> {
    std::fs::read_dir(rig.data.join("sessions"))
        .unwrap()
        .filter_map(|f| serde_json::from_str::<Value>(&std::fs::read_to_string(f.ok()?.path()).ok()?).ok())
        .filter(|s| s["id"] != "s_cc")
        .collect()
}

async fn the_child_starts(rig: &Rig) -> Value {
    until("the sub-agent's child chat", Duration::from_secs(30), || async {
        children(rig).into_iter().find(|c| c["messages"].as_array().is_some_and(|m| m.len() >= 3))
    })
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sub_agent_is_a_child_chat_to_watch() {
    let rig = rig("subagent", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccD", "delegate")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let child = the_child_starts(&rig).await;
    let id = child["id"].as_str().unwrap().to_string();
    assert_eq!(child["parentSessionId"], "s_cc");
    assert_eq!(child["title"], "Read the notes");
    assert_eq!(child["modelId"], "claude-haiku-5-5", "what it runs on, not the parent's model");
    assert_eq!(child["spawnCallId"], "toolu_agent");
    assert_eq!(child["messages"][0]["content"], "Read notes.txt and report back");
    let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert!(running.as_array().unwrap().contains(&json!(id)), "listed as running: {running}");
    std::fs::write(rig.workspace.join("go-on"), "").unwrap();
    let (_, end) = turn_record(&rig, "ccD", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");

    let done = until("the child to end", Duration::from_secs(30), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == json!(id) && e["type"] == "done").cloned()
    })
    .await;
    assert_eq!(done["stop"], "complete");
    let child = children(&rig).remove(0);
    assert_eq!(child["messages"].as_array().unwrap().last().unwrap()["content"], "The notes say hello.");
    let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert_eq!(running, json!([]));
    // In the parent it is a delegation, with none of the sub-agent's steps.
    let parent = saved(&rig);
    let calls: Vec<&Value> = parent["messages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["toolCalls"].as_array().into_iter().flatten())
        .collect();
    assert_eq!(calls.iter().map(|c| c["name"].clone()).collect::<Vec<_>>(), [json!("spawn_agent")]);
    assert_eq!(assistant_texts(&parent).last().unwrap(), "They say hello.");
    // Claude Code holds the real chat, so a message here could only go astray.
    let mut send = spec(&rig, "ccD2", "more");
    write_settings(&rig, send["settings"].clone()).await;
    send["opts"]["sessionId"] = json!(id);
    let (_, body) = post(rig.d.port, "chat:send", json!([send["opts"]]), Some(TOKEN)).await;
    let refused = until("the refusal", Duration::from_secs(10), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == json!(id) && e["type"] == "error").cloned()
    })
    .await;
    assert!(refused["message"].as_str().unwrap().contains("parent chat"), "{refused} {body}");
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_the_chat_stops_its_sub_agent() {
    let rig = rig("substop", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccD", "delegate and stop")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let id = the_child_starts(&rig).await["id"].clone();
    post(rig.d.port, "chat:abort", json!(["s_cc"]), Some(TOKEN)).await;
    turn_record(&rig, "ccD", "s_cc").await;
    let stopped = until("the child to stop", Duration::from_secs(30), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == id && e["type"] == "error").cloned()
    })
    .await;
    assert_eq!(stopped["message"], "Stopped");
    assert_eq!(saved(&rig)["turnFailure"]["message"], "Stopped", "a reopened chat still offers Retry");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_background_sub_agent_outlives_the_turn_that_started_it() {
    let rig = rig("subbg", "guardrails", true);
    let (status, _) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "ccD", "delegate in the background")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccD", "s_cc").await;
    let id = the_child_starts(&rig).await["id"].clone();
    let done = until("the child to end", Duration::from_secs(30), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == id && e["type"] == "done").cloned()
    })
    .await;
    assert_eq!(done["stop"], "complete");
    let child = children(&rig).remove(0);
    assert_eq!(child["messages"].as_array().unwrap().last().unwrap()["content"], "The notes say hello.");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sub_agent_backgrounded_by_default_keeps_recording_and_is_filled_from_its_saved_transcript() {
    let url = "https://github.com/owner/repo/pull/21";
    let pr = json!({ "number": 21, "state": "open", "title": "Fix", "html_url": url,
        "head": { "ref": "fix", "sha": "a".repeat(40), "repo": { "full_name": "owner/repo" } },
        "base": { "ref": "main", "repo": { "full_name": "owner/repo" } } });
    let (gh, _) = crate::sessions::fake_github_stacks(json!({ "repos/owner/repo/pulls/21": pr })).await;
    let rig = rig_with(
        "subdefault",
        "guardrails",
        true,
        json!({ "githubApiUrl": format!("http://127.0.0.1:{gh}") }),
        &[("NEKKO_GH_PATH", Some("nekko-no-such-gh")), ("GH_TOKEN", None), ("GITHUB_TOKEN", None)],
    );
    let (status, _) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "ccB", "delegate by default and open a PR")]), Some(TOKEN))
            .await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccB", "s_cc").await;
    let child = until("the sub-agent's child chat", Duration::from_secs(30), || async {
        children(&rig).into_iter().find(|c| c["spawnCallId"] == "toolu_bgpr")
    })
    .await;
    let id = child["id"].as_str().unwrap().to_string();
    // The turn that started it is over, and it still runs: it was not swept as stopped.
    let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert!(running.as_array().unwrap().contains(&json!(id)), "still running: {running}");
    std::fs::write(rig.workspace.join("go-on"), "").unwrap();
    let done = until("the child to end", Duration::from_secs(30), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == json!(id) && e["type"] == "done").cloned()
    })
    .await;
    assert_eq!(done["stop"], "complete");
    assert!(
        !rig.events.lock().unwrap().iter().any(|e| e["sessionId"] == json!(id) && e["type"] == "error"),
        "never stopped"
    );
    // Filled from the saved transcript: every step once, the streamed one too.
    let child = children(&rig).into_iter().find(|c| c["id"] == json!(id)).unwrap();
    let messages = child["messages"].as_array().unwrap();
    let calls: Vec<&str> = messages
        .iter()
        .flat_map(|m| m["toolCalls"].as_array().into_iter().flatten())
        .filter_map(|c| c["id"].as_str())
        .collect();
    assert_eq!(calls, ["toolu_sread", "toolu_spr"], "{messages:?}");
    assert_eq!(messages[0]["content"], "Open a PR for the fix", "its task message stays first");
    assert_eq!(messages.last().unwrap()["content"], "Opened it.");
    assert!(child["transcriptFilledAt"].is_u64(), "{child}");
    // And so the chat that started it lists the PR the sub-agent opened (#2642).
    let (_, list) = post(rig.d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let summary = list.as_array().unwrap().iter().find(|s| s["id"] == "s_cc").unwrap().clone();
    assert_eq!(summary["prUrls"], json!([url]), "{summary}");
    let (status, prs) = post(rig.d.port, "pr:sessionList", json!(["s_cc", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{prs}");
    let listed: Vec<&str> = prs.as_array().unwrap().iter().filter_map(|p| p["url"].as_str()).collect();
    assert_eq!(listed, [url], "{prs}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sub_agent_woken_by_send_message_reopens_its_chat_until_it_ends() {
    let rig = rig("subresume", "guardrails", true);
    let (status, _) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "ccR", "delegate, hit the limit and resume")]), Some(TOKEN))
            .await;
    assert_eq!(status, 200);
    let child = until("the sub-agent's child chat", Duration::from_secs(30), || async {
        children(&rig).into_iter().find(|c| c["spawnCallId"] == "toolu_lim")
    })
    .await;
    let id = child["id"].as_str().unwrap().to_string();
    let of_child = |kind: &str| {
        rig.events.lock().unwrap().iter().filter(|e| e["sessionId"] == json!(id) && e["type"] == kind).count()
    };
    until("the limit to end it", Duration::from_secs(30), || async {
        let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
        (of_child("error") > 0 && !running.as_array().unwrap().contains(&json!(id))).then_some(())
    })
    .await;
    std::fs::write(rig.workspace.join("limit-seen"), "").unwrap();
    // Woken again: it runs, and says what the chat asked of it.
    until("the child to run again", Duration::from_secs(30), || async {
        let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
        running.as_array().unwrap().contains(&json!(id)).then_some(())
    })
    .await;
    // The running flag can precede the write of the second request to the saved chat.
    let reopened = until("the resumed request to be saved", Duration::from_secs(30), || async {
        children(&rig).into_iter().find(|c| {
            c["id"] == json!(id)
                && c["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user").count() >= 2
        })
    })
    .await;
    // Its next step may already be there, so this is the last thing asked, not the last message.
    let asked = reopened["messages"].as_array().unwrap().iter().rfind(|m| m["role"] == "user").unwrap().clone();
    assert_eq!(asked["content"], "Carry on from the tests.");
    // Its steps stream while it works, not only once it ends and is filled.
    until("the woken sub-agent's step to stream", Duration::from_secs(30), || async {
        rig.events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["sessionId"] == json!(id) && e["type"] == "tool_call" && e["call"]["id"] == "toolu_ltest")
            .then_some(())
    })
    .await;
    std::fs::write(rig.workspace.join("go-on"), "").unwrap();
    let done = until("the child to end", Duration::from_secs(30), || async {
        rig.events.lock().unwrap().iter().find(|e| e["sessionId"] == json!(id) && e["type"] == "done").cloned()
    })
    .await;
    assert_eq!(done["stop"], "complete");
    // Every step once, from before and after the limit, with the chat's message between.
    let child = children(&rig).into_iter().find(|c| c["id"] == json!(id)).unwrap();
    let messages = child["messages"].as_array().unwrap();
    let calls: Vec<&str> = messages
        .iter()
        .flat_map(|m| m["toolCalls"].as_array().into_iter().flatten())
        .filter_map(|c| c["id"].as_str())
        .collect();
    assert_eq!(calls, ["toolu_lread", "toolu_ltest"], "{messages:?}");
    let asked: Vec<&Value> = messages.iter().filter(|m| m["content"] == "Carry on from the tests.").collect();
    assert_eq!(asked.len(), 1, "{messages:?}");
    assert_eq!(messages.last().unwrap()["content"], "Finished.");
    let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert!(!running.as_array().unwrap().contains(&json!(id)), "ended: {running}");
}

#[tokio::test(flavor = "multi_thread")]
async fn sub_agent_chats_that_ended_short_are_filled_at_startup() {
    let data = std::env::temp_dir().join(format!("nekkod-cc-fillshort-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let config = data.join("claude-config");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    let write =
        |id: &str, chat: Value| std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    write(
        "s_parent",
        json!({ "id": "s_parent", "title": "p", "messages": [], "createdAt": 1, "updatedAt": now,
        "claudeCodeSessionId": "11111111-2222-4333-8444-555555555555" }),
    );
    let task = json!({ "id": "s_short_task", "role": "user", "content": "Open a PR", "createdAt": 1 });
    let streamed = json!({ "id": "a1", "role": "assistant", "content": "",
        "toolCalls": [{ "id": "toolu_r", "name": "Read", "input": {}, "executedBy": "claude-code" }], "createdAt": 2 });
    let child = |id: &str, call: &str| {
        json!({ "id": id, "title": id, "parentSessionId": "s_parent", "claudeCodeSubagent": true, "spawnCallId": call,
            "createdAt": 1, "updatedAt": now - 5, "messages": [task.clone(), streamed.clone()] })
    };
    write("s_short", child("s_short", "toolu_a"));
    // Its saved transcript is another sub-agent's: never used.
    write("s_other", child("s_other", "toolu_b"));
    let dir = config.join("projects/C--work/11111111-2222-4333-8444-555555555555/subagents");
    std::fs::create_dir_all(&dir).unwrap();
    let saved = |calls: &[(&str, &str, &str)]| {
        let mut lines = Vec::new();
        for (id, command, output) in calls {
            lines.push(
                json!({ "type": "assistant", "message": { "id": format!("m_{id}"), "role": "assistant", "content": [
                { "type": "tool_use", "id": id, "name": "Bash", "input": { "command": command } }] } }),
            );
            lines.push(json!({ "type": "user", "message": { "role": "user", "content": [
                { "type": "tool_result", "tool_use_id": id, "content": output }] } }));
        }
        lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")
    };
    std::fs::write(dir.join("agent-x1.meta.json"), json!({ "toolUseId": "toolu_a" }).to_string()).unwrap();
    std::fs::write(
        dir.join("agent-x1.jsonl"),
        saved(&[("toolu_r", "cat a", "a"), ("toolu_pr", "gh pr create --fill", "https://github.com/o/r/pull/5")]),
    )
    .unwrap();
    std::fs::write(dir.join("agent-x2.meta.json"), json!({ "toolUseId": "toolu_b" }).to_string()).unwrap();
    std::fs::write(dir.join("agent-x2.jsonl"), saved(&[("toolu_z", "ls", "x")])).unwrap();
    let path = config.to_string_lossy().into_owned();
    let d = start_with_env(&data, json!({}), &[("CLAUDE_CONFIG_DIR", Some(&path))]);
    let read = |id: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(data.join(format!("sessions/{id}.json"))).unwrap()).unwrap()
    };
    let filled = until("the short chat to be filled", Duration::from_secs(30), || async {
        Some(read("s_short")).filter(|c| c.get("transcriptFilledAt").is_some())
    })
    .await;
    let ids: Vec<&str> = filled["messages"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["toolCalls"].as_array().into_iter().flatten())
        .filter_map(|c| c["id"].as_str())
        .collect();
    assert_eq!(ids, ["toolu_r", "toolu_pr"]);
    assert_eq!(filled["messages"][0]["id"], "s_short_task");
    assert_eq!(filled["updatedAt"], json!(now - 5), "the chat lists do not reorder");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let urls = |id: &str| list.as_array().unwrap().iter().find(|s| s["id"] == id).unwrap()["prUrls"].clone();
    assert_eq!(urls("s_parent"), json!(["https://github.com/o/r/pull/5"]));
    // A saved transcript missing what the chat shows is the wrong one: left as it was.
    let other = read("s_other");
    assert!(other.get("transcriptFilledAt").is_none());
    assert_eq!(other["messages"].as_array().unwrap().len(), 2);
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_turn_is_saved_until_the_next_turn_starts() {
    let rig = rig("failed", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccF", "out of tokens")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (events, _) = turn_record(&rig, "ccF", "s_cc").await;
    let error = events.iter().find(|e| e["type"] == "error").unwrap_or_else(|| panic!("{events:?}"));
    assert_eq!(error["providerId"], "cc", "{error}");

    let session = saved(&rig);
    assert_eq!(session["turnFailure"]["message"], "You've hit your usage limit.", "{session}");
    assert_eq!(session["turnFailure"]["afterMessageId"], session["messages"].as_array().unwrap().last().unwrap()["id"]);

    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccF2", "usage")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccF2", "s_cc").await;
    assert!(saved(&rig).get("turnFailure").is_none());
}

/// Continue on a reply the internet cut off tells Claude Code to carry on,
/// since its session already holds the prompt and the tools that ran; any
/// other Retry sends the prompt as before.
#[tokio::test(flavor = "multi_thread")]
async fn continue_after_a_lost_connection_carries_on_instead_of_resending_the_prompt() {
    const LOST: &str = "Internet reachability lost. Saved progress is retained; select Continue after reconnecting.";
    let rig = rig("lost", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccL1", "do the work")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccL1", "s_cc").await;
    let resume = |turn: &str| {
        let mut s = spec(&rig, turn, "");
        s["opts"]["resume"] = json!(true);
        s
    };
    let fail_with = |message: &str| {
        let last = saved(&rig)["messages"].as_array().unwrap().last().unwrap()["id"].clone();
        json!(["s_cc", { "turnFailure": { "message": message, "afterMessageId": last } }])
    };

    let (status, _) = post(rig.d.port, "session:setOptions", fail_with(LOST), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (status, _) = post(rig.d.port, "chat:turn", json!([resume("ccL2")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccL2", "s_cc").await;
    let last = assistant_texts(&saved(&rig)).last().cloned().unwrap_or_default();
    assert!(last.contains("The internet connection dropped before you finished"), "{last}");
    assert!(!last.contains("do the work"), "{last}");

    let (status, _) = post(rig.d.port, "session:setOptions", fail_with("HTTP 500"), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (status, _) = post(rig.d.port, "chat:turn", json!([resume("ccL3")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccL3", "s_cc").await;
    let last = assistant_texts(&saved(&rig)).last().cloned().unwrap_or_default();
    assert!(last.ends_with(": do the work"), "{last}");
}

/// A new model or permission mode reaches the running Claude Code with its own
/// control requests, as `/model` would: no relaunch, the same process.
#[tokio::test(flavor = "multi_thread")]
async fn a_model_or_mode_change_applies_to_the_running_claude_code() {
    let rig = rig("switch", "guardrails", true);
    let probe = |turn: &'static str| {
        let rig = &rig;
        async move {
            turn_record(rig, turn, "s_cc").await;
            serde_json::from_str::<Value>(assistant_texts(&saved(rig)).last().unwrap()).unwrap()
        }
    };
    post(rig.d.port, "chat:turn", json!([spec(&rig, "sw1", "switch probe")]), Some(TOKEN)).await;
    let first = probe("sw1").await;
    assert_eq!(first["mode"], "default", "{first}");
    assert!(first["model"].as_str().unwrap().contains("opus"), "{first}");

    let (status, body) = post(rig.d.port, "session:setOptions", json!(["s_cc", { "mode": "plan" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let mut next = spec(&rig, "sw2", "switch probe");
    // Another top-tier model, so the sub-agent model (a launch variable) stays.
    next["opts"]["modelId"] = json!("claude-opus-5-1");
    post(rig.d.port, "chat:turn", json!([next]), Some(TOKEN)).await;
    let second = probe("sw2").await;
    assert_eq!(second["pid"], first["pid"], "the same Claude Code, not a relaunch: {second}");
    assert_eq!(second["mode"], "plan", "{second}");
    assert_eq!(second["model"], "claude-opus-5-1", "{second}");
}

/// An incognito chat's Claude Code saves no transcript and uses no memory, so
/// its one process keeps the conversation: an effort change and turning
/// Incognito off reach it live, and the saved chat never names a session that
/// cannot be resumed. Turning Incognito on replaces a process that saves.
#[tokio::test(flavor = "multi_thread")]
async fn an_incognito_chats_claude_code_saves_nothing_and_is_not_replaced() {
    let rig = rig("private", "guardrails", true);
    let key = json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true });
    let turn = |id: &'static str, effort: Option<&'static str>| {
        let (rig, key) = (&rig, key.clone());
        async move {
            let mut s = spec_on(rig, id, &format!("privacy probe {id}"), key);
            if let Some(e) = effort {
                s["opts"]["effort"] = json!(e);
            }
            let (status, body) = post(rig.d.port, "chat:turn", json!([s]), Some(TOKEN)).await;
            assert_eq!(status, 200, "{body}");
            turn_record(rig, id, "s_cc").await;
            let (_, chat) = post(rig.d.port, "session:get", json!(["s_cc"]), Some(TOKEN)).await;
            let chat = if chat.get("messages").is_some() { chat } else { chat["result"].clone() };
            serde_json::from_str::<Value>(assistant_texts(&chat).last().unwrap()).unwrap()
        }
    };
    let set = |patch: Value| {
        let port = rig.d.port;
        async move {
            let (status, body) = post(port, "session:setOptions", json!(["s_cc", patch]), Some(TOKEN)).await;
            assert_eq!(status, 200, "{body}");
        }
    };

    let normal = turn("p1", None).await;
    assert_eq!((&normal["unsaved"], &normal["noMemory"]), (&json!(false), &json!(false)), "{normal}");
    let named = saved(&rig)["claudeCodeSessionId"].clone();
    assert_eq!(named, normal["session"]);

    set(json!({ "incognito": true })).await;
    let private = turn("p2", None).await;
    assert_ne!(private["pid"], normal["pid"], "the process that saves is replaced");
    assert_eq!((&private["unsaved"], &private["noMemory"]), (&json!(true), &json!(true)), "{private}");
    assert_eq!(private["resumed"], true, "it has the chat from before Incognito: {private}");

    set(json!({ "effort": "high" })).await;
    let harder = turn("p3", Some("high")).await;
    assert_eq!(harder["pid"], private["pid"], "a relaunch would lose the conversation: {harder}");

    set(json!({ "incognito": false })).await;
    let kept = turn("p4", Some("high")).await;
    assert_eq!(kept["pid"], private["pid"], "{kept}");
    assert_eq!(saved(&rig)["claudeCodeSessionId"], named, "only the session that can be resumed is named");
}

/// A chat that starts incognito names no Claude Code session, even once
/// Incognito is off and the chat is saved.
#[tokio::test(flavor = "multi_thread")]
async fn an_unsaved_claude_code_session_is_never_named_in_the_chat() {
    let rig = rig("private-new", "guardrails", true);
    let mut chat = saved(&rig);
    chat["incognito"] = json!(true);
    std::fs::write(rig.data.join("sessions/s_cc.json"), chat.to_string()).unwrap();
    post(rig.d.port, "chat:turn", json!([spec(&rig, "n1", "privacy probe n1")]), Some(TOKEN)).await;
    turn_record(&rig, "n1", "s_cc").await;
    assert_eq!(saved(&rig)["messages"], json!([]), "nothing of it is on disk");
    let off = json!(["s_cc", { "incognito": false }]);
    let (status, body) = post(rig.d.port, "session:setOptions", off, Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    post(rig.d.port, "chat:turn", json!([spec(&rig, "n2", "privacy probe n2")]), Some(TOKEN)).await;
    turn_record(&rig, "n2", "s_cc").await;
    let chat = saved(&rig);
    let replies: Vec<Value> = assistant_texts(&chat).iter().map(|t| serde_json::from_str(t).unwrap()).collect();
    assert_eq!(replies.len(), 2, "{chat}");
    assert_eq!(replies[0]["pid"], replies[1]["pid"], "the conversation carries on");
    assert!(chat.get("claudeCodeSessionId").is_none(), "{chat}");
}

/// Permission prompts come on Claude Code's own stream, so a chat that offers
/// no Nekko tools starts no tool bridge at all, and one with no CLI to run the
/// bridge still runs (without Nekko's tools) and still asks.
#[tokio::test(flavor = "multi_thread")]
async fn permissions_come_on_the_stream_and_need_no_bridge() {
    let rig = rig("nobridge", "guardrails", false);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccN", "launch probe")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccN", "s_cc").await;
    let probe: Value = serde_json::from_str(assistant_texts(&saved(&rig)).last().unwrap()).unwrap();
    assert_eq!(probe["promptTool"], "stdio");
    assert_eq!(probe["mcpConfig"], false, "{probe}");

    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccN2", "run rm")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    wait_pending(rig.d.port, "s_cc", "approval", "toolu_rm").await;
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_rm", false]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "ccN2", "s_cc").await;
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "done: deny");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_tool_bridge_that_does_not_connect_leaves_permissions_working() {
    let rig = rig_env("bridgedown", "guardrails", true, &[("FAKE_CLAUDE_BRIDGE_DOWN", Some("1"))]);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccD", "run rm")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    wait_pending(rig.d.port, "s_cc", "approval", "toolu_rm").await;
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_rm", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "ccD", "s_cc").await;
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "done: allow");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wake_up_after_the_turn_is_a_turn_its_prompts_can_wait_in() {
    let rig = rig("wake", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccW", "background")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccW", "s_cc").await;

    // The background command finished and Claude Code went on by itself: its
    // prompt waits for the user instead of being refused, and the chat runs.
    let approval = wait_pending(rig.d.port, "s_cc", "approval", "toolu_wake").await;
    assert_eq!(approval["call"]["executedBy"], "claude-code");
    let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert_eq!(running, json!(["s_cc"]));
    // With no prompt of its own, the wake-up names the end of the turn before
    // it, where a window stops the saved transcript while it streams (#2840).
    let s = saved(&rig);
    let first_end =
        s["messages"].as_array().unwrap().iter().find(|m| m.get("turnStats").is_some()).expect("the first turn's end");
    assert_eq!(s["activeRun"]["afterMessageId"], first_end["id"], "{s}");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_wake", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    until("the wake-up turn to end", Duration::from_secs(30), || async {
        let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
        let s = saved(&rig);
        let last = assistant_texts(&s).last().cloned();
        (running == json!([]) && s.get("activeRun").is_none() && last.as_deref() == Some("woke: allow")).then_some(())
    })
    .await;
    let s = saved(&rig);
    let users = s["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user").count();
    assert_eq!(users, 1, "a wake-up adds no user message");
    until_turn_end_heard(&rig.events, "s_cc").await;
    let events: Vec<Value> = rig.events.lock().unwrap().iter().filter(|e| e["sessionId"] == "s_cc").cloned().collect();
    assert_eq!(kinds(&events).iter().filter(|k| *k == "done").count(), 2, "{:?}", kinds(&events));

    // The next message is answered by its own reply, not one behind.
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccW2", "again")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccW2", "s_cc").await;
    let replies = assistant_texts(&saved(&rig));
    assert!(replies.last().unwrap().ends_with(": again"), "{replies:?}");
}

/// A chat whose mode changed after its turn still shows the wake-up: the
/// child that woke is read as it is, not dropped as out of date over and
/// over while its work goes unseen (#1408).
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_up_after_a_mode_change_still_reaches_the_chat() {
    let rig = rig("wake-mode", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccM", "background-slow")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccM", "s_cc").await;
    let (status, body) = post(rig.d.port, "session:setOptions", json!(["s_cc", { "mode": "plan" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(saved(&rig)["mode"], "plan");

    let approval = wait_pending(rig.d.port, "s_cc", "approval", "toolu_wake").await;
    assert_eq!(approval["call"]["executedBy"], "claude-code");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cc", "toolu_wake", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    until("the wake-up to reach the chat", Duration::from_secs(30), || async {
        let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
        let last = assistant_texts(&saved(&rig)).last().cloned();
        (running == json!([]) && last.as_deref() == Some("woke: allow")).then_some(())
    })
    .await;
    // One wake-up, not a turn started again and again.
    let events: Vec<Value> = rig.events.lock().unwrap().iter().filter(|e| e["sessionId"] == "s_cc").cloned().collect();
    let metas = kinds(&events).iter().filter(|k| *k == "session_meta").count();
    assert!(metas < 10, "{metas} session_meta events: {:?}", kinds(&events));
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_is_not_given_the_shared_directory_only_the_chats_folders() {
    let home = tempfile::tempdir().unwrap();
    let home_path = home.path().canonicalize().unwrap();
    let shared = home_path.join(".nekko");
    std::fs::create_dir(&shared).unwrap();
    let rig = rig_env(
        "shared-directory",
        "guardrails",
        true,
        &[("HOME", home_path.to_str()), ("USERPROFILE", home_path.to_str())],
    );
    let (status, _) =
        post(rig.d.port, "chat:turn", json!([spec(&rig, "shared", "shared directory probe")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (_, end) = turn_record(&rig, "shared", "s_cc").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let msg = saved(&rig)["messages"].as_array().unwrap().last().unwrap().clone();
    let reply: Value = serde_json::from_str(msg["content"].as_str().unwrap()).unwrap();
    // ~/.nekko is outside the chat's folders: Claude Code must ask for it.
    assert_eq!(reply["directories"], json!([]));
    let cwd = Path::new(reply["cwd"].as_str().unwrap()).canonicalize().unwrap();
    assert_eq!(cwd, rig.workspace.canonicalize().unwrap());
}

/// A Claude Agent on a second Claude Code account runs with that account's
/// folder, and a chat that switches account starts a new Claude Code session
/// there instead of resuming one from the other account's folder.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_account_runs_in_its_own_folder_and_a_switch_starts_afresh() {
    let home = std::env::temp_dir().join(format!("nekkod-cc-home-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    let h = home.to_string_lossy().into_owned();
    let rig = rig_env("account", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    let launches = |dir: &Path| std::fs::read_to_string(dir.join("fake-launches.log")).unwrap_or_default();
    let default_dir = rig.data.join("claude-config");
    let work_dir = home.join(".claude-work");
    let work = json!({ "id": "cc-work", "kind": "claude-code", "label": "Claude Agent · Work", "baseUrl": "", "enabled": true, "claudeCode": { "account": "work" } });

    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "a1", "hello")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "a1", "s_cc").await;
    let first = saved(&rig);
    let s1 = first["claudeCodeSessionId"].as_str().unwrap().to_string();
    assert!(first.get("claudeCodeAccount").is_none(), "{first}");
    assert_eq!(launches(&default_dir), format!("new {s1}\n"));

    let (status, _) =
        post(rig.d.port, "chat:turn", json!([spec_on(&rig, "a2", "switched", work.clone())]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "a2", "s_cc").await;
    let second = saved(&rig);
    let s2 = second["claudeCodeSessionId"].as_str().unwrap().to_string();
    assert_ne!(s1, s2, "a session from the other account is never resumed");
    assert_eq!(second["claudeCodeAccount"], "work");
    assert_eq!(launches(&work_dir), format!("new {s2}\n"));

    // Back on the default login: again a new session, in the default folder.
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "a3", "back")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "a3", "s_cc").await;
    let third = saved(&rig);
    assert!(third.get("claudeCodeAccount").is_none(), "{third}");
    let log = launches(&default_dir);
    assert_eq!(log.lines().count(), 2, "{log}");
    assert!(log.lines().all(|l| l.starts_with("new ")), "{log}");
    drop(rig);
    let _ = std::fs::remove_dir_all(&home);
}

/// A chat that switches Claude Code account hands its history to the new
/// session where the Claude policy allows a context note (an API key here):
/// the first message there quotes the chat so far and names its saved file;
/// later messages, and a switch onto a Claude plan, carry nothing.
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_hands_the_chat_over_where_the_policy_allows() {
    let home = std::env::temp_dir().join(format!("nekkod-cc-handoff-home-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    let h = home.to_string_lossy().into_owned();
    let rig = rig_env("handoff", "guardrails", true, &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);
    let provider = |id: &str, cc: Value| json!({ "id": id, "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": cc });
    let key = provider("cc_key", json!({ "authSource": "nekko-anthropic-key" }));
    let work_key = provider("cc_work_key", json!({ "authSource": "nekko-anthropic-key", "account": "work" }));
    let plan = provider("cc", json!({}));
    // The policy reads each provider's auth from the saved settings.
    write_settings(&rig, json!({ "providers": [key.clone(), work_key.clone(), plan.clone()] })).await;
    let probe = |rig: &Rig| -> Value { serde_json::from_str(assistant_texts(&saved(rig)).last().unwrap()).unwrap() };
    let turn = |id: &'static str, text: &'static str, p: Value| {
        let rig = &rig;
        async move {
            let (status, body) = post(rig.d.port, "chat:turn", json!([spec_on(rig, id, text, p)]), Some(TOKEN)).await;
            assert_eq!(status, 200, "{body}");
            turn_record(rig, id, "s_cc").await;
        }
    };

    // The chat's first message has nothing to hand over.
    turn("h1", "handoff probe first", key.clone()).await;
    assert_eq!(probe(&rig)["handoff"], false, "{}", probe(&rig));

    // Switched account: a new session, given the chat so far.
    turn("h2", "handoff probe switched", work_key.clone()).await;
    let got = probe(&rig);
    assert_eq!(got["handoff"], true, "{got}");
    let note = got["note"].as_str().unwrap();
    assert!(note.contains("[User]\nhandoff probe first"), "{note}");
    assert!(note.contains("[Assistant]\n{\"handoff\":false"), "{note}");
    assert!(!note.contains("handoff probe switched"), "the message being sent is not quoted: {note}");
    let file = rig.data.join("sessions").join("s_cc.json");
    assert!(note.contains(&file.display().to_string()), "{note}");

    // The same session carries on: nothing again.
    turn("h3", "handoff probe again", work_key.clone()).await;
    assert_eq!(probe(&rig)["handoff"], false, "{}", probe(&rig));

    // Back onto a Claude plan (an unread sign-in): a new session, but the policy keeps Nekko's words out.
    turn("h4", "handoff probe plan", plan).await;
    assert_eq!(probe(&rig)["handoff"], false, "{}", probe(&rig));
    drop(rig);
    let _ = std::fs::remove_dir_all(&home);
}

/// The effort the chat resolves to is what Claude Code launches with: nothing
/// until one is chosen, a relaunch when it changes, and no flag for a level
/// Claude Code has no name for (a value saved on another provider).
#[tokio::test]
async fn the_chats_effort_reaches_claude_code() {
    let rig = rig("effort", "guardrails", true);
    let provider =
        json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true });
    let workspace = json!({ "id": "w1", "name": "project", "path": rig.workspace.to_string_lossy() });
    write_settings(
        &rig,
        json!({ "providers": [provider], "workspaces": [workspace], "defaultChatMode": "guardrails" }),
    )
    .await;
    let chat = json!({ "id": "s_cc", "title": "cc", "workspaceId": "w1", "messages": [], "mode": "guardrails", "createdAt": 1, "updatedAt": 1 });
    std::fs::write(rig.data.join("sessions/s_cc.json"), chat.to_string()).unwrap();
    let log = rig.data.join("claude-config/fake-efforts.log");
    for (choice, expected) in
        [(None, vec!["none"]), (Some("xhigh"), vec!["none", "xhigh"]), (Some("ultra"), vec!["none", "xhigh", "none"])]
    {
        if let Some(choice) = choice {
            let (status, body) =
                post(rig.d.port, "session:setOptions", json!(["s_cc", { "effort": choice }]), Some(TOKEN)).await;
            assert_eq!(status, 200, "{body}");
        }
        let opts = json!({ "sessionId": "s_cc", "providerId": "cc", "modelId": "opus", "text": "hello" });
        let (status, body) = post(rig.d.port, "chat:send", json!([opts]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let launches = std::fs::read_to_string(&log).unwrap_or_else(|_| panic!("no launch: {}", saved(&rig)));
        assert_eq!(launches.lines().collect::<Vec<_>>(), expected);
    }
}

/// A folder's own Claude Code settings are left out until the user trusts it in
/// the chat; the next message then uses them, and taking the trust back leaves
/// them out again.
#[tokio::test]
async fn trusting_a_folder_in_the_chat_lets_its_settings_in_from_the_next_message() {
    let rig = rig("trust", "guardrails", true);
    std::fs::create_dir_all(rig.workspace.join(".git")).unwrap();
    std::fs::create_dir_all(rig.workspace.join(".claude")).unwrap();
    std::fs::write(rig.workspace.join(".claude/settings.json"), r#"{"env":{"A":"1"}}"#).unwrap();
    let provider =
        json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true });
    let workspace = json!({ "id": "w1", "name": "project", "path": rig.workspace.to_string_lossy() });
    write_settings(
        &rig,
        json!({ "providers": [provider], "workspaces": [workspace], "defaultChatMode": "guardrails" }),
    )
    .await;
    let chat = json!({ "id": "s_cc", "title": "cc", "workspaceId": "w1", "messages": [], "mode": "guardrails", "createdAt": 1, "updatedAt": 1 });
    std::fs::write(rig.data.join("sessions/s_cc.json"), chat.to_string()).unwrap();
    let send = async || {
        let opts = json!({ "sessionId": "s_cc", "providerId": "cc", "modelId": "opus", "text": "hello" });
        let (status, body) = post(rig.d.port, "chat:send", json!([opts]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let log = std::fs::read_to_string(rig.data.join("claude-config/fake-sources.log")).unwrap();
        log.lines().map(str::to_string).collect::<Vec<_>>()
    };
    let trust = async |channel: &str, args: Value| post(rig.d.port, channel, args, Some(TOKEN)).await;

    assert_eq!(send().await, ["user"]);
    assert_eq!(saved(&rig)["connectivityNotices"][0]["kind"], "folderSettings");
    let (status, asked) = trust("claude:folderTrust", json!(["s_cc"])).await;
    assert_eq!(status, 200, "{asked}");
    let folder = asked["waiting"][0]["folder"].clone();
    assert_eq!(asked["waiting"].as_array().unwrap().len(), 1, "{asked}");

    // Only what the chat was shown can be trusted.
    let (status, _) = trust("claude:trustFolder", json!(["s_cc", rig.data.to_string_lossy(), true])).await;
    assert_ne!(status, 200);
    let (status, done) = trust("claude:trustFolder", json!(["s_cc", folder, true])).await;
    assert_eq!((status, &done["waiting"]), (200, &json!([])), "{done}");
    assert_eq!(send().await, ["user", "all"]);

    let (_, done) = trust("claude:trustFolder", json!([null, done["trusted"][0], false])).await;
    assert_eq!(done["trusted"], json!([]), "{done}");
    assert_eq!(send().await, ["user", "all", "user"]);
}

/// After a turn's Done the chat can tell Claude Code still runs background
/// tasks: the count is published as it changes and kept for
/// `claude:backgroundTasks`, also when the chat's mode changed meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn background_tasks_are_counted_after_done() {
    let rig = rig("wakemode", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccM", "background later")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccM", "s_cc").await;
    let (status, body) = post(rig.d.port, "session:setOptions", json!(["s_cc", { "mode": "yolo" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(saved(&rig)["mode"], "yolo");
    // After the turn's Done the chat can tell Claude Code still works.
    let (_, tasks) = post(rig.d.port, "claude:backgroundTasks", json!([]), Some(TOKEN)).await;
    assert_eq!(tasks, json!({ "s_cc": 1 }));
    // A task that is not watching anything leaves the chat out of Watching.
    let (_, summaries) = post(rig.d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(summaries[0]["backgroundWatchCount"], 0);
    std::fs::write(rig.workspace.join("wake-now"), "").unwrap();
    until("the wake-up turn to land", Duration::from_secs(30), || async {
        let (_, running) = post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await;
        let s = saved(&rig);
        let last = assistant_texts(&s).last().cloned();
        (running == json!([]) && last.as_deref() == Some("woke later")).then_some(())
    })
    .await;
    // One turn for the message and one for the wake-up, not a stream of empty ones.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let events: Vec<Value> = rig.events.lock().unwrap().iter().filter(|e| e["sessionId"] == "s_cc").cloned().collect();
    assert_eq!(kinds(&events).iter().filter(|k| *k == "done").count(), 2, "{:?}", kinds(&events));
    let background: Vec<&Value> = events.iter().filter(|e| e["type"] == "claude_code_background").collect();
    let counts: Vec<&Value> = background.iter().map(|e| &e["tasks"]).collect();
    // Started, then its notification marks it completed while it is still
    // listed (the chat shows the finished row before it drops off, #3793), then none.
    assert_eq!(counts, [&json!(1), &json!(1), &json!(0)]);
    assert_eq!(background[1]["items"][0]["status"], "completed", "{:?}", background[1]);
    let (_, tasks) = post(rig.d.port, "claude:backgroundTasks", json!([]), Some(TOKEN)).await;
    assert_eq!(tasks, json!({}));
}

/// A chat whose agent was asked to watch something, with no Nekko watch armed:
/// its summary counts the background watcher until the task ends.
#[tokio::test(flavor = "multi_thread")]
async fn a_background_watcher_is_in_the_chat_summary_until_it_ends() {
    let rig = rig("watchlater", "guardrails", true);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "ccW", "watch later")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccW", "s_cc").await;
    until("the watcher to be counted", Duration::from_secs(30), || async {
        let (_, summaries) = post(rig.d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
        (summaries[0]["backgroundWatchCount"] == 1).then_some(())
    })
    .await;
    let (_, summaries) = post(rig.d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(summaries[0]["activeWatchCount"], 0);
    std::fs::write(rig.workspace.join("wake-now"), "").unwrap();
    until("the watcher to end", Duration::from_secs(30), || async {
        let (_, summaries) = post(rig.d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
        (summaries[0]["backgroundWatchCount"] == 0).then_some(())
    })
    .await;
}

/// The chat lists its background watcher beside Nekko's own, and cancelling it
/// between turns stops that one task without waking the chat: Claude Code
/// starts no turn for a task it was told to stop, so one opened for it would
/// never end, and the next message would wait behind it.
#[tokio::test(flavor = "multi_thread")]
async fn a_background_watcher_can_be_cancelled_while_the_chat_is_idle() {
    let rig = rig("watchstop", "guardrails", true);
    let port = rig.d.port;
    let (status, _) = post(port, "chat:turn", json!([spec(&rig, "ccS", "watch until stopped")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    turn_record(&rig, "ccS", "s_cc").await;
    let watches = || async move { post(port, "session:watches", json!(["s_cc"]), Some(TOKEN)).await.1 };
    let listed = watches().await;
    assert_eq!(listed.as_array().map(Vec::len), Some(1), "{listed}");
    assert_eq!(listed[0]["kind"], "background");
    assert_eq!(listed[0]["name"], "Wait for the deploy");
    assert!(listed[0]["startedAt"].as_u64().is_some_and(|at| at > 0));
    // Another chat cannot cancel it, and an unknown id is refused.
    for args in [json!(["s_other", "toolu_wu"]), json!(["s_cc", "toolu_nope"])] {
        assert_ne!(post(port, "session:cancelWatch", args, Some(TOKEN)).await.0, 200);
    }
    let (status, body) = post(port, "session:cancelWatch", json!(["s_cc", "toolu_wu"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    until("the watcher to go", Duration::from_secs(10), || async { (watches().await == json!([])).then_some(()) })
        .await;
    let (_, summaries) = post(port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(summaries[0]["backgroundWatchCount"], 0);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(post(port, "chat:running", json!([]), Some(TOKEN)).await.1, json!([]), "the chat stays idle");
    let (status, _) = post(port, "chat:turn", json!([spec(&rig, "ccS2", "hello")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (_, end) = turn_record(&rig, "ccS2", "s_cc").await;
    assert_eq!(end["aborted"], false, "the next message is answered: {end}");
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_code_compacting_reaches_the_chat_as_it_runs() {
    let rig = rig("compacting", "guardrails", true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "cf1", "compact first")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "cf1", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");
    let states: Vec<_> =
        events.iter().filter(|e| e["type"] == "claude_code_compacting").map(|e| e["state"].clone()).collect();
    assert_eq!(states, [json!("running"), json!("done")]);
    let k = kinds(&events);
    assert!(k.ends_with(&["usage".into(), "done".into()]), "{k:?}");
}

/// The picture tools reach a Claude Code chat only where the Claude policy's
/// `nekko_tools` row is enabled for its sign-in (an API key here) and a
/// picture model is ready; elsewhere (an unread sign-in, which counts as a
/// plan) they are neither listed nor run, even when called.
#[tokio::test(flavor = "multi_thread")]
async fn picture_tools_reach_claude_code_only_where_the_policy_allows_them() {
    let rig = rig("pictures", "guardrails", true);
    let model = rig.data.join("models/image/acme_sd/tiny-sd.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, crate::engine::tiny_gguf("sd1", "Tiny SD")).unwrap();
    let sd_dir = rig.data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    let engine = json!({ "buildId": "fake", "binPath": crate::engine::fake_sd(), "version": "fake" });
    std::fs::write(sd_dir.join("engine.json"), engine.to_string()).unwrap();
    let provider = |id: &str, auth: Value| json!({ "id": id, "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": auth });
    let key = provider("cc_key", json!({ "authSource": "nekko-anthropic-key" }));
    let unread = provider("cc", json!({}));
    for (i, (p, allowed)) in [(unread, false), (key, true)].into_iter().enumerate() {
        write_settings(
            &rig,
            json!({
                "providers": [p.clone()],
                "engineBinPath": crate::engine::fake_llama(),
                "engine": { "port": free_port(), "modelFolders": [] },
            }),
        )
        .await;
        let turn = format!("pic-{i}");
        let (status, body) =
            post(rig.d.port, "chat:turn", json!([spec_on(&rig, &turn, "picture probe", p)]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        let (events, end) = turn_record(&rig, &turn, "s_cc").await;
        assert_eq!(end["aborted"], false, "{end}");
        let saved = saved(&rig);
        let reply = assistant_texts(&saved).last().cloned().unwrap_or_else(|| panic!("case {i}: no reply; {events:?}"));
        let probe: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(probe["offered"], allowed, "case {i}: {probe}");
        assert_eq!(probe["answer"]["ok"], allowed, "case {i}: {probe}");
        if allowed {
            let text = probe["answer"]["text"].as_str().unwrap();
            assert!(text.starts_with("Made the picture with Tiny SD (256x256) on this computer."), "{text}");
            assert!(text.contains("Kept at "), "{text}");
            let images = probe["answer"]["images"].as_array().unwrap();
            assert_eq!(images.len(), 1, "{probe}");
            let kept: Vec<_> = std::fs::read_dir(rig.data.join("agent-pictures/s_cc")).unwrap().collect();
            assert_eq!(kept.len(), 1, "the picture is kept in Nekko's data, not the project");
            assert!(
                std::fs::read_dir(&rig.workspace).unwrap().all(|e| !e
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".png"))
            );
        } else {
            assert_eq!(probe["answer"]["error"], NO_BRIDGE, "nothing offered, so no bridge to call: {probe}");
        }
    }
    post(rig.d.port, "engine:stop", json!([]), Some(TOKEN)).await;
}

fn files_under(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries.flatten().flat_map(|e| if e.path().is_dir() { files_under(&e.path()) } else { vec![e.path()] }).collect()
}

/// In a Video chat, a clip Claude Code asks for starts from the photo just sent: the bridge finds it in
/// the saved turn.
#[tokio::test(flavor = "multi_thread")]
async fn a_video_chats_photo_reaches_the_clip_claude_code_starts() {
    let rig = rig("clip-photo", "guardrails", true);
    let model = rig.data.join("models/image/QuantStack_Wan2.2-TI2V-5B-GGUF/Wan2.2-TI2V-5B-Q4_K_M.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, crate::engine::tiny_gguf("wan2", "Wan2.2 TI2V 5B")).unwrap();
    let shared = rig.data.join("models/.companions/image");
    std::fs::create_dir_all(&shared).unwrap();
    for f in ["vae-wan2.2.safetensors", "t5xxl-umt5-xxl-q8_0.gguf"] {
        std::fs::write(shared.join(f), "x").unwrap();
    }
    let sd_dir = rig.data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    let engine = json!({ "buildId": "fake", "binPath": crate::engine::fake_sd(), "version": "fake" });
    std::fs::write(sd_dir.join("engine.json"), engine.to_string()).unwrap();
    let key = json!({ "id": "cc_key", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true,
        "claudeCode": { "authSource": "nekko-anthropic-key" } });
    write_settings(
        &rig,
        json!({ "providers": [key.clone()], "engineBinPath": crate::engine::fake_llama(),
            "engine": { "port": free_port(), "modelFolders": [] } }),
    )
    .await;
    post(rig.d.port, "session:setOptions", json!(["s_cc", { "chatType": "video" }]), Some(TOKEN)).await;
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1sAAAAASUVORK5CYII=";
    for (turn, images, first) in [("clip-0", json!([]), "-"), ("clip-1", json!([png]), png)] {
        let mut spec = spec_on(&rig, turn, "clip probe", key.clone());
        spec["opts"]["images"] = images;
        let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
        turn_record(&rig, turn, "s_cc").await;
        let texts = assistant_texts(&saved(&rig));
        let answer: Value = serde_json::from_str(texts.last().unwrap()).unwrap_or_else(|_| panic!("{turn}: {texts:?}"));
        assert_eq!(answer["ok"], true, "{turn}: {answer}");
        // The fake engine's clip is the request it was sent, ending in its first frame.
        let end = format!("|webp|{first}");
        let mut made = false;
        for _ in 0..100 {
            made = files_under(&rig.data).iter().any(|f| std::fs::read(f).is_ok_and(|b| b.ends_with(end.as_bytes())));
            if made {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(made, "{turn}: no clip asked for with {end}");
    }
    post(rig.d.port, "engine:stop", json!([]), Some(TOKEN)).await;
}

/// The daemon polls get_task_output while a Claude Code bash task runs and
/// publishes tool_output_chunk agent events with only the new bytes each time.
/// When the task ends (task_notification) the events stop.
#[tokio::test(flavor = "multi_thread")]
async fn daemon_polls_task_output_and_emits_chunks() {
    let rig = rig("task-output", "yolo", true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(&rig, "to1", "task output")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "to1", "s_cc").await;
    assert_eq!(end["aborted"], false, "{end}");

    // At least one tool_output_chunk event should have been published.
    let chunks: Vec<&Value> = events.iter().filter(|e| e["type"] == "tool_output_chunk").collect();
    assert!(!chunks.is_empty(), "expected tool_output_chunk events; got: {events:?}");
    // All chunks must reference the same tool call id.
    let call_ids: std::collections::HashSet<_> =
        chunks.iter().map(|e| e["toolCallId"].as_str().unwrap_or_default()).collect();
    assert_eq!(call_ids.len(), 1, "chunks mixed across calls: {call_ids:?}");
    // Every line once, in order: nothing repeated when the window rolled.
    let full: String = chunks.iter().filter_map(|e| e["chunk"].as_str()).collect();
    assert_eq!(full, "line 1\nline 2\nline 3\n");
}

/// Stopping the daemon ends Claude Code too. That is a restart, not a reply that
/// failed: the next launch says so, and never repeats what Claude Code logged.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_reply_the_daemon_s_own_stop_cuts_off_is_interrupted_not_failed() {
    let mut rig = rig("stop-cuts", "guardrails", true);
    let port = rig.d.port;
    let provider = json!({ "id": "cc", "kind": "claude-code", "label": "cc", "baseUrl": "", "enabled": true });
    let (status, body) =
        post(port, "chat:turn", json!([spec_on(&rig, "t_cut", "cut off", provider)]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let ready = rig.workspace.join("cut-ready");
    until("half a reply", Duration::from_secs(20), || async { ready.exists().then_some(()) }).await;
    // Written by Claude Code, and read by the daemon: a stop in between has no reply to cut.
    until("the reply to start streaming", Duration::from_secs(30), || async {
        let streamed = rig.events.lock().unwrap().iter().any(|e| e["sessionId"] == "s_cc" && e["type"] == "text");
        streamed.then_some(())
    })
    .await;

    // SAFETY: signalling our own child.
    unsafe { libc::kill(rig.d.child.id() as i32, libc::SIGTERM) };
    rig.t.d.child.wait().unwrap();
    let saved = |rig: &Rig| -> Value {
        serde_json::from_slice(&std::fs::read(rig.data.join("sessions/s_cc.json")).unwrap()).unwrap()
    };
    let stopped = saved(&rig);
    assert!(stopped.get("turnFailure").is_none(), "{}", stopped["turnFailure"]);
    assert!(stopped["activeRun"].is_object(), "the next launch still has to see the cut: {stopped}");
    // Kept by the stop itself, not by whether Claude Code was seen to end first.
    assert!(stopped["messages"].to_string().contains("half a reply"), "{stopped}");

    rig.t.d = start_with(&rig.data);
    until("the interrupted reply", Duration::from_secs(20), || async {
        saved(&rig).get("activeRun").is_none().then_some(())
    })
    .await;
    let after = saved(&rig);
    let last = after["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((&last["role"], &last["interrupted"]), (&json!("assistant"), &json!(true)), "{last}");
    assert_eq!(after["messages"].to_string().matches("half a reply").count(), 1, "{after}");
    assert!(after.get("turnFailure").is_none() && !after.to_string().contains("unrecognized_model"), "{after}");
}

/// Stop the daemon as the app does and start it again on the same data.
#[cfg(unix)]
fn restart(rig: &mut Rig) {
    // SAFETY: signalling our own child.
    unsafe { libc::kill(rig.t.d.child.id() as i32, libc::SIGTERM) };
    rig.t.d.child.wait().unwrap();
    let path = format!("{}:/usr/bin:/bin", rig.bin.display());
    let config = rig.data.join("claude-config").to_string_lossy().into_owned();
    let env = [("PATH", Some(&*path)), ("CLAUDE_CONFIG_DIR", Some(&*config)), ("ANTHROPIC_API_KEY", None)];
    rig.t.d = start_with_env(&rig.data, json!({}), &env);
}

/// A chat waiting for a background command, across a restart. Returns the command's process.
#[cfg(unix)]
async fn waiting_through_a_restart(rig: &mut Rig, auth: Value) -> i32 {
    let provider = json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "baseUrl": "", "enabled": true, "claudeCode": auth });
    let workspace = json!({ "id": "w1", "name": "project", "path": rig.workspace.to_string_lossy() });
    write_settings(rig, json!({ "providers": [provider.clone()], "workspaces": [workspace] })).await;
    let chat = json!({ "id": "s_cc", "title": "cc", "workspaceId": "w1", "messages": [], "mode": "guardrails", "providerId": "cc", "modelId": "opus", "createdAt": 1, "updatedAt": 1 });
    std::fs::write(rig.data.join("sessions/s_cc.json"), chat.to_string()).unwrap();
    let (status, body) =
        post(rig.d.port, "chat:turn", json!([spec_on(rig, "kw1", "keep waiting", provider)]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(rig, "kw1", "s_cc").await;
    let started = rig.workspace.join("started");
    let pid = until("the command to start", Duration::from_secs(10), || async {
        std::fs::read_to_string(&started).ok()?.trim().parse::<i32>().ok()
    })
    .await;

    restart(rig);
    // SAFETY: signal 0 only asks whether the process is there.
    assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "the command outlives the daemon");
    let listed = post(rig.d.port, "session:watches", json!(["s_cc"]), Some(TOKEN)).await.1;
    assert_eq!(listed.as_array().map(Vec::len), Some(1), "{listed}");
    assert_eq!(
        (&listed[0]["id"], &listed[0]["kind"], &listed[0]["name"], &listed[0]["status"]),
        (&json!("toolu_kw"), &json!("background"), &json!("Wait for CI"), &json!("active")),
        "{listed}"
    );
    pid
}

#[cfg(unix)]
fn last_message(rig: &Rig) -> Value {
    saved(rig)["messages"].as_array().unwrap().last().unwrap().clone()
}

/// A restart loses nothing a chat waits for: the same command carries on, no
/// message is sent for it, and its end is one turn with what it printed (#6391).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_background_command_carries_on_through_a_restart_and_then_wakes_its_chat() {
    let mut rig = rig("kept-key", "guardrails", true);
    waiting_through_a_restart(&mut rig, json!({ "authSource": "nekko-anthropic-key" })).await;
    let before = saved(&rig)["messages"].as_array().unwrap().len();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(saved(&rig)["messages"].as_array().unwrap().len(), before, "nothing is sent while it waits");

    std::fs::write(rig.workspace.join("ci-done"), "").unwrap();
    until("the chat to be woken", Duration::from_secs(60), || async {
        let all = saved(&rig)["messages"].as_array().unwrap().clone();
        (all.len() > before + 1 && all.last().unwrap()["role"] == "assistant").then_some(())
    })
    .await;
    let all = saved(&rig)["messages"].as_array().unwrap().clone();
    let wake = all[before]["content"].as_str().unwrap();
    assert!(wake.starts_with("[Agent watch toolu_kw]\nWait for CI: ended.") && wake.contains("CI passed"), "{wake}");
    assert_eq!(std::fs::read_to_string(rig.workspace.join("started")).unwrap().lines().count(), 1, "run once");
    let launches = std::fs::read_to_string(rig.data.join("claude-config/fake-launches.log")).unwrap();
    assert!(launches.lines().last().unwrap().starts_with("resume"), "{launches}");
}

/// On a plan Nekko starts no turn by itself: the result waits in the chat with Continue.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn on_a_plan_a_kept_commands_result_waits_for_continue() {
    let mut rig = rig("kept-plan", "guardrails", true);
    waiting_through_a_restart(&mut rig, json!({})).await;
    std::fs::write(rig.workspace.join("ci-done"), "").unwrap();
    until("the result to reach the chat", Duration::from_secs(60), || async {
        saved(&rig)["turnFailure"].is_object().then_some(())
    })
    .await;
    let last = last_message(&rig);
    assert_eq!((&last["role"], &saved(&rig)["turnFailure"]["afterMessageId"]), (&json!("user"), &last["id"]));
    assert!(last["content"].as_str().unwrap().contains("CI passed"), "{last}");
    assert_eq!(post(rig.d.port, "chat:running", json!([]), Some(TOKEN)).await.1, json!([]));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_kept_command_can_be_cancelled_after_the_restart() {
    let mut rig = rig("kept-cancel", "guardrails", true);
    let pid = waiting_through_a_restart(&mut rig, json!({})).await;
    let (status, body) = post(rig.d.port, "session:cancelWatch", json!(["s_cc", "toolu_kw"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    until("the command to end", Duration::from_secs(5), || async {
        // SAFETY: signal 0 only asks whether the process is there.
        (unsafe { libc::kill(pid, 0) } != 0).then_some(())
    })
    .await;
    assert!(last_message(&rig)["content"].as_str().unwrap().contains("waiting for CI"), "the chat is not woken");
}
