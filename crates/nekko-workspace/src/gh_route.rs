//! How `gh` runs for PR reads and actions (the Git page, PR chips, merges).
//!
//! Bare, it uses whatever login `gh` has on this computer. When Nekko Agent is
//! paired with Hypergate, the daemon installs a router that names the
//! Hypergate CLI, and every `gh` call becomes
//! `hypergate run --agent nekko-agent --with <github credential> -- gh ...`:
//! Hypergate puts the token in gh's environment only, so the daemon never
//! holds it, and the pairing's grants in Hypergate decide what gh can do.
//! The credential is the GitHub one Hypergate permits this agent (read from
//! `hypergate cred ls --json`, which lists metadata, never values), so the
//! other keys Hypergate allows Nekko Agent never reach gh.

use crate::proc::{Output, guard, run, run_env};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// The agent Nekko Agent is paired with Hypergate as (the key it claims its token under).
pub const HYPERGATE_AGENT: &str = "nekko-agent";

/// Hypergate is paired but lets Nekko Agent use no GitHub credential.
pub const NO_GRANT: &str = "Hypergate has not allowed Nekko Agent a GitHub credential. \
In Hypergate, open Agents, choose Nekko Agent and allow a GitHub credential.";

/// gh is not signed in and nothing else gives it a token.
pub const SIGNED_OUT: &str = "The GitHub CLI is not signed in on this computer. \
Connect GitHub on the Connectors page, or pair Hypergate and allow Nekko Agent a GitHub credential.";

type Router = Box<dyn Fn() -> Option<PathBuf> + Send + Sync>;

/// Which way `gh` runs, and the Hypergate credential last found to work.
#[derive(Default)]
pub struct GhRoute {
    router: OnceLock<Router>,
    /// `(hypergate CLI, credential id)` that last worked.
    credential: tokio::sync::Mutex<Option<(String, String)>>,
    /// Why the last call through Hypergate failed, until one succeeds.
    problem: Mutex<Option<String>>,
}

impl GhRoute {
    /// Install the router: the Hypergate CLI while the pairing is on, else
    /// `None` for bare gh. Set once; later calls are ignored.
    pub fn set_router(&self, router: impl Fn() -> Option<PathBuf> + Send + Sync + 'static) {
        let _ = self.router.set(Box::new(router));
    }

    /// The Hypergate CLI gh runs through right now, if any.
    pub fn hypergate(&self) -> Option<PathBuf> {
        self.router.get().and_then(|r| r())
    }

    /// Why the last call through Hypergate failed, while it still does.
    pub fn problem(&self) -> Option<String> {
        self.hypergate()?;
        self.problem.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn note(&self, problem: Option<String>) {
        *self.problem.lock().unwrap_or_else(|e| e.into_inner()) = problem;
    }

    /// Run `gh args`, through Hypergate when paired. The answer's stderr says
    /// what to do when gh had no login (see [`explain`]). `missing` is set only
    /// when gh itself is not installed, never because Hypergate is down.
    pub async fn run(&self, gh: &str, args: &[&str], timeout: Duration, cwd: Option<&str>, max: usize) -> Output {
        let Some(cli) = self.hypergate() else {
            let mut out = run(gh, args, timeout, cwd, max).await;
            out.stderr = explain(&out.stderr, false);
            return out;
        };
        let cli = cli.to_string_lossy().into_owned();
        let id = match self.credential(&cli, gh).await {
            Ok(id) => id,
            Err(message) => {
                self.note(Some(message.clone()));
                return Output { ok: false, stdout: String::new(), stderr: message, missing: false };
            }
        };
        let mut full = vec!["run", "--agent", HYPERGATE_AGENT, "--with", &id, "--", gh];
        full.extend_from_slice(args);
        // gh runs git in the folder whichever way it is started.
        let env = match cwd {
            Some(dir) => guard(gh, dir, args, &[]).await,
            None => Vec::new(),
        };
        let mut out = run_env(&cli, &full, timeout, cwd, max, env).await;
        if refused(&out.stderr) {
            // The grant changed in Hypergate: find the credential again next time.
            *self.credential.lock().await = None;
        }
        out.missing = gh_not_found(&out.stderr);
        let hypergate_failed = !out.ok && out.stderr.lines().any(|l| l.starts_with("hypergate:"));
        out.stderr = explain(&out.stderr, true);
        self.note(hypergate_failed.then(|| out.stderr.clone()));
        out
    }

    /// The GitHub credential Hypergate permits this agent: each GitHub one in
    /// the vault, most recently used first, tried with `gh --version` until
    /// one is permitted. Remembered until Hypergate refuses it.
    async fn credential(&self, cli: &str, gh: &str) -> Result<String, String> {
        let mut held = self.credential.lock().await;
        if let Some((at, id)) = held.as_ref()
            && at == cli
        {
            return Ok(id.clone());
        }
        let listed = run(cli, &["cred", "ls", "--json"], Duration::from_secs(15), None, 1024 * 1024).await;
        if !listed.ok {
            return Err(explain(&listed.stderr, true));
        }
        let ids = github_credentials(&serde_json::from_str(&listed.stdout).unwrap_or(Value::Null));
        for id in ids {
            let probe = run(
                cli,
                &["run", "--agent", HYPERGATE_AGENT, "--with", &id, "--", gh, "--version"],
                Duration::from_secs(15),
                None,
                64 * 1024,
            )
            .await;
            if probe.ok {
                *held = Some((cli.to_string(), id.clone()));
                return Ok(id);
            }
            if gh_not_found(&probe.stderr) {
                // The credential is fine; the real call reports gh missing.
                return Ok(id);
            }
            if !refused(&probe.stderr) {
                return Err(explain(&probe.stderr, true));
            }
        }
        Err(NO_GRANT.into())
    }
}

/// The ids of GitHub credentials in `hypergate cred ls --json`, most recently used first.
pub fn github_credentials(listing: &Value) -> Vec<String> {
    let mut found: Vec<(&str, &str)> = listing
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| {
            c.get("service").and_then(Value::as_str) == Some("github")
                || matches!(c.get("envVar").and_then(Value::as_str), Some("GH_TOKEN" | "GITHUB_TOKEN"))
        })
        .filter_map(|c| {
            let id = c.get("id").and_then(Value::as_str).filter(|id| !id.is_empty())?;
            Some((id, c.get("lastUsedAt").and_then(Value::as_str).unwrap_or("")))
        })
        .collect();
    // ISO timestamps sort as text; never-used ones go last.
    found.sort_by(|a, b| b.1.cmp(a.1));
    found.into_iter().map(|(id, _)| id.to_string()).collect()
}

/// Hypergate refused this agent or this credential.
fn refused(stderr: &str) -> bool {
    stderr.contains("not permitted") || stderr.contains("unknown_agent")
}

/// Hypergate could not find gh to run.
fn gh_not_found(stderr: &str) -> bool {
    stderr.lines().any(|l| l.starts_with("hypergate: could not find `"))
}

/// gh's or Hypergate's stderr, said for the person reading the Git page:
/// Hypergate's progress line dropped, a refusal or a signed-out gh turned
/// into what to do. Anything else (rate limits included) is left as it was.
pub fn explain(stderr: &str, via_hypergate: bool) -> String {
    if refused(stderr) {
        return NO_GRANT.into();
    }
    if stderr.contains("gh auth login") {
        return if via_hypergate { NO_GRANT } else { SIGNED_OUT }.into();
    }
    if !via_hypergate {
        return stderr.to_string();
    }
    let kept: Vec<&str> = stderr.lines().filter(|l| !l.starts_with("hypergate run: injecting")).collect();
    match kept.iter().find_map(|l| l.strip_prefix("hypergate:")) {
        Some(why) if !gh_not_found(stderr) => format!("Hypergate could not run gh: {}", why.trim()),
        _ => kept.join("\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn picks_github_credentials_most_recent_first() {
        let listing = json!({ "ok": true, "data": [
            { "id": "fly", "service": "fly", "envVar": "FLY_API_TOKEN", "lastUsedAt": "2026-12-09T00:00:00Z" },
            { "id": "gh-old", "service": "github", "envVar": "GH_TOKEN", "lastUsedAt": "2026-11-01T00:00:00Z" },
            { "id": "gh-never", "service": "github", "envVar": "GH_TOKEN" },
            { "id": "gh-new", "service": "github", "envVar": "GH_TOKEN", "lastUsedAt": "2026-12-08T00:00:00Z" },
            { "id": "custom", "service": "other", "envVar": "GITHUB_TOKEN", "lastUsedAt": "2026-10-01T00:00:00Z" },
        ]});
        assert_eq!(github_credentials(&listing), ["gh-new", "gh-old", "custom", "gh-never"]);
        assert!(github_credentials(&json!({ "ok": false })).is_empty());
    }

    #[test]
    fn a_signed_out_gh_says_what_to_do() {
        let gh = "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n";
        assert_eq!(explain(gh, false), SIGNED_OUT);
        assert_eq!(explain(gh, true), NO_GRANT);
    }

    #[test]
    fn hypergate_refusals_and_failures_are_explained() {
        let refused = "hypergate: /api/credentials/resolve failed (403): not permitted: github-x\n";
        assert_eq!(explain(refused, true), NO_GRANT);
        assert_eq!(explain("hypergate: /api/credentials/resolve failed (404): unknown_agent", true), NO_GRANT);
        assert_eq!(
            explain("hypergate: daemon not reachable at http://localhost:7777\n", true),
            "Hypergate could not run gh: daemon not reachable at http://localhost:7777"
        );
    }

    #[test]
    fn hypergate_progress_is_dropped_and_gh_errors_kept() {
        let out = "hypergate run: injecting 1 credential(s) into `gh`\nGraphQL: Could not resolve to a PullRequest\n";
        assert_eq!(explain(out, true), "GraphQL: Could not resolve to a PullRequest");
        let missing = "hypergate: could not find `gh` on PATH";
        assert!(gh_not_found(missing));
        assert_eq!(explain(missing, true), missing);
        // Bare gh's own errors, rate limits included, are untouched.
        let limited = "API rate limit exceeded for user ID 1.\n";
        assert_eq!(explain(limited, false), limited);
    }

    #[tokio::test]
    async fn without_a_router_gh_runs_bare() {
        let route = GhRoute::default();
        assert!(route.hypergate().is_none());
        let out = route.run("nekko-no-such-gh", &["--version"], Duration::from_secs(5), None, 1024).await;
        assert!(out.missing && !out.ok);
        assert!(route.problem().is_none());
    }
}
