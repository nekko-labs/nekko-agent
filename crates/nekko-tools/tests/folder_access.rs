//! A chat's tools reach its folders and the subfolders under them. A path
//! outside them is put to the user through the approver (`approve_folder`):
//! allowed, it runs once for that call; refused, the call fails. The app's
//! own data folders stay reachable. Edge cases: `..`, links, sibling folders
//! that share a prefix, relative paths, case and slash differences, and the
//! shell's working directory and the paths its command names.
use nekko_tools::{
    ChatMode, Dialect, SandboxMode, Severity, ToolCall, ToolContext, ToolResult, Workspace, approver_fn, command_paths,
    command_paths_in, execute,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

fn temp(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("nekko-folder-access-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    std::fs::canonicalize(p).unwrap()
}

/// The reasons the approver was asked, in order.
#[derive(Clone, Default)]
struct Asked(Arc<Mutex<Vec<String>>>);

impl Asked {
    fn count(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

/// A chat with `folders` (the first is the main folder when `main` is set).
fn chat(
    folders: &[&Path],
    main: Option<&Path>,
    allow: bool,
    mode: ChatMode,
    sandbox: SandboxMode,
) -> (ToolContext, Asked) {
    let asked = Asked::default();
    let seen = asked.clone();
    let approver = approver_fn(move |_: ToolCall, reason: String, _: Severity| {
        seen.0.lock().unwrap().push(reason);
        async move { allow }
    });
    let mut ctx = ToolContext::new(approver);
    ctx.mode = mode;
    ctx.sandbox_mode = sandbox;
    ctx.workspaces = folders
        .iter()
        .enumerate()
        .map(|(i, p)| Workspace { id: format!("f{i}"), path: p.to_string_lossy().into_owned() })
        .collect();
    ctx.default_cwd = main.map(|p| p.to_string_lossy().into_owned());
    (ctx, asked)
}

async fn call(ctx: &ToolContext, name: &str, input: Value) -> ToolResult {
    execute(&ToolCall { id: "t".into(), name: name.into(), input }, ctx).await
}

fn refused(result: &ToolResult) -> bool {
    result.is_error && result.output.contains("outside this chat's folders")
}

#[tokio::test]
async fn an_approved_outside_path_stays_allowed_for_the_rest_of_the_chat() {
    let (main, other) = (temp("allow-main"), temp("allow-other"));
    std::fs::write(other.join("notes.txt"), "outside").unwrap();
    let file = other.join("notes.txt").to_string_lossy().into_owned();
    let (ctx, asked) = chat(&[&main], Some(&main), true, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": file })).await;
    assert!(!read.is_error && read.output == "outside", "{}", read.output);
    assert_eq!(asked.count(), 1);
    assert!(asked.0.lock().unwrap()[0].contains("outside this chat's folders"));
    // Approved once: the same file runs with no second prompt.
    let again = call(&ctx, "read_file", json!({ "path": file })).await;
    assert!(!again.is_error && again.output == "outside", "{}", again.output);
    assert_eq!(asked.count(), 1);
    // A file grant covers that file only: its folder is a new path, so it asks.
    let listed = call(&ctx, "list_dir", json!({ "path": other.to_string_lossy() })).await;
    assert!(!listed.is_error, "{}", listed.output);
    assert_eq!(asked.count(), 2);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn allow_all_for_a_chat_stops_outside_prompts_there_and_only_there() {
    let (main, other) = (temp("open-main"), temp("open-other"));
    std::fs::write(other.join("x.txt"), "x").unwrap();
    let file = other.join("x.txt").to_string_lossy().into_owned();
    // The chat's access is shared by its turns; another chat has its own.
    let access = Arc::new(Mutex::new(nekko_tools::ChatAccess::default()));
    let (mut this_chat, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    this_chat.chat_access = access.clone();
    access.lock().unwrap().open = true;
    let read = call(&this_chat, "read_file", json!({ "path": file })).await;
    assert!(!read.is_error && read.output == "x", "{}", read.output);
    assert_eq!(asked.count(), 0);
    let (other_chat, asked_other) =
        chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let refused_read = call(&other_chat, "read_file", json!({ "path": file })).await;
    assert!(refused(&refused_read), "{}", refused_read.output);
    assert_eq!(asked_other.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_refused_outside_path_fails_and_writes_nothing() {
    let (main, other) = (temp("deny-main"), temp("deny-other"));
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let target = other.join("made.txt");
    let wrote = call(&ctx, "write_file", json!({ "path": target, "content": "x" })).await;
    assert!(refused(&wrote), "{}", wrote.output);
    assert!(wrote.output.contains("folder picker"), "{}", wrote.output);
    assert!(!target.exists());
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn folders_added_are_allowed_at_once_and_removed_ones_are_asked_again() {
    let (main, extra) = (temp("picker-main"), temp("picker-extra"));
    std::fs::write(extra.join("a.txt"), "extra").unwrap();
    let file = extra.join("a.txt").to_string_lossy().into_owned();
    let (with, asked) = chat(&[&main, &extra], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&with, "read_file", json!({ "path": file })).await;
    assert!(!read.is_error && read.output == "extra", "{}", read.output);
    assert_eq!(asked.count(), 0);
    // The same chat after the folder is removed from the picker.
    let (without, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&without, "read_file", json!({ "path": file })).await;
    assert!(refused(&read), "{}", read.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(extra).unwrap();
}

#[tokio::test]
async fn no_main_folder_still_allows_every_listed_folder() {
    let (a, b) = (temp("nomain-a"), temp("nomain-b"));
    std::fs::write(b.join("in-b.txt"), "b").unwrap();
    let (ctx, asked) = chat(&[&a, &b], None, false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": b.join("in-b.txt").to_string_lossy() })).await;
    assert!(!read.is_error && read.output == "b", "{}", read.output);
    assert_eq!(asked.count(), 0);
    std::fs::remove_dir_all(a).unwrap();
    std::fs::remove_dir_all(b).unwrap();
}

#[tokio::test]
async fn relative_paths_resolve_against_the_main_folder_and_subfolders_are_inside() {
    let (main, other) = (temp("rel-main"), temp("rel-other"));
    std::fs::create_dir_all(main.join("deep/er")).unwrap();
    std::fs::write(other.join("only-there.txt"), "x").unwrap();
    std::fs::write(main.join("deep/er/inside.txt"), "in").unwrap();
    let (ctx, asked) = chat(&[&main, &other], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    // A relative name that exists only in the second folder resolves in the main folder.
    let missing = call(&ctx, "read_file", json!({ "path": "only-there.txt" })).await;
    assert!(missing.is_error && missing.output.contains("File not found"), "{}", missing.output);
    let inside = call(&ctx, "read_file", json!({ "path": "deep/er/inside.txt" })).await;
    assert!(!inside.is_error && inside.output == "in", "{}", inside.output);
    assert_eq!(asked.count(), 0);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn traversal_out_of_a_folder_is_asked_but_staying_inside_is_not() {
    let (main, other) = (temp("trav-main"), temp("trav-other"));
    std::fs::create_dir_all(main.join("sub")).unwrap();
    std::fs::write(main.join("here.txt"), "here").unwrap();
    std::fs::write(other.join("secret.txt"), "secret").unwrap();
    let escape = format!("sub/../../{}/secret.txt", other.file_name().unwrap().to_string_lossy());
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let up = call(&ctx, "read_file", json!({ "path": escape })).await;
    assert!(refused(&up), "{}", up.output);
    assert_eq!(asked.count(), 1);
    let folded = call(&ctx, "read_file", json!({ "path": "sub/../here.txt" })).await;
    assert!(!folded.is_error && folded.output == "here", "{}", folded.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_sibling_folder_sharing_a_name_prefix_is_outside() {
    let base = temp("prefix");
    let (main, sibling) = (base.join("app"), base.join("app-old"));
    std::fs::create_dir_all(&main).unwrap();
    std::fs::create_dir_all(&sibling).unwrap();
    std::fs::write(sibling.join("x.txt"), "old").unwrap();
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": sibling.join("x.txt").to_string_lossy() })).await;
    assert!(refused(&read), "{}", read.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(base).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_inside_a_folder_that_points_outside_is_asked() {
    let (main, other) = (temp("link-main"), temp("link-other"));
    std::fs::write(other.join("secret.txt"), "secret").unwrap();
    std::os::unix::fs::symlink(&other, main.join("link")).unwrap();
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": main.join("link/secret.txt").to_string_lossy() })).await;
    assert!(refused(&read), "{}", read.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[cfg(windows)]
#[tokio::test]
async fn windows_paths_ignore_case_and_slash_direction() {
    let main = temp("win-main");
    std::fs::write(main.join("a.txt"), "a").unwrap();
    let text = main.join("a.txt").to_string_lossy().into_owned();
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    for variant in [text.to_uppercase(), text.replace('\\', "/"), text.to_lowercase().replace('\\', "/")] {
        let read = call(&ctx, "read_file", json!({ "path": variant })).await;
        assert!(!read.is_error && read.output == "a", "{variant}: {}", read.output);
    }
    assert_eq!(asked.count(), 0);
    std::fs::remove_dir_all(main).unwrap();
}

#[tokio::test]
async fn only_the_app_folders_scratch_is_reachable_without_a_prompt() {
    let (main, app) = (temp("app-main"), temp("app-data"));
    std::fs::create_dir_all(app.join("scratch")).unwrap();
    std::fs::write(app.join("scratch/state.json"), "{}").unwrap();
    std::fs::write(app.join("settings.json"), "{}").unwrap();
    let (mut ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    ctx.app_data_root = Some(app.to_string_lossy().into_owned());
    let read = call(&ctx, "read_file", json!({ "path": app.join("scratch/state.json").to_string_lossy() })).await;
    assert!(!read.is_error && read.output == "{}", "{}", read.output);
    assert_eq!(asked.count(), 0);
    // The app's settings, logs and memory are not the chat's folders: they ask.
    let _ = call(&ctx, "read_file", json!({ "path": app.join("settings.json").to_string_lossy() })).await;
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(app).unwrap();
}

#[tokio::test]
async fn every_sandbox_mode_routes_an_outside_path_to_the_approver() {
    let (main, other) = (temp("modes-main"), temp("modes-other"));
    std::fs::write(other.join("x.txt"), "x").unwrap();
    let file = other.join("x.txt").to_string_lossy().into_owned();
    for (mode, sandbox) in [
        (ChatMode::Guardrails, SandboxMode::Off),
        (ChatMode::Guardrails, SandboxMode::AskEverything),
        (ChatMode::Guardrails, SandboxMode::WorkspaceJail),
    ] {
        let (ctx, asked) = chat(&[&main], Some(&main), false, mode, sandbox);
        let read = call(&ctx, "read_file", json!({ "path": file })).await;
        assert!(refused(&read), "{mode:?}/{sandbox:?}: {}", read.output);
        assert_eq!(asked.count(), 1, "{mode:?}/{sandbox:?}");
    }
    // No restrictions has no folder prompt. Off has no folder limit either: it runs.
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Yolo, SandboxMode::Off);
    let read = call(&ctx, "read_file", json!({ "path": file })).await;
    assert!(!read.is_error, "yolo/Off: {}", read.output);
    assert_eq!(asked.count(), 0, "yolo/Off");
    // Under the workspace jail, No restrictions still confines native tools: HEAD's refusal, no prompt.
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Yolo, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": file })).await;
    assert!(read.is_error && read.output.contains("is outside the workspace folders"), "{}", read.output);
    assert_eq!(asked.count(), 0, "yolo/WorkspaceJail");
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_chat_with_no_folders_asks_about_every_path() {
    let other = temp("nofolder-other");
    std::fs::write(other.join("x.txt"), "x").unwrap();
    let (ctx, asked) = chat(&[], None, false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": other.join("x.txt").to_string_lossy() })).await;
    assert!(refused(&read), "{}", read.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_shell_command_outside_the_folders_is_asked_before_it_runs() {
    let (main, other) = (temp("sh-main"), temp("sh-other"));
    let target = other.join("made.txt").to_string_lossy().replace('\\', "/");
    let command = format!("echo x > \"{target}\"");
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let denied = call(&ctx, "bash", json!({ "command": command })).await;
    assert!(refused(&denied), "{}", denied.output);
    assert!(!other.join("made.txt").exists());
    assert_eq!(asked.count(), 1);
    // No restrictions: the same command runs without a question, and so does a command inside.
    // No restrictions runs the shell as HEAD did (its paths were never checked there): it runs, nothing is asked.
    let (yolo, yolo_asked) = chat(&[&main], Some(&main), false, ChatMode::Yolo, SandboxMode::WorkspaceJail);
    let ran = call(&yolo, "bash", json!({ "command": command })).await;
    assert!(!ran.is_error, "{}", ran.output);
    assert!(other.join("made.txt").exists());
    assert_eq!(yolo_asked.count(), 0);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_shell_working_directory_outside_the_folders_is_asked() {
    let (main, other) = (temp("cwd-main"), temp("cwd-other"));
    let (ctx, asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let r = call(&ctx, "bash", json!({ "command": "echo hi", "cwd": other.to_string_lossy() })).await;
    assert!(refused(&r), "{}", r.output);
    assert_eq!(asked.count(), 1);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[test]
fn data_arguments_and_escapes_are_not_paths() {
    let cwd = if cfg!(windows) { r"C:\work\app" } else { "/work/app" };
    for command in [
        r"tr -cd '\r'",
        r"sed 's/\//x/' f",
        "grep -n '/api/' src",
        "printf '%s\\n' x",
        r#"echo "a\tb""#,
        "gh api /repos/o/r",
        "git log --format='%H'",
        r#"for f in crates/a.rs crates/b.rs; do echo "$f HEAD cr=$(git show HEAD:$f | tr -cd '\r' | wc -c)"; done"#,
    ] {
        assert!(command_paths(command, cwd).is_empty(), "{command}: {:?}", command_paths(command, cwd));
    }
}

#[test]
fn cmd_options_are_not_paths_and_single_quotes_are_plain() {
    let cwd = r"C:\work\app";
    assert!(command_paths_in("dir /b src", cwd, Dialect::Cmd).is_empty());
    assert!(command_paths_in("findstr /s foo *.rs", cwd, Dialect::Cmd).is_empty());
    if cfg!(windows) {
        assert!(!command_paths_in(r"dir /b C:\Users\x", cwd, Dialect::Cmd).is_empty());
        // In cmd a single quote is an ordinary character, so the path after it is a word of its own.
        assert!(!command_paths_in(r"type ' C:\Users\x", cwd, Dialect::Cmd).is_empty());
    }
}

#[test]
fn real_paths_in_a_command_are_still_paths() {
    let cwd = if cfg!(windows) { r"C:\work\app" } else { "/work/app" };
    for command in [
        "sed -n 1p /etc/passwd",
        "cat /etc/passwd",
        "ls /",
        "ls ..",
        "cat ~/notes.txt",
        "echo x > /tmp/out.txt",
        "grep -e foo /etc/hosts",
        "tr a b </etc/hosts",
        "ls src; cat /etc/hosts",
    ] {
        assert!(!command_paths(command, cwd).is_empty(), "{command}");
    }
    if cfg!(windows) {
        assert!(!command_paths(r"grep foo C:\Users\someone\x.txt", cwd).is_empty());
        assert!(!command_paths(r"ls C:\Users\someone\.nekko", cwd).is_empty());
    }
}

#[test]
fn command_paths_names_only_what_the_shell_could_reach_outside() {
    let cwd = if cfg!(windows) { r"C:\work\app" } else { "/work/app" };
    assert!(command_paths("ls -la src && cat src/main.rs", cwd).is_empty());
    assert!(command_paths("cat 2>/dev/null; echo \"a b\" | wc -l", cwd).is_empty());
    assert!(command_paths("git clone https://example.com/x.git", cwd).is_empty());
    let absolute = command_paths("cat /etc/hosts", cwd);
    assert!(absolute.iter().any(|p| p.ends_with("hosts")), "{absolute:?}");
    let parent = command_paths("cat ../secret.txt", cwd);
    assert_eq!(parent.len(), 1, "{parent:?}");
    assert!(parent[0].ends_with("secret.txt") && !parent[0].contains("app"), "{parent:?}");
    let flagged = command_paths("tool --out=/var/out.log", cwd);
    assert!(flagged.iter().any(|p| p.ends_with("out.log")), "{flagged:?}");
}

#[tokio::test]
async fn a_denied_command_never_prompts_for_a_folder_or_grants_one() {
    let main = temp("denied-cmd-main");
    let (ctx, asked) = chat(&[&main], Some(&main), true, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    // A deny guardrail (a raw disk write) is refused before the folder check, so the
    // approval a folder prompt would give cannot grant the outside path it names.
    let denied = call(&ctx, "bash", json!({ "command": "dd if=/etc/hosts of=out.bin" })).await;
    assert!(denied.is_error && denied.output.contains("Blocked by guardrail"), "{}", denied.output);
    assert_eq!(asked.count(), 0, "a denied command asks nothing");
    assert!(ctx.granted_paths().is_empty());
    std::fs::remove_dir_all(main).unwrap();
}

#[tokio::test]
async fn an_approved_folder_prompt_grants_only_that_path() {
    let (main, other) = (temp("grant-main"), temp("grant-other"));
    std::fs::write(other.join("a.txt"), "a").unwrap();
    let (ctx, asked) = chat(&[&main], Some(&main), true, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let file = other.join("a.txt").to_string_lossy().into_owned();
    let read = call(&ctx, "read_file", json!({ "path": file })).await;
    assert!(!read.is_error && read.output.contains('a'), "{}", read.output);
    assert_eq!(asked.count(), 1);
    assert_eq!(ctx.granted_paths(), vec![file]);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[tokio::test]
async fn a_host_tool_outside_path_is_asked_and_refused_or_granted() {
    let (main, other) = (temp("gate-main"), temp("gate-other"));
    std::fs::write(other.join("pic.png"), "png").unwrap();
    let pic = other.join("pic.png").to_string_lossy().into_owned();
    let tool = ToolCall { id: "p".into(), name: "generate_image".into(), input: json!({}) };
    async fn gate(tool: &ToolCall, ctx: &ToolContext, pic: &str) -> Result<(), String> {
        nekko_tools::gate_folders(tool, ctx, &[pic.to_string()], nekko_tools::assert_readable).await
    }
    // Refused: the call is stopped with the refusal, and nothing is granted.
    let (refuse, refuse_asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let refused_gate = gate(&tool, &refuse, &pic).await;
    assert!(refused_gate.is_err_and(|m| m.contains("outside this chat's folders")));
    assert_eq!(refuse_asked.count(), 1);
    assert!(refuse.granted_paths().is_empty());
    // Allowed: granted for the chat, so the next check passes without asking.
    let (allow, allow_asked) = chat(&[&main], Some(&main), true, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    assert!(gate(&tool, &allow, &pic).await.is_ok());
    assert!(gate(&tool, &allow, &pic).await.is_ok());
    assert_eq!(allow_asked.count(), 1);
    assert_eq!(allow.granted_paths(), vec![pic.clone()]);
    // Inside the folders nothing is asked.
    let (inside, inside_asked) = chat(&[&main], Some(&main), false, ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    std::fs::write(main.join("in.png"), "png").unwrap();
    let inner = main.join("in.png").to_string_lossy().into_owned();
    assert!(nekko_tools::gate_folders(&tool, &inside, &[inner], nekko_tools::assert_readable).await.is_ok());
    assert_eq!(inside_asked.count(), 0);
    // Under the jail in No restrictions: refused with HEAD's message and no prompt.
    let (jailed, jailed_asked) = chat(&[&main], Some(&main), true, ChatMode::Yolo, SandboxMode::WorkspaceJail);
    let jail = gate(&tool, &jailed, &pic).await;
    assert!(jail.is_err_and(|m| m.contains("is outside the workspace folders")));
    assert_eq!(jailed_asked.count(), 0);
    std::fs::remove_dir_all(main).unwrap();
    std::fs::remove_dir_all(other).unwrap();
}

#[test]
fn sed_scripts_that_read_or_write_files_name_them() {
    let cwd = if cfg!(windows) { r"C:\work\app" } else { "/work/app" };
    let read = command_paths("sed '1r /etc/hosts' notes.txt", cwd);
    assert!(read.iter().any(|p| p.ends_with("hosts")), "{read:?}");
    let write = command_paths("sed -n 'w /var/out.txt' notes.txt", cwd);
    assert!(write.iter().any(|p| p.ends_with("out.txt")), "{write:?}");
    let flag = command_paths("sed 's/a/b/w /var/flag.txt' notes.txt", cwd);
    assert!(flag.iter().any(|p| p.ends_with("flag.txt")), "{flag:?}");
    // A relative file name in a script is a path in the folder, not outside it.
    assert!(command_paths("sed '1r local.txt' notes.txt", cwd).iter().all(|p| p.ends_with("local.txt")));
    // Data, not files: a substitution with a slash, a plain print, an address that spells `r`.
    assert!(command_paths("sed 's/\\//x/' notes.txt", cwd).is_empty());
    assert!(command_paths("sed -n 1p notes.txt", cwd).is_empty());
    assert!(command_paths("sed '/r/p' notes.txt", cwd).is_empty());
}
