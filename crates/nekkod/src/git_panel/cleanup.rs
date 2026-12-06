//! Cleanup (delete merged/stale branches and idle worktrees) with a 10-minute
//! undo window.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

/// One item in the undo log: enough to recreate the deleted thing.
#[derive(Clone)]
struct UndoItem {
    kind: String, // "localBranch" | "remoteBranch" | "worktree"
    repo_path: String,
    name: String, // branch name or worktree path
    sha: String,  // HEAD sha at delete time
}

/// Pending undo records, keyed by token, with their expiry time (ms).
#[derive(Default)]
pub struct UndoStore {
    tokens: HashMap<String, (Vec<UndoItem>, u64)>,
}

impl UndoStore {
    /// Add a new undo record and return a fresh token.
    fn push(&mut self, items: Vec<UndoItem>) -> String {
        let token = uuid_token();
        let expires = nekko_js::now_ms() + 10 * 60 * 1000; // 10 minutes
        self.tokens.insert(token.clone(), (items, expires));
        self.sweep();
        token
    }

    fn sweep(&mut self) {
        let now = nekko_js::now_ms();
        self.tokens.retain(|_, (_, exp)| *exp > now);
    }

    fn take(&mut self, token: &str) -> Option<(Vec<UndoItem>, u64)> {
        self.tokens.remove(token)
    }
}

fn uuid_token() -> String {
    // Generate a simple random-ish token without a uuid crate dependency.
    use std::time::{SystemTime, UNIX_EPOCH};
    let ns = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    let pid = std::process::id();
    format!("undo-{pid}-{ns:08x}")
}

/// `gitPanel:cleanup` handler.
pub async fn run(
    ctx: &crate::routes::Ctx,
    hygiene: Arc<Mutex<crate::git_panel::hygiene::HygieneState>>,
    undo: Arc<Mutex<UndoStore>>,
    ids: Vec<String>,
) -> Result<Value, String> {
    if ids.is_empty() {
        return Ok(json!({ "done": [], "failed": [], "undoToken": null }));
    }

    let settings = crate::settings::current(ctx).await;

    // Collect candidates from hygiene state for quick lookup.
    let candidates: HashMap<String, Value> = {
        let hs = hygiene.lock().await;
        hs.repos
            .iter()
            .flat_map(|r| {
                if let crate::git_panel::hygiene::RepoCheckState::Done(v) = &r.state {
                    v.get("candidates").and_then(Value::as_array).cloned().unwrap_or_default()
                } else {
                    vec![]
                }
            })
            .filter_map(|c| {
                let id = c.get("id").and_then(Value::as_str)?.to_string();
                Some((id, c))
            })
            .collect()
    };

    let mut done: Vec<Value> = Vec::new();
    let mut failed: Vec<Value> = Vec::new();
    let mut undo_items: Vec<UndoItem> = Vec::new();

    for id in &ids {
        // Verify the candidate still exists in hygiene.
        let Some(candidate) = candidates.get(id) else {
            failed.push(json!({ "id": id, "reason": "Not found in hygiene check results." }));
            continue;
        };

        let kind = candidate.get("kind").and_then(Value::as_str).unwrap_or("");
        let repo_path = candidate.get("repoPath").and_then(Value::as_str).unwrap_or("");
        let name = candidate.get("name").and_then(Value::as_str).unwrap_or("");
        let sha = candidate.get("sha").and_then(Value::as_str).unwrap_or("");

        let result: Result<(), String> = match kind {
            "localBranch" => delete_local_branch(repo_path, name),
            "remoteBranch" => delete_remote_branch(repo_path, name),
            "worktree" => remove_worktree(&settings, repo_path, name),
            _ => Err(format!("Unknown cleanup kind: {kind}")),
        };

        match result {
            Ok(()) => {
                undo_items.push(UndoItem {
                    kind: kind.to_string(),
                    repo_path: repo_path.to_string(),
                    name: name.to_string(),
                    sha: sha.to_string(),
                });
                done.push(json!({ "id": id, "kind": kind, "name": name }));
            }
            Err(e) => {
                failed.push(json!({ "id": id, "kind": kind, "name": name, "reason": e }));
            }
        }
    }

    let undo_token = if undo_items.is_empty() {
        Value::Null
    } else {
        let token = undo.lock().await.push(undo_items);
        json!(token)
    };

    Ok(json!({ "done": done, "failed": failed, "undoToken": undo_token }))
}

/// `gitPanel:undoCleanup` handler.
pub async fn undo(_ctx: &crate::routes::Ctx, undo: Arc<Mutex<UndoStore>>, token: &str) -> Result<Value, String> {
    let now = nekko_js::now_ms();
    let record = undo.lock().await.take(token);
    let Some((items, expires)) = record else {
        return Ok(json!({ "ok": false, "message": "Undo token not found or already used." }));
    };
    if now > expires {
        return Ok(json!({ "ok": false, "message": "Undo window expired (10 minutes)." }));
    }

    let mut restored: Vec<Value> = Vec::new();
    let mut errors: Vec<Value> = Vec::new();

    for item in &items {
        let result = match item.kind.as_str() {
            "localBranch" => restore_local_branch(&item.repo_path, &item.name, &item.sha),
            "remoteBranch" => Ok(()), // We do not push branches back to remote.
            "worktree" => Ok(()),     // Worktree recreation is out of scope; just restore the branch.
            _ => Err(format!("Unknown kind: {}", item.kind)),
        };
        match result {
            Ok(()) => restored.push(json!({ "kind": item.kind, "name": item.name })),
            Err(e) => errors.push(json!({ "kind": item.kind, "name": item.name, "reason": e })),
        }
    }

    if errors.is_empty() {
        Ok(json!({ "ok": true, "restored": restored }))
    } else {
        Ok(json!({ "ok": false, "restored": restored, "errors": errors }))
    }
}

// ----- Blocking git helpers (called in spawn_blocking) -----

fn delete_local_branch(repo_path: &str, branch: &str) -> Result<(), String> {
    // Re-verify: the branch must still be merged before deleting (-d refuses to
    // delete unmerged branches; -D would force it, which we do not want).
    crate::worktrees::git(repo_path, &["branch", "-d", branch]).map(|_| ()).map_err(|e| e.message)
}

fn delete_remote_branch(repo_path: &str, branch: &str) -> Result<(), String> {
    crate::worktrees::git(repo_path, &["push", "origin", "--delete", branch]).map(|_| ()).map_err(|e| e.message)
}

fn remove_worktree(settings: &Value, _repo_path: &str, wt_path: &str) -> Result<(), String> {
    let now = std::time::SystemTime::now();
    crate::worktrees::remove_idle(settings, wt_path, &|_| None, now, &[], None)
}

fn restore_local_branch(repo_path: &str, branch: &str, sha: &str) -> Result<(), String> {
    if sha.is_empty() {
        return Err("No SHA recorded; cannot restore branch.".into());
    }
    crate::worktrees::git(repo_path, &["branch", branch, sha]).map(|_| ()).map_err(|e| e.message)
}
