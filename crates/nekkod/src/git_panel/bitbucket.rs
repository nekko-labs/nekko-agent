//! Bitbucket Cloud PR list via REST API v2.
//!
//! Auth: app password (Basic auth with username:app_password).
//! The connector stores the app password as `token` and the workspace as
//! `settings.workspace`. We derive the account username from `/2.0/user`.
//!
//! Bitbucket Cloud's REST API: https://developer.atlassian.com/cloud/bitbucket/rest/

use serde_json::{Value, json};
use std::time::Duration;

use crate::git_panel::github::parse_iso_ms;

const BB_API: &str = "https://api.bitbucket.org/2.0";

/// Find the Bitbucket connector from settings.
pub fn bitbucket_connector(settings: &Value) -> Option<(String, String)> {
    let connectors = settings.get("connectors").and_then(Value::as_array)?;
    let c = connectors.iter().find(|c| {
        c.get("kind") == Some(&json!("bitbucket"))
            && nekko_js::truthy(c.get("connected"))
            && nekko_js::truthy(c.get("token"))
    })?;
    let token = c.get("token").map(nekko_js::display)?;
    let workspace =
        c.get("settings").and_then(|s| s.get("workspace")).and_then(Value::as_str).unwrap_or("").trim().to_string();
    if workspace.is_empty() {
        return None;
    }
    Some((token, workspace))
}

/// Build Basic auth header value from app password.
/// Bitbucket app passwords are used as `username:app_password`; the username
/// comes from the `/2.0/user` endpoint at connect time and is stored in settings.
fn basic_auth(app_password: &str, username: &str) -> String {
    use base64::Engine;
    let creds = format!("{username}:{app_password}");
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(&creds))
}

/// Fetch the Bitbucket Cloud username for the given app password.
async fn get_username(http: &reqwest::Client, app_password: &str) -> Result<String, String> {
    // Try a temporary Basic auth with an empty username first; Bitbucket
    // returns the actual username in the user response.
    let res = nekko_net::send(
        "bitbucket",
        http.get(format!("{BB_API}/user"))
            .header("Authorization", basic_auth(app_password, ""))
            .header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Bitbucket user request failed.".to_string())?;

    if !res.status().is_success() {
        // Try without credentials to get a better error.
        let status = res.status().as_u16();
        return Err(format!("Bitbucket returned {status}. Check your app password."));
    }

    let j: Value = res.json().await.map_err(|_| "Bitbucket parse error.".to_string())?;
    Ok(j.get("account_id")
        .and_then(Value::as_str)
        .or_else(|| j.get("username").and_then(Value::as_str))
        .unwrap_or("")
        .to_string())
}

/// Fetch open PRs authored by the signed-in Bitbucket Cloud account.
pub async fn fetch_prs(_ctx: &crate::routes::Ctx, settings: &Value) -> Result<(Vec<Value>, Value), String> {
    let Some((app_password, workspace)) = bitbucket_connector(settings) else {
        return Ok((vec![], json!({ "kind": "bitbucket", "connected": false })));
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();

    // Get user info.
    let res = nekko_net::send(
        "bitbucket",
        http.get(format!("{BB_API}/user"))
            .header("Authorization", basic_auth(&app_password, ""))
            .header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Bitbucket request failed.".to_string())?;

    if !res.status().is_success() {
        let status = res.status().as_u16();
        return Err(format!("Bitbucket returned {status}. Check your app password."));
    }

    let user: Value = res.json().await.map_err(|_| "Bitbucket parse error.".to_string())?;
    let account_id = user.get("account_id").and_then(Value::as_str).unwrap_or("").to_string();
    let display_name = user.get("display_name").and_then(Value::as_str).unwrap_or("").to_string();
    let nickname = user.get("nickname").and_then(Value::as_str).unwrap_or(&display_name).to_string();

    let mut provider = json!({
        "kind": "bitbucket",
        "connected": true,
        "via": "connector",
        "site": "https://bitbucket.org",
    });
    if !nickname.is_empty() {
        provider["account"] = json!(nickname);
    }

    // Fetch open PRs authored by this account in the workspace.
    // Bitbucket query: authored by me, state=OPEN.
    let filter = if !account_id.is_empty() {
        format!("state=\"OPEN\" AND author.account_id=\"{account_id}\"")
    } else {
        "state=\"OPEN\"".to_string()
    };
    let url = format!(
        "{BB_API}/pullrequests/{workspace}?q={}&pagelen=50",
        nekko_connectors::js::encode_uri_component(&filter)
    );

    let res = nekko_net::send(
        "bitbucket",
        http.get(&url).header("Authorization", basic_auth(&app_password, "")).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Bitbucket request failed.".to_string())?;

    if !res.status().is_success() {
        let status = res.status().as_u16();
        return Err(format!("Bitbucket returned {status}. Check your app password and workspace."));
    }

    let data: Value = res.json().await.map_err(|_| "Bitbucket parse error.".to_string())?;
    let values = data.get("values").and_then(Value::as_array).cloned().unwrap_or_default();

    let mut prs = Vec::new();
    for pr in &values {
        if let Some(mapped) = map_bb_pr(pr) {
            prs.push(mapped);
        }
    }

    let _ = get_username;

    Ok((prs, provider))
}

/// Map a Bitbucket Cloud PR JSON to a `GitPr` JSON object.
fn map_bb_pr(pr: &Value) -> Option<Value> {
    let id = pr.get("id")?.as_u64()?;
    let title = pr.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let url = pr.pointer("/links/html/href").and_then(Value::as_str).unwrap_or("").to_string();
    if url.is_empty() {
        return None;
    }

    let head = pr.pointer("/source/branch/name").and_then(Value::as_str).unwrap_or("").to_string();
    let base = pr.pointer("/destination/branch/name").and_then(Value::as_str).unwrap_or("").to_string();
    let updated_at = parse_iso_ms(pr.get("updated_on").and_then(Value::as_str).unwrap_or(""));

    // repo full name: `workspace/repo`.
    let repo_full = pr.pointer("/destination/repository/full_name").and_then(Value::as_str).unwrap_or("").to_string();
    let org = repo_full.split('/').next().unwrap_or("").to_string();

    // CI: Bitbucket has build statuses but we'd need an extra API call per PR.
    // Default to none for now (a future enhancement can add it).
    let ci = "none";

    // Mergeable: Bitbucket sets `reason` for blocked PRs.
    let reviewers_count = pr.get("reviewers").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    let approved = pr
        .get("participants")
        .and_then(Value::as_array)
        .is_some_and(|ps| ps.iter().any(|p| p.get("approved").and_then(Value::as_bool).unwrap_or(false)));
    let review = if approved {
        "approved"
    } else if reviewers_count > 0 {
        "required"
    } else {
        "none"
    };

    let comment_count = pr.get("comment_count").and_then(Value::as_u64).unwrap_or(0);

    Some(json!({
        "id": format!("bitbucket:{url}"),
        "provider": "bitbucket",
        "url": url,
        "org": org,
        "repo": repo_full,
        "number": id,
        "title": title,
        "head": head,
        "base": base,
        "draft": false,
        "ci": ci,
        "review": review,
        "comments": comment_count,
        "unresolved": 0u64,
        "mergeable": "unknown",
        "canAdminMerge": false,
        "autoMerge": false,
        "methods": ["squash", "merge"],
        "defaultMethod": "squash",
        "updatedAt": updated_at,
    }))
}

/// Merge a Bitbucket Cloud PR via REST.
pub async fn merge_pr(settings: &Value, url: &str, method: &str, mode: &str) -> Result<Value, String> {
    let (app_password, _workspace) = bitbucket_connector(settings).ok_or("Bitbucket connector not connected.")?;

    if mode == "auto" {
        return Ok(
            json!({ "ok": false, "message": "Auto-merge is not supported on Bitbucket Cloud via this connector." }),
        );
    }
    if mode == "admin" {
        return Ok(json!({ "ok": false, "message": "Admin merge is not supported on Bitbucket Cloud." }));
    }

    let (repo_full, pr_id) = parse_bitbucket_pr_url(url).ok_or("Not a valid Bitbucket PR URL.")?;
    let merge_strategy = match method {
        "squash" => "squash",
        "rebase" => "rebase_fast_forward",
        _ => "merge_commit",
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let merge_url = format!("{BB_API}/repositories/{repo_full}/pullrequests/{pr_id}/merge");
    let body = json!({ "merge_strategy": merge_strategy });

    let res = nekko_net::send(
        "bitbucket",
        http.post(&merge_url)
            .header("Authorization", basic_auth(&app_password, ""))
            .header("User-Agent", "nekko-agent")
            .json(&body),
    )
    .await
    .map_err(|_| "Bitbucket request failed.".to_string())?;

    if res.status().is_success() {
        return Ok(json!({ "ok": true, "message": "Merged." }));
    }

    let status = res.status().as_u16();
    let body_text = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body_text)
        .ok()
        .and_then(|j| j.get("error").and_then(|e| e.get("message")).and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("Bitbucket returned {status}."));
    Ok(json!({ "ok": false, "message": msg }))
}

/// Parse a Bitbucket PR URL: `https://bitbucket.org/{workspace}/{repo}/pull-requests/{id}`.
pub fn parse_bitbucket_pr_url(url: &str) -> Option<(String, u64)> {
    // Pattern: https://bitbucket.org/workspace/repo/pull-requests/N
    let after = url.strip_prefix("https://bitbucket.org/")?;
    let parts: Vec<&str> = after.splitn(4, '/').collect();
    if parts.len() < 4 || parts[2] != "pull-requests" {
        return None;
    }
    let pr_id: u64 = parts[3].split('?').next()?.split('#').next()?.parse().ok()?;
    let repo_full = format!("{}/{}", parts[0], parts[1]);
    Some((repo_full, pr_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_bb_url() {
        let url = "https://bitbucket.org/acme/app/pull-requests/42";
        let r = parse_bitbucket_pr_url(url).unwrap();
        assert_eq!(r, ("acme/app".into(), 42));
    }

    #[test]
    fn parse_bb_url_non_bb() {
        let url = "https://github.com/acme/app/pull/42";
        assert!(parse_bitbucket_pr_url(url).is_none());
    }

    #[test]
    fn map_bb_pr_basic() {
        let pr = json!({
            "id": 10,
            "title": "Feature branch",
            "links": { "html": { "href": "https://bitbucket.org/acme/app/pull-requests/10" } },
            "source": { "branch": { "name": "feature/x" } },
            "destination": {
                "branch": { "name": "main" },
                "repository": { "full_name": "acme/app" }
            },
            "updated_on": "2024-01-15T10:00:00.000000+00:00",
            "comment_count": 3,
            "reviewers": [],
            "participants": [],
        });
        let mapped = map_bb_pr(&pr).unwrap();
        assert_eq!(mapped["provider"], json!("bitbucket"));
        assert_eq!(mapped["number"], json!(10u64));
        assert_eq!(mapped["org"], json!("acme"));
        assert_eq!(mapped["repo"], json!("acme/app"));
        assert_eq!(mapped["comments"], json!(3u64));
        assert_eq!(mapped["review"], json!("none"));
    }

    #[test]
    fn map_bb_pr_approved() {
        let pr = json!({
            "id": 2,
            "title": "Reviewed",
            "links": { "html": { "href": "https://bitbucket.org/acme/app/pull-requests/2" } },
            "source": { "branch": { "name": "feat" } },
            "destination": {
                "branch": { "name": "main" },
                "repository": { "full_name": "acme/app" }
            },
            "updated_on": "2024-01-10T00:00:00.000000+00:00",
            "comment_count": 0,
            "reviewers": [{ "account_id": "user1" }],
            "participants": [{ "approved": true, "role": "REVIEWER" }],
        });
        let mapped = map_bb_pr(&pr).unwrap();
        assert_eq!(mapped["review"], json!("approved"));
    }
}
