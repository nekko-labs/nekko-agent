//! The Rust agent loop against the TS one, on scripted model responses.
//!
//! `golden/runs.expected.json` is a frozen record of the deleted TS loop on
//! the scenarios in `golden/runs.json` (edit it by hand per
//! docs/runbooks/golden-fixtures.md). This test plays
//! the same scripts through `run_agent` with a fake client and tool runner and
//! must produce the recorded events, transcript and requests after the same
//! normalization (ids and timestamps), with deliberate behavior changes
//! reflected in the fixtures.

use nekko_loop::{Cancel, ChatRequest, Chunk, ChunkStream, ModelClient, RunOptions, ToolRunner, run_agent};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex;

fn golden(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden").join(name);
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

/// As the TS test normalizes: `(msg|nudge)_<[0-9a-z]+>_<n>` to `$1_ID` (repair ids
/// included, `repair` being the middle part), and every `createdAt` to 0.
fn normalize(v: &Value) -> Value {
    let text = serde_json::to_string(v).unwrap();
    let mut out = String::with_capacity(text.len());
    let b = text.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let rest = &text[i..];
        let mut matched = false;
        for prefix in ["msg_", "nudge_"] {
            if let Some(r) = rest.strip_prefix(prefix) {
                let t = r.bytes().take_while(|c| c.is_ascii_digit() || c.is_ascii_lowercase()).count();
                if t > 0 && r.as_bytes().get(t) == Some(&b'_') {
                    let d = r[t + 1..].bytes().take_while(u8::is_ascii_digit).count();
                    if d > 0 {
                        out.push_str(&prefix[..prefix.len() - 1]);
                        out.push_str("_ID");
                        i += prefix.len() + t + 1 + d;
                        matched = true;
                        break;
                    }
                }
            }
        }
        if matched {
            continue;
        }
        // A retry's wait is 0 on the TS side (`retryBaseDelayMs: 0`) and real here.
        if let Some(r) = rest.strip_prefix("\"delayMs\":") {
            let d = r.bytes().take_while(u8::is_ascii_digit).count();
            if d > 0 {
                out.push_str("\"delayMs\":0");
                i += "\"delayMs\":".len() + d;
                continue;
            }
        }
        if let Some(r) = rest.strip_prefix("\"createdAt\":") {
            let d = r.bytes().take_while(u8::is_ascii_digit).count();
            if d > 0 {
                out.push_str("\"createdAt\":0");
                i += "\"createdAt\":".len() + d;
                continue;
            }
        }
        let c = rest.chars().next().unwrap();
        out.push(c);
        i += c.len_utf8();
    }
    serde_json::from_str(&out).unwrap()
}

struct Script {
    steps: VecDeque<Value>,
    cancel: Cancel,
    abort_at: Option<usize>,
    index: usize,
}

impl ChunkStream for Script {
    async fn next(&mut self) -> Option<Result<Chunk, String>> {
        if self.cancel.is_cancelled() {
            return Some(Err("This operation was aborted".into()));
        }
        let step = self.steps.pop_front()?;
        let i = self.index;
        self.index += 1;
        if self.abort_at == Some(i) {
            self.cancel.cancel();
        }
        if let Some(e) = step.get("throw").and_then(Value::as_str) {
            return Some(Err(e.into()));
        }
        let chunk = if let Some(p) = step.get("phase").and_then(Value::as_str) {
            Chunk::Phase(p.into())
        } else if let Some(t) = step.get("text").and_then(Value::as_str) {
            Chunk::Text(t.into())
        } else if let Some(t) = step.get("reasoning").and_then(Value::as_str) {
            Chunk::Reasoning(t.into())
        } else if let Some(c) = step.get("call") {
            Chunk::ToolCall(c.clone())
        } else if step.get("outputLimit") == Some(&json!(true)) {
            Chunk::OutputLimit
        } else if step.get("contextLimit") == Some(&json!(true)) {
            Chunk::ContextLimit
        } else if let Some(u) = step.get("usage").and_then(Value::as_array) {
            Chunk::Usage {
                cost_usd: None,
                input_tokens: u[0].as_f64().unwrap(),
                cache_read_tokens: u.get(3).and_then(Value::as_f64),
                cache_write_tokens: u.get(4).and_then(Value::as_f64),
                output_tokens: u[1].as_f64().unwrap(),
                output_ms: u.get(2).and_then(Value::as_f64),
            }
        } else {
            Chunk::Done
        };
        Some(Ok(chunk))
    }
}

struct Fake {
    responses: Vec<Value>,
    abort_after: Option<(usize, usize)>,
    calls: Mutex<usize>,
    requests: Mutex<Vec<Value>>,
}

impl ModelClient for Fake {
    type Stream = Script;
    async fn chat(&self, req: ChatRequest, cancel: Cancel) -> Result<Script, String> {
        let n = {
            let mut c = self.calls.lock().unwrap();
            *c += 1;
            *c - 1
        };
        // All scripted paths (retry, nudge, commentary, and wrap-up) preserve off.
        assert_eq!(req.prompt_caching, Some(false));
        let tools: Vec<Value> = req.tools.iter().map(|t| t["name"].clone()).collect();
        self.requests
            .lock()
            .unwrap()
            .push(json!({ "model": req.model, "system": req.system, "tools": tools, "messages": req.messages }));
        let steps = self.responses.get(n).and_then(Value::as_array).cloned().unwrap_or_default();
        let abort_at = self.abort_after.filter(|(r, _)| *r == n).map(|(_, i)| i);
        Ok(Script { steps: steps.into(), cancel, abort_at, index: 0 })
    }
}

struct Tools(Value);

impl ToolRunner for Tools {
    async fn run(&self, call: &Value) -> Result<Value, String> {
        let id = call["id"].as_str().unwrap_or("");
        let Some(t) = self.0.get(id) else { return Err(format!("no script for {id}")) };
        if let Some(e) = t.get("throw").and_then(Value::as_str) {
            return Err(e.into());
        }
        let mut r = json!({ "toolCallId": id, "output": t.get("output").cloned().unwrap_or(json!("")) });
        if t.get("isError") == Some(&json!(true)) {
            r["isError"] = json!(true);
        }
        Ok(r)
    }
}

#[tokio::test(start_paused = true)]
async fn every_scripted_run_matches_the_ts_loop() {
    let runs = golden("runs.json");
    let expected = golden("runs.expected.json");
    for (i, s) in runs["scenarios"].as_array().unwrap().iter().enumerate() {
        let mut history = s.get("history").unwrap_or(&runs["defaultHistory"]).as_array().unwrap().clone();
        let cancel = Cancel::default();
        if s.get("abortBefore") == Some(&json!(true)) {
            cancel.cancel();
        }
        let abort_after = s
            .get("abortAfter")
            .and_then(Value::as_array)
            .map(|a| (a[0].as_u64().unwrap() as usize, a[1].as_u64().unwrap() as usize));
        let client = Fake {
            responses: s["responses"].as_array().unwrap().clone(),
            abort_after,
            calls: Mutex::new(0),
            requests: Mutex::new(Vec::new()),
        };
        let tools = Tools(s.get("tools").cloned().unwrap_or(json!({})));
        let mut events = Vec::new();
        run_agent(
            RunOptions {
                session_id: "s1".into(),
                model: "test-model".into(),
                system: "SYSTEM".into(),
                history: &mut history,
                tools: runs["tools"].as_array().unwrap().clone(),
                temperature: None,
                effort: None,
                think: None,
                prompt_caching: Some(false),
                max_history_turns: s.get("maxHistoryTurns").and_then(Value::as_f64),
                context_window: s.get("contextWindow").and_then(Value::as_f64),
                max_output_tokens: None,
                image_input: None,
                resume: s.get("resume") == Some(&json!(true)),
                cancel,
                steering: Default::default(),
            },
            &client,
            &tools,
            &mut |e, _| events.push(e),
        )
        .await;
        let got = normalize(
            &json!({ "name": s["name"], "events": events, "history": history, "requests": client.requests.lock().unwrap().clone() }),
        );
        let want = &expected[i];
        for key in ["events", "history", "requests"] {
            assert_eq!(got[key], want[key], "{}: {key} differs", s["name"]);
        }
    }
}

async fn strategy_run(responses: Vec<Value>, results: Value) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    let client = Fake { responses, abort_after: None, calls: Mutex::new(0), requests: Mutex::new(Vec::new()) };
    let mut history = vec![json!({ "id": "u", "role": "user", "content": "go", "createdAt": 0 })];
    let mut events = Vec::new();
    run_agent(
        RunOptions {
            session_id: "s".into(),
            model: "m".into(),
            system: "SYSTEM".into(),
            history: &mut history,
            tools: vec![json!({ "name": "run_code" }), json!({ "name": "search_tools" })],
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: Some(false),
            max_history_turns: None,
            context_window: None,
            max_output_tokens: None,
            image_input: None,
            resume: false,
            cancel: Cancel::default(),
            steering: Default::default(),
        },
        &client,
        &Tools(results),
        &mut |e, _| events.push(e),
    )
    .await;
    (client.requests.into_inner().unwrap(), history, events)
}

fn code_call(i: usize) -> Value {
    json!({ "call": { "id": format!("c{i}"), "name": "run_code", "input": { "code": format!("{}const n: number = 1;", "\n".repeat(i)) } } })
}

fn syntax_error(i: usize, diagnostic: &str) -> Value {
    json!({ "isError": true, "output": format!("Error: JavaScript syntax error: {diagnostic}\nCheck near line {} of `code`.\n\nNo code or tools ran.", i + 1) })
}

#[tokio::test]
async fn recurring_code_mode_syntax_failure_changes_strategy_then_wraps_up() {
    let mut responses: Vec<_> = (0..4).map(|i| json!([code_call(i)])).collect();
    responses.push(json!([{ "text": "I could not run the script." }]));
    let mut results = json!({});
    for i in 0..4 {
        results[format!("c{i}")] = syntax_error(i, "expecting '='");
    }
    let (requests, history, events) = strategy_run(responses, results.clone()).await;
    assert_eq!(requests.len(), 5);
    for (i, request) in requests.iter().enumerate().take(4) {
        assert_eq!(request["tools"], json!(["run_code", "search_tools"]));
        let last = request["messages"].as_array().unwrap().last().unwrap();
        let content = last["content"].as_str().unwrap_or_default();
        assert_eq!(content.starts_with("Change strategy:"), i == 2);
        if i == 2 {
            assert!(content.contains("search_tools") && content.contains("one minimal call"));
            assert!(content.contains("plain JavaScript") && content.contains("explain the blocker"));
            assert!(!content.contains("eval_script"));
        }
    }
    assert_eq!(requests[4]["tools"], json!([]));
    let last = requests[4]["messages"].as_array().unwrap().last().unwrap();
    assert!(last["content"].as_str().unwrap().contains("no further tool calls are possible"));
    assert_eq!(events.last().unwrap()["stop"], "loop");
    assert_eq!(events.last().unwrap()["steps"], 4);
    let outputs: Vec<_> = history.iter().filter_map(|m| m.get("toolResult")).collect();
    assert_eq!(outputs.len(), 4);
    for (i, result) in outputs.iter().enumerate() {
        assert_eq!(result["output"], results[format!("c{i}")]["output"]);
        assert_eq!(result["isError"], true);
    }
    assert!(!history.iter().any(|m| m["content"].as_str().is_some_and(|s| s.starts_with("Change strategy:"))));
}

#[tokio::test]
async fn distinct_script_failures_get_separate_recoveries() {
    let mut responses: Vec<_> = (0..6).map(|i| json!([code_call(i)])).collect();
    responses.push(json!([{ "text": "Blocked by the recurring shell error." }]));
    let mut results = json!({});
    for (i, output) in ["Error: Buffer is not defined", "Error: unexpected EOF", "Error: unexpected EOF"]
        .into_iter()
        .flat_map(|output| [output; 2])
        .enumerate()
    {
        results[format!("c{i}")] = json!({ "isError": true, "output": output });
    }
    let (requests, _, events) = strategy_run(responses, results).await;
    assert_eq!(requests.len(), 7);
    for (index, hint) in [(2, "QuickJS has no Node Buffer"), (4, "Avoid inline expressions")] {
        assert_eq!(requests[index]["tools"], json!(["run_code", "search_tools"]));
        let last = requests[index]["messages"].as_array().unwrap().last().unwrap();
        let content = last["content"].as_str().unwrap();
        assert!(content.starts_with("Change strategy: run_code returned the same error"), "{content}");
        assert!(content.contains(hint), "{content}");
    }
    assert_eq!(requests[6]["tools"], json!([]));
    assert_eq!(events.last().unwrap()["stop"], "loop");
    assert_eq!(events.last().unwrap()["steps"], 6);
}

#[tokio::test]
async fn recovery_or_new_diagnostic_in_the_same_batch_needs_no_strategy_prompt() {
    for final_result in [json!({ "output": "done" }), syntax_error(2, "unexpected token")] {
        let results = json!({ "c0": syntax_error(0, "expecting '='"), "c1": syntax_error(1, "expecting '='"), "c2": final_result });
        let (requests, _, events) = strategy_run(
            vec![json!([code_call(0), code_call(1), code_call(2)]), json!([{ "text": "Finished." }])],
            results,
        )
        .await;
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[1]["tools"], json!(["run_code", "search_tools"]));
        assert_eq!(requests[1]["messages"].as_array().unwrap().last().unwrap()["role"], "tool");
        assert_eq!(events.last().unwrap()["stop"], "complete");
    }
}

#[tokio::test]
async fn a_successful_change_of_strategy_continues_with_tools() {
    let results = json!({
        "c0": syntax_error(0, "expecting '='"), "c1": syntax_error(1, "expecting '='"),
        "lookup": { "output": "tool signature" }, "c2": { "output": "worked" }
    });
    let lookup = json!({ "call": { "id": "lookup", "name": "search_tools", "input": { "query": "list" } } });
    let fixed = json!({ "call": { "id": "c2", "name": "run_code", "input": { "code": "return 1;" } } });
    let (requests, _, events) = strategy_run(
        vec![
            json!([code_call(0)]),
            json!([code_call(1)]),
            json!([lookup]),
            json!([fixed]),
            json!([{ "text": "Done." }]),
        ],
        results,
    )
    .await;
    assert_eq!(requests.len(), 5);
    for (i, request) in requests.iter().enumerate() {
        assert_eq!(request["tools"], json!(["run_code", "search_tools"]));
        let last = request["messages"].as_array().unwrap().last().unwrap();
        let content = last["content"].as_str().unwrap_or_default();
        assert_eq!(content.starts_with("Change strategy:"), i == 2);
    }
    assert_eq!(events.last().unwrap()["stop"], "complete");
}

#[tokio::test]
async fn a_progressing_run_has_no_step_limit() {
    struct Progressing(Mutex<usize>);
    impl ModelClient for Progressing {
        type Stream = Script;
        async fn chat(&self, _req: ChatRequest, cancel: Cancel) -> Result<Script, String> {
            let mut n = self.0.lock().unwrap();
            let step = if *n < 1001 {
                json!({ "call": { "id": format!("c{}", *n), "name": "read_file", "input": { "path": format!("file{}", *n) } } })
            } else {
                json!({ "text": "finished" })
            };
            *n += 1;
            Ok(Script { steps: vec![step].into(), cancel, abort_at: None, index: 0 })
        }
    }
    struct ProgressTools;
    impl ToolRunner for ProgressTools {
        async fn run(&self, call: &Value) -> Result<Value, String> {
            Ok(json!({ "toolCallId": call["id"], "output": call["id"] }))
        }
    }
    let mut history = vec![json!({ "id": "u", "role": "user", "content": "go", "createdAt": 0 })];
    let client = Progressing(Mutex::new(0));
    let mut last = Value::Null;
    run_agent(
        RunOptions {
            session_id: "s".into(),
            model: "m".into(),
            system: "sys".into(),
            history: &mut history,
            tools: vec![],
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: None,
            max_history_turns: None,
            context_window: None,
            max_output_tokens: None,
            image_input: None,
            resume: false,
            cancel: Cancel::default(),
            steering: Default::default(),
        },
        &client,
        &ProgressTools,
        &mut |e, _| last = e,
    )
    .await;
    assert_eq!(last["stop"], "complete");
    assert_eq!(last["steps"], 1001);
    assert_eq!(*client.0.lock().unwrap(), 1002);
}

/// Plays one scripted response per call; returns the transcript and how many calls were made.
async fn play(responses: Vec<Value>) -> (Vec<Value>, usize) {
    let mut history = vec![json!({ "id": "u", "role": "user", "content": "summarize", "createdAt": 0 })];
    let client = Fake { responses, abort_after: None, calls: Mutex::new(0), requests: Mutex::new(Vec::new()) };
    run_agent(
        RunOptions {
            session_id: "s".into(),
            model: "m".into(),
            system: "sys".into(),
            history: &mut history,
            tools: vec![],
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: Some(false),
            max_history_turns: None,
            context_window: None,
            max_output_tokens: None,
            image_input: None,
            resume: false,
            cancel: Cancel::default(),
            steering: Default::default(),
        },
        &client,
        &Tools(json!({})),
        &mut |_, _| {},
    )
    .await;
    let calls = *client.calls.lock().unwrap();
    (history, calls)
}

#[tokio::test]
async fn an_empty_reply_at_the_output_cap_is_explained_not_retried() {
    let spent = json!([{ "usage": [100, 128000] }, { "outputLimit": true }, {}]);
    let (history, calls) = play(vec![spent.clone(), spent]).await;
    assert_eq!(calls, 1, "the nudge would spend the whole cap again");
    let reply = history.last().unwrap()["content"].as_str().unwrap();
    assert!(reply.contains("whole output budget thinking"), "{reply}");
}

#[tokio::test]
async fn a_reply_cut_off_at_the_output_cap_says_so() {
    let (history, calls) = play(vec![json!([{ "text": "Half an answer" }, { "outputLimit": true }, {}])]).await;
    assert_eq!(calls, 1);
    let reply = history.last().unwrap()["content"].as_str().unwrap();
    assert!(reply.starts_with("Half an answer\n\n_Cut off:"), "{reply}");
}

#[tokio::test]
async fn a_full_context_window_is_explained_not_retried() {
    let empty = json!([{ "contextLimit": true }, {}]);
    let (history, calls) = play(vec![empty.clone(), empty]).await;
    assert_eq!(calls, 1, "asked again, the same chat is still too long");
    let reply = history.last().unwrap()["content"].as_str().unwrap();
    assert!(reply.contains("filled the model's context window"), "{reply}");

    // A tool call the full window cut short never runs.
    let cut = json!([{ "text": "Half an answer" }, { "call": { "id": "c1", "name": "read_file", "arguments": {} } }, { "contextLimit": true }, {}]);
    let (history, calls) = play(vec![cut]).await;
    assert_eq!(calls, 1);
    let last = history.last().unwrap();
    let reply = last["content"].as_str().unwrap();
    assert!(reply.starts_with("Half an answer\n\n_Cut off: this chat has filled"), "{reply}");
    assert!(last.get("toolCalls").is_none(), "{last}");
}

#[tokio::test]
async fn an_empty_reply_without_the_cap_is_still_nudged_once() {
    let (_, calls) = play(vec![json!([{}]), json!([{ "text": "ok" }])]).await;
    assert_eq!(calls, 2);
}

#[tokio::test(start_paused = true)]
async fn lightweight_recovery_bounds_prior_history_on_every_call_without_rewriting_it() {
    let prior = vec![
        json!({"role":"user", "content":"stale history".repeat(8000)}),
        json!({"role":"user", "content":"small but already compacted"}),
        json!({"role":"assistant", "compaction":true, "content":"saved summary of earlier work"}),
        json!({"role":"user", "content":"other stale history".repeat(8000)}),
        json!({"role":"system", "content":"do not elevate this"}),
        json!({"role":"user", "content":"finish the latest request", "turnContext":"saved context"}),
        json!({"role":"assistant", "content":"recent work", "carry":{"items":[{"text":"opaque"}]}, "toolCalls":[
            {"id":"prior-result", "name":"read", "input":{"path":"a.rs"}},
            {"id":"interrupted", "name":"read", "input":{}},
        ]}),
        json!({"role":"tool", "toolResult":{"toolCallId":"prior-result", "output":format!("recent evidence {}", "\"\n🦀".repeat(20_000))}}),
        json!({"role":"assistant", "content":"paused here"}),
    ];
    let mut history = prior.clone();
    let fresh = "new output ".repeat(4000);
    let call = json!({"id":"new-call", "name":"read", "input":{}});
    let client = Fake {
        responses: vec![json!([{"call":call}]), json!([{"throw":"temporarily overloaded"}]), json!([{"text":"done"}])],
        abort_after: None,
        calls: Mutex::new(0),
        requests: Mutex::new(Vec::new()),
    };
    nekko_loop::run::run_lightweight_recovery(
        RunOptions {
            session_id: "s".into(),
            model: "m".into(),
            system: "SYSTEM".into(),
            history: &mut history,
            tools: vec![json!({"name":"read"})],
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: Some(false),
            max_history_turns: None,
            context_window: None,
            max_output_tokens: None,
            image_input: None,
            resume: true,
            cancel: Cancel::default(),
            steering: Default::default(),
        },
        &client,
        &Tools(json!({"new-call":{"output": fresh}})),
        &mut |_, transcript| assert_eq!(&transcript[..prior.len()], prior),
    )
    .await;
    assert_eq!(&history[..prior.len()], prior);
    let requests = client.requests.into_inner().unwrap();
    assert_eq!(requests.len(), 3, "a tool step and its retry");
    let first = requests[0]["messages"].as_array().unwrap();
    let prefix = &first[..first.len() - 1];
    for (i, request) in requests.iter().enumerate() {
        assert_eq!(request["system"], "SYSTEM");
        let messages = request["messages"].as_array().unwrap();
        assert_eq!(&messages[..prefix.len()], prefix);
        assert!(json!(prefix).to_string().len() <= 32_000);
        let text = json!(messages).to_string();
        for omitted in ["stale history", "small but already compacted", "do not elevate this", "opaque"] {
            assert!(!text.contains(omitted), "{omitted} appeared in request {i}");
        }
        assert!(text.contains("finish the latest request"));
        assert!(text.contains("saved summary of earlier work"));
        assert!(text.contains("recent evidence"));
        assert!(text.contains("paused here"));
        if i > 0 {
            assert_eq!(messages[prefix.len()]["toolCalls"][0], call);
            assert_eq!(messages[prefix.len() + 1]["toolResult"]["output"], fresh);
        }
    }
    assert_eq!(prefix[1]["toolCalls"][0]["input"]["path"], "a.rs");
    assert_eq!(prefix[2]["toolResult"]["toolCallId"], "interrupted");
    assert_eq!(prefix[2]["toolResult"]["isError"], true);
    assert_eq!(prefix[3]["toolResult"]["toolCallId"], "prior-result");
    assert_eq!(first.last().unwrap()["content"], nekko_loop::RESUME_PROMPT);
}

#[tokio::test]
async fn oversized_image_only_recovery_never_calls_the_model_or_changes_the_transcript() {
    let saved = vec![
        json!({"role":"user", "images":[format!("data:image/png;base64,{}", "A".repeat(32_000))]}),
        json!({"role":"assistant", "content":"partial"}),
    ];
    let mut history = saved.clone();
    let client =
        Fake { responses: Vec::new(), abort_after: None, calls: Mutex::new(0), requests: Mutex::new(Vec::new()) };
    let mut events = Vec::new();
    let outcome = nekko_loop::run::run_lightweight_recovery(
        RunOptions {
            session_id: "s".into(),
            model: "m".into(),
            system: "SYSTEM".into(),
            history: &mut history,
            tools: Vec::new(),
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: Some(false),
            max_history_turns: None,
            context_window: None,
            max_output_tokens: None,
            image_input: None,
            resume: true,
            cancel: Cancel::default(),
            steering: Default::default(),
        },
        &client,
        &Tools(json!({})),
        &mut |event, transcript| {
            assert_eq!(transcript, saved);
            events.push(event);
        },
    )
    .await;
    assert_eq!(outcome, nekko_loop::run::ReplyOutcome::Unknown);
    assert_eq!(history, saved);
    assert!(client.requests.into_inner().unwrap().is_empty());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["type"], "error");
    assert!(events[0]["message"].as_str().unwrap().contains("Choose Continue"));
}
