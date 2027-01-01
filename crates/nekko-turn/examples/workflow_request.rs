//! Capture the first model request for a text-only fresh chat, without network or tools.
use nekko_loop::{Cancel, ChatRequest, Chunk, ChunkStream, ModelClient, RunOptions, ToolRunner};
use serde_json::{Value, json};
use std::io::BufRead;
struct Capture;
impl ChunkStream for Capture {
    async fn next(&mut self) -> Option<Result<Chunk, String>> {
        None
    }
}
impl ModelClient for Capture {
    type Stream = Capture;
    async fn chat(&self, r: ChatRequest, _: Cancel) -> Result<Capture, String> {
        println!("{}", json!({"messages":r.messages,"system":r.system,"tools":r.tools,"cache":r.prompt_caching}));
        Err("capture complete".into())
    }
}
impl ToolRunner for Capture {
    async fn run(&self, _: &Value) -> Result<Value, String> {
        unreachable!()
    }
}
#[tokio::main(flavor = "current_thread")]
async fn main() {
    for line in std::io::stdin().lock().lines() {
        let text: String = serde_json::from_str(&line.unwrap()).unwrap();
        let (workflow, body) = nekko_loop::workflow::select(&text).unwrap();
        let mut history = vec![json!({"role":"user","content":body})];
        let opts = RunOptions {
            session_id: "benchmark".into(),
            model: "fixed".into(),
            system: nekko_turn::turn_system_prompt(
                &json!({"tools":[],"settings":{},"workspaces":[],"platform":"windows","optimizedPrompt":std::env::args().any(|a| a == "--optimized")}),
            ),
            history: &mut history,
            tools: vec![],
            temperature: Some(0.),
            effort: None,
            think: Some(false),
            prompt_caching: None,
            max_history_turns: None,
            context_window: Some(8192.),
            max_output_tokens: Some(32),
            image_input: None,
            resume: false,
            cancel: Cancel::default(),
            steering: Default::default(),
        };
        nekko_loop::run::run_workflow(opts, &Capture, &Capture, &mut |_, _| {}, workflow).await;
    }
}
