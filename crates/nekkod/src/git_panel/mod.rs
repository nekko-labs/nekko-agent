//! Git panel: open pull requests and merge requests authored by the signed-in
//! account across GitHub and GitLab, quick merge/comment/resolve actions, and
//! a background hygiene check for stale branches and idle worktrees.
//!
//! Channels served:
//!   gitPanel:prs(force?)          -> GitPrList
//!   gitPanel:threads(url)         -> GitThreads
//!   gitPanel:comment(req)         -> GitActionResult
//!   gitPanel:resolve(req)         -> GitActionResult
//!   gitPanel:merge(req)           -> GitActionResult
//!   gitPanel:hygiene(force?)      -> GitHygiene
//!   gitPanel:cleanup(ids)         -> GitCleanupResult
//!   gitPanel:undoCleanup(token)   -> GitActionResult

mod azure;
mod bitbucket;
mod cleanup;
mod ghe;
mod gitea;
mod github;
mod gitlab;
mod hygiene;
mod threads;

use cleanup::UndoStore;
use hygiene::HygieneState;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::sync::Mutex;

/// Route a merge request to the right host by URL pattern.
async fn route_merge(ctx: &crate::routes::Ctx, settings: &Value, url: &str, method: &str, mode: &str) -> Value {
    // GitLab: /-/merge_requests/N
    if url.contains("/-/merge_requests/") {
        return gitlab::merge_mr(settings, url, method, mode)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "message": e }));
    }
    // Bitbucket: bitbucket.org/*/pull-requests/*
    if url.contains("bitbucket.org") && url.contains("/pull-requests/") {
        return bitbucket::merge_pr(settings, url, method, mode)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "message": e }));
    }
    // Azure DevOps: dev.azure.com/* or vsts.visualstudio.com/*
    if url.contains("dev.azure.com") || url.contains(".visualstudio.com") {
        return azure::merge_pr(settings, url, method, mode)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "message": e }));
    }
    // Gitea/Forgejo: /pulls/ in the path, matched against known connectors.
    if url.contains("/pulls/") {
        // Try Gitea then Forgejo.
        for kind in &["gitea", "forgejo"] {
            if let Some((_, site)) = gitea::gitea_connector(settings, kind)
                && url.starts_with(&site)
            {
                return gitea::merge_pr(settings, url, method, mode, kind)
                    .await
                    .unwrap_or_else(|e| json!({ "ok": false, "message": e }));
            }
        }
    }
    // GHE: matches the configured GHE instance site.
    if let Some((_, site)) = ghe::ghe_connector(settings)
        && url.starts_with(&site)
        && url.contains("/pull/")
    {
        return ghe::merge_pr(settings, url, method, mode)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "message": e }));
    }
    // Default: GitHub.com
    github::merge(ctx, url, method, mode).await.unwrap_or_else(|e| json!({ "ok": false, "message": e }))
}

pub const CHANNELS: &[&str] = &[
    "gitPanel:prs",
    "gitPanel:threads",
    "gitPanel:comment",
    "gitPanel:resolve",
    "gitPanel:merge",
    "gitPanel:hygiene",
    "gitPanel:cleanup",
    "gitPanel:undoCleanup",
    // Read-only summary for cross-computer hygiene (#4259); accessible to paired
    // computers via COMPUTER_ACCESS.read (not to phones).
    "gitPanel:worktreesByRepo",
];

/// Per-process state shared across all gitPanel calls.
pub struct GitPanel {
    /// GitHub and GitLab PR/MR list cache: (result JSON, timestamp_ms).
    prs_cache: Mutex<Option<(Value, u64)>>,
    /// Background hygiene check state.
    pub(crate) hygiene: Arc<Mutex<HygieneState>>,
    /// Undo tokens for cleanup operations (kept 10 min).
    pub(crate) undo: Arc<Mutex<UndoStore>>,
}

impl Default for GitPanel {
    fn default() -> Self {
        Self::new()
    }
}

impl GitPanel {
    pub fn new() -> Self {
        Self {
            prs_cache: Mutex::new(None),
            hygiene: Arc::new(Mutex::new(HygieneState::default())),
            undo: Arc::new(Mutex::new(UndoStore::default())),
        }
    }

    /// Invalidate the PR/MR list cache (called after any write operation).
    pub async fn invalidate_prs(&self) {
        *self.prs_cache.lock().await = None;
    }

    pub async fn route(&self, ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
        let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
        match channel {
            "gitPanel:prs" => {
                let force = arg(0).as_bool().unwrap_or(false);
                self.prs(ctx, force).await
            }
            "gitPanel:threads" => {
                let url = arg(0).as_str().ok_or("url required")?;
                threads::fetch(ctx, url).await
            }
            "gitPanel:comment" => {
                let req = arg(0);
                let url = req.get("url").and_then(Value::as_str).ok_or("url required")?;
                let body = req.get("body").and_then(Value::as_str).ok_or("body required")?;
                let thread_id = req.get("threadId").and_then(Value::as_str);
                let result = threads::comment(ctx, url, body, thread_id).await?;
                self.invalidate_prs().await;
                Ok(result)
            }
            "gitPanel:resolve" => {
                let req = arg(0);
                let url = req.get("url").and_then(Value::as_str).ok_or("url required")?;
                let thread_id = req.get("threadId").and_then(Value::as_str).ok_or("threadId required")?;
                let resolved = req.get("resolved").and_then(Value::as_bool).unwrap_or(true);
                let result = threads::resolve(ctx, url, thread_id, resolved).await?;
                self.invalidate_prs().await;
                Ok(result)
            }
            "gitPanel:merge" => {
                let req = arg(0);
                let url = req.get("url").and_then(Value::as_str).ok_or("url required")?;
                let method = req.get("method").and_then(Value::as_str).unwrap_or("squash");
                let mode = req.get("mode").and_then(Value::as_str).unwrap_or("now");
                let settings = crate::settings::current(ctx).await;
                let result = route_merge(ctx, &settings, url, method, mode).await;
                self.invalidate_prs().await;
                Ok(result)
            }
            "gitPanel:hygiene" => {
                let force = arg(0).as_bool().unwrap_or(false);
                hygiene::get_or_start(ctx, self.hygiene.clone(), force).await
            }
            "gitPanel:cleanup" => {
                let ids = arg(0)
                    .as_array()
                    .ok_or("ids must be an array")?
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>();
                let out = cleanup::run(ctx, self.hygiene.clone(), self.undo.clone(), ids).await;
                self.invalidate_prs().await;
                out
            }
            "gitPanel:undoCleanup" => {
                let token = arg(0).as_str().ok_or("token required")?;
                cleanup::undo(self.undo.clone(), token).await
            }
            "gitPanel:worktreesByRepo" => hygiene::worktrees_by_repo(ctx).await,
            other => Err(format!("unknown channel {other}")),
        }
    }

    /// `gitPanel:prs`: fetch the PR list (or return cached).
    async fn prs(&self, ctx: &crate::routes::Ctx, force: bool) -> Result<Value, String> {
        const TTL_MS: u64 = 60_000;
        let now = nekko_js::now_ms();
        if !force {
            let cache = self.prs_cache.lock().await;
            if let Some((ref v, ts)) = *cache
                && now.saturating_sub(ts) < TTL_MS
            {
                return Ok(v.clone());
            }
        }

        let settings = crate::settings::current(ctx).await;
        let gh_token = crate::workspace::github_token(&settings);

        // Run all hosts in parallel; a failure on one host still returns the others.
        let (gh_result, gl_result, ghe_result, gitea_result, forgejo_result, bb_result, az_result) = tokio::join!(
            github::fetch_prs(ctx, gh_token.as_deref()),
            gitlab::fetch_prs(ctx, &settings),
            ghe::fetch_prs(ctx, &settings),
            gitea::fetch_prs(ctx, &settings, "gitea"),
            gitea::fetch_prs(ctx, &settings, "forgejo"),
            bitbucket::fetch_prs(ctx, &settings),
            azure::fetch_prs(ctx, &settings),
        );

        let mut prs: Vec<Value> = Vec::new();
        let mut providers: Vec<Value> = Vec::new();
        let mut errors: Vec<Value> = Vec::new();

        match gh_result {
            Ok((gh_prs, gh_provider)) => {
                prs.extend(gh_prs);
                providers.push(gh_provider);
            }
            Err(e) => {
                providers.push(json!({ "kind": "github", "connected": false }));
                errors.push(json!({ "provider": "github", "message": e }));
            }
        }

        match gl_result {
            Ok((gl_prs, gl_provider)) => {
                prs.extend(gl_prs);
                providers.push(gl_provider);
            }
            Err(e) => {
                errors.push(json!({ "provider": "gitlab", "message": e }));
            }
        }

        for (kind, result) in [
            ("ghe", ghe_result),
            ("gitea", gitea_result),
            ("forgejo", forgejo_result),
            ("bitbucket", bb_result),
            ("azure", az_result),
        ] {
            match result {
                Ok((host_prs, host_provider)) => {
                    prs.extend(host_prs);
                    providers.push(host_provider);
                }
                Err(e) => {
                    errors.push(json!({ "provider": kind, "message": e }));
                }
            }
        }

        // Sort all PRs by updatedAt descending.
        prs.sort_by(|a, b| {
            let ta = a.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            let tb = b.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
            tb.cmp(&ta)
        });

        let result = json!({
            "providers": providers,
            "prs": prs,
            "errors": errors,
            "checkedAt": now,
        });

        *self.prs_cache.lock().await = Some((result.clone(), now));
        Ok(result)
    }
}
