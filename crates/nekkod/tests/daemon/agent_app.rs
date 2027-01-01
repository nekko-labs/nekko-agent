//! Agent-app chats end to end: the real `nekkod`, with this test binary re-run
//! as a fake `opencode acp` (behind a `.cmd` / sh wrapper on a PATH that holds
//! nothing else of the user's), so the dispatch, the saved transcript and
//! session id, approvals, Stop, resume and the unattended gate are exercised
//! without ever starting a real agent app or touching anyone's sign-in.
//! The fake is `nekko_acp::fake`; its script is in that module's docs.

use crate::common::*;
use std::path::{Path, PathBuf};

const FAKE: &str = "NEKKO_ACP_FAKE";

/// Not a test of its own: with the env var set, this process is the agent app.
pub fn fake_acp_agent() {
    if std::env::var(FAKE).is_err() {
        return;
    }
    tokio::runtime::Runtime::new().unwrap().block_on(nekko_acp::fake::main());
}

/// A folder with only a fake `opencode`, and the PATH to run nekkod with.
fn fake_bin(name: &str) -> (PathBuf, String) {
    let dir = std::env::temp_dir().join(format!("nekkod-fake-acp-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let exe = std::env::current_exe().unwrap();
    let exe = exe.to_string_lossy();
    let libtest = "--exact fake_acp_agent --nocapture --test-threads=1";
    if cfg!(windows) {
        let script = format!("@echo off\r\nset {FAKE}=1\r\n\"{exe}\" {libtest}\r\nexit /b %errorlevel%\r\n");
        std::fs::write(dir.join("opencode.cmd"), script).unwrap();
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        (dir.clone(), format!("{};{system}\\System32;{system}", dir.display()))
    } else {
        write_exec(&dir.join("opencode"), &format!("#!/bin/sh\n{FAKE}=1 exec \"{exe}\" {libtest}\n"));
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

/// A turn rig plus the fake app on its PATH.
struct Rig {
    t: TurnRig,
    bin: PathBuf,
    log: PathBuf,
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

fn rig(name: &str, mode: &str) -> Rig {
    let data = std::env::temp_dir().join(format!("nekkod-app-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let workspace = data.join("project");
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::create_dir_all(&workspace).unwrap();
    // The chat's folder is the picked `w1`, in the chat and in the app's settings, as in a real install.
    let session = json!({
        "id": "s_app", "title": "app", "messages": [], "mode": mode, "workspaceId": "w1", "createdAt": 1, "updatedAt": 1
    });
    std::fs::write(data.join("sessions/s_app.json"), session.to_string()).unwrap();
    let folders = json!({ "workspaces": [{ "id": "w1", "name": "project", "path": workspace.to_string_lossy() }] });
    std::fs::write(data.join("settings.json"), folders.to_string()).unwrap();
    let (bin, path) = fake_bin(name);
    let log = data.join("fake-acp.log");
    let log_s = log.to_string_lossy().into_owned();
    let d = start_with_env(&data, json!({}), &[("PATH", Some(&path)), ("FAKE_ACP_LOG", Some(&log_s))]);
    let events = record_events(d.port);
    boot_settled(&data);
    Rig { t: TurnRig { data, workspace, d, events }, bin, log }
}

fn provider() -> Value {
    json!({
        "id": "oc", "kind": "acp-agent", "label": "OpenCode", "baseUrl": "", "enabled": true,
        "acpAgent": { "appId": "opencode" },
    })
}

fn spec(rig: &Rig, turn_id: &str, text: &str) -> Value {
    let provider = provider();
    json!({
        "turnId": turn_id,
        "opts": { "sessionId": "s_app", "providerId": "oc", "modelId": "default", "text": text },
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
    serde_json::from_str(&std::fs::read_to_string(rig.data.join("sessions/s_app.json")).unwrap()).unwrap()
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

async fn send(rig: &Rig, turn_id: &str, text: &str) -> (Vec<Value>, Value) {
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(rig, turn_id, text)]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(rig, turn_id, "s_app").await
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_turns_on_one_app_process_and_keeps_its_session() {
    let rig = rig("plain", "guardrails");
    let (events, end) = send(&rig, "a1", "hello").await;
    assert_eq!(end["aborted"], false, "{end}");
    let k = kinds(&events);
    assert!(k.ends_with(&["done".into()]), "{k:?}");
    let first = saved(&rig);
    let session_id = first["acpSessionId"].as_str().expect("the session id is saved").to_string();
    assert_eq!(
        (first["acpApp"].clone(), first["acpInfo"]["agent"]["name"].clone()),
        (json!("opencode"), json!("fake-acp-agent"))
    );
    assert_eq!(first["acpInfo"]["models"]["currentModelId"], "fast");
    assert_eq!(assistant_texts(&first), ["You said: hello"]);
    assert!(first["messages"].as_array().unwrap().last().unwrap()["turnStats"].is_object());

    // The second turn reuses the same process (its session id carries its pid).
    let (_, end) = send(&rig, "a2", "again").await;
    assert_eq!(end["aborted"], false, "{end}");
    let second = saved(&rig);
    assert_eq!(second["acpSessionId"], session_id.as_str());
    assert_eq!(assistant_texts(&second), ["You said: hello", "You said: again"]);
    let sent = std::fs::read_to_string(&rig.log).unwrap();
    assert_eq!(sent.matches("session/new").count(), 1, "{sent}");
    // Each message carries the chat note that teaches the app reply choices (#5403).
    assert_eq!(sent.matches("Nekko chat note: ").count(), 2, "{sent}");
    assert!(sent.contains("fenced `choices` block"), "{sent}");
}

/// Continue on a reply the internet cut off tells the app to carry on, since
/// its session already holds the prompt and the tools that ran; any other
/// Retry sends the prompt as before.
#[tokio::test(flavor = "multi_thread")]
async fn continue_after_a_lost_connection_carries_on_instead_of_resending_the_prompt() {
    const LOST: &str = "Internet reachability lost. Saved progress is retained; select Continue after reconnecting.";
    let rig = rig("lost", "guardrails");
    send(&rig, "l1", "do the work").await;
    let resume = |turn: &str| {
        let mut s = spec(&rig, turn, "");
        s["opts"]["resume"] = json!(true);
        s
    };
    let fail_with = |message: &str| {
        let last = saved(&rig)["messages"].as_array().unwrap().last().unwrap()["id"].clone();
        json!(["s_app", { "turnFailure": { "message": message, "afterMessageId": last } }])
    };

    let (status, _) = post(rig.d.port, "session:setOptions", fail_with(LOST), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (status, body) = post(rig.d.port, "chat:turn", json!([resume("l2")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "l2", "s_app").await;
    let last = assistant_texts(&saved(&rig)).last().cloned().unwrap_or_default();
    assert!(last.starts_with("You said: The internet connection dropped before you finished"), "{last}");

    let (status, _) = post(rig.d.port, "session:setOptions", fail_with("HTTP 500"), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (status, body) = post(rig.d.port, "chat:turn", json!([resume("l3")]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "l3", "s_app").await;
    assert_eq!(assistant_texts(&saved(&rig)).last().map(String::as_str), Some("You said: do the work"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_permission_request_reaches_nekko_approvals_and_the_answer_reaches_the_app() {
    let rig = rig("approve", "guardrails");
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "aA", "tool")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let approval = wait_pending(rig.d.port, "s_app", "approval", "call-1").await;
    assert_eq!(approval["call"]["name"], "bash");
    assert_eq!(approval["call"]["executedBy"], "opencode");
    assert_eq!(approval["call"]["input"]["command"], "rm -rf build");
    assert_eq!(
        (approval["reason"].clone(), approval["severity"].clone()),
        (json!("Recursive force delete"), json!("high"))
    );
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_app", "call-1", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "aA", "s_app").await;
    assert_eq!(end["aborted"], false);
    let k = kinds(&events);
    for kind in ["tool_call", "tool_approval_required", "approval_resolved", "step", "tool_result", "done"] {
        assert!(k.contains(&kind.to_string()), "{kind} in {k:?}");
    }
    let s = saved(&rig);
    assert_eq!(assistant_texts(&s).last().unwrap(), "It removed it.");
    let tool = s["messages"].as_array().unwrap().iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(tool["toolResult"]["output"], "removed");
    let call = &s["messages"].as_array().unwrap().iter().find(|m| m["toolCalls"].is_array()).unwrap()["toolCalls"][0];
    assert_eq!((call["name"].clone(), call["executedBy"].clone()), (json!("bash"), json!("opencode")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_permission_is_a_denied_result() {
    let rig = rig("refuse", "guardrails");
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "aR", "tool")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    wait_pending(rig.d.port, "s_app", "approval", "call-1").await;
    post(rig.d.port, "tool:approve", json!(["s_app", "call-1", false]), Some(TOKEN)).await;
    turn_record(&rig, "aR", "s_app").await;
    let s = saved(&rig);
    let tool = s["messages"].as_array().unwrap().iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(
        (tool["toolResult"]["isError"].clone(), tool["toolResult"]["denied"].clone()),
        (json!(true), json!(true))
    );
    assert_eq!(assistant_texts(&s).last().unwrap(), "The command was refused.");
}

#[tokio::test(flavor = "multi_thread")]
async fn yolo_mode_allows_without_asking() {
    let rig = rig("yolo", "yolo");
    let (events, end) = send(&rig, "aY", "tool").await;
    assert_eq!(end["aborted"], false);
    assert!(!kinds(&events).contains(&"tool_approval_required".to_string()), "{:?}", kinds(&events));
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "It removed it.");
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_cancels_the_turn_keeps_the_partial_reply_and_the_next_message_is_answered() {
    let rig = rig("stop", "guardrails");
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "aS", "slow")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    until("the reply to start streaming", Duration::from_secs(30), || async {
        let streamed = rig.events.lock().unwrap().iter().any(|e| e["sessionId"] == "s_app" && e["type"] == "text");
        streamed.then_some(())
    })
    .await;
    let (status, body) = post(rig.d.port, "chat:abort", json!(["s_app"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (events, end) = turn_record(&rig, "aS", "s_app").await;
    assert_eq!(end["aborted"], true, "{end}");
    assert_eq!(events.last().unwrap()["message"], "Stopped", "{events:?}");
    let s = saved(&rig);
    let partial = s["messages"].as_array().unwrap().iter().rev().find(|m| m["role"] == "assistant").unwrap().clone();
    assert_eq!(partial["interrupted"], true, "{partial}");
    assert!(partial["content"].as_str().unwrap().starts_with("Starting a long job."));
    // Continue tells the app to carry on: its session already holds the prompt.
    let mut resume = spec(&rig, "aSc", "");
    resume["opts"]["resume"] = json!(true);
    let (status, body) = post(rig.d.port, "chat:turn", json!([resume]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    turn_record(&rig, "aSc", "s_app").await;
    let last = assistant_texts(&saved(&rig)).last().cloned().unwrap_or_default();
    assert!(last.starts_with("You said: I stopped you before you finished"), "{last}");
    // The process took the cancel and stayed up: the next message is answered by it.
    let (_, end) = send(&rig, "aS2", "after the stop").await;
    assert_eq!(end["stop"], "complete", "{end}");
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "You said: after the stop");
    let sent = std::fs::read_to_string(&rig.log).unwrap();
    assert_eq!(sent.matches("session/new").count(), 1, "{sent}");
}

/// Archiving a chat ends its app process at once (#4220); restored, the next
/// message starts the app again and it brings the saved session back.
#[tokio::test(flavor = "multi_thread")]
async fn archiving_a_chat_ends_its_app_process() {
    let rig = rig("archive", "guardrails");
    send(&rig, "aA1", "hello").await;
    let session_id = saved(&rig)["acpSessionId"].as_str().unwrap().to_string();
    let sent = || std::fs::read_to_string(&rig.log).unwrap();
    assert!(!sent().contains("session/load"), "{}", sent());
    for at in [json!(42), Value::Null] {
        let (status, body) =
            post(rig.d.port, "session:setOptions", json!(["s_app", { "archivedAt": at }]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
    }
    let (_, end) = send(&rig, "aA2", "back again").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let log = sent();
    assert_eq!(log.matches("session/new").count(), 1, "{log}");
    assert!(log.contains("session/load") && log.contains(&session_id), "a new process loaded the session: {log}");
    assert_eq!(assistant_texts(&saved(&rig)).last().unwrap(), "You said: back again");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dead_app_is_started_again_and_resumes_the_saved_session() {
    let rig = rig("resume", "guardrails");
    let (_, end) = send(&rig, "aD1", "hello").await;
    assert_eq!(end["stop"], "complete");
    let session_id = saved(&rig)["acpSessionId"].as_str().unwrap().to_string();
    // The app exits mid-turn: the turn fails with why, and the chat keeps its session.
    let (events, _) = send(&rig, "aD2", "exit").await;
    let error = events.iter().rev().find(|e| e["type"] == "error").unwrap()["message"].as_str().unwrap().to_string();
    assert!(error.starts_with("OpenCode exited"), "{error}");
    assert_eq!(saved(&rig)["acpSessionId"], session_id.as_str());
    // The next message starts the app again, and it brings the session back.
    let (_, end) = send(&rig, "aD3", "back again").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let sent = std::fs::read_to_string(&rig.log).unwrap();
    assert!(sent.contains("session/load"), "{sent}");
    assert!(sent.contains(&session_id), "{sent}");
    let s = saved(&rig);
    assert_eq!(assistant_texts(&s).last().unwrap(), "You said: back again");
    assert!(!assistant_texts(&s).iter().any(|t| t.contains("earlier")), "the replay is not part of the chat");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_apps_plan_is_the_chats_plan() {
    let rig = rig("plan", "guardrails");
    let (events, _) = send(&rig, "aP", "plan").await;
    assert!(kinds(&events).contains(&"session_meta".to_string()));
    let plan = saved(&rig)["agentPlan"].clone();
    let steps: Vec<(String, String)> = plan
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["title"].as_str().unwrap().to_string(), s["status"].as_str().unwrap().to_string()))
        .collect();
    assert_eq!(
        steps,
        [
            ("Read the code".to_string(), "done".to_string()),
            ("Make the change".to_string(), "active".to_string()),
            ("Run the tests".to_string(), "pending".to_string()),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_reads_and_writes_only_inside_the_chats_folders() {
    let rig = rig("fs", "guardrails");
    let inside = rig.workspace.join("note.txt");
    std::fs::write(&inside, "inside text").unwrap();
    send(&rig, "aF1", &format!("read {}", inside.display())).await;
    // A path outside the chat's folders asks in guardrails mode: denied, it is refused.
    let outside = rig.data.join("secret.txt");
    std::fs::write(&outside, "secret").unwrap();
    send_answering(&rig, "aF2", &format!("read {}", outside.display()), false).await;
    let target = rig.workspace.join("out.txt");
    send(&rig, "aF3", &format!("write {} written", target.display())).await;
    let elsewhere = rig.data.join("elsewhere.txt");
    send_answering(&rig, "aF4", &format!("write {} nope", elsewhere.display()), false).await;
    let replies = assistant_texts(&saved(&rig));
    assert_eq!(replies[0], "Read: inside text");
    assert!(replies[1].starts_with("Refused: That path is outside this chat's folders."), "{replies:?}");
    assert_eq!(replies[2], "Wrote.");
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "written");
    assert!(replies[3].starts_with("Refused"), "{replies:?}");
    assert!(!elsewhere.exists());
    // Allowed, the outside path is granted for the rest of the chat: its next read asks nothing.
    send_answering(&rig, "aF5", &format!("read {}", outside.display()), true).await;
    send(&rig, "aF6", &format!("read {}", outside.display())).await;
    let replies = assistant_texts(&saved(&rig));
    assert_eq!(replies[4], "Read: secret", "{replies:?}");
    assert_eq!(replies[5], "Read: secret", "{replies:?}");
}

/// `send`, answering the folder prompt the turn raises for an outside path with `allow`.
async fn send_answering(rig: &Rig, turn_id: &str, text: &str, allow: bool) -> (Vec<Value>, Value) {
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec(rig, turn_id, text)]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let prompt = until("the folder prompt", Duration::from_secs(30), || async {
        let (_, pending) = post(rig.d.port, "chat:pending", json!([]), Some(TOKEN)).await;
        pending.get("s_app").and_then(|p| p.get("approval")).cloned()
    })
    .await;
    let reason = prompt["reason"].as_str().unwrap_or_default();
    assert!(reason.contains("outside this chat's folders"), "{prompt}");
    let id = prompt["call"]["id"].as_str().unwrap().to_string();
    post(rig.d.port, "tool:approve", json!(["s_app", id, allow]), Some(TOKEN)).await;
    turn_record(rig, turn_id, "s_app").await
}

#[tokio::test(flavor = "multi_thread")]
async fn terminal_requests_run_in_a_terminal_the_user_can_see() {
    let rig = rig("term", "yolo");
    let command = if cfg!(windows) { "cmd /c echo nekko-terminal-ok" } else { "echo nekko-terminal-ok" };
    send(&rig, "aT", &format!("term {command}")).await;
    let reply = assistant_texts(&saved(&rig)).last().unwrap().clone();
    assert!(reply.starts_with("Exit 0: ") && reply.contains("nekko-terminal-ok"), "{reply}");
    let (_, list) = post(rig.d.port, "terminals:list", json!([]), Some(TOKEN)).await;
    let mine = list
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["sessionId"] == "s_app")
        .unwrap_or_else(|| panic!("the terminal is listed for the chat: {list}"));
    assert!(mine["title"].as_str().unwrap().starts_with("OpenCode: "), "{mine}");
    assert_eq!(mine["running"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_the_user_did_not_allow_never_runs() {
    let rig = rig("term-ask", "guardrails");
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec(&rig, "aTA", "term rm -rf build")]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let approval = until("the command to ask", Duration::from_secs(30), || async {
        let (_, pending) = post(rig.d.port, "chat:pending", json!([]), Some(TOKEN)).await;
        pending.get("s_app").and_then(|p| p.get("approval")).cloned()
    })
    .await;
    let id = approval["call"]["id"].as_str().unwrap().to_string();
    assert_eq!(approval["call"]["input"]["command"], "rm -rf build");
    post(rig.d.port, "tool:approve", json!(["s_app", id, false]), Some(TOKEN)).await;
    turn_record(&rig, "aTA", "s_app").await;
    let reply = assistant_texts(&saved(&rig)).last().unwrap().clone();
    assert!(reply.contains("The user did not allow this command."), "{reply}");
}

/// The error the next `agent:event` for `session` carries.
async fn next_error(events: &mut Socket, session: &str) -> Option<String> {
    while let Some(frame) = next_json(events, Duration::from_secs(20)).await {
        let p = &frame["payload"];
        if frame["channel"] == "agent:event" && p["sessionId"] == session && p["type"] == "error" {
            return p["message"].as_str().map(str::to_string);
        }
    }
    None
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unattended_turn_follows_the_apps_policy_row() {
    let data = std::env::temp_dir().join(format!("nekkod-app-policy-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    for id in ["s_codex", "s_opt", "s_oc"] {
        let chat = json!({ "id": id, "title": id, "messages": [], "createdAt": 1, "updatedAt": 1 });
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    let settings = json!({
        "providers": [
            { "id": "codex", "kind": "acp-agent", "label": "Codex CLI", "baseUrl": "", "enabled": true, "acpAgent": { "appId": "codex" } },
            { "id": "codex_key", "kind": "acp-agent", "label": "Codex CLI", "baseUrl": "", "enabled": true, "acpAgent": { "appId": "codex", "allowUnattended": true } },
            { "id": "oc", "kind": "acp-agent", "label": "OpenCode", "baseUrl": "", "enabled": true, "acpAgent": { "appId": "opencode" } },
        ],
    });
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    // A PATH with no agent app on it: whatever the gate lets through ends at "not found".
    let empty = std::env::temp_dir().join(format!("nekkod-app-policy-bin-{}", std::process::id()));
    std::fs::create_dir_all(&empty).unwrap();
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let path = if cfg!(windows) {
        format!("{};{system}\\System32;{system}", empty.display())
    } else {
        format!("{}:/usr/bin:/bin", empty.display())
    };
    let d = start_with_env(&data, json!({}), &[("PATH", Some(&path))]);
    let mut events = ws(d.port, &format!("/api/events?token={TOKEN}"), None).await.unwrap();
    let opts = |session: &str, provider: &str, unattended: bool| {
        let mut o = json!({ "sessionId": session, "providerId": provider, "modelId": "default", "text": "nightly" });
        if unattended {
            o["unattended"] = json!(true);
        }
        o
    };
    // Codex runs on a consumer plan: refused, with the reason.
    post(d.port, "chat:send", json!([opts("s_codex", "codex", true)]), Some(TOKEN)).await;
    let refusal = next_error(&mut events, "s_codex").await.unwrap_or_default();
    assert!(refusal.starts_with("Codex CLI runs on a consumer plan"), "{refusal}");
    // Opted in for an API key, or an app with no such row, the gate lets it through to launch.
    post(d.port, "chat:send", json!([opts("s_opt", "codex_key", true)]), Some(TOKEN)).await;
    let launch = next_error(&mut events, "s_opt").await.unwrap_or_default();
    assert!(!launch.starts_with("Codex CLI runs on a consumer plan"), "{launch}");
    post(d.port, "chat:send", json!([opts("s_oc", "oc", true)]), Some(TOKEN)).await;
    let launch = next_error(&mut events, "s_oc").await.unwrap_or_default();
    assert!(!launch.contains("consumer plan"), "{launch}");

    drop(d);
    let _ = std::fs::remove_dir_all(&data);
    let _ = std::fs::remove_dir_all(&empty);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_lists_the_apps_it_can_run() {
    let rig = rig("apps", "guardrails");
    let (status, apps) = post(rig.d.port, "acp:apps", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{apps}");
    let apps = apps.as_array().unwrap();
    let find = |id: &str| apps.iter().find(|a| a["id"] == id).unwrap_or_else(|| panic!("{id} in {apps:?}")).clone();
    assert_eq!(find("opencode")["installed"], true, "the fake is on PATH");
    assert_eq!(find("qwen-code")["installed"], false);
    assert_eq!(
        (find("copilot")["preview"].clone(), find("copilot")["unattended"].clone()),
        (json!(true), json!(false))
    );
    assert_eq!(find("codex")["unattended"], false);
    assert_eq!(find("hermes")["unattended"], true);
}

/// A real OpenCode on this computer's PATH, through the real daemon (run by
/// hand: `cargo test -p nekkod --test daemon real_opencode -- --ignored`).
/// It uses the OpenCode the user installed, with its own sign-in and settings.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a real OpenCode on PATH and a model it can call"]
async fn real_opencode_answers_reads_a_file_and_resumes() {
    let data = std::env::temp_dir().join(format!("nekkod-app-real-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let workspace = data.join("project");
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("hello.txt"), "hello from the smoke folder").unwrap();
    let session =
        json!({ "id": "s_app", "title": "app", "messages": [], "mode": "yolo", "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_app.json"), session.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let events = record_events(d.port);
    boot_settled(&data);
    let rig = Rig { t: TurnRig { data, workspace, d, events }, bin: PathBuf::new(), log: PathBuf::new() };
    let (_, end) = send(&rig, "r1", "Reply with only the word: pong").await;
    assert_eq!(end["stop"], "complete", "{end}");
    assert!(assistant_texts(&saved(&rig)).last().unwrap().to_lowercase().contains("pong"));
    let (events, _) = send(&rig, "r2", "Read hello.txt in this folder and say what it says.").await;
    let k = kinds(&events);
    assert!(k.contains(&"tool_call".to_string()) && k.contains(&"tool_result".to_string()), "{k:?}");
    assert!(assistant_texts(&saved(&rig)).last().unwrap().contains("smoke folder"));
    assert!(saved(&rig)["acpSessionId"].as_str().unwrap().starts_with("ses_"));
}
