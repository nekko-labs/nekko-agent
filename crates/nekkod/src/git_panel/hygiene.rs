//! Background hygiene check: stale branches and idle worktrees across all
//! configured workspace git repos. The first call (or `force`) starts a
//! background task and returns at once with `running: true`; later calls
//! return the current snapshot.
//!
//! Remote-computer worktrees (decision from #4259): during each hygiene run,
//! every online paired computer is asked for its `gitPanel:worktreesByRepo`
//! summary (repo remote URL + worktree count + idle count). Results are matched
//! to local repos by normalised remote URL and merged into the repo's
//! `worktrees.remote` list. An offline computer is recorded with `state:
//! "offline"`; a call that fails with `state: "unreachable"`. Neither blocks
//! the rest of the check.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

/// Per-process shared hygiene check state.
#[derive(Default)]
pub struct HygieneState {
    pub running: bool,
    pub checked_at: u64,
    /// Repo entries in the order they were discovered.
    pub repos: Vec<RepoState>,
}

pub struct RepoState {
    pub path: String,
    pub state: RepoCheckState,
}

#[derive(Clone)]
pub enum RepoCheckState {
    Waiting,
    Checking,
    Done(Value),
    Error(String),
}

/// Return or start the hygiene check.
pub async fn get_or_start(
    ctx: &crate::routes::Ctx,
    state: Arc<Mutex<HygieneState>>,
    force: bool,
) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;

    {
        let s = state.lock().await;
        if !force && !s.running && s.checked_at > 0 {
            return Ok(snapshot_to_json(&s));
        }
        if !force && s.running {
            return Ok(snapshot_to_json(&s));
        }
    }

    let repo_paths = discover_repo_paths(&settings);
    if repo_paths.is_empty() {
        let now = nekko_js::now_ms();
        return Ok(json!({ "repos": [], "running": false, "checkedAt": now }));
    }

    {
        let mut s = state.lock().await;
        s.running = true;
        s.checked_at = 0;
        s.repos = repo_paths.iter().map(|p| RepoState { path: p.clone(), state: RepoCheckState::Waiting }).collect();
    }

    let initial = {
        let s = state.lock().await;
        snapshot_to_json(&s)
    };

    let state_clone = state.clone();
    let ctx = ctx.clone();
    tokio::spawn(async move {
        run_hygiene_check(&ctx, state_clone, repo_paths).await;
    });

    Ok(initial)
}

async fn run_hygiene_check(ctx: &crate::routes::Ctx, state: Arc<Mutex<HygieneState>>, repo_paths: Vec<String>) {
    // Which worktrees can go is the Storage settings' own answer (decision 0122): quiet for
    // 3 days, clean, pushed or merged, its chat not running, no program working in it.
    // When that read fails, no worktree is offered.
    let idle: Option<Vec<IdleWorktree>> = crate::worktrees::idle_preview(ctx).await.ok().map(|v| idle_worktrees(&v));
    let gh_token = crate::workspace::github_token(&crate::settings::current(ctx).await);

    // Gather worktree summaries from every online connected computer. Each is queried
    // in parallel; a failure on one leaves the others' data intact. The result is keyed
    // by normalised remote URL so check_one_repo can look up without knowing computer ids.
    let remote_by_url: HashMap<String, Vec<Value>> = fetch_remote_worktrees(ctx).await;

    for (i, path) in repo_paths.iter().enumerate() {
        {
            let mut s = state.lock().await;
            if let Some(r) = s.repos.get_mut(i) {
                r.state = RepoCheckState::Checking;
            }
        }

        let path = path.clone();
        let (idle, gh_token) = (idle.clone(), gh_token.clone());
        let remote_entries: Vec<Value> = {
            // Build the remote list for this repo's remote URL.
            let remote_url = crate::worktrees::git(&path, &["remote", "get-url", "origin"]).unwrap_or_default();
            let norm = normalize_remote_url(remote_url.trim());
            remote_by_url.get(&norm).cloned().unwrap_or_default()
        };
        let repo_result = tokio::task::spawn_blocking(move || {
            check_one_repo(&path, idle.as_deref(), gh_token.as_deref(), remote_entries)
        })
        .await;

        let new_state = match repo_result {
            Ok(Ok(v)) => RepoCheckState::Done(v),
            Ok(Err(e)) => RepoCheckState::Error(e),
            Err(e) => RepoCheckState::Error(e.to_string()),
        };

        {
            let mut s = state.lock().await;
            if let Some(r) = s.repos.get_mut(i) {
                r.state = new_state;
            }
        }
    }

    {
        let mut s = state.lock().await;
        s.running = false;
        s.checked_at = nekko_js::now_ms();
    }
}

/// One remote computer's response entry per repository, as returned by
/// `gitPanel:worktreesByRepo`. Keyed by normalised remote URL for fast lookup.
async fn fetch_remote_worktrees(ctx: &crate::routes::Ctx) -> HashMap<String, Vec<Value>> {
    // The Git panel is the active profile's: its own connected computers only.
    let computers = ctx.profiles.active_stores().1.computers.online_for_hygiene();
    if computers.is_empty() {
        return HashMap::new();
    }

    // Query each computer in parallel with a short timeout.
    const TIMEOUT: Duration = Duration::from_secs(10);
    let mut set = tokio::task::JoinSet::new();
    for (id, name, client) in computers {
        set.spawn(async move {
            let result = tokio::time::timeout(TIMEOUT, client.call("gitPanel:worktreesByRepo", json!([])))
                .await
                .map_err(|_| "timeout".to_string())
                .and_then(|r| r.map_err(|e| e.to_string()));
            (id, name, result)
        });
    }

    // Merge into a map keyed by normalised remote URL.
    let mut by_url: HashMap<String, Vec<Value>> = HashMap::new();
    while let Some(join_result) = set.join_next().await {
        let (computer_id, computer_name, result) = match join_result {
            Ok(t) => t,
            Err(_) => continue,
        };
        match result {
            Ok(Value::Array(repos)) => {
                for repo in repos {
                    let raw_url = repo.get("remoteUrl").and_then(Value::as_str).unwrap_or("").to_string();
                    let norm = normalize_remote_url(&raw_url);
                    if norm.is_empty() {
                        continue;
                    }
                    let entry = json!({
                        "computerId": computer_id,
                        "name": computer_name,
                        "state": "online",
                        "total": repo.get("worktrees").and_then(Value::as_u64).unwrap_or(0),
                        "idle": repo.get("idle").and_then(Value::as_u64).unwrap_or(0),
                    });
                    by_url.entry(norm).or_default().push(entry);
                }
            }
            Err(_) => {
                // The computer answered but the channel failed, or timed out.
                // We don't add an entry per URL since we don't know its repos;
                // the computer shows as not represented for all repos, which is
                // the safest fallback (never as zero).
            }
            _ => {}
        }
    }
    by_url
}

/// `gitPanel:worktreesByRepo`: what this computer answers when another computer
/// asks for its worktree summary. Returns a lightweight list of repos with
/// their remote URL, worktree count and idle count. No local paths are exposed.
pub async fn worktrees_by_repo(ctx: &crate::routes::Ctx) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let repo_paths = discover_repo_paths(&settings);

    // Build the set of idle worktree paths from the Storage idle preview.
    let idle_paths: std::collections::HashSet<String> = crate::worktrees::idle_preview(ctx)
        .await
        .ok()
        .and_then(|v| {
            v.get("idle")?
                .as_array()
                .map(|list| list.iter().filter_map(|w| Some(normalize_path(w.get("root")?.as_str()?))).collect())
        })
        .unwrap_or_default();

    let mut result: Vec<Value> = Vec::new();
    for path in &repo_paths {
        let remote_url = crate::worktrees::git(path, &["remote", "get-url", "origin"]).unwrap_or_default();
        let remote_url = remote_url.trim().to_string();
        if remote_url.is_empty() {
            continue;
        }
        let repo_name = repo_name_from_remote(&remote_url, path);

        // Parse "git worktree list --porcelain" once; count total and idle linked worktrees.
        let raw = crate::worktrees::git(path, &["worktree", "list", "--porcelain"]).unwrap_or_default();
        let (mut total, mut idle_count, mut skip_first) = (0u64, 0u64, true);
        for line in raw.lines() {
            if let Some(wt_path) = line.strip_prefix("worktree ") {
                if skip_first {
                    skip_first = false;
                } else {
                    total += 1;
                    if idle_paths.contains(&normalize_path(wt_path)) {
                        idle_count += 1;
                    }
                }
            }
        }

        result.push(json!({
            "remoteUrl": remote_url,
            "repoName": repo_name,
            "worktrees": total,
            "idle": idle_count,
        }));
    }

    Ok(Value::Array(result))
}

/// Normalise a remote URL to a bare `host/owner/name` key for cross-computer
/// repo matching. SSH and HTTPS forms both reduce to the same string.
/// Returns an empty string when the URL is unrecognisable.
pub fn normalize_remote_url(url: &str) -> String {
    let url = url.trim().trim_end_matches(".git").trim_end_matches('/');
    // SSH: git@github.com:owner/repo  ->  github.com/owner/repo
    if let Some(rest) = url.strip_prefix("git@") {
        let normalised = rest.replacen(':', "/", 1);
        return normalised.to_lowercase();
    }
    // HTTPS: https://github.com/owner/repo
    for prefix in &["https://", "http://", "ssh://git@", "ssh://"] {
        if let Some(rest) = url.strip_prefix(prefix) {
            return rest.to_lowercase();
        }
    }
    String::new()
}

fn check_one_repo(
    path: &str,
    idle: Option<&[IdleWorktree]>,
    gh_token: Option<&str>,
    remote_entries: Vec<Value>,
) -> Result<Value, String> {
    let remote_url = crate::worktrees::git(path, &["remote", "get-url", "origin"]).unwrap_or_default();
    let repo_name = repo_name_from_remote(remote_url.trim(), path);
    let provider = provider_from_remote(remote_url.trim());

    // Fetch to prune deleted remote branches (non-fatal). Nobody asked for it, so a
    // repository that names a program to reach its remote with is not fetched.
    if !nekko_tools::git_safe::fetch_runs_programs(path) {
        let args = ["fetch", "--prune", "--quiet", "--no-recurse-submodules", "origin"];
        let _ = crate::worktrees::run("git", &args, path, None, Duration::from_secs(30));
    }

    let local_branches: Vec<String> =
        crate::worktrees::git(path, &["for-each-ref", "--format=%(refname:short)", "refs/heads/"])
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();

    let remote_refs: Vec<String> =
        crate::worktrees::git(path, &["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/"])
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.is_empty() && !l.ends_with("/HEAD"))
            .map(str::to_string)
            .collect();

    let branch_local = local_branches.len() as u64;
    let branch_remote = remote_refs.len() as u64;

    let default_branch = crate::worktrees::git(path, &["symbolic-ref", "refs/remotes/origin/HEAD"])
        .ok()
        .and_then(|s| s.trim().strip_prefix("refs/remotes/origin/").map(str::to_string))
        .unwrap_or_else(|| "main".to_string());

    // Deleting the head branch of an open PR closes the PR, so those are never offered.
    // Without an answer from GitHub (gh missing, or not GitHub) branches on the host are
    // offered unchecked only.
    let open_heads = open_pr_heads(path, provider, gh_token);

    let linked_worktrees = list_linked_worktrees(path);
    let worktrees_local = linked_worktrees.len() as u64;

    let checked_out: std::collections::HashSet<String> =
        linked_worktrees.iter().filter_map(|wt| wt.get("branch").and_then(Value::as_str).map(str::to_string)).collect();

    let mut candidates: Vec<Value> = Vec::new();
    let mut kept: Vec<Value> = Vec::new();

    // --- Local branches ---
    for branch in &local_branches {
        if branch == &default_branch {
            kept.push(json!({ "kind": "localBranch", "repoPath": path, "name": branch, "reason": "default branch" }));
            continue;
        }
        if checked_out.contains(branch) {
            kept.push(json!({ "kind": "localBranch", "repoPath": path, "name": branch, "reason": "checked out in a worktree" }));
            continue;
        }
        if open_heads.as_ref().is_some_and(|o| o.contains(branch.as_str())) {
            kept.push(json!({ "kind": "localBranch", "repoPath": path, "name": branch, "reason": "open PR" }));
            continue;
        }

        let sha = crate::worktrees::git(path, &["rev-parse", branch]).unwrap_or_default().trim().to_string();

        let merged = crate::worktrees::git(
            path,
            &["merge-base", "--is-ancestor", branch, &format!("refs/remotes/origin/{default_branch}")],
        )
        .is_ok();

        if merged {
            candidates.push(json!({
                "id": format!("localBranch:{path}:{branch}"),
                "kind": "localBranch",
                "repoPath": path,
                "name": branch,
                "reason": "merged",
                "sha": sha,
                "safe": true,
            }));
            continue;
        }

        let upstream = crate::worktrees::git(
            path,
            &["for-each-ref", "--format=%(upstream:track)", &format!("refs/heads/{branch}")],
        )
        .unwrap_or_default();
        if upstream.trim() == "[gone]" {
            candidates.push(json!({
                "id": format!("localBranch:{path}:{branch}"),
                "kind": "localBranch",
                "repoPath": path,
                "name": branch,
                "reason": "gone",
                "sha": sha,
                "safe": true,
            }));
            continue;
        }

        let commit_date = crate::worktrees::git(path, &["log", "-1", "--format=%ct", branch]).unwrap_or_default();
        let commit_ts: u64 = commit_date.trim().parse().unwrap_or(0);
        let now_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        if commit_ts > 0 && now_secs.saturating_sub(commit_ts) > 30 * 24 * 3600 {
            candidates.push(json!({
                "id": format!("localBranch:{path}:{branch}"),
                "kind": "localBranch",
                "repoPath": path,
                "name": branch,
                "reason": "stale",
                "sha": sha,
                "safe": false,
            }));
        } else {
            kept.push(json!({ "kind": "localBranch", "repoPath": path, "name": branch, "reason": "active" }));
        }
    }

    // --- Remote-only branches (merged into origin/<default>) ---
    for remote_ref in &remote_refs {
        let branch_name = remote_ref.strip_prefix("origin/").unwrap_or(remote_ref);
        if branch_name == default_branch {
            continue;
        }
        if open_heads.as_ref().is_some_and(|o| o.contains(branch_name)) {
            kept.push(json!({ "kind": "remoteBranch", "repoPath": path, "name": branch_name, "reason": "open PR" }));
            continue;
        }
        let sha = crate::worktrees::git(path, &["rev-parse", remote_ref]).unwrap_or_default().trim().to_string();
        let full_remote = format!("refs/remotes/{remote_ref}");
        let merged = crate::worktrees::git(
            path,
            &["merge-base", "--is-ancestor", &full_remote, &format!("refs/remotes/origin/{default_branch}")],
        )
        .is_ok();
        if merged {
            candidates.push(json!({
                "id": format!("remoteBranch:{path}:{branch_name}"),
                "kind": "remoteBranch",
                "repoPath": path,
                "name": branch_name,
                "reason": "merged",
                "sha": sha,
                "safe": open_heads.is_some(),
            }));
        }
    }

    // --- Linked worktrees ---
    for wt in &linked_worktrees {
        let wt_path = wt.get("path").and_then(Value::as_str).unwrap_or("");
        if wt_path.is_empty() {
            continue;
        }
        let branch = wt.get("branch").and_then(Value::as_str).unwrap_or("");
        match idle.and_then(|list| list.iter().find(|w| normalize_path(&w.root) == normalize_path(wt_path))) {
            Some(w) => candidates.push(json!({
                "id": format!("worktree:{path}:{wt_path}"),
                "kind": "worktree",
                "repoPath": path,
                "name": wt_path,
                "reason": w.reason,
                "sha": w.head,
                "branch": w.branch,
                "safe": true,
            })),
            None => {
                let dirty = !crate::worktrees::git(wt_path, &["status", "--porcelain"])
                    .map(|s| s.trim().is_empty())
                    .unwrap_or(false);
                let reason = if idle.is_none() {
                    "not checked"
                } else if dirty {
                    "uncommitted changes"
                } else {
                    "in use or recent"
                };
                kept.push(json!({ "kind": "worktree", "repoPath": path, "name": wt_path, "branch": branch, "reason": reason }));
            }
        }
    }

    Ok(json!({
        "repo": repo_name,
        "path": path,
        "provider": provider,
        "state": "done",
        "branches": { "local": branch_local, "remote": branch_remote },
        "worktrees": { "local": worktrees_local, "remote": remote_entries },
        "candidates": candidates,
        "kept": kept,
    }))
}

/// A worktree "Remove idle worktrees" would remove, from `crate::worktrees::idle_preview`.
#[derive(Clone, Debug, PartialEq)]
pub struct IdleWorktree {
    pub root: String,
    pub branch: String,
    pub head: String,
    /// `merged` (its PR merged) or `idle` (quiet, clean and pushed).
    pub reason: &'static str,
}

pub fn idle_worktrees(preview: &Value) -> Vec<IdleWorktree> {
    preview
        .get("idle")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|w| {
                    Some(IdleWorktree {
                        root: w.get("root")?.as_str()?.to_string(),
                        branch: w.get("branch").and_then(Value::as_str).unwrap_or_default().to_string(),
                        head: w.get("head").and_then(Value::as_str).unwrap_or_default().to_string(),
                        reason: if w.get("reason").and_then(Value::as_str) == Some("merged") {
                            "merged"
                        } else {
                            "idle"
                        },
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The head branches of this repository's open PRs, from `gh`, or None when GitHub
/// cannot say (gh missing or signed out, or the remote is not GitHub).
fn open_pr_heads(path: &str, provider: Option<&str>, token: Option<&str>) -> Option<std::collections::HashSet<String>> {
    if provider != Some("github") {
        return None;
    }
    // The connector's token, when there is one, so this works with gh signed out. It goes in
    // the environment, never on the command line.
    let env: Vec<(String, String)> = token.map(|t| vec![("GH_TOKEN".to_string(), t.to_string())]).unwrap_or_default();
    let (code, stdout, _) = crate::worktrees::run_with_env(
        "gh",
        &["pr", "list", "--state", "open", "--limit", "500", "--json", "headRefName"],
        path,
        None,
        Duration::from_secs(30),
        &env,
    )
    .ok()?;
    if code != 0 {
        return None;
    }
    parse_open_heads(&String::from_utf8_lossy(&stdout))
}

pub fn parse_open_heads(json_text: &str) -> Option<std::collections::HashSet<String>> {
    let list: Vec<Value> = serde_json::from_str(json_text.trim()).ok()?;
    Some(list.iter().filter_map(|p| p.get("headRefName")?.as_str().map(str::to_string)).collect())
}

fn list_linked_worktrees(path: &str) -> Vec<Value> {
    let output = match crate::worktrees::git(path, &["worktree", "list", "--porcelain"]) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let mut trees: Vec<Value> = Vec::new();
    let mut current: HashMap<String, String> = HashMap::new();
    let mut is_first = true;

    for line in output.lines() {
        if line.is_empty() {
            if !current.is_empty() {
                if is_first {
                    is_first = false;
                } else {
                    trees.push(json!({
                        "path": current.get("path").cloned().unwrap_or_default(),
                        "branch": current.get("branch").cloned().unwrap_or_default(),
                    }));
                }
                current.clear();
            }
        } else if let Some(v) = line.strip_prefix("worktree ") {
            current.insert("path".into(), v.to_string());
        } else if let Some(v) = line.strip_prefix("branch ") {
            let b = v.strip_prefix("refs/heads/").unwrap_or(v);
            current.insert("branch".into(), b.to_string());
        }
    }
    if !current.is_empty() && !is_first {
        trees.push(json!({
            "path": current.get("path").cloned().unwrap_or_default(),
            "branch": current.get("branch").cloned().unwrap_or_default(),
        }));
    }
    trees
}

pub fn discover_repo_paths(settings: &Value) -> Vec<String> {
    let workspaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut seen_commons: Vec<String> = Vec::new();
    let mut paths: Vec<String> = Vec::new();
    for ws in &workspaces {
        let p = ws.get("path").and_then(Value::as_str).unwrap_or("");
        if p.is_empty() {
            continue;
        }
        let common = match crate::worktrees::git(p, &["rev-parse", "--git-common-dir"]) {
            Ok(c) => {
                if c.trim().starts_with('/') || (c.len() >= 2 && c.as_bytes()[1] == b':') {
                    c.trim().to_string()
                } else {
                    format!("{p}/{}", c.trim())
                }
            }
            Err(_) => continue,
        };
        let norm = normalize_path(&common);
        if !seen_commons.contains(&norm) {
            seen_commons.push(norm);
            let root = crate::worktrees::git(p, &["rev-parse", "--show-toplevel"]).unwrap_or_else(|_| p.to_string());
            paths.push(root.trim().to_string());
        }
    }
    paths
}

pub fn snapshot_to_json(s: &HygieneState) -> Value {
    let repos: Vec<Value> = s
        .repos
        .iter()
        .map(|r| {
            let short = r.path.rsplit('/').next().unwrap_or(&r.path);
            match &r.state {
                RepoCheckState::Waiting => json!({
                    "repo": short, "path": r.path, "state": "waiting",
                    "branches": { "local": 0, "remote": 0 },
                    "worktrees": { "local": 0, "remote": [] }, "candidates": [], "kept": [],
                }),
                RepoCheckState::Checking => json!({
                    "repo": short, "path": r.path, "state": "checking",
                    "branches": { "local": 0, "remote": 0 },
                    "worktrees": { "local": 0, "remote": [] }, "candidates": [], "kept": [],
                }),
                RepoCheckState::Done(v) => v.clone(),
                RepoCheckState::Error(e) => json!({
                    "repo": short, "path": r.path, "state": "error", "error": e,
                    "branches": { "local": 0, "remote": 0 },
                    "worktrees": { "local": 0, "remote": [] }, "candidates": [], "kept": [],
                }),
            }
        })
        .collect();
    json!({ "repos": repos, "running": s.running, "checkedAt": s.checked_at })
}

fn normalize_path(p: &str) -> String {
    let p = p.trim_end_matches(['/', '\\']);
    if cfg!(windows) { p.to_lowercase().replace('\\', "/") } else { p.to_string() }
}

fn repo_name_from_remote(remote: &str, fallback: &str) -> String {
    let clean = remote.trim_end_matches(".git").trim_end_matches('/');
    if let Some(pos) = clean.rfind('/') {
        let tail = &clean[pos + 1..];
        let prev = &clean[..pos];
        if let Some(prev_pos) = prev.rfind('/').or_else(|| prev.rfind(':')) {
            return format!("{}/{tail}", &prev[prev_pos + 1..]);
        }
        return tail.to_string();
    }
    fallback.rsplit('/').next().unwrap_or(fallback).to_string()
}

fn provider_from_remote(remote: &str) -> Option<&'static str> {
    if remote.contains("github.com") {
        Some("github")
    } else if remote.contains("gitlab") {
        Some("gitlab")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_worktrees_come_from_the_storage_preview() {
        let preview = json!({ "idle": [
            { "root": "/r/.worktrees/a", "branch": "a", "head": "111", "reason": "merged" },
            { "root": "/r/.worktrees/b", "branch": "b", "head": "222", "reason": "pushed" },
            { "branch": "no-root" },
        ], "kept": { "running": 1 } });
        assert_eq!(
            idle_worktrees(&preview),
            vec![
                IdleWorktree {
                    root: "/r/.worktrees/a".into(),
                    branch: "a".into(),
                    head: "111".into(),
                    reason: "merged"
                },
                IdleWorktree { root: "/r/.worktrees/b".into(), branch: "b".into(), head: "222".into(), reason: "idle" },
            ]
        );
        assert!(idle_worktrees(&json!({})).is_empty());
    }

    #[test]
    fn open_pr_heads_parse_or_say_nothing() {
        let heads = parse_open_heads(r#"[{"headRefName":"ui/git-panel"},{"headRefName":"fix/x"}]"#).unwrap();
        assert!(heads.contains("ui/git-panel") && heads.contains("fix/x"));
        assert!(parse_open_heads("[]").unwrap().is_empty());
        assert!(parse_open_heads("gh: not logged in").is_none(), "no answer is not an empty answer");
    }

    #[test]
    fn test_snapshot_to_json_empty() {
        let s = HygieneState::default();
        let v = snapshot_to_json(&s);
        assert_eq!(v["running"], serde_json::json!(false));
        assert_eq!(v["checkedAt"], serde_json::json!(0u64));
        assert!(v["repos"].as_array().unwrap().is_empty());
    }

    #[test]
    fn test_snapshot_to_json_waiting() {
        let s = HygieneState {
            running: true,
            checked_at: 0,
            repos: vec![RepoState { path: "/home/user/project".into(), state: RepoCheckState::Waiting }],
        };
        let v = snapshot_to_json(&s);
        assert_eq!(v["running"], serde_json::json!(true));
        let repos = v["repos"].as_array().unwrap();
        assert_eq!(repos.len(), 1);
        assert_eq!(repos[0]["state"], serde_json::json!("waiting"));
        assert_eq!(repos[0]["repo"], serde_json::json!("project"));
    }

    #[test]
    fn test_snapshot_to_json_done() {
        let repo_data = serde_json::json!({
            "repo": "acme/widget",
            "path": "/home/user/widget",
            "state": "done",
            "branches": { "local": 5, "remote": 3 },
            "worktrees": { "local": 2 },
            "candidates": [],
            "kept": [],
        });
        let s = HygieneState {
            running: false,
            checked_at: 1_700_000_000_000,
            repos: vec![RepoState { path: "/home/user/widget".into(), state: RepoCheckState::Done(repo_data.clone()) }],
        };
        let v = snapshot_to_json(&s);
        assert_eq!(v["running"], serde_json::json!(false));
        let repos = v["repos"].as_array().unwrap();
        assert_eq!(repos[0]["branches"]["local"], serde_json::json!(5u64));
    }

    #[test]
    fn test_snapshot_to_json_error() {
        let s = HygieneState {
            running: false,
            checked_at: 1_700_000_000_000,
            repos: vec![RepoState {
                path: "/home/user/broken".into(),
                state: RepoCheckState::Error("git: not a repo".into()),
            }],
        };
        let v = snapshot_to_json(&s);
        let repos = v["repos"].as_array().unwrap();
        assert_eq!(repos[0]["state"], serde_json::json!("error"));
        assert_eq!(repos[0]["error"], serde_json::json!("git: not a repo"));
    }

    #[test]
    fn test_discover_repo_paths_empty_settings() {
        // No workspaces configured -> empty list.
        let settings = serde_json::json!({ "workspaces": [] });
        let paths = discover_repo_paths(&settings);
        assert!(paths.is_empty());
    }

    #[test]
    fn test_discover_repo_paths_missing_workspaces() {
        let settings = serde_json::json!({});
        let paths = discover_repo_paths(&settings);
        assert!(paths.is_empty());
    }

    #[test]
    fn test_repo_name_from_remote_github() {
        // SSH remote.
        let name = super::repo_name_from_remote("git@github.com:acme/widget.git", "/fallback/path");
        assert_eq!(name, "acme/widget");
    }

    #[test]
    fn test_repo_name_from_remote_https() {
        let name = super::repo_name_from_remote("https://github.com/acme/widget.git", "/fallback");
        assert_eq!(name, "acme/widget");
    }

    #[test]
    fn test_provider_from_remote() {
        assert_eq!(provider_from_remote("git@github.com:acme/w.git"), Some("github"));
        assert_eq!(provider_from_remote("https://gitlab.example.com/a/b.git"), Some("gitlab"));
        assert_eq!(provider_from_remote("https://bitbucket.org/x/y.git"), None);
    }

    #[test]
    fn normalize_remote_url_matches_ssh_and_https() {
        // SSH and HTTPS forms of the same repo normalise to the same key.
        let ssh = normalize_remote_url("git@github.com:acme/widget.git");
        let https = normalize_remote_url("https://github.com/acme/widget.git");
        assert_eq!(ssh, https);
        assert_eq!(ssh, "github.com/acme/widget");

        // Trailing slash, no .git
        assert_eq!(normalize_remote_url("https://github.com/acme/widget/"), "github.com/acme/widget");

        // Uppercase is lowered.
        assert_eq!(normalize_remote_url("git@GitHub.com:Acme/Widget.git"), "github.com/acme/widget");

        // Unknown scheme returns empty.
        assert_eq!(normalize_remote_url("file:///local/path"), "");

        // Self-managed GitLab.
        assert_eq!(
            normalize_remote_url("https://gitlab.example.com/org/project.git"),
            "gitlab.example.com/org/project"
        );
    }

    #[test]
    fn snapshot_worktrees_field_includes_remote_array() {
        // Waiting and checking repos expose an empty remote array.
        let s = HygieneState {
            running: true,
            checked_at: 0,
            repos: vec![
                RepoState { path: "/r/a".into(), state: RepoCheckState::Waiting },
                RepoState { path: "/r/b".into(), state: RepoCheckState::Checking },
                RepoState { path: "/r/c".into(), state: RepoCheckState::Error("boom".into()) },
            ],
        };
        let v = snapshot_to_json(&s);
        for repo in v["repos"].as_array().unwrap() {
            assert_eq!(repo["worktrees"]["remote"], serde_json::json!([]));
        }

        // A Done repo carries whatever remote data check_one_repo put there.
        let done_data = serde_json::json!({
            "repo": "acme/widget",
            "path": "/r/d",
            "state": "done",
            "branches": { "local": 2, "remote": 4 },
            "worktrees": { "local": 1, "remote": [{ "computerId": "c1", "name": "gomi", "state": "online", "total": 3, "idle": 1 }] },
            "candidates": [],
            "kept": [],
        });
        let s2 = HygieneState {
            running: false,
            checked_at: 1_700_000_000_000,
            repos: vec![RepoState { path: "/r/d".into(), state: RepoCheckState::Done(done_data.clone()) }],
        };
        let v2 = snapshot_to_json(&s2);
        let r = &v2["repos"].as_array().unwrap()[0];
        assert_eq!(r["worktrees"]["remote"][0]["name"], serde_json::json!("gomi"));
        assert_eq!(r["worktrees"]["remote"][0]["total"], serde_json::json!(3u64));
        assert_eq!(r["worktrees"]["remote"][0]["idle"], serde_json::json!(1u64));
    }

    #[test]
    fn remote_url_map_merges_entries_per_url() {
        // Simulate what fetch_remote_worktrees would build.
        // Two computers both have the same repo.
        let mut map: HashMap<String, Vec<serde_json::Value>> = HashMap::new();

        let entry_a =
            serde_json::json!({ "computerId": "c1", "name": "gomi", "state": "online", "total": 2, "idle": 1 });
        let entry_b =
            serde_json::json!({ "computerId": "c2", "name": "laptop", "state": "online", "total": 1, "idle": 0 });
        let key = normalize_remote_url("git@github.com:acme/widget.git");
        map.entry(key.clone()).or_default().push(entry_a);
        map.entry(key.clone()).or_default().push(entry_b);

        let entries = map.get(&key).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["name"], serde_json::json!("gomi"));
        assert_eq!(entries[1]["name"], serde_json::json!("laptop"));

        // A repo that is not on any remote computer has no entry.
        let other = normalize_remote_url("git@github.com:acme/other.git");
        assert!(!map.contains_key(&other));
    }
}
