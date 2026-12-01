//! A reply that stops on an announced next step while the plan has one is
//! asked to carry on, at most twice per reply and never twice in a row (#3864).

use nekko_loop::{Cancel, ChatRequest, Chunk, ChunkStream, ModelClient, RunOptions, ToolRunner, run_agent};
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
        let chunk = if reply == "call" {
            Chunk::ToolCall(json!({ "id": format!("c{}", asked.len()), "name": "edit_file", "input": {} }))
        } else {
            Chunk::Text(reply.into())
        };
        Ok(Script(VecDeque::from([chunk, Chunk::Done])))
    }
}

struct Tools(Option<&'static str>);

impl ToolRunner for Tools {
    async fn run(&self, call: &Value) -> Result<Value, String> {
        Ok(json!({ "toolCallId": call["id"], "output": "ok" }))
    }
    fn open_plan_step(&self) -> Option<String> {
        self.0.map(str::to_string)
    }
}

async fn run(replies: Vec<&'static str>, plan: Option<&'static str>) -> (Vec<String>, Vec<Value>, Vec<Value>) {
    let model = Model { replies, asked: Mutex::new(Vec::new()) };
    let mut history = vec![json!({ "id": "u1", "role": "user", "content": "Rename fetchUserData." })];
    let mut events = Vec::new();
    run_agent(
        RunOptions {
            session_id: "s1".into(),
            model: "m".into(),
            system: String::new(),
            history: &mut history,
            tools: vec![json!({ "name": "edit_file", "description": "", "parameters": {} })],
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
        &model,
        &Tools(plan),
        &mut |e, _| events.push(e),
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
async fn no_open_plan_step_ends_the_reply() {
    let (asked, _, _) = run(vec![ANNOUNCE], None).await;
    assert_eq!(asked.len(), 1);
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
