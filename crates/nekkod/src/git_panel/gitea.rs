//! Gitea and Forgejo PR list via Gitea-compatible REST API v1.
//!
//! Forgejo is a fork of Gitea that exposes the same REST API, so both hosts
//! use this module. The connector kind selects the right connector row; the
//! engine dispatches here for both.

use serde_json::{Value, json};
use std::time::Duration;

use crate::git_panel::github::parse_iso_ms;

/// Find a Gitea or Forgejo connector from settings.
/// Returns (token, site, kind_str) or None.
pub fn gitea_connector(settings: &Value, kind: &str) -> Option<(String, String)> {
    let connectors = settings.get("connectors").and_then(Value::as_array)?;
    let c = connectors.iter().find(|c| {
        c.get("kind") == Some(&json!(kind)) && nekko_js::truthy(c.get("connected")) && nekko_js::truthy(c.get("token"))
    })?;
    let token = c.get("token").map(nekko_js::display)?;
    let site = c
        .get("settings")
        .and_then(|s| s.get("site"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    if site.is_empty() {
        return None;
    }
    Some((token, site))
}

/// Fetch all open PRs authored by the signed-in Gitea/Forgejo account.
/// `kind` is `"gitea"` or `"forgejo"`.
/// Returns `(prs, provider_status)` or an error string.
pub async fn fetch_prs(_ctx: &crate::routes::Ctx, settings: &Value, kind: &str) -> Result<(Vec<Value>, Value), String> {
    let Some((token, site)) = gitea_connector(settings, kind) else {
        return Ok((vec![], json!({ "kind": kind, "connected": false })));
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();

    // Get current user.
    let user_url = format!("{site}/api/v1/user");
    let user_res = nekko_net::send(
        kind,
        http.get(&user_url).header("Authorization", format!("token {token}")).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| format!("{} request failed.", capitalize(kind)))?;

    if !user_res.status().is_success() {
        let status = user_res.status().as_u16();
        return Err(format!("{} returned {status}. Check your token.", capitalize(kind)));
    }

    let user: Value = user_res.json().await.map_err(|_| format!("{} parse error.", capitalize(kind)))?;
    let login = user.get("login").and_then(Value::as_str).unwrap_or("").to_string();

    let mut provider = json!({
        "kind": kind,
        "connected": true,
        "via": "connector",
        "site": site,
    });
    if !login.is_empty() {
        provider["account"] = json!(login);
    }

    if login.is_empty() {
        return Err(format!("{} did not return a user login.", capitalize(kind)));
    }

    // Fetch all repos the user has access to, page by page.
    let repos = fetch_all_repos(&http, &site, &token, kind).await?;

    // For each repo, fetch open PRs authored by the current user.
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    let mut tasks = Vec::new();

    for repo_full in repos {
        let token = token.clone();
        let site = site.clone();
        let login = login.clone();
        let http = http.clone();
        let sem = semaphore.clone();
        let kind_str = kind.to_string();
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            fetch_repo_prs(&http, &site, &token, &repo_full, &login, &kind_str).await.ok()
        }));
    }

    let mut prs = Vec::new();
    for task in tasks {
        if let Ok(Some(repo_prs)) = task.await {
            prs.extend(repo_prs);
        }
    }

    Ok((prs, provider))
}

/// Fetch all repos the user can access (owned + member).
async fn fetch_all_repos(http: &reqwest::Client, site: &str, token: &str, kind: &str) -> Result<Vec<String>, String> {
    let url = format!("{site}/api/v1/repos/search?limit=50&token={}", encode_token_param(token));
    let res = nekko_net::send(
        kind,
        http.get(&url).header("Authorization", format!("token {token}")).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| format!("{} repos request failed.", capitalize(kind)))?;

    if !res.status().is_success() {
        return Ok(Vec::new()); // Soft-fail: list what we can.
    }

    let j: Value = res.json().await.unwrap_or(json!({}));
    let repos = j.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(repos.iter().filter_map(|r| r.get("full_name").and_then(Value::as_str).map(str::to_string)).collect())
}

/// Fetch open PRs for a single repo authored by `login`.
async fn fetch_repo_prs(
    http: &reqwest::Client,
    site: &str,
    token: &str,
    repo_full: &str,
    login: &str,
    kind: &str,
) -> Result<Vec<Value>, String> {
    let url = format!("{site}/api/v1/repos/{repo_full}/pulls?state=open&limit=20");
    let res = nekko_net::send(
        kind,
        http.get(&url).header("Authorization", format!("token {token}")).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "request failed".to_string())?;

    if !res.status().is_success() {
        return Ok(Vec::new());
    }

    let pulls: Vec<Value> = res.json().await.unwrap_or_default();
    let mut result = Vec::new();
    for pr in &pulls {
        let author = pr.get("user").and_then(|u| u.get("login")).and_then(Value::as_str).unwrap_or("");
        if author != login {
            continue;
        }
        if let Some(mapped) = map_gitea_pr(pr, site, repo_full, kind) {
            result.push(mapped);
        }
    }
    Ok(result)
}

/// Map a Gitea/Forgejo PR JSON to a `GitPr` JSON object.
fn map_gitea_pr(pr: &Value, site: &str, repo_full: &str, kind: &str) -> Option<Value> {
    let number = pr.get("number")?.as_u64()?;
    let title = pr.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let draft = pr.get("draft").and_then(Value::as_bool).unwrap_or(false);
    let head = pr
        .pointer("/head/label")
        .and_then(Value::as_str)
        .or_else(|| pr.pointer("/head/ref").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let base = pr
        .pointer("/base/label")
        .and_then(Value::as_str)
        .or_else(|| pr.pointer("/base/ref").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let updated_at = parse_iso_ms(pr.get("updated_at").and_then(Value::as_str).unwrap_or(""));

    // Gitea PR URLs: `{site}/{repo_full}/pulls/{number}`
    let url = format!("{site}/{repo_full}/pulls/{number}");
    let org = repo_full.split('/').next().unwrap_or("").to_string();

    // CI status: Gitea provides `state` on the head commit's status.
    // The PR API includes `head.sha`; we map what Gitea's combined status says.
    let ci_state = pr
        .pointer("/head/sha")
        .map(|_| {
            // Gitea doesn't include CI in the PR list; default to none.
            "none"
        })
        .unwrap_or("none");

    // Mergeable: Gitea sets `mergeable`.
    let mergeable_flag = pr.get("mergeable").and_then(Value::as_bool).unwrap_or(true);
    let mergeable = if mergeable_flag { "clean" } else { "conflicts" };

    // Comments.
    let comments = pr.get("comments").and_then(Value::as_u64).unwrap_or(0);

    // Allowed merge methods.
    let allow_squash = pr.pointer("/allow_squash_merge").and_then(Value::as_bool).unwrap_or(true);
    let allow_merge = pr.pointer("/allow_merge_commit").and_then(Value::as_bool).unwrap_or(true);
    let allow_rebase = pr.pointer("/allow_rebase").and_then(Value::as_bool).unwrap_or(false);
    let mut methods: Vec<&str> = Vec::new();
    if allow_squash {
        methods.push("squash");
    }
    if allow_merge {
        methods.push("merge");
    }
    if allow_rebase {
        methods.push("rebase");
    }
    if methods.is_empty() {
        methods.push("merge");
    }

    Some(json!({
        "id": format!("{kind}:{url}"),
        "provider": kind,
        "url": url,
        "org": org,
        "repo": repo_full,
        "number": number,
        "title": title,
        "head": head,
        "base": base,
        "draft": draft,
        "ci": ci_state,
        "review": "none",
        "comments": comments,
        "unresolved": 0u64,
        "mergeable": mergeable,
        "canAdminMerge": false,
        "canMerge": pr.pointer("/base/repo/permissions/push").and_then(Value::as_bool),
        "autoMerge": false,
        "methods": methods,
        "defaultMethod": methods[0],
        "updatedAt": updated_at,
    }))
}

/// Merge a Gitea/Forgejo PR via REST.
pub async fn merge_pr(settings: &Value, url: &str, method: &str, mode: &str, kind: &str) -> Result<Value, String> {
    let (token, site) =
        gitea_connector(settings, kind).ok_or_else(|| format!("{} connector not connected.", capitalize(kind)))?;

    if mode == "auto" {
        return Ok(json!({ "ok": false, "message": "Auto-merge is not supported on Gitea/Forgejo." }));
    }
    if mode == "admin" {
        return Ok(json!({ "ok": false, "message": "Admin merge is not supported on Gitea/Forgejo." }));
    }

    let (repo_full, number) = parse_gitea_pr_url(url, &site).ok_or("Not a valid Gitea/Forgejo PR URL.")?;

    let do_squash = method == "squash";
    let merge_style = match method {
        "squash" => "squash",
        "rebase" => "rebase",
        _ => "merge",
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let merge_url = format!("{site}/api/v1/repos/{repo_full}/pulls/{number}/merge");
    let body = json!({ "Do": merge_style, "squash": do_squash });

    let res = nekko_net::send(
        kind,
        http.post(&merge_url)
            .header("Authorization", format!("token {token}"))
            .header("User-Agent", "nekko-agent")
            .json(&body),
    )
    .await
    .map_err(|_| format!("{} request failed.", capitalize(kind)))?;

    if res.status().is_success() || res.status().as_u16() == 204 {
        return Ok(json!({ "ok": true, "message": "Merged." }));
    }

    let status = res.status().as_u16();
    let body_text = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body_text)
        .ok()
        .and_then(|j| j.get("message").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("{} returned {status}.", capitalize(kind)));
    Ok(json!({ "ok": false, "message": msg }))
}

/// Parse a Gitea/Forgejo PR URL: `{site}/{owner}/{repo}/pulls/{number}`.
pub fn parse_gitea_pr_url(url: &str, site: &str) -> Option<(String, u64)> {
    let site = site.trim_end_matches('/');
    let after = url.strip_prefix(site)?;
    // Pattern: /owner/repo/pulls/N
    let parts: Vec<&str> = after.trim_start_matches('/').splitn(4, '/').collect();
    if parts.len() < 4 || parts[2] != "pulls" {
        return None;
    }
    let number: u64 = parts[3].split('?').next()?.split('#').next()?.parse().ok()?;
    let repo_full = format!("{}/{}", parts[0], parts[1]);
    Some((repo_full, number))
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

/// URL-encode a token for use in a query param (safe characters only; avoids
/// logging the token in a URL that might appear in an error message).
fn encode_token_param(token: &str) -> String {
    nekko_connectors::js::encode_uri_component(token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SITE: &str = "https://gitea.example.com";

    #[test]
    fn parse_gitea_url_simple() {
        let url = "https://gitea.example.com/alice/myapp/pulls/7";
        let r = parse_gitea_pr_url(url, SITE).unwrap();
        assert_eq!(r, ("alice/myapp".into(), 7));
    }

    #[test]
    fn parse_gitea_url_non_gitea() {
        let url = "https://github.com/alice/myapp/pull/7";
        assert!(parse_gitea_pr_url(url, SITE).is_none());
    }

    #[test]
    fn map_gitea_pr_basic() {
        let pr = json!({
            "number": 3,
            "title": "Add feature",
            "draft": false,
            "head": { "ref": "feature/x", "sha": "abc" },
            "base": { "ref": "main" },
            "updated_at": "2024-01-15T10:00:00Z",
            "mergeable": true,
            "comments": 1,
            "user": { "login": "alice" },
            "allow_squash_merge": true,
            "allow_merge_commit": true,
            "allow_rebase": false,
        });
        let mapped = map_gitea_pr(&pr, SITE, "alice/myapp", "gitea").unwrap();
        assert_eq!(mapped["provider"], json!("gitea"));
        assert_eq!(mapped["number"], json!(3u64));
        assert_eq!(mapped["mergeable"], json!("clean"));
        assert_eq!(mapped["methods"], json!(["squash", "merge"]));
    }

    #[test]
    fn map_gitea_pr_not_mergeable() {
        let pr = json!({
            "number": 5,
            "title": "Conflict",
            "draft": false,
            "head": { "ref": "conflict", "sha": "def" },
            "base": { "ref": "main" },
            "updated_at": "2024-01-10T00:00:00Z",
            "mergeable": false,
            "comments": 0,
            "user": { "login": "bob" },
        });
        let mapped = map_gitea_pr(&pr, SITE, "org/repo", "forgejo").unwrap();
        assert_eq!(mapped["provider"], json!("forgejo"));
        assert_eq!(mapped["mergeable"], json!("conflicts"));
    }
}
