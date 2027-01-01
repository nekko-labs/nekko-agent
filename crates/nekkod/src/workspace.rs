//! The user's projects, served here (PF14): the file explorer, memory notes,
//! line comments, the workspace index, and the git and pull-request state
//! (`crates/nekko-workspace`).
//!
//! A workspace's folder comes from the settings (`crate::settings::current`,
//! the daemon's own store); everything runs
//! here, off the async threads. Index progress goes to the UI from here.

use crate::hub::Hub;
use crate::routes::Ctx;
use nekko_workspace::gitops::{self, DiffOpts, GitOps, LogOpts};
use nekko_workspace::{comments, design, files, git::Git, index::Index, memory, pr::Prs, scoped, skills, spec};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;

#[path = "project_icon_publish.rs"]
mod project_icon_publish;

/// Channels served here whatever the edition.
pub const CHANNELS: &[&str] = &[
    "file:read",
    "file:imageThumbnail",
    "file:imageThumbnails",
    "file:videoPart",
    "file:write",
    "dir:list",
    // Files in a chat's folder, relative to it (IO-33 FA-1, nekko-workspace scoped.rs).
    "files:list",
    "files:search",
    "files:read",
    "files:write",
    "workspace:index",
    "workspace:indexStatus",
    "workspace:search",
    "workspace:files",
    // The chat's index snippets at admission (chat.ts asks for them here).
    "workspace:snippets",
    "workspace:gitStatus",
    // A saved folder's own icon, for the project avatar on agent rows.
    "workspace:icon",
    "workspace:projectKey",
    // Where a file a link names is when its folder lost it: other worktrees, then git (read only).
    "repo:locate",
    "workspace:chatProject",
    "workspace:previewProjectIconPublish",
    "workspace:publishProjectIcon",
    "pr:sessionList",
    "pr:sessionListMany",
    "pr:diff",
    "pr:action",
    // IO-33 FA-2: git in the workspace's folder, and PRs from it.
    "git:diff",
    "git:log",
    "git:show",
    "git:branches",
    "git:compare",
    "git:stage",
    "git:unstage",
    "git:commit",
    "git:commitMessage",
    "git:push",
    "git:switch",
    "git:mergeAbort",
    "pr:create",
    "pr:checks",
    "pr:info",
];

/// Channels that keep their files in the data directory.
pub const DATA_CHANNELS: &[&str] = &[
    // The saved folders: settings writes, and chats that lose a folder.
    "workspace:list",
    "workspace:addByPath",
    "workspace:remove",
    "memory:list",
    "memory:save",
    "memory:delete",
    "comments:list",
    "comment:add",
    "comment:resolve",
    "design:get",
    "design:addPage",
    "design:updatePage",
    "design:removePage",
    "design:addNote",
    "design:resolveNote",
    "design:generate",
    "skills:installed",
    "skills:external",
    "skills:runnable",
    "workflow:skillDefs",
    "skills:targets",
    "skill:install",
    "skill:uninstall",
    "bench:results",
    "spec:path",
    "spec:readDocs",
    "spec:setMethodology",
    "spec:toggleTask",
    "spec:build",
    "spec:buildDoc",
];

/// A design generation has no limit in the host; this keeps a stuck model
/// from holding the call forever.
const DESIGN_TIMEOUT_MS: u64 = 10 * 60 * 1000;

/// The active profile's workspace: what the Files, Skills, Memory and Git
/// screens show. The screens ask with the active profile's folder ids.
pub fn active(ctx: &Ctx) -> Arc<Workspace> {
    ctx.profiles.active_stores().1.workspace.clone()
}

pub struct Workspace {
    /// The profile's notes, skills, comments, designs and linked files.
    scope: crate::profiles::ProfileScope,
    /// This computer's id for local checkouts (`project-identity`).
    machine: crate::profiles::MachineDir,
    project_device: std::sync::Mutex<Option<String>>,
    index: Arc<Index>,
    prs: Arc<Prs>,
    git: Git,
    ops: GitOps,
    locator: nekko_workspace::locate::Locator,
    benchmarks: nekko_workspace::benchmarks::Benchmarks,
}

impl Workspace {
    /// `github_api` is where GitHub's REST API is (`config.githubApiUrl`, else
    /// `NEKKO_GITHUB_API_URL` for the Local Web UI, whose server writes the
    /// config). Tests point it at a loopback server, with `NEKKO_GH_PATH`
    /// naming a `gh` that does not exist so the REST fallback runs.
    pub fn new(
        scope: crate::profiles::ProfileScope,
        machine: crate::profiles::MachineDir,
        github_api: Option<&str>,
    ) -> Self {
        let gh = std::env::var("NEKKO_GH_PATH").unwrap_or_else(|_| "gh".into());
        let api = github_api
            .map(str::to_string)
            .or_else(|| std::env::var("NEKKO_GITHUB_API_URL").ok())
            .unwrap_or_else(|| "https://api.github.com".into());
        let prs = Arc::new(Prs::new(&gh, &api));
        Self {
            scope,
            machine,
            project_device: Default::default(),
            index: Arc::new(Index::new()),
            git: Git::new(prs.clone()),
            ops: GitOps::default(),
            locator: Default::default(),
            prs,
            benchmarks: nekko_workspace::benchmarks::Benchmarks::default(),
        }
    }

    /// The profile's folder.
    fn profile_dir(&self) -> PathBuf {
        self.scope.dir().to_path_buf()
    }

    /// The PR reads and their caches, shared with the stacked-PR channels.
    pub fn prs(&self) -> &Prs {
        &self.prs
    }

    /// While the Hypergate pairing is on and its CLI is installed, every gh
    /// call (the Git page, PR chips, merges) runs through `hypergate run`, so
    /// GitHub access comes from Hypergate's vault rather than gh's own login.
    /// Read at each call, so pairing or unpairing takes effect at once.
    pub fn route_gh_through_hypergate(&self, settings: Arc<nekko_settings::SettingsStore>) {
        self.prs.route().set_router(move || {
            if !crate::hypergate::enabled(&settings.get()) {
                return None;
            }
            crate::hypergate::find_cli(|k| std::env::var(k).ok(), |p| p.is_file())
        });
    }
}

fn arg(args: &[Value], i: usize) -> Option<&Value> {
    args.get(i)
}

fn text(args: &[Value], i: usize) -> String {
    args.get(i).and_then(Value::as_str).unwrap_or_default().to_string()
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| format!("workspace call failed: {e}"))
}

/// The saved folders, `settings.workspaces`.
async fn folders(ctx: &Ctx) -> Vec<Value> {
    crate::settings::current(ctx).await.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// A chat's fields without its transcript, or Null. What a caller that never
/// reads `messages` should use: a long chat is megabytes of transcript and
/// screenshots, and `workspace:gitStatus` asks every 15 s per card.
async fn session_meta(ctx: &Ctx, id: &str) -> Value {
    let store = ctx.sessions_of(id);
    let id = id.to_string();
    blocking(move || store.meta(&id).map(nekko_store::Meta::into_value).unwrap_or(Value::Null))
        .await
        .unwrap_or(Value::Null)
}

/// The folders of the chat's completed shell calls with an explicit cwd, newest
/// first. A command's output and shell text are not paths, and unsuccessful
/// calls are not evidence.
fn chat_command_cwds(chat: &Value) -> Vec<&str> {
    let mut out = Vec::new();
    let mut completed = std::collections::HashSet::new();
    let messages = chat.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for message in messages.iter().rev().take(128) {
        if let Some(result) = message.get("toolResult")
            && result["isError"].as_bool() != Some(true)
            && let Some(id) = result["toolCallId"].as_str()
        {
            completed.insert(id);
        }
        for call in message["toolCalls"].as_array().into_iter().flatten().rev() {
            if !call["id"].as_str().is_some_and(|id| completed.contains(id)) {
                continue;
            }
            let cwd = match call["name"].as_str() {
                Some("bash" | "start_process") => call["input"]["cwd"].as_str(),
                // Claude Code and Codex record no cwd: they `cd` at the start of the command.
                Some("Bash" | "PowerShell" | "shell") => call["input"]["command"].as_str().and_then(leading_cd),
                _ => None,
            };
            if let Some(cwd) = cwd.filter(|p| !p.is_empty()) {
                out.push(cwd);
            }
        }
    }
    out
}

/// A Git Bash path (`/c/Users/a/code`, how Claude Code's Bash tool `cd`s on
/// Windows) as Windows reads it (`C:/Users/a/code`). Other paths are unchanged.
fn native_path(path: &str) -> std::borrow::Cow<'_, str> {
    let b = path.as_bytes();
    if cfg!(windows) && b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/') {
        return format!("{}:/{}", b[1].to_ascii_uppercase() as char, path.get(3..).unwrap_or_default()).into();
    }
    path.into()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProjectSource {
    Request,
    Command,
    Title,
}

fn container_name(name: &str) -> bool {
    matches!(name.to_ascii_lowercase().as_str(), "code" | "projects" | "repos" | "repositories" | "workspaces")
}

fn normalized_name(name: &str) -> String {
    name.to_lowercase().replace(['-', '_'], " ")
}

/// A standalone project heading survives a generated title and incidental
/// visits to other repos. Only consider unambiguous, in-scope Git checkouts.
fn request_folder(scope: &std::path::Path, chat: &Value) -> Option<PathBuf> {
    let first = chat["messages"].as_array()?.iter().find(|m| m["role"] == "user")?;
    let line = first["content"].as_str()?.trim_start().lines().next()?.trim().trim_end_matches(':').trim_end();
    if !(3..=255).contains(&line.len()) || container_name(line) {
        return None;
    }
    let name = normalized_name(line);
    let mut exact = title_folders(scope, line, false)
        .into_iter()
        .filter(|path| path.file_name().is_some_and(|n| normalized_name(&n.to_string_lossy()) == name));
    let dir = exact.next()?.canonicalize().ok()?;
    (exact.next().is_none() && dir.starts_with(scope) && dir.join(".git").exists()).then_some(dir)
}

/// Otherwise use the newest command (preferring one corroborated by the
/// title), then a leading title match. The caller verifies the Git root.
fn chat_folder(scope: &std::path::Path, chat: &Value, title: &str) -> Option<(PathBuf, ProjectSource)> {
    if let Some(dir) = request_folder(scope, chat) {
        return Some((dir, ProjectSource::Request));
    }
    let worked: Vec<PathBuf> = chat_command_cwds(chat)
        .into_iter()
        .filter_map(|c| scope.join(native_path(c).as_ref()).canonicalize().ok())
        .filter(|c| c != scope && c.starts_with(scope) && c.is_dir())
        .collect();
    let named = title_folders(scope, title, true);
    let confirmed = named.iter().find_map(|n| {
        let n = n.canonicalize().ok()?;
        worked.iter().find(|c| c.starts_with(&n)).cloned()
    });
    if let Some(cwd) = confirmed.or_else(|| worked.into_iter().next()) {
        return Some((cwd, ProjectSource::Command));
    }
    let dir = title_folders(scope, title, false).into_iter().next()?;
    (!container_name(dir.file_name()?.to_str()?)).then_some((dir.canonicalize().ok()?, ProjectSource::Title))
}

/// The folder in a command that starts `cd <folder> &&` (or `;`), unquoted.
fn leading_cd(command: &str) -> Option<&str> {
    let rest = command.trim_start().strip_prefix("cd ")?;
    let end = rest.find(['&', ';', '|', '\n']).unwrap_or(rest.len());
    let dir = rest[..end].trim().trim_matches(['"', '\'']);
    (!dir.is_empty() && !dir.starts_with('~') && !dir.starts_with('$') && dir != "-").then_some(dir)
}

/// The folders inside `scope` the chat's title names, longest name first:
/// "nekko agent fix the …" starts with `nekko-agent`. With `anywhere`, a name
/// counts at any word boundary, not only at the start. One directory listing.
fn title_folders(scope: &std::path::Path, title: &str, anywhere: bool) -> Vec<PathBuf> {
    let norm = normalized_name;
    let title = norm(title);
    let names_at = |at: usize, name: &str| {
        let before = title[..at].chars().next_back();
        let after = title[at + name.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    };
    let Ok(entries) = std::fs::read_dir(scope) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .filter(|name| {
            let name = norm(name);
            if anywhere {
                title.match_indices(&name).any(|(at, _)| names_at(at, &name))
            } else {
                title.starts_with(&name) && names_at(0, &name)
            }
        })
        .collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    names.into_iter().map(|name| scope.join(name)).collect()
}

/// Stable IDs describe a repository, not its display name, clone path, or branch.
fn remote_project_key(remote: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let remote = remote.trim();
    let scp;
    let remote = if remote.contains("://") {
        remote
    } else {
        let (host, path) = remote.split_once(':')?;
        if !host.rsplit('@').next()?.contains('.') || path.starts_with('/') {
            return None;
        }
        scp = format!("ssh://{host}/{path}");
        &scp
    };
    let parsed = url::Url::parse(remote).ok()?;
    if !matches!(parsed.scheme(), "https" | "http" | "ssh" | "git") {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let path = parsed.path().trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    if path.len() > 220
        || !path.contains('/')
        || !path.split('/').all(|part| {
            !part.is_empty()
                && !matches!(part, "." | "..")
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return None;
    }
    match (host.as_str(), parsed.port()) {
        ("github.com", None) | ("ssh.github.com", Some(443)) if path.split('/').count() == 2 => {
            Some(format!("repo:github:{}", path.to_ascii_lowercase()))
        }
        ("gitlab.com", None) | ("altssh.gitlab.com", Some(443)) => {
            Some(format!("repo:gitlab:{}", path.to_ascii_lowercase()))
        }
        _ => Some(format!(
            "repo:remote:{:x}",
            Sha256::digest(format!(
                "{host}\n{}\n{path}",
                parsed.port().filter(|p| !matches!(*p, 22 | 80 | 443 | 9418)).map_or(String::new(), |p| p.to_string())
            ))
        )),
    }
}

impl Workspace {
    fn local_project_key(&self, path: &std::path::Path) -> Option<String> {
        use sha2::{Digest, Sha256};
        // A machine-local checkout must not collide with a same-named clone on a
        // different machine. Do not put either the filesystem path or home name on the chat.
        let mut device = self.project_device.lock().unwrap_or_else(|e| e.into_inner());
        if device.is_none() {
            let file = self.machine.join("project-identity");
            let id = std::fs::read_to_string(&file)
                .ok()
                .filter(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
            *device = Some(match id {
                Some(id) => id,
                None => {
                    let mut bytes = [0; 16];
                    getrandom::fill(&mut bytes).ok()?;
                    let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
                    nekko_js::fs::atomic_write(&file, id.as_bytes(), nekko_js::fs::AtomicWrite::PRIVATE).ok()?;
                    id
                }
            });
        }
        let mut hash = Sha256::new();
        hash.update(device.as_ref()?.as_bytes());
        hash.update([0]);
        hash.update(path.as_os_str().as_encoded_bytes());
        Some(format!("local:{:x}", hash.finalize()))
    }
}

async fn checkout_project_key(
    ws: &Arc<Workspace>,
    root: &std::path::Path,
    repo: &Value,
    read_origin: bool,
) -> Option<String> {
    if read_origin && root.join(".git").exists() {
        let origin = nekko_workspace::proc::run(
            "git",
            &["config", "--local", "--get", "remote.origin.url"],
            std::time::Duration::from_secs(2),
            root.to_str(),
            8192,
        )
        .await;
        if origin.ok
            && let Some(key) = remote_project_key(&origin.stdout)
        {
            return Some(key);
        }
    }
    if let Some(host) = match repo["provider"].as_str() {
        Some("github") => Some("github.com"),
        Some("gitlab") => Some("gitlab.com"),
        _ => None,
    } && let Some(name) = repo["fullName"].as_str()
        && let Some(key) = remote_project_key(&format!("https://{host}/{name}"))
    {
        return Some(key);
    }
    let (ws, root) = (ws.clone(), root.to_owned());
    blocking(move || ws.local_project_key(&root.canonicalize().ok()?)).await.ok().flatten()
}

async fn saved_project(ctx: &Ctx, folder: &Value) -> Option<Value> {
    let root = PathBuf::from(folder["path"].as_str()?);
    // Plain folders are for navigation, not a chat project.
    if folder["repo"].is_null() && !root.join(".git").exists() {
        return None;
    }
    let key = checkout_project_key(&active(ctx), &root, &folder["repo"], true).await?;
    let icon = blocking(move || nekko_workspace::icon::cached_project_icon(&root)).await.ok()?;
    Some(
        json!({ "name": folder["name"], "workspaceId": folder["id"], "projectKey": key, "repo": folder["repo"], "nested": false, "icon": icon }),
    )
}

/// A nested checkout a local chat actually used. Only the chat ID crosses the
/// bridge; resolve the recorded path inside its saved primary folder here.
async fn chat_project(ctx: &Ctx, sid: String) -> Option<Value> {
    let meta = session_meta(ctx, &sid).await;
    // Imported/remote rows keep the source computer's identity, never one inferred from a local id.
    if !meta["home"].is_null() {
        return meta.get("chatProject").cloned().filter(|p| !p.is_null());
    }
    let mut found = resolve_chat_project(ctx, &meta, sid.clone()).await;
    if found.is_none()
        && meta["sandbox"].is_null()
        && meta["sandboxRepos"].as_array().is_none_or(|repos| repos.is_empty())
        && let Some(id) = meta["workspaceId"].as_str()
        && let Some(folder) = folders(ctx).await.into_iter().find(|f| f["id"].as_str() == Some(id))
    {
        found = saved_project(ctx, &folder).await;
    }
    // Kept on the chat, so it syncs to the user's other computers and lists
    // can draw it without asking. A small icon only: lists carry every chat.
    let mut kept = found.clone().unwrap_or(Value::Null);
    if kept["icon"]["dataUrl"].as_str().is_some_and(|u| u.len() > KEPT_ICON_MAX) {
        kept["icon"] = Value::Null;
    }
    if meta["chatProject"] != kept && !meta.is_null() {
        let store = ctx.sessions_of(&sid);
        let _ = blocking(move || store.set_chat_project(&sid, &kept)).await;
    }
    found
}

/// The largest icon data URL a chat keeps with it.
const KEPT_ICON_MAX: usize = 24_000;

async fn resolve_nested_checkout(
    ctx: &Ctx,
    meta: &Value,
    sid: String,
    saved: &[Value],
) -> Option<(PathBuf, bool, ProjectSource)> {
    if !meta["sandbox"].is_null()
        || !meta["home"].is_null()
        || meta["sandboxRepos"].as_array().is_some_and(|repos| !repos.is_empty())
    {
        return None;
    }
    let scope = folder_path(saved, meta["workspaceId"].as_str()?)?;
    let store = ctx.sessions_of(&sid);
    let title = meta["title"].as_str().unwrap_or_default().to_string();
    let (scope, cwd, source) = blocking(move || {
        let scope = PathBuf::from(scope).canonicalize().ok()?;
        let chat = store.get_refs(&sid)?;
        // The commands it ran win; failing those, the project its title names.
        let (cwd, source) = chat_folder(&scope, &chat, &title)?;
        (cwd != scope && cwd.starts_with(&scope) && cwd.is_dir()).then_some((scope, cwd, source))
    })
    .await
    .ok()
    .flatten()?;
    let cwd_text = cwd.to_str()?;
    let git = nekko_workspace::proc::run(
        "git",
        &["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
        std::time::Duration::from_secs(2),
        Some(cwd_text),
        8192,
    )
    .await;
    if !git.ok {
        return None;
    }
    let (root, can_read_origin) = blocking(move || {
        let mut lines = git.stdout.lines();
        let checkout = PathBuf::from(lines.next()?).canonicalize().ok()?;
        if checkout == scope || !checkout.starts_with(&scope) || !cwd.starts_with(&checkout) {
            return None;
        }
        // Linked worktrees use the source repo's name and icon when its .git
        // directory is also inside the saved folder. Never follow it outside.
        let common = PathBuf::from(lines.next()?).canonicalize().ok()?;
        let root = common
            .parent()
            .filter(|p| p.starts_with(&scope) && *p != scope)
            .filter(|_| common.file_name().is_some_and(|name| name == ".git"))
            .unwrap_or(&checkout);
        Some((root.to_owned(), common.starts_with(&scope)))
    })
    .await
    .ok()
    .flatten()?;
    Some((root, can_read_origin, source))
}

async fn resolve_chat_project(ctx: &Ctx, meta: &Value, sid: String) -> Option<Value> {
    let saved = folders(ctx).await;
    let (root, can_read_origin, source) = resolve_nested_checkout(ctx, meta, sid, &saved).await?;
    let (folder, icon) = {
        let root = root.clone();
        blocking(move || {
            let folder = saved.into_iter().find(|folder| {
                folder["path"].as_str().and_then(|p| PathBuf::from(p).canonicalize().ok()).as_deref() == Some(&root)
            });
            (folder.unwrap_or(Value::Null), nekko_workspace::icon::cached_project_icon(&root))
        })
        .await
        .ok()?
    };
    let key = checkout_project_key(&active(ctx), &root, &folder["repo"], can_read_origin).await;
    Some(json!({
        "name": root.file_name()?.to_str()?,
        "workspaceId": folder["id"],
        "projectKey": key,
        "repo": folder["repo"],
        "icon": icon,
        "fromTitle": source == ProjectSource::Title,
        "fromRequest": source == ProjectSource::Request,
    }))
}

/// The most chats one `pr:sessionListMany` answers for.
const SESSION_LIST_MANY_MAX: usize = 64;

/// The PR URLs a chat and its sub-agents' chats created, from the summaries
/// the store keeps (no transcript is read or parsed): the chat's own first,
/// then the ones rolled up from its children. Empty for no such chat.
async fn session_pr_urls(ctx: &Ctx, id: &str) -> Vec<String> {
    let store = ctx.sessions_of(id);
    let id = id.to_string();
    let summary = blocking(move || store.summary(&id)).await.ok().flatten();
    summary
        .as_ref()
        .and_then(|v| v.get("prUrls"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|u| u.as_str().map(str::to_string))
        .collect()
}

/// The user's settings.
async fn settings(ctx: &Ctx) -> Value {
    crate::settings::current(ctx).await
}

/// A chat, from the daemon's store or else the host.
async fn session(ctx: &Ctx, id: &str) -> Value {
    let store = ctx.sessions_of(id);
    let id = id.to_string();
    blocking(move || store.get(&id).unwrap_or(Value::Null)).await.unwrap_or(Value::Null)
}

/// The GitHub token for the REST fallback: the GitHub connector's, else the
/// environment's (`githubToken` in pr.ts).
pub fn github_token(settings: &Value) -> Option<String> {
    let connector = settings.get("connectors").and_then(Value::as_array).and_then(|list| {
        list.iter().find(|c| {
            c.get("kind") == Some(&json!("github"))
                && nekko_js::truthy(c.get("connected"))
                && nekko_js::truthy(c.get("token"))
        })
    });
    connector
        .and_then(|c| c.get("token"))
        .map(nekko_js::display)
        .or_else(|| ["GH_TOKEN", "GITHUB_TOKEN"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty())))
}

/// `getSessionWorkspaceIds(session)`: the primary folder, then the supporting ones, once each.
fn session_workspace_ids(session: &Value) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let primary = session.get("workspaceId").filter(|v| nekko_js::truthy(Some(v)));
    let supporting = session.get("supportingWorkspaceIds").and_then(Value::as_array).cloned().unwrap_or_default();
    for v in primary.into_iter().chain(supporting.iter().filter(|v| nekko_js::truthy(Some(v)))) {
        let id = nekko_js::display(v);
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// The folder `getGitStatus` reads for an id: a saved workspace, or for
/// `session:<id>` the chat's first checkout (its worktree when isolated).
/// None when there is nothing to read, including an isolated chat whose
/// worktree is not made yet (the source checkout is not its branch).
async fn git_folder(ctx: &Ctx, id: &str) -> Option<String> {
    let settings = settings(ctx).await;
    let saved = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
    let Some(sid) = id.strip_prefix("session:") else { return folder_path(&saved, id) };
    let s = session_meta(ctx, sid).await;
    if s.is_null() {
        return None;
    }
    let worktrees = s.get("gitWorktrees").and_then(Value::as_object);
    if nekko_js::truthy(s.get("gitIsolation")) && worktrees.is_none_or(|w| w.is_empty()) {
        return None;
    }
    let (wid, path) =
        session_workspace_ids(&s).into_iter().find_map(|wid| folder_path(&saved, &wid).map(|p| (wid, p)))?;
    if s.get("gitIsolation") == Some(&json!(false)) {
        return Some(path);
    }
    Some(
        worktrees
            .and_then(|w| w.get(&wid))
            .and_then(|w| w.get("path"))
            .filter(|p| !p.is_null())
            .map(nekko_js::display)
            .unwrap_or(path),
    )
}

/// The folder a scoped file call (`files:*`, IO-33 FA-1) works in, from
/// `{ sessionId }` (the chat's checkout: its worktree when it is isolated and
/// the worktree exists, else its project folder), `{ sessionId, workspaceId }`
/// (one of that chat's folders) or `{ workspaceId }` (a saved folder). The
/// caller never names a path: it is looked up here.
pub(crate) async fn scoped_root(ctx: &Ctx, root: Option<&Value>) -> Result<PathBuf, String> {
    let bad = || "bad-request: the root is { sessionId } or { workspaceId }".to_string();
    let obj = root.and_then(Value::as_object).ok_or_else(bad)?;
    let field = |k: &str| obj.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    let (sid, wid) = (field("sessionId"), field("workspaceId"));
    let saved = folders(ctx).await;
    let Some(sid) = sid else {
        let wid = wid.ok_or_else(bad)?;
        return folder_path(&saved, &wid).map(PathBuf::from).ok_or_else(|| "not-found: no such folder".to_string());
    };
    let s = session(ctx, &sid).await;
    if s.is_null() {
        return Err("not-found: no such chat".into());
    }
    let ids = session_workspace_ids(&s);
    let wid = match wid {
        Some(w) if ids.contains(&w) => w,
        Some(_) => return Err("not-found: that folder is not this chat's".into()),
        None => ids
            .iter()
            .find(|w| folder_path(&saved, w).is_some())
            .cloned()
            .ok_or_else(|| "no-folder: this chat has no folder".to_string())?,
    };
    if s.get("gitIsolation") != Some(&json!(false))
        && let Some(p) = s.get("gitWorktrees").and_then(|w| w.get(&wid)).and_then(|w| w.get("path"))
        && let Some(p) = p.as_str().filter(|p| std::path::Path::new(p).is_dir())
    {
        return Ok(PathBuf::from(p));
    }
    folder_path(&saved, &wid).map(PathBuf::from).ok_or_else(|| "no-folder: this chat has no folder".to_string())
}

/// `files:*`: resolve the root, then run the call on its scope off the async threads.
async fn scoped(ctx: &Ctx, channel: &str, args: Vec<Value>) -> Result<Value, String> {
    let root = scoped_root(ctx, arg(&args, 0)).await?;
    let listed = if channel == "files:search" { scoped::git_files(&root).await } else { None };
    let channel = channel.to_string();
    blocking(move || {
        let scope = scoped::Scope::new(&root)?;
        let opt = |k: &str| arg(&args, 2).and_then(|o| o.get(k));
        match channel.as_str() {
            "files:list" => scope.list(&text(&args, 1)),
            "files:search" => {
                let limit = arg(&args, 2).and_then(Value::as_u64).map(|n| n as usize);
                Ok(scope.search(&text(&args, 1), limit, listed))
            }
            "files:read" if opt("copy").and_then(Value::as_bool) == Some(true) => scope.read_copy(&text(&args, 1)),
            "files:read" => scope.read(&text(&args, 1), opt("maxBytes").and_then(Value::as_u64).map(|n| n as usize)),
            "files:write" => {
                let Some(Value::String(content)) = arg(&args, 2) else {
                    return Err("bad-request: content must be text".into());
                };
                let expect = arg(&args, 3).and_then(|o| o.get("expectHash")).and_then(Value::as_str);
                scope.write(&text(&args, 1), content, expect)
            }
            _ => Err(format!("unknown channel {channel}")),
        }
    })
    .await?
}

fn folder_path(folders: &[Value], id: &str) -> Option<String> {
    folders
        .iter()
        .find(|w| w.get("id").and_then(Value::as_str) == Some(id))
        .and_then(|w| w.get("path").and_then(Value::as_str))
        .map(str::to_string)
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let board = route_inner(ctx, channel, args).await?;
    // Every design call answers with the board; the project's index of it
    // (`nekko-designs/README.md`) follows, for agents that read files only.
    if channel.starts_with("design:") && board.get("pages").is_some() {
        let id = args.first().map(nekko_js::display).unwrap_or_default();
        if let Some(folder) = folder_path(&folders(ctx).await, &id) {
            let shown = board.clone();
            // The index is a courtesy: a folder that cannot be written never fails the call.
            let _ = blocking(move || design::write_index(&folder, &shown)).await;
        }
    }
    Ok(board)
}

// A reply may display many screenshots at once. Bound concurrent decodes on the host.
static IMAGE_THUMBNAILS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn route_inner(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let ws = &active(ctx);
    let args = args.to_vec();
    match channel {
        "file:read" if arg(&args, 1).and_then(|o| o.get("copy")).and_then(Value::as_bool) == Some(true) => {
            let data = ws.scope.dir().to_path_buf();
            blocking(move || files::read_file_copy(&crate::kept_files::or_kept(&data, text(&args, 0)))).await?
        }
        // A card in a chat shows what the reply showed. Anything else is told the file is gone, so the
        // file pane looks for where it went (`repo:locate`) before it opens a copy.
        "file:read" if arg(&args, 1).and_then(|o| o.get("kept")).and_then(Value::as_bool) == Some(true) => {
            let data = ws.scope.dir().to_path_buf();
            blocking(move || files::read_file(&crate::kept_files::or_kept(&data, text(&args, 0)))).await?
        }
        "file:read" => blocking(move || files::read_file(&text(&args, 0))).await?,
        "file:imageThumbnails" => {
            // The same local-only decode and semaphore as the single-image route.
            // Four chat cards can already mean 2 MB of high-resolution stills.
            let paths = args.first().and_then(Value::as_array).filter(|a| a.len() <= 4).ok_or("Invalid image batch")?;
            let paths = paths.clone();
            let data = ws.scope.dir().to_path_buf();
            let _permit = IMAGE_THUMBNAILS.acquire().await.map_err(|e| e.to_string())?;
            blocking(move || {
                Value::Array(
                    paths
                        .into_iter()
                        .map(|item| {
                            crate::kept_files::thumbnail(
                                &data,
                                item["path"].as_str().unwrap_or_default(),
                                item["chat"].as_str().unwrap_or_default(),
                            )
                            .unwrap_or(Value::Null)
                        })
                        .collect(),
                )
            })
            .await
        }
        "file:imageThumbnail" => {
            let _permit = IMAGE_THUMBNAILS.acquire().await.map_err(|e| e.to_string())?;
            let data = ws.scope.dir().to_path_buf();
            blocking(move || files::read_image_thumbnail(&crate::kept_files::or_kept(&data, text(&args, 0)))).await?
        }
        // The next part of a recording a reply links, or of its kept copy.
        "file:videoPart" => {
            let data = ws.scope.dir().to_path_buf();
            let from = arg(&args, 1).and_then(Value::as_u64).unwrap_or(0);
            let path = text(&args, 0);
            // Before the disk is asked anything: looking for the kept copy of a network path would reach that share.
            if !files::names_local_video(&path) {
                return Ok(json!({ "state": "unsupported" }));
            }
            blocking(move || files::read_video_part(&crate::kept_files::or_kept(&data, path), from)).await?
        }
        "file:write" => {
            blocking(move || files::write_file(&text(&args, 0), arg(&args, 1).unwrap_or(&Value::Null))).await??;
            Ok(Value::Null)
        }
        "dir:list" => blocking(move || files::list_dir(&text(&args, 0))).await?,
        "repo:locate" => {
            let cache = ws.scope.join(nekko_workspace::locate::CACHE_FOLDER);
            let asked = arg(&args, 0).cloned().unwrap_or(Value::Null);
            let found = ws.locator.locate(&cache, &asked).await;
            if found.as_ref().is_ok_and(|f| f.get("found") == Some(&Value::Bool(true))) {
                return found;
            }
            // Nowhere on disk or in git: the copy kept when the reply showed it.
            let data = ws.scope.dir().to_path_buf();
            let path = asked.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
            match blocking(move || crate::kept_files::find(&data, &path)).await? {
                Some(copy) => Ok(json!({
                    "found": true, "source": "kept", "path": copy.to_string_lossy().replace('\\', "/"),
                    "label": "The copy kept with the chat, the original is gone", "readOnly": true,
                })),
                None => found,
            }
        }
        "files:list" | "files:search" | "files:read" | "files:write" => scoped(ctx, channel, args).await,
        "workspace:indexStatus" => Ok(ws.index.status(&text(&args, 0))),
        "workspace:files" => {
            let list = ws.index.files(&text(&args, 0));
            blocking(move || Value::Array(list.iter().map(|f| f.to_json()).collect())).await
        }
        "workspace:index" => {
            let id = text(&args, 0);
            let Some(root) = folder_path(&folders(ctx).await, &id) else {
                return Err("Workspace not found".into());
            };
            index_now(ws.index.clone(), ctx.hub.clone(), id, root).await
        }
        "workspace:search" => {
            let id = text(&args, 0);
            if folder_path(&folders(ctx).await, &id).is_none() {
                return Ok(json!([]));
            }
            // `query.toLowerCase()` on anything else throws in the host.
            let Some(Value::String(query)) = arg(&args, 1).cloned() else {
                return Err("query.toLowerCase is not a function".into());
            };
            let index = ws.index.clone();
            blocking(move || Value::Array(index.search(&id, &query))).await
        }
        "workspace:snippets" => {
            let ids: Vec<String> = arg(&args, 0)
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_str().unwrap_or_default().to_string()).collect())
                .unwrap_or_default();
            Ok(Value::Array(index_snippets(ctx, &ids, &text(&args, 1)).await))
        }
        "workspace:gitStatus" => {
            let id = text(&args, 0);
            let folder = git_folder(ctx, &id).await;
            Ok(ws.git.status(&id, folder.as_deref(), nekko_js::truthy(arg(&args, 1))).await)
        }
        "workspace:icon" => {
            let Some(root) = folder_path(&folders(ctx).await, &text(&args, 0)) else { return Ok(Value::Null) };
            blocking(move || nekko_workspace::icon::cached_project_icon(std::path::Path::new(&root))).await
        }
        "workspace:projectKey" => {
            let id = text(&args, 0);
            let Some(folder) = folders(ctx).await.into_iter().find(|f| f["id"].as_str() == Some(&id)) else {
                return Ok(Value::Null);
            };
            let Some(path) = folder["path"].as_str() else { return Ok(Value::Null) };
            Ok(json!(checkout_project_key(&active(ctx), std::path::Path::new(path), &folder["repo"], true).await))
        }
        "workspace:chatProject" => Ok(chat_project(ctx, text(&args, 0)).await.unwrap_or(Value::Null)),
        "workspace:previewProjectIconPublish" | "workspace:publishProjectIcon" => {
            project_icon_publish::route(ctx, channel == "workspace:publishProjectIcon", &args).await
        }
        "pr:sessionList" => {
            let id = text(&args, 0);
            let urls = session_pr_urls(ctx, &id).await;
            let token = github_token(&settings(ctx).await);
            Ok(Value::Array(
                ws.prs.session_prs(&urls, token.as_deref(), arg(&args, 1) == Some(&Value::Bool(true))).await,
            ))
        }
        // `pr:sessionListMany(ids, force?)`: `pr:sessionList` for several chats in one call,
        // `{ [id]: PrInfo[] }`, so a board of cards is one request, not one per card.
        "pr:sessionListMany" => {
            let ids: Vec<String> = arg(&args, 0)
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).take(SESSION_LIST_MANY_MAX).collect())
                .unwrap_or_default();
            let force = arg(&args, 1) == Some(&Value::Bool(true));
            let token = github_token(&settings(ctx).await);
            let reads = ids.into_iter().map(|id| {
                let token = token.clone();
                async move {
                    let urls = session_pr_urls(ctx, &id).await;
                    let prs = ws.prs.session_prs(&urls, token.as_deref(), force).await;
                    (id, Value::Array(prs))
                }
            });
            Ok(Value::Object(futures_util::future::join_all(reads).await.into_iter().collect()))
        }
        "pr:diff" => {
            let token = github_token(&settings(ctx).await);
            Ok(ws.prs.diff(&text(&args, 0), token.as_deref()).await)
        }
        "pr:action" => {
            let token = github_token(&settings(ctx).await);
            let out = ws.prs.action(&text(&args, 0), &text(&args, 1), token.as_deref()).await;
            match out.get("error").and_then(Value::as_str) {
                Some(e) => Err(e.to_string()),
                None => Ok(out),
            }
        }
        "pr:info" => {
            let token = github_token(&settings(ctx).await);
            Ok(ws.prs.cached_info(&text(&args, 0), token.as_deref(), false).await)
        }
        "pr:checks" => {
            let token = github_token(&settings(ctx).await);
            ws.prs.checks(&text(&args, 0), token.as_deref()).await
        }
        c if c.starts_with("git:") || c == "pr:create" => git_route(ctx, c, &args).await,
        "workspace:list" => Ok(settings(ctx).await.get("workspaces").cloned().unwrap_or(json!([]))),
        "workspace:addByPath" => add_folder(ctx, arg(&args, 0)).await,
        "workspace:remove" => remove_folder(ctx, &text(&args, 0)).await,
        "skills:installed" | "skills:targets" | "skill:install" | "skill:uninstall" | "skills:external"
        | "skills:runnable" | "workflow:skillDefs" => {
            let dir = ws.profile_dir();
            let roots: Vec<String> = if matches!(channel, "skills:external" | "skills:runnable" | "workflow:skillDefs")
            {
                folders(ctx).await.iter().filter_map(|w| w.get("path").map(nekko_js::display)).collect()
            } else {
                Vec::new()
            };
            let name = channel.to_string();
            // A Marketplace skill in Nekko Agent is a plugin too (#5462): windows that list plugins follow.
            let skill = matches!(channel, "skill:install" | "skill:uninstall").then(|| text(&args, 0));
            let out = blocking(move || skills_route(&dir, &name, &args, &roots)).await?;
            if let (Some(id), Ok(_)) = (skill, &out) {
                ctx.hub.publish(crate::plugins::CHANGED, json!({ "id": id }), false);
            }
            out
        }
        "bench:results" => {
            let refresh = nekko_js::truthy(arg(&args, 0));
            let mut feed = ws.benchmarks.feed(ws.scope.dir(), refresh).await;
            // Determine this machine's hardware class from the first GPU.
            let gpu_name = ctx
                .machine
                .gpu_stats()
                .await
                .and_then(|s| s.devices.into_iter().next())
                .map(|d| d.name)
                .unwrap_or_default();
            let hardware_class = nekko_workspace::benchmarks::hardware_class_of(&gpu_name);
            // Each measured GPU, scaled to this one by memory bandwidth (`speedScale`).
            let measured: Vec<(String, Option<f64>)> = feed["results"]
                .as_array()
                .map(|rows| {
                    let mut seen = std::collections::BTreeSet::new();
                    rows.iter()
                        .filter_map(|r| {
                            let name = r["hardware"]["gpu"].as_str()?.to_string();
                            seen.insert(name.clone()).then(|| (name, r["hardware"]["vramGb"].as_f64()))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let profile = ctx.machine.profile(false).await;
            let scales = nekko_machine::recommend::speed_scales(&profile, &ctx.machine.feed(), &measured);
            let room = nekko_machine::recommend::gpu_room(&profile, &ctx.machine.feed());
            if let Some(obj) = feed.as_object_mut() {
                obj.insert("hardwareClass".into(), serde_json::json!(hardware_class));
                obj.insert("speedScale".into(), serde_json::json!(scales));
                if let Some(room) = room {
                    obj.insert("gpuRoomBytes".into(), serde_json::json!(room));
                }
            }
            Ok(feed)
        }
        "spec:path" | "spec:readDocs" | "spec:setMethodology" | "spec:toggleTask" => {
            let sid = text(&args, 0);
            let (session, settings) = (session(ctx, &sid).await, settings(ctx).await);
            let store = ctx.sessions_of(&sid);
            let channel = channel.to_string();
            blocking(move || {
                let wid = |i: usize| arg(&args, i).and_then(Value::as_str).map(str::to_string);
                match channel.as_str() {
                    "spec:path" => spec::spec_path(&sid, &session, &settings),
                    "spec:readDocs" => spec::read_docs(&sid, &session, &settings, wid(1).as_deref()),
                    "spec:toggleTask" => spec::toggle_task(
                        &sid,
                        &session,
                        &settings,
                        arg(&args, 1).unwrap_or(&Value::Null),
                        wid(2).as_deref(),
                    ),
                    _ => {
                        spec::assert_host(&sid, &session, "Host spec access")?;
                        if !session.is_null() {
                            store.set_spec_methodology(&sid, &spec::methodology_id(arg(&args, 1)))?;
                        }
                        Ok(Value::Null)
                    }
                }
            })
            .await?
        }
        "spec:build" | "spec:buildDoc" => build_spec(ctx, args).await,
        "design:addPage" => {
            let dir = ws.profile_dir();
            let folder = folder_path(&folders(ctx).await, &arg(&args, 0).map(nekko_js::display).unwrap_or_default());
            blocking(move || design::add_page(&dir, arg(&args, 0), arg(&args, 1), arg(&args, 2), folder.as_deref()))
                .await?
        }
        "design:generate" => generate_design(ctx, ws.profile_dir(), args).await,
        // The board follows the project's designs folder; a folder that cannot
        // be read still opens the board as it was saved.
        "design:get" => {
            let dir = ws.profile_dir();
            let folder = folder_path(&folders(ctx).await, &arg(&args, 0).map(nekko_js::display).unwrap_or_default());
            blocking(move || {
                design::follow_folder(&dir, arg(&args, 0), folder.as_deref())
                    .unwrap_or_else(|_| design::get(&dir, arg(&args, 0)))
            })
            .await
        }
        _ => data_route(ws.profile_dir(), channel, args).await,
    }
}

async fn data_route(dir: PathBuf, channel: &str, args: Vec<Value>) -> Result<Value, String> {
    let channel = channel.to_string();
    blocking(move || match channel.as_str() {
        "memory:list" => Ok(Value::Array(memory::list(&dir, arg(&args, 0), arg(&args, 1)))),
        "memory:save" => memory::save(&dir, arg(&args, 0).unwrap_or(&Value::Null)).map(Value::Array),
        "memory:delete" => memory::delete(&dir, arg(&args, 0)).map(|()| Value::Null),
        "comments:list" => Ok(comments::list(&dir, arg(&args, 0))),
        "comment:add" => comments::add(&dir, arg(&args, 0), arg(&args, 1), arg(&args, 2), arg(&args, 3)),
        "comment:resolve" => comments::resolve(&dir, arg(&args, 0), arg(&args, 1)),
        "design:updatePage" => {
            design::update_page(&dir, arg(&args, 0), arg(&args, 1), arg(&args, 2).unwrap_or(&Value::Null))
        }
        "design:removePage" => design::remove_page(&dir, arg(&args, 0), arg(&args, 1)),
        "design:addNote" => design::add_note(&dir, arg(&args, 0), arg(&args, 1), arg(&args, 2)),
        "design:resolveNote" => design::resolve_note(&dir, arg(&args, 0), arg(&args, 1), arg(&args, 2)),
        other => Err(format!("{other} is not a workspace channel")),
    })
    .await?
}

/// The chat's index snippets (`collectIndexSnippets` in chat.ts): what
/// `workspace:snippets` answers, and what a daemon-side admission calls.
/// Each is `{ relPath, path, body }`, the TS `ContextSnippet` shape.
pub async fn index_snippets(ctx: &Ctx, workspace_ids: &[String], text: &str) -> Vec<Value> {
    let saved = if workspace_ids.is_empty() { Vec::new() } else { folders(ctx).await };
    let found: Vec<(String, bool)> =
        workspace_ids.iter().map(|id| (id.clone(), folder_path(&saved, id).is_some())).collect();
    let (index, query) = (active(ctx).index.clone(), text.to_string());
    blocking(move || index.snippets(&found, &query)).await.unwrap_or_default()
}

/// `addWorkspaceByPath(path)`: a folder already saved (by `folderPathKey`)
/// is reused; a new one is saved through the settings and indexed shortly
/// after. Returns the list as the host did (its own copy, not the saved one).
pub async fn add_folder(ctx: &Ctx, path: Option<&Value>) -> Result<Value, String> {
    add_folder_with(ctx, path, None).await
}

/// `add_folder`, tagging the saved folder with `repo` (the git repository it
/// was cloned from, #2404). A folder already saved gets the tag too.
pub async fn add_folder_with(ctx: &Ctx, path: Option<&Value>, repo: Option<Value>) -> Result<Value, String> {
    let Some(Value::String(path)) = path else {
        return Err("The \"path\" argument must be of type string.".into());
    };
    let current = folders(ctx).await;
    let key = nekko_settings::folder_path_key(path);
    let shown = |w: &Value| w.get("path").map(nekko_js::display).unwrap_or_default();
    if let Some(i) = current.iter().position(|w| nekko_settings::folder_path_key(&shown(w)) == key) {
        let Some(repo) = repo.filter(|r| current[i].get("repo") != Some(r)) else {
            return Ok(Value::Array(current));
        };
        let mut workspaces = current;
        workspaces[i]["repo"] = repo;
        let saved = crate::settings::update(ctx, json!({ "workspaces": workspaces })).await?;
        return Ok(saved.get("workspaces").cloned().unwrap_or(json!([])));
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    // Two folders added in the same millisecond must not share an id.
    let stamp = format!("ws_{}", base36(now));
    let taken = |id: &str| current.iter().any(|w| w.get("id").and_then(Value::as_str) == Some(id));
    let mut id = stamp.clone();
    let mut n = 1;
    while taken(&id) {
        id = format!("{stamp}_{n}");
        n += 1;
    }
    let mut folder =
        json!({ "id": id, "name": nekko_tools::path::native::basename(path), "path": path, "addedAt": now });
    if let Some(repo) = repo {
        folder["repo"] = repo;
    }
    let mut workspaces = current;
    workspaces.push(folder);
    crate::settings::update(ctx, json!({ "workspaces": workspaces })).await?;
    let (index, hub, root) = (active(ctx).index.clone(), ctx.hub.clone(), path.clone());
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let _ = index_now(index, hub, id, root).await;
    });
    Ok(Value::Array(workspaces))
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// The chats this daemon is running right now.
fn busy_chats(ctx: &Ctx) -> Vec<String> {
    ctx.turns.running_sessions()
}

/// `removeWorkspace(id)`: revoke saved access only, never touching the
/// folder. Refused while a chat using it runs; chats using it lose it.
async fn remove_folder(ctx: &Ctx, id: &str) -> Result<Value, String> {
    // The folder is the active profile's (Settings lists that profile's), and so are the chats using it.
    let store = ctx.active_sessions();
    let wid = id.to_string();
    let affected: Vec<String> = blocking({
        let store = store.clone();
        move || {
            // Only chats whose file mentions the folder's id can use it: the rest
            // are searched as bytes and never parsed. Parsing every transcript
            // took minutes on a large store, long enough that the CLI looked
            // hung and a caller that gave up left the folder in place (#3804).
            store
                .list_containing(&wid)
                .into_iter()
                .filter(|s| {
                    s.get("workspaceId").and_then(Value::as_str) == Some(wid.as_str())
                        || s.get("supportingWorkspaceIds")
                            .and_then(Value::as_array)
                            .is_some_and(|a| a.iter().any(|w| w.as_str() == Some(wid.as_str())))
                })
                .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
                .collect()
        }
    })
    .await?;
    if !affected.is_empty() {
        let busy = busy_chats(ctx);
        if affected.iter().any(|s| busy.contains(s)) {
            return Err("Wait for chats using this folder to finish before revoking access.".into());
        }
    }
    let wid = id.to_string();
    blocking(move || {
        for sid in &affected {
            store.revoke_workspace(sid, &wid)?;
        }
        Ok::<(), String>(())
    })
    .await??;
    let kept: Vec<Value> =
        folders(ctx).await.into_iter().filter(|w| w.get("id").and_then(Value::as_str) != Some(id)).collect();
    let saved = crate::settings::update(ctx, json!({ "workspaces": kept })).await?;
    active(ctx).index.forget(id);
    Ok(saved.get("workspaces").cloned().unwrap_or(json!([])))
}

/// The skills channels, on the data directory and the user's home.
fn skills_route(dir: &std::path::Path, channel: &str, args: &[Value], roots: &[String]) -> Result<Value, String> {
    let home = nekko_js::home_dir_string();
    match channel {
        "skills:installed" => {
            skills::migrate_catalog_installs(dir)?;
            crate::plugins::move_skills(dir);
            Ok(Value::Array(skills::list_installed(dir)))
        }
        "skills:targets" => Ok(skills::targets(&home)),
        "skill:install" => {
            // The plugins' lock first, as `plugins:remove` takes them.
            let _plugins = crate::plugins::LOCK.lock().unwrap_or_else(|e| e.into_inner());
            skills::install(dir, &home, arg(args, 0).unwrap_or(&Value::Null), arg(args, 1), arg(args, 2))
        }
        "skill:uninstall" => {
            let _plugins = crate::plugins::LOCK.lock().unwrap_or_else(|e| e.into_inner());
            skills::uninstall(dir, arg(args, 0).unwrap_or(&Value::Null), arg(args, 1)).map(Value::Array)
        }
        "skills:external" => Ok(Value::Array(skills::external_skills(dir, &home, roots))),
        "skills:runnable" => Ok(Value::Array(skills::runnable_skills(dir, &home, roots))),
        "workflow:skillDefs" => Ok(Value::Array(skills::resolve_skill_defs(dir, &home, roots))),
        other => Err(format!("{other} is not a skills channel")),
    }
}

/// `buildSpecDoc(sessionId, docId, workspaceId)` (and `buildSpec`, its
/// first-doc form): the prompt here, the chat's provider (signed in) from the
/// host, the model call on the Rust providers, then the file written.
async fn build_spec(ctx: &Ctx, args: Vec<Value>) -> Result<Value, String> {
    let sid = text(&args, 0);
    // The chat's profile's settings and providers: the spec is the chat's.
    let (session, settings) = (session(ctx, &sid).await, crate::settings::of_chat(ctx, &sid).await);
    let plan = {
        let (sid, session, settings, args) = (sid.clone(), session.clone(), settings.clone(), args.clone());
        blocking(move || {
            let wid = arg(&args, 2).and_then(Value::as_str).map(str::to_string);
            spec::build_plan(&sid, &session, &settings, arg(&args, 1), wid.as_deref())
        })
        .await??
    };
    let plan = match plan {
        Ok(plan) => plan,
        Err(refusal) => return Ok(refusal),
    };
    let resolved = match resolved_provider(ctx, Some(&sid), plan.provider_id.as_str().unwrap_or_default()).await {
        Ok(v) => v,
        Err(e) => return Ok(json!({ "ok": false, "message": e })),
    };
    let request = json!({
        "model": plan.model,
        "system": plan.system,
        "messages": [{ "id": "spec", "role": "user", "content": plan.prompt, "createdAt": nekko_workspace_now() }],
        "temperature": 0.3,
        "promptCaching": true,
    });
    let spec_call = json!({ "provider": resolved.get("provider").cloned().unwrap_or(Value::Null), "request": request, "timeoutMs": DESIGN_TIMEOUT_MS });
    let raw = match crate::sideband::complete(&spec_call).await {
        Ok(reply) => reply.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
        Err(e) => return Ok(json!({ "ok": false, "message": e })),
    };
    blocking(move || spec::land(&sid, &session, &plan, &raw)).await?
}

/// The `git:*` calls and `pr:create`, in the folder `git_folder` finds for
/// the first argument (a saved workspace id, or `session:<chat id>` for the
/// chat's checkout). A change drops the folder's cached `workspace:gitStatus`.
async fn git_route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let id = text(args, 0);
    let Some(dir) = git_folder(ctx, &id).await.filter(|p| !p.is_empty()) else {
        return Err("This workspace has no folder to run git in.".into());
    };
    let ops = &active(ctx).ops;
    let paths = || -> Result<Vec<String>, String> {
        let list = arg(args, 1).and_then(Value::as_array).ok_or("Pass the paths as a list.")?;
        list.iter()
            .map(|p| p.as_str().map(str::to_string).ok_or_else(|| "Every path must be text.".to_string()))
            .collect()
    };
    let out = match channel {
        "git:diff" => ops.diff(&dir, &DiffOpts::from_json(arg(args, 1))?).await,
        "git:log" => ops.log(&dir, &LogOpts::from_json(arg(args, 1))?).await,
        "git:show" => ops.show(&dir, &text(args, 1)).await,
        "git:branches" => ops.branches(&dir).await,
        "git:compare" => ops.compare(&dir, &text(args, 1), &text(args, 2)).await,
        "git:stage" => ops.stage(&dir, &paths()?).await,
        "git:unstage" => ops.unstage(&dir, &paths()?).await,
        "git:commit" => ops.commit(&dir, arg(args, 1)).await,
        "git:commitMessage" => commit_message(ctx, &dir).await,
        "git:push" => ops.push(&dir, arg(args, 1)).await,
        "git:switch" => ops.switch(&dir, &text(args, 1), arg(args, 2)).await,
        "git:mergeAbort" => ops.merge_abort(&dir).await,
        "pr:create" => create_pr(ctx, &dir, arg(args, 1)).await,
        other => return Err(format!("Unknown git call: {other}")),
    };
    if matches!(
        channel,
        "git:stage" | "git:unstage" | "git:commit" | "git:push" | "git:switch" | "git:mergeAbort" | "pr:create"
    ) {
        active(ctx).git.invalidate(&dir);
        // Cards showing this folder's git state read it again now instead of at their next poll.
        ctx.hub.publish("git:changed", json!({ "path": dir }), false);
    }
    out
}

/// `git:commitMessage`: a commit message for what is staged, written by the
/// default provider and model from the file list and the (capped) diff.
async fn commit_message(ctx: &Ctx, dir: &str) -> Result<Value, String> {
    let (stat, patch, cut) = active(ctx).ops.staged_for_message(dir).await?;
    let chosen = design_provider(ctx).await?;
    let provider = chosen.get("provider").cloned().unwrap_or(Value::Null);
    let model = chosen.get("model").cloned().unwrap_or(Value::Null);
    let content = gitops::commit_message_prompt(&stat, &patch, cut);
    let request = json!({
        "provider": provider,
        "request": {
            "model": model,
            "messages": [{ "id": "commit-message", "role": "user", "createdAt": nekko_workspace_now(), "content": content }],
            "temperature": 0.2,
            "maxOutputTokens": 400,
            "think": false,
            "promptCaching": true,
        },
        "timeoutMs": 60_000,
        "usageOnFailure": true,
    });
    let out = crate::sideband::complete(&request).await.map_err(|e| format!("Writing the message failed: {e}"))?;
    if let Some(usage) = out.get("usage").and_then(Value::as_array).filter(|u| !u.is_empty()) {
        let who = json!({ "id": provider.get("id"), "kind": provider.get("kind"), "auth": provider.get("auth") });
        ctx.active_accounts().side_usage(&who, Some(&model), "", usage);
    }
    if let Some(e) = out.get("error") {
        return Err(format!("Writing the message failed: {}", nekko_js::display(e)));
    }
    let message = gitops::clean_commit_message(out.get("text").and_then(Value::as_str).unwrap_or_default());
    if message.is_empty() {
        return Err("The model wrote no message. Try again, or write one.".into());
    }
    Ok(json!({ "message": message, "inputTruncated": cut }))
}

/// `pr:create`: a PR from the folder's current branch, which must be pushed.
async fn create_pr(ctx: &Ctx, dir: &str, opts: Option<&Value>) -> Result<Value, String> {
    let get = |k: &str| opts.and_then(|o| o.get(k));
    let title = get("title").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    if title.is_empty() {
        return Err("Give the PR a title.".into());
    }
    if title.chars().count() > 256 {
        return Err("The PR title is too long (at most 256 characters).".into());
    }
    let body = get("body").and_then(Value::as_str).unwrap_or_default().to_string();
    if body.len() > 60_000 {
        return Err("The PR description is too long.".into());
    }
    let base = get("base").and_then(Value::as_str).filter(|b| !b.is_empty()).map(gitops::safe_ref).transpose()?;
    let draft = nekko_js::truthy(get("draft"));
    let ops = &active(ctx).ops;
    let Some(branch) = ops.current_branch(dir).await? else {
        return Ok(json!({ "ok": false, "message": "Not on a branch (detached HEAD). Switch to a branch first." }));
    };
    let slug = match ops.push_remote(dir, &branch).await {
        Some(remote) => ops.github_slug(dir, &remote).await,
        None => None,
    };
    let token = github_token(&settings(ctx).await);
    let prs = &active(ctx).prs;
    Ok(prs.create(dir, &branch, slug.as_deref(), &title, &body, base.as_deref(), draft, token.as_deref()).await)
}

/// `fetchPrInfo(url)`: one PR's live state, read now (gh, else the REST API
/// with the GitHub token of chat `chat`'s profile, else the active one's),
/// `null` when it cannot be read. For agent watches.
pub async fn pr_info(ctx: &Ctx, url: &str, chat: Option<&str>) -> Value {
    let token = github_token(&crate::settings::of_chat_or_active(ctx, chat).await);
    let workspace = match chat.filter(|c| !c.is_empty()) {
        Some(chat) => ctx.profiles.stores_of(chat).workspace.clone(),
        None => active(ctx),
    };
    workspace.prs.fetch_info(url, token.as_deref()).await
}

/// `resolvedProvider(providerId)`: a saved provider, signed in (a subscription
/// token refreshed) and ready for the Rust providers, with the prompt-caching
/// setting. What a spec doc is built with: chat `chat`'s profile's, else the
/// active profile's.
async fn resolved_provider(ctx: &Ctx, chat: Option<&str>, provider_id: &str) -> Result<Value, String> {
    let settings = crate::settings::of_chat_or_active(ctx, chat).await;
    let known = settings
        .get("providers")
        .and_then(Value::as_array)
        .is_some_and(|ps| ps.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(provider_id)));
    if !known {
        return Err("Pick a provider and model, then chat first.".into());
    }
    let provider = crate::providers::resolve_provider_in(ctx, chat, provider_id).await?;
    Ok(json!({
        "provider": crate::admission::host_provider_config(ctx, &provider),
    }))
}

/// `designProvider()`: the default provider (resolved) and model a design is generated with.
async fn design_provider(ctx: &Ctx) -> Result<Value, String> {
    let settings = settings(ctx).await;
    let missing = || "Set a default provider and model in Models first.".to_string();
    let id = settings.get("defaultProviderId").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or_else(missing)?;
    let model = settings.get("defaultModelId").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or_else(missing)?;
    let known = settings
        .get("providers")
        .and_then(Value::as_array)
        .is_some_and(|ps| ps.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(id)));
    if !known {
        return Err(missing());
    }
    let mut out = resolved_provider(ctx, None, id).await?;
    out["model"] = json!(model);
    Ok(out)
}

/// `generateDesign(workspaceId, input)`: the checks and the prompt here, the
/// default provider (signed in) from the host, the model call on the Rust
/// providers, then the prototype file and the concept card.
async fn generate_design(ctx: &Ctx, dir: PathBuf, args: Vec<Value>) -> Result<Value, String> {
    let workspace = arg(&args, 0).cloned();
    let input = arg(&args, 1).cloned().unwrap_or(Value::Null);
    let plan = {
        let (dir, workspace, input) = (dir.clone(), workspace.clone(), input.clone());
        blocking(move || design::plan(&dir, workspace.as_ref(), &input)).await??
    };
    let chosen = design_provider(ctx).await?;
    let mut message =
        json!({ "id": "design", "role": "user", "content": plan.ask, "createdAt": nekko_workspace_now() });
    if let Some(images) = &plan.images {
        message["images"] = json!(images);
    }
    let spec = json!({
        "provider": chosen.get("provider").cloned().unwrap_or(Value::Null),
        "request": {
            "model": chosen.get("model").cloned().unwrap_or(Value::Null),
            "system": design::DESIGN_SYSTEM,
            "messages": [message],
            "temperature": 0.6,
            "promptCaching": true,
        },
        "timeoutMs": DESIGN_TIMEOUT_MS,
    });
    let reply = crate::sideband::complete(&spec).await.map_err(|e| format!("Design generation failed: {e}"))?;
    let raw = reply.get("text").and_then(Value::as_str).unwrap_or_default().to_string();
    let folder = folder_path(&folders(ctx).await, &workspace.as_ref().map(nekko_js::display).unwrap_or_default());
    blocking(move || design::land(&dir, workspace.as_ref(), &input, &plan, &raw, folder.as_deref())).await?
}

fn nekko_workspace_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Index a folder off the async threads, telling the UI as it goes.
pub async fn index_now(index: Arc<Index>, hub: Hub, id: String, root: String) -> Result<Value, String> {
    blocking(move || index.index(&id, &root, &|status| hub.publish("index:progress", status.clone(), false))).await
}

#[cfg(test)]
mod tests {
    use nekko_workspace::scoped::secret_path;

    #[test]
    fn claude_code_commands_name_their_folder_with_a_leading_cd() {
        use super::leading_cd;
        assert_eq!(leading_cd("cd /Users/a/code/hypergate && git status"), Some("/Users/a/code/hypergate"));
        assert_eq!(leading_cd("  cd 'nekko agent'; ls"), Some("nekko agent"));
        assert_eq!(leading_cd("cd ~/code && ls"), None);
        assert_eq!(leading_cd("git -C x status"), None);
        let chat = serde_json::json!({ "messages": [
            { "role": "assistant", "toolCalls": [{ "id": "a", "name": "Bash", "input": { "command": "cd /r/hypergate && ls" } }] },
            { "role": "tool", "toolResult": { "toolCallId": "a" } },
        ]});
        assert_eq!(super::chat_command_cwds(&chat), vec!["/r/hypergate"]);
    }

    #[test]
    fn git_bash_paths_read_as_windows_paths_on_windows() {
        use super::native_path;
        if cfg!(windows) {
            assert_eq!(native_path("/c/Users/a/code/nekko-agent"), "C:/Users/a/code/nekko-agent");
            assert_eq!(native_path("/d"), "D:/");
        } else {
            assert_eq!(native_path("/c/Users/a/code"), "/c/Users/a/code");
        }
        assert_eq!(native_path("/Users/a/code"), "/Users/a/code");
        assert_eq!(native_path("nekko-agent"), "nekko-agent");
    }

    #[test]
    fn a_title_that_starts_with_a_folder_name_names_that_folder() {
        let dir = tempfile::tempdir().unwrap();
        for d in ["nekko", "nekko-agent", "hypergate"] {
            std::fs::create_dir(dir.path().join(d)).unwrap();
        }
        let pick = |t: &str, anywhere: bool| {
            super::title_folders(dir.path(), t, anywhere)
                .first()
                .and_then(|p| p.file_name()?.to_str().map(str::to_string))
        };
        assert_eq!(pick("nekko agent investigate icons", false).as_deref(), Some("nekko-agent"));
        assert_eq!(pick("Hypergate Desktop Polish", false).as_deref(), Some("hypergate"));
        assert_eq!(pick("nekkoagent", false).as_deref(), None);
        assert_eq!(pick("Land Nekko PRs", false).as_deref(), None);
        assert_eq!(pick("help me continue the nekko agent work", false).as_deref(), None);
        assert_eq!(pick("help me continue the nekko agent work", true).as_deref(), Some("nekko-agent"));
        assert_eq!(pick("fix the hypergates list", true).as_deref(), None);
    }

    /// The pinned chat that showed no icon: it ran in the parent folder through
    /// Git Bash, its latest command was in another repo, and its title names
    /// the one it was about.
    #[test]
    fn commands_find_the_repo_and_a_title_that_names_one_of_them_wins() {
        let dir = tempfile::tempdir().unwrap();
        for d in ["nekko-agent/.worktrees/fix", "hypergate", "notes"] {
            std::fs::create_dir_all(dir.path().join(d)).unwrap();
        }
        let scope = dir.path().canonicalize().unwrap();
        let shell = |dir: &std::path::Path| {
            let p = dir.to_str().unwrap().replace('\\', "/");
            // Git Bash spells C:/x as /c/x.
            let p = match p.strip_prefix(r"//?/").unwrap_or(&p).split_once(":/") {
                Some((drive, rest)) if cfg!(windows) => format!("/{}/{rest}", drive.to_lowercase()),
                _ => p,
            };
            format!("cd {p} && git status")
        };
        let chat = |cwds: &[std::path::PathBuf]| {
            let mut messages = Vec::new();
            for (i, d) in cwds.iter().enumerate() {
                let id = format!("c{i}");
                messages.push(serde_json::json!({ "toolCalls": [{ "id": id, "name": "Bash", "input": { "command": shell(d) } }] }));
                messages.push(serde_json::json!({ "toolResult": { "toolCallId": id } }));
            }
            serde_json::json!({ "messages": messages })
        };
        let name = |found: Option<(std::path::PathBuf, super::ProjectSource)>| {
            found.map(|(p, source)| {
                (
                    p.strip_prefix(&scope).unwrap().to_string_lossy().replace('\\', "/"),
                    source == super::ProjectSource::Title,
                )
            })
        };
        let worked = chat(&[scope.join("nekko-agent/.worktrees/fix"), scope.join("hypergate"), scope.clone()]);
        assert_eq!(
            name(super::chat_folder(&scope, &worked, "help me continue the nekko agent work for github")),
            Some(("nekko-agent/.worktrees/fix".into(), false))
        );
        // Without a title naming one, the newest command outside the saved folder itself wins.
        assert_eq!(name(super::chat_folder(&scope, &worked, "Chat")), Some(("hypergate".into(), false)));
        // A title naming a repo the commands never touched does not override them.
        let elsewhere = chat(&[scope.join("hypergate")]);
        assert_eq!(
            name(super::chat_folder(&scope, &elsewhere, "notes on nekko agent")),
            Some(("hypergate".into(), false))
        );
        // No command evidence: a title that starts with a folder.
        assert_eq!(name(super::chat_folder(&scope, &chat(&[]), "hypergate polish")), Some(("hypergate".into(), true)));
        assert_eq!(name(super::chat_folder(&scope, &chat(&[]), "polish hypergate")), None);
    }

    #[test]
    fn scoped_files_hide_at_least_what_the_phone_changes_view_hides() {
        let paths = [
            ".env",
            ".env.local",
            "a/.env.prod",
            ".ssh/config",
            "x/.aws/credentials",
            ".gnupg/k",
            "id_rsa",
            "id_ed25519.pub",
            ".npmrc",
            ".netrc",
            ".pypirc",
            "credentials",
            "a.pem",
            "b.key",
            "c.p12",
            "d.pfx",
            "e.keystore",
            "f.jks",
            "src/environment.ts",
            "README.md",
            "keys/notes.md",
            "Cargo.toml",
        ];
        for p in paths {
            assert_eq!(secret_path(p), nekko_remote::phone_changes::secret_file(p), "{p}");
        }
        // The extras: git's stored credentials and a repository's config.
        assert!(secret_path(".git-credentials") && secret_path(".git/config"));
    }
}
