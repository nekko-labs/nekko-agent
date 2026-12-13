//! Time the `grep` and `glob` tools on a real folder, the way a chat calls them:
//!
//!     cargo run --release -p nekko-tools --example grep_tree_bench -- <folder> [runs] [extra JSON input]
//!
//! Each call goes through `execute`, so the walk, the ignore rules, the
//! matching and the output formatting are all timed. The extra input (for
//! example `{"output_mode":"content"}`) is merged into every grep call.
use std::time::Instant;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let root = args.get(1).cloned().unwrap_or_else(|| ".".into());
    let runs: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(3);
    let extra: serde_json::Value =
        args.get(3).map(|s| serde_json::from_str(s).expect("extra input is JSON")).unwrap_or(serde_json::json!({}));
    let ctx = nekko_tools::ToolContext::new(nekko_tools::approver_fn(|_, _, _| async { true }));
    // Built at run time so this file never matches its own "no match" pattern.
    let absent = format!("{}_{}", "zqxv", "absent_4762");
    let calls: Vec<(&str, serde_json::Value)> = vec![
        ("grep", serde_json::json!({ "pattern": "fn grep_files" })),
        ("grep", serde_json::json!({ "pattern": "DenySet" })),
        ("grep", serde_json::json!({ "pattern": "impl\\s+\\w+\\s+for" })),
        ("grep", serde_json::json!({ "pattern": absent })),
        ("glob", serde_json::json!({ "pattern": "**/Cargo.toml" })),
    ];
    for (name, input) in calls {
        let mut input = input;
        input["path"] = serde_json::json!(root);
        if name == "grep" {
            for (k, v) in extra.as_object().into_iter().flatten() {
                input[k] = v.clone();
            }
        }
        for run in 0..runs {
            let call = nekko_tools::ToolCall { id: "c".into(), name: name.into(), input: input.clone() };
            let t = Instant::now();
            let out = nekko_tools::execute(&call, &ctx).await;
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            let first = out.output.lines().next().unwrap_or_default().chars().take(80).collect::<String>();
            println!(
                "{name} {} run {run}: {ms:.0} ms, {} output lines, {} bytes, error {}: {first}",
                input["pattern"],
                out.output.lines().count(),
                out.output.len(),
                out.is_error
            );
        }
    }
}
