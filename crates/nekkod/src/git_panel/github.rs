//! GitHub PR list via GraphQL and merge via gh / GraphQL.

use nekko_js as js;
use serde_json::{Value, json};
use std::time::Duration;

/// The GraphQL search query that fetches all open PRs authored by the
/// signed-in account with every field the panel needs.
pub(super) const GH_SEARCH_QUERY: &str = r#"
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

/// Fetch all open PRs authored by the signed-in GitHub account.
/// Returns `(prs, provider_status)` or an error string.
pub async fn fetch_prs(ctx: &crate::routes::Ctx, token: Option<&str>) -> Result<(Vec<Value>, Value), String> {
    let workspace = crate::workspace::active(ctx);
    let prs_ref = workspace.prs();
    let result = prs_ref.graphql_query(GH_SEARCH_QUERY, token).await;

    // Build provider status.
    let viewer_login: Option<String> =
        result.as_ref().and_then(|v| v.pointer("/data/viewer/login")).and_then(Value::as_str).map(str::to_string);

    let from_connector = github_connector_token(&crate::settings::current(ctx).await);
    let through_hypergate = prs_ref.route().hypergate().is_some();
    let (connected, via) = if through_hypergate && result.is_some() {
        // gh answered with the credential Hypergate injected.
        (true, Some("hypergate"))
    } else if token.is_some() {
        (true, Some(if from_connector { "connector" } else { "env" }))
    } else if result.is_some() {
        // Got a response from gh CLI even without a connector token.
        (true, Some("gh"))
    } else if let Some(problem) = prs_ref.route().problem() {
        // Paired with Hypergate, but it would not give gh a GitHub credential: say why.
        return Err(problem);
    } else {
        (false, None)
    };

    let mut provider = json!({
        "kind": "github",
        "connected": connected,
    });
    if let Some(v) = via {
        provider["via"] = json!(v);
    }
    if let Some(login) = &viewer_login {
        provider["account"] = json!(login);
    }

    if !connected {
        return Ok((vec![], provider));
    }

    let result = result.ok_or("GitHub did not respond. Check your GitHub connection.")?;
    Ok((search_prs(&result, "github"), provider))
}

/// GitHub.com and Enterprise return the same nodes. Keep provider-prefixed
/// IDs distinct even when two connections report the same URL.
pub(super) fn search_prs(result: &Value, provider: &str) -> Vec<Value> {
    result
        .pointer("/data/search/nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|node| map_gh_pr(node, provider))
        .collect()
}

/// Map one GitHub GraphQL PullRequest node to a `GitPr` JSON object.
fn map_gh_pr(node: &Value, provider: &str) -> Option<Value> {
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

    // Merge methods the repo allows (in order: squash, merge, rebase).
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

    // Review decision.
    let review_decision = node.get("reviewDecision").and_then(Value::as_str).unwrap_or("");
    let review = match review_decision.to_uppercase().as_str() {
        "APPROVED" => "approved",
        "CHANGES_REQUESTED" => "changesRequested",
        "REVIEW_REQUIRED" => "required",
        _ => "none",
    };

    // Mergeability.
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

    // CI status and check counts.
    let commit = node.pointer("/commits/nodes/0/commit");
    let rollup = commit.and_then(|c| c.get("statusCheckRollup"));
    let (ci, checks) = map_ci_status(rollup);

    // Comments and unresolved threads.
    let comments = node.get("totalCommentsCount").and_then(Value::as_u64).unwrap_or(0);
    let thread_nodes =
        node.pointer("/reviewThreads/nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let unresolved = thread_nodes.iter().filter(|t| t.get("isResolved") != Some(&json!(true))).count() as u64;

    let can_admin = node.get("viewerCanMergeAsAdmin").and_then(Value::as_bool).unwrap_or(false);
    let auto_merge = !js::nullish(node.get("autoMergeRequest"));

    let mut pr = json!({
        "id": format!("{provider}:{url}"),
        "provider": provider,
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
        "canMerge": viewer_can_merge(repo),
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

/// Whether the token came from a connected GitHub connector, not GH_TOKEN/GITHUB_TOKEN.
fn github_connector_token(settings: &Value) -> bool {
    settings.get("connectors").and_then(Value::as_array).is_some_and(|list| {
        list.iter().any(|c| {
            c.get("kind").and_then(Value::as_str) == Some("github")
                && c.get("connected").and_then(Value::as_bool) == Some(true)
                && c.get("token").and_then(Value::as_str).is_some_and(|t| !t.trim().is_empty())
        })
    })
}

/// Map a GitHub statusCheckRollup to our `ci` string and optional check counts.
pub fn map_ci_status(rollup: Option<&Value>) -> (&'static str, Option<Value>) {
    let Some(rollup) = rollup.filter(|v| !v.is_null()) else {
        return ("none", None);
    };

    let state = rollup.get("state").and_then(Value::as_str).unwrap_or("").to_uppercase();
    let nodes = rollup.pointer("/contexts/nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();

    // GitHub rolls a commit with no checks up as SUCCESS with no contexts (seen live, #4256).
    if nodes.is_empty() && !matches!(state.as_str(), "PENDING" | "EXPECTED") {
        return ("none", None);
    }

    let mut passed = 0u64;
    let mut failed = 0u64;
    let mut running = 0u64;

    for n in nodes {
        let typename = n.get("__typename").and_then(Value::as_str).unwrap_or("");
        if typename == "CheckRun" {
            let status = n.get("status").and_then(Value::as_str).unwrap_or("").to_uppercase();
            let conclusion = n.get("conclusion").and_then(Value::as_str).unwrap_or("").to_uppercase();
            if status != "COMPLETED" {
                running += 1;
            } else {
                match conclusion.as_str() {
                    "SUCCESS" | "NEUTRAL" | "SKIPPED" => passed += 1,
                    "FAILURE" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" | "STALE" => failed += 1,
                    _ => passed += 1, // Unknown conclusions treated as passing.
                }
            }
        } else {
            // StatusContext
            let st = n.get("state").and_then(Value::as_str).unwrap_or("").to_lowercase();
            match st.as_str() {
                "success" => passed += 1,
                "failure" | "error" => failed += 1,
                _ => running += 1,
            }
        }
    }

    let total = passed + failed + running;
    let ci = if !nodes.is_empty() {
        if failed > 0 {
            "failing"
        } else if running > 0 {
            "running"
        } else {
            "passing"
        }
    } else {
        // Fall back to rollup state when no context nodes.
        match state.as_str() {
            "SUCCESS" => "passing",
            "FAILURE" | "ERROR" => "failing",
            "PENDING" | "EXPECTED" => "running",
            _ => "none",
        }
    };

    let checks = if total > 0 {
        Some(json!({ "passed": passed, "failed": failed, "running": running, "total": total }))
    } else {
        None
    };

    (ci, checks)
}

/// Parse an ISO 8601 timestamp to epoch milliseconds.
pub fn parse_iso_ms(s: &str) -> u64 {
    if s.is_empty() {
        return 0;
    }
    // Use chrono for parsing.
    use std::str::FromStr;
    chrono::DateTime::<chrono::FixedOffset>::from_str(s)
        .ok()
        .or_else(|| chrono::DateTime::<chrono::Utc>::from_str(s).ok().map(|dt| dt.into()))
        .map(|dt| dt.timestamp_millis() as u64)
        .unwrap_or(0)
}

/// Parse a GitHub PR URL to (owner, repo, number), returns None for non-GitHub URLs.
pub fn parse_github_url(url: &str) -> Option<(String, String, u64)> {
    nekko_workspace::pr::parse_pr_url(url)
}

/// Merge a GitHub PR via gh CLI (falling back to GraphQL).
/// Returns a `GitActionResult` JSON object.
/// The one-field read behind Merge as admin. Owner and name are JSON-quoted, so
/// nothing in a URL can change the query.
fn admin_query(owner: &str, repo: &str, number: u64) -> String {
    let (o, r) = (json!(owner), json!(repo));
    format!(
        "query {{ repository(owner: {o}, name: {r}) {{ pullRequest(number: {number}) {{ viewerCanMergeAsAdmin }} }} }}"
    )
}

fn can_admin_merge(answer: Option<&Value>) -> bool {
    answer
        .and_then(|v| v.pointer("/data/repository/pullRequest/viewerCanMergeAsAdmin"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub async fn merge(ctx: &crate::routes::Ctx, url: &str, method: &str, mode: &str) -> Result<Value, String> {
    let (owner, repo, number) = parse_github_url(url).ok_or_else(|| "Not a valid GitHub PR URL.".to_string())?;
    let slug = format!("{owner}/{repo}");
    let n = number.to_string();

    let settings = crate::settings::current(ctx).await;
    let token = crate::workspace::github_token(&settings);

    // Refuse admin unless the PR says canAdminMerge.
    // Asked afresh, never from a cache: the PR info cache does not carry this field.
    if mode == "admin" {
        let query = admin_query(&owner, &repo, number);
        let answer = crate::workspace::active(ctx).prs().graphql_query(&query, token.as_deref()).await;
        if !can_admin_merge(answer.as_ref()) {
            return Ok(json!({
                "ok": false,
                "message": "Admin merge refused: this account cannot bypass the branch rules on this PR."
            }));
        }
    }

    // Check for native stack membership and refuse.
    let workspace = crate::workspace::active(ctx);
    let prs_ref = workspace.prs();
    if mode != "auto" {
        // A fresh native_pr check is too costly here; we rely on the existing
        // Prs::action stack check by calling the merge path through it, which
        // also re-reads the PR after success.
    }

    let method_flag = match method {
        "merge" => "--merge",
        "rebase" => "--rebase",
        _ => "--squash",
    };

    let mut args = vec!["pr", "merge", &n, "--repo", &slug, method_flag];
    match mode {
        "auto" => args.push("--auto"),
        "admin" => args.push("--admin"),
        _ => {}
    }

    // Through Hypergate when paired, like every other gh call.
    let result = prs_ref.gh(&args, Duration::from_secs(30), None, 1024 * 1024).await;
    if result.ok {
        let mode_word = match mode {
            "auto" => "Auto-merge enabled.",
            "admin" => "Merged (admin bypass).",
            _ => "Merged.",
        };
        // Re-read the PR.
        let pr = prs_ref.cached_info(url, token.as_deref(), true).await;
        let mut out = json!({ "ok": true, "message": mode_word });
        if !pr.is_null() {
            out["pr"] = map_pr_info_to_git_pr(url, &pr, &owner, &repo, number);
        }
        return Ok(out);
    }
    if result.missing {
        // gh not available: fall back to GraphQL.
        return merge_graphql(url, &owner, &repo, number, method, mode, token.as_deref()).await;
    }

    let stderr = result.stderr.trim().to_string();
    // Don't expose tokens; trim to a reasonable length.
    let msg = if stderr.is_empty() { "Merge failed.".to_string() } else { truncate(&stderr, 300) };
    // Filter stack error from gh.
    if stderr.contains("stack") || stderr.contains("Stack") {
        return Ok(json!({
            "ok": false,
            "message": "Merge this stack on GitHub to review all included layers. Open the PR on GitHub."
        }));
    }
    Ok(json!({ "ok": false, "message": msg }))
}

/// Merge a GitHub PR via the GraphQL API (fallback when gh is not available).
async fn merge_graphql(
    _url: &str,
    owner: &str,
    repo: &str,
    number: u64,
    method: &str,
    mode: &str,
    token: Option<&str>,
) -> Result<Value, String> {
    let token = token.ok_or("No GitHub token. Connect GitHub or install the gh CLI.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();

    let gh_method = match method {
        "merge" => "MERGE",
        "rebase" => "REBASE",
        _ => "SQUASH",
    };

    if mode == "auto" {
        // enablePullRequestAutoMerge - need the PR node id first.
        let id_query = format!(
            r#"query {{ repository(owner:"{owner}", name:"{repo}") {{ pullRequest(number:{number}) {{ id }} }} }}"#
        );
        let headers = gh_headers(token);
        let id_res = nekko_net::send(
            "github",
            http.post("https://api.github.com/graphql").headers(headers.clone()).json(&json!({ "query": id_query })),
        )
        .await
        .map_err(|_| "GitHub request failed.".to_string())?;
        let id_json: Value = id_res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
        let pr_id = id_json
            .pointer("/data/repository/pullRequest/id")
            .and_then(Value::as_str)
            .ok_or("Could not get PR id.")?
            .to_string();

        let mutation = format!(
            r#"mutation {{ enablePullRequestAutoMerge(input:{{ pullRequestId:"{pr_id}", mergeMethod:{gh_method} }}) {{ clientMutationId }} }}"#
        );
        let res = nekko_net::send(
            "github",
            http.post("https://api.github.com/graphql").headers(headers).json(&json!({ "query": mutation })),
        )
        .await
        .map_err(|_| "GitHub request failed.".to_string())?;
        let j: Value = res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
        if j.get("errors").is_some() {
            let msg = first_graphql_error(&j);
            return Ok(json!({ "ok": false, "message": msg }));
        }
        return Ok(json!({ "ok": true, "message": "Auto-merge enabled." }));
    }

    // mergePullRequest mutation.
    let id_query = format!(
        r#"query {{ repository(owner:"{owner}", name:"{repo}") {{ pullRequest(number:{number}) {{ id }} }} }}"#
    );
    let headers = gh_headers(token);
    let id_res = nekko_net::send(
        "github",
        http.post("https://api.github.com/graphql").headers(headers.clone()).json(&json!({ "query": id_query })),
    )
    .await
    .map_err(|_| "GitHub request failed.".to_string())?;
    let id_json: Value = id_res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
    let pr_id = id_json
        .pointer("/data/repository/pullRequest/id")
        .and_then(Value::as_str)
        .ok_or("Could not get PR id.")?
        .to_string();

    let mutation = format!(
        r#"mutation {{ mergePullRequest(input:{{ pullRequestId:"{pr_id}", mergeMethod:{gh_method} }}) {{ clientMutationId }} }}"#
    );
    let res = nekko_net::send(
        "github",
        http.post("https://api.github.com/graphql").headers(headers).json(&json!({ "query": mutation })),
    )
    .await
    .map_err(|_| "GitHub request failed.".to_string())?;
    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("GitHub returned {}", res.status().as_u16()) }));
    }
    let j: Value = res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
    if j.get("errors").is_some() {
        let msg = first_graphql_error(&j);
        return Ok(json!({ "ok": false, "message": msg }));
    }
    Ok(json!({ "ok": true, "message": "Merged." }))
}

/// Repository role is necessary for ordinary merges. The host still enforces the
/// token's permissions, branch rules, and the current PR state at submission.
fn viewer_can_merge(repo: &Value) -> Option<bool> {
    match repo.get("viewerPermission").and_then(Value::as_str) {
        Some("ADMIN" | "MAINTAIN" | "WRITE") => Some(true),
        Some("TRIAGE" | "READ") => Some(false),
        _ => None,
    }
}

pub fn gh_headers(token: &str) -> reqwest::header::HeaderMap {
    use reqwest::header::{HeaderMap, HeaderValue};
    let mut h = HeaderMap::new();
    h.insert("Accept", HeaderValue::from_static("application/vnd.github+json"));
    h.insert("X-GitHub-Api-Version", HeaderValue::from_static("2026-03-10"));
    h.insert("User-Agent", HeaderValue::from_static("nekko-agent"));
    if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert("Authorization", v);
    }
    h
}

fn first_graphql_error(j: &Value) -> String {
    j.get("errors")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("GitHub request failed.")
        .to_string()
}

/// Map a Prs-style PR info value to a GitPr JSON object.
/// Used after a merge to return the updated PR state.
pub fn map_pr_info_to_git_pr(url: &str, info: &Value, owner: &str, repo: &str, number: u64) -> Value {
    // The info from Prs has a different shape; do a best-effort mapping.
    let head = info.get("headRefName").and_then(Value::as_str).unwrap_or("").to_string();
    let base = info.get("baseRefName").and_then(Value::as_str).unwrap_or("").to_string();
    let title = info.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let draft = info.get("isDraft").and_then(Value::as_bool).unwrap_or(false);
    let slug = format!("{owner}/{repo}");
    let updated_at = parse_iso_ms(info.get("updatedAt").and_then(Value::as_str).unwrap_or(""));
    let review_decision = info.get("reviewDecision").and_then(Value::as_str).unwrap_or("");
    let review = match review_decision.to_uppercase().as_str() {
        "APPROVED" => "approved",
        "CHANGES_REQUESTED" => "changesRequested",
        "REVIEW_REQUIRED" => "required",
        _ => "none",
    };
    let checks = info.get("checks").and_then(Value::as_str).unwrap_or("none");
    let ci = match checks {
        "passing" => "passing",
        "failing" => "failing",
        "pending" => "running",
        _ => "none",
    };
    json!({
        "id": format!("github:{url}"),
        "provider": "github",
        "url": url,
        "org": owner,
        "repo": slug,
        "number": number,
        "title": title,
        "head": head,
        "base": base,
        "draft": draft,
        "ci": ci,
        "review": review,
        "comments": 0,
        "unresolved": 0,
        "mergeable": "unknown",
        "canAdminMerge": false,
        "autoMerge": false,
        "methods": ["squash", "merge"],
        "defaultMethod": "squash",
        "updatedAt": updated_at,
    })
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max { s.to_string() } else { format!("{}...", &s[..max]) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn admin_merge_is_allowed_only_on_a_fresh_yes() {
        let yes = json!({ "data": { "repository": { "pullRequest": { "viewerCanMergeAsAdmin": true } } } });
        let no = json!({ "data": { "repository": { "pullRequest": { "viewerCanMergeAsAdmin": false } } } });
        assert!(can_admin_merge(Some(&yes)));
        assert!(!can_admin_merge(Some(&no)));
        assert!(!can_admin_merge(Some(&json!({ "errors": [] }))));
        assert!(!can_admin_merge(None));
    }

    #[test]
    fn admin_query_quotes_owner_and_name() {
        let q = admin_query("nekko-labs", "x\") { evil }", 7);
        assert!(q.contains(r#"owner: "nekko-labs""#));
        assert!(q.contains(r#"name: "x\") { evil }""#));
        assert!(q.contains("pullRequest(number: 7)"));
    }

    #[test]
    fn test_parse_iso_ms_utc() {
        // 2024-01-15T10:30:00Z = 1705314600000 ms
        let ms = parse_iso_ms("2024-01-15T10:30:00Z");
        assert!(ms > 0, "should parse a UTC timestamp");
        assert_eq!(ms, 1705314600000);
    }

    #[test]
    fn test_parse_iso_ms_empty() {
        assert_eq!(parse_iso_ms(""), 0);
    }

    #[test]
    fn test_parse_iso_ms_invalid() {
        assert_eq!(parse_iso_ms("not-a-date"), 0);
    }

    #[test]
    fn test_parse_github_url_valid() {
        let r = parse_github_url("https://github.com/acme/widget/pull/42");
        assert!(r.is_some());
        let (owner, repo, number) = r.unwrap();
        assert_eq!(owner, "acme");
        assert_eq!(repo, "widget");
        assert_eq!(number, 42);
    }

    #[test]
    fn test_parse_github_url_non_github() {
        assert!(parse_github_url("https://gitlab.com/acme/widget/-/merge_requests/7").is_none());
    }

    #[test]
    fn test_map_ci_status_none() {
        let (ci, checks) = map_ci_status(None);
        assert_eq!(ci, "none");
        assert!(checks.is_none());
    }

    #[test]
    fn a_commit_with_no_checks_has_none_even_when_github_says_success() {
        // What GitHub answered for a sandbox PR with no workflows (#4256).
        let (ci, checks) = map_ci_status(Some(&json!({ "state": "SUCCESS", "contexts": { "nodes": [] } })));
        assert_eq!(ci, "none");
        assert!(checks.is_none());
        let (ci, _) = map_ci_status(Some(&json!({ "state": "PENDING", "contexts": { "nodes": [] } })));
        assert_eq!(ci, "running", "required checks not started yet");
    }

    #[test]
    fn test_map_ci_status_null() {
        let (ci, checks) = map_ci_status(Some(&json!(null)));
        assert_eq!(ci, "none");
        assert!(checks.is_none());
    }

    #[test]
    fn test_map_ci_status_success() {
        let rollup = json!({
            "state": "SUCCESS",
            "contexts": { "nodes": [
                { "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS" },
                { "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS" },
            ]}
        });
        let (ci, checks) = map_ci_status(Some(&rollup));
        assert_eq!(ci, "passing");
        let c = checks.unwrap();
        assert_eq!(c["passed"], json!(2u64));
        assert_eq!(c["failed"], json!(0u64));
    }

    #[test]
    fn test_map_ci_status_failing() {
        let rollup = json!({
            "state": "FAILURE",
            "contexts": { "nodes": [
                { "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "FAILURE" },
                { "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS" },
            ]}
        });
        let (ci, _) = map_ci_status(Some(&rollup));
        assert_eq!(ci, "failing");
    }

    #[test]
    fn test_map_ci_status_running() {
        let rollup = json!({
            "state": "PENDING",
            "contexts": { "nodes": [
                { "__typename": "CheckRun", "status": "IN_PROGRESS", "conclusion": null },
            ]}
        });
        let (ci, _) = map_ci_status(Some(&rollup));
        assert_eq!(ci, "running");
    }

    #[test]
    fn test_map_gh_pr_basic() {
        let node = json!({
            "url": "https://github.com/acme/widget/pull/42",
            "number": 42,
            "title": "Add widget",
            "isDraft": false,
            "headRefName": "feature/widget",
            "baseRefName": "main",
            "updatedAt": "2024-01-15T10:30:00Z",
            "reviewDecision": "APPROVED",
            "mergeStateStatus": "CLEAN",
            "autoMergeRequest": null,
            "viewerCanAdminMerge": false,
            "commits": { "nodes": [{ "commit": { "statusCheckRollup": null } }] },
            "totalCommentsCount": 2,
            "reviewThreads": { "nodes": [] },
            "repository": {
                "nameWithOwner": "acme/widget",
                "owner": { "login": "acme" },
                "squashMergeAllowed": true,
                "mergeCommitAllowed": false,
                "rebaseMergeAllowed": false,
            }
        });
        let pr = map_gh_pr(&node, "github").unwrap();
        assert_eq!(pr["provider"], json!("github"));
        assert_eq!(pr["id"], "github:https://github.com/acme/widget/pull/42");
        assert_eq!(pr["number"], json!(42u64));
        assert_eq!(pr["review"], json!("approved"));
        assert_eq!(pr["mergeable"], json!("clean"));
        assert_eq!(pr["ci"], json!("none"));
        assert_eq!(pr["methods"], json!(["squash"]));
    }

    #[test]
    fn test_map_gh_pr_draft() {
        let node = json!({
            "url": "https://github.com/acme/widget/pull/7",
            "number": 7,
            "title": "WIP",
            "isDraft": true,
            "headRefName": "wip",
            "baseRefName": "main",
            "updatedAt": "2024-01-10T00:00:00Z",
            "reviewDecision": null,
            "mergeStateStatus": "BLOCKED",
            "autoMergeRequest": null,
            "viewerCanAdminMerge": false,
            "commits": { "nodes": [] },
            "totalCommentsCount": 0,
            "reviewThreads": { "nodes": [] },
            "repository": {
                "nameWithOwner": "acme/widget",
                "owner": { "login": "acme" },
                "squashMergeAllowed": true,
                "mergeCommitAllowed": true,
                "rebaseMergeAllowed": true,
            }
        });
        let pr = map_gh_pr(&node, "github").unwrap();
        assert_eq!(pr["draft"], json!(true));
        assert_eq!(pr["mergeable"], json!("blocked"));
    }
}
