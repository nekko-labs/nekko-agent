//! What a chat's processes inherit (Profiles, "Enforcement" layer 3): none of
//! the app's own `NEKKO_*` variables, the user's variables as before, the
//! chat's secrets and chat id on purpose, and a profile's own harness folders.
//!
//! One test in its own binary: it changes this process's environment, which
//! no other test may read at the same time.

use nekko_tools::{ChatMode, Processes, SandboxMode, Severity, ToolCall, ToolContext, Workspace, approver_fn, execute};
use serde_json::json;
use std::time::{Duration, Instant};

#[cfg(windows)]
const PRINT_ENV: &str = "set";
#[cfg(not(windows))]
const PRINT_ENV: &str = "env";

/// `NAME=value` lines, names upper-cased (Windows ignores their case).
fn names(dump: &str) -> Vec<String> {
    dump.lines().filter_map(|l| l.split_once('=')).map(|(n, _)| n.trim().to_ascii_uppercase()).collect()
}

fn assert_scoped(dump: &str, harness: &std::path::Path, what: &str) {
    let names = names(dump);
    for gone in ["NEKKO_TEST_SCRUB_TOKEN", "NEKKOD_TEST_SCRUB_PATH", "NEKKO_RELAY_ACCESS"] {
        assert!(!names.iter().any(|n| n == gone), "{what}: {gone} leaked:\n{dump}");
    }
    assert!(!dump.contains("scrub-me-"), "{what}: a scrubbed value leaked:\n{dump}");
    assert!(names.iter().any(|n| n == "MY_NEKKO_TEST_USER_KEEP"), "{what}: missing user var:\n{dump}");
    assert!(names.iter().any(|n| n == "NEKKO_CHAT_ID"), "{what}: the chat id is set on purpose:\n{dump}");
    let claude = harness.join("claude").to_string_lossy().into_owned();
    assert!(dump.contains(&format!("CLAUDE_CONFIG_DIR={claude}")), "{what}: no profile Claude dir:\n{dump}");
    let codex = harness.join("codex").to_string_lossy().into_owned();
    assert!(dump.contains(&format!("CODEX_HOME={codex}")), "{what}: no profile Codex dir:\n{dump}");
}

#[tokio::test]
async fn a_chats_processes_get_none_of_the_apps_variables() {
    // SAFETY: the only test in this binary, so nothing reads the environment concurrently.
    unsafe {
        std::env::set_var("NEKKO_TEST_SCRUB_TOKEN", "scrub-me-1");
        std::env::set_var("NEKKOD_TEST_SCRUB_PATH", "scrub-me-2");
        std::env::set_var("NEKKO_RELAY_ACCESS", "scrub-me-3");
        // Not the app's: a user variable that merely contains the word stays.
        std::env::set_var("MY_NEKKO_TEST_USER_KEEP", "x");
    }
    let dir = std::env::temp_dir().join(format!("nekko-process-env-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let harness = dir.join("profiles").join("p_test").join("harness");

    let mut ctx = ToolContext::new(approver_fn(|_c: ToolCall, _r: String, _s: Severity| async { true }));
    ctx.mode = ChatMode::Yolo;
    ctx.sandbox_mode = SandboxMode::Off;
    ctx.workspaces = vec![Workspace { id: "w".into(), path: dir.to_string_lossy().into_owned() }];
    ctx.session_id = Some("s_env".into());
    ctx.harness_dir = Some(harness.to_string_lossy().into_owned());
    let procs = Processes::new();
    ctx.processes = Some(procs.clone());

    // `bash`.
    let res =
        execute(&ToolCall { id: "b".into(), name: "bash".into(), input: json!({ "command": PRINT_ENV }) }, &ctx).await;
    assert!(!res.is_error, "{}", res.output);
    assert_scoped(&res.output, &harness, "bash");

    // `start_process`: the same environment, read back from a file it writes.
    let out = dir.join("env.txt");
    let command = format!("{PRINT_ENV} > \"{}\"", out.display());
    let res =
        execute(&ToolCall { id: "p".into(), name: "start_process".into(), input: json!({ "command": command }) }, &ctx)
            .await;
    assert!(!res.is_error, "{}", res.output);
    let started = Instant::now();
    let dump = loop {
        let text = std::fs::read_to_string(&out).unwrap_or_default();
        // The file fills while the shell writes it, and `set` lists names in
        // alphabetical order, so wait for the last names the assertions read.
        let whole = ["CODEX_HOME=", "MY_NEKKO_TEST_USER_KEEP=", "NEKKO_CHAT_ID="].iter().all(|n| text.contains(n));
        if whole || started.elapsed() > Duration::from_secs(20) {
            break text;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert_scoped(&dump, &harness, "start_process");
    let _ = std::fs::remove_dir_all(&dir);
}
