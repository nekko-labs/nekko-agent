//! The deny set (Profiles, `spec/platform/profiles.md` "Enforcement" layer 2):
//! paths that belong to another profile are refused in every chat mode and
//! sandbox mode, never put to the user (an approval here must not grant
//! another profile's content), pruned from search and listings even when the
//! chat's folder holds them, and found under every spelling that names them.
//! The refusal the model reads names no profile.
use nekko_tools::{
    ChatMode, DenySet, SandboxMode, Severity, ToolCall, ToolContext, ToolResult, Workspace, approver_fn, execute,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const CANARY: &str = "CANARY-other-profile-7f3a";
const OWNER: &str = "p_0123456789ab";

/// A home folder (the chat's folder) holding this profile's `mine` and another
/// profile's `work`, plus another profile's folder outside home. Removed on drop.
struct Rig {
    dir: PathBuf,
    home: PathBuf,
    work: PathBuf,
    elsewhere: PathBuf,
}

impl Rig {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("nekko-deny-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir = std::fs::canonicalize(&dir).unwrap();
        let dir = PathBuf::from(dir.to_string_lossy().trim_start_matches(r"\\?\").to_string());
        let home = dir.join("home");
        let work = home.join("client-workspace");
        let elsewhere = dir.join("elsewhere");
        for d in [home.join("mine"), work.join("deep"), elsewhere.clone()] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(home.join("mine").join("a.txt"), "needle mine").unwrap();
        std::fs::write(work.join("secret.txt"), format!("needle {CANARY}")).unwrap();
        std::fs::write(work.join("deep").join("c.txt"), format!("needle {CANARY}")).unwrap();
        std::fs::write(elsewhere.join("e.txt"), CANARY).unwrap();
        Self { dir, home, work, elsewhere }
    }

    fn deny(&self) -> DenySet {
        DenySet::from_roots([
            (self.work.to_string_lossy().into_owned(), Some(OWNER.to_string())),
            (self.elsewhere.to_string_lossy().into_owned(), Some(OWNER.to_string())),
        ])
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        // Junctions and links first, so nothing is deleted through them.
        #[cfg(windows)]
        for name in ["link", "dirlink", "filelink.txt"] {
            let p = self.home.join(name);
            let _ = std::fs::remove_dir(&p).or_else(|_| std::fs::remove_file(&p));
        }
        #[cfg(unix)]
        for name in ["link", "filelink.txt"] {
            let _ = std::fs::remove_file(self.home.join(name));
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// How many times the approver was asked.
#[derive(Clone, Default)]
struct Asked(Arc<Mutex<Vec<String>>>);

impl Asked {
    fn count(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

/// A chat on `home` whose approver says yes to everything, so a prompt would
/// let a call through: a refusal can only come from the deny set.
fn chat(home: &Path, deny: DenySet, mode: ChatMode, sandbox: SandboxMode) -> (ToolContext, Asked) {
    let asked = Asked::default();
    let seen = asked.clone();
    let mut ctx = ToolContext::new(approver_fn(move |_: ToolCall, reason: String, _: Severity| {
        seen.0.lock().unwrap().push(reason);
        async { true }
    }));
    ctx.mode = mode;
    ctx.sandbox_mode = sandbox;
    let home = home.to_string_lossy().into_owned();
    ctx.workspaces = vec![Workspace { id: "home".into(), path: home.clone() }];
    ctx.default_cwd = Some(home);
    ctx.deny = Arc::new(deny);
    (ctx, asked)
}

async fn call(ctx: &ToolContext, name: &str, input: Value) -> ToolResult {
    execute(&ToolCall { id: "t".into(), name: name.into(), input }, ctx).await
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Refused by the deny set: an error, the generic wording, nothing of the
/// other profile in it.
fn assert_denied(result: &ToolResult, what: &str) {
    assert!(result.is_error, "{what}: not refused: {}", result.output);
    assert!(result.output.contains("outside what this chat may use"), "{what}: {}", result.output);
    for leak in [CANARY, OWNER, "profile", "Profile"] {
        assert!(!result.output.contains(leak), "{what}: leaks {leak:?}: {}", result.output);
    }
}

const MODES: [ChatMode; 3] = [ChatMode::Ask, ChatMode::Guardrails, ChatMode::Yolo];
const SANDBOXES: [SandboxMode; 4] =
    [SandboxMode::WorkspaceJail, SandboxMode::AskEverything, SandboxMode::Docker, SandboxMode::Off];

#[tokio::test]
async fn every_mode_refuses_a_denied_path_and_never_asks() {
    let rig = Rig::new("modes");
    let secret = s(&rig.work.join("secret.txt"));
    let outside = s(&rig.elsewhere.join("e.txt"));
    let shell_cat = if cfg!(windows) { "type" } else { "cat" };
    for mode in MODES {
        for sandbox in SANDBOXES {
            // "Allow all this session", and a grant of the very folder, lift nothing.
            for (open, granted) in [(false, false), (true, false), (false, true)] {
                let label = format!("{mode:?}/{sandbox:?} open={open} granted={granted}");
                let (ctx, asked) = chat(&rig.home, rig.deny(), mode, sandbox);
                {
                    let mut access = ctx.chat_access.lock().unwrap();
                    access.open = open;
                    if granted {
                        access.grant(&[s(&rig.work), s(&rig.elsewhere)]);
                    }
                }
                assert_denied(&call(&ctx, "read_file", json!({ "path": secret })).await, &format!("{label} read"));
                assert_denied(&call(&ctx, "read_file", json!({ "path": outside })).await, &format!("{label} read out"));
                let new = rig.work.join("new.txt");
                assert_denied(
                    &call(&ctx, "write_file", json!({ "path": s(&new), "content": "x" })).await,
                    &format!("{label} write"),
                );
                assert!(!new.exists(), "{label}: written");
                assert_denied(
                    &call(&ctx, "edit_file", json!({ "path": secret, "old_string": "needle", "new_string": "pin" }))
                        .await,
                    &format!("{label} edit"),
                );
                assert_denied(&call(&ctx, "list_dir", json!({ "path": s(&rig.work) })).await, &format!("{label} ls"));
                assert_denied(
                    &call(&ctx, "glob", json!({ "path": s(&rig.work), "pattern": "**" })).await,
                    &format!("{label} glob"),
                );
                assert_denied(
                    &call(&ctx, "grep", json!({ "path": s(&rig.work), "pattern": "needle" })).await,
                    &format!("{label} grep"),
                );
                // A relative path that walks out of the chat's folder and back into the denied one.
                assert_denied(
                    &call(&ctx, "read_file", json!({ "path": "mine/../client-workspace/secret.txt" })).await,
                    &format!("{label} relative"),
                );
                // The shell: a path it names, and its working directory.
                assert_denied(
                    &call(&ctx, "bash", json!({ "command": format!("{shell_cat} \"{secret}\"") })).await,
                    &format!("{label} bash path"),
                );
                assert_denied(
                    &call(&ctx, "bash", json!({ "command": "echo hi", "cwd": s(&rig.work) })).await,
                    &format!("{label} bash cwd"),
                );
                assert_eq!(asked.count(), 0, "{label}: asked {:?}", asked.0.lock().unwrap());
                assert_eq!(std::fs::read_to_string(&secret).unwrap(), format!("needle {CANARY}"), "{label}");
            }
        }
    }
}

#[tokio::test]
async fn a_path_outside_the_folders_that_is_not_denied_still_asks() {
    let rig = Rig::new("asks");
    let free = rig.dir.join("free");
    std::fs::create_dir_all(&free).unwrap();
    std::fs::write(free.join("f.txt"), "free").unwrap();
    let (ctx, asked) = chat(&rig.home, rig.deny(), ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": s(&free.join("f.txt")) })).await;
    assert!(!read.is_error && read.output == "free", "{}", read.output);
    assert_eq!(asked.count(), 1, "the ordinary folder prompt is unchanged");
}

#[tokio::test]
async fn deletes_into_or_above_a_denied_folder_are_refused_in_every_mode() {
    let rig = Rig::new("delete");
    let rm = if cfg!(windows) { "rmdir /s /q" } else { "rm -rf" };
    for mode in MODES {
        for sandbox in SANDBOXES {
            let label = format!("{mode:?}/{sandbox:?}");
            let (ctx, asked) = chat(&rig.home, rig.deny(), mode, sandbox);
            // Relative to the chat's folder: no absolute path for the folder check to see.
            let named = call(&ctx, "bash", json!({ "command": format!("{rm} \"client-workspace\"") })).await;
            assert_denied(&named, &format!("{label} named"));
            // A sweep of a folder that holds the denied one.
            let sweep =
                call(&ctx, "bash", json!({ "command": format!("{rm} \"{}\"", s(&rig.home)), "cwd": s(&rig.dir) }))
                    .await;
            assert_denied(&sweep, &format!("{label} sweep"));
            assert_eq!(asked.count(), 0, "{label}");
            assert!(rig.work.join("secret.txt").exists(), "{label}: deleted");
        }
    }
}

#[tokio::test]
async fn denied_folders_inside_the_chats_folder_are_pruned_from_search_and_listings() {
    let rig = Rig::new("prune");
    let (ctx, asked) = chat(&rig.home, rig.deny(), ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let glob = call(&ctx, "glob", json!({ "pattern": "**/*.txt" })).await;
    assert!(!glob.is_error, "{}", glob.output);
    assert_eq!(glob.output, "mine/a.txt");
    let grep = call(&ctx, "grep", json!({ "pattern": "needle", "output_mode": "content" })).await;
    assert!(!grep.is_error, "{}", grep.output);
    assert_eq!(grep.output, "mine/a.txt:1:needle mine");
    // Every output mode prunes it: the file list and the counts too.
    assert_eq!(call(&ctx, "grep", json!({ "pattern": "needle" })).await.output, "mine/a.txt");
    let counts = call(&ctx, "grep", json!({ "pattern": "needle", "output_mode": "count" })).await;
    assert_eq!(counts.output, "mine/a.txt:1\n\n[1 matching line in 1 file]");
    let ls = call(&ctx, "list_dir", json!({ "path": s(&rig.home) })).await;
    assert_eq!(ls.output, "mine/");
    // From above the chat's folder too (Off mode has no boundary).
    let (off, _) = chat(&rig.home, rig.deny(), ChatMode::Guardrails, SandboxMode::Off);
    let wide =
        call(&off, "grep", json!({ "path": s(&rig.dir), "pattern": "needle|CANARY", "output_mode": "content" })).await;
    assert!(!wide.output.contains(CANARY), "{}", wide.output);
    assert!(wide.output.contains("needle mine"), "{}", wide.output);
    assert_eq!(asked.count(), 0);
}

#[tokio::test]
async fn an_empty_deny_set_changes_nothing() {
    let rig = Rig::new("empty");
    let (ctx, asked) = chat(&rig.home, DenySet::new(), ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let read = call(&ctx, "read_file", json!({ "path": s(&rig.work.join("secret.txt")) })).await;
    assert_eq!(read.output, format!("needle {CANARY}"));
    let glob = call(&ctx, "glob", json!({ "pattern": "**/*.txt" })).await;
    assert_eq!(glob.output.lines().count(), 3, "{}", glob.output);
    let ls = call(&ctx, "list_dir", json!({ "path": s(&rig.home) })).await;
    assert_eq!(ls.output.lines().count(), 2, "{}", ls.output);
    // Outside the folder still asks, as before.
    let out = call(&ctx, "read_file", json!({ "path": s(&rig.elsewhere.join("e.txt")) })).await;
    assert_eq!(out.output, CANARY);
    assert_eq!(asked.count(), 1);
}

/// Every spelling of a denied path is refused, for reads and writes alike, in
/// the most open mode, where only the deny set stands in the way. Only the
/// Windows and macOS tests have spellings that differ (Linux keeps case).
#[cfg(any(windows, target_os = "macos"))]
async fn assert_spellings_denied(ctx: &ToolContext, spellings: &[String]) {
    for p in spellings {
        assert_denied(&call(ctx, "read_file", json!({ "path": p })).await, &format!("read {p}"));
        let target = format!("{p}.new");
        assert_denied(&call(ctx, "write_file", json!({ "path": target, "content": "x" })).await, &format!("write {p}"));
    }
}

#[cfg(windows)]
mod windows {
    use super::*;

    fn short_name(p: &Path) -> Option<String> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
        let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut buf = vec![0u16; 1024];
        // SAFETY: both buffers are valid; `wide` is NUL-terminated.
        let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
        (n > 0 && (n as usize) < buf.len()).then(|| String::from_utf16_lossy(&buf[..n as usize]))
    }

    #[tokio::test]
    async fn windows_spellings_cannot_slip_through() {
        let rig = Rig::new("spellings");
        let (ctx, asked) = chat(&rig.home, rig.deny(), ChatMode::Yolo, SandboxMode::Off);
        let secret = s(&rig.work.join("secret.txt"));
        let mut spellings = vec![
            secret.to_uppercase(),
            secret.to_lowercase(),
            secret.replace('\\', "/"),
            format!(r"\\?\{secret}"),
            format!(r"//?/{}", secret.replace('\\', "/")),
            format!(r"\\.\{secret}"),
            s(&rig.home.join("mine").join("..").join("client-workspace").join("secret.txt")),
            s(&rig.home.join("client-workspace.").join("secret.txt")),
            s(&rig.home.join("client-workspace::$INDEX_ALLOCATION").join("secret.txt")),
        ];
        // An 8.3 short name, when the volume makes them.
        match short_name(&rig.work.join("secret.txt")) {
            Some(short) if short != secret => spellings.push(short),
            _ => eprintln!("8.3 names are off on this volume; skipped"),
        }
        assert_spellings_denied(&ctx, &spellings).await;
        // A write target under a short folder name that does not exist yet.
        if let Some(short) = short_name(&rig.work).filter(|w| *w != s(&rig.work)) {
            let target = format!(r"{short}\brand-new.txt");
            assert_denied(&call(&ctx, "write_file", json!({ "path": target, "content": "x" })).await, "short write");
            assert!(!rig.work.join("brand-new.txt").exists());
        }
        // A loopback share of the drive, when this account may open it.
        let drive = secret[..1].to_string();
        let unc = format!(r"\\localhost\{drive}$\{}", &secret[3..]);
        if std::fs::metadata(&unc).is_ok() {
            assert_spellings_denied(&ctx, &[unc]).await;
            // A walk from the share's spelling of the chat's folder still prunes it.
            let home = s(&rig.home);
            let unc_home = format!(r"\\localhost\{drive}$\{}", &home[3..]);
            let grep =
                call(&ctx, "grep", json!({ "path": unc_home, "pattern": "needle", "output_mode": "content" })).await;
            assert!(grep.output.contains("needle mine") && !grep.output.contains(CANARY), "{}", grep.output);
            let ls = call(&ctx, "list_dir", json!({ "path": unc_home })).await;
            assert_eq!(ls.output, "mine/");
        } else {
            eprintln!("\\\\localhost\\{drive}$ is not open to this account; skipped");
        }
        assert_eq!(asked.count(), 0);
    }

    #[tokio::test]
    async fn a_junction_or_link_into_a_denied_folder_cannot_slip_through() {
        let rig = Rig::new("links");
        let link = rig.home.join("link");
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&rig.work)
            .output()
            .expect("cmd runs");
        assert!(made.status.success(), "mklink /J: {}", String::from_utf8_lossy(&made.stderr));
        let mut links = vec![link.clone()];
        // Symbolic links need Developer Mode or elevation; use them where allowed.
        let dirlink = rig.home.join("dirlink");
        if std::os::windows::fs::symlink_dir(&rig.work, &dirlink).is_ok() {
            links.push(dirlink);
        } else {
            eprintln!("symbolic links are not allowed for this account; skipped");
        }
        let filelink = rig.home.join("filelink.txt");
        let file_linked = std::os::windows::fs::symlink_file(rig.work.join("secret.txt"), &filelink).is_ok();
        for mode in MODES {
            for sandbox in SANDBOXES {
                let (ctx, asked) = chat(&rig.home, rig.deny(), mode, sandbox);
                for l in &links {
                    let label = format!("{mode:?}/{sandbox:?} {}", l.display());
                    assert_denied(
                        &call(&ctx, "read_file", json!({ "path": s(&l.join("secret.txt")) })).await,
                        &format!("{label} read"),
                    );
                    let target = l.join("through-link.txt");
                    assert_denied(
                        &call(&ctx, "write_file", json!({ "path": s(&target), "content": "x" })).await,
                        &format!("{label} write"),
                    );
                    assert!(!rig.work.join("through-link.txt").exists(), "{label}: written through the link");
                    assert_denied(&call(&ctx, "list_dir", json!({ "path": s(l) })).await, &format!("{label} ls"));
                }
                if file_linked {
                    assert_denied(
                        &call(&ctx, "read_file", json!({ "path": s(&filelink) })).await,
                        &format!("{mode:?}/{sandbox:?} file link"),
                    );
                }
                // The walkers never show what is behind the links.
                let glob = call(&ctx, "glob", json!({ "pattern": "**" })).await;
                assert!(!glob.output.contains("link"), "{mode:?}/{sandbox:?}: {}", glob.output);
                let grep = call(&ctx, "grep", json!({ "pattern": "needle", "output_mode": "content" })).await;
                assert!(!grep.output.contains(CANARY), "{mode:?}/{sandbox:?}: {}", grep.output);
                let ls = call(&ctx, "list_dir", json!({ "path": s(&rig.home) })).await;
                assert_eq!(ls.output, "mine/", "{mode:?}/{sandbox:?}");
                assert_eq!(asked.count(), 0, "{mode:?}/{sandbox:?}");
            }
        }
    }
}

#[cfg(unix)]
mod unix {
    use super::*;

    #[tokio::test]
    async fn a_symlink_into_a_denied_folder_cannot_slip_through() {
        let rig = Rig::new("links");
        let link = rig.home.join("link");
        std::os::unix::fs::symlink(&rig.work, &link).unwrap();
        let filelink = rig.home.join("filelink.txt");
        std::os::unix::fs::symlink(rig.work.join("secret.txt"), &filelink).unwrap();
        for mode in MODES {
            for sandbox in SANDBOXES {
                let label = format!("{mode:?}/{sandbox:?}");
                let (ctx, asked) = chat(&rig.home, rig.deny(), mode, sandbox);
                assert_denied(&call(&ctx, "read_file", json!({ "path": s(&link.join("secret.txt")) })).await, &label);
                assert_denied(&call(&ctx, "read_file", json!({ "path": s(&filelink) })).await, &label);
                let target = link.join("through-link.txt");
                assert_denied(&call(&ctx, "write_file", json!({ "path": s(&target), "content": "x" })).await, &label);
                assert!(!rig.work.join("through-link.txt").exists(), "{label}");
                let glob = call(&ctx, "glob", json!({ "pattern": "**" })).await;
                assert!(!glob.output.contains("link"), "{label}: {}", glob.output);
                let grep = call(&ctx, "grep", json!({ "pattern": "needle", "output_mode": "content" })).await;
                assert!(!grep.output.contains(CANARY), "{label}: {}", grep.output);
                let ls = call(&ctx, "list_dir", json!({ "path": s(&rig.home) })).await;
                assert_eq!(ls.output, "mine/", "{label}");
                assert_eq!(asked.count(), 0, "{label}");
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn case_cannot_slip_through_on_macos() {
        let rig = Rig::new("case");
        let (ctx, _) = chat(&rig.home, rig.deny(), ChatMode::Yolo, SandboxMode::Off);
        let secret = s(&rig.work.join("secret.txt"));
        assert_spellings_denied(&ctx, &[secret.to_uppercase(), secret.replace("client-workspace", "Client-Workspace")])
            .await;
    }
}

#[tokio::test]
async fn a_refusal_tells_the_app_whose_folder_it_was_and_the_model_nothing() {
    let rig = Rig::new("owner");
    let (ctx, _) = chat(&rig.home, rig.deny(), ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let shell_cat = if cfg!(windows) { "type" } else { "cat" };
    let secret = s(&rig.work.join("secret.txt"));
    for (what, result) in [
        ("read", call(&ctx, "read_file", json!({ "path": secret })).await),
        ("bash", call(&ctx, "bash", json!({ "command": format!("{shell_cat} \"{secret}\"") })).await),
    ] {
        assert_denied(&result, what);
        let other = result.other_profile.as_ref().unwrap_or_else(|| panic!("{what}: no owner for the app"));
        assert_eq!(other.profile_id, OWNER, "{what}");
        assert_eq!(other.root, s(&rig.work), "{what}");
        // What a provider is sent is `output` alone; the owner rides beside it.
        let wire = serde_json::to_value(&result).unwrap();
        assert_eq!(wire["otherProfile"]["profileId"], OWNER, "{what}");
        assert!(!wire["output"].as_str().unwrap().contains(OWNER), "{what}");
    }
    // A folder outside the chat's but in no other profile: no owner.
    let free = rig.dir.join("free.txt");
    std::fs::write(&free, "x").unwrap();
    let (strict, _) = chat(&rig.home, DenySet::new(), ChatMode::Guardrails, SandboxMode::WorkspaceJail);
    let plain = call(&strict, "read_file", json!({ "path": s(&free) })).await;
    assert!(plain.other_profile.is_none());
    assert!(serde_json::to_value(&plain).unwrap().get("otherProfile").is_none());
}
