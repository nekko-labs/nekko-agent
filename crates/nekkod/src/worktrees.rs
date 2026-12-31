//! Chat worktrees, owned by the daemon (PF14): a worktree chat's own Git
//! checkout per repository, made on its first send, restored when it was
//! removed, listed and removed from Settings > Git management.
//!
//! A port of `chat-worktrees.ts`: `prepareChatWorktrees` (with
//! `restoreRemovedWorktrees`, `copyWorktreeIncludes` and the checkout names),
//! `chatWorkspaces`, `listChatWorktrees`, `removeChatWorktree` and
//! `runWorktreeSetup`, with Git run the same way (30-second limit, no console
//! window) and the same notices and errors. `chatWorktrees:list` and
//! `chatWorktrees:remove` are served here while the daemon knows the data
//! directory; chat admission uses [`prepare_turn`] and [`chat_workspaces`].

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) mod managed;
mod outputs;

pub const CHANNELS: &[&str] = &[
    "chatWorktrees:list",
    "chatWorktrees:remove",
    "storage:idleWorktrees",
    "storage:mergedReminder",
    "storage:removeWorktrees",
    "storage:worktreeOutputs",
];

const WORD_A: [&str; 20] = [
    "brisk", "calm", "bold", "quiet", "swift", "keen", "bright", "gentle", "nimble", "steady", "lucky", "merry",
    "plucky", "clever", "sunny", "cosy", "eager", "witty", "mellow", "tidy",
];
const WORD_B: [&str; 20] = [
    "amber", "coral", "indigo", "jade", "olive", "rose", "sage", "teal", "violet", "copper", "silver", "golden",
    "ivory", "maple", "ochre", "pearl", "plum", "ruby", "slate", "cobalt",
];
const WORD_C: [&str; 20] = [
    "otter", "heron", "lynx", "badger", "falcon", "marten", "ibis", "puffin", "stoat", "wren", "tapir", "quokka",
    "gecko", "koala", "finch", "moth", "robin", "seal", "fox", "cat",
];

const GIT_TIMEOUT: Duration = Duration::from_secs(30);

// ------------------------------------------------------------------ paths

fn p_resolve(parts: &[&str]) -> String {
    if cfg!(windows) { nekko_tools::path::win32::resolve(parts) } else { nekko_tools::path::posix::resolve(parts) }
}

fn p_join(parts: &[&str]) -> String {
    if cfg!(windows) { nekko_tools::path::win32::join(parts) } else { nekko_tools::path::posix::join(parts) }
}

fn disk_path(p: &str) -> String {
    let resolved = p_resolve(&[p]);
    let canonical = std::fs::canonicalize(&resolved).map(|p| p.to_string_lossy().into_owned()).unwrap_or(resolved);
    // Windows canonical paths use a verbatim prefix that Git does not report.
    if let Some(unc) = canonical.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    canonical.strip_prefix(r"\\?\").unwrap_or(&canonical).to_string()
}

fn p_relative(from: &str, to: &str) -> String {
    let (from, to) = (disk_path(from), disk_path(to));
    if cfg!(windows) {
        nekko_tools::path::win32::relative(&from, &to)
    } else {
        nekko_tools::path::posix::relative(&from, &to)
    }
}

/// Windows paths compare case-insensitively; Git reports them with forward slashes.
fn norm(p: &str) -> String {
    let r = disk_path(p);
    if cfg!(windows) { r.to_lowercase() } else { r }
}

fn exists(p: &str) -> bool {
    Path::new(p).exists()
}

// -------------------------------------------------------------------- git

/// A failed `execFileSync`, as `String(error)` and its `stderr` read.
#[derive(Debug)]
pub struct GitError {
    pub message: String,
    pub stderr: Option<String>,
}

impl GitError {
    /// `String(error.stderr ?? error)`.
    fn stderr_or_message(&self) -> String {
        self.stderr.clone().unwrap_or_else(|| self.message.clone())
    }
}

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: never flash a console on the user's screen.
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Run a command to completion with a time limit, feeding `input` to stdin.
/// Git never asks for credentials here: nobody is at a terminal to answer.
pub(crate) fn run(
    program: &str,
    args: &[&str],
    cwd: &str,
    input: Option<&[u8]>,
    limit: Duration,
) -> Result<(i32, Vec<u8>, Vec<u8>), String> {
    run_with_env(program, args, cwd, input, limit, &[])
}

/// `run` with extra environment variables, for secrets that must never
/// reach the command line (where any process listing shows them).
pub(crate) fn run_with_env(
    program: &str,
    args: &[&str],
    cwd: &str,
    input: Option<&[u8]>,
    limit: Duration,
    env: &[(String, String)],
) -> Result<(i32, Vec<u8>, Vec<u8>), String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if program == "git" {
        cmd.env("GIT_TERMINAL_PROMPT", "0");
        // Git Credential Manager asks in a window of its own (which GitHub
        // account?), whatever the line above says. Nobody asked for this git.
        cmd.env("GCM_INTERACTIVE", "never");
    }
    // A folder's own configuration must not name programs for these to run.
    cmd.envs(match program {
        "git" => nekko_tools::git_safe::git_env(cwd, args, env),
        "gh" => env.iter().cloned().chain(nekko_tools::git_safe::gh_env(cwd)).collect(),
        _ => env.to_vec(),
    });
    // Its own process group, so a timeout also ends what it started (a
    // fetch's `git remote-https`), which would otherwise hold the pipes open.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("Error: spawnSync {program} ENOENT")
        } else {
            format!("Error: spawnSync {program} {e}")
        }
    })?;
    if let (Some(data), Some(mut stdin)) = (input, child.stdin.take()) {
        let data = data.to_vec();
        std::thread::spawn(move || {
            let _ = std::io::Write::write_all(&mut stdin, &data);
        });
    }
    let read = |r: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut buf);
            }
            buf
        })
    };
    let out = read(child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    let err = read(child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>));
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() >= deadline => {
                #[cfg(unix)]
                // SAFETY: kill takes a process group id and a signal number, no pointers.
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(_) => break None,
        }
    };
    // Timed out: the readers are left behind rather than waited on, since
    // something the command started may still hold its pipes.
    let Some(status) = status else { return Err(format!("Error: spawnSync {program} ETIMEDOUT")) };
    let (stdout, stderr) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    Ok((status.code().unwrap_or(-1), stdout, stderr))
}

/// `git(cwd, args)`: trimmed stdout, or the error `execFileSync` throws.
///
/// Never takes an optional lock. A `git status` that did would rewrite the index,
/// which can collide with an agent committing in that worktree at the same moment,
/// and would make looking at an idle worktree count as using it ([`last_activity`]).
pub fn git(cwd: &str, args: &[&str]) -> Result<String, GitError> {
    git_env(cwd, args, &[("GIT_OPTIONAL_LOCKS".into(), "0".into())])
}

fn git_env(cwd: &str, args: &[&str], env: &[(String, String)]) -> Result<String, GitError> {
    match run_with_env("git", args, cwd, None, GIT_TIMEOUT, env) {
        Ok((0, out, _)) => Ok(nekko_js::trim(&String::from_utf8_lossy(&out)).to_string()),
        Ok((_, _, err)) => {
            let stderr = String::from_utf8_lossy(&err).into_owned();
            Err(GitError {
                message: format!("Error: Command failed: git {}\n{stderr}", args.join(" ")),
                stderr: Some(stderr),
            })
        }
        Err(message) => Err(GitError { message, stderr: None }),
    }
}

fn git_ok(cwd: &str, args: &[&str]) -> bool {
    git(cwd, args).is_ok()
}

// ------------------------------------------------------------------ names

/// `Math.random()`.
fn math_random() -> f64 {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    (u64::from_le_bytes(b) >> 11) as f64 / (1u64 << 53) as f64
}

/// `randomWorktreeName`: `adjective-colour-animal`.
pub fn random_worktree_name(random: &mut dyn FnMut() -> f64) -> String {
    let mut pick = |list: &[&'static str; 20]| list[((random() * 20.0).floor() as usize).min(19)];
    let a = pick(&WORD_A);
    let b = pick(&WORD_B);
    let c = pick(&WORD_C);
    format!("{a}-{b}-{c}")
}

/// `slugifyTitle`: lowercase ASCII words joined by dashes, at most 40 characters.
pub fn slugify_title(title: &str) -> String {
    use icu_normalizer::DecomposingNormalizerBorrowed;
    let decomposed = DecomposingNormalizerBorrowed::new_nfkd().normalize(title).to_lowercase();
    let mut out = String::new();
    let mut dash = false;
    for c in decomposed.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c);
        } else {
            dash = true;
        }
    }
    // `.replace(/^-+|-+$/g, '')` is implied (no leading dash, none trailing),
    // then `.slice(0, 40)` and a trailing dash cut once more.
    let cut: String = out.chars().take(40).collect();
    cut.trim_end_matches('-').to_string()
}

/// `worktreeName`: a chosen title's slug (numbered if taken), else three
/// random words (redrawn if taken).
pub fn worktree_name(session: &Value, taken: &dyn Fn(&str) -> bool, random: &mut dyn FnMut() -> f64) -> String {
    let title = session.get("title").and_then(Value::as_str).unwrap_or_default();
    let chosen = if session.get("titleAuto") == Some(&json!(false)) && !title.is_empty() && title != "New chat" {
        slugify_title(title)
    } else {
        String::new()
    };
    if !chosen.is_empty() {
        if !taken(&chosen) {
            return chosen;
        }
        for n in 2..100 {
            let name = format!("{chosen}-{n}");
            if !taken(&name) {
                return name;
            }
        }
    }
    for _ in 0..50 {
        let name = random_worktree_name(random);
        if !taken(&name) {
            return name;
        }
    }
    format!("{}-{}", random_worktree_name(random), radix36(nekko_oauth::now_ms() as u64))
}

fn radix36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

// ---------------------------------------------------------------- sessions

/// `getSessionWorkspaceIds`: the primary folder, then the supporting ones, each once.
pub fn session_workspace_ids(session: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |v: &Value| {
        let s = match v {
            Value::String(s) if !s.is_empty() => s.clone(),
            _ => return,
        };
        if !out.contains(&s) {
            out.push(s);
        }
    };
    if let Some(w) = session.get("workspaceId") {
        add(w);
    }
    for w in session.get("supportingWorkspaceIds").and_then(Value::as_array).into_iter().flatten() {
        add(w);
    }
    out
}

/// `getExecutionMode`.
pub fn execution_mode(session: &Value) -> String {
    match session.get("executionMode").and_then(Value::as_str) {
        Some(m) => m.to_string(),
        None if session.get("gitIsolation") == Some(&json!(false)) => "unified".into(),
        None => "worktree".into(),
    }
}

fn workspaces_of(settings: &Value) -> Vec<Value> {
    settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

fn stack_notice(parent: &Value) -> String {
    format!(
        "This chat builds on {}, branch {}, committed snapshot {}. Create the dependent PR against {}; gh pr create uses this configured base. After publishing, use Link stack in the PR panel to register it with GitHub. Recheck the parent before publishing; if it changes or merges, explicitly rebase this branch when safe. Never automatically reset other worktrees or force push.",
        s(parent, "url"),
        s(parent, "branch"),
        s(parent, "sha"),
        s(parent, "branch")
    )
}

/// `chatWorkspaces`: a chat's folders, each Git project pointed at its own checkout.
pub fn chat_workspaces(session: Option<&Value>, settings: &Value) -> Vec<Value> {
    let workspaces = workspaces_of(settings);
    let Some(session) = session else { return workspaces };
    session_workspace_ids(session)
        .iter()
        .filter_map(|id| {
            let mut folder = workspaces.iter().find(|w| s(w, "id") == id)?.clone();
            if session.get("gitIsolation") != Some(&json!(false))
                && let Some(path) = session.pointer(&format!("/gitWorktrees/{}/path", escape_pointer(id)))
            {
                folder["path"] = path.clone();
            }
            Some(folder)
        })
        .collect()
}

/// The folders a chat's tools may reach, as `{id, path}` objects: each folder
/// where the chat runs it (its worktree when isolated, see [`chat_workspaces`]),
/// then the picker folder itself, so the folder the user selected counts too.
/// A chat in a worktree runs inside its selected folder, but the selected folder
/// is not its worktree, so it must be listed here as well.
pub fn chat_access_workspaces(session: Option<&Value>, settings: &Value) -> Vec<Value> {
    let mut out = chat_workspaces(session, settings);
    let Some(session) = session else { return out };
    let picked = workspaces_of(settings);
    for id in session_workspace_ids(session) {
        let Some(folder) = picked.iter().find(|w| s(w, "id") == id) else { continue };
        if !out.iter().any(|w| s(w, "path") == s(folder, "path")) {
            out.push(folder.clone());
        }
    }
    out
}

fn escape_pointer(k: &str) -> String {
    k.replace('~', "~0").replace('/', "~1")
}

// ---------------------------------------------------------------- prepare

/// `prepareChatWorktrees`: provision a worktree chat's checkouts lazily (and
/// restore removed ones). Returns the checkouts made on this call, by folder
/// id, for the caller to run each project's setup command in.
#[cfg(test)]
fn prepare(session: &mut Value, settings: &Value) -> Result<Vec<(String, Value)>, String> {
    prepare_turn(session, settings, false)
}

pub fn prepare_turn(session: &mut Value, settings: &Value, defer: bool) -> Result<Vec<(String, Value)>, String> {
    if !nekko_js::truthy(session.get("gitIsolation")) {
        return Ok(Vec::new());
    }
    if !session.get("gitWorktrees").is_some_and(Value::is_object) {
        session["gitWorktrees"] = json!({});
    }
    let workspaces = workspaces_of(settings);
    let selected = session_workspace_ids(session);
    let mut new = Vec::new();
    let mut groups = std::collections::HashMap::new();
    // Check aliases before any checkout is written. A supporting workspace must not
    // silently inherit a different placement from the first workspace visited.
    for id in &selected {
        let Some(folder) = workspaces.iter().find(|w| s(w, "id") == id) else { continue };
        if let Some(saved) = session["gitWorktrees"].get(id).filter(|w| nekko_js::truthy(Some(w))) {
            groups.insert(norm(s(saved, "sourceRoot")), saved.get("managedProjectId").and_then(Value::as_str));
            continue;
        }
        let (folder_path, folder_name) = (s(folder, "path").to_string(), s(folder, "name").to_string());
        // Ordinary folders are skipped; a broken Git checkout must not silently run shared.
        let root = match git(&folder_path, &["rev-parse", "--show-toplevel"]) {
            Ok(r) => r,
            Err(e) => {
                let message = e.stderr_or_message();
                if message.to_lowercase().contains("not a git repository") {
                    continue;
                }
                return Err(format!("Could not inspect Git project {folder_name}: {message}"));
            }
        };
        let group = managed::project(settings, id)?;
        new.push((id.clone(), folder_path, folder_name, root, group));
    }
    for (_, _, _, root, group) in &new {
        if let Some(previous) = groups.insert(norm(root), *group)
            && previous != *group
        {
            return Err("The selected folders in this checkout do not have the same dependency project placement. Start a new chat with folders from one group.".into());
        }
    }
    let mut created = restore_removed(session, settings, defer)?;
    for id in &selected {
        let Some(folder) = workspaces.iter().find(|w| s(w, "id") == id) else { continue };
        if let Some(saved) = session["gitWorktrees"].get(id).filter(|w| nekko_js::truthy(Some(w))).cloned() {
            let sub = p_relative(s(&saved, "sourceRoot"), s(folder, "path"));
            if sub == ".."
                || sub.starts_with(&format!("..{}", std::path::MAIN_SEPARATOR))
                || Path::new(&sub).is_absolute()
            {
                return Err("The configured folder no longer belongs to this chat worktree.".into());
            }
            let root = s(&saved, "root");
            let path = if saved.get("managedProjectId").is_some() {
                managed::workspace_path(root, &sub, saved.get("followUpFrom").is_none())?
            } else {
                p_join(&[root, &sub])
            };
            session["gitWorktrees"][id]["path"] = json!(path);
        }
    }
    for (id, folder_path, folder_name, root, group) in new {
        let existing = session["gitWorktrees"].as_object().and_then(|m| {
            m.iter()
                .find(|(id, w)| selected.contains(id) && norm(s(w, "sourceRoot")) == norm(&root))
                .map(|(_, w)| w.clone())
        });
        if let Some(mut existing) = existing {
            if existing.get("managedProjectId").and_then(Value::as_str) != group {
                return Err("The selected folders in this checkout do not have the same dependency project placement. Start a new chat with folders from one group.".into());
            }
            let sub = p_relative(&root, &folder_path);
            let path = if group.is_some() {
                managed::workspace_path(s(&existing, "root"), &sub, existing.get("followUpFrom").is_none())?
            } else {
                p_join(&[s(&existing, "root"), &sub])
            };
            existing["path"] = json!(path);
            session["gitWorktrees"][&id] = existing;
            continue;
        }
        let checkout = make_checkout(session, settings, &root, &folder_path, &id, group).map_err(|e| {
            format!("Could not prepare isolated checkout for {folder_name}. No shared-checkout fallback was used: {e}")
        });
        let checkout = checkout?;
        session["gitWorktrees"][&id] = checkout.clone();
        created.push((id, checkout));
    }
    Ok(created)
}

fn make_checkout(
    session: &Value,
    settings: &Value,
    root: &str,
    folder_path: &str,
    workspace_id: &str,
    group: Option<&str>,
) -> Result<Value, String> {
    let gm = |e: GitError| e.message;
    let parent = session.get("gitStackParent").filter(|p| s(p, "workspaceId") == workspace_id);
    if let Some(parent) = parent {
        let sha = s(parent, "sha");
        if ![40, 64].contains(&sha.len()) || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("Invalid parent PR commit. Start the stacked chat again.".into());
        }
        git(root, &["check-ref-format", &format!("refs/heads/{}", s(parent, "branch"))]).map_err(gm)?;
    }
    let dirty = !git(root, &["status", "--porcelain"]).map_err(gm)?.is_empty();
    let common = p_resolve(&[root, &git(root, &["rev-parse", "--git-common-dir"]).map_err(gm)?]);
    let sub = p_relative(root, folder_path);
    let build = |target: &str, branch: &str| -> Result<Value, String> {
        let base = parent.map(|p| s(p, "sha")).unwrap_or("HEAD");
        git(root, &["worktree", "add", "-b", branch, target, base]).map_err(gm)?;
        let path = match group {
            Some(_) => managed::workspace_path(target, &sub, true)?,
            None => p_join(&[target, &sub]),
        };
        if let Some(parent) = parent {
            git(target, &["config", &format!("branch.{branch}.gh-merge-base"), s(parent, "branch")]).map_err(gm)?;
        }
        let local_changes =
            settings.pointer("/gitManagement/baseline").and_then(Value::as_str) == Some("local-changes");
        if parent.is_none() && dirty && local_changes {
            let (code, patch, err) =
                run("git", &["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD"], root, None, GIT_TIMEOUT)?;
            if code != 0 {
                return Err(format!(
                    "Error: Command failed: git diff --binary HEAD\n{}",
                    String::from_utf8_lossy(&err)
                ));
            }
            if !patch.is_empty() {
                let (code, _, err) = run("git", &["apply", "-"], target, Some(&patch), GIT_TIMEOUT)?;
                if code != 0 {
                    return Err(format!(
                        "Error: Git could not copy tracked changes: {}",
                        String::from_utf8_lossy(&err)
                    ));
                }
            }
        }
        let copied = copy_includes(root, target, group.is_some())?;
        if group.is_some() {
            managed::workspace_path(target, &sub, true)?;
        }
        let parent_notice = parent.map(stack_notice);
        let base = if let Some(notice) = &parent_notice {
            notice.as_str()
        } else if dirty {
            if local_changes {
                "This chat uses an isolated worktree with tracked local edits copied in. Untracked files were not copied."
            } else {
                "This chat starts in an isolated worktree from committed HEAD. Existing local changes are not included."
            }
        } else {
            "This chat uses an isolated Git worktree from committed HEAD."
        };
        let notice = include_notice(base.to_string(), &copied);
        let mut checkout =
            json!({"sourceRoot": root, "root": target, "path": path, "branch": branch, "notice": notice});
        if let Some(group) = group {
            checkout["managedProjectId"] = json!(group);
        }
        Ok(checkout)
    };
    if let Some(group) = group {
        managed::Placement::open(root, group, s(session, "profileId"), true)?
            .provision(session, root, None, false, false, build)
            .map(|(checkout, _)| checkout)
    } else {
        let home = p_join(&[&common, "nekko-worktrees"]);
        let taken = |n: &str| {
            exists(&p_join(&[&home, n]))
                || git_ok(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/nekko/{n}")])
        };
        let name = worktree_name(session, &taken, &mut math_random);
        std::fs::create_dir_all(&home).map_err(|e| format!("Error: {e}"))?;
        build(&p_join(&[&home, &name]), &format!("nekko/{name}"))
    }
}

fn include_notice(mut notice: String, copied: &[String]) -> String {
    if !copied.is_empty() {
        notice.push_str(&format!(" Copied from .worktreeinclude: {}.", copied.join(", ")));
    }
    notice
}

pub fn pending(session: &Value) -> bool {
    session
        .get("gitWorktrees")
        .and_then(Value::as_object)
        .is_some_and(|m| m.values().any(|w| w.get("followUpFrom").is_some()))
}

/// Plan a distinct path before building the prompt. No Git write or setup until a tool needs it.
fn restore_removed(session: &mut Value, settings: &Value, defer: bool) -> Result<Vec<(String, Value)>, String> {
    let entries: Vec<(String, Value)> = session["gitWorktrees"]
        .as_object()
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    let mut roots: Vec<String> = Vec::new();
    for (_, w) in &entries {
        let r = s(w, "root").to_string();
        if !roots.contains(&r) {
            roots.push(r);
        }
    }
    let mut restored = Vec::new();
    for root in roots {
        let Some((first_id, first)) = entries.iter().find(|(_, w)| s(w, "root") == root).cloned() else { continue };
        if first.get("managedProjectId").is_some() || managed::reserved(&root) || managed::reserved(&norm(&root)) {
            if let Some(checkout) = restore_managed(session, settings, &entries, &first, defer)? {
                restored.push(checkout);
            }
            continue;
        }
        // A linked worktree has a `.git` file; a bare folder left behind is not a checkout.
        if exists(&p_join(&[&root, ".git"]))
            && !entries.iter().any(|(_, w)| s(w, "root") == root && w.get("followUpFrom").is_some())
        {
            continue;
        }
        let (source, branch) = (s(&first, "sourceRoot").to_string(), s(&first, "branch").to_string());
        let parent = session
            .get("gitStackParent")
            .filter(|p| session["gitWorktrees"].get(s(p, "workspaceId")).is_some_and(|w| s(w, "root") == root))
            .cloned();
        let pending = first.get("followUpFrom").and_then(Value::as_str);
        let mut target = root.clone();
        let mut next = branch.clone();
        let previous = pending.unwrap_or(&branch);
        if parent.is_none() && (pending.is_none() || (defer && exists(&root))) {
            let home = Path::new(&root).parent().ok_or("Invalid worktree path")?;
            let name = worktree_name(
                session,
                &|n| {
                    let candidate = format!("nekko/{n}");
                    candidate == branch
                        || candidate == previous
                        || home.join(n).exists()
                        || git_ok(&source, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{candidate}")])
                },
                &mut math_random,
            );
            target = home.join(&name).to_string_lossy().into_owned();
            next = format!("nekko/{name}");
        }
        let notice = if parent.is_none() && defer {
            format!("The old checkout was cleaned up. Project tools will create {next}. Use a new PR for changes.")
        } else {
            let reference = format!("refs/heads/{previous}");
            let kept = git_ok(&source, &["rev-parse", "--verify", "--quiet", &reference]);
            let mut notice = if let Some(parent) = &parent {
                if !kept {
                    return Err("This stacked chat's branch was deleted. Start a new stacked chat; it cannot safely resume from HEAD.".into());
                }
                git_ok(&source, &["worktree", "prune"]);
                git(&source, &["worktree", "add", &target, &branch]).map_err(|e| e.message)?;
                format!("{} Restored from {branch}.", stack_notice(parent))
            } else {
                let base = if kept && !git_ok(&source, &["merge-base", "--is-ancestor", &reference, "HEAD"]) {
                    reference.as_str()
                } else {
                    "HEAD"
                };
                git(&source, &["worktree", "add", "-b", &next, &target, base])
                    .map_err(|e| format!("Could not create a fresh isolated checkout: {}", e.message))?;
                format!("Fresh checkout on {next} from {base}. Use a new PR for changes.")
            };
            let copied = copy_worktree_includes(&source, &target).map_err(|e| e.to_string())?;
            if !copied.is_empty() {
                notice.push_str(&format!(" Copied from .worktreeinclude: {}.", copied.join(", ")));
            }
            notice
        };
        if let Some(m) = session["gitWorktrees"].as_object_mut() {
            for w in m.values_mut() {
                if s(w, "root") == root {
                    w["path"] = json!(p_join(&[&target, &p_relative(&root, s(w, "path"))]));
                    w["root"] = json!(target);
                    w["branch"] = json!(next);
                    if parent.is_none() && defer {
                        w["followUpFrom"] = json!(previous);
                    } else if let Some(fields) = w.as_object_mut() {
                        fields.remove("followUpFrom");
                    }
                    w["notice"] = json!(notice);
                }
            }
        }
        if defer && parent.is_none() {
            continue;
        }
        let first_now = session["gitWorktrees"].get(&first_id).cloned().unwrap_or(first);
        restored.push((first_id, first_now));
    }
    Ok(restored)
}

fn restore_managed(
    session: &mut Value,
    settings: &Value,
    entries: &[(String, Value)],
    first: &Value,
    defer: bool,
) -> Result<Option<(String, Value)>, String> {
    let root = s(first, "root");
    let group = s(first, "managedProjectId");
    let source = s(first, "sourceRoot");
    let mut aliases = Vec::new();
    let workspaces = workspaces_of(settings);
    let selected = session_workspace_ids(session);
    for (id, entry) in entries.iter().filter(|(_, w)| s(w, "root") == root) {
        if !selected.contains(id) {
            continue;
        }
        let workspace =
            workspaces.iter().find(|w| s(w, "id") == id).ok_or("The managed workspace is no longer saved.")?;
        if group.is_empty()
            || managed::project(settings, id)?.filter(|g| *g == group).is_none()
            || s(entry, "managedProjectId") != group
            || s(entry, "sourceRoot") != source
        {
            return Err(
                "The managed checkout no longer belongs to its saved dependency project. No legacy fallback was used."
                    .into(),
            );
        }
        let actual = git(s(workspace, "path"), &["rev-parse", "--show-toplevel"]).map_err(|e| e.message)?;
        if norm(&actual) != norm(source) {
            return Err("The configured folder no longer belongs to this managed checkout's source repository.".into());
        }
        aliases.push((id, p_relative(source, s(workspace, "path"))));
    }
    if aliases.is_empty() {
        return Ok(None);
    }
    let placement = managed::Placement::open(source, group, s(session, "profileId"), false)?;
    let pending = first.get("followUpFrom").is_some();
    let old = if pending {
        first.get("managedPrevious").ok_or("The managed checkout recovery record is missing.")?
    } else {
        first
    };
    if placement.present(session, source, old)? {
        if pending {
            return Err("The old managed checkout has reappeared. Inspect it before continuing.".into());
        }
        return Ok(None);
    }
    let parent = session.get("gitStackParent").filter(|p| aliases.iter().any(|(id, _)| *id == s(p, "workspaceId")));
    let previous = s(old, "branch");
    let (mut checkout, ready) = placement.provision(session, source, Some(old), parent.is_some(), defer && parent.is_none(), |target, branch| {
        let reference = format!("refs/heads/{previous}");
        let kept = git_ok(source, &["rev-parse", "--verify", "--quiet", &reference]);
        let notice = if let Some(parent) = parent {
            if !kept {
                return Err("This stacked chat's branch was deleted. Start a new stacked chat; it cannot safely resume from HEAD.".into());
            }
            git(source, &["worktree", "add", target, branch]).map_err(|e| e.message)?;
            format!("{} Restored from {branch}.", stack_notice(parent))
        } else {
            let base = if kept && !git_ok(source, &["merge-base", "--is-ancestor", &reference, "HEAD"]) {
                reference.as_str()
            } else {
                "HEAD"
            };
            git(source, &["worktree", "add", "-b", branch, target, base]).map_err(|e| e.message)?;
            format!("Fresh checkout on {branch} from {base}. Use a new PR for changes.")
        };
        for (_, sub) in &aliases {
            managed::workspace_path(target, sub, true)?;
        }
        let copied = copy_includes(source, target, true)?;
        Ok(json!({"sourceRoot": source, "root": target, "branch": branch, "managedProjectId": group, "notice": include_notice(notice, &copied)}))
    })?;
    if !ready {
        checkout["sourceRoot"] = json!(source);
        checkout["managedProjectId"] = json!(group);
        checkout["followUpFrom"] = json!(previous);
        checkout["managedPrevious"] = json!({"root": s(old, "root"), "branch": previous});
        checkout["notice"] = json!(format!(
            "The old checkout was cleaned up. Project tools will create {}. Use a new PR for changes.",
            s(&checkout, "branch")
        ));
    }
    let setup_workspace = parent.map(|p| s(p, "workspaceId").to_string());
    let mut restored = None;
    for (id, sub) in aliases {
        let mut entry = checkout.clone();
        entry["path"] = json!(managed::workspace_path(s(&checkout, "root"), &sub, ready)?);
        if ready && (restored.is_none() || setup_workspace.as_ref() == Some(id)) {
            restored = Some((id.clone(), entry.clone()));
        }
        session["gitWorktrees"][id] = entry;
    }
    Ok(restored)
}

/// `copyWorktreeIncludes`: the gitignored files `.worktreeinclude` lists,
/// copied into a new checkout, never over an existing file.
pub fn copy_worktree_includes(root: &str, target: &str) -> Result<Vec<String>, String> {
    copy_includes(root, target, false)
}

fn copy_includes(root: &str, target: &str, managed: bool) -> Result<Vec<String>, String> {
    let list = p_join(&[root, ".worktreeinclude"]);
    if managed {
        match std::fs::symlink_metadata(&list) {
            Ok(m) if m.is_file() => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            _ => return Err("A managed checkout requires a regular .worktreeinclude file.".into()),
        }
    }
    if !exists(&list) {
        return Ok(Vec::new());
    }
    let candidates = git(
        root,
        &["ls-files", "-z", "--others", "--ignored", "--directory", "--no-empty-directory", "--exclude-from", &list],
    )
    .map_err(|e| e.message)?;
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    // check-ignore applies the repository's own ignore rules; it exits 1 when nothing matches.
    let ignored = match run("git", &["check-ignore", "-z", "--stdin"], root, Some(candidates.as_bytes()), GIT_TIMEOUT) {
        Ok((0, out, _)) => {
            String::from_utf8_lossy(&out).split('\0').filter(|x| !x.is_empty()).map(str::to_string).collect::<Vec<_>>()
        }
        _ => return Ok(Vec::new()),
    };
    let mut copied = Vec::new();
    for rel in ignored {
        let to = p_join(&[target, &rel]);
        if managed {
            if !managed::copy_include(root, target, &rel)? {
                continue;
            }
        } else {
            if exists(&to) {
                continue;
            }
            copy_recursive(Path::new(&p_join(&[root, &rel])), Path::new(&to)).map_err(|e| format!("Error: {e}"))?;
        }
        copied.push(rel.trim_end_matches('/').to_string());
    }
    Ok(copied)
}

/// `cpSync(from, to, { recursive: true, force: false })`.
fn copy_recursive(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if to.exists() {
            return Ok(());
        }
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(from, to).map(|_| ())
    }
}

/// `runWorktreeSetup`: a project's setup command in a new checkout, its
/// output streamed to `on_output`. Never fails: `(ok, detail)`.
#[cfg(test)]
pub async fn run_setup(
    command: &str,
    cwd: &str,
    on_output: impl FnMut(String) + Send,
    limit: Duration,
) -> (bool, String) {
    run_setup_with_cancel(command, cwd, on_output, limit, None).await
}

pub async fn run_setup_with_cancel(
    command: &str,
    cwd: &str,
    mut on_output: impl FnMut(String) + Send,
    limit: Duration,
    cancel: Option<&nekko_loop::Cancel>,
) -> (bool, String) {
    use tokio::io::AsyncReadExt;
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new(std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()));
        c.args(["/d", "/s", "/c"]);
        #[cfg(windows)]
        c.raw_arg(format!("\"{command}\""));
        c
    } else {
        let mut c = tokio::process::Command::new("/bin/sh");
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return (false, e.to_string()),
    };
    let pid = child.id();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let mut readers = Vec::new();
    for pipe in [
        child.stdout.take().map(|p| Box::new(p) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child.stderr.take().map(|p| Box::new(p) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        readers.push(tokio::spawn(async move {
            let mut pipe = pipe;
            let mut buf = vec![0u8; 8192];
            while let Ok(n) = pipe.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
            }
        }));
    }
    drop(tx);
    let deadline = tokio::time::sleep(limit);
    tokio::pin!(deadline);
    let mut status = loop {
        tokio::select! {
            Some(text) = rx.recv() => on_output(text),
            status = child.wait() => break Some(status),
            _ = &mut deadline => break None,
            _ = async { match cancel { Some(c) => c.cancelled().await, None => std::future::pending::<()>().await } } => break None,
        }
    };
    // Exit can win the select before the pipe tasks have published final output.
    // Wait for EOF within the original deadline, then stop any lingering readers.
    if status.is_some() {
        loop {
            tokio::select! {
                text = rx.recv() => match text {
                    Some(text) => on_output(text),
                    None => break,
                },
                _ = &mut deadline => break,
                _ = async { match cancel { Some(c) => c.cancelled().await, None => std::future::pending::<()>().await } } => { status = None; break; },
            }
        }
    }
    for reader in readers {
        reader.abort();
    }
    while let Ok(text) = rx.try_recv() {
        on_output(text);
    }
    match status {
        Some(Ok(s)) if s.success() => (true, String::new()),
        Some(Ok(s)) => (false, format!("exit code {}", s.code().map_or("null".to_string(), |c| c.to_string()))),
        Some(Err(e)) => (false, e.to_string()),
        None => {
            // A shell's children outlive it on Windows unless the whole tree is killed.
            if cfg!(windows)
                && let Some(pid) = pid
            {
                let mut k = Command::new("taskkill");
                k.args(["/pid", &pid.to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null());
                no_window(&mut k);
                let _ = k.status();
            }
            #[cfg(unix)]
            if let Some(pid) = pid {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            let _ = child.kill().await;
            (
                false,
                if cancel.is_some_and(|c| c.is_cancelled()) {
                    "cancelled".into()
                } else {
                    format!("stopped after {} minutes", (limit.as_secs_f64() / 60.0).round())
                },
            )
        }
    }
}

// --------------------------------------------------------- list and remove

/// The chat that owns a checkout, for the list.
pub struct Owner {
    pub id: String,
    pub title: String,
    pub running: bool,
}

/// A linked worktree found through Git, before its status is read.
pub(crate) struct Candidate {
    pub(crate) root: String,
    common: String,
    listed_head: String,
    source_root: String,
    project_name: String,
    branch: Option<String>,
    /// `Some(reason)` when Git has it locked (`git worktree lock`); the reason may be empty.
    locked: Option<String>,
    chat: Option<Owner>,
    /// Made by a chat: under `<git-common-dir>/nekko-worktrees/`, or a chat's
    /// own record names it, or a managed receipt proves ownership.
    made_by_chat: bool,
    managed: bool,
}

/// At most this many worktrees are read at once: each read is two Git
/// processes, and a repository can have dozens of worktrees.
const LIST_THREADS: usize = 8;

/// `(dirtyCount, unmergedCount)` of one worktree.
fn worktree_counts(c: &Candidate) -> (usize, f64) {
    let dirty =
        git(&c.root, &["status", "--porcelain"]).map(|o| o.split('\n').filter(|l| !l.is_empty()).count()).unwrap_or(0);
    let unmerged = c
        .branch
        .as_ref()
        .and_then(|br| git(&c.source_root, &["rev-list", "--count", &format!("HEAD..{br}")]).ok())
        .map(|n| nekko_js::string_to_number(&n))
        .filter(|n| nekko_js::truthy_number(*n))
        .unwrap_or(0.0);
    (dirty, unmerged)
}

/// `f` over every item, on up to `threads` threads, results in input order.
pub(crate) fn parallel_map<T: Sync, R: Send + Default + Clone>(
    items: &[T],
    threads: usize,
    f: impl Fn(&T) -> R + Sync,
) -> Vec<R> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let threads = threads.clamp(1, items.len().max(1));
    if threads == 1 {
        return items.iter().map(&f).collect();
    }
    let next = AtomicUsize::new(0);
    let results = std::sync::Mutex::new(vec![R::default(); items.len()]);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(i) else { break };
                    let r = f(item);
                    if let Ok(mut out) = results.lock() {
                        out[i] = r;
                    }
                }
            });
        }
    });
    results.into_inner().unwrap_or_default()
}

/// `listChatWorktrees`: every linked worktree (never the main checkout) of
/// the configured projects' repositories, found through Git, so deleted
/// chats' checkouts show too, and so do worktrees made outside Nekko (by an
/// agent running `git worktree add`, or another tool). `madeByChat` tells
/// them apart: the others are removed automatically only with `removeMergedOutside` on.
#[cfg(test)]
fn list(settings: &Value, lookup: &dyn Fn(&str) -> Option<Owner>) -> Vec<Value> {
    list_with(settings, lookup, &|_| true, LIST_THREADS)
}

/// Every listed worktree's root, without reading any worktree's status.
pub(crate) fn inventory(settings: &Value) -> Vec<Candidate> {
    candidates(settings, &|_| None)
}

pub(crate) type InventoryScope = [u8; 32];

pub(crate) fn inventory_scope(settings: &Value) -> InventoryScope {
    Sha256::digest(settings.get("workspaces").unwrap_or(&Value::Null).to_string()).into()
}

/// A read-only identity for this particular linked checkout, not the path Git may reuse.
/// Creation time also protects against immediate reuse of a Unix inode.
fn file_identity(path: &Path, directory: bool) -> Option<Value> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return None;
    }
    let created = meta.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let fallback = (!directory && created.is_none()).then(|| (meta.ctime(), meta.ctime_nsec()));
        Some(json!([meta.dev(), meta.ino(), created, fallback]))
    }
    #[cfg(not(unix))]
    {
        Some(json!([nekko_tools::filesystem_file_id(path)?, created?]))
    }
}

impl Candidate {
    fn incarnation(&self) -> Option<(Value, String)> {
        let gitfile = Path::new(&self.root).join(".git");
        let marker = file_identity(&gitfile, false)?;
        // A Git-generated pointer, not a walk into the checkout or a read of user files.
        let mut text = String::new();
        std::fs::File::open(&gitfile).ok()?.take(8192).read_to_string(&mut text).ok()?;
        let gitdir = norm(&p_resolve(&[&self.root, text.trim_end().strip_prefix("gitdir: ")?]));
        let common = norm(&self.common);
        if Path::new(&gitdir).parent()? != Path::new(&common).join("worktrees") {
            return None;
        }
        let identity = json!([
            common,
            file_identity(Path::new(&self.common), true)?,
            norm(&self.root),
            marker,
            gitdir,
            file_identity(Path::new(&gitdir), true)?,
            self.branch,
            self.listed_head,
        ]);
        Some((identity, gitdir))
    }

    fn review_key(&self, reason: &str) -> Option<String> {
        let (identity, _) = self.incarnation()?;
        Some(format!("v1:{:x}", Sha256::digest(json!([identity, reason]).to_string())))
    }

    pub(crate) fn measurement_key(&self) -> Option<[u8; 32]> {
        let (identity, gitdir) = self.incarnation()?;
        let modified =
            |path: &Path| std::fs::metadata(path).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok();
        Some(
            Sha256::digest(
                json!([identity, modified(Path::new(&self.root)), modified(&Path::new(&gitdir).join("index")),])
                    .to_string(),
            )
            .into(),
        )
    }
}

fn list_with(
    settings: &Value,
    lookup: &dyn Fn(&str) -> Option<Owner>,
    keep: &dyn Fn(&Candidate) -> bool,
    threads: usize,
) -> Vec<Value> {
    let candidates: Vec<Candidate> = candidates(settings, lookup).into_iter().filter(|c| keep(c)).collect();
    describe_worktrees(&candidates, threads, None)
}

fn describe_worktrees(cs: &[Candidate], threads: usize, sizes: Option<&crate::storage::Storage>) -> Vec<Value> {
    let counts = parallel_map(cs, threads, |c| (worktree_counts(c), sizes.and_then(|s| s.bytes(c))));
    cs.iter()
        .zip(counts)
        .map(|(c, ((dirty, unmerged), bytes))| {
            let mut entry = Map::new();
            entry.insert("root".into(), json!(c.root));
            entry.insert("sourceRoot".into(), json!(c.source_root));
            if !c.project_name.is_empty() {
                entry.insert("projectName".into(), json!(c.project_name));
            }
            if let Some(br) = &c.branch {
                entry.insert("branch".into(), json!(br));
            }
            let session_id = c.chat.as_ref().map(|o| o.id.clone()).unwrap_or_else(|| {
                Path::new(&c.root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
            });
            entry.insert("sessionId".into(), json!(session_id));
            if let Some(o) = &c.chat {
                entry.insert("sessionTitle".into(), json!(o.title));
            }
            entry.insert("running".into(), json!(c.chat.as_ref().is_some_and(|o| o.running)));
            entry.insert("madeByChat".into(), json!(c.made_by_chat));
            if let Some(reason) = &c.locked {
                entry.insert("locked".into(), json!(true));
                if !reason.is_empty() {
                    entry.insert("lockedReason".into(), json!(reason));
                }
            }
            entry.insert("dirtyCount".into(), json!(dirty));
            entry.insert("unmergedCount".into(), nekko_oauth::num(unmerged));
            if let Some(bytes) = bytes {
                entry.insert("bytes".into(), json!(bytes));
            }
            Value::Object(entry)
        })
        .collect()
}

/// The linked worktrees of each configured project's repository, once each.
fn candidates(settings: &Value, lookup: &dyn Fn(&str) -> Option<Owner>) -> Vec<Candidate> {
    // (key, git common dir, the first configured project's name)
    let mut repos: Vec<(String, String, String)> = Vec::new();
    for folder in workspaces_of(settings) {
        let path = s(&folder, "path");
        if let Ok(c) = git(path, &["rev-parse", "--git-common-dir"]) {
            let common = p_resolve(&[path, &c]);
            let key = norm(&common);
            match repos.iter_mut().find(|(k, _, _)| *k == key) {
                Some(slot) => slot.1 = common,
                None => repos.push((key, common, s(&folder, "name").to_string())),
            }
        }
    }
    let sep = if cfg!(windows) { "\\" } else { "/" };
    let mut out = Vec::new();
    for (_, common, project_name) in repos {
        let home = p_join(&[&common, "nekko-worktrees"]);
        let Ok(listing) = git(&common, &["worktree", "list", "--porcelain"]) else { continue };
        let blocks: Vec<Map<String, Value>> = split_blocks(&listing)
            .into_iter()
            .map(|b| {
                b.lines()
                    .map(|l| {
                        let l = l.trim_end_matches('\r');
                        let key = l.split(' ').next().unwrap_or_default().to_string();
                        // `l.slice(l.indexOf(' ') + 1)`: the whole line when there is no space.
                        let value = l.find(' ').map_or(l, |i| &l[i + 1..]).to_string();
                        (key, json!(value))
                    })
                    .collect()
            })
            .collect();
        let source_root =
            p_resolve(&[blocks.first().and_then(|b| b.get("worktree")).and_then(Value::as_str).unwrap_or("")]);
        // The first block is the main checkout: never listed, never removed.
        for b in blocks.iter().skip(1) {
            let Some(path) = b.get("worktree").and_then(Value::as_str).filter(|p| !p.is_empty()) else { continue };
            let root = p_resolve(&[path]);
            // A bare entry has no files to list; a prunable one is already gone.
            if b.contains_key("bare") || !exists(&root) {
                continue;
            }
            let branch = b
                .get("branch")
                .and_then(Value::as_str)
                .map(|br| br.strip_prefix("refs/heads/").unwrap_or(br).to_string());
            // `locked` alone, or `locked <reason>`: the parse above keeps the
            // whole line as the value when there is no reason.
            let locked =
                b.get("locked").and_then(Value::as_str).map(|v| if v == "locked" { "" } else { v }.to_string());
            let real = norm(&root);
            let managed = managed::reserved(&root) || managed::reserved(&real);
            if managed && managed::owned(&common, &root).is_err() {
                continue;
            }
            let chat = lookup(&root);
            let made_by_chat = managed || real.starts_with(&format!("{}{sep}", norm(&home))) || chat.is_some();
            out.push(Candidate {
                root,
                common: common.clone(),
                listed_head: b.get("HEAD").and_then(Value::as_str).unwrap_or_default().to_owned(),
                source_root: source_root.clone(),
                project_name: project_name.clone(),
                branch,
                locked,
                chat,
                made_by_chat,
                managed,
            });
        }
    }
    out
}

/// `list.split(/\r?\n\r?\n/)`.
fn split_blocks(s: &str) -> Vec<String> {
    s.replace("\r\n", "\n").split("\n\n").map(str::to_string).collect()
}

/// Why a worktree is kept by "Remove idle worktrees" (decision 0122).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kept {
    Recent,
    Dirty,
    Unpushed,
    Running,
    Locked,
    Open,
    Ignored,
    Linked,
    Unmerged,
}

impl Kept {
    pub fn key(self) -> &'static str {
        match self {
            Kept::Recent => "recent",
            Kept::Dirty => "dirty",
            Kept::Unpushed => "unpushed",
            Kept::Running => "running",
            Kept::Locked => "locked",
            Kept::Open => "open",
            Kept::Ignored => "ignored",
            Kept::Linked => "linked",
            Kept::Unmerged => "unmerged",
        }
    }
}

/// Ignored paths a build, package manager or OS recreates; anything else ignored keeps a worktree.
fn regenerable(path: &str) -> bool {
    const ALSO: &[&str] = &[
        "out",
        ".turbo",
        ".vite",
        ".cache",
        ".parcel-cache",
        "coverage",
        ".gradle",
        "Pods",
        "__pycache__",
        ".pytest_cache",
        ".DS_Store",
    ];
    path.trim_matches('"').split('/').any(|part| crate::storage::BUILD_DIRS.contains(&part) || ALSO.contains(&part))
}

/// Quiet this long before a worktree counts as idle.
const IDLE_AFTER: Duration = Duration::from_secs(72 * 60 * 60);

/// Whether a listed worktree is idle: `Ok("pushed" | "merged")`, or why it is kept.
/// `merged_head` is the head commit of its branch's merged PR, when one was found.
fn check(
    c: &Candidate,
    now: std::time::SystemTime,
    cwds: &[std::path::PathBuf],
    merged_head: Option<&str>,
) -> Result<&'static str, Kept> {
    clean_and_unused(c, cwds)?;
    if now.duration_since(last_activity(c)?).unwrap_or_default() < IDLE_AFTER {
        return Err(Kept::Recent);
    }
    match git(&c.root, &["rev-list", "-n1", "HEAD", "--not", "--remotes"]) {
        Ok(out) if out.trim().is_empty() => return Ok("pushed"),
        Ok(_) => {}
        Err(_) => return Err(Kept::Unpushed),
    }
    match merged_head {
        Some(m)
            if c.branch.is_some()
                && !m.is_empty()
                && git(&c.root, &["rev-parse", "HEAD"]).is_ok_and(|head| head.trim().eq_ignore_ascii_case(m)) =>
        {
            Ok("merged")
        }
        _ => Err(Kept::Unpushed),
    }
}

/// Most recent activity on the checkout or its private Git metadata (not the branch commit date).
fn last_activity(c: &Candidate) -> Result<std::time::SystemTime, Kept> {
    let gitdir = git(&c.root, &["rev-parse", "--absolute-git-dir"]).map_err(|_| Kept::Dirty)?;
    let gitdir = gitdir.trim();
    ["HEAD", "index", "logs/HEAD"]
        .iter()
        .map(|f| Path::new(gitdir).join(f))
        .chain([Path::new(&c.root).to_path_buf()])
        .filter_map(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
        .max()
        .ok_or(Kept::Recent)
}

fn protect_in_use(c: &Candidate, cwds: &[std::path::PathBuf]) -> Result<(), Kept> {
    if c.managed && managed::owned(&c.common, &c.root).is_err() {
        return Err(Kept::Dirty);
    }
    if c.locked.is_some() {
        return Err(Kept::Locked);
    }
    if c.chat.as_ref().is_some_and(|o| o.running) {
        return Err(Kept::Running);
    }
    let real = std::fs::canonicalize(&c.root).unwrap_or_else(|_| c.root.clone().into());
    if cwds.iter().any(|d| d.starts_with(&real)) {
        return Err(Kept::Open);
    }
    Ok(())
}

fn clean_and_unused(c: &Candidate, cwds: &[std::path::PathBuf]) -> Result<(), Kept> {
    protect_in_use(c, cwds)?;
    clean(c)
}

const LINKED: &str =
    "A folder in it links to files outside it, which removing it would delete. Remove that link first.";

/// Whether something inside `root` links to a folder outside it. Git for Windows
/// removes a worktree straight through a junction (a `node_modules` shared with
/// the main checkout, say) and empties the folder it points at. A link that
/// cannot be read counts. `deep` walks every folder, for right before a removal;
/// otherwise the places a shared folder is put: three levels, not inside packages.
fn links_outside(root: &Path, deep: bool) -> bool {
    let Ok(real) = std::fs::canonicalize(root) else { return true };
    let mut folders = vec![(real.clone(), 0)];
    while let Some((folder, depth)) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else { return true };
        for entry in entries {
            let Ok((path, kind)) = entry.and_then(|e| Ok((e.path(), e.file_type()?))) else { return true };
            if kind.is_symlink() {
                // One that points nowhere has nothing to lose.
                match std::fs::canonicalize(&path) {
                    Ok(target) if target.starts_with(&real) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    _ => return true,
                }
            } else if kind.is_dir() && (deep || (depth < 3 && !regenerable(&entry_name(&path)))) {
                folders.push((path, depth + 1));
            }
        }
    }
    false
}

fn entry_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Everywhere else Git removes the link and leaves what it points at.
fn unsafe_links(root: &str, deep: bool) -> bool {
    cfg!(windows) && links_outside(Path::new(root), deep)
}

fn clean(c: &Candidate) -> Result<(), Kept> {
    check_files(c, false)
}

fn check_files(c: &Candidate, allow_root_shots: bool) -> Result<(), Kept> {
    // Git removes ignored files without asking. Only the opt-in merged sweep may discard
    // the whole ignored root .shots/ directory. Never classify it as regenerable.
    let status =
        git(&c.root, &["status", "--porcelain", "--ignored", "--untracked-files=normal", "--ignore-submodules=none"])
            .map_err(|_| Kept::Dirty)?;
    let mut ignored = false;
    for line in status.lines().filter(|l| !l.is_empty()) {
        match line.strip_prefix("!! ") {
            Some(".shots/") if allow_root_shots => {}
            Some(path) if regenerable(path) => {}
            Some(_) => ignored = true,
            None => return Err(Kept::Dirty),
        }
    }
    if ignored {
        return Err(Kept::Ignored);
    }
    if unsafe_links(&c.root, false) {
        return Err(Kept::Linked);
    }
    Ok(())
}

const WEEK: Duration = Duration::from_secs(7 * 24 * 3600);
const REMINDER_THRESHOLD: usize = 15;

#[derive(Clone)]
enum MergeProof {
    Integrated,
    NeedsPr { root: String, branch: String, head: String },
}

fn old_candidate(c: &Candidate, now: std::time::SystemTime, cwds: &[std::path::PathBuf]) -> Option<MergeProof> {
    if now.duration_since(last_activity(c).ok()?).ok()? <= WEEK {
        return None;
    }
    clean_and_unused(c, cwds).ok()?;
    let head = git(&c.root, &["rev-parse", "--verify", "HEAD"]).ok()?;
    // A feature remote ref is not a merge. Use origin's recorded default, never the main checkout's current HEAD.
    if git(&c.root, &["merge-base", "--is-ancestor", head.trim(), "refs/remotes/origin/HEAD"]).is_ok() {
        return Some(MergeProof::Integrated);
    }
    Some(MergeProof::NeedsPr { root: c.root.clone(), branch: c.branch.clone()?, head: head.trim().into() })
}

/// One scan per daemon per day, shared by desktop windows. No size walk, fetch, or removal.
async fn merged_reminder(ctx: &crate::routes::Ctx) -> Result<Value, String> {
    use futures_util::{StreamExt, stream};
    static CACHE: tokio::sync::Mutex<Option<(Instant, bool)>> = tokio::sync::Mutex::const_new(None);
    let mut cache = CACHE.lock().await;
    if let Some((at, show)) = *cache
        && at.elapsed() < Duration::from_secs(24 * 3600)
    {
        return Ok(json!(show));
    }
    let settings = crate::settings::current(ctx).await;
    let (sets, running) = (ctx.profiles.each(), crate::routes::running_chats(ctx));
    let proofs = tokio::task::spawn_blocking(move || {
        let sessions = every_chat_meta(&sets);
        let cs = candidates(&settings, &|r| owner_in(&sessions, &running, r));
        if cs.len() < REMINDER_THRESHOLD {
            return Vec::new();
        }
        let cwds = nekko_machine::probe::process_cwds();
        let now = std::time::SystemTime::now();
        parallel_map(&cs, LIST_THREADS, |c| old_candidate(c, now, &cwds)).into_iter().flatten().collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    let enough = proofs.len() >= REMINDER_THRESHOLD;
    let mut count = proofs.iter().filter(|p| matches!(p, MergeProof::Integrated)).count();
    if enough && count < REMINDER_THRESHOLD {
        let pending =
            proofs.into_iter().filter_map(|p| match p {
                MergeProof::NeedsPr { root, branch, head } => Some(async move {
                    merged_head(ctx, &root, &branch).await.is_some_and(|h| h.eq_ignore_ascii_case(&head))
                }),
                _ => None,
            });
        let results = stream::iter(pending).buffer_unordered(3);
        futures_util::pin_mut!(results);
        while let Some(merged) = results.next().await {
            count += usize::from(merged);
            if count >= REMINDER_THRESHOLD {
                break;
            }
        }
    }
    let show = count >= REMINDER_THRESHOLD;
    *cache = Some((Instant::now(), show));
    Ok(json!(show))
}

/// Preview only: age and active-use checks can rule a checkout out without walking it.
/// Removal still runs the fresh, independent `check` above.
fn preview_check<'a>(
    c: &Candidate,
    now: std::time::SystemTime,
    cwds: &[std::path::PathBuf],
    remote_tips: impl FnOnce() -> &'a std::collections::HashSet<String>,
) -> Result<&'static str, Kept> {
    protect_in_use(c, cwds)?;
    let recent = |t| now.duration_since(t).unwrap_or_default() < IDLE_AFTER;
    if std::fs::metadata(&c.root).and_then(|m| m.modified()).is_ok_and(recent) || recent(last_activity(c)?) {
        return Err(Kept::Recent);
    }
    clean(c)?;
    let head = &c.listed_head;
    if !matches!(head.len(), 40 | 64) || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Kept::Dirty);
    }
    if remote_tips().contains(head)
        || git(&c.root, &["rev-list", "-n1", head, "--not", "--remotes"]).is_ok_and(|out| out.trim().is_empty())
    {
        return Ok("pushed");
    }
    Err(Kept::Unpushed)
}

const REVIEW_CHANGED: &str = "This checkout or its eligibility changed. Open the preview and review it again.";

/// Remove only the just-checked checkout, never force and never delete its branch.
fn remove_idle(
    c: &Candidate,
    now: std::time::SystemTime,
    cwds: &[std::path::PathBuf],
    merged_head: Option<&str>,
    expected_key: Option<&str>,
    still_running: impl FnOnce() -> bool,
) -> Result<(), String> {
    remove_checked(c, || check(c, now, cwds, merged_head), expected_key, still_running)
}

fn remove_checked(
    c: &Candidate,
    verdict: impl FnOnce() -> Result<&'static str, Kept>,
    expected_key: Option<&str>,
    still_running: impl FnOnce() -> bool,
) -> Result<(), String> {
    let before = c.incarnation().map(|(identity, _)| identity);
    let reason = verdict().map_err(kept_message)?;
    if unsafe_links(&c.root, true) {
        return Err(LINKED.into());
    }
    if expected_key.is_some_and(|key| c.review_key(reason).as_deref() != Some(key)) {
        return Err(REVIEW_CHANGED.into());
    }
    let branch = git(&c.root, &["rev-parse", "--abbrev-ref", "HEAD"]).map_err(|_| REVIEW_CHANGED)?;
    let head = git(&c.root, &["rev-parse", "--verify", "HEAD"]).map_err(|_| REVIEW_CHANGED)?;
    if branch.trim() != c.branch.as_deref().unwrap_or("HEAD")
        || head.trim() != c.listed_head
        || c.incarnation().map(|(identity, _)| identity) != before
    {
        return Err(REVIEW_CHANGED.into());
    }
    if still_running() {
        return Err(kept_message(Kept::Running).into());
    }
    let _managed_lock = c.managed.then(|| managed::lock_owned(&c.common, &c.root)).transpose()?;
    git(&c.source_root, &["worktree", "remove", &c.root])
        .map_err(|e| format!("Git could not remove the worktree: {}", nekko_js::trim(&e.stderr_or_message())))?;
    Ok(())
}

fn kept_message(kept: Kept) -> &'static str {
    match kept {
        Kept::Recent => "It was used in the last 3 days.",
        Kept::Dirty => "It has uncommitted changes.",
        Kept::Unpushed => "It has commits that are on no remote.",
        Kept::Running => "Its chat is running.",
        Kept::Locked => "It is locked.",
        Kept::Open => "A program is working in it.",
        Kept::Ignored => "It has ignored files that aren't build output.",
        Kept::Linked => LINKED,
        Kept::Unmerged => "No pull request merged at its current commit.",
    }
}

/// `removeChatWorktree`: Git refuses a dirty worktree and the branch goes
/// only when merged, so no work is lost.
pub fn remove(settings: &Value, root: &str, lookup: &dyn Fn(&str) -> Option<Owner>) -> Result<Value, String> {
    remove_with(settings, root, lookup, false)
}

/// `remove`, and with `chat_only` it refuses a worktree made outside Nekko:
/// the automatic sweep goes through here so it can never take one.
fn remove_with(
    settings: &Value,
    root: &str,
    lookup: &dyn Fn(&str) -> Option<Owner>,
    chat_only: bool,
) -> Result<Value, String> {
    let target = norm(root);
    // Only the one worktree's status is read, not every worktree's.
    let entry = list_with(settings, lookup, &|c| norm(&c.root) == target, 1)
        .into_iter()
        .next()
        .ok_or("That folder is not a worktree of a configured project.")?;
    if chat_only && entry["madeByChat"] != json!(true) {
        return Err("This worktree was made outside Nekko; it is only removed by hand.".into());
    }
    if entry["locked"] == json!(true) {
        let reason = entry.get("lockedReason").and_then(Value::as_str).map(|r| format!(" ({r})")).unwrap_or_default();
        return Err(format!("This worktree is locked{reason}. Unlock it with git worktree unlock first."));
    }
    if entry["running"] == json!(true) {
        return Err("This chat is running. Stop it before removing its worktree.".into());
    }
    let dirty = entry["dirtyCount"].as_u64().unwrap_or(0);
    if dirty > 0 {
        return Err(format!(
            "This worktree has {dirty} uncommitted change{}. Commit or discard them first.",
            if dirty == 1 { "" } else { "s" }
        ));
    }
    let (source, wt) = (s(&entry, "sourceRoot").to_string(), s(&entry, "root").to_string());
    if unsafe_links(&wt, true) {
        return Err(LINKED.into());
    }
    let managed = managed::reserved(&wt) || managed::reserved(&norm(&wt));
    let _managed_lock = if managed {
        let c = target_in(settings, &wt, lookup)?;
        let lock = managed::lock_owned(&c.common, &c.root)?;
        clean_and_unused(&c, &nekko_machine::probe::process_cwds()).map_err(kept_message)?;
        Some(lock)
    } else {
        None
    };
    if let Err(e) = git(&source, &["worktree", "remove", &wt]) {
        if managed {
            return Err(format!(
                "Git could not remove the managed worktree: {}",
                nekko_js::trim(&e.stderr_or_message())
            ));
        }
        // Windows: Git deletes the files, then cannot delete a folder a terminal
        // still has open. Once Git has let go of it, the empty folder is harmless.
        git_ok(&source, &["worktree", "prune"]);
        let listing = git(&source, &["worktree", "list", "--porcelain"]).map_err(|e| e.message)?;
        let held = listing
            .lines()
            .any(|l| l.trim_end_matches('\r').strip_prefix("worktree ").is_some_and(|p| norm(p) == norm(&wt)));
        if held {
            return Err(format!("Git could not remove the worktree: {}", nekko_js::trim(&e.stderr_or_message())));
        }
    }
    let branch = entry.get("branch").and_then(Value::as_str).unwrap_or_default();
    let deleted = !managed && !branch.is_empty() && git_ok(&source, &["branch", "-d", branch]);
    Ok(json!({ "branchDeleted": deleted }))
}

/// The host's `chatOwner`: the chat whose checkout lives at `root`.
fn owner_in(sessions: &[Value], running: &[String], root: &str) -> Option<Owner> {
    let normalized = norm(root);
    let mut owners = sessions.iter().filter(|s| {
        s.get("gitWorktrees")
            .and_then(Value::as_object)
            .is_some_and(|m| m.values().any(|w| norm(self::s(w, "root")) == normalized))
    });
    let first = owners.next()?;
    let session =
        std::iter::once(first).chain(owners).find(|s| running.iter().any(|id| id == self::s(s, "id"))).unwrap_or(first);
    let id = self::s(session, "id").to_string();
    Some(Owner { running: running.contains(&id), title: self::s(session, "title").to_string(), id })
}

/// The listed worktrees the merged-PR sweep may consider: made by a chat
/// (never one made outside Nekko), on a branch, not locked, not running, clean.
fn sweep_candidates(entries: Vec<Value>) -> Vec<Value> {
    entries
        .into_iter()
        .filter(|w| {
            w["madeByChat"] == true
                && !s(w, "branch").is_empty()
                && w["locked"] != true
                && w["running"] != true
                && w["dirtyCount"].as_u64().unwrap_or(0) == 0
        })
        .collect()
}

/// `removeMergedChatWorktrees`: remove the chat worktrees whose branch's PR
/// has merged. Squash merges leave the branch "unmerged" to Git, so the PR
/// (from GitHub) says the work landed, and the branch is force-deleted. The
/// PR only counts when its head commit is the local branch tip; anything
/// dirty, locked, a running chat, an unmerged PR or a failed lookup is left
/// alone. Worktrees made outside Nekko go through `sweep_outside`, only when
/// `removeMergedOutside` is on. Never fails: one
/// stuck worktree does not stop the others. `(root, branch)` of each one removed.
pub async fn sweep_merged(ctx: &crate::routes::Ctx) -> Vec<(String, String)> {
    let settings = crate::settings::current(ctx).await;
    if settings.pointer("/gitManagement/removeMerged") == Some(&Value::Bool(false)) {
        return Vec::new();
    }
    let store = ctx.profiles.each();
    let owners = |sets: Vec<Arc<crate::profiles::ProfileStores>>, running: Vec<String>| {
        // Owners need only `id`, `title` and `gitWorktrees`: never the transcripts,
        // which are hundreds of MB across every chat.
        let sessions = every_chat_meta(&sets);
        move |r: &str| owner_in(&sessions, &running, r)
    };
    let running = crate::routes::running_chats(ctx);
    let (s, st) = (settings.clone(), store.clone());
    // Only chat-made worktrees have their status read at all.
    let entries =
        tokio::task::spawn_blocking(move || list_with(&s, &owners(st, running), &|c| c.made_by_chat, LIST_THREADS))
            .await
            .unwrap_or_default();
    let mut removed = Vec::new();
    for w in sweep_candidates(entries) {
        let (root, branch) = (self::s(&w, "root").to_string(), self::s(&w, "branch").to_string());
        let Some((state, head)) = crate::workspace::active(ctx).prs().branch_pr_head(&root, &branch).await else {
            continue;
        };
        if state != "merged" {
            continue;
        }
        // Re-check right before removing: the chat may have started a turn,
        // edited a file or committed while GitHub was being asked.
        let running = crate::routes::running_chats(ctx);
        let (s, st, source) = (settings.clone(), store.clone(), self::s(&w, "sourceRoot").to_string());
        let (r, b) = (root.clone(), branch.clone());
        let done = tokio::task::spawn_blocking(move || {
            let lookup = owners(st, running);
            if lookup(&r).is_some_and(|o| o.running) {
                return false;
            }
            match (git(&r, &["status", "--porcelain"]), git(&r, &["rev-parse", "HEAD"])) {
                (Ok(dirty), Ok(tip)) if dirty.trim().is_empty() && tip.trim().eq_ignore_ascii_case(&head) => {}
                _ => return false,
            }
            if remove_with(&s, &r, &lookup, true).is_err() {
                return false;
            }
            if !managed::reserved(&r) {
                let _ = git(&source, &["branch", "-D", &b]);
            }
            true
        })
        .await
        .unwrap_or(false);
        if done {
            ctx.storage.invalidate_worktrees();
            removed.push((root, branch));
        }
    }
    if settings.pointer("/gitManagement/removeMergedOutside") == Some(&Value::Bool(true)) {
        // Reading hundreds of worktrees takes a minute or more, and none is due sooner than a day.
        static LAST: tokio::sync::Mutex<Option<Instant>> = tokio::sync::Mutex::const_new(None);
        let mut last = LAST.lock().await;
        if last.is_none_or(|at| at.elapsed() >= OUTSIDE_EVERY) {
            *last = Some(Instant::now());
            removed.extend(sweep_outside(ctx).await);
        }
    }
    removed
}

/// Quiet this long before the sweep takes a merged worktree made outside Nekko:
/// no chat record says whether its agent is done, so its own activity does.
const MERGED_QUIET: Duration = Duration::from_secs(24 * 60 * 60);

/// How often worktrees made outside Nekko are looked at.
const OUTSIDE_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Everything but the merge itself: on a branch, not in use, quiet for a day, nothing to lose.
fn done_with(c: &Candidate, now: std::time::SystemTime, cwds: &[std::path::PathBuf]) -> Result<(), Kept> {
    protect_in_use(c, cwds)?;
    if now.duration_since(last_activity(c)?).unwrap_or_default() < MERGED_QUIET {
        return Err(Kept::Recent);
    }
    if c.branch.is_none() {
        return Err(Kept::Unmerged);
    }
    check_files(c, true)
}

/// `done_with`, and its branch's PR merged with exactly the commit it has checked out.
fn merged_and_done(
    c: &Candidate,
    now: std::time::SystemTime,
    cwds: &[std::path::PathBuf],
    merged_head: &str,
) -> Result<&'static str, Kept> {
    done_with(c, now, cwds)?;
    match git(&c.root, &["rev-parse", "HEAD"]) {
        Ok(head) if !merged_head.is_empty() && head.trim().eq_ignore_ascii_case(merged_head) => Ok("merged"),
        _ => Err(Kept::Unmerged),
    }
}

/// The worktrees made outside Nekko that the sweep would remove, and how many it keeps for each reason.
async fn merged_outside(ctx: &crate::routes::Ctx) -> Result<(Vec<Candidate>, Map<String, Value>), String> {
    use futures_util::{StreamExt, stream};
    let settings = crate::settings::current(ctx).await;
    let (sets, running, local) = (ctx.profiles.each(), crate::routes::running_chats(ctx), ctx.clone());
    let cs = tokio::task::spawn_blocking(move || {
        let sessions = every_chat_meta(&sets);
        let mut cs = candidates(&settings, &|r| owner_in(&sessions, &running, r));
        cs.retain(|c| !c.made_by_chat);
        cs
    })
    .await
    .map_err(|e| e.to_string())?;
    // GitHub is asked while the worktrees are read: both take a while with hundreds of them.
    let repos: std::collections::BTreeSet<String> = cs.iter().map(|c| c.source_root.clone()).collect();
    let asked = async {
        let mut heads = std::collections::HashMap::new();
        for repo in repos {
            let merged = crate::workspace::active(ctx).prs().merged_heads(&repo).await;
            heads.insert(repo, merged);
        }
        heads
    };
    let read = tokio::task::spawn_blocking(move || {
        let (cwds, now) = (active_cwds(&local), std::time::SystemTime::now());
        let states = parallel_map(&cs, LIST_THREADS, |c| Some(done_with(c, now, &cwds)));
        cs.into_iter().zip(states).map(|(c, st)| (c, st.unwrap_or(Err(Kept::Dirty)))).collect::<Vec<_>>()
    });
    let (merged, checked) = tokio::join!(asked, read);
    let (merged, checked) = (&merged, checked.map_err(|e| e.to_string())?);
    let checked: Vec<_> = stream::iter(checked)
        .map(|(c, state)| async move {
            let listed = c.listed_head.to_ascii_lowercase();
            let known = merged.get(&c.source_root);
            let state = match (&state, &c.branch) {
                (Ok(()), _) if known.is_some_and(|(heads, _)| heads.contains(&listed)) => Ok(()),
                (Ok(()), _) if known.is_some_and(|(_, all)| *all) => Err(Kept::Unmerged),
                (Ok(()), Some(branch)) => match merged_head(ctx, &c.root, branch).await {
                    Some(head) if head.eq_ignore_ascii_case(&c.listed_head) => Ok(()),
                    _ => Err(Kept::Unmerged),
                },
                _ => state,
            };
            (c, state)
        })
        .buffered(4)
        .collect()
        .await;
    let (mut merged, mut kept) = (Vec::new(), Map::new());
    for (c, state) in checked {
        match state {
            Ok(()) => merged.push(c),
            Err(k) => {
                let n = kept.get(k.key()).and_then(Value::as_u64).unwrap_or(0);
                kept.insert(k.key().into(), json!(n + 1));
            }
        }
    }
    Ok((merged, kept))
}

/// What the sweep would remove if it ran now, in the shape of the idle preview. Removes nothing.
async fn merged_preview(ctx: &crate::routes::Ctx) -> Result<Value, String> {
    let (merged, kept) = merged_outside(ctx).await?;
    let sizes = ctx.storage.cached(&ctx.profiles.active());
    let total = merged.len() as u64 + kept.values().filter_map(Value::as_u64).sum::<u64>();
    let idle: Vec<Value> = merged
        .iter()
        .map(|c| {
            json!({
                "root": c.root, "sourceRoot": c.source_root, "projectName": c.project_name, "branch": c.branch,
                "head": c.listed_head, "reason": "merged", "bytes": sizes.as_ref().and_then(|s| s.bytes(c)),
            })
        })
        .collect();
    Ok(json!({ "id": 0, "total": total, "checked": total, "preview": { "idle": idle, "kept": kept } }))
}

/// `removeMergedOutside`: remove merged worktrees made outside Nekko, each checked
/// again right before it goes. Never forced, and the branch is always kept.
async fn sweep_outside(ctx: &crate::routes::Ctx) -> Vec<(String, String)> {
    let Ok((merged, _)) = merged_outside(ctx).await else { return Vec::new() };
    let mut removed = Vec::new();
    for found in merged {
        let lock = ctx.idle_scans.removing.clone().lock_owned().await;
        // The switch may have been turned off, or a chat started, since the check began.
        let settings = crate::settings::current(ctx).await;
        if settings.pointer("/gitManagement/removeMerged") == Some(&Value::Bool(false))
            || settings.pointer("/gitManagement/removeMergedOutside") != Some(&Value::Bool(true))
        {
            break;
        }
        let ctx = ctx.clone();
        let done = tokio::task::spawn_blocking(move || {
            let _lock = lock;
            let sessions = every_chat_meta(&ctx.profiles.each());
            let running = crate::routes::running_chats(&ctx);
            let c = target_in(&settings, &found.root, &|r| owner_in(&sessions, &running, r))?;
            if c.made_by_chat {
                return Err("A chat uses this worktree now.".to_string());
            }
            let cwds = active_cwds(&ctx);
            let verdict = || merged_and_done(&c, std::time::SystemTime::now(), &cwds, &found.listed_head);
            remove_checked(&c, verdict, None, || {
                owner_in(&sessions, &crate::routes::running_chats(&ctx), &c.root).is_some_and(|o| o.running)
            })?;
            ctx.storage.invalidate_worktrees();
            Ok((c.root, c.branch.unwrap_or_default()))
        })
        .await;
        if let Ok(Ok(gone)) = done {
            removed.push(gone);
        }
    }
    removed
}

/// Every profile's chats without their transcripts: a worktree on disk is
/// kept while any chat, in any profile, still owns it.
fn every_chat_meta(sets: &[Arc<crate::profiles::ProfileStores>]) -> Vec<Value> {
    sets.iter().flat_map(|stores| stores.sessions.list_meta()).collect()
}

/// The head of `branch`'s PR when it merged, for a worktree whose commits are on no remote.
async fn merged_head(ctx: &crate::routes::Ctx, root: &str, branch: &str) -> Option<String> {
    let (state, head) = crate::workspace::active(ctx).prs().branch_pr_head(root, branch).await?;
    (state == "merged").then_some(head)
}

const SCAN_LIFETIME: Duration = Duration::from_secs(600);
const MAX_RUNNING_SCANS: usize = 4;
const MAX_SCAN_HANDLES: usize = 64;
const MAX_PROFILE_HANDLES: usize = 16;

#[derive(Default)]
struct ScanProgress {
    total: Option<usize>,
    checked: usize,
    result: Option<Result<Value, String>>,
}

struct IdleScan {
    profile: String,
    scope: InventoryScope,
    started: Instant,
    cancelled: tokio::sync::watch::Sender<bool>,
    finished: tokio::sync::watch::Sender<bool>,
    progress: std::sync::Mutex<ScanProgress>,
    readers: std::sync::atomic::AtomicUsize,
}

impl IdleScan {
    fn new(profile: String, scope: InventoryScope) -> Self {
        Self {
            profile,
            scope,
            started: Instant::now(),
            cancelled: tokio::sync::watch::channel(false).0,
            finished: tokio::sync::watch::channel(false).0,
            progress: Default::default(),
            readers: Default::default(),
        }
    }

    fn progress(&self) -> std::sync::MutexGuard<'_, ScanProgress> {
        self.progress.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn stopped(&self) -> bool {
        *self.cancelled.borrow() || self.started.elapsed() >= SCAN_LIFETIME
    }
}

struct ScanLease(Arc<IdleScan>);

impl Drop for ScanLease {
    fn drop(&mut self) {
        use std::sync::atomic::Ordering;
        // Pair with enrollment under the watch lock so an arriving subscriber
        // cannot inherit a cancellation from a reader that just left.
        self.0.cancelled.send_if_modified(|cancelled| {
            if self.0.readers.fetch_sub(1, Ordering::Relaxed) == 1 {
                *cancelled = true;
                true
            } else {
                false
            }
        });
    }
}

#[derive(Default)]
struct ScanRegistry {
    next: u64,
    running: Vec<Arc<IdleScan>>,
    handles: std::collections::HashMap<u64, ScanLease>,
}

impl ScanRegistry {
    fn reap(&mut self) {
        self.handles.retain(|_, lease| lease.0.started.elapsed() < SCAN_LIFETIME);
        self.running.retain(|scan| !*scan.finished.borrow());
    }

    fn join(&mut self, profile: String, scope: InventoryScope) -> Result<(ScanLease, bool), String> {
        use std::sync::atomic::Ordering;
        self.reap();
        for scan in self.running.iter().filter(|s| s.profile == profile && s.scope == scope) {
            let cancelled = scan.cancelled.borrow();
            if !*cancelled && !*scan.finished.borrow() && scan.started.elapsed() < SCAN_LIFETIME {
                scan.readers.fetch_add(1, Ordering::Relaxed);
                return Ok((ScanLease(scan.clone()), false));
            }
        }
        if self.running.len() >= MAX_RUNNING_SCANS {
            return Err("Too many worktree checks are running. Try again shortly.".into());
        }
        let scan = Arc::new(IdleScan::new(profile, scope));
        scan.readers.store(1, Ordering::Relaxed);
        self.running.push(scan.clone());
        Ok((ScanLease(scan), true))
    }
}

#[derive(Default)]
pub struct IdleScans {
    scans: std::sync::Mutex<ScanRegistry>,
    removing: Arc<tokio::sync::Mutex<()>>,
}

impl IdleScans {
    fn lock(&self) -> std::sync::MutexGuard<'_, ScanRegistry> {
        self.scans.lock().unwrap_or_else(|e| e.into_inner())
    }
}

async fn subscribe_scan(
    ctx: &crate::routes::Ctx,
    handle: bool,
) -> Result<(Option<u64>, Arc<IdleScan>, Option<ScanLease>), String> {
    let (profile, stores) = ctx.profiles.active_stores();
    let settings = stores.settings.store.shared();
    let scope = inventory_scope(&settings);
    let mut registry = ctx.idle_scans.lock();
    registry.reap();
    if handle
        && (registry.handles.len() >= MAX_SCAN_HANDLES
            || registry.handles.values().filter(|l| l.0.profile == profile).count() >= MAX_PROFILE_HANDLES)
    {
        return Err("Too many worktree previews are open. Close another preview and try again.".into());
    }
    let (lease, start) = registry.join(profile, scope)?;
    let scan = lease.0.clone();
    let (id, lease) = if handle {
        registry.next += 1;
        let id = registry.next;
        registry.handles.insert(id, lease);
        (Some(id), None)
    } else {
        (None, Some(lease))
    };
    if start {
        let (job, ctx) = (scan.clone(), ctx.clone());
        tokio::spawn(async move {
            let result = scan_idle(&ctx, stores, job.clone(), settings).await;
            job.progress().result = Some(result);
            job.finished.send_replace(true);
        });
    }
    Ok((id, scan, lease))
}

/// No-argument callers also subscribe to the same in-flight check.
pub(crate) async fn idle_preview(ctx: &crate::routes::Ctx) -> Result<Value, String> {
    let (_, scan, _lease) = subscribe_scan(ctx, false).await?;
    let _ = scan.finished.subscribe().wait_for(|done| *done).await;
    if ctx.profiles.active() != scan.profile
        || inventory_scope(&ctx.profiles.stores(&scan.profile).settings.store.shared()) != scan.scope
    {
        return Err("The active profile or configured projects changed. Open the preview again.".into());
    }
    scan.progress().result.clone().ok_or("The worktree check did not finish.")?
}

async fn idle_scan_route(ctx: &crate::routes::Ctx, request: Option<&Value>) -> Result<Value, String> {
    let Some(request) = request else { return idle_preview(ctx).await };
    if request["action"] == "merged" {
        return merged_preview(ctx).await;
    }
    if request["action"] == "start" {
        let (id, _, _) = subscribe_scan(ctx, true).await?;
        return Ok(json!({ "total": null, "checked": 0, "id": id }));
    }
    let id = request["id"].as_u64().ok_or("Expected a worktree check ID.")?;
    let (profile, stores) = ctx.profiles.active_stores();
    let mut registry = ctx.idle_scans.lock();
    registry.reap();
    let scan = registry.handles.get(&id).filter(|s| s.0.profile == profile).map(|lease| lease.0.clone());
    match request["action"].as_str() {
        Some("cancel") => {
            if scan.is_some() {
                registry.handles.remove(&id);
            }
            Ok(Value::Null)
        }
        Some("status") => {
            let scan = scan.ok_or("This worktree check is no longer available. Open the preview again.")?;
            drop(registry);
            if inventory_scope(&stores.settings.store.shared()) != scan.scope {
                return Err("Configured projects changed. Open the preview again.".into());
            }
            let progress = scan.progress();
            let preview = progress.result.as_ref().map(Result::as_ref).transpose().map_err(Clone::clone)?;
            Ok(json!({ "total": progress.total, "checked": progress.checked, "id": id, "preview": preview }))
        }
        _ => Err("Expected a worktree check action.".into()),
    }
}

async fn scan_idle(
    ctx: &crate::routes::Ctx,
    stores: Arc<crate::profiles::ProfileStores>,
    scan: Arc<IdleScan>,
    settings: Arc<Value>,
) -> Result<Value, String> {
    use futures_util::{StreamExt, stream};
    use std::collections::{HashMap, HashSet};
    let (sets, running) = (ctx.profiles.each(), crate::routes::running_chats(ctx));
    let local = scan.clone();
    let ctx_for_cwds = ctx.clone();
    let (cs, mut states) = tokio::task::spawn_blocking(move || {
        let sessions = every_chat_meta(&sets);
        let lookup = |r: &str| owner_in(&sessions, &running, r);
        let cs = candidates(&settings, &lookup);
        local.progress().total = Some(cs.len());
        if cs.is_empty() || local.stopped() {
            return (cs, Vec::new());
        }
        let cwds = active_cwds(&ctx_for_cwds);
        let now = std::time::SystemTime::now();
        // Probe shared refs at most once per repository, and only when an old
        // clean candidate needs them. A head matching a remote tip is already pushed.
        let tips: HashMap<_, std::sync::OnceLock<HashSet<String>>> =
            cs.iter().map(|c| (c.source_root.clone(), Default::default())).collect();
        let states = parallel_map(&cs, LIST_THREADS, |c| {
            if local.stopped() {
                return None;
            }
            let remote_tips = || {
                tips[&c.source_root].get_or_init(|| {
                    git(&c.source_root, &["for-each-ref", "--format=%(objectname)", "refs/remotes"])
                        .map(|out| out.lines().map(str::to_owned).collect())
                        .unwrap_or_default()
                })
            };
            let status = preview_check(c, now, &cwds, remote_tips);
            if status != Err(Kept::Unpushed) || c.branch.is_none() {
                local.progress().checked += 1;
            }
            let observed = (status.is_ok() || (status == Err(Kept::Unpushed) && c.branch.is_some()))
                .then(|| c.review_key("merged"))
                .flatten();
            Some((status, observed))
        });
        (cs, states)
    })
    .await
    .map_err(|e| e.to_string())?;
    let stopped = || "The worktree check was cancelled or timed out. Open the preview again.".to_string();
    if scan.stopped() {
        return Err(stopped());
    }
    let prs = stores.workspace.prs();
    let pending: Vec<_> = states
        .iter()
        .zip(&cs)
        .enumerate()
        .filter_map(|(i, (st, c))| {
            let branch = c.branch.as_ref().filter(|_| matches!(st, Some((Err(Kept::Unpushed), _))))?;
            Some((i, c.root.clone(), branch.clone(), c.listed_head.clone()))
        })
        .collect();
    let merged = stream::iter(pending)
        .map(|(i, root, branch, listed_head)| async move {
            let merged = prs
                .branch_pr_head(&root, &branch)
                .await
                .is_some_and(|(state, head)| state == "merged" && head.eq_ignore_ascii_case(&listed_head));
            (i, merged)
        })
        .buffer_unordered(4)
        .map(|result| {
            scan.progress().checked += 1;
            result
        })
        .collect::<Vec<_>>();
    let mut cancel = scan.cancelled.subscribe();
    let merged = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => return Err(stopped()),
        r = tokio::time::timeout(SCAN_LIFETIME.saturating_sub(scan.started.elapsed()), merged) => r.map_err(|_| stopped())?,
    };
    for (i, merged) in merged {
        if merged && let Some((state, _)) = &mut states[i] {
            *state = Ok("merged");
        }
    }
    let sizes = ctx.storage.cached(&scan.profile);
    tokio::task::spawn_blocking(move || {
        let (mut idle, mut kept) = (Vec::new(), Map::new());
        for (c, st) in cs.into_iter().zip(states) {
            let (status, observed) = st.unwrap_or((Err(Kept::Dirty), None));
            let status = status.and_then(|reason| {
                if observed.is_some() && c.review_key("merged") != observed { Err(Kept::Dirty) } else { Ok(reason) }
            });
            match status {
                Ok(reason) => {
                    let mut row = json!({
                        "root": c.root, "sourceRoot": c.source_root, "projectName": c.project_name,
                        "branch": c.branch, "head": c.listed_head, "reason": reason,
                        "bytes": sizes.as_ref().and_then(|sizes| sizes.bytes(&c)),
                    });
                    if observed.is_some()
                        && let Some(key) = c.review_key(reason)
                    {
                        row["reviewKey"] = json!(key);
                    }
                    idle.push(row);
                }
                Err(k) => {
                    let n = kept.get(k.key()).and_then(Value::as_u64).unwrap_or(0);
                    kept.insert(k.key().into(), json!(n + 1));
                }
            }
        }
        json!({ "idle": idle, "kept": kept })
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum RemoveTarget {
    Legacy(String),
    Reviewed {
        root: String,
        #[serde(rename = "expectedReviewKey")]
        expected_review_key: String,
    },
}

fn target_in(settings: &Value, root: &str, lookup: &dyn Fn(&str) -> Option<Owner>) -> Result<Candidate, String> {
    let target = norm(root);
    candidates(settings, lookup)
        .into_iter()
        .find(|c| norm(&c.root) == target)
        .ok_or_else(|| "That folder is not a worktree of a configured project.".into())
}

fn active_cwds(ctx: &crate::routes::Ctx) -> Vec<std::path::PathBuf> {
    let mut cwds = nekko_machine::probe::process_cwds();
    cwds.extend(ctx.terminals.list().iter().filter_map(|t| std::fs::canonicalize(&t.cwd).ok()));
    cwds
}

/// `storage:removeWorktrees`: each one checked again right before it goes; one failing never stops the rest.
pub(crate) async fn remove_many(ctx: &crate::routes::Ctx, targets: Vec<RemoveTarget>) -> Result<Value, String> {
    let (profile, stores) = ctx.profiles.active_stores();
    let (mut removed, mut failed, mut freed) = (Vec::new(), Vec::new(), 0u64);
    for target in targets {
        let (root, expected) = match target {
            RemoveTarget::Legacy(root) => (root, None),
            RemoveTarget::Reviewed { root, expected_review_key } => (root, Some(expected_review_key)),
        };
        let done = remove_one(ctx, &profile, &stores, &root, expected).await;
        match done {
            Ok(bytes) => {
                freed = freed.saturating_add(bytes);
                removed.push(root);
            }
            Err(error) => failed.push(json!({ "root": root, "error": error })),
        }
    }
    Ok(json!({ "removed": removed, "freed": freed, "failed": failed }))
}

async fn remove_one(
    ctx: &crate::routes::Ctx,
    profile: &str,
    stores: &crate::profiles::ProfileStores,
    root: &str,
    expected: Option<String>,
) -> Result<u64, String> {
    let settings = stores.settings.store.shared();
    let path = root.to_string();
    // Resolve the target in a configured repo before asking GitHub. Only worktrees
    // with no remote proof need an external lookup at all.
    let pending_merge = tokio::task::spawn_blocking(move || {
        let c = target_in(&settings, &path, &|_| None)?;
        let pushed =
            git(&c.root, &["rev-list", "-n1", "HEAD", "--not", "--remotes"]).is_ok_and(|out| out.trim().is_empty());
        let proof = (!pushed).then(|| Some((c.branch.clone()?, c.review_key("merged")?))).flatten();
        Ok::<_, String>(proof)
    })
    .await
    .map_err(|e| e.to_string())??;
    let merged = if let Some((branch, key)) = pending_merge {
        stores
            .workspace
            .prs()
            .branch_pr_head(root, &branch)
            .await
            .and_then(|(state, head)| (state == "merged").then_some((key, head)))
    } else {
        None
    };
    let remove = ctx.idle_scans.removing.clone().lock_owned().await;
    let settings = stores.settings.store.clone();
    let (ctx, profile, root) = (ctx.clone(), profile.to_string(), root.to_string());
    tokio::task::spawn_blocking(move || {
        let _remove = remove;
        if ctx.profiles.active() != profile {
            return Err("The active profile changed. Open the worktree preview again.".into());
        }
        let sessions = every_chat_meta(&ctx.profiles.each());
        let running = crate::routes::running_chats(&ctx);
        let lookup = |x: &str| owner_in(&sessions, &running, x);
        let c = target_in(&settings.shared(), &root, &lookup)?;
        let merged_head = merged
            .as_ref()
            .filter(|(key, _)| c.review_key("merged").as_ref() == Some(key))
            .map(|(_, head)| head.as_str());
        let size = ctx.storage.cached(&profile).and_then(|storage| storage.bytes(&c)).unwrap_or(0);
        let cwds = active_cwds(&ctx);
        remove_idle(&c, std::time::SystemTime::now(), &cwds, merged_head, expected.as_deref(), || {
            owner_in(&sessions, &crate::routes::running_chats(&ctx), &c.root).is_some_and(|o| o.running)
        })?;
        ctx.storage.invalidate_worktrees();
        Ok(size)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn route(ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "storage:worktreeOutputs" => return outputs::route(ctx, args.first()).await,
        "storage:mergedReminder" => return merged_reminder(ctx).await,
        "storage:idleWorktrees" => return idle_scan_route(ctx, args.first()).await,
        "storage:removeWorktrees" => {
            let targets = serde_json::from_value(args.first().cloned().unwrap_or_default())
                .map_err(|_| "Expected worktree folders or reviewed targets with an expectedReviewKey.")?;
            return remove_many(ctx, targets).await;
        }
        _ => {}
    }
    let profile = ctx.profiles.active();
    let settings = crate::settings::current_for(ctx, &profile).await;
    let sizes = ctx.storage.cached(&profile);
    let sets = ctx.profiles.each();
    let running = crate::routes::running_chats(ctx);
    let root = args.first().and_then(Value::as_str).unwrap_or_default().to_string();
    let channel_is_remove = channel == "chatWorktrees:remove";
    let channel = channel.to_string();
    let result = tokio::task::spawn_blocking(move || {
        // Owners need only `id`, `title` and `gitWorktrees`: never the transcripts,
        // which are hundreds of MB across every chat.
        let sessions = every_chat_meta(&sets);
        let lookup = |r: &str| owner_in(&sessions, &running, r);
        match channel.as_str() {
            "chatWorktrees:list" => {
                Ok(Value::Array(describe_worktrees(&candidates(&settings, &lookup), LIST_THREADS, sizes.as_deref())))
            }
            _ => remove(&settings, &root, &lookup),
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if channel_is_remove && result.is_ok() {
        ctx.storage.invalidate_worktrees();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linked(r: &Repo, name: &str, args: &[&str]) -> String {
        let path = format!("{}/.worktrees/{name}", r.root);
        let mut a = vec!["worktree", "add", "-q"];
        a.extend_from_slice(args);
        a.push(&path);
        r.git(&a);
        p_resolve(&[&path])
    }

    /// Sets the worktree's Git metadata and folder 73 hours into the past.
    #[cfg(unix)]
    fn age(root: &str) {
        let then = std::time::SystemTime::now() - Duration::from_secs(73 * 60 * 60);
        let gitdir = git(root, &["rev-parse", "--absolute-git-dir"]).unwrap();
        let gitdir = gitdir.trim();
        for p in [format!("{gitdir}/HEAD"), format!("{gitdir}/index"), format!("{gitdir}/logs/HEAD"), root.to_string()]
        {
            if let Ok(f) = std::fs::File::open(&p) {
                f.set_modified(then).unwrap();
            }
        }
    }

    fn candidate(r: &Repo, root: &str) -> Candidate {
        candidates(&r.settings(), &|_| None).into_iter().find(|c| norm(&c.root) == norm(root)).expect("listed")
    }

    #[cfg(unix)]
    fn now() -> std::time::SystemTime {
        std::time::SystemTime::now()
    }

    #[cfg(unix)]
    #[test]
    fn reminder_requires_more_than_a_week_and_default_branch_or_matching_pr() {
        let r = Repo::new("reminder");
        let wt = linked(&r, "a", &["-b", "a"]);
        let c = candidate(&r, &wt);
        let last = last_activity(&c).unwrap();
        let later = last + WEEK + Duration::from_secs(1);
        r.git(&["update-ref", "refs/remotes/origin/topic", "a"]);
        assert!(old_candidate(&c, last + WEEK, &[]).is_none());
        assert!(matches!(old_candidate(&c, later, &[]), Some(MergeProof::NeedsPr { .. })));
        r.git(&["update-ref", "refs/remotes/origin/main", "a"]);
        r.git(&["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        assert!(matches!(old_candidate(&c, later, &[]), Some(MergeProof::Integrated)));
        assert!(old_candidate(&c, later, &[std::fs::canonicalize(&wt).unwrap()]).is_none());
        std::fs::write(Path::new(&wt).join("draft"), "keep").unwrap();
        assert!(old_candidate(&c, later + WEEK, &[]).is_none());
    }

    #[test]
    fn preview_skips_recent_git_checks_but_never_shortcuts_cleanliness() {
        let r = Repo::new("preview-tips");
        std::fs::write(Path::new(&r.root).join(".git/info/exclude"), "node_modules/\n.shots/\n").unwrap();
        let wt = linked(&r, "topic", &["-b", "topic"]);
        let c = candidate(&r, &wt);
        let now = std::time::SystemTime::now();
        let later = now + IDLE_AFTER + Duration::from_secs(60);
        let no_remote = Default::default();
        let tips = std::collections::HashSet::from([c.listed_head.clone()]);
        assert_eq!(preview_check(&c, now, &[], || panic!("remote check for recent worktree")), Err(Kept::Recent));
        assert_eq!(preview_check(&c, later, &[], || &no_remote), Err(Kept::Unpushed));
        r.git(&["update-ref", "refs/remotes/origin/topic", "topic"]);
        assert_eq!(preview_check(&c, later, &[], || &no_remote), Ok("pushed"));
        assert_eq!(preview_check(&c, later, &[], || &tips), Ok("pushed"));
        std::fs::write(Path::new(&wt).join("draft"), "keep").unwrap();
        assert_eq!(preview_check(&c, later, &[], || &tips), Err(Kept::Dirty));
        std::fs::remove_file(Path::new(&wt).join("draft")).unwrap();
        std::fs::create_dir_all(Path::new(&wt).join(".shots")).unwrap();
        std::fs::write(Path::new(&wt).join(".shots/proof.png"), "keep").unwrap();
        assert_eq!(preview_check(&c, later, &[], || &tips), Err(Kept::Ignored));
    }

    #[cfg(unix)]
    #[test]
    fn idle_needs_three_quiet_days() {
        let r = Repo::new("idle-quiet");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Recent));
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Ok("pushed"));
    }

    #[cfg(unix)]
    #[test]
    fn an_untracked_file_keeps_it() {
        let r = Repo::new("idle-untracked");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        std::fs::write(Path::new(&wt).join("notes.txt"), "draft").unwrap();
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Dirty));
    }

    #[cfg(unix)]
    #[test]
    fn ignored_files_that_are_not_build_output_keep_it() {
        let r = Repo::new("idle-ignored");
        std::fs::write(Path::new(&r.root).join(".git/info/exclude"), "node_modules/\n.shots/\n").unwrap();
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        std::fs::create_dir_all(Path::new(&wt).join("node_modules/x")).unwrap();
        std::fs::write(Path::new(&wt).join("node_modules/x/i.js"), "x").unwrap();
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Ok("pushed"), "build output alone is fine");
        std::fs::create_dir_all(Path::new(&wt).join(".shots")).unwrap();
        std::fs::write(Path::new(&wt).join(".shots/after.png"), "evidence").unwrap();
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Ignored));
    }

    #[cfg(unix)]
    #[test]
    fn untracked_files_count_even_when_git_is_told_to_hide_them() {
        let r = Repo::new("idle-hidden-untracked");
        r.git(&["config", "status.showUntrackedFiles", "no"]);
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        std::fs::write(Path::new(&wt).join("draft.txt"), "x").unwrap();
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Dirty));
    }

    #[cfg(unix)]
    #[test]
    fn a_commit_on_no_remote_keeps_it_unless_its_pr_merged_at_that_head() {
        let r = Repo::new("idle-unpushed");
        let wt = linked(&r, "a", &["-b", "a"]);
        std::fs::write(Path::new(&wt).join("new.txt"), "x").unwrap();
        git(&wt, &["add", "."]).unwrap();
        git(&wt, &["commit", "-q", "-m", "work"]).unwrap();
        age(&wt);
        let c = candidate(&r, &wt);
        assert_eq!(check(&c, now(), &[], None), Err(Kept::Unpushed));
        let head = git(&wt, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(check(&c, now(), &[], Some(head.trim())), Ok("merged"));
        assert_eq!(check(&c, now(), &[], Some("0000000")), Err(Kept::Unpushed));
    }

    #[cfg(unix)]
    #[test]
    fn a_detached_head_is_idle_only_when_its_commits_are_on_a_remote() {
        let r = Repo::new("idle-detached");
        let wt = linked(&r, "d", &["--detach"]);
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Unpushed));
        r.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Ok("pushed"));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_working_inside_keeps_it() {
        let r = Repo::new("idle-open");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        age(&wt);
        let inside = std::fs::canonicalize(&wt).unwrap().join("src");
        assert_eq!(check(&candidate(&r, &wt), now(), &[inside], None), Err(Kept::Open));
    }

    #[cfg(unix)]
    #[test]
    fn a_locked_worktree_is_kept() {
        let r = Repo::new("idle-locked");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        r.git(&["worktree", "lock", &wt]);
        age(&wt);
        assert_eq!(check(&candidate(&r, &wt), now(), &[], None), Err(Kept::Locked));
    }

    #[cfg(unix)]
    #[test]
    fn removing_an_idle_worktree_keeps_its_branch() {
        let r = Repo::new("idle-remove");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        age(&wt);
        remove_idle(&candidate(&r, &wt), now(), &[], None, None, || false).unwrap();
        assert!(!Path::new(&wt).exists());
        assert_eq!(r.git(&["branch", "--list", "a"]).trim(), "a");
    }

    #[cfg(unix)]
    #[test]
    fn removal_checks_again_and_refuses_what_changed() {
        let r = Repo::new("idle-recheck");
        let wt = linked(&r, "a", &["-b", "a"]);
        r.git(&["update-ref", "refs/remotes/origin/a", "a"]);
        age(&wt);
        std::fs::write(Path::new(&wt).join("file.txt"), "edited\n").unwrap();
        assert!(remove_idle(&candidate(&r, &wt), now(), &[], None, None, || false).is_err());
        assert!(Path::new(&wt).exists());
    }

    #[test]
    fn a_merged_worktree_goes_only_after_a_quiet_day_at_the_merged_commit() {
        let r = Repo::new("merged-outside");
        std::fs::write(Path::new(&r.root).join(".git/info/exclude"), "node_modules/\n.shots/\n").unwrap();
        let wt = linked(&r, "topic", &["-b", "topic"]);
        let c = candidate(&r, &wt);
        let head = c.listed_head.clone();
        let last = last_activity(&c).unwrap();
        let later = last + MERGED_QUIET + Duration::from_secs(3600);
        assert_eq!(merged_and_done(&c, last + MERGED_QUIET / 2, &[], &head), Err(Kept::Recent));
        assert_eq!(merged_and_done(&c, later, &[], &head), Ok("merged"));
        assert_eq!(merged_and_done(&c, later, &[], ""), Err(Kept::Unmerged));
        assert_eq!(merged_and_done(&c, later, &[], &"0".repeat(40)), Err(Kept::Unmerged));
        assert_eq!(merged_and_done(&c, later, &[std::fs::canonicalize(&wt).unwrap()], &head), Err(Kept::Open));
        std::fs::create_dir_all(Path::new(&wt).join(".shots")).unwrap();
        std::fs::write(Path::new(&wt).join(".shots/proof.png"), "keep").unwrap();
        assert_eq!(clean(&c), Err(Kept::Ignored));
        assert_eq!(done_with(&c, later, &[]), Ok(()));
        assert_eq!(merged_and_done(&c, later, &[], ""), Err(Kept::Unmerged));
        let exclude = Path::new(&r.root).join(".git/info/exclude");
        std::fs::write(&exclude, ".shots/\n.env\n").unwrap();
        let env = Path::new(&wt).join(".env");
        std::fs::write(&env, "keep").unwrap();
        assert_eq!(merged_and_done(&c, later, &[], &head), Err(Kept::Ignored));
        std::fs::remove_file(env).unwrap();
        let nested = Path::new(&wt).join("nested/.shots");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("proof.png"), "keep").unwrap();
        assert_eq!(merged_and_done(&c, later, &[], &head), Err(Kept::Ignored));
        std::fs::remove_file(nested.join("proof.png")).unwrap();
        std::fs::write(&exclude, "!/.shots/\n!/.shots/**\n").unwrap();
        assert_eq!(done_with(&c, later, &[]), Err(Kept::Dirty));
        std::fs::write(&exclude, ".shots/\n").unwrap();
        std::fs::write(Path::new(&wt).join("draft"), "keep").unwrap();
        assert_eq!(merged_and_done(&c, later, &[], &head), Err(Kept::Dirty));
        std::fs::remove_file(Path::new(&wt).join("draft")).unwrap();
        // A chat that starts at the last moment keeps it.
        let verdict = || merged_and_done(&c, later, &[], &head);
        assert!(remove_checked(&c, verdict, None, || true).is_err());
        assert!(Path::new(&wt).exists());
        remove_checked(&c, verdict, None, || false).unwrap();
        assert!(!Path::new(&wt).exists());
        assert_eq!(r.git(&["branch", "--list", "topic"]).trim(), "topic");
    }

    #[test]
    fn looking_at_a_worktree_does_not_count_as_using_it() {
        let r = Repo::new("look");
        let wt = linked(&r, "a", &["-b", "a"]);
        let index = format!("{}/index", git(&wt, &["rev-parse", "--absolute-git-dir"]).unwrap().trim());
        let old = std::time::SystemTime::now() - Duration::from_secs(73 * 60 * 60);
        std::fs::File::options().write(true).open(&index).unwrap().set_modified(old).unwrap();
        git(&wt, &["status", "--porcelain"]).unwrap();
        let age = std::fs::metadata(&index).unwrap().modified().unwrap().elapsed().unwrap();
        assert!(age > Duration::from_secs(72 * 60 * 60), "{age:?}");
    }

    #[test]
    fn a_detached_worktree_is_never_swept_as_merged() {
        let r = Repo::new("merged-detached");
        let c = candidate(&r, &linked(&r, "d", &["--detach"]));
        let later = std::time::SystemTime::now() + MERGED_QUIET * 2;
        assert_eq!(merged_and_done(&c, later, &[], &c.listed_head), Err(Kept::Unmerged));
    }

    /// Git for Windows deletes through a junction: a shared `node_modules` must survive every kind of removal.
    #[cfg(windows)]
    #[test]
    fn a_folder_shared_through_a_junction_is_never_emptied() {
        let junction = |link: &Path, target: &Path| {
            let native = |p: &Path| p.to_string_lossy().replace('/', "\\");
            let made =
                Command::new("cmd").args(["/c", "mklink", "/J", &native(link), &native(target)]).output().unwrap();
            assert!(made.status.success(), "{made:?}");
        };
        let r = Repo::new("junction");
        std::fs::write(Path::new(&r.root).join(".git/info/exclude"), "node_modules\n").unwrap();
        let shared = Path::new(&r.root).join("node_modules");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("keep.js"), "x").unwrap();
        let later = std::time::SystemTime::now() + IDLE_AFTER * 2;

        let top = linked(&r, "top", &["-b", "top"]);
        junction(&Path::new(&top).join("node_modules"), &shared);
        let c = candidate(&r, &top);
        assert_eq!(merged_and_done(&c, later, &[], &c.listed_head), Err(Kept::Linked));
        assert_eq!(remove(&r.settings(), &top, &|_| None).unwrap_err(), LINKED);

        // Deep inside build output the quick look misses it; the one before removal does not.
        let deep = linked(&r, "deep", &["-b", "deep"]);
        let inside = Path::new(&deep).join("node_modules/a/b/c");
        std::fs::create_dir_all(&inside).unwrap();
        junction(&inside.join("shared"), &shared);
        let c = candidate(&r, &deep);
        let verdict = || merged_and_done(&c, later, &[], &c.listed_head);
        assert_eq!(remove_checked(&c, verdict, None, || false).unwrap_err(), LINKED);
        assert!(shared.join("keep.js").exists());

        // A link that stays inside the worktree (an npm workspace) is no reason to keep it.
        let own = linked(&r, "own", &["-b", "own"]);
        std::fs::create_dir_all(Path::new(&own).join("node_modules")).unwrap();
        std::fs::create_dir_all(Path::new(&own).join("node_modules/pkg")).unwrap();
        junction(&Path::new(&own).join("node_modules/link"), &Path::new(&own).join("node_modules/pkg"));
        assert!(!unsafe_links(&own, true));
    }

    #[test]
    fn previews_share_jobs_only_for_the_same_profile_and_projects() {
        let mut registry = ScanRegistry::default();
        let (one, start) = registry.join("personal".into(), [1; 32]).unwrap();
        assert!(start);
        let (two, start) = registry.join("personal".into(), [1; 32]).unwrap();
        assert!(!start);
        assert!(Arc::ptr_eq(&one.0, &two.0));
        let (other, start) = registry.join("work".into(), [1; 32]).unwrap();
        assert!(start);
        let (changed, start) = registry.join("personal".into(), [2; 32]).unwrap();
        assert!(start);
        drop(one);
        assert!(!two.0.stopped());
        let cancelled = two.0.clone();
        drop(two);
        assert!(cancelled.stopped());
        assert!(!other.0.stopped() && !changed.0.stopped());
        let (replacement, start) = registry.join("personal".into(), [1; 32]).unwrap();
        assert!(start && !Arc::ptr_eq(&replacement.0, &cancelled));
        assert!(registry.join("fifth".into(), [1; 32]).is_err(), "still draining the cancelled job");
        cancelled.finished.send_replace(true);
        assert!(registry.join("fifth".into(), [1; 32]).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn sizes_reuse_unchanged_samples_and_rewalk_changed_or_refreshed_checkouts() {
        use crate::storage::measure_checkout;
        let r = Repo::new("inventory-size");
        let wt = linked(&r, "a", &["-b", "a"]);
        let c = candidate(&r, &wt);
        let output = Path::new(&wt).join("target");
        std::fs::create_dir(&output).unwrap();
        let generated = output.join("generated");
        std::fs::write(&generated, b"one").unwrap();
        let (size, sample) = measure_checkout(&c, None);
        let sample = sample.unwrap();
        assert_eq!(size.1, 3);
        std::fs::write(&generated, b"one plus two").unwrap();
        assert_eq!(measure_checkout(&c, Some(&sample)).0, size, "a nested edit can evade the cheap fingerprint");
        assert_eq!(measure_checkout(&c, None).0.1, 12, "explicit refresh always walks");
        age(&wt);
        assert_eq!(measure_checkout(&c, Some(&sample)).0.1, 12, "a changed root/index fingerprint walks again");
    }

    #[cfg(unix)]
    #[test]
    fn review_key_binds_head_branch_and_eligibility_reason() {
        let r = Repo::new("review-key");
        let wt = linked(&r, "a", &["-b", "a"]);
        let c = candidate(&r, &wt);
        let pushed = c.review_key("pushed").unwrap();
        assert_ne!(pushed, c.review_key("merged").unwrap());
        git(&wt, &["branch", "-m", "renamed"]).unwrap();
        let renamed = candidate(&r, &wt).review_key("pushed").unwrap();
        assert_ne!(pushed, renamed);
        git(&wt, &["commit", "--allow-empty", "-m", "new head"]).unwrap();
        assert_ne!(renamed, candidate(&r, &wt).review_key("pushed").unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_timeout_returns_and_ends_the_whole_group() {
        let marker = std::env::temp_dir().join(format!("nekkod-run-group-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let script = format!("(sleep 2; touch {}) & sleep 30", marker.display());
        let started = Instant::now();
        let out =
            run("sh", &["-c", &script], &std::env::temp_dir().to_string_lossy(), None, Duration::from_millis(300));
        assert!(out.unwrap_err().contains("ETIMEDOUT"));
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
        std::thread::sleep(Duration::from_secs(3));
        assert!(!marker.exists(), "the background child was left running");
    }

    struct Repo {
        root: String,
    }

    impl Repo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("nekkod-wt-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let root = dir.to_string_lossy().into_owned();
            let r = Repo { root };
            r.git(&["init", "-q"]);
            r.git(&["config", "user.email", "test@example.com"]);
            r.git(&["config", "user.name", "Test"]);
            r.git(&["config", "commit.gpgsign", "false"]);
            // Fixture bytes must not depend on the runner's global Git defaults.
            r.git(&["config", "core.autocrlf", "false"]);
            r.write("file.txt", "committed\n");
            r.git(&["add", "."]);
            r.git(&["commit", "-q", "-m", "Initial"]);
            r
        }

        fn git(&self, args: &[&str]) -> String {
            git(&self.root, args).unwrap_or_else(|e| panic!("git {args:?}: {}", e.message))
        }

        fn write(&self, rel: &str, text: &str) {
            let p = Path::new(&self.root).join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }

        fn settings(&self) -> Value {
            json!({ "workspaces": [{ "id": "repo", "name": "Repo", "path": self.root }] })
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn session(id: &str) -> Value {
        json!({ "id": id, "title": "New chat", "workspaceId": "repo", "gitIsolation": true, "messages": [], "createdAt": 1, "updatedAt": 1 })
    }

    fn read(p: &str, rel: &str) -> String {
        std::fs::read_to_string(Path::new(p).join(rel)).unwrap()
    }

    #[test]
    fn stacked_checkout_uses_the_pinned_parent_and_preserves_source_edits() {
        let r = Repo::new("stack-parent");
        r.git(&["checkout", "-b", "parent-feature"]);
        r.write("file.txt", "parent PR code\n");
        r.git(&["add", "."]);
        r.git(&["commit", "-m", "Parent feature"]);
        let sha = r.git(&["rev-parse", "HEAD"]);
        r.git(&["checkout", "-"]);
        r.write("file.txt", "user edits\n");
        let mut settings = r.settings();
        settings["gitManagement"] = json!({"baseline": "local-changes"});
        let mut chat = session("stack");
        chat["gitStackParent"] = json!({"workspaceId": "repo", "url": "https://github.com/owner/repo/pull/12", "branch": "parent-feature", "sha": sha.trim()});
        prepare(&mut chat, &settings).unwrap();
        let wt = &chat["gitWorktrees"]["repo"];
        assert_eq!(read(s(wt, "path"), "file.txt"), "parent PR code\n");
        assert_eq!(read(&r.root, "file.txt"), "user edits\n");
        assert_eq!(
            git(s(wt, "path"), &["config", &format!("branch.{}.gh-merge-base", s(wt, "branch"))]).unwrap().trim(),
            "parent-feature"
        );
        assert!(s(wt, "notice").contains("Link stack"));
        let checkout_root = s(wt, "root").to_string();
        let branch = s(wt, "branch").to_string();
        assert!(prepare(&mut chat, &settings).unwrap().is_empty());
        r.git(&["worktree", "remove", "--force", &checkout_root]);
        assert_eq!(prepare(&mut chat, &settings).unwrap().len(), 1);
        let restored = &chat["gitWorktrees"]["repo"];
        assert_eq!(read(s(restored, "path"), "file.txt"), "parent PR code\n");
        assert!(s(restored, "notice").contains("https://github.com/owner/repo/pull/12"));
        assert!(s(restored, "notice").contains("Link stack"));
        r.git(&["worktree", "remove", "--force", &checkout_root]);
        r.git(&["branch", "-D", &branch]);
        assert!(prepare(&mut chat, &settings).unwrap_err().contains("branch was deleted"));
        assert!(!exists(&checkout_root));
        assert_eq!(read(&r.root, "file.txt"), "user edits\n");
    }

    #[test]
    fn aliased_paths_stay_inside_the_isolated_checkout() {
        let repo = Repo::new("alias");
        #[cfg(windows)]
        let alias = {
            use std::os::windows::ffi::OsStrExt;
            let wide: Vec<u16> = std::ffi::OsStr::new(&repo.root).encode_wide().chain(Some(0)).collect();
            let mut buf = vec![0u16; 32768];
            // Only asks Windows for another spelling of this fixture's path.
            let n = unsafe {
                windows_sys::Win32::Storage::FileSystem::GetShortPathNameW(
                    wide.as_ptr(),
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                )
            };
            if n == 0 || n as usize >= buf.len() {
                return;
            }
            String::from_utf16_lossy(&buf[..n as usize])
        };
        #[cfg(unix)]
        let alias = {
            let p = std::env::temp_dir().join(format!("nekkod-wt-alias-link-{}", std::process::id()));
            let _ = std::fs::remove_file(&p);
            std::os::unix::fs::symlink(&repo.root, &p).unwrap();
            p.to_string_lossy().into_owned()
        };
        let mut settings = repo.settings();
        settings["workspaces"][0]["path"] = json!(alias);
        repo.write("file.txt", "source only\n");
        let mut chat = session("s_alias");
        prepare(&mut chat, &settings).unwrap();
        let checkout = &chat["gitWorktrees"]["repo"];
        assert_eq!(norm(s(checkout, "path")), norm(s(checkout, "root")));
        assert_eq!(read(s(checkout, "path"), "file.txt"), "committed\n");
        assert_eq!(read(&repo.root, "file.txt"), "source only\n");
        assert_eq!(chat_workspaces(Some(&chat), &settings)[0]["path"], checkout["path"]);
        chat["gitWorktrees"]["repo"]["path"] = json!(alias);
        prepare(&mut chat, &settings).unwrap();
        assert_eq!(chat["gitWorktrees"]["repo"]["path"], chat["gitWorktrees"]["repo"]["root"]);
        settings["workspaces"][0]["path"] = json!(std::env::temp_dir().to_string_lossy());
        assert!(prepare(&mut chat, &settings).unwrap_err().contains("no longer belongs"));
        #[cfg(unix)]
        let _ = std::fs::remove_file(alias);
    }

    #[test]
    fn concurrent_chats_are_isolated_from_head() {
        let repo = Repo::new("iso");
        let settings = repo.settings();
        repo.write("file.txt", "local edits\n");
        let (mut a, mut b) = (session("s_a"), session("s_b"));
        assert_eq!(prepare(&mut a, &settings).unwrap().len(), 1);
        prepare(&mut b, &settings).unwrap();
        let (pa, pb) =
            (s(&a["gitWorktrees"]["repo"], "path").to_string(), s(&b["gitWorktrees"]["repo"], "path").to_string());
        assert_ne!(pa, pb);
        assert_eq!(read(&pa, "file.txt"), "committed\n");
        assert_eq!(read(&repo.root, "file.txt"), "local edits\n");
        assert!(s(&a["gitWorktrees"]["repo"], "notice").contains("Existing local changes are not included."));
        assert_eq!(chat_workspaces(Some(&a), &settings)[0]["path"], json!(pa));
        assert!(prepare(&mut a, &settings).unwrap().is_empty(), "idempotent");
        assert!(s(&a["gitWorktrees"]["repo"], "branch").starts_with("nekko/"));
    }

    #[test]
    fn tracked_edits_are_copied_only_when_configured() {
        let repo = Repo::new("copy");
        repo.write("file.txt", "local edits\n");
        repo.write("secret.txt", "not copied");
        let mut settings = repo.settings();
        settings["gitManagement"] = json!({ "baseline": "local-changes" });
        let mut a = session("s_copy");
        prepare(&mut a, &settings).unwrap();
        let p = s(&a["gitWorktrees"]["repo"], "path").to_string();
        assert_eq!(read(&p, "file.txt"), "local edits\n");
        assert!(!Path::new(&p).join("secret.txt").exists());
    }

    #[test]
    fn worktreeinclude_copies_only_ignored_listed_files() {
        let repo = Repo::new("incl");
        repo.write(".gitignore", ".env\nbuild/\n");
        repo.write(".worktreeinclude", ".env\nnotes.txt\n");
        repo.git(&["add", ".gitignore", ".worktreeinclude"]);
        repo.git(&["commit", "-q", "-m", "Ignore"]);
        repo.write(".env", "TOKEN=local\n");
        repo.write("notes.txt", "untracked but not ignored");
        repo.write("build/out.js", "not listed");
        let mut a = session("s_incl");
        prepare(&mut a, &repo.settings()).unwrap();
        let p = s(&a["gitWorktrees"]["repo"], "path").to_string();
        assert_eq!(read(&p, ".env"), "TOKEN=local\n");
        assert!(!Path::new(&p).join("notes.txt").exists());
        assert!(!Path::new(&p).join("build").exists());
        assert!(s(&a["gitWorktrees"]["repo"], "notice").contains(".worktreeinclude: .env"));
    }

    #[test]
    fn old_chats_without_isolation_are_left_alone() {
        let repo = Repo::new("old");
        let mut old = session("s_old");
        old.as_object_mut().unwrap().remove("gitIsolation");
        assert!(prepare(&mut old, &repo.settings()).unwrap().is_empty());
        assert!(old.get("gitWorktrees").is_none());
    }

    #[test]
    fn worktrees_are_listed_removed_and_restored_without_losing_work() {
        let repo = Repo::new("life");
        let settings = repo.settings();
        let mut a = session("s_life");
        prepare(&mut a, &settings).unwrap();
        let wt = s(&a["gitWorktrees"]["repo"], "root").to_string();
        let branch = s(&a["gitWorktrees"]["repo"], "branch").to_string();
        let owner = |r: &str| {
            (norm(r) == norm(&wt)).then(|| Owner { id: "s_life".into(), title: "Life".into(), running: false })
        };
        let listed = list(&settings, &owner);
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0]["sessionId"].clone(), listed[0]["dirtyCount"].clone()), (json!("s_life"), json!(0)));
        std::fs::write(Path::new(&wt).join("file.txt"), "work in progress\n").unwrap();
        assert!(remove(&settings, &wt, &owner).unwrap_err().contains("uncommitted"));
        git(&wt, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "-am", "Chat work"]).unwrap();
        let running = |_: &str| Some(Owner { id: "s_life".into(), title: "Life".into(), running: true });
        assert!(remove(&settings, &wt, &running).unwrap_err().contains("running"));
        assert_eq!(list(&settings, &owner)[0]["unmergedCount"], json!(1));
        assert_eq!(remove(&settings, &wt, &owner).unwrap(), json!({ "branchDeleted": false }));
        assert!(!Path::new(&wt).exists());
        std::fs::create_dir_all(&wt).unwrap();
        assert_eq!(prepare(&mut a, &settings).unwrap().len(), 1);
        let next = s(&a["gitWorktrees"]["repo"], "root");
        assert_ne!(wt, next);
        assert_ne!(branch, s(&a["gitWorktrees"]["repo"], "branch"));
        assert_eq!(read(next, "file.txt"), "work in progress\n");
        repo.git(&["merge", "-q", "--ff-only", &branch]);
        assert_eq!(remove(&settings, next, &owner).unwrap(), json!({ "branchDeleted": true }));
        assert!(remove(&settings, &repo.root, &owner).unwrap_err().contains("not a worktree"));
    }

    #[test]
    fn cleanup_leaves_chat_usable_without_recreating_a_checkout() {
        let repo = Repo::new("followup");
        let settings = repo.settings();
        let mut chat = session("s_followup");
        chat["title"] = json!("Follow up");
        chat["titleAuto"] = json!(false);
        let old = prepare(&mut chat, &settings).unwrap().remove(0).1;
        let path = s(&old, "root");
        repo.git(&["worktree", "remove", path]);
        repo.git(&["branch", "-d", s(&old, "branch")]);
        std::fs::create_dir_all(path).unwrap();
        std::fs::write(Path::new(path).join("keep"), "mine").unwrap();
        assert!(prepare_turn(&mut chat, &settings, true).unwrap().is_empty());
        assert!(pending(&chat));
        let plan = chat["gitWorktrees"]["repo"].clone();
        assert!(prepare_turn(&mut chat, &settings, true).unwrap().is_empty());
        assert_eq!(plan, chat["gitWorktrees"]["repo"]);
        assert!(!exists(s(&plan, "root")));
        assert_ne!(old["branch"], plan["branch"]);
        assert_ne!(old["root"], plan["root"]);
        assert_eq!(prepare(&mut chat, &settings).unwrap().len(), 1);
        assert!(!pending(&chat));
        assert_eq!(git(s(&plan, "root"), &["branch", "--show-current"]).unwrap(), plan["branch"]);
        assert_eq!(read(path, "keep"), "mine");
        assert!(prepare(&mut chat, &settings).unwrap().is_empty());
    }

    #[test]
    fn worktrees_made_outside_nekko_are_listed_but_never_swept() {
        let repo = Repo::new("outside");
        let settings = repo.settings();
        let mut chat = session("s_out");
        prepare(&mut chat, &settings).unwrap();
        let chat_root = s(&chat["gitWorktrees"]["repo"], "root").to_string();
        // An agent's own `git worktree add`, a locked one, and one a chat's record names.
        let outside = p_join(&[&repo.root, ".worktrees", "by-hand"]);
        repo.git(&["worktree", "add", "-q", "-b", "by-hand", &outside]);
        let locked = p_join(&[&repo.root, ".worktrees", "locked-one"]);
        repo.git(&["worktree", "add", "-q", "-b", "locked-one", &locked]);
        repo.git(&["worktree", "lock", "--reason", "agent busy", &locked]);
        let recorded = p_join(&[&repo.root, ".claude", "worktrees", "recorded"]);
        repo.git(&["worktree", "add", "-q", "-b", "recorded", &recorded]);
        let owner = |r: &str| {
            (norm(r) == norm(&recorded)).then(|| Owner { id: "s_rec".into(), title: "Recorded".into(), running: false })
        };

        let listed = list(&settings, &owner);
        let find = |root: &str| listed.iter().find(|w| norm(s(w, "root")) == norm(root)).cloned().unwrap();
        assert_eq!(listed.len(), 4, "every linked worktree, never the main checkout: {listed:?}");
        assert!(listed.iter().all(|w| norm(s(w, "root")) != norm(&repo.root)));
        assert!(listed.iter().all(|w| w["projectName"] == "Repo"));
        assert_eq!(find(&chat_root)["madeByChat"], true);
        assert_eq!(find(&recorded)["madeByChat"], true);
        assert_eq!(find(&recorded)["sessionTitle"], "Recorded");
        let by_hand = find(&outside);
        assert_eq!((by_hand["madeByChat"].clone(), by_hand["branch"].clone()), (json!(false), json!("by-hand")));
        assert!(by_hand.get("locked").is_none());
        let l = find(&locked);
        assert_eq!(
            (l["locked"].clone(), l["lockedReason"].clone(), l["madeByChat"].clone()),
            (json!(true), json!("agent busy"), json!(false))
        );

        // The sweep only ever considers chat-made worktrees, and its remove refuses the rest.
        let swept: Vec<String> = sweep_candidates(listed.clone()).iter().map(|w| norm(s(w, "root"))).collect();
        assert_eq!(swept.len(), 2);
        assert!(swept.contains(&norm(&chat_root)) && swept.contains(&norm(&recorded)));
        assert!(remove_with(&settings, &outside, &owner, true).unwrap_err().contains("outside Nekko"));
        assert!(Path::new(&outside).exists());
        assert!(remove_with(&settings, &locked, &owner, true).unwrap_err().contains("outside Nekko"));

        // By hand: a locked one is refused, an unlocked clean one goes, its merged branch with it.
        assert!(remove(&settings, &locked, &owner).unwrap_err().contains("locked (agent busy)"));
        assert!(Path::new(&locked).exists());
        assert_eq!(remove(&settings, &outside, &owner).unwrap(), json!({ "branchDeleted": true }));
        assert!(!Path::new(&outside).exists());
        repo.git(&["worktree", "unlock", &locked]);
    }

    #[test]
    fn parallel_reads_keep_the_listing_order() {
        let items: Vec<usize> = (0..50).collect();
        for threads in [1, 3, 8, 64] {
            assert_eq!(parallel_map(&items, threads, |n| n * 2), items.iter().map(|n| n * 2).collect::<Vec<_>>());
        }
        assert!(parallel_map(&Vec::<usize>::new(), 8, |n| *n).is_empty());
    }

    /// Times the listing over real repositories, read-only (`git worktree
    /// list`, `status` without the index lock, `rev-list`). Run with
    /// `NEKKO_WT_PERF_REPOS="C:/a;C:/b" cargo test -p nekkod list_timing -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn list_timing_on_real_repositories() {
        let Ok(repos) = std::env::var("NEKKO_WT_PERF_REPOS") else { return };
        let workspaces: Vec<Value> =
            repos.split(';').filter(|p| !p.is_empty()).map(|p| json!({ "id": p, "name": p, "path": p })).collect();
        let settings = json!({ "workspaces": workspaces });
        for threads in [1, LIST_THREADS, 1, LIST_THREADS] {
            let started = Instant::now();
            let n = list_with(&settings, &|_| None, &|_| true, threads).len();
            println!("threads={threads} worktrees={n} took={:?}", started.elapsed());
        }
    }

    #[tokio::test]
    async fn setup_commands_report_failures_without_failing() {
        let repo = Repo::new("setup");
        let mut out = String::new();
        for _ in 0..20 {
            out.clear();
            let ok = run_setup("echo setup-ran", &repo.root, |t| out.push_str(&t), Duration::from_secs(60)).await;
            assert_eq!(ok, (true, String::new()));
            assert!(out.contains("setup-ran"), "{out}");
        }
        let bad = run_setup("exit 3", &repo.root, |_| {}, Duration::from_secs(60)).await;
        assert_eq!(bad, (false, "exit code 3".to_string()));
    }

    #[test]
    fn checkouts_are_named_after_a_chosen_title_else_three_words() {
        assert_eq!(slugify_title("Fix the  Login/Bug! (round 2)"), "fix-the-login-bug-round-2");
        // As JavaScript has it: NFKD puts the accent after its letter, and the accent is a separator.
        assert_eq!(slugify_title("Caf\u{e9} cr\u{e8}me"), "cafe-cre-me");
        assert!(slugify_title(&"x".repeat(60)).len() <= 40);
        let titled = json!({ "title": "Fix login bug", "titleAuto": false });
        assert_eq!(worktree_name(&titled, &|_| false, &mut || 0.0), "fix-login-bug");
        assert_eq!(worktree_name(&titled, &|n| n == "fix-login-bug", &mut || 0.0), "fix-login-bug-2");
        let auto = json!({ "title": "write me a test", "titleAuto": true });
        assert_eq!(worktree_name(&auto, &|_| false, &mut || 0.0), "brisk-amber-otter");
        assert_eq!(worktree_name(&json!({ "title": "New chat" }), &|_| false, &mut || 0.999), "tidy-cobalt-cat");
    }
}
