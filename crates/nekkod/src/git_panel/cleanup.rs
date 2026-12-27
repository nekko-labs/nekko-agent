//! Cleanup: delete the branches and worktrees the person checked in the review,
//! each re-checked first, with a 10-minute Undo.
//!
//! A branch goes only while it still points at the commit the check saw, so
//! nothing pushed or committed since is lost, and Undo can put it back at that
//! commit. Worktrees go through the Storage settings' own removal
//! (`crate::worktrees::remove_many`), which refuses one that is in use,
//! recent, dirty or unpushed.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::Mutex;

const UNDO_MS: u64 = 10 * 60 * 1000;

/// Enough to put one removed thing back.
#[derive(Clone, Debug, PartialEq)]
struct UndoItem {
    kind: String,
    repo_path: String,
    /// Branch name, or the worktree's folder.
    name: String,
    sha: String,
    /// A worktree's branch.
    branch: String,
    /// A local branch's `branch.<name>.*` settings (its upstream), so Undo brings back
    /// a branch Git still sees as tracking its remote, gone or not.
    config: Vec<(String, String)>,
}

/// Pending undo records by token, with their expiry (ms).
#[derive(Default)]
pub struct UndoStore {
    tokens: HashMap<String, (Vec<UndoItem>, u64)>,
}

impl UndoStore {
    fn push(&mut self, items: Vec<UndoItem>, now: u64) -> String {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        self.tokens.retain(|_, (_, exp)| *exp > now);
        let token = format!("undo-{}-{now:x}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
        self.tokens.insert(token.clone(), (items, now + UNDO_MS));
        token
    }

    fn take(&mut self, token: &str, now: u64) -> Result<Vec<UndoItem>, &'static str> {
        match self.tokens.remove(token) {
            Some((items, exp)) if exp > now => Ok(items),
            Some(_) => Err("Undo is no longer available (it lasts 10 minutes)."),
            None => Err("Undo is no longer available."),
        }
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// `gitPanel:cleanup(ids)` -> `GitCleanupResult`.
pub async fn run(
    ctx: &crate::routes::Ctx,
    hygiene: Arc<Mutex<crate::git_panel::hygiene::HygieneState>>,
    undo: Arc<Mutex<UndoStore>>,
    ids: Vec<String>,
) -> Result<Value, String> {
    // Only what the latest check offered can be deleted, never an arbitrary id.
    let offered: HashMap<String, Value> = {
        let hs = hygiene.lock().await;
        hs.repos
            .iter()
            .filter_map(|r| match &r.state {
                crate::git_panel::hygiene::RepoCheckState::Done(v) => {
                    v.get("candidates").and_then(Value::as_array).cloned()
                }
                _ => None,
            })
            .flatten()
            .filter_map(|c| Some((c.get("id")?.as_str()?.to_string(), c)))
            .collect()
    };

    let (mut removed, mut failed, mut undo_items) = (Vec::new(), Vec::new(), Vec::new());
    for id in ids {
        let Some(item) = offered.get(&id).cloned() else {
            failed
                .push(json!({ "item": { "id": id }, "message": "It is no longer in the cleanup check. Check again." }));
            continue;
        };
        let (kind, repo, name, sha) = (
            text(&item, "kind").to_string(),
            text(&item, "repoPath").to_string(),
            text(&item, "name").to_string(),
            text(&item, "sha").to_string(),
        );
        let outcome = match kind.as_str() {
            "worktree" => remove_worktree(ctx, &name).await,
            "localBranch" | "remoteBranch" => {
                let (k, r, n, s) = (kind.clone(), repo.clone(), name.clone(), sha.clone());
                tokio::task::spawn_blocking(move || delete_branch(&k, &r, &n, &s)).await.map_err(|e| e.to_string())?
            }
            other => Err(format!("Unknown cleanup kind: {other}")),
        };
        match outcome {
            Ok(config) => {
                undo_items.push(UndoItem {
                    kind,
                    repo_path: repo,
                    name,
                    sha,
                    branch: text(&item, "branch").to_string(),
                    config,
                });
                removed.push(item);
            }
            Err(message) => failed.push(json!({ "item": item, "message": message })),
        }
    }

    let token =
        if undo_items.is_empty() { String::new() } else { undo.lock().await.push(undo_items, nekko_js::now_ms()) };
    Ok(json!({ "removed": removed, "failed": failed, "undo": token }))
}

/// `gitPanel:undoCleanup(token)` -> `GitActionResult`.
pub async fn undo(undo: Arc<Mutex<UndoStore>>, token: &str) -> Result<Value, String> {
    let items = match undo.lock().await.take(token, nekko_js::now_ms()) {
        Ok(items) => items,
        Err(message) => return Ok(json!({ "ok": false, "message": message })),
    };
    let total = items.len();
    let errors = tokio::task::spawn_blocking(move || {
        // Worktrees last: a worktree's branch may be one of the branches put back.
        let mut ordered = items;
        ordered.sort_by_key(|i| i.kind == "worktree");
        ordered.iter().filter_map(|i| restore(i).err().map(|e| format!("{}: {e}", i.name))).collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(if errors.is_empty() {
        json!({ "ok": true, "message": format!("Put back {total} item{}.", if total == 1 { "" } else { "s" }) })
    } else {
        json!({ "ok": false, "message": format!("Put back {} of {total}. {}", total - errors.len(), errors.join(" ")) })
    })
}

async fn remove_worktree(ctx: &crate::routes::Ctx, root: &str) -> Result<Vec<(String, String)>, String> {
    let target = crate::worktrees::RemoveTarget::Legacy(root.to_string());
    let out = crate::worktrees::remove_many(ctx, vec![target]).await?;
    match out.get("failed").and_then(Value::as_array).and_then(|f| f.first()) {
        Some(f) => Err(text(f, "error").to_string()),
        None => Ok(Vec::new()),
    }
}

/// A local branch's `branch.<name>.*` settings, read before it goes.
fn branch_config(repo: &str, name: &str) -> Vec<(String, String)> {
    let prefix = format!("branch.{name}.");
    let pattern = format!("^{}", regex_escape(&prefix));
    crate::worktrees::git(repo, &["config", "--get-regexp", &pattern])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.split_once(' ').map(|(k, v)| (k.to_string(), v.to_string())))
        .filter(|(k, _)| k.starts_with(&prefix))
        .collect()
}

fn regex_escape(s: &str) -> String {
    s.chars().fold(String::new(), |mut out, c| {
        if "\\.^$|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
        out
    })
}

/// The ref a branch candidate names, and the command that deletes it.
fn branch_ref(kind: &str, name: &str) -> String {
    if kind == "remoteBranch" { format!("refs/remotes/origin/{name}") } else { format!("refs/heads/{name}") }
}

/// Delete a branch only while it still points at the commit the check saw.
fn delete_branch(kind: &str, repo: &str, name: &str, sha: &str) -> Result<Vec<(String, String)>, String> {
    if sha.is_empty() {
        return Err("The check recorded no commit for it. Check again.".into());
    }
    let now = crate::worktrees::git(repo, &["rev-parse", "--verify", "--quiet", &branch_ref(kind, name)])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if !now.eq_ignore_ascii_case(sha) {
        return Err("It changed since the check. Check again.".into());
    }
    let config = if kind == "localBranch" { branch_config(repo, name) } else { Vec::new() };
    let args: Vec<&str> = if kind == "remoteBranch" {
        vec!["push", "--delete", "--", "origin", name]
    } else {
        vec!["branch", "-D", "--", name]
    };
    crate::worktrees::git(repo, &args).map(|_| config).map_err(|e| e.message)
}

fn restore(i: &UndoItem) -> Result<(), String> {
    let git = |args: &[&str]| crate::worktrees::git(&i.repo_path, args).map(|_| ()).map_err(|e| e.message);
    match i.kind.as_str() {
        "localBranch" => {
            git(&["branch", "--", &i.name, &i.sha])?;
            for (k, v) in &i.config {
                git(&["config", k, v])?;
            }
            Ok(())
        }
        "remoteBranch" => git(&["push", "origin", &format!("{}:refs/heads/{}", i.sha, i.name)]),
        "worktree"
            if !i.branch.is_empty()
                && git(&["rev-parse", "--verify", "--quiet", &format!("refs/heads/{}", i.branch)]).is_ok() =>
        {
            git(&["worktree", "add", &i.name, &i.branch])
        }
        "worktree" if !i.sha.is_empty() => git(&["worktree", "add", "--detach", &i.name, &i.sha]),
        _ => Err("Nothing recorded to put it back from.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(kind: &str) -> UndoItem {
        UndoItem {
            kind: kind.into(),
            repo_path: "/r".into(),
            name: "b".into(),
            sha: "abc".into(),
            branch: String::new(),
            config: Vec::new(),
        }
    }

    #[test]
    fn undo_tokens_are_unique_single_use_and_expire() {
        let mut store = UndoStore::default();
        let a = store.push(vec![item("localBranch")], 1_000);
        let b = store.push(vec![item("remoteBranch")], 1_000);
        assert_ne!(a, b);
        assert_eq!(store.take(&a, 2_000).unwrap(), vec![item("localBranch")]);
        assert!(store.take(&a, 2_000).is_err(), "single use");
        assert!(store.take(&b, 1_000 + UNDO_MS + 1).is_err(), "expired");
    }

    #[test]
    fn branch_refs_point_at_the_local_or_remote_tracking_ref() {
        assert_eq!(branch_ref("localBranch", "fix/x"), "refs/heads/fix/x");
        assert_eq!(branch_ref("remoteBranch", "fix/x"), "refs/remotes/origin/fix/x");
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "t@example.com"],
            vec!["config", "user.name", "t"],
            vec!["commit", "-q", "--allow-empty", "-m", "one"],
            vec!["branch", "old"],
        ] {
            crate::worktrees::git(&p, &args).unwrap();
        }
        (dir, p)
    }

    #[test]
    fn a_branch_goes_only_at_the_commit_the_check_saw_and_undo_puts_it_back() {
        let (_dir, p) = repo();
        let sha = crate::worktrees::git(&p, &["rev-parse", "old"]).unwrap().trim().to_string();
        assert!(delete_branch("localBranch", &p, "old", "0000000000000000000000000000000000000000").is_err());
        assert!(
            crate::worktrees::git(&p, &["rev-parse", "--verify", "--quiet", "refs/heads/old"]).is_ok(),
            "kept on a stale sha"
        );
        crate::worktrees::git(&p, &["config", "branch.old.remote", "origin"]).unwrap();
        crate::worktrees::git(&p, &["config", "branch.old.merge", "refs/heads/old"]).unwrap();
        let config = delete_branch("localBranch", &p, "old", &sha).unwrap();
        assert_eq!(config.len(), 2, "{config:?}");
        assert!(crate::worktrees::git(&p, &["rev-parse", "--verify", "--quiet", "refs/heads/old"]).is_err());
        restore(&UndoItem {
            kind: "localBranch".into(),
            repo_path: p.clone(),
            name: "old".into(),
            sha: sha.clone(),
            branch: String::new(),
            config,
        })
        .unwrap();
        assert_eq!(crate::worktrees::git(&p, &["rev-parse", "old"]).unwrap().trim(), sha);
        assert_eq!(
            crate::worktrees::git(&p, &["config", "branch.old.merge"]).unwrap().trim(),
            "refs/heads/old",
            "upstream back"
        );
    }
}
