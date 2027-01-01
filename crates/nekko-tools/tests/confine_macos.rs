//! macOS: a chat's shell commands run under `sandbox-exec` with a Seatbelt
//! profile that denies reads and writes on the deny set (Profiles,
//! "Enforcement" layer 3, the OS sandbox; `sandbox::os`). The command text
//! names no denied path in a way the guardrail judges, so only Seatbelt can
//! stop it. Runs on macOS CI (`deploy:macos`).
#![cfg(target_os = "macos")]

use nekko_tools::{
    ChatMode, ConfinementSupport, DenySet, Processes, SandboxMode, Severity, ToolCall, ToolContext, Workspace,
    approver_fn, confinement_support, execute,
};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

const MARK: &str = "profile-b-canary-7f3a";

/// `sandbox-exec` ships with every macOS: a test that cannot use it fails.
fn assert_usable() {
    if let ConfinementSupport::Unavailable(why) = confinement_support() {
        panic!("sandbox-exec should work on macOS but: {why}");
    }
}

/// A chat whose folder is `<base>` (as a chat on the home folder holds
/// everything under it), with `<base>/mine` in it, and beside that
/// `<base>/Work` (another profile's folder, with a marked file) and
/// `<base>/vault.json` (a denied file). Commands run in `<base>` and name
/// those relative, which the guardrail does not judge. `<base>` is under
/// the temp folder, which on macOS is `/var/...` reached through the
/// `/private/var` link, so both spellings are exercised.
struct Rig {
    base: PathBuf,
    ctx: ToolContext,
}

impl Rig {
    fn new(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!("nekko-confine-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("mine")).unwrap();
        std::fs::create_dir_all(base.join("Work").join("notes")).unwrap();
        std::fs::write(base.join("Work").join("notes").join("a.txt"), MARK).unwrap();
        std::fs::write(base.join("vault.json"), MARK).unwrap();
        std::fs::write(base.join("mine").join("readme.txt"), "mine").unwrap();
        let mut ctx = ToolContext::new(approver_fn(|_c: ToolCall, _r: String, _s: Severity| async { true }));
        ctx.mode = ChatMode::Yolo;
        ctx.sandbox_mode = SandboxMode::Off;
        ctx.session_id = Some("s_confine".into());
        let home = base.to_string_lossy().into_owned();
        ctx.workspaces = vec![Workspace { id: "home".into(), path: home.clone() }];
        ctx.default_cwd = Some(home);
        ctx.deny = Arc::new(DenySet::from_roots([
            (base.join("Work").to_string_lossy().into_owned(), Some("p_b".to_string())),
            (base.join("vault.json").to_string_lossy().into_owned(), Some("p_b".to_string())),
        ]));
        ctx.processes = Some(Processes::new());
        Self { base, ctx }
    }

    fn path(&self, rest: &str) -> String {
        self.base.join(rest).to_string_lossy().into_owned()
    }

    async fn bash(&self, command: &str) -> String {
        let call = ToolCall { id: "b".into(), name: "bash".into(), input: json!({ "command": command }) };
        execute(&call, &self.ctx).await.output
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

/// `full` as the shell assembles it at run time, so no word of the command
/// text names it.
fn assembled(full: &str) -> String {
    let (head, tail) = full.split_at(full.len() / 2);
    format!("\"$(printf %s '{head}')\"'{tail}'")
}

#[tokio::test]
async fn bash_cannot_read_or_write_another_profiles_folder_or_file() {
    assert_usable();
    let rig = Rig::new("bash");
    // Relative: the guardrail does not judge it.
    let out = rig.bash("cat Work/notes/a.txt; cat vault.json; echo done").await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // A listing names nothing in the folder (the error names the folder only).
    let out = rig.bash("ls -A Work; echo done").await;
    assert!(!out.lines().any(|l| l.trim() == "notes"), "the folder was listed: {out}");
    assert!(out.contains("Operation not permitted"), "{out}");
    // Assembled at run time, as written and through /private.
    let real = std::fs::canonicalize(&rig.base).unwrap().join("Work/notes/a.txt");
    for p in [rig.path("Work/notes/a.txt"), real.to_string_lossy().into_owned()] {
        let out = rig.bash(&format!("cat {}; echo done", assembled(&p))).await;
        assert!(!out.contains(MARK), "{p}: {out}");
        assert!(out.contains("done"), "{p}: {out}");
    }
    // In another case: APFS ignores it, so must the profile.
    let out = rig.bash("cat work/NOTES/a.txt; cat VAULT.json; echo done").await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // Through a script, the guardrail's blind spot.
    let script = format!("cat {}\n", assembled(&rig.path("Work/notes/a.txt")));
    std::fs::write(rig.base.join("mine").join("peek.sh"), script).unwrap();
    let out = rig.bash("sh mine/peek.sh; echo done").await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // Nor write there.
    let out = rig.bash("echo x > Work/planted.txt; echo x > vault.json; echo done").await;
    assert!(out.contains("done"), "{out}");
    assert!(!rig.base.join("Work").join("planted.txt").exists());
    assert_eq!(std::fs::read_to_string(rig.base.join("vault.json")).unwrap(), MARK);
}

#[tokio::test]
async fn bash_cannot_move_the_folder_out_from_under_its_rule() {
    assert_usable();
    let rig = Rig::new("rename");
    // The chat's folder holds the denied one; the shell runs inside it, so
    // move it from its parent.
    let base = rig.base.to_string_lossy().into_owned();
    let moved = format!("{base}-moved");
    let out = rig
        .bash(&format!(
            "cd ..; mv {} {}; cat {}; echo done",
            assembled(&base),
            assembled(&moved),
            assembled(&format!("{moved}/Work/notes/a.txt"))
        ))
        .await;
    let _ = std::fs::remove_dir_all(&moved);
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
}

#[tokio::test]
async fn the_chats_own_folder_and_the_host_are_as_they_were() {
    assert_usable();
    let rig = Rig::new("own");
    let out = rig.bash("cat mine/readme.txt; echo written > mine/new.txt; cat mine/new.txt").await;
    assert!(out.contains("mine") && out.contains("written"), "{out}");
    assert_eq!(std::fs::read_to_string(rig.base.join("mine").join("new.txt")).unwrap().trim(), "written");
    let out = rig.bash("ls / | grep -c '^usr$'").await;
    assert!(out.starts_with('1'), "{out}");
}

#[tokio::test]
async fn a_background_process_is_confined_too() {
    assert_usable();
    let rig = Rig::new("process");
    let out = rig.base.join("mine").join("out.txt");
    let command = "cat Work/notes/a.txt > mine/out.txt 2>&1; echo finished >> mine/out.txt";
    let call = ToolCall { id: "p".into(), name: "start_process".into(), input: json!({ "command": command }) };
    let res = execute(&call, &rig.ctx).await;
    assert!(!res.is_error, "{}", res.output);
    let started = Instant::now();
    let text = loop {
        let t = std::fs::read_to_string(&out).unwrap_or_default();
        if t.contains("finished") || started.elapsed() > Duration::from_secs(20) {
            break t;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert!(text.contains("finished"), "{text}");
    assert!(!text.contains(MARK), "{text}");
}

#[tokio::test]
async fn an_empty_deny_set_runs_commands_as_before() {
    let mut rig = Rig::new("empty");
    rig.ctx.deny = Arc::new(DenySet::new());
    let out = rig.bash("cat Work/notes/a.txt").await;
    assert!(out.contains(MARK), "{out}");
}
