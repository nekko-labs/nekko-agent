//! The shell tool's limits, which the TS golden set cannot reach in a test's
//! time (its timeout is two minutes, its buffer ten megabytes).

use nekko_tools::{
    BashLimits, Cancel, ChatMode, CommandLog, SandboxMode, Severity, ToolCall, ToolContext, ToolResult, Workspace,
    approver_fn, execute,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
const SLEEP_30: &str = "ping -n 30 127.0.0.1 >nul";
#[cfg(not(windows))]
const SLEEP_30: &str = "sleep 30";

/// A grandchild that holds the pipes after its parent shell is killed.
#[cfg(windows)]
const NESTED_SLEEP: &str = "cmd /d /c ping -n 30 127.0.0.1";
#[cfg(not(windows))]
const NESTED_SLEEP: &str = "sh -c 'sleep 30; echo $((6*7))'";

fn context(limits: BashLimits) -> ToolContext {
    let mut ctx = ToolContext::new(approver_fn(|_c: ToolCall, _r: String, _s: Severity| async { true }));
    ctx.mode = ChatMode::Yolo;
    ctx.sandbox_mode = SandboxMode::Off;
    let dir = std::env::temp_dir();
    ctx.workspaces = vec![Workspace { id: "tmp".into(), path: dir.to_string_lossy().into_owned() }];
    ctx.limits = limits;
    ctx
}

async fn bash(ctx: &ToolContext, command: &str) -> ToolResult {
    execute(&ToolCall { id: "t".into(), name: "bash".into(), input: json!({ "command": command }) }, ctx).await
}

fn short(timeout_ms: u64) -> BashLimits {
    BashLimits { timeout: Duration::from_millis(timeout_ms), ..BashLimits::default() }
}

#[tokio::test]
async fn a_timeout_reports_timed_out_with_the_command() {
    let ctx = context(short(500));
    let started = Instant::now();
    let res = bash(&ctx, SLEEP_30).await;
    assert!(res.is_error);
    assert_eq!(res.output, format!("Command timed out: {SLEEP_30}\n"));
    assert!(started.elapsed() < Duration::from_secs(10), "took {:?}", started.elapsed());
}

#[tokio::test]
async fn a_timeout_kills_the_whole_tree() {
    // Node would wait for the grandchild to let go of the pipes; killing the
    // tree returns well inside the 5 s grace.
    let ctx = context(short(500));
    let started = Instant::now();
    let res = bash(&ctx, NESTED_SLEEP).await;
    assert!(res.is_error);
    assert!(res.output.starts_with(&format!("Command timed out: {NESTED_SLEEP}\n")), "{}", res.output);
    // The grandchild died with its parent: it never got to print.
    #[cfg(not(windows))]
    assert!(!res.output.contains("42"), "{}", res.output);
    assert!(started.elapsed() < Duration::from_secs(4), "took {:?}", started.elapsed());
}

#[tokio::test]
async fn max_buffer_reads_as_nodes() {
    let ctx = context(BashLimits { max_buffer: 4, ..BashLimits::default() });
    let res = bash(&ctx, "echo 0123456789").await;
    assert!(res.is_error);
    assert_eq!(res.output, "Command failed: stdout maxBuffer length exceeded\n0123");
}

#[tokio::test]
async fn output_is_capped_in_code_units() {
    let ctx = context(BashLimits { output_cap: 10, ..BashLimits::default() });
    let res = bash(&ctx, "echo 0123456789abcdef").await;
    assert!(!res.is_error);
    assert_eq!(res.output, "0123456789");
}

#[tokio::test]
async fn a_large_output_fills_the_cap_and_is_mirrored_whole() {
    #[derive(Default)]
    struct Count(Mutex<usize>);
    impl CommandLog for Count {
        fn append(&self, _s: &str, _w: Option<&str>, data: &str) {
            *self.0.lock().unwrap() += data.len();
        }
    }
    #[cfg(windows)]
    let cmd = "for /L %i in (1,1,20000) do @echo 0123456789";
    #[cfg(not(windows))]
    let cmd = "i=0; while [ $i -lt 20000 ]; do echo 0123456789; i=$((i+1)); done";
    let mut ctx = context(BashLimits::default());
    let log = Arc::new(Count::default());
    ctx.session_id = Some("s".into());
    ctx.command_log = Some(log.clone());
    let res = bash(&ctx, cmd).await;
    assert!(!res.is_error, "{}", &res.output[..res.output.len().min(200)]);
    assert_eq!(res.output.encode_utf16().count(), 60_000);
    assert!(res.output.starts_with("0123456789"));
    // 20000 lines of 12 bytes as \r\n, plus the `$ ...` header.
    assert!(*log.0.lock().unwrap() >= 20_000 * 12);
}

/// #2594: a chat secret reaches the command as an environment variable, and
/// neither the result nor the Agent commands terminal shows its value.
#[tokio::test]
async fn a_chat_secret_is_in_the_environment_and_out_of_the_output() {
    #[derive(Default)]
    struct Log(Mutex<String>);
    impl CommandLog for Log {
        fn append(&self, _s: &str, _w: Option<&str>, data: &str) {
            self.0.lock().unwrap().push_str(data);
        }
    }
    let secrets = Arc::new(nekko_tools::Secrets::new());
    secrets.set("NEKKO_TEST_TOKEN", "sk-test-0123456789").unwrap();
    let mut ctx = context(BashLimits::default());
    let log = Arc::new(Log::default());
    ctx.session_id = Some("s".into());
    ctx.command_log = Some(log.clone());
    ctx.secrets = Some(secrets);
    #[cfg(windows)]
    let cmd = "echo key=%NEKKO_TEST_TOKEN% & echo len-ok";
    #[cfg(not(windows))]
    let cmd = "echo key=$NEKKO_TEST_TOKEN; echo len-ok";
    let res = bash(&ctx, cmd).await;
    assert!(!res.is_error, "{}", res.output);
    assert!(res.output.contains("key=[secret NEKKO_TEST_TOKEN]"), "{}", res.output);
    assert!(!res.output.contains("sk-test"), "{}", res.output);
    let shown = log.0.lock().unwrap().clone();
    assert!(shown.contains("[secret NEKKO_TEST_TOKEN]") && shown.contains("len-ok"), "{shown}");
    assert!(!shown.contains("sk-test"), "{shown}");
}

/// A key file's text reaches the command with its line breaks, and a tool that
/// indents it line by line still shows none of it.
#[cfg(not(windows))]
#[tokio::test]
async fn a_key_file_reaches_the_command_with_its_line_breaks() {
    // Shaped like a downloaded .p8 key; not a real one.
    let key = "-----BEGIN PRIVATE KEY-----\nZmFrZWtleWxpbmVvbmVmb3J0ZXN0cw\nZmFrZWtleWxpbmV0d29mb3J0ZXN0cw\n-----END PRIVATE KEY-----";
    let secrets = Arc::new(nekko_tools::Secrets::new());
    secrets.set("NEKKO_TEST_KEY", key).unwrap();
    let mut ctx = context(BashLimits::default());
    ctx.secrets = Some(secrets);
    let cmd = r#"printf '%s\n' "$NEKKO_TEST_KEY" | grep -c .; printf '%s\n' "$NEKKO_TEST_KEY" | sed 's/^/  > /'"#;
    let res = bash(&ctx, cmd).await;
    assert!(!res.is_error, "{}", res.output);
    assert!(res.output.starts_with("4\n"), "{}", res.output);
    assert!(res.output.contains("  > [secret NEKKO_TEST_KEY]"), "{}", res.output);
    assert!(!res.output.contains("ZmFrZWtl"), "{}", res.output);
}

#[tokio::test]
async fn cancelling_stops_the_command() {
    let mut ctx = context(BashLimits::default());
    let cancel = Cancel::new();
    ctx.cancel = cancel.clone();
    let started = Instant::now();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        cancel.cancel();
    });
    let res = bash(&ctx, SLEEP_30).await;
    assert!(res.is_error);
    assert_eq!(res.output, "Command cancelled.\n");
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn cancelling_an_open_approval_denies_it() {
    let mut ctx = context(BashLimits::default());
    ctx.mode = ChatMode::Guardrails;
    // An approval nobody answers.
    ctx.approver = approver_fn(|_c: ToolCall, _r: String, _s: Severity| std::future::pending::<bool>());
    let cancel = Cancel::new();
    ctx.cancel = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        cancel.cancel();
    });
    let res = bash(&ctx, "rm -rf ./definitely-not-here").await;
    assert_eq!((res.output.as_str(), res.is_error), ("Command not approved by user.", true));
}

#[tokio::test]
async fn stdin_is_closed() {
    // A command that reads stdin ends at once instead of waiting for input.
    #[cfg(windows)]
    let cmd = "sort";
    #[cfg(not(windows))]
    let cmd = "cat";
    let ctx = context(short(20_000));
    let started = Instant::now();
    let res = bash(&ctx, cmd).await;
    assert_eq!((res.output.as_str(), res.is_error), ("(no output)", false));
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[cfg(unix)]
#[tokio::test]
async fn invalid_utf8_output_decodes_like_node() {
    let ctx = context(BashLimits::default());
    let res = bash(&ctx, r"printf '\377ok\342\202'").await;
    assert_eq!(res.output, "\u{FFFD}ok\u{FFFD}");
}

/// A folder of its own under the temp folder, made empty, as the chat's folder.
fn folder_chat(tag: &str) -> (ToolContext, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("nekko-bash-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut ctx = context(BashLimits::default());
    let path = dir.to_string_lossy().into_owned();
    ctx.workspaces = vec![Workspace { id: "w".into(), path: path.clone() }];
    ctx.default_cwd = Some(path);
    (ctx, dir)
}

/// #4760: a search that finds nothing is an answer, not a failed command.
#[tokio::test]
async fn a_search_that_finds_nothing_reads_as_no_matches() {
    let (ctx, dir) = folder_chat("nomatch");
    std::fs::write(dir.join("notes.txt"), "alpha\nbeta\n").unwrap();
    #[cfg(windows)]
    let (search, hit) = ("findstr zzz-not-there notes.txt", "findstr beta notes.txt");
    #[cfg(not(windows))]
    let (search, hit) = ("grep zzz-not-there notes.txt", "grep beta notes.txt");
    let res = bash(&ctx, search).await;
    assert_eq!((res.output.as_str(), res.is_error), ("(no matches)", false));
    let res = bash(&ctx, hit).await;
    assert_eq!((res.output.trim(), res.is_error), ("beta", false));
    // A search that could not read its file is still a failure, as is any other exit 1.
    #[cfg(windows)]
    let missing = "findstr beta missing.txt";
    #[cfg(not(windows))]
    let missing = "grep beta missing.txt";
    assert!(bash(&ctx, missing).await.is_error);
    let res = bash(&ctx, "exit 1").await;
    assert!(res.is_error && res.output.starts_with("Command failed (exit code 1)"), "{}", res.output);
    let _ = std::fs::remove_dir_all(dir);
}

/// #4799: a pipeline ending in a search, after a git command that succeeded,
/// is an answer too; a git that failed, or a leading search, still fails.
#[tokio::test]
async fn a_pipeline_ending_in_a_search_reads_as_no_matches() {
    let (ctx, dir) = folder_chat("pipe-nomatch");
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(&dir)
            .output()
            .expect("git runs");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-q", "-b", "main"]);
    std::fs::write(dir.join("notes.txt"), "alpha\n").unwrap();
    git(&["add", "notes.txt"]);
    git(&["commit", "-q", "-m", "first"]);
    #[cfg(windows)]
    let search = "findstr";
    #[cfg(not(windows))]
    let search = "grep";
    for command in [
        format!("git branch --contains HEAD | {search} zzz-not-there"),
        format!("git ls-tree -r main --name-only | {search} zzz-not-there"),
    ] {
        let res = bash(&ctx, &command).await;
        assert_eq!((res.output.as_str(), res.is_error), ("(no matches)", false), "{command}");
    }
    // The leading git's output stays, then the no-match line.
    let res = bash(&ctx, &format!("git log --oneline -1 && git branch --contains HEAD | {search} zzz-not-there")).await;
    assert!(!res.is_error && res.output.ends_with(" first\n(no matches)"), "{}", res.output);
    let res = bash(&ctx, &format!("git log --oneline -1 && git branch --contains HEAD | {search} main")).await;
    assert!(!res.is_error && res.output.contains("first") && res.output.contains("main"), "{}", res.output);
    // git failed before the pipeline (exit 128, on stderr), or the leading
    // command is itself a search that found nothing (exit 1, quietly).
    let failures = [
        format!("git log --oneline -1 --no-such-option && git branch | {search} main"),
        format!("git branch --contains no-such-rev | {search} main"),
        format!("{search} zzz-not-there notes.txt && git branch | {search} main"),
    ];
    for command in &failures {
        let res = bash(&ctx, command).await;
        assert!(res.is_error && res.output.starts_with("Command failed"), "{command}: {}", res.output);
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// #4761: cmd names a program it does not know; the result says what to use.
#[cfg(windows)]
#[tokio::test]
async fn an_unknown_program_gets_a_hint_on_windows() {
    let ctx = context(BashLimits::default());
    let res = bash(&ctx, "nekko-no-such-program-4761").await;
    assert!(res.is_error);
    let last = res.output.trim_end().lines().last().unwrap_or_default();
    assert!(
        last.starts_with("Hint: this shell is cmd.exe and nekko-no-such-program-4761 is not on PATH"),
        "{}",
        res.output
    );
}

/// #4761: with Git for Windows installed, `| head` works in cmd.exe.
#[cfg(windows)]
#[tokio::test]
async fn git_helpers_run_in_cmd_when_git_is_installed() {
    if nekko_tools::posix_helpers().is_empty() {
        eprintln!("no Git for Windows usr\\bin here; skipped");
        return;
    }
    let ctx = context(BashLimits::default());
    let res = bash(&ctx, "(echo one& echo two& echo three) | head -n 2").await;
    let lines: Vec<&str> = res.output.lines().map(str::trim).collect();
    assert_eq!((lines, res.is_error), (vec!["one", "two"], false), "{}", res.output);
}

/// #4763: a `cd` carries over to the chat's next command, inside its folders.
#[tokio::test]
async fn a_cd_carries_over_to_the_next_command() {
    let (mut ctx, dir) = folder_chat("sticky");
    let repo = dir.join("repo");
    std::fs::create_dir_all(repo.join("src")).unwrap();
    std::fs::write(repo.join("src").join("marker.txt"), "here\n").unwrap();
    let repo_s = repo.to_string_lossy().into_owned();
    #[cfg(windows)]
    let (go, show, read) = (format!("cd /d \"{repo_s}\" && echo moved"), "cd", "type src\\marker.txt");
    #[cfg(not(windows))]
    let (go, show, read) = (format!("cd '{repo_s}' && echo moved"), "pwd", "cat src/marker.txt");
    let res = bash(&ctx, &go).await;
    assert!(!res.is_error, "{}", res.output);
    assert!(
        res.output.ends_with(&format!("\n(Working directory is now {repo_s}; the next command starts there.)")),
        "{}",
        res.output
    );
    // The next calls start there, and say nothing more about it.
    let res = bash(&ctx, show).await;
    assert!(!res.is_error, "{}", res.output);
    // macOS may spell the same temp directory as /var or /private/var.
    assert_eq!(std::fs::canonicalize(res.output.trim()).unwrap(), repo.canonicalize().unwrap());
    assert_eq!(bash(&ctx, read).await.output.trim(), "here");
    // A failure there names the folder it ran in.
    let res = bash(&ctx, "exit 3").await;
    assert!(res.output.starts_with(&format!("(Ran in {repo_s}.)\nCommand failed (exit code 3)")), "{}", res.output);
    // Back to the chat project: nothing is remembered any more.
    let res = bash(&ctx, "cd ..").await;
    assert!(res.output.contains(&format!("(Working directory is now {}", dir.to_string_lossy())), "{}", res.output);
    let res = bash(&ctx, show).await;
    assert!(!res.is_error, "{}", res.output);
    assert_eq!(std::fs::canonicalize(res.output.trim()).unwrap(), dir.canonicalize().unwrap());
    // Outside the chat's folders (a jail with no prompt), the next command stays put.
    ctx.sandbox_mode = SandboxMode::WorkspaceJail;
    let res = bash(&ctx, "cd ..").await;
    assert!(res.output.contains("outside this chat's folders"), "{}", res.output);
    let res = bash(&ctx, show).await;
    assert!(!res.is_error, "{}", res.output);
    assert_eq!(std::fs::canonicalize(res.output.trim()).unwrap(), dir.canonicalize().unwrap());
    let _ = std::fs::remove_dir_all(dir);
}

/// #4765: a local model's long result is cut to the small cap, and the whole
/// output is saved in the chat's scratch folder, where the result says.
#[tokio::test]
async fn a_small_context_gets_a_short_result_and_the_whole_output_in_a_file() {
    let (mut ctx, dir) = folder_chat("spill");
    let app = dir.join("app");
    ctx.app_data_root = Some(app.to_string_lossy().into_owned());
    ctx.session_id = Some("chat:1".into());
    ctx.limits = BashLimits::for_small_context(true, None);
    #[cfg(windows)]
    let cmd = "for /L %i in (1,1,20000) do @echo line-%i";
    #[cfg(not(windows))]
    let cmd = "i=1; while [ $i -le 20000 ]; do echo line-$i; i=$((i+1)); done";
    let call = ToolCall { id: "call/7".into(), name: "bash".into(), input: json!({ "command": cmd }) };
    let res = execute(&call, &ctx).await;
    assert!(!res.is_error, "{}", &res.output[..res.output.len().min(300)]);
    let units = res.output.encode_utf16().count();
    assert!((8_000..8_400).contains(&units), "{units} units");
    assert!(res.output.starts_with("line-1\n") || res.output.starts_with("line-1\r\n"));
    assert!(res.output.trim_end().ends_with("line-20000"), "{}", &res.output[res.output.len() - 200..]);
    let saved = app.join("scratch").join("tool-output").join("chat_1").join("call_7.txt");
    assert!(res.output.contains(&saved.to_string_lossy().into_owned()), "{}", res.output);
    let whole = std::fs::read_to_string(&saved).unwrap();
    assert_eq!(whole.lines().count(), 20_000);
    // A short result is untouched, and a cloud model's cap is the old one.
    assert_eq!(bash(&ctx, "echo short").await.output.trim(), "short");
    assert_eq!(BashLimits::for_small_context(false, Some(200_000.0)), BashLimits::default());
    assert_eq!(BashLimits::for_small_context(false, Some(32_768.0)).output_cap, 8_000);
    let _ = std::fs::remove_dir_all(dir);
}

/// A chat whose folder is a Nekko chat worktree, with an approver that fails
/// the test if it is asked (#2780).
#[cfg(not(windows))]
fn worktree_chat(tag: &str) -> (ToolContext, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("nekko-scoped-delete-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let wt = dir.join("repo").join(".git").join("nekko-worktrees").join("tidy-teal-wren");
    std::fs::create_dir_all(wt.join("build").join("deep")).unwrap();
    std::fs::write(wt.join(".git"), "gitdir: x\n").unwrap();
    std::fs::write(wt.join("keep.txt"), "keep\n").unwrap();
    let mut ctx = ToolContext::new(approver_fn(|c: ToolCall, r: String, _s: Severity| async move {
        panic!("asked to approve {:?}: {r}", c.input)
    }));
    ctx.mode = ChatMode::Guardrails;
    let path = wt.to_string_lossy().into_owned();
    ctx.workspaces = vec![Workspace { id: "wt".into(), path: path.clone() }];
    ctx.default_cwd = Some(path);
    (ctx, dir)
}

#[cfg(not(windows))]
#[tokio::test]
async fn a_delete_inside_a_chat_worktree_runs_without_asking() {
    let (ctx, dir) = worktree_chat("run");
    let wt = std::path::PathBuf::from(ctx.default_cwd.clone().unwrap());
    let res = bash(&ctx, "rm -rf build").await;
    assert!(!res.is_error, "{}", res.output);
    assert!(!wt.join("build").exists());
    assert!(wt.join("keep.txt").exists() && wt.join(".git").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(not(windows))]
#[tokio::test]
async fn a_delete_that_could_wipe_the_drive_is_refused_even_in_yolo() {
    let (mut ctx, dir) = worktree_chat("refuse");
    ctx.mode = ChatMode::Yolo;
    // A `touch` ahead of the delete shows whether the command reached the shell.
    let marker = dir.join("ran");
    for command in ["rm -rf /", "rm -rf ~", "rm -rf \"$HOME\"", "rm -rf", "cd / && rm -rf *"] {
        let res = bash(&ctx, &format!("touch {} ; {command}", marker.to_string_lossy())).await;
        assert!(res.is_error, "{command:?}: {}", res.output);
        assert!(res.output.starts_with("Blocked by guardrail ("), "{command:?}: {}", res.output);
        assert!(!marker.exists(), "{command:?} reached the shell");
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// A plugin's run gets a plain environment, never the engine's variables (#4334).
#[cfg(not(windows))]
#[tokio::test]
async fn a_plain_environment_keeps_path_and_home_and_drops_the_rest() {
    // cargo test sets CARGO_MANIFEST_DIR for the test process.
    assert!(std::env::var("CARGO_MANIFEST_DIR").is_ok());
    let mut ctx = context(BashLimits::default());
    let probe = r#"echo "${CARGO_MANIFEST_DIR:-none} ${HOME:+home} ${PATH:+path}""#;
    assert!(!bash(&ctx, probe).await.output.starts_with("none"));
    ctx.plain_env = true;
    assert_eq!(bash(&ctx, probe).await.output.trim(), "none home path");
}

/// #5400: a chat's commands keep temporary files in its own folder under the
/// app folder's `scratch`, which goes with the chat, not the system temp folder.
#[tokio::test]
async fn a_chats_commands_use_its_own_temp_folder() {
    let (mut ctx, dir) = folder_chat("chat-tmp");
    let app = dir.join("app");
    ctx.app_data_root = Some(app.to_string_lossy().into_owned());
    ctx.session_id = Some("s_tmp".into());
    #[cfg(windows)]
    let show = "echo %TEMP%";
    #[cfg(not(windows))]
    let show = "echo $TMPDIR";
    let res = bash(&ctx, show).await;
    assert!(!res.is_error, "{}", res.output);
    let want = app.join("scratch").join("tmp").join("s_tmp");
    assert_eq!(res.output.trim(), want.to_string_lossy());
    assert!(want.is_dir());
    let _ = std::fs::remove_dir_all(dir);
}
