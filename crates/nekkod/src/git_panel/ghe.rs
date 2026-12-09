//! GitHub Enterprise Server PR list and merge via REST/GraphQL.
//!
//! GHE uses the same GraphQL API as GitHub.com but at `{site}/api/graphql`
//! and the same REST endpoints at `{site}/api/v3`. There is no gh-CLI
//! integration for GHE connectors; we always go via the token.

use serde_json::{Value, json};
use std::time::Duration;

use crate::git_panel::github::{gh_headers, map_ci_status, parse_iso_ms};

/// The GraphQL query reused from github.rs, parameterized for GHE.
const GHE_SEARCH_QUERY: &str = r#"
query {
  search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 50) {
    nodes {
      ... on PullRequest {
        url
        number
        title
        isDraft
        headRefName
        baseRefName
        updatedAt
        repository {
          nameWithOwner
          owner { login }
          squashMergeAllowed
          mergeCommitAllowed
          rebaseMergeAllowed
          viewerDefaultMergeMethod
          viewerPermission
          autoMergeAllowed
        }
        reviewDecision
        mergeable
        mergeStateStatus
        viewerCanMergeAsAdmin
        autoMergeRequest { enabledAt }
        totalCommentsCount
        reviewThreads(first: 100) { nodes { isResolved } }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first: 100) {
                  nodes {
                    __typename
                    ... on CheckRun { status conclusion }
                    ... on StatusContext { state }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  viewer { login }
}
"#;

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
        nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": GHE_SEARCH_QUERY })))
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

    let nodes = result.pointer("/data/search/nodes").and_then(Value::as_array).cloned().unwrap_or_default();

    let mut prs = Vec::new();
    for node in &nodes {
        if let Some(pr) = map_ghe_pr(node, &viewer_login, &site) {
            prs.push(pr);
        }
    }

    Ok((prs, provider))
}

/// Map a GHE GraphQL PullRequest node to a `GitPr` JSON object.
fn map_ghe_pr(node: &Value, _viewer: &str, site: &str) -> Option<Value> {
    let url = node.get("url")?.as_str()?;
    let number = node.get("number")?.as_u64()?;
    let title = node.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let draft = node.get("isDraft").and_then(Value::as_bool).unwrap_or(false);
    let head = node.get("headRefName").and_then(Value::as_str).unwrap_or("").to_string();
    let base = node.get("baseRefName").and_then(Value::as_str).unwrap_or("").to_string();
    let updated_at = parse_iso_ms(node.get("updatedAt").and_then(Value::as_str).unwrap_or(""));

    let repo = node.get("repository")?;
    let name_with_owner = repo.get("nameWithOwner").and_then(Value::as_str).unwrap_or("");
    let org = repo.get("owner").and_then(|o| o.get("login")).and_then(Value::as_str).unwrap_or("").to_string();

    let squash_ok = repo.get("squashMergeAllowed").and_then(Value::as_bool).unwrap_or(false);
    let merge_ok = repo.get("mergeCommitAllowed").and_then(Value::as_bool).unwrap_or(false);
    let rebase_ok = repo.get("rebaseMergeAllowed").and_then(Value::as_bool).unwrap_or(false);
    let mut methods: Vec<&str> = Vec::new();
    if squash_ok {
        methods.push("squash");
    }
    if merge_ok {
        methods.push("merge");
    }
    if rebase_ok {
        methods.push("rebase");
    }

    let viewer_default = repo.get("viewerDefaultMergeMethod").and_then(Value::as_str).unwrap_or("");
    let default_method = match viewer_default.to_uppercase().as_str() {
        "SQUASH" if squash_ok => "squash",
        "MERGE" if merge_ok => "merge",
        "REBASE" if rebase_ok => "rebase",
        _ => methods.first().copied().unwrap_or("merge"),
    };

    let review_decision = node.get("reviewDecision").and_then(Value::as_str).unwrap_or("");
    let review = match review_decision.to_uppercase().as_str() {
        "APPROVED" => "approved",
        "CHANGES_REQUESTED" => "changesRequested",
        "REVIEW_REQUIRED" => "required",
        _ => "none",
    };

    let gh_mergeable = node.get("mergeable").and_then(Value::as_str).unwrap_or("").to_uppercase();
    let merge_state = node.get("mergeStateStatus").and_then(Value::as_str).unwrap_or("").to_uppercase();
    let mergeable = if gh_mergeable == "CONFLICTING" {
        "conflicts"
    } else {
        match merge_state.as_str() {
            "CLEAN" | "HAS_HOOKS" | "UNSTABLE" => "clean",
            "BLOCKED" | "BEHIND" => "blocked",
            _ => {
                if gh_mergeable == "MERGEABLE" {
                    "clean"
                } else {
                    "unknown"
                }
            }
        }
    };

    let commit = node.pointer("/commits/nodes/0/commit");
    let rollup = commit.and_then(|c| c.get("statusCheckRollup"));
    let (ci, checks) = map_ci_status(rollup);

    let comments = node.get("totalCommentsCount").and_then(Value::as_u64).unwrap_or(0);
    let thread_nodes =
        node.pointer("/reviewThreads/nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let unresolved = thread_nodes.iter().filter(|t| t.get("isResolved") != Some(&json!(true))).count() as u64;

    let can_admin = node.get("viewerCanMergeAsAdmin").and_then(Value::as_bool).unwrap_or(false);
    let auto_merge = !nekko_js::nullish(node.get("autoMergeRequest").filter(|v| !v.is_null()).as_ref().map(|v| *v));

    let _ = site;

    let mut pr = json!({
        "id": format!("ghe:{url}"),
        "provider": "ghe",
        "url": url,
        "org": org,
        "repo": name_with_owner,
        "number": number,
        "title": title,
        "head": head,
        "base": base,
        "draft": draft,
        "ci": ci,
        "review": review,
        "comments": comments,
        "unresolved": unresolved,
        "mergeable": mergeable,
        "canAdminMerge": can_admin,
        "canMerge": super::github::viewer_can_merge(repo),
        "canAutoMerge": repo.get("autoMergeAllowed").and_then(Value::as_bool),
        "autoMerge": auto_merge,
        "methods": methods,
        "defaultMethod": default_method,
        "updatedAt": updated_at,
    });
    if let Some(c) = checks {
        pr["checks"] = c;
    }

    Some(pr)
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
        let pr = map_ghe_pr(&node, "", "https://github.example.com").unwrap();
        assert_eq!(pr["provider"], serde_json::json!("ghe"));
        assert_eq!(pr["number"], serde_json::json!(5u64));
        assert_eq!(pr["ci"], serde_json::json!("passing"));
        assert_eq!(pr["mergeable"], serde_json::json!("clean"));
        assert_eq!(pr["review"], serde_json::json!("approved"));
    }
}
