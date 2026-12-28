//! Planned continuation (#3864) and one-time recovery for a tool-free promise (#3981).

use nekko_loop::run::run_workflow;
use nekko_loop::workflow::Workflow;
use nekko_loop::{Cancel, ChatRequest, Chunk, ChunkStream, ModelClient, RunOptions, ToolRunner};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Mutex;

struct Script(VecDeque<Chunk>);

impl ChunkStream for Script {
    async fn next(&mut self) -> Option<Result<Chunk, String>> {
        self.0.pop_front().map(Ok)
    }
}

const ANNOUNCE: &str = "I renamed it in lib/api.js. Next, I will update index.js.";
const PROMISE: &str = "I will rename `fetchUserData` in the workspace.\n\nI will read the file first.\n\n```javascript\nawait tools.read_file({ path: 'lib/api.js' });\n```";
const RENAME: &str = "Rename fetchUserData.";

/// Replies with each scripted response in turn ("call" makes a tool call),
/// keeping the last user message of every request.
struct Model {
    replies: Vec<&'static str>,
    asked: Mutex<Vec<String>>,
}

impl ModelClient for Model {
    type Stream = Script;
    async fn chat(&self, req: ChatRequest, _cancel: Cancel) -> Result<Script, String> {
        let mut asked = self.asked.lock().unwrap();
        let last_user = req.messages.iter().rev().find(|m| m["role"] == "user");
        asked.push(last_user.and_then(|m| m["content"].as_str()).unwrap_or_default().to_string());
        let reply = self.replies.get(asked.len() - 1).copied().unwrap_or("All done.");
        if reply == "overflow" {
            return Err("context_length_exceeded".into());
        }
        let chunks = match reply {
            "call" | "failed call" => vec![Chunk::ToolCall(json!({
                "id": format!("c{}", asked.len()), "name": "edit_file", "input": { "fail": reply == "failed call" }
            }))],
            "limit" => vec![Chunk::Text(PROMISE.into()), Chunk::OutputLimit],
            _ => vec![Chunk::Text(reply.into())],
        };
        Ok(Script(chunks.into_iter().chain([Chunk::Done]).collect()))
    }
}

struct Tools(Option<&'static str>, Option<&'static str>);

impl ToolRunner for Tools {
    async fn run(&self, call: &Value) -> Result<Value, String> {
        if call["input"]["fail"] == true {
            return Err("denied".into());
        }
        Ok(json!({ "toolCallId": call["id"], "output": "ok" }))
    }
    async fn unfinished(&self) -> Option<String> {
        self.1.map(str::to_string)
    }
    fn open_plan_step(&self) -> Option<String> {
        self.0.map(str::to_string)
    }
}

async fn run(replies: Vec<&'static str>, plan: Option<&'static str>) -> (Vec<String>, Vec<Value>, Vec<Value>) {
    run_case(replies, plan, RENAME, Case::default()).await
}

#[derive(Default)]
struct Case {
    earlier: Vec<Value>,
    workflow: Workflow,
    tools: Option<Vec<Value>>,
    overflow: bool,
    stop_on_step: bool,
    steer: Option<&'static str>,
    unfinished: Option<&'static str>,
}

async fn run_case(
    replies: Vec<&'static str>,
    plan: Option<&'static str>,
    prompt: &str,
    case: Case,
) -> (Vec<String>, Vec<Value>, Vec<Value>) {
    let model = Model { replies, asked: Mutex::new(Vec::new()) };
    let mut history = case.earlier;
    history.push(json!({ "id": "u1", "role": "user", "content": prompt }));
    let mut events = Vec::new();
    let cancel = Cancel::default();
    let steering: nekko_loop::Steering = Default::default();
    run_workflow(
        RunOptions {
            session_id: "s1".into(),
            model: "m".into(),
            system: if case.overflow { "system ".repeat(100) } else { String::new() },
            history: &mut history,
            tools: case
                .tools
                .unwrap_or_else(|| vec![json!({ "name": "edit_file", "description": "", "parameters": {} })]),
            temperature: None,
            effort: None,
            think: None,
            prompt_caching: None,
            max_history_turns: None,
            context_window: case.overflow.then_some(100.0),
            max_output_tokens: None,
            image_input: None,
            resume: false,
            cancel: cancel.clone(),
            steering: steering.clone(),
        },
        &model,
        &Tools(plan, case.unfinished),
        &mut |e, _| {
            if e["type"] == "step" {
                if case.stop_on_step {
                    cancel.cancel();
                }
                if let Some(text) = case.steer {
                    steering.lock().unwrap().push(json!({ "id": "u2", "role": "user", "content": text }));
                }
            }
            events.push(e);
        },
        case.workflow,
    )
    .await;
    (model.asked.into_inner().unwrap(), history, events)
}

fn nudges(asked: &[String]) -> usize {
    asked.iter().filter(|a| a.starts_with("Continue: do the next step now")).count()
}

#[tokio::test]
async fn an_announced_step_with_an_open_plan_carries_on() {
    let (asked, history, events) =
        run(vec![ANNOUNCE, "call", "Renamed everywhere; node index.js prints the same."], Some("Update index.js"))
            .await;
    assert_eq!(asked.len(), 3);
    assert_eq!(
        asked[1],
        "Continue: do the next step now (Update index.js). Make the tool call in this response instead of describing it. If you are blocked or the work is finished, say so plainly."
    );
    // The nudge is sent, not kept: the transcript holds the user's prompt only.
    assert_eq!(history.iter().filter(|m| m["role"] == "user").count(), 1);
    assert_eq!(history.last().unwrap()["content"], "Renamed everywhere; node index.js prints the same.");
    let done: Vec<&Value> = events.iter().filter(|e| e["type"] == "done").collect();
    assert_eq!(done.len(), 1);
    assert_eq!(done[0]["stop"], "complete");
}

#[tokio::test]
async fn a_promise_with_a_printed_tool_call_recovers_without_a_plan() {
    let (asked, history, events) = run(vec![PROMISE, "call", "Renamed the function."], None).await;
    assert_eq!(asked.len(), 3);
    assert!(asked[1].starts_with("Continue the user's requested work now."));
    assert_eq!(history.iter().filter(|m| m["role"] == "user").count(), 1);
    assert_eq!(history.last().unwrap()["content"], "Renamed the function.");
    assert_eq!(events.iter().filter(|e| e["type"] == "tool_call").count(), 1);
    let done: Vec<_> = events.iter().filter(|e| e["type"] == "done").collect();
    assert_eq!(done.len(), 1);
    assert_eq!(done[0]["stop"], "complete");
    assert_eq!(done[0]["steps"], 1);
}

#[tokio::test]
async fn a_second_promise_does_not_recover_again() {
    let (asked, _, events) = run(vec![PROMISE, PROMISE, "call"], None).await;
    assert_eq!(asked.len(), 2);
    assert!(!events.iter().any(|e| e["type"] == "tool_call"));
}

#[tokio::test]
async fn a_promise_after_tool_use_recovers_once_unless_a_call_was_denied() {
    let (asked, _, _) = run(vec!["call", PROMISE, "call", PROMISE, "call"], None).await;
    assert_eq!(asked.len(), 4);
    assert!(asked[2].contains("that step has not happened"), "{}", asked[2]);
    let (asked, _, _) = run(vec!["failed call", PROMISE], None).await;
    assert_eq!(asked, [RENAME, RENAME]);
}

#[tokio::test]
async fn a_tool_call_in_an_earlier_turn_does_not_count() {
    let earlier = vec![
        json!({ "role": "user", "content": "Run the tests." }),
        json!({ "role": "assistant", "content": "", "toolCalls": [{ "id": "old", "name": "bash", "input": {} }] }),
        json!({ "role": "tool", "content": "", "toolResult": { "toolCallId": "old", "output": "passed" } }),
        json!({ "role": "assistant", "content": "Tests passed." }),
    ];
    let (asked, _, _) = run_case(vec![PROMISE, "All done."], None, RENAME, Case { earlier, ..Case::default() }).await;
    assert_eq!(asked.len(), 2);
    assert!(asked[1].starts_with("Continue the user's requested work now."));
}

#[tokio::test]
async fn fallback_does_not_override_tool_and_workflow_guards() {
    for case in [
        Case { tools: Some(vec![]), ..Case::default() },
        Case { tools: Some(vec![json!({ "name": "read_file" }), json!({ "name": "grep" })]), ..Case::default() },
        Case { workflow: Workflow { single: Some(RENAME.into()), ..Workflow::default() }, ..Case::default() },
        Case { workflow: Workflow { no_retry: true, ..Workflow::default() }, ..Case::default() },
    ] {
        let (asked, _, _) = run_case(vec![PROMISE], None, RENAME, case).await;
        assert_eq!(asked, [RENAME]);
    }
    let (asked, _, _) =
        run_case(vec!["overflow", PROMISE], None, RENAME, Case { overflow: true, ..Case::default() }).await;
    assert_eq!(asked, [RENAME, RENAME]);
    let (asked, _, _) = run(vec!["limit"], None).await;
    assert_eq!(asked, [RENAME]);
}

#[tokio::test]
async fn stopping_before_the_nudge_does_not_send_another_request() {
    let (asked, _, events) =
        run_case(vec![PROMISE], None, RENAME, Case { stop_on_step: true, ..Case::default() }).await;
    assert_eq!(asked, [RENAME]);
    assert!(events.iter().any(|e| e["type"] == "error"));
    assert!(!events.iter().any(|e| e["type"] == "done"));
}

#[tokio::test]
async fn steering_replaces_an_unsent_promise_nudge() {
    let steer = "Stop editing; just explain.";
    let (asked, _, _) = run_case(
        vec![PROMISE, "Here is the explanation."],
        None,
        RENAME,
        Case { steer: Some(steer), ..Case::default() },
    )
    .await;
    assert_eq!(asked, [RENAME, steer]);
}

#[tokio::test]
async fn an_answer_ends_the_reply_even_with_an_open_plan() {
    let (asked, _, _) = run(vec!["The rename is done and the output is unchanged."], Some("Verify")).await;
    assert_eq!(asked.len(), 1);
}

#[tokio::test]
async fn a_second_announcement_in_a_row_ends_the_reply() {
    let (asked, _, _) = run(vec![ANNOUNCE, ANNOUNCE, "call"], Some("Update index.js")).await;
    assert_eq!(asked.len(), 2);
    assert_eq!(nudges(&asked), 1);
}

#[tokio::test]
async fn a_reply_gets_at_most_two_continues() {
    let (asked, _, _) = run(vec![ANNOUNCE, "call", ANNOUNCE, "call", ANNOUNCE, "call"], Some("Update index.js")).await;
    assert_eq!(asked.len(), 5);
    assert_eq!(nudges(&asked), 2);
}

#[tokio::test]
async fn work_left_unfinished_is_asked_about_twice_at_most_and_never_after_a_question_or_a_no() {
    let left = || Case { unfinished: Some("report.json does not exist."), ..Case::default() };
    let (asked, ..) =
        run_case(vec!["call", "It is done.", "call", "It really is done.", "Done."], None, RENAME, left()).await;
    assert_eq!(asked.iter().filter(|a| a.starts_with("report.json does not exist.")).count(), 2);
    assert_eq!(asked.len(), 5);
    for replies in [vec!["call", "Which name do you want?"], vec!["failed call", "It is done."]] {
        let (asked, ..) = run_case(replies, None, RENAME, left()).await;
        assert_eq!(asked.len(), 2, "{asked:?}");
    }
}
