//! `map_event` and `run_turn` against recorded Claude Code stream-json
//! (tests/fixtures, see its README).

use nekko_harness::{
    Asks, Mapped, Mapper, Outcome, ReportedContext, StopKind, Subagent, Transport, TurnExit, TurnInput, run_turn,
};
use nekko_loop::{Cancel, INTERRUPTED_NOTE, Steering};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io;
use std::time::Duration;

fn fixture(name: &str) -> Vec<String> {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{path}: {e}"))
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_string)
        .collect()
}

/// Map every line, finishing the turn at each `result` as the runner does.
fn map_all(lines: &[String]) -> Vec<Mapped> {
    let mut m = Mapper::new("s1");
    let mut out = Vec::new();
    for line in lines {
        for item in m.map_line(line) {
            if let Mapped::End(end) = &item {
                let end = end.clone();
                out.push(item);
                out.extend(m.finish(&end));
            } else {
                out.push(item);
            }
        }
    }
    out
}

fn all_events(items: &[Mapped]) -> Vec<Value> {
    items.iter().filter_map(|i| if let Mapped::Event(e) = i { Some(e.clone()) } else { None }).collect()
}

/// The turn's events without the live token meter, which
/// `call_usage_adds_up_to_the_turn` checks on its own.
fn events(items: &[Mapped]) -> Vec<Value> {
    all_events(items).into_iter().filter(|e| e["type"] != "call_usage").collect()
}

fn messages(items: &[Mapped]) -> Vec<Value> {
    items.iter().filter_map(|i| if let Mapped::Message(m) = i { Some(m.clone()) } else { None }).collect()
}

fn kinds(events: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for e in events {
        let k = e["type"].as_str().unwrap_or_default().to_string();
        // Runs of deltas collapse to one entry, so streaming chunking does not matter.
        if (k == "text" || k == "reasoning") && out.last() == Some(&k) {
            continue;
        }
        out.push(k);
    }
    out
}

fn text_of(events: &[Value], kind: &str) -> String {
    events.iter().filter(|e| e["type"] == kind).filter_map(|e| e["delta"].as_str()).collect()
}

#[test]
fn a_plain_turn_streams_text_then_usage_and_done() {
    let items = map_all(&fixture("api-key/turn.jsonl"));
    let ev = events(&items);
    assert_eq!(kinds(&ev), ["text", "usage", "done"]);
    assert!(ev.iter().all(|e| e["sessionId"] == "s1"));
    let msgs = messages(&items);
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0]["role"], "assistant");
    assert_eq!(msgs[0]["content"].as_str(), Some(text_of(&ev, "text").as_str()));
    let done = ev.last().unwrap();
    assert_eq!(done["messageId"], msgs[0]["id"]);
    assert_eq!((done["stop"].as_str(), done["steps"].as_u64()), (Some("complete"), Some(0)));
    let init = items.iter().find_map(|i| if let Mapped::Init(i) = i { Some(i.clone()) } else { None }).unwrap();
    assert!(!init.session_id.is_empty());
    assert_eq!(init.api_key_source.as_deref(), Some("ANTHROPIC_API_KEY"));
}

#[test]
fn call_usage_adds_up_to_the_turn() {
    let ev = all_events(&map_all(&fixture("api-key/turn.jsonl")));
    let usage = ev.iter().find(|e| e["type"] == "usage").unwrap();
    let calls: Vec<&Value> = ev.iter().filter(|e| e["type"] == "call_usage").collect();
    assert!(!calls.is_empty(), "each model call is metered as it streams");
    let usage_index = ev.iter().position(|e| e["type"] == "usage").unwrap();
    assert!(ev.iter().position(|e| e["type"] == "call_usage").unwrap() < usage_index, "metered before the turn ends");
    for key in ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"] {
        let sum: u64 = calls.iter().map(|c| c[key].as_u64().unwrap()).sum();
        assert_eq!(sum, usage[key].as_u64().unwrap_or(0), "{key}");
    }
}

#[test]
fn two_turns_on_one_process_keep_the_session_and_show_thinking() {
    let items = map_all(&fixture("api-key/two-turns.jsonl"));
    let inits: Vec<String> =
        items.iter().filter_map(|i| if let Mapped::Init(i) = i { Some(i.session_id.clone()) } else { None }).collect();
    assert_eq!(inits.len(), 2);
    assert_eq!(inits[0], inits[1]);
    let ev = events(&items);
    // Opus 5.5 does not display thinking by default: the blocks come empty and add nothing.
    assert_eq!(kinds(&ev), ["text", "usage", "done", "text", "usage", "done"]);
    assert!(messages(&items).iter().all(|m| m.get("reasoning").is_none()));
}

#[test]
fn partial_messages_are_not_sent_twice() {
    let lines = fixture("api-key/steer.jsonl");
    let items = map_all(&lines);
    let ev = events(&items);
    let msgs = messages(&items);
    // Each reply's text is exactly its deltas, never deltas plus the whole block again.
    let replies: Vec<&Value> = msgs.iter().filter(|m| m["role"] == "assistant").collect();
    assert_eq!(replies.len(), 2);
    let streamed = text_of(&ev, "text");
    let stored: String = replies.iter().filter_map(|m| m["content"].as_str()).collect();
    assert_eq!(streamed, stored);
    assert!(stored.contains("200"));
    assert!(stored.ends_with("steered"));
    let deltas = lines.iter().filter(|l| l.contains("\"text_delta\"")).count();
    assert_eq!(ev.iter().filter(|e| e["type"] == "text").count(), deltas);
}

#[test]
fn a_denied_tool_is_a_denied_result_and_the_turn_goes_on() {
    let items = map_all(&fixture("api-key/permission-denied.jsonl"));
    let ev = events(&items);
    assert_eq!(kinds(&ev), ["tool_call", "step", "tool_result", "text", "usage", "done"]);
    let call = &ev[0]["call"];
    assert_eq!((call["name"].as_str(), call["executedBy"].as_str()), (Some("Write"), Some("claude-code")));
    assert_eq!(call["input"]["content"], "hello");
    let result = &ev[2]["result"];
    assert_eq!(result["toolCallId"], call["id"]);
    assert_eq!((result["isError"].as_bool(), result["denied"].as_bool()), (Some(true), Some(true)));
    assert!(result["deniedReason"].as_str().is_some_and(|r| r.contains("no approval surface")));
    let msgs = messages(&items);
    let roles: Vec<&str> = msgs.iter().map(|m| m["role"].as_str().unwrap()).collect();
    assert_eq!(roles, ["assistant", "tool", "assistant"]);
    assert_eq!(msgs[0]["toolCalls"][0]["id"], call["id"]);
    assert_eq!(ev[1]["messageId"], msgs[0]["id"]);
    assert_eq!(ev.last().unwrap()["steps"], 1);
}

#[test]
fn an_interrupt_is_a_stop_not_a_failure() {
    let lines = fixture("api-key/interrupt-control.jsonl");
    let mut m = Mapper::new("s1");
    m.expect_stop(StopKind::User);
    let mut items = Vec::new();
    let mut ends = Vec::new();
    for line in &lines {
        for item in m.map_line(line) {
            if let Mapped::End(end) = &item {
                ends.push(end.clone());
                items.extend(m.finish(end));
            }
            items.push(item);
        }
    }
    assert_eq!(ends[0].outcome, Outcome::Interrupted);
    assert_eq!(ends[0].terminal_reason.as_deref(), Some("aborted_streaming"));
    assert_eq!(ends[1].outcome, Outcome::Completed);
    let cut = &messages(&items)[0];
    assert_eq!(cut["interrupted"], true);
    assert!(cut["content"].as_str().unwrap().ends_with(INTERRUPTED_NOTE));
    let ev = events(&items);
    let errors: Vec<&Value> = ev.iter().filter(|e| e["type"] == "error").collect();
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0]["message"], "Stopped");
    assert!(text_of(&ev, "text").ends_with("still-here"));
    assert!(items.iter().any(
        |i| matches!(i, Mapped::ControlResponse { request_id, error: None } if request_id == "probe-interrupt-1")
    ));
}

#[test]
fn a_killed_reply_keeps_what_streamed() {
    // Recorded up to the kill: no `result` ever comes.
    let lines = fixture("api-key/interrupt.jsonl");
    let mut m = Mapper::new("s1");
    let mut items: Vec<Mapped> = lines.iter().flat_map(|l| m.map_line(l)).collect();
    assert!(!items.iter().any(|i| matches!(i, Mapped::End(_))));
    items.extend(m.flush(true, true));
    items.extend(m.fail("Stopped"));
    let msgs = messages(&items);
    let last = msgs.last().unwrap();
    assert_eq!(last["interrupted"], true);
    assert!(last["content"].as_str().unwrap().starts_with(&text_of(&events(&items), "text")));
    assert!(last["content"].as_str().unwrap().ends_with(INTERRUPTED_NOTE));
}

#[test]
fn signed_out_reads_as_a_sign_in_prompt() {
    let items = map_all(&fixture("signed-out/turn-no-credentials.jsonl"));
    let mut m = Mapper::new("s1");
    assert!(!m.signed_out());
    for line in fixture("signed-out/turn-no-credentials.jsonl") {
        m.map_line(&line);
    }
    assert!(m.signed_out(), "the next turn must start a fresh Claude Code");
    let ev = events(&items);
    assert_eq!(kinds(&ev), ["error"]);
    assert!(ev[0]["message"].as_str().unwrap().contains("/login"));
    assert!(messages(&items).is_empty());
    let end = items.iter().find_map(|i| if let Mapped::End(e) = i { Some(e.clone()) } else { None }).unwrap();
    assert!(matches!(end.outcome, Outcome::Failed(_)));
}

#[test]
fn a_sub_agent_claude_code_moved_to_the_background_outlives_the_turn() {
    // No `run_in_background` in the call: sub-agents run in the background by
    // default, and Claude Code says so with `task_started` (#2645).
    let items = map_all(&fixture("synthetic/background-by-default.jsonl"));
    let sub: Vec<&Subagent> =
        items.iter().filter_map(|m| if let Mapped::Subagent(s) = m { Some(s) } else { None }).collect();
    assert!(matches!(sub[0], Subagent::Started { background: false, .. }), "{:?}", sub[0]);
    assert_eq!(sub[1], &Subagent::Backgrounded { call_id: "toolu_bg".into() });
    assert_eq!(sub.iter().filter(|s| matches!(s, Subagent::Line { .. })).count(), 2);
    // "Async agent launched" ends nothing; the notification after the turn does.
    assert_eq!(sub[4], &Subagent::Ended { call_id: "toolu_bg".into(), outcome: Outcome::Completed });
    assert_eq!(sub.len(), 5);
    let first_end = items.iter().position(|m| matches!(m, Mapped::End(_))).unwrap();
    let ended = items.iter().position(|m| matches!(m, Mapped::Subagent(Subagent::Ended { .. }))).unwrap();
    assert!(ended > first_end, "it ends after the turn that started it");
}

#[test]
fn an_async_launch_result_alone_also_backgrounds_it() {
    let mut lines = fixture("synthetic/background-by-default.jsonl");
    lines.retain(|l| !l.contains("\"task_started\""));
    let items = map_all(&lines);
    let sub: Vec<&Subagent> =
        items.iter().filter_map(|m| if let Mapped::Subagent(s) = m { Some(s) } else { None }).collect();
    assert_eq!(sub[1], &Subagent::Backgrounded { call_id: "toolu_bg".into() });
    assert_eq!(sub.iter().filter(|s| matches!(s, Subagent::Ended { .. })).count(), 1);
    assert!(matches!(sub.last().unwrap(), Subagent::Ended { outcome: Outcome::Completed, .. }));
}

#[test]
fn tools_subagents_and_retries() {
    let items = map_all(&fixture("synthetic/tools-subagent-retry.jsonl"));
    let ev = events(&items);
    assert_eq!(
        kinds(&ev),
        [
            "retry",
            "reasoning",
            "text",
            "tool_call",
            "step",
            "tool_result",
            "tool_call",
            "step",
            "tool_result",
            "text",
            "usage",
            "done"
        ]
    );
    assert_eq!(ev[0]["attempt"], 1);
    assert_eq!(ev[0]["delayMs"], 500);
    assert_eq!(ev[0]["reason"], "overloaded_error");
    // Thinking and text streamed once each, though each also came whole.
    assert_eq!(text_of(&ev, "reasoning"), "List the files.");
    assert_eq!(text_of(&ev, "text"), "Checking.Two files; a.txt says hello.");
    // A Task call reads as a delegation; the sub-agent's own lines stay out
    // of the chat, each handed up for its child chat, and its end follows the call's result.
    assert_eq!(ev[6]["call"]["name"], "spawn_agent");
    assert_eq!(ev[6]["call"]["input"]["title"], "Read a");
    assert_eq!(ev[6]["call"]["input"]["task"], "Read a.txt");
    let sub: Vec<&Subagent> =
        items.iter().filter_map(|m| if let Mapped::Subagent(s) = m { Some(s) } else { None }).collect();
    assert_eq!(
        sub[0],
        &Subagent::Started {
            call_id: "toolu_task".into(),
            title: "Read a".into(),
            task: "Read a.txt".into(),
            background: false
        }
    );
    assert_eq!(sub.iter().filter(|s| matches!(s, Subagent::Line { .. })).count(), 3);
    let Subagent::Line { line, .. } = sub[2] else { panic!("an assistant line") };
    assert_eq!(line["parent_tool_use_id"], Value::Null);
    assert_eq!(sub[4], &Subagent::Ended { call_id: "toolu_task".into(), outcome: Outcome::Completed });
    let msgs = messages(&items);
    let shape: Vec<(String, usize)> = msgs
        .iter()
        .map(|m| (m["role"].as_str().unwrap().to_string(), m["toolCalls"].as_array().map_or(0, Vec::len)))
        .collect();
    assert_eq!(
        shape,
        [
            ("assistant".into(), 1),
            ("tool".into(), 0),
            ("assistant".into(), 1),
            ("tool".into(), 0),
            ("assistant".into(), 0)
        ]
    );
    assert_eq!(msgs[0]["reasoning"], "List the files.");
    assert_eq!(msgs[0]["content"], "Checking.");
    assert_eq!(msgs[3]["toolResult"]["output"], "a.txt says hello");
    let usage = ev.iter().find(|e| e["type"] == "usage").unwrap();
    assert_eq!((usage["inputTokens"].as_u64(), usage["cacheReadTokens"].as_u64()), (Some(10), Some(20000)));
    let done = ev.last().unwrap();
    assert_eq!((done["steps"].as_u64(), &done["messageId"]), (Some(2), &msgs[4]["id"]));
}

/// The reported context of each `result`, in order.
fn contexts(items: &[Mapped]) -> Vec<Option<ReportedContext>> {
    items.iter().filter_map(|i| if let Mapped::End(e) = i { Some(e.context) } else { None }).collect()
}

const fn reported(used: u64, window: Option<u64>) -> Option<ReportedContext> {
    Some(ReportedContext { used: Some(used), window })
}

#[test]
fn the_context_is_the_last_calls_input_against_claude_codes_window() {
    // input 2 + cache read 15417 + cache write 4821: Claude Code's own prompt and tools included.
    assert_eq!(contexts(&map_all(&fixture("api-key/turn.jsonl"))), [reported(20_240, Some(1_000_000))]);
    // Each turn reports its own, not a running total.
    assert_eq!(
        contexts(&map_all(&fixture("api-key/two-turns.jsonl"))),
        [reported(20_244, Some(1_000_000)), reported(20_311, Some(1_000_000))]
    );
}

#[test]
fn a_multi_call_turn_reports_its_last_call_while_usage_stays_the_total() {
    let items = map_all(&fixture("api-key/permission-denied.jsonl"));
    // The second call: 2 + 20243 + 347. Summing both calls would read 40837.
    assert_eq!(contexts(&items), [reported(20_592, Some(1_000_000))]);
    let usage = events(&items).into_iter().find(|e| e["type"] == "usage").unwrap();
    assert_eq!(
        (usage["inputTokens"].as_u64(), usage["cacheReadTokens"].as_u64(), usage["cacheWriteTokens"].as_u64()),
        (Some(4), Some(37_246), Some(3_587))
    );
}

#[test]
fn an_interrupted_turn_with_no_model_usage_keeps_the_occupancy() {
    let items = map_all(&fixture("api-key/interrupt-control.jsonl"));
    assert_eq!(contexts(&items), [reported(20_248, None), reported(20_299, Some(1_000_000))]);
}

#[test]
fn claude_codes_compaction_is_a_divider_with_its_summary() {
    // A one-line turn, then `/compact` (Claude Code 2.1.319).
    let items = map_all(&fixture("subscription/compact.jsonl"));
    let msgs = messages(&items);
    assert_eq!(msgs.len(), 2, "the first turn's reply, then the divider");
    let divider = &msgs[1];
    assert_eq!(divider["role"], "assistant");
    assert_eq!(
        divider["compaction"],
        json!({ "summarized": 0, "by": "claude-code", "trigger": "manual", "tokensBefore": 20_313, "tokensAfter": 4_626 })
    );
    let summary = divider["content"].as_str().unwrap();
    assert!(summary.starts_with("1. Primary Request and Intent:"), "{summary}");
    assert!(!summary.contains("system-reminder") && !summary.contains("being continued"), "{summary}");
    // The `/compact` turn makes no model call: the gauge takes the size after it.
    assert_eq!(contexts(&items), [reported(20_309, Some(1_000_000)), reported(4_626, Some(1_000_000))]);
}

#[test]
fn a_compaction_whose_summary_never_comes_still_shows_its_divider() {
    let mut m = Mapper::new("s1");
    let boundary = json!({ "type": "system", "subtype": "compact_boundary",
        "compact_metadata": { "trigger": "auto", "pre_tokens": 950_000, "post_tokens": 41_000 } });
    assert!(m.map(&boundary).is_empty());
    let reply = json!({ "type": "assistant", "message": { "id": "m1", "content": [{ "type": "text", "text": "Carrying on." }],
        "usage": { "input_tokens": 3, "cache_read_input_tokens": 42_000 } } });
    let msgs = messages(&m.map(&reply));
    assert_eq!(msgs.len(), 1);
    assert_eq!((msgs[0]["content"].as_str(), msgs[0]["compaction"]["trigger"].as_str()), (Some(""), Some("auto")));
    // A synthetic message with no compaction pending is not a summary.
    let synthetic =
        json!({ "type": "user", "isSynthetic": true, "message": { "role": "user", "content": "Summary:\nx" } });
    assert!(messages(&m.map(&synthetic)).is_empty());
}

#[test]
fn a_sub_agents_calls_are_not_the_chats_context() {
    let mut lines = fixture("api-key/turn.jsonl");
    let at = lines.iter().position(|l| l.contains("\"type\":\"result\"")).unwrap();
    let main = lines.iter().find(|l| l.contains("\"type\":\"assistant\"")).unwrap();
    let mut sub: Value = serde_json::from_str(main).unwrap();
    sub["parent_tool_use_id"] = json!("toolu_task");
    sub["message"]["id"] = json!("msg_sub");
    sub["message"]["content"] = json!([{ "type": "text", "text": "sub-agent" }]);
    sub["message"]["usage"] = json!({ "input_tokens": 90_000, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "output_tokens": 9 });
    lines.insert(at, sub.to_string());
    assert_eq!(contexts(&map_all(&lines)), [reported(20_240, Some(1_000_000))]);
}

#[test]
fn a_background_sub_agent_ends_at_its_notification_not_its_call() {
    let mut m = Mapper::new("s");
    let call = |id: &str, input: Value| {
        json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "id": format!("m{id}"), "content": [
            { "type": "tool_use", "id": id, "name": "Agent", "input": input }] } })
    };
    let result = |id: &str| {
        json!({ "type": "user", "parent_tool_use_id": null, "message": { "content": [
            { "type": "tool_result", "tool_use_id": id, "content": "Async agent launched" }] } })
    };
    let ended = |items: &[Mapped]| items.iter().any(|m| matches!(m, Mapped::Subagent(Subagent::Ended { .. })));
    // Said in the call, or only by Claude Code once the call started.
    m.map(&call("a", json!({ "description": "d", "prompt": "p", "run_in_background": true })));
    assert!(!ended(&m.map(&result("a"))));
    m.map(&call("b", json!({ "description": "d", "prompt": "p" })));
    m.map(&json!({ "type": "system", "subtype": "task_started", "tool_use_id": "b", "is_backgrounded": true }));
    assert!(!ended(&m.map(&result("b"))));
    let note = json!({ "type": "system", "subtype": "task_notification", "tool_use_id": "a", "status": "failed", "summary": "It broke" });
    assert_eq!(
        m.map(&note),
        [Mapped::Subagent(Subagent::Ended { call_id: "a".into(), outcome: Outcome::Failed("It broke".into()) })]
    );
}

#[test]
fn a_send_message_that_wakes_a_sub_agent_resumes_it_under_its_own_call() {
    let mut m = Mapper::new("s");
    let send = |id: &str| {
        json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "id": format!("m{id}"), "content": [
            { "type": "tool_use", "id": id, "name": "SendMessage", "input": { "to": "a1", "summary": "s", "message": "Carry on." } }] } })
    };
    let result = |id: &str, output: &str| {
        json!({ "type": "user", "parent_tool_use_id": null, "message": { "content": [
            { "type": "tool_result", "tool_use_id": id, "content": output }] } })
    };
    let resumed = |items: Vec<Mapped>| {
        items.into_iter().find_map(|m| match m {
            Mapped::Subagent(s @ Subagent::Resumed { .. }) => Some(s),
            _ => None,
        })
    };
    m.map(&send("toolu_send"));
    let woke = r#"{"success":true,"message":"Resuming agent a1","resumedAgentId":"a1"}"#;
    assert_eq!(
        resumed(m.map(&result("toolu_send", woke))),
        Some(Subagent::Resumed { call_id: "toolu_send".into(), agent_id: "a1".into(), message: "Carry on.".into() })
    );
    // A message to one still running wakes nothing.
    m.map(&send("toolu_queued"));
    assert_eq!(resumed(m.map(&result("toolu_queued", r#"{"success":true,"message":"Message queued"}"#))), None);
    // Its lines and its notification come under the `SendMessage` call.
    let line =
        json!({ "type": "assistant", "parent_tool_use_id": "toolu_send", "message": { "id": "x", "content": [] } });
    assert!(matches!(&m.map(&line)[..], [Mapped::Subagent(Subagent::Line { call_id, .. })] if call_id == "toolu_send"));
    let note =
        json!({ "type": "system", "subtype": "task_notification", "tool_use_id": "toolu_send", "status": "completed" });
    assert_eq!(
        m.map(&note),
        [Mapped::Subagent(Subagent::Ended { call_id: "toolu_send".into(), outcome: Outcome::Completed })]
    );
}

// ---- run_turn over a scripted Claude Code ----

enum Step {
    Line(String),
    /// Hold until this many lines have been written to stdin.
    Gate(usize),
    /// `command_lifecycle` in this state for the last user message written.
    Command(&'static str),
    /// The process exits.
    Eof,
    /// Print nothing for this long (a slow tool, a slow start).
    Pause(Duration),
    /// Hold until the host has answered this control request.
    Answered(&'static str),
    /// A [`Step::Pause`] under way, until this instant (so a dropped `recv`
    /// resumes the same pause rather than starting it over).
    Until(tokio::time::Instant),
}

struct Fake {
    script: VecDeque<Step>,
    sent: Vec<Value>,
    killed: bool,
    next_id: String,
    /// The child has reported `command_lifecycle` before (an earlier turn).
    reports: bool,
    /// Control requests answered later, by request id, as written.
    answered: std::collections::HashMap<String, Value>,
    /// Answers that are still being worked out.
    answering: Vec<(String, tokio::task::JoinHandle<Value>)>,
    /// Control requests Claude Code withdrew.
    cancelled: Vec<String>,
}

impl Fake {
    fn new(script: Vec<Step>) -> Self {
        Self {
            script: script.into(),
            sent: Vec::new(),
            killed: false,
            next_id: "probe-interrupt-1".into(),
            reports: false,
            answered: Default::default(),
            answering: Vec::new(),
            cancelled: Vec::new(),
        }
    }
}

impl Transport for Fake {
    async fn send(&mut self, line: Value) -> io::Result<()> {
        if self.killed {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "killed"));
        }
        self.sent.push(line);
        Ok(())
    }

    /// Cancel-safe, as the real session's channel receive is: `run_turn`
    /// drops this future whenever its tick or Stop wins the select, so it
    /// yields before taking a line, never after.
    async fn recv(&mut self) -> Option<String> {
        tokio::task::yield_now().await;
        loop {
            if self.killed {
                return None;
            }
            match self.script.front() {
                Some(Step::Gate(n)) if self.sent.len() >= *n => {
                    self.script.pop_front();
                }
                Some(Step::Gate(_)) | None => std::future::pending::<()>().await,
                Some(Step::Eof) => return None,
                Some(Step::Answered(id)) if self.answered.contains_key(*id) => {
                    self.script.pop_front();
                }
                Some(Step::Answered(id)) => {
                    let id = id.to_string();
                    match self.answering.iter().position(|(i, h)| *i == id && h.is_finished()) {
                        Some(at) => {
                            let (_, handle) = self.answering.remove(at);
                            let response = handle.await.expect("answer task");
                            self.answered.insert(id.clone(), nekko_harness::control_success_line(&id, response));
                        }
                        None => tokio::time::sleep(Duration::from_millis(5)).await,
                    }
                }
                Some(Step::Pause(d)) => {
                    let until = tokio::time::Instant::now() + *d;
                    self.script[0] = Step::Until(until);
                }
                Some(Step::Until(t)) => {
                    let t = *t;
                    if tokio::time::Instant::now() >= t {
                        self.script.pop_front();
                    } else {
                        tokio::time::sleep_until(t).await;
                    }
                }
                Some(Step::Command(state)) => {
                    let state = *state;
                    self.script.pop_front();
                    let uuid = self.sent.iter().rev().find(|l| l["type"] == "user").map(|l| l["uuid"].clone());
                    return Some(
                        json!({ "type": "command_lifecycle", "command_uuid": uuid, "state": state, "uuid": "lc" })
                            .to_string(),
                    );
                }
                Some(Step::Line(_)) => {
                    let Some(Step::Line(l)) = self.script.pop_front() else { unreachable!() };
                    return Some(l);
                }
            }
        }
    }

    fn kill(&mut self) {
        self.killed = true;
    }

    fn next_request_id(&mut self) -> String {
        self.next_id.clone()
    }

    fn diagnostics(&mut self) -> String {
        "Claude Code exited (exit code: 1).".into()
    }

    fn reports_commands(&self) -> bool {
        self.reports
    }

    fn set_reports_commands(&mut self) {
        self.reports = true;
    }

    fn answer_later(&mut self, request_id: String, answer: nekko_harness::Answer) {
        self.answering.push((request_id, tokio::spawn(answer)));
    }

    fn cancel_answer(&mut self, request_id: &str) {
        self.answering.retain(|(id, h)| {
            if id == request_id {
                h.abort();
            }
            id != request_id
        });
        self.cancelled.push(request_id.to_string());
    }
}

fn lines(v: &[String]) -> Vec<Step> {
    v.iter().cloned().map(Step::Line).collect()
}

async fn drive(
    fake: &mut Fake,
    cancel: &Cancel,
    steering: &Steering,
    grace_ms: u64,
    asks: Option<Asks<'_>>,
) -> (TurnExit, Vec<Mapped>) {
    drive_with(fake, Some(json!("hello")), cancel, steering, grace_ms, asks).await
}

async fn drive_with(
    fake: &mut Fake,
    content: Option<Value>,
    cancel: &Cancel,
    steering: &Steering,
    grace_ms: u64,
    asks: Option<Asks<'_>>,
) -> (TurnExit, Vec<Mapped>) {
    drive_full(fake, content, cancel, steering, grace_ms, asks, None).await
}

async fn drive_full(
    fake: &mut Fake,
    content: Option<Value>,
    cancel: &Cancel,
    steering: &Steering,
    grace_ms: u64,
    asks: Option<Asks<'_>>,
    startup: Option<Duration>,
) -> (TurnExit, Vec<Mapped>) {
    let mut out = Vec::new();
    let mut mapper = Mapper::new("s1");
    let input =
        TurnInput { content, cancel, steering, interrupt_grace: Duration::from_millis(grace_ms), asks, startup };
    let exit = run_turn(fake, &mut mapper, input, &mut |m| out.push(m)).await;
    (exit, out)
}

fn cancel_after(cancel: &Cancel, ms: u64) {
    let c = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        c.cancel();
    });
}

#[tokio::test]
async fn a_fresh_child_that_never_speaks_is_ended_as_hung() {
    let mut fake = Fake::new(vec![Step::Gate(99)]);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let started = std::time::Instant::now();
    let (exit, out) =
        drive_full(&mut fake, Some(json!("hello")), &cancel, &steering, 3_000, None, Some(Duration::from_millis(300)))
            .await;
    assert_eq!(exit, TurnExit::Dead);
    assert!(fake.killed);
    assert!(started.elapsed() >= Duration::from_millis(300));
    let ev = events(&out);
    let last = ev.last().unwrap();
    assert_eq!(last["type"], "error");
    let message = last["message"].as_str().unwrap();
    assert!(message.starts_with("Claude Code started but printed nothing"), "{message}");
    assert!(message.contains("exit code: 1"), "{message}");
}

#[tokio::test]
async fn the_startup_deadline_ends_once_the_child_speaks() {
    // One line inside the deadline, then a long quiet stretch (a slow tool)
    // before the reply ends: no longer a hung start.
    let rec = fixture("api-key/turn.jsonl");
    let mut script = lines(&rec[..1]);
    script.push(Step::Pause(Duration::from_millis(500)));
    script.extend(lines(&rec[1..]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, _) =
        drive_full(&mut fake, Some(json!("hello")), &cancel, &steering, 3_000, None, Some(Duration::from_millis(200)))
            .await;
    assert_eq!(exit, TurnExit::Completed);
    assert!(!fake.killed);
}

#[tokio::test]
async fn a_wake_up_has_no_startup_deadline() {
    let rec = fixture("api-key/turn.jsonl");
    let mut script = vec![Step::Pause(Duration::from_millis(100))];
    script.extend(lines(&rec));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, _) = drive_full(&mut fake, None, &cancel, &steering, 3_000, None, Some(Duration::from_millis(1))).await;
    assert_eq!(exit, TurnExit::Completed);
    assert!(!fake.killed);
}

#[tokio::test]
async fn stop_sends_the_interrupt_and_keeps_the_process() {
    let rec = fixture("api-key/interrupt-control.jsonl");
    // Up to the first delta, then Claude Code waits for the interrupt (the 2nd line written).
    let mut script = lines(&rec[..5]);
    script.push(Step::Gate(2));
    script.extend(lines(&rec[5..9]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    cancel_after(&cancel, 50);
    let (exit, out) = drive(&mut fake, &cancel, &steering, 3_000, None).await;
    assert_eq!(exit, TurnExit::Stopped);
    assert!(!fake.killed);
    assert_eq!(fake.sent.len(), 2);
    assert_eq!(fake.sent[0]["type"], "user");
    assert_eq!(fake.sent[1], nekko_harness::interrupt_line("probe-interrupt-1"));
    let ev = events(&out);
    assert_eq!(ev.last().unwrap()["message"], "Stopped");
    assert!(!ev.iter().any(|e| e["type"] == "done"));
    assert_eq!(messages(&out).last().unwrap()["interrupted"], true);
}

#[tokio::test]
async fn an_unanswered_interrupt_falls_back_to_killing_the_tree() {
    let rec = fixture("api-key/interrupt.jsonl");
    let mut script = lines(&rec);
    script.push(Step::Gate(99));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    cancel_after(&cancel, 50);
    let started = std::time::Instant::now();
    let (exit, out) = drive(&mut fake, &cancel, &steering, 300, None).await;
    assert_eq!(exit, TurnExit::Dead);
    assert!(fake.killed);
    assert!(started.elapsed() >= Duration::from_millis(300));
    let ev = events(&out);
    assert_eq!(ev.last().unwrap()["message"], "Stopped");
    let cut = messages(&out);
    assert_eq!(cut.last().unwrap()["interrupted"], true);
}

#[tokio::test]
async fn a_new_message_that_has_to_kill_the_tree_is_not_a_failure() {
    let rec = fixture("api-key/interrupt.jsonl");
    let mut script = lines(&rec);
    script.push(Step::Gate(99));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let steer = json!({ "id": "msg_steer", "role": "user", "content": "Do this instead.", "createdAt": 1 });
    steering.lock().unwrap().push(steer.clone());
    let (exit, out) = drive(&mut fake, &cancel, &steering, 300, None).await;
    assert_eq!(exit, TurnExit::Dead);
    assert!(fake.killed);
    let ev = events(&out);
    let end = ev.last().unwrap();
    assert_eq!((&end["message"], &end["interruptedByMessage"]), (&json!("Stopped"), &json!(true)));
    assert_eq!(*steering.lock().unwrap(), [steer], "the message is kept for the next turn");
}

#[tokio::test]
async fn steering_interrupts_then_sends_the_new_message() {
    let rec = fixture("api-key/interrupt-control.jsonl");
    let mut script = lines(&rec[..5]);
    script.push(Step::Gate(2));
    script.extend(lines(&rec[5..9]));
    script.push(Step::Gate(3));
    script.extend(lines(&rec[9..]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let steer = json!({ "id": "msg_steer", "role": "user", "content": "Say still-here instead.", "createdAt": 1 });
    {
        let s = steering.clone();
        let m = steer.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            s.lock().unwrap().push(m);
        });
    }
    let (exit, out) = drive(&mut fake, &cancel, &steering, 3_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert_eq!(fake.sent.len(), 3);
    assert_eq!(fake.sent[1]["type"], "control_request");
    assert_eq!(fake.sent[2]["message"], json!({ "role": "user", "content": "Say still-here instead." }));
    assert!(fake.sent[2]["uuid"].as_str().is_some_and(|u| u != fake.sent[0]["uuid"]));
    let ev = events(&out);
    let k = kinds(&ev);
    assert_eq!(k.iter().filter(|k| *k == "done").count(), 1);
    assert!(!k.contains(&"error".to_string()));
    let steered = ev.iter().position(|e| e["type"] == "steered").unwrap();
    assert_eq!(ev[steered]["messageId"], "msg_steer");
    assert_eq!(ev[steered]["sessionId"], "s1");
    let msgs = messages(&out);
    // The cut reply (no stop note: it was a steer), the steering message, the new reply.
    assert_eq!(msgs.len(), 3);
    assert_eq!(msgs[0]["interrupted"], true);
    assert!(!msgs[0]["content"].as_str().unwrap().contains(INTERRUPTED_NOTE));
    assert_eq!(msgs[1], steer);
    assert_eq!(msgs[2]["content"], "still-here");
    assert!(steering.lock().unwrap().is_empty());
}

#[tokio::test]
async fn an_exit_mid_turn_reports_the_diagnostics() {
    let rec = fixture("api-key/interrupt.jsonl");
    let mut script = lines(&rec[..6]);
    script.push(Step::Eof);
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, out) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Dead);
    assert_eq!(events(&out).last().unwrap()["message"], "Claude Code exited (exit code: 1).");
}

/// A permission prompt as Claude Code sends it with `--permission-prompt-tool stdio`.
fn can_use_tool(id: &str, command: &str) -> Step {
    Step::Line(
        json!({ "type": "control_request", "request_id": id, "request": {
            "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": command },
            "tool_use_id": format!("toolu_{id}"), "permission_suggestions": [] } })
        .to_string(),
    )
}

#[tokio::test]
async fn permission_prompts_go_to_the_host_and_the_answer_goes_back() {
    let rec = fixture("api-key/turn.jsonl");
    let mut script = vec![Step::Line(rec[0].clone()), can_use_tool("cc-1", "rm -rf build")];
    // Claude Code waits for the answer before it goes on.
    script.push(Step::Answered("cc-1"));
    script.extend(lines(&rec[1..]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let asks = {
        let seen = seen.clone();
        move |request: Value| -> nekko_harness::Answer {
            seen.lock().unwrap().push(request.clone());
            Box::pin(async move {
                // A person takes a moment.
                tokio::time::sleep(Duration::from_millis(50)).await;
                json!({ "behavior": "allow", "updatedInput": request["input"] })
            })
        }
    };
    let (exit, _) = drive(&mut fake, &cancel, &steering, 1_000, Some(&asks)).await;
    assert_eq!(exit, TurnExit::Completed);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0]["tool_name"], "Bash");
    assert_eq!(seen[0]["tool_use_id"], "toolu_cc-1");
    let answer = fake.answered.get("cc-1").expect("answered");
    assert_eq!(
        answer,
        &nekko_harness::control_success_line(
            "cc-1",
            json!({ "behavior": "allow", "updatedInput": { "command": "rm -rf build" } })
        )
    );
}

#[tokio::test]
async fn a_prompt_with_no_host_is_denied_not_left_hanging() {
    let rec = fixture("api-key/turn.jsonl");
    let mut script = vec![Step::Line(rec[0].clone()), can_use_tool("cc-1", "ls")];
    script.extend(lines(&rec[1..]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, _) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert_eq!(fake.sent[1]["type"], "control_response");
    assert_eq!(fake.sent[1]["response"]["subtype"], "success");
    assert_eq!(fake.sent[1]["response"]["request_id"], "cc-1");
    assert_eq!(fake.sent[1]["response"]["response"]["behavior"], "deny");
}

#[tokio::test]
async fn other_control_requests_are_declined_and_a_withdrawn_prompt_is_dropped() {
    let rec = fixture("api-key/turn.jsonl");
    let mut script = vec![Step::Line(rec[0].clone())];
    script.push(Step::Line(
        json!({ "type": "control_request", "request_id": "cc-2", "request": { "subtype": "elicitation" } }).to_string(),
    ));
    script.push(can_use_tool("cc-3", "ls"));
    script.push(Step::Line(json!({ "type": "control_cancel_request", "request_id": "cc-3" }).to_string()));
    script.extend(lines(&rec[1..]));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let never = |_: Value| -> nekko_harness::Answer { Box::pin(std::future::pending()) };
    let (exit, _) = drive(&mut fake, &cancel, &steering, 1_000, Some(&never)).await;
    assert_eq!(exit, TurnExit::Completed);
    assert_eq!(fake.sent[1]["response"]["subtype"], "error");
    assert_eq!(fake.sent[1]["response"]["request_id"], "cc-2");
    assert_eq!(fake.cancelled, ["cc-3"]);
    assert!(!fake.answered.contains_key("cc-3"));
}

/// A plain reply to the message just written, as Claude Code starts it.
fn reply_lines(text: &str) -> Vec<Step> {
    let rec = fixture("synthetic/wake-up.jsonl");
    let mut assistant: Value = serde_json::from_str(&rec[4]).unwrap();
    assistant["message"]["id"] = json!("msg_reply");
    assistant["message"]["content"] = json!([{ "type": "text", "text": text }]);
    let mut result: Value = serde_json::from_str(&rec[5]).unwrap();
    result["result"] = json!(text);
    vec![Step::Line(rec[3].clone()), Step::Line(assistant.to_string()), Step::Line(result.to_string())]
}

#[tokio::test]
async fn a_wake_up_left_in_the_pipe_does_not_end_the_next_turn() {
    // Claude Code woke on its own after the last turn, and nobody read it:
    // its whole turn is in the pipe ahead of the next message.
    let mut script = lines(&fixture("synthetic/wake-up.jsonl"));
    script.push(Step::Gate(1));
    script.extend([Step::Command("queued"), Step::Command("started")]);
    script.extend(reply_lines("hello back"));
    script.push(Step::Command("completed"));
    let mut fake = Fake::new(script);
    fake.reports = true;
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, out) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    let ev = events(&out);
    assert_eq!(kinds(&ev), ["text", "usage", "text", "usage", "done"]);
    // Both replies are this turn's, and it ends with the one that answers it.
    let msgs = messages(&out);
    let texts: Vec<&str> = msgs.iter().filter_map(|m| m["content"].as_str()).collect();
    assert_eq!(texts, ["The background build finished.", "hello back"]);
    assert_eq!(ev.last().unwrap()["messageId"], msgs[1]["id"]);
}

#[tokio::test]
async fn a_message_taken_up_inside_a_wake_up_ends_with_it() {
    // Claude Code folds a message written mid-turn into the turn that runs.
    let rec = fixture("synthetic/wake-up.jsonl");
    let mut script = lines(&rec[..5]);
    script.push(Step::Gate(1));
    script.extend([Step::Command("queued"), Step::Command("started")]);
    script.extend(lines(&rec[5..]));
    let mut fake = Fake::new(script);
    fake.reports = true;
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, out) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert_eq!(kinds(&events(&out)), ["text", "usage", "done"]);
}

#[tokio::test]
async fn a_wake_up_turn_writes_nothing_and_ends_at_its_result() {
    let mut fake = Fake::new(lines(&fixture("synthetic/wake-up.jsonl")));
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, out) = drive_with(&mut fake, None, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert!(fake.sent.is_empty());
    let ev = events(&out);
    assert_eq!(kinds(&ev), ["text", "usage", "done"]);
    assert_eq!(text_of(&ev, "text"), "The background build finished.");
}

#[tokio::test]
async fn a_child_learns_it_reports_messages_from_the_first_one() {
    // A fresh child: nothing can be in the pipe yet, and its first message's
    // lifecycle tells the next turn it can wait for `started`.
    let mut script = vec![Step::Gate(1), Step::Command("queued"), Step::Command("started")];
    script.extend(reply_lines("first"));
    let mut fake = Fake::new(script);
    let (cancel, steering) = (Cancel::default(), Steering::default());
    let (exit, _) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert!(fake.reports);
    assert!(fake.sent[0]["uuid"].as_str().is_some_and(|u| u.len() == 36));

    // A Claude Code that reports nothing ends at the first `result`, as before.
    let mut fake = Fake::new(lines(&fixture("synthetic/wake-up.jsonl")));
    let (exit, out) = drive(&mut fake, &cancel, &steering, 1_000, None).await;
    assert_eq!(exit, TurnExit::Completed);
    assert!(!fake.reports);
    assert_eq!(kinds(&events(&out)), ["text", "usage", "done"]);
}

#[test]
fn a_replayed_message_reads_as_started() {
    let mut m = Mapper::new("s1");
    let echo =
        json!({ "type": "user", "message": { "role": "user", "content": "hi" }, "uuid": "u-1", "isReplay": true });
    assert_eq!(m.map(&echo), [Mapped::Command { uuid: "u-1".into(), state: "started".into() }]);
}
