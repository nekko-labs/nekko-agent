//! Tests for the doubled-workspace-prefix correction (issue #3829).
//!
//! Small models often prefix relative paths with the workspace folder's own
//! name: workspace `…/agent-bench`, model calls
//! `read_file { path: "agent-bench/test.js" }`, which resolves to
//! `…/agent-bench/agent-bench/test.js` and fails. The file tools detect and
//! silently fix this pattern.

use nekko_tools::{
    ChatMode, SandboxMode, Severity, ToolCall, ToolContext, ToolResult, Workspace, approver_fn, execute,
};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

static N: AtomicUsize = AtomicUsize::new(0);

fn temp(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "nekko-wsp-{tag}-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    std::fs::canonicalize(&p).unwrap()
}

/// A YOLO context jailed to `ws` so we do not need approval prompts.
fn ctx(ws: &Path) -> ToolContext {
    let mut c = ToolContext::new(approver_fn(|_c: ToolCall, _r: String, _s: Severity| async { true }));
    c.mode = ChatMode::Yolo;
    c.sandbox_mode = SandboxMode::WorkspaceJail;
    c.workspaces = vec![Workspace { id: "w".into(), path: ws.to_string_lossy().into_owned() }];
    c
}

async fn call(ctx: &ToolContext, name: &str, input: serde_json::Value) -> ToolResult {
    execute(&ToolCall { id: "t".into(), name: name.into(), input }, ctx).await
}

// ---------------------------------------------------------------------------
// 1. Doubled prefix resolves for read_file

#[tokio::test]
async fn doubled_prefix_read_file_resolves() {
    let ws_root = temp("read");
    // The workspace folder is named "run-bench"; a file lives directly inside it.
    let ws = ws_root.join("run-bench");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("main.js"), "console.log('hello');").unwrap();

    let ctx = ctx(&ws);
    // Model supplies "run-bench/main.js", which resolves to the doubled path.
    let result = call(&ctx, "read_file", json!({ "path": "run-bench/main.js" })).await;
    assert!(!result.is_error, "expected success: {}", result.output);
    assert!(result.output.contains("console.log"), "file content missing: {}", result.output);
    // A note is included so the model knows which path was actually used.
    assert!(result.output.contains("Note:"), "note missing from output: {}", result.output);
}

// ---------------------------------------------------------------------------
// 2. Doubled prefix resolves for list_dir

#[tokio::test]
async fn doubled_prefix_list_dir_resolves() {
    let ws_root = temp("list");
    let ws = ws_root.join("my-project");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("index.ts"), "export {};").unwrap();

    let ctx = ctx(&ws);
    // Model asks to list "my-project/" — doubled relative path.
    let result = call(&ctx, "list_dir", json!({ "path": "my-project" })).await;
    assert!(!result.is_error, "expected success: {}", result.output);
    assert!(result.output.contains("index.ts"), "listing missing: {}", result.output);
    assert!(result.output.contains("Note:"), "note missing: {}", result.output);
}

// ---------------------------------------------------------------------------
// 3. Literal nested same-name folder wins when it exists

#[tokio::test]
async fn literal_nested_same_name_folder_wins() {
    let ws_root = temp("nested");
    let ws_name = "foo";
    let ws = ws_root.join(ws_name);
    // Create the actual doubled folder with its own distinct file.
    let doubled_dir = ws.join(ws_name);
    std::fs::create_dir_all(&doubled_dir).unwrap();
    std::fs::write(doubled_dir.join("real.txt"), "real nested content").unwrap();

    let ctx = ctx(&ws);
    // The literal doubled path exists: use it, do not strip.
    let result = call(&ctx, "read_file", json!({ "path": "foo/real.txt" })).await;
    assert!(!result.is_error, "expected success: {}", result.output);
    assert!(result.output.contains("real nested content"), "wrong content: {}", result.output);
    // No note when the literal path is used.
    assert!(!result.output.contains("Note:"), "unexpected note in output: {}", result.output);
}

// ---------------------------------------------------------------------------
// 4. Write into a doubled path creates the file at the stripped location

#[tokio::test]
async fn doubled_prefix_write_file_creates_at_stripped_location() {
    let ws_root = temp("write");
    let ws_name = "task-abc";
    let ws = ws_root.join(ws_name);
    std::fs::create_dir_all(&ws).unwrap();

    let ctx = ctx(&ws);
    // Model writes to "task-abc/output.txt"; the doubled path does not exist
    // but the workspace root (the parent of the stripped path) does.
    let result = call(&ctx, "write_file", json!({ "path": "task-abc/output.txt", "content": "done" })).await;
    assert!(!result.is_error, "expected success: {}", result.output);

    // The file must land at the stripped location inside the workspace.
    let expected = ws.join("output.txt");
    assert!(expected.exists(), "file not created at stripped path {}", expected.display());
    assert_eq!(std::fs::read_to_string(&expected).unwrap(), "done");
    // A note must be in the result.
    assert!(result.output.contains("Note:"), "note missing: {}", result.output);
}

// ---------------------------------------------------------------------------
// 5. Absolute paths are not rerouted

#[tokio::test]
async fn absolute_path_is_not_rerouted() {
    let ws_root = temp("abs");
    let ws_name = "proj";
    let ws = ws_root.join(ws_name);
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("file.txt"), "absolute").unwrap();

    let ctx = ctx(&ws);
    // Supply the full absolute path; it should be used as-is (no note, no strip).
    let abs = ws.join("file.txt").to_string_lossy().into_owned();
    let result = call(&ctx, "read_file", json!({ "path": abs })).await;
    assert!(!result.is_error, "expected success: {}", result.output);
    assert!(result.output.contains("absolute"), "content missing: {}", result.output);
    assert!(!result.output.contains("Note:"), "unexpected note for absolute path: {}", result.output);
}

// ---------------------------------------------------------------------------
// 6. `..` escapes are still refused (jail check is not bypassed)

#[tokio::test]
async fn dotdot_escape_is_refused() {
    let ws_root = temp("escape");
    let ws_name = "safe";
    let ws = ws_root.join(ws_name);
    std::fs::create_dir_all(&ws).unwrap();

    let mut ctx = ctx(&ws);
    // No restrictions has no folder boundary, so the escape is judged in guardrails.
    ctx.mode = ChatMode::Guardrails;
    // The user refuses access outside the workspace.
    ctx.approver = approver_fn(|_c: ToolCall, _r: String, _s: Severity| async { false });
    // "safe/../../etc/passwd" resolves outside the workspace and must be rejected.
    let result = call(&ctx, "read_file", json!({ "path": "safe/../../etc/passwd" })).await;
    assert!(result.is_error, "expected sandbox rejection: {}", result.output);
    assert!(
        result.output.contains("outside the workspace") || result.output.contains("Sandbox"),
        "wrong error: {}",
        result.output
    );
}

// ---------------------------------------------------------------------------
// The bash tool's cwd follows the same rule, and a missing cwd says so.

#[tokio::test]
async fn doubled_prefix_bash_cwd_runs_in_the_workspace() {
    let ws_root = temp("bashcwd");
    std::fs::write(ws_root.join("marker.txt"), "here").unwrap();
    let name = ws_root.file_name().unwrap().to_string_lossy().into_owned();
    let c = ctx(&ws_root);
    let list = if cfg!(windows) { "dir /b" } else { "ls" };
    let result = call(&c, "bash", json!({ "command": list, "cwd": name })).await;
    assert!(!result.is_error, "expected success: {}", result.output);
    assert!(result.output.contains("marker.txt"), "ran somewhere else: {}", result.output);
    assert!(result.output.contains("Note: used"), "no note about the corrected cwd: {}", result.output);
}

#[tokio::test]
async fn a_missing_bash_cwd_is_reported_as_a_missing_directory() {
    let ws_root = temp("bashmissing");
    let c = ctx(&ws_root);
    let result = call(&c, "bash", json!({ "command": "echo hi", "cwd": "no-such-dir" })).await;
    assert!(result.is_error, "expected an error: {}", result.output);
    assert!(result.output.starts_with("Directory not found:"), "unclear error: {}", result.output);
    assert!(!result.output.contains("ENOENT"), "{}", result.output);
}
