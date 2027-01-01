//! Azure DevOps (Azure Repos) PR list via REST API v7.
//!
//! Auth: PAT (Personal Access Token) via Basic auth (empty username).
//! Connector stores the PAT as `token` and the organization URL as
//! `settings.orgUrl` (e.g. `https://dev.azure.com/my-org`).
//!
//! Azure DevOps REST: https://learn.microsoft.com/rest/api/azure/devops/git/pull-requests

use serde_json::{Value, json};
use std::time::Duration;

use crate::git_panel::github::parse_iso_ms;

/// Find the Azure DevOps connector from settings.
pub fn azure_connector(settings: &Value) -> Option<(String, String)> {
    let connectors = settings.get("connectors").and_then(Value::as_array)?;
    let c = connectors.iter().find(|c| {
        c.get("kind") == Some(&json!("azure"))
            && nekko_js::truthy(c.get("connected"))
            && nekko_js::truthy(c.get("token"))
    })?;
    let token = c.get("token").map(nekko_js::display)?;
    let org_url = c
        .get("settings")
        .and_then(|s| s.get("orgUrl"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_end_matches('/')
        .to_string();
    if org_url.is_empty() {
        return None;
    }
    Some((token, org_url))
}

/// Basic auth header for Azure DevOps PAT (empty username).
fn pat_auth(token: &str) -> String {
    use base64::Engine;
    // Azure DevOps Basic auth: base64(:<PAT>).
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!(":{token}")))
}

/// Extract the organization name from the org URL.
fn org_from_url(org_url: &str) -> &str {
    // https://dev.azure.com/my-org  ->  my-org
    org_url.trim_end_matches('/').rsplit('/').next().unwrap_or("")
}

/// Fetch open PRs authored by the signed-in Azure DevOps account.
pub async fn fetch_prs(_ctx: &crate::routes::Ctx, settings: &Value) -> Result<(Vec<Value>, Value), String> {
    let Some((token, org_url)) = azure_connector(settings) else {
        return Ok((vec![], json!({ "kind": "azure", "connected": false })));
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();
    let auth = pat_auth(&token);

    // Get the current user's identity.
    let profile_url = "https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.0";
    let profile_res = nekko_net::send(
        "azure",
        http.get(profile_url).header("Authorization", &auth).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Azure DevOps request failed.".to_string())?;

    if !profile_res.status().is_success() {
        let status = profile_res.status().as_u16();
        return Err(format!("Azure DevOps returned {status}. Check your PAT and organization URL."));
    }

    let profile: Value = profile_res.json().await.map_err(|_| "Azure DevOps parse error.".to_string())?;
    let display_name = profile.get("displayName").and_then(Value::as_str).unwrap_or("").to_string();
    let email = profile.get("emailAddress").and_then(Value::as_str).unwrap_or("").to_string();
    let account_name = if !display_name.is_empty() { display_name.clone() } else { email.clone() };

    let mut provider = json!({
        "kind": "azure",
        "connected": true,
        "via": "connector",
        "site": org_url,
    });
    if !account_name.is_empty() {
        provider["account"] = json!(account_name);
    }

    // List all projects in the organization.
    let org = org_from_url(&org_url);
    let projects_url = format!("{org_url}/_apis/projects?api-version=7.0&$top=100");
    let projects_res = nekko_net::send(
        "azure",
        http.get(&projects_url).header("Authorization", &auth).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Azure DevOps projects request failed.".to_string())?;

    if !projects_res.status().is_success() {
        return Err("Azure DevOps: could not list projects. Check your PAT has the Code (read) scope.".into());
    }

    let projects_data: Value = projects_res.json().await.map_err(|_| "Azure DevOps parse error.".to_string())?;
    let projects = projects_data.get("value").and_then(Value::as_array).cloned().unwrap_or_default();

    // For each project, fetch open PRs authored by the current user.
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(6));
    let mut tasks = Vec::new();

    for project in projects {
        let project_name = match project.get("name").and_then(Value::as_str) {
            Some(n) => n.to_string(),
            None => continue,
        };
        let token_clone = token.clone();
        let org_url_clone = org_url.clone();
        let org_clone = org.to_string();
        let display_clone = display_name.clone();
        let http_clone = http.clone();
        let sem = semaphore.clone();

        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            fetch_project_prs(&http_clone, &org_url_clone, &org_clone, &project_name, &token_clone, &display_clone)
                .await
                .ok()
        }));
    }

    let mut prs = Vec::new();
    for task in tasks {
        if let Ok(Some(project_prs)) = task.await {
            prs.extend(project_prs);
        }
    }

    Ok((prs, provider))
}

/// Fetch open PRs for a single Azure DevOps project authored by the given user.
async fn fetch_project_prs(
    http: &reqwest::Client,
    org_url: &str,
    org: &str,
    project: &str,
    token: &str,
    created_by: &str,
) -> Result<Vec<Value>, String> {
    let auth = pat_auth(token);
    let encoded_project = nekko_connectors::js::encode_uri_component(project);
    let url = format!(
        "{org_url}/{encoded_project}/_apis/git/pullrequests?searchCriteria.status=active&searchCriteria.creatorId=&api-version=7.0&$top=50"
    );

    let res =
        nekko_net::send("azure", http.get(&url).header("Authorization", &auth).header("User-Agent", "nekko-agent"))
            .await
            .map_err(|_| "Azure DevOps request failed.".to_string())?;

    if !res.status().is_success() {
        return Ok(Vec::new()); // Soft-fail per project.
    }

    let data: Value = res.json().await.unwrap_or(json!({}));
    let values = data.get("value").and_then(Value::as_array).cloned().unwrap_or_default();

    let mut result = Vec::new();
    for pr in &values {
        // Filter to PRs by this user.
        let creator_name = pr.pointer("/createdBy/displayName").and_then(Value::as_str).unwrap_or("");
        let creator_unique = pr.pointer("/createdBy/uniqueName").and_then(Value::as_str).unwrap_or("");
        if !created_by.is_empty() && creator_name != created_by && creator_unique != created_by {
            continue;
        }
        if let Some(mapped) = map_azure_pr(pr, org_url, org, project) {
            result.push(mapped);
        }
    }
    Ok(result)
}

/// Map an Azure DevOps PR JSON to a `GitPr` JSON object.
fn map_azure_pr(pr: &Value, org_url: &str, org: &str, project: &str) -> Option<Value> {
    let pr_id = pr.get("pullRequestId")?.as_u64()?;
    let title = pr.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let draft = pr.get("isDraft").and_then(Value::as_bool).unwrap_or(false);

    let repo_name = pr.pointer("/repository/name").and_then(Value::as_str).unwrap_or("").to_string();
    let repo_id = pr.pointer("/repository/id").and_then(Value::as_str).unwrap_or("").to_string();

    let head =
        pr.get("sourceRefName").and_then(Value::as_str).unwrap_or("").trim_start_matches("refs/heads/").to_string();
    let base =
        pr.get("targetRefName").and_then(Value::as_str).unwrap_or("").trim_start_matches("refs/heads/").to_string();

    // Azure uses ISO 8601 dates.
    let updated_at = parse_iso_ms(pr.get("creationDate").and_then(Value::as_str).unwrap_or(""));

    // URL: https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequest/{id}
    let url = format!("{org_url}/{project}/_git/{repo_name}/pullrequest/{pr_id}");
    let repo_full = format!("{org}/{project}/{repo_name}");

    // CI status: Azure provides merge_status and check status.
    let merge_status = pr.get("mergeStatus").and_then(Value::as_str).unwrap_or("");
    let ci = match merge_status {
        "succeeded" => "passing",
        "conflicts" | "failed" => "failing",
        "queued" | "notSet" => "none",
        _ => "none",
    };

    let mergeable = match merge_status {
        "succeeded" => "clean",
        "conflicts" => "conflicts",
        "failed" => "blocked",
        _ => "unknown",
    };

    // Review: voted by reviewers.
    let reviewers = pr.get("reviewers").and_then(Value::as_array);
    let (review, comments) = if let Some(revs) = reviewers {
        let approved = revs.iter().any(|r| r.get("vote").and_then(Value::as_i64).unwrap_or(0) == 10);
        let changes_requested = revs.iter().any(|r| r.get("vote").and_then(Value::as_i64).unwrap_or(0) == -10);
        let required = revs.iter().any(|r| r.get("isRequired").and_then(Value::as_bool).unwrap_or(false));
        let rev = if changes_requested {
            "changesRequested"
        } else if approved {
            "approved"
        } else if required {
            "required"
        } else {
            "none"
        };
        (rev, revs.len() as u64)
    } else {
        ("none", 0)
    };

    let _ = repo_id;

    Some(json!({
        "id": format!("azure:{url}"),
        "provider": "azure",
        "url": url,
        "org": org,
        "repo": repo_full,
        "number": pr_id,
        "title": title,
        "head": head,
        "base": base,
        "draft": draft,
        "ci": ci,
        "review": review,
        "comments": comments,
        "unresolved": 0u64,
        "mergeable": mergeable,
        "canAdminMerge": false,
        "autoMerge": false,
        "methods": ["squash", "merge"],
        "defaultMethod": "squash",
        "updatedAt": updated_at,
    }))
}

/// Merge an Azure DevOps PR via REST.
pub async fn merge_pr(settings: &Value, url: &str, method: &str, mode: &str) -> Result<Value, String> {
    let (token, org_url) = azure_connector(settings).ok_or("Azure DevOps connector not connected.")?;

    if mode == "auto" {
        return Ok(
            json!({ "ok": false, "message": "Auto-merge is not supported on Azure DevOps via this connector." }),
        );
    }
    if mode == "admin" {
        return Ok(
            json!({ "ok": false, "message": "Admin merge is not supported on Azure DevOps via this connector." }),
        );
    }

    let (project, repo_name, pr_id) = parse_azure_pr_url(url, &org_url).ok_or("Not a valid Azure DevOps PR URL.")?;
    let auth = pat_auth(&token);

    let merge_strategy = match method {
        "squash" => "squash",
        "rebase" => "rebaseMerge",
        _ => "noFastForward",
    };

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let encoded_project = nekko_connectors::js::encode_uri_component(&project);
    let encoded_repo = nekko_connectors::js::encode_uri_component(&repo_name);
    let merge_url = format!(
        "{org_url}/{encoded_project}/_apis/git/repositories/{encoded_repo}/pullrequests/{pr_id}?api-version=7.0"
    );

    let body = json!({
        "status": "completed",
        "completionOptions": {
            "mergeStrategy": merge_strategy,
        }
    });

    let res = nekko_net::send(
        "azure",
        http.patch(&merge_url).header("Authorization", &auth).header("User-Agent", "nekko-agent").json(&body),
    )
    .await
    .map_err(|_| "Azure DevOps request failed.".to_string())?;

    if res.status().is_success() {
        return Ok(json!({ "ok": true, "message": "Merged." }));
    }

    let status = res.status().as_u16();
    let body_text = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body_text)
        .ok()
        .and_then(|j| j.get("message").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("Azure DevOps returned {status}."));
    Ok(json!({ "ok": false, "message": msg }))
}

/// Parse an Azure DevOps PR URL:
/// `{org_url}/{project}/_git/{repo}/pullrequest/{id}`.
pub fn parse_azure_pr_url(url: &str, org_url: &str) -> Option<(String, String, u64)> {
    let org_url = org_url.trim_end_matches('/');
    let after = url.strip_prefix(org_url)?;
    // Pattern: /project/_git/repo/pullrequest/N
    let parts: Vec<&str> = after.trim_start_matches('/').split('/').collect();
    // Find `_git` and `pullrequest` markers.
    let git_idx = parts.iter().position(|&p| p == "_git")?;
    let pr_idx = parts.iter().position(|&p| p == "pullrequest")?;
    if pr_idx != git_idx + 2 || pr_idx + 1 >= parts.len() {
        return None;
    }
    let project = parts[..git_idx].join("/");
    let repo_name = parts[git_idx + 1].to_string();
    let pr_id: u64 = parts[pr_idx + 1].split('?').next()?.split('#').next()?.parse().ok()?;
    Some((project, repo_name, pr_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ORG_URL: &str = "https://dev.azure.com/my-org";

    #[test]
    fn parse_azure_url() {
        let url = "https://dev.azure.com/my-org/MyProject/_git/my-repo/pullrequest/42";
        let r = parse_azure_pr_url(url, ORG_URL).unwrap();
        assert_eq!(r, ("MyProject".into(), "my-repo".into(), 42));
    }

    #[test]
    fn parse_azure_url_subproject() {
        let url = "https://dev.azure.com/my-org/Group/Sub/_git/repo/pullrequest/7";
        let r = parse_azure_pr_url(url, ORG_URL).unwrap();
        assert_eq!(r, ("Group/Sub".into(), "repo".into(), 7));
    }

    #[test]
    fn parse_azure_url_non_azure() {
        let url = "https://github.com/acme/app/pull/42";
        assert!(parse_azure_pr_url(url, ORG_URL).is_none());
    }

    #[test]
    fn map_azure_pr_basic() {
        let pr = json!({
            "pullRequestId": 15,
            "title": "New feature",
            "isDraft": false,
            "sourceRefName": "refs/heads/feature/new",
            "targetRefName": "refs/heads/main",
            "creationDate": "2024-01-15T10:00:00Z",
            "mergeStatus": "succeeded",
            "repository": { "name": "my-repo", "id": "repo-id" },
            "reviewers": [
                { "vote": 10, "isRequired": true }
            ],
        });
        let mapped = map_azure_pr(&pr, ORG_URL, "my-org", "MyProject").unwrap();
        assert_eq!(mapped["provider"], json!("azure"));
        assert_eq!(mapped["number"], json!(15u64));
        assert_eq!(mapped["ci"], json!("passing"));
        assert_eq!(mapped["mergeable"], json!("clean"));
        assert_eq!(mapped["review"], json!("approved"));
        assert_eq!(mapped["head"], json!("feature/new"));
    }

    #[test]
    fn map_azure_pr_draft() {
        let pr = json!({
            "pullRequestId": 1,
            "title": "Draft PR",
            "isDraft": true,
            "sourceRefName": "refs/heads/wip",
            "targetRefName": "refs/heads/main",
            "creationDate": "2024-01-01T00:00:00Z",
            "mergeStatus": "notSet",
            "repository": { "name": "repo", "id": "id" },
            "reviewers": [],
        });
        let mapped = map_azure_pr(&pr, ORG_URL, "my-org", "Proj").unwrap();
        assert_eq!(mapped["draft"], json!(true));
    }

    #[test]
    fn org_from_url_extraction() {
        assert_eq!(org_from_url("https://dev.azure.com/my-org"), "my-org");
        assert_eq!(org_from_url("https://dev.azure.com/my-org/"), "my-org");
    }
}
