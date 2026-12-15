//! GitHub Enterprise Server PR list and merge via REST/GraphQL.
//!
//! GHE uses the same GraphQL API as GitHub.com but at `{site}/api/graphql`
//! and the same REST endpoints at `{site}/api/v3`. There is no gh-CLI
//! integration for GHE connectors; we always go via the token.

use serde_json::{Value, json};
use std::time::Duration;

use super::github::{GH_SEARCH_QUERY, gh_headers, search_prs};

/// Find the GHE connector from settings: returns (token, site) or None.
pub fn ghe_connector(settings: &Value) -> Option<(String, String)> {
    let connectors = settings.get("connectors").and_then(Value::as_array)?;
    let c = connectors.iter().find(|c| {
        c.get("kind") == Some(&json!("ghe")) && nekko_js::truthy(c.get("connected")) && nekko_js::truthy(c.get("token"))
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

/// Fetch all open PRs authored by the signed-in GHE account.
/// Returns `(prs, provider_status)` or an error string.
pub async fn fetch_prs(_ctx: &crate::routes::Ctx, settings: &Value) -> Result<(Vec<Value>, Value), String> {
    let Some((token, site)) = ghe_connector(settings) else {
        return Ok((vec![], json!({ "kind": "ghe", "connected": false })));
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();
    let graphql_url = format!("{site}/api/graphql");
    let headers = gh_headers(&token);

    let res =
        nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": GH_SEARCH_QUERY })))
            .await
            .map_err(|_| "GitHub Enterprise Server request failed.".to_string())?;

    if !res.status().is_success() {
        let status = res.status().as_u16();
        return Err(format!("GitHub Enterprise Server returned {status}. Check your token and instance URL."));
    }

    let result: Value = res.json().await.map_err(|_| "GitHub Enterprise Server parse error.".to_string())?;

    let viewer_login = result.pointer("/data/viewer/login").and_then(Value::as_str).unwrap_or("").to_string();

    let mut provider = json!({
        "kind": "ghe",
        "connected": true,
        "via": "connector",
        "site": site,
    });
    if !viewer_login.is_empty() {
        provider["account"] = json!(viewer_login);
    }

    Ok((search_prs(&result, "ghe"), provider))
}

/// Merge a GHE PR via GraphQL.
pub async fn merge_pr(settings: &Value, url: &str, method: &str, mode: &str) -> Result<Value, String> {
    let (token, site) = ghe_connector(settings).ok_or("GitHub Enterprise Server connector not connected.")?;

    if mode == "admin" {
        return Ok(
            json!({ "ok": false, "message": "Admin merge via API is not supported for GHE through this connector. Open the PR in your browser to merge as an admin." }),
        );
    }

    // Parse owner/repo/number from URL.
    let parsed = parse_ghe_pr_url(url, &site);
    let (owner, repo, number) = parsed.ok_or("Not a valid GitHub Enterprise PR URL.")?;

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let graphql_url = format!("{site}/api/graphql");
    let headers = gh_headers(&token);

    let gh_method = match method {
        "merge" => "MERGE",
        "rebase" => "REBASE",
        _ => "SQUASH",
    };

    if mode == "auto" {
        let id_query = format!(
            r#"query {{ repository(owner:"{owner}", name:"{repo}") {{ pullRequest(number:{number}) {{ id }} }} }}"#
        );
        let id_res = nekko_net::send(
            "ghe",
            http.post(&graphql_url).headers(headers.clone()).json(&json!({ "query": id_query })),
        )
        .await
        .map_err(|_| "GHE request failed.".to_string())?;
        let id_json: Value = id_res.json().await.map_err(|_| "GHE parse error.".to_string())?;
        let pr_id = id_json
            .pointer("/data/repository/pullRequest/id")
            .and_then(Value::as_str)
            .ok_or("Could not get PR id.")?
            .to_string();

        let mutation = format!(
            r#"mutation {{ enablePullRequestAutoMerge(input:{{ pullRequestId:"{pr_id}", mergeMethod:{gh_method} }}) {{ clientMutationId }} }}"#
        );
        let res = nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": mutation })))
            .await
            .map_err(|_| "GHE request failed.".to_string())?;
        let j: Value = res.json().await.map_err(|_| "GHE parse error.".to_string())?;
        if j.get("errors").is_some() {
            let msg =
                j.pointer("/errors/0/message").and_then(Value::as_str).unwrap_or("GHE auto-merge failed.").to_string();
            return Ok(json!({ "ok": false, "message": msg }));
        }
        return Ok(json!({ "ok": true, "message": "Auto-merge enabled." }));
    }

    let mutation = format!(
        r#"mutation {{ mergePullRequest(input:{{ pullRequestId:"PLACEHOLDER", mergeMethod:{gh_method} }}) {{ pullRequest {{ merged }} }} }}"#
    );
    // Use REST endpoint for immediate merge (simpler than getting id first).
    let rest_url = format!("{site}/api/v3/repos/{owner}/{repo}/pulls/{number}/merge");
    let body = json!({ "merge_method": method });
    let res = nekko_net::send("ghe", http.put(&rest_url).headers(headers).json(&body))
        .await
        .map_err(|_| "GHE request failed.".to_string())?;

    let _ = mutation;

    if res.status().is_success() {
        return Ok(json!({ "ok": true, "message": "Merged." }));
    }
    let status = res.status().as_u16();
    let body_text = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body_text)
        .ok()
        .and_then(|j| j.get("message").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("GHE returned {status}."));
    Ok(json!({ "ok": false, "message": msg }))
}

/// Parse a GHE PR URL: `{site}/{owner}/{repo}/pull/{number}`.
pub fn parse_ghe_pr_url(url: &str, site: &str) -> Option<(String, String, u64)> {
    let site = site.trim_end_matches('/');
    let after = url.strip_prefix(site)?;
    // Pattern: /owner/repo/pull/N
    let parts: Vec<&str> = after.trim_start_matches('/').splitn(4, '/').collect();
    if parts.len() < 4 || parts[2] != "pull" {
        return None;
    }
    let number: u64 = parts[3].split('?').next()?.split('#').next()?.parse().ok()?;
    Some((parts[0].to_string(), parts[1].to_string(), number))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ghe_url() {
        let site = "https://github.example.com";
        let url = "https://github.example.com/acme/app/pull/42";
        let r = parse_ghe_pr_url(url, site).unwrap();
        assert_eq!(r, ("acme".into(), "app".into(), 42));
    }

    #[test]
    fn parse_ghe_url_non_ghe() {
        let site = "https://github.example.com";
        let url = "https://github.com/acme/app/pull/42";
        assert!(parse_ghe_pr_url(url, site).is_none());
    }

    #[test]
    fn map_ghe_pr_basic() {
        let node = serde_json::json!({
            "url": "https://github.example.com/acme/app/pull/5",
            "number": 5,
            "title": "Fix login",
            "isDraft": false,
            "headRefName": "fix/login",
            "baseRefName": "main",
            "updatedAt": "2024-01-15T10:30:00Z",
            "repository": {
                "nameWithOwner": "acme/app",
                "owner": { "login": "acme" },
                "squashMergeAllowed": true,
                "mergeCommitAllowed": true,
                "rebaseMergeAllowed": false,
                "viewerDefaultMergeMethod": "SQUASH",
            },
            "reviewDecision": "APPROVED",
            "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN",
            "viewerCanMergeAsAdmin": false,
            "autoMergeRequest": null,
            "totalCommentsCount": 2,
            "reviewThreads": { "nodes": [] },
            "commits": { "nodes": [{ "commit": { "statusCheckRollup": { "state": "SUCCESS", "contexts": { "nodes": [{ "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS" }] } } } }] },
        });
        let result = json!({ "data": { "search": { "nodes": [null, {}, node] } } });
        let prs = search_prs(&result, "ghe");
        assert_eq!(prs.len(), 1);
        let pr = &prs[0];
        assert_eq!(pr["id"], "ghe:https://github.example.com/acme/app/pull/5");
        assert_eq!(pr["provider"], serde_json::json!("ghe"));
        assert_eq!(pr["number"], serde_json::json!(5u64));
        assert_eq!(pr["ci"], serde_json::json!("passing"));
        assert_eq!(pr["mergeable"], serde_json::json!("clean"));
        assert_eq!(pr["review"], serde_json::json!("approved"));
    }
}
