//! GitLab MR list via REST API.

use serde_json::{Value, json};
use std::time::Duration;

/// Find the GitLab connector config from settings: returns (token, settings_value) or None.
pub fn gitlab_connector(settings: &Value) -> Option<(String, Value)> {
    let connectors = settings.get("connectors").and_then(Value::as_array)?;
    let c = connectors.iter().find(|c| {
        c.get("kind") == Some(&json!("gitlab"))
            && nekko_js::truthy(c.get("connected"))
            && nekko_js::truthy(c.get("token"))
    })?;
    let token = c.get("token").map(nekko_js::display)?;
    Some((token, c.get("settings").cloned().unwrap_or(Value::Null)))
}

/// Fetch all open MRs authored by the signed-in GitLab account.
/// Returns `(prs, provider_status)` or an error string.
pub async fn fetch_prs(_ctx: &crate::routes::Ctx, settings: &Value) -> Result<(Vec<Value>, Value), String> {
    let Some((token, gl_settings)) = gitlab_connector(settings) else {
        // No GitLab connector; not an error but also not connected.
        return Ok((vec![], json!({ "kind": "gitlab", "connected": false })));
    };

    let base = nekko_connectors::connectors::gitlab_base(gl_settings.as_object().map(|_| &gl_settings))
        .unwrap_or_else(|_| "https://gitlab.com".into());
    let site = base.trim_end_matches('/').to_string();

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();

    // Fetch open MRs authored by the current user.
    let mrs_url = format!("{site}/api/v4/merge_requests?state=opened&scope=created_by_me&per_page=50");
    let mrs_res = nekko_net::send(
        "gitlab",
        http.get(&mrs_url).header("PRIVATE-TOKEN", &token).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "GitLab request failed.".to_string())?;

    if !mrs_res.status().is_success() {
        let status = mrs_res.status().as_u16();
        return Err(format!("GitLab returned {status}. Check your token."));
    }

    let mrs: Vec<Value> = mrs_res.json().await.map_err(|_| "GitLab parse error.".to_string())?;

    // Fetch current user for the account name.
    let user_url = format!("{site}/api/v4/user");
    let user_name = async {
        let res = nekko_net::send(
            "gitlab",
            http.get(&user_url).header("PRIVATE-TOKEN", &token).header("User-Agent", "nekko-agent"),
        )
        .await
        .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let j: Value = res.json().await.ok()?;
        j.get("username").and_then(Value::as_str).map(str::to_string)
    }
    .await
    .unwrap_or_default();

    // Build provider status.
    let mut provider = json!({
        "kind": "gitlab",
        "connected": true,
        "via": "connector",
        "site": site,
    });
    if !user_name.is_empty() {
        provider["account"] = json!(user_name);
    }

    // Enrich MRs with detail (bounded at 50 concurrent).
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(10));
    let mut tasks = Vec::new();
    for mr in mrs {
        let token = token.clone();
        let site = site.clone();
        let http = http.clone();
        let sem = semaphore.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            enrich_mr(&http, &site, &token, mr).await
        }));
    }

    let mut prs = Vec::new();
    for task in tasks {
        if let Ok(Some(pr)) = task.await {
            prs.push(pr);
        }
    }

    Ok((prs, provider))
}

/// Enrich a GitLab MR with detail from the MR detail endpoint.
async fn enrich_mr(http: &reqwest::Client, site: &str, token: &str, mr: Value) -> Option<Value> {
    let project_id = mr.get("project_id")?.as_u64()?;
    let iid = mr.get("iid")?.as_u64()?;

    // Fetch MR detail for head_pipeline.status and detailed_merge_status.
    let detail_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}");
    let detail = nekko_net::send(
        "gitlab",
        http.get(&detail_url).header("PRIVATE-TOKEN", token).header("User-Agent", "nekko-agent"),
    )
    .await
    .ok()?;
    let detail_json: Value = if detail.status().is_success() { detail.json().await.ok()? } else { mr.clone() };

    map_gl_mr(&detail_json, site)
}

/// Map a GitLab MR JSON to a `GitPr` JSON object.
fn map_gl_mr(mr: &Value, site: &str) -> Option<Value> {
    let iid = mr.get("iid")?.as_u64()?;
    let web_url = mr.get("web_url")?.as_str()?;
    let title = mr.get("title").and_then(Value::as_str).unwrap_or("").to_string();
    let draft = mr.get("draft").and_then(Value::as_bool).unwrap_or(false)
        || mr.get("work_in_progress").and_then(Value::as_bool).unwrap_or(false);
    let head = mr.get("source_branch").and_then(Value::as_str).unwrap_or("").to_string();
    let base = mr.get("target_branch").and_then(Value::as_str).unwrap_or("").to_string();
    let updated_at = crate::git_panel::github::parse_iso_ms(mr.get("updated_at").and_then(Value::as_str).unwrap_or(""));

    let project_path = mr
        .get("references")
        .and_then(|r| r.get("full"))
        .and_then(Value::as_str)
        .unwrap_or_else(|| mr.get("web_url").and_then(Value::as_str).unwrap_or(""))
        .to_string();
    // Extract `org/project/path` from web URL.
    let repo = extract_gitlab_repo(web_url, site);
    let org = repo.split('/').next().unwrap_or("").to_string();

    // CI status from head_pipeline.
    let pipeline = mr.get("head_pipeline");
    let ci = match pipeline.and_then(|p| p.get("status")).and_then(Value::as_str).unwrap_or("") {
        "success" => "passing",
        "failed" | "canceled" | "skipped" => "failing",
        "running" | "pending" | "waiting_for_resource" | "preparing" | "scheduled" => "running",
        _ => {
            if pipeline.is_some() {
                "running"
            } else {
                "none"
            }
        }
    };

    // Merge status.
    let detailed_status = mr.get("detailed_merge_status").and_then(Value::as_str).unwrap_or("");
    let merge_status = mr.get("merge_status").and_then(Value::as_str).unwrap_or("");
    let mergeable = match detailed_status {
        "mergeable" | "ci_still_running" => "clean",
        "broken_status" | "conflicts" => "conflicts",
        "unchecked" | "checking" => "unknown",
        "need_rebase" => "blocked",
        "not_approved"
        | "approvals_syncing"
        | "discussions_not_resolved"
        | "merge_request_blocked"
        | "commits_status"
        | "ci_must_pass"
        | "jira_association_missing"
        | "external_status_checks"
        | "preparing" => "blocked",
        _ => match merge_status {
            "can_be_merged" => "clean",
            "cannot_be_merged" | "cannot_be_merged_recheck" => "conflicts",
            _ => "unknown",
        },
    };

    // Review / approval status.
    let approved = mr.get("approved").and_then(Value::as_bool).unwrap_or(false);
    let blocking_resolved = mr.get("blocking_discussions_resolved").and_then(Value::as_bool).unwrap_or(true);
    let review = if detailed_status == "not_approved" {
        "required"
    } else if approved {
        "approved"
    } else {
        "none"
    };

    // Comments.
    let comments = mr.get("user_notes_count").and_then(Value::as_u64).unwrap_or(0);
    let unresolved = if blocking_resolved { 0u64 } else { 1 };

    // Auto-merge.
    let auto_merge = mr.get("merge_when_pipeline_succeeds").and_then(Value::as_bool).unwrap_or(false)
        || mr.get("auto_merge_enabled").and_then(Value::as_bool).unwrap_or(false);

    // Methods: squash + merge.
    let squash_ok = mr.get("squash").and_then(Value::as_bool).unwrap_or(false)
        || !matches!(mr.get("squash_option").and_then(Value::as_str).unwrap_or(""), "never");
    let methods: Vec<&str> = if squash_ok { vec!["squash", "merge"] } else { vec!["merge"] };
    let default_method = "merge";

    let _ = project_path;

    Some(json!({
        "id": format!("gitlab:{web_url}"),
        "provider": "gitlab",
        "url": web_url,
        "org": org,
        "repo": repo,
        "number": iid,
        "title": title,
        "head": head,
        "base": base,
        "draft": draft,
        "ci": ci,
        "review": review,
        "comments": comments,
        "unresolved": unresolved,
        "mergeable": mergeable,
        "canAdminMerge": false,
        "canMerge": mr.pointer("/user/can_merge").and_then(Value::as_bool),
        "autoMerge": auto_merge,
        "methods": methods,
        "defaultMethod": default_method,
        "updatedAt": updated_at,
    }))
}

/// Extract `group/subgroup/project` from a GitLab web URL.
fn extract_gitlab_repo(web_url: &str, site: &str) -> String {
    let site = site.trim_end_matches('/');
    let after = web_url.strip_prefix(site).unwrap_or(web_url);
    // Strip trailing /-/merge_requests/N
    let repo_part = after.split("/-/").next().unwrap_or(after).trim_matches('/');
    repo_part.to_string()
}

/// Merge a GitLab MR.
pub async fn merge_mr(settings: &Value, url: &str, method: &str, mode: &str) -> Result<Value, String> {
    let (token, gl_settings) = gitlab_connector(settings).ok_or("GitLab connector not connected.")?;
    let base = nekko_connectors::connectors::gitlab_base(gl_settings.as_object().map(|_| &gl_settings))
        .unwrap_or_else(|_| "https://gitlab.com".into());
    let site = base.trim_end_matches('/').to_string();

    let (project_id, iid) = parse_gitlab_mr_url(url, &site).ok_or("Not a valid GitLab MR URL.")?;

    if mode == "admin" {
        return Ok(json!({ "ok": false, "message": "Admin merge is not supported on GitLab." }));
    }

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let merge_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}/merge");
    let squash = method == "squash";
    let auto = mode == "auto";

    let body = json!({
        "squash": squash,
        "merge_when_pipeline_succeeds": auto,
    });

    let res = nekko_net::send(
        "gitlab",
        http.put(&merge_url).header("PRIVATE-TOKEN", &token).header("User-Agent", "nekko-agent").json(&body),
    )
    .await
    .map_err(|_| "GitLab request failed.".to_string())?;

    if !res.status().is_success() {
        let status = res.status().as_u16();
        // Try to get the error message from the response body.
        let body_text = res.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<Value>(&body_text)
            .ok()
            .and_then(|j| j.get("message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("GitLab returned {status}."));
        return Ok(json!({ "ok": false, "message": msg }));
    }

    let word = if auto { "Auto-merge (merge when pipeline succeeds) enabled." } else { "Merged." };
    Ok(json!({ "ok": true, "message": word }))
}

/// Extract (project_id_or_path, iid) from a GitLab MR URL.
/// GitLab MR URLs look like: https://gitlab.com/group/project/-/merge_requests/123
pub fn parse_gitlab_mr_url_pub(url: &str, site: &str) -> Option<(String, u64)> {
    parse_gitlab_mr_url(url, site)
}

fn parse_gitlab_mr_url(url: &str, site: &str) -> Option<(String, u64)> {
    let site = site.trim_end_matches('/');
    let after = url.strip_prefix(site)?;
    // Pattern: /group/.../project/-/merge_requests/N
    let parts: Vec<&str> = after.splitn(2, "/-/merge_requests/").collect();
    if parts.len() != 2 {
        return None;
    }
    let path = parts[0].trim_matches('/');
    let iid: u64 = parts[1].split('?').next()?.split('#').next()?.parse().ok()?;
    // URL-encode the path for use as a project ID.
    let encoded = nekko_connectors::js::encode_uri_component(path);
    Some((encoded, iid))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SITE: &str = "https://gitlab.com";

    #[test]
    fn test_parse_gitlab_mr_url_simple() {
        let r = parse_gitlab_mr_url_pub("https://gitlab.com/acme/widget/-/merge_requests/7", SITE);
        assert!(r.is_some());
        let (path, iid) = r.unwrap();
        assert_eq!(iid, 7);
        // path should be URL-encoded "acme/widget"
        assert!(path.contains("acme"));
    }

    #[test]
    fn test_parse_gitlab_mr_url_subgroup() {
        let r = parse_gitlab_mr_url_pub("https://gitlab.com/org/sub/project/-/merge_requests/42", SITE);
        assert!(r.is_some());
        let (_, iid) = r.unwrap();
        assert_eq!(iid, 42);
    }

    #[test]
    fn test_parse_gitlab_mr_url_non_gitlab() {
        let r = parse_gitlab_mr_url_pub("https://github.com/acme/widget/pull/7", SITE);
        assert!(r.is_none());
    }

    #[test]
    fn test_map_gl_mr_basic() {
        let mr = json!({
            "iid": 5,
            "web_url": "https://gitlab.com/acme/widget/-/merge_requests/5",
            "title": "Fix login",
            "draft": false,
            "work_in_progress": false,
            "source_branch": "fix/login",
            "target_branch": "main",
            "updated_at": "2024-01-15T10:30:00Z",
            "head_pipeline": { "status": "success" },
            "detailed_merge_status": "mergeable",
            "merge_status": "can_be_merged",
            "approved": true,
            "blocking_discussions_resolved": true,
            "user_notes_count": 3,
            "merge_when_pipeline_succeeds": false,
            "auto_merge_enabled": false,
            "squash": true,
            "squash_option": "default_on",
        });
        let pr = map_gl_mr(&mr, SITE).unwrap();
        assert_eq!(pr["provider"], json!("gitlab"));
        assert_eq!(pr["number"], json!(5u64));
        assert_eq!(pr["ci"], json!("passing"));
        assert_eq!(pr["mergeable"], json!("clean"));
        assert_eq!(pr["review"], json!("approved"));
        assert_eq!(pr["comments"], json!(3u64));
    }

    #[test]
    fn test_map_gl_mr_failing_pipeline() {
        let mr = json!({
            "iid": 9,
            "web_url": "https://gitlab.com/acme/widget/-/merge_requests/9",
            "title": "Bad build",
            "draft": false,
            "source_branch": "oops",
            "target_branch": "main",
            "updated_at": "2024-01-10T00:00:00Z",
            "head_pipeline": { "status": "failed" },
            "detailed_merge_status": "ci_must_pass",
            "merge_status": "cannot_be_merged",
            "approved": false,
            "blocking_discussions_resolved": true,
            "user_notes_count": 0,
            "merge_when_pipeline_succeeds": false,
            "auto_merge_enabled": false,
            "squash": false,
            "squash_option": "never",
        });
        let pr = map_gl_mr(&mr, SITE).unwrap();
        assert_eq!(pr["ci"], json!("failing"));
        assert_eq!(pr["mergeable"], json!("blocked"));
        assert_eq!(pr["review"], json!("none"));
        assert_eq!(pr["methods"], json!(["merge"]));
    }

    #[test]
    fn test_map_gl_mr_draft() {
        let mr = json!({
            "iid": 1,
            "web_url": "https://gitlab.com/acme/widget/-/merge_requests/1",
            "title": "Draft: WIP",
            "draft": true,
            "source_branch": "wip",
            "target_branch": "main",
            "updated_at": "2024-01-01T00:00:00Z",
            "detailed_merge_status": "preparing",
            "merge_status": "cannot_be_merged",
            "approved": false,
            "blocking_discussions_resolved": true,
            "user_notes_count": 0,
            "merge_when_pipeline_succeeds": false,
            "auto_merge_enabled": false,
            "squash": false,
        });
        let pr = map_gl_mr(&mr, SITE).unwrap();
        assert_eq!(pr["draft"], json!(true));
    }
}
