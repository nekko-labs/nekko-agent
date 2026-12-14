//! Linux: a chat's shell commands run under bubblewrap with the deny set
//! hidden from the whole process tree (Profiles, "Enforcement" layer 3, the
//! OS sandbox; `sandbox::os`). The command text names no denied path in a
//! way the guardrail judges, so only the mounts can stop it.
//!
//! Runs where bwrap starts. Elsewhere it says so and passes, unless
//! `NEKKO_EXPECT_BWRAP` is set (CI sets it when its own probe of bwrap
//! works), so a machine that can confine never skips silently.
#![cfg(target_os = "linux")]

use nekko_tools::{
    ChatMode, ConfinementSupport, DenySet, Processes, SandboxMode, Severity, ToolCall, ToolContext, Workspace,
    approver_fn, confinement_support, execute,
};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

const MARK: &str = "profile-b-canary-7f3a";

fn usable() -> bool {
    match confinement_support() {
        ConfinementSupport::Unavailable(why) => {
            assert!(std::env::var_os("NEKKO_EXPECT_BWRAP").is_none(), "bwrap should work here but: {why}");
            eprintln!("skipped: {why}");
            false
        }
        _ => true,
    }
}

/// A chat whose folder is `<base>` (as a chat on the home folder holds
/// everything under it), with `<base>/mine` in it, and beside that
/// `<base>/work` (another profile's folder, with a marked file) and
/// `<base>/vault.json` (a denied file). Commands run in `<base>` and name
/// those relative, which the guardrail does not judge.
struct Rig {
    base: PathBuf,
    ctx: ToolContext,
}

impl Rig {
    fn new(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!("nekko-confine-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("mine")).unwrap();
        std::fs::create_dir_all(base.join("work").join("notes")).unwrap();
        std::fs::write(base.join("work").join("notes").join("a.txt"), MARK).unwrap();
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
            (base.join("work").to_string_lossy().into_owned(), Some("p_b".to_string())),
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
    if !usable() {
        return;
    }
    let rig = Rig::new("bash");
    // Relative: the guardrail does not judge it.
    let out = rig.bash("cat work/notes/a.txt; cat vault.json; ls -A work; echo done").await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // Assembled at run time.
    let out = rig.bash(&format!("cat {}; echo done", assembled(&rig.path("work/notes/a.txt")))).await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // Through a script, the guardrail's blind spot.
    let script = format!("cat {}\n", assembled(&rig.path("work/notes/a.txt")));
    std::fs::write(rig.base.join("mine").join("peek.sh"), script).unwrap();
    let out = rig.bash("sh mine/peek.sh; echo done").await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
    // Nor write there.
    let out = rig.bash("echo x > work/planted.txt; echo x > vault.json; echo done").await;
    assert!(out.contains("done"), "{out}");
    assert!(!rig.base.join("work").join("planted.txt").exists());
    assert_eq!(std::fs::read_to_string(rig.base.join("vault.json")).unwrap(), MARK);
}

#[tokio::test]
async fn bash_cannot_reach_around_through_another_processes_root() {
    if !usable() {
        return;
    }
    let rig = Rig::new("procroot");
    // This test process stands in for the daemon: it sees the host's mounts.
    let target = format!("/proc/{}/root{}", std::process::id(), rig.path("work/notes/a.txt"));
    let out = rig.bash(&format!("cat {}; echo done", assembled(&target))).await;
    assert!(!out.contains(MARK), "{out}");
    assert!(out.contains("done"), "{out}");
}

#[tokio::test]
async fn the_chats_own_folder_and_the_host_are_as_they_were() {
    if !usable() {
        return;
    }
    let rig = Rig::new("own");
    let out = rig.bash("cat mine/readme.txt; echo written > mine/new.txt; cat mine/new.txt").await;
    assert!(out.contains("mine") && out.contains("written"), "{out}");
    assert_eq!(std::fs::read_to_string(rig.base.join("mine").join("new.txt")).unwrap().trim(), "written");
    let out = rig.bash("ls / | grep -c '^usr$'").await;
    assert!(out.starts_with('1'), "{out}");
}

#[tokio::test]
async fn a_background_process_is_confined_too() {
    if !usable() {
        return;
    }
    let rig = Rig::new("process");
    let out = rig.base.join("mine").join("out.txt");
    let command = "cat work/notes/a.txt > mine/out.txt 2>&1; echo finished >> mine/out.txt";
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
    let out = rig.bash("cat work/notes/a.txt").await;
    assert!(out.contains(MARK), "{out}");
}
