//! Thread (review + conversation) fetching, comment creation, and thread resolution
//! for GitHub (GraphQL) and GitLab (REST).

use crate::git_panel::github::{gh_headers, parse_github_url, parse_iso_ms};
use crate::git_panel::gitlab::gitlab_connector;
use serde_json::{Value, json};
use std::time::Duration;

/// Which host owns a PR URL, based on the configured connectors.
fn detect_host(ctx_settings: &Value, url: &str) -> &'static str {
    // GitLab MR URLs always contain /-/merge_requests/.
    if url.contains("/-/merge_requests/") {
        return "gitlab";
    }
    // Bitbucket Cloud.
    if url.contains("bitbucket.org") {
        return "bitbucket";
    }
    // Azure DevOps.
    if url.contains("dev.azure.com") || url.contains(".visualstudio.com") {
        return "azure";
    }
    // GHE: matches the configured GHE instance site.
    if let Some((_, site)) = crate::git_panel::ghe::ghe_connector(ctx_settings)
        && url.starts_with(&site)
    {
        return "ghe";
    }
    // Gitea: matches the configured Gitea site.
    if let Some((_, site)) = crate::git_panel::gitea::gitea_connector(ctx_settings, "gitea")
        && url.starts_with(&site)
    {
        return "gitea";
    }
    // Forgejo: matches the configured Forgejo site.
    if let Some((_, site)) = crate::git_panel::gitea::gitea_connector(ctx_settings, "forgejo")
        && url.starts_with(&site)
    {
        return "forgejo";
    }
    // Default: GitHub.com.
    "github"
}

/// `gitPanel:threads(url)` - fetch threads for a PR or MR.
pub async fn fetch(ctx: &crate::routes::Ctx, url: &str) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    match detect_host(&settings, url) {
        "gitlab" => fetch_gitlab(ctx, url).await,
        "bitbucket" | "azure" => {
            // Basic conversation threads from PR comments (no line-level threads).
            Ok(json!({ "url": url, "threads": [] }))
        }
        "gitea" | "forgejo" => fetch_gitea(ctx, url, &settings).await,
        "ghe" => fetch_ghe(ctx, url, &settings).await,
        _ => fetch_github(ctx, url).await,
    }
}

/// Fetch GitHub PR threads via GraphQL.
async fn fetch_github(ctx: &crate::routes::Ctx, url: &str) -> Result<Value, String> {
    let (owner, repo, number) = parse_github_url(url).ok_or("Not a valid GitHub PR URL.")?;
    let settings = crate::settings::current(ctx).await;
    let token = crate::workspace::github_token(&settings);

    let query = format!(
        r#"query {{
  viewer {{ login }}
  repository(owner:"{owner}", name:"{repo}") {{
    pullRequest(number:{number}) {{
      comments(first:100) {{
        nodes {{
          id body createdAt author {{ login }} viewerDidAuthor
        }}
      }}
      reviewThreads(first:100) {{
        nodes {{
          id isResolved path line
          viewerCanResolve
          comments(first:100) {{
            nodes {{
              id body createdAt author {{ login }} viewerDidAuthor diffHunk
            }}
          }}
        }}
      }}
    }}
  }}
}}"#
    );

    let workspace = crate::workspace::active(ctx);
    let prs_ref = workspace.prs();
    let result = prs_ref.graphql_query(&query, token.as_deref()).await.ok_or("GitHub did not respond.")?;

    let viewer_login = result.pointer("/data/viewer/login").and_then(Value::as_str).unwrap_or("");

    let pr = result.pointer("/data/repository/pullRequest").ok_or("PR not found.")?;

    let mut threads: Vec<Value> = Vec::new();

    // Review threads (unresolved first, then resolved).
    let review_nodes = pr.pointer("/reviewThreads/nodes").and_then(Value::as_array).cloned().unwrap_or_default();

    let mut unresolved_threads: Vec<Value> = Vec::new();
    let mut resolved_threads: Vec<Value> = Vec::new();

    for rt in &review_nodes {
        let id = rt.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let resolved = rt.get("isResolved").and_then(Value::as_bool).unwrap_or(false);
        let can_resolve = rt.get("viewerCanResolve").and_then(Value::as_bool).unwrap_or(false);
        let path = rt.get("path").and_then(Value::as_str).map(str::to_string);
        let line = rt.get("line").and_then(Value::as_u64);
        // The thread's first comment carries the diff lines it is about.
        let diff_hunk = rt.pointer("/comments/nodes/0/diffHunk").and_then(Value::as_str).map(str::to_string);

        let comments = map_comments(
            rt.pointer("/comments/nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default(),
            viewer_login,
        );

        let mut t = json!({
            "id": id,
            "kind": "review",
            "resolved": resolved,
            "canResolve": can_resolve,
            "comments": comments,
        });
        if let Some(p) = path {
            t["path"] = json!(p);
        }
        if let Some(l) = line {
            t["line"] = json!(l);
        }
        if let Some(h) = diff_hunk {
            t["diffHunk"] = json!(h);
        }

        if resolved {
            resolved_threads.push(t);
        } else {
            unresolved_threads.push(t);
        }
    }

    // Conversation thread from issue comments.
    let conv_nodes = pr.pointer("/comments/nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    if !conv_nodes.is_empty() {
        let comments = map_comments(&conv_nodes, viewer_login);
        let thread_id = format!("conv:{url}");
        threads.push(json!({
            "id": thread_id,
            "kind": "conversation",
            "resolved": false,
            "canResolve": false,
            "comments": comments,
        }));
    }

    // Order: unresolved review, conversation, resolved review.
    let mut all_threads: Vec<Value> = unresolved_threads;
    all_threads.extend(threads); // conversation
    all_threads.extend(resolved_threads);

    Ok(json!({ "url": url, "threads": all_threads }))
}

/// Fetch GitLab MR threads via REST.
async fn fetch_gitlab(ctx: &crate::routes::Ctx, url: &str) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let (token, gl_settings) = gitlab_connector(&settings).ok_or("GitLab connector not connected.")?;
    let base = nekko_connectors::connectors::gitlab_base(gl_settings.as_object().map(|_| &gl_settings))
        .unwrap_or_else(|_| "https://gitlab.com".into());
    let site = base.trim_end_matches('/').to_string();

    let (project_id, iid) =
        crate::git_panel::gitlab::parse_gitlab_mr_url_pub(url, &site).ok_or("Not a valid GitLab MR URL.")?;

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();

    // Get current user login.
    let user_url = format!("{site}/api/v4/user");
    let viewer_login = async {
        let r = nekko_net::send(
            "gitlab",
            http.get(&user_url).header("PRIVATE-TOKEN", &token).header("User-Agent", "nekko-agent"),
        )
        .await
        .ok()?;
        if !r.status().is_success() {
            return None;
        }
        let j: Value = r.json().await.ok()?;
        j.get("username").and_then(Value::as_str).map(str::to_string)
    }
    .await
    .unwrap_or_default();

    let discussions_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}/discussions");
    let disc_res = nekko_net::send(
        "gitlab",
        http.get(&discussions_url).header("PRIVATE-TOKEN", &token).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "GitLab request failed.".to_string())?;

    if !disc_res.status().is_success() {
        return Err(format!("GitLab returned {}.", disc_res.status().as_u16()));
    }

    let discussions: Vec<Value> = disc_res.json().await.map_err(|_| "GitLab parse error.".to_string())?;

    let mut review_unresolved: Vec<Value> = Vec::new();
    let mut review_resolved: Vec<Value> = Vec::new();
    let mut conv_comments: Vec<Value> = Vec::new();

    for disc in &discussions {
        let disc_id = disc.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let resolvable = disc.get("resolvable").and_then(Value::as_bool).unwrap_or(false);
        let resolved = disc.get("resolved").and_then(Value::as_bool).unwrap_or(false);
        let notes = disc.pointer("/notes").and_then(Value::as_array).cloned().unwrap_or_default();

        if resolvable {
            // This is a review thread (has a position/path).
            let first_note = notes.first().cloned().unwrap_or(Value::Null);
            let path = first_note
                .pointer("/position/new_path")
                .or_else(|| first_note.pointer("/position/old_path"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let line = first_note
                .pointer("/position/new_line")
                .or_else(|| first_note.pointer("/position/old_line"))
                .and_then(Value::as_u64);

            let comments = map_gitlab_notes(&notes, &viewer_login);
            let mut t = json!({
                "id": disc_id,
                "kind": "review",
                "resolved": resolved,
                "canResolve": true,
                "comments": comments,
            });
            if let Some(p) = path {
                t["path"] = json!(p);
            }
            if let Some(l) = line {
                t["line"] = json!(l);
            }

            if resolved {
                review_resolved.push(t);
            } else {
                review_unresolved.push(t);
            }
        } else {
            // Non-resolvable notes go to the conversation thread.
            conv_comments.extend(map_gitlab_notes(&notes, &viewer_login));
        }
    }

    let mut threads: Vec<Value> = review_unresolved;
    if !conv_comments.is_empty() {
        // Sort conv_comments by createdAt.
        conv_comments.sort_by(|a, b| {
            let ta = a.get("createdAt").and_then(Value::as_u64).unwrap_or(0);
            let tb = b.get("createdAt").and_then(Value::as_u64).unwrap_or(0);
            ta.cmp(&tb)
        });
        threads.push(json!({
            "id": format!("conv:{url}"),
            "kind": "conversation",
            "resolved": false,
            "canResolve": false,
            "comments": conv_comments,
        }));
    }
    threads.extend(review_resolved);

    Ok(json!({ "url": url, "threads": threads }))
}

fn map_comments(nodes: &[Value], viewer_login: &str) -> Vec<Value> {
    nodes
        .iter()
        .map(|n| {
            let id = n.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let author = n.pointer("/author/login").and_then(Value::as_str).unwrap_or("").to_string();
            let body = n.get("body").and_then(Value::as_str).unwrap_or("").to_string();
            let created_at = parse_iso_ms(n.get("createdAt").and_then(Value::as_str).unwrap_or(""));
            let mine = n.get("viewerDidAuthor").and_then(Value::as_bool).unwrap_or_else(|| author == viewer_login);
            json!({ "id": id, "author": author, "body": body, "createdAt": created_at, "mine": mine })
        })
        .collect()
}

fn map_gitlab_notes(notes: &[Value], viewer_login: &str) -> Vec<Value> {
    notes
        .iter()
        .filter(|n| n.get("system").and_then(Value::as_bool) != Some(true))
        .map(|n| {
            let id = n.get("id").and_then(Value::as_u64).map(|i| i.to_string()).unwrap_or_default();
            let author = n.pointer("/author/username").and_then(Value::as_str).unwrap_or("").to_string();
            let body = n.get("body").and_then(Value::as_str).unwrap_or("").to_string();
            let created_at = parse_iso_ms(n.get("created_at").and_then(Value::as_str).unwrap_or(""));
            let mine = author == viewer_login;
            json!({ "id": id, "author": author, "body": body, "createdAt": created_at, "mine": mine })
        })
        .collect()
}

/// Fetch GHE PR threads via GraphQL at the GHE instance's graphql endpoint.
async fn fetch_ghe(_ctx: &crate::routes::Ctx, url: &str, settings: &Value) -> Result<Value, String> {
    let (token, site) = crate::git_panel::ghe::ghe_connector(settings).ok_or("GHE connector not connected.")?;
    let (owner, repo, number) = crate::git_panel::ghe::parse_ghe_pr_url(url, &site).ok_or("Not a valid GHE PR URL.")?;

    let query = format!(
        r#"query {{
  viewer {{ login }}
  repository(owner:"{owner}", name:"{repo}") {{
    pullRequest(number:{number}) {{
      comments(first:100) {{
        nodes {{ id body createdAt author {{ login }} viewerDidAuthor }}
      }}
      reviewThreads(first:100) {{
        nodes {{
          id isResolved path line diffHunk viewerCanResolve
          comments(first:100) {{
            nodes {{ id body createdAt author {{ login }} viewerDidAuthor }}
          }}
        }}
      }}
    }}
  }}
}}"#
    );

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();
    let graphql_url = format!("{site}/api/graphql");
    let headers = gh_headers(&token);

    let res = nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": query })))
        .await
        .map_err(|_| "GHE request failed.".to_string())?;

    let result: Value = res.json().await.map_err(|_| "GHE parse error.".to_string())?;
    let viewer_login = result.pointer("/data/viewer/login").and_then(Value::as_str).unwrap_or("");
    let pr = result.pointer("/data/repository/pullRequest").ok_or("PR not found.")?;

    let mut unresolved_threads: Vec<Value> = Vec::new();
    let mut resolved_threads: Vec<Value> = Vec::new();

    let review_nodes = pr.pointer("/reviewThreads/nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    for rt in &review_nodes {
        let id = rt.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let resolved = rt.get("isResolved").and_then(Value::as_bool).unwrap_or(false);
        let can_resolve = rt.get("viewerCanResolve").and_then(Value::as_bool).unwrap_or(false);
        let comments = map_comments(
            rt.pointer("/comments/nodes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default(),
            viewer_login,
        );
        let mut t = json!({ "id": id, "kind": "review", "resolved": resolved, "canResolve": can_resolve, "comments": comments });
        if let Some(p) = rt.get("path").and_then(Value::as_str) {
            t["path"] = json!(p);
        }
        if let Some(l) = rt.get("line").and_then(Value::as_u64) {
            t["line"] = json!(l);
        }
        if let Some(h) = rt.get("diffHunk").and_then(Value::as_str) {
            t["diffHunk"] = json!(h);
        }
        if resolved {
            resolved_threads.push(t);
        } else {
            unresolved_threads.push(t);
        }
    }

    let conv_nodes = pr.pointer("/comments/nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut conv_thread = Vec::new();
    if !conv_nodes.is_empty() {
        let comments = map_comments(&conv_nodes, viewer_login);
        conv_thread.push(json!({ "id": format!("conv:{url}"), "kind": "conversation", "resolved": false, "canResolve": false, "comments": comments }));
    }

    let mut all: Vec<Value> = unresolved_threads;
    all.extend(conv_thread);
    all.extend(resolved_threads);

    Ok(json!({ "url": url, "threads": all }))
}

/// Fetch Gitea/Forgejo PR threads (issue comments + review comments).
async fn fetch_gitea(_ctx: &crate::routes::Ctx, url: &str, settings: &Value) -> Result<Value, String> {
    // Determine kind (gitea vs forgejo) from which site matches.
    let (token, site, kind) = ["gitea", "forgejo"]
        .iter()
        .find_map(|k| {
            crate::git_panel::gitea::gitea_connector(settings, k)
                .filter(|(_, site)| url.starts_with(site))
                .map(|(tok, site)| (tok, site, k.to_string()))
        })
        .ok_or("No Gitea/Forgejo connector for this URL.")?;

    let (repo_full, number) =
        crate::git_panel::gitea::parse_gitea_pr_url(url, &site).ok_or("Not a valid Gitea/Forgejo PR URL.")?;

    let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();
    let auth = format!("token {token}");

    // Fetch PR comments (conversation).
    let comments_url = format!("{site}/api/v1/repos/{repo_full}/issues/{number}/comments");
    let comments_res = nekko_net::send(
        &kind,
        http.get(&comments_url).header("Authorization", &auth).header("User-Agent", "nekko-agent"),
    )
    .await
    .map_err(|_| "Gitea request failed.".to_string())?;

    let comments: Vec<Value> =
        if comments_res.status().is_success() { comments_res.json().await.unwrap_or_default() } else { Vec::new() };

    let conv_comments: Vec<Value> = comments
        .iter()
        .map(|c| {
            let id = c.get("id").and_then(Value::as_u64).map(|i| i.to_string()).unwrap_or_default();
            let author = c.pointer("/user/login").and_then(Value::as_str).unwrap_or("").to_string();
            let body = c.get("body").and_then(Value::as_str).unwrap_or("").to_string();
            let created_at = parse_iso_ms(c.get("created_at").and_then(Value::as_str).unwrap_or(""));
            json!({ "id": id, "author": author, "body": body, "createdAt": created_at, "mine": false })
        })
        .collect();

    let mut threads: Vec<Value> = Vec::new();
    if !conv_comments.is_empty() {
        threads.push(json!({ "id": format!("conv:{url}"), "kind": "conversation", "resolved": false, "canResolve": false, "comments": conv_comments }));
    }

    Ok(json!({ "url": url, "threads": threads }))
}

/// `gitPanel:comment` - add a comment or reply to a thread.
pub async fn comment(
    ctx: &crate::routes::Ctx,
    url: &str,
    body: &str,
    thread_id: Option<&str>,
) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    match detect_host(&settings, url) {
        "gitlab" => comment_gitlab(ctx, url, body, thread_id).await,
        "ghe" => comment_ghe(ctx, url, body, thread_id, &settings).await,
        "gitea" | "forgejo" => comment_gitea(ctx, url, body, &settings).await,
        "bitbucket" => Ok(
            json!({ "ok": false, "message": "Commenting on Bitbucket Cloud pull requests is not yet supported through this connector." }),
        ),
        "azure" => Ok(
            json!({ "ok": false, "message": "Commenting on Azure DevOps pull requests is not yet supported through this connector." }),
        ),
        _ => comment_github(ctx, url, body, thread_id).await,
    }
}

async fn comment_github(
    ctx: &crate::routes::Ctx,
    url: &str,
    body: &str,
    thread_id: Option<&str>,
) -> Result<Value, String> {
    let (owner, repo, number) = parse_github_url(url).ok_or("Not a valid GitHub PR URL.")?;
    let settings = crate::settings::current(ctx).await;
    let token = crate::workspace::github_token(&settings).ok_or("No GitHub token.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let headers = gh_headers(&token);

    if let Some(tid) = thread_id {
        // Reply to a review thread via GraphQL addPullRequestReviewThreadReply.
        let mutation = format!(
            r#"mutation {{ addPullRequestReviewThreadReply(input:{{ pullRequestReviewThreadId:"{tid}", body:{body_json} }}) {{ comment {{ id }} }} }}"#,
            body_json = serde_json::to_string(body).unwrap_or_default()
        );
        let res = nekko_net::send(
            "github",
            http.post("https://api.github.com/graphql").headers(headers).json(&json!({ "query": mutation })),
        )
        .await
        .map_err(|_| "GitHub request failed.".to_string())?;
        let j: Value = res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
        if let Some(errors) = j.get("errors") {
            let msg = errors
                .as_array()
                .and_then(|a| a.first())
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Comment failed.");
            return Ok(json!({ "ok": false, "message": msg }));
        }
        return Ok(json!({ "ok": true, "message": "Reply added." }));
    }

    // New issue comment.
    let comment_url = format!("https://api.github.com/repos/{owner}/{repo}/issues/{number}/comments");
    let res = nekko_net::send("github", http.post(&comment_url).headers(headers).json(&json!({ "body": body })))
        .await
        .map_err(|_| "GitHub request failed.".to_string())?;
    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("GitHub returned {}.", res.status().as_u16()) }));
    }
    Ok(json!({ "ok": true, "message": "Comment added." }))
}

async fn comment_gitlab(
    ctx: &crate::routes::Ctx,
    url: &str,
    body: &str,
    thread_id: Option<&str>,
) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let (token, gl_settings) = gitlab_connector(&settings).ok_or("GitLab connector not connected.")?;
    let base = nekko_connectors::connectors::gitlab_base(gl_settings.as_object().map(|_| &gl_settings))
        .unwrap_or_else(|_| "https://gitlab.com".into());
    let site = base.trim_end_matches('/').to_string();
    let (project_id, iid) =
        crate::git_panel::gitlab::parse_gitlab_mr_url_pub(url, &site).ok_or("Not a valid GitLab MR URL.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();

    if let Some(disc_id) = thread_id {
        // Reply to a discussion.
        let note_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}/discussions/{disc_id}/notes");
        let res = nekko_net::send(
            "gitlab",
            http.post(&note_url)
                .header("PRIVATE-TOKEN", &token)
                .header("User-Agent", "nekko-agent")
                .json(&json!({ "body": body })),
        )
        .await
        .map_err(|_| "GitLab request failed.".to_string())?;
        if !res.status().is_success() {
            return Ok(json!({ "ok": false, "message": format!("GitLab returned {}.", res.status().as_u16()) }));
        }
        return Ok(json!({ "ok": true, "message": "Reply added." }));
    }

    // New note.
    let note_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}/notes");
    let res = nekko_net::send(
        "gitlab",
        http.post(&note_url)
            .header("PRIVATE-TOKEN", &token)
            .header("User-Agent", "nekko-agent")
            .json(&json!({ "body": body })),
    )
    .await
    .map_err(|_| "GitLab request failed.".to_string())?;
    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("GitLab returned {}.", res.status().as_u16()) }));
    }
    Ok(json!({ "ok": true, "message": "Comment added." }))
}

async fn comment_ghe(
    _ctx: &crate::routes::Ctx,
    url: &str,
    body: &str,
    thread_id: Option<&str>,
    settings: &Value,
) -> Result<Value, String> {
    let (token, site) = crate::git_panel::ghe::ghe_connector(settings).ok_or("GHE connector not connected.")?;
    let (owner, repo, number) = crate::git_panel::ghe::parse_ghe_pr_url(url, &site).ok_or("Not a valid GHE PR URL.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let headers = gh_headers(&token);
    let graphql_url = format!("{site}/api/graphql");

    if let Some(tid) = thread_id {
        let mutation = format!(
            r#"mutation {{ addPullRequestReviewThreadReply(input:{{ pullRequestReviewThreadId:"{tid}", body:{body_json} }}) {{ comment {{ id }} }} }}"#,
            body_json = serde_json::to_string(body).unwrap_or_default()
        );
        let res = nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": mutation })))
            .await
            .map_err(|_| "GHE request failed.".to_string())?;
        let j: Value = res.json().await.map_err(|_| "GHE parse error.".to_string())?;
        if j.get("errors").is_some() {
            let msg = j.pointer("/errors/0/message").and_then(Value::as_str).unwrap_or("Comment failed.").to_string();
            return Ok(json!({ "ok": false, "message": msg }));
        }
        return Ok(json!({ "ok": true, "message": "Reply added." }));
    }

    let comment_url = format!("{site}/api/v3/repos/{owner}/{repo}/issues/{number}/comments");
    let res = nekko_net::send("ghe", http.post(&comment_url).headers(headers).json(&json!({ "body": body })))
        .await
        .map_err(|_| "GHE request failed.".to_string())?;
    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("GHE returned {}.", res.status().as_u16()) }));
    }
    Ok(json!({ "ok": true, "message": "Comment added." }))
}

async fn comment_gitea(_ctx: &crate::routes::Ctx, url: &str, body: &str, settings: &Value) -> Result<Value, String> {
    let (token, site, kind) = ["gitea", "forgejo"]
        .iter()
        .find_map(|k| {
            crate::git_panel::gitea::gitea_connector(settings, k)
                .filter(|(_, site)| url.starts_with(site))
                .map(|(tok, site)| (tok, site, k.to_string()))
        })
        .ok_or("No Gitea/Forgejo connector for this URL.")?;

    let (repo_full, number) =
        crate::git_panel::gitea::parse_gitea_pr_url(url, &site).ok_or("Not a valid Gitea/Forgejo PR URL.")?;

    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let comment_url = format!("{site}/api/v1/repos/{repo_full}/issues/{number}/comments");
    let res = nekko_net::send(
        &kind,
        http.post(&comment_url)
            .header("Authorization", format!("token {token}"))
            .header("User-Agent", "nekko-agent")
            .json(&json!({ "body": body })),
    )
    .await
    .map_err(|_| format!("{} request failed.", kind))?;

    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("{} returned {}.", kind, res.status().as_u16()) }));
    }
    Ok(json!({ "ok": true, "message": "Comment added." }))
}

/// `gitPanel:resolve` - resolve or unresolve a review thread.
pub async fn resolve(ctx: &crate::routes::Ctx, url: &str, thread_id: &str, resolved: bool) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    match detect_host(&settings, url) {
        "gitlab" => resolve_gitlab(ctx, url, thread_id, resolved).await,
        "ghe" => {
            // GHE supports the same resolveReviewThread/unresolveReviewThread GraphQL mutations.
            resolve_ghe(ctx, thread_id, resolved, &settings).await
        }
        "gitea" | "forgejo" | "bitbucket" | "azure" => {
            Ok(json!({ "ok": false, "message": "Thread resolution is not supported on this host via this connector." }))
        }
        _ => resolve_github(ctx, thread_id, resolved).await,
    }
}

async fn resolve_github(ctx: &crate::routes::Ctx, thread_id: &str, resolved: bool) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let token = crate::workspace::github_token(&settings).ok_or("No GitHub token.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let headers = gh_headers(&token);

    let mutation_name = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
    let mutation =
        format!(r#"mutation {{ {mutation_name}(input:{{ threadId:"{thread_id}" }}) {{ thread {{ isResolved }} }} }}"#);

    let res = nekko_net::send(
        "github",
        http.post("https://api.github.com/graphql").headers(headers).json(&json!({ "query": mutation })),
    )
    .await
    .map_err(|_| "GitHub request failed.".to_string())?;
    let j: Value = res.json().await.map_err(|_| "GitHub parse error.".to_string())?;
    if let Some(errors) = j.get("errors") {
        let msg = errors
            .as_array()
            .and_then(|a| a.first())
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("Resolve failed.");
        return Ok(json!({ "ok": false, "message": msg }));
    }
    let word = if resolved { "Thread resolved." } else { "Thread reopened." };
    Ok(json!({ "ok": true, "message": word }))
}

async fn resolve_ghe(
    ctx: &crate::routes::Ctx,
    thread_id: &str,
    resolved: bool,
    settings: &Value,
) -> Result<Value, String> {
    let (token, site) = crate::git_panel::ghe::ghe_connector(settings).ok_or("GHE connector not connected.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();
    let headers = gh_headers(&token);
    let graphql_url = format!("{site}/api/graphql");
    let _ = ctx;

    let mutation_name = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
    let mutation =
        format!(r#"mutation {{ {mutation_name}(input:{{ threadId:"{thread_id}" }}) {{ thread {{ isResolved }} }} }}"#);

    let res = nekko_net::send("ghe", http.post(&graphql_url).headers(headers).json(&json!({ "query": mutation })))
        .await
        .map_err(|_| "GHE request failed.".to_string())?;
    let j: Value = res.json().await.map_err(|_| "GHE parse error.".to_string())?;
    if let Some(errors) = j.get("errors") {
        let msg = errors
            .as_array()
            .and_then(|a| a.first())
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("Resolve failed.");
        return Ok(json!({ "ok": false, "message": msg }));
    }
    let word = if resolved { "Thread resolved." } else { "Thread reopened." };
    Ok(json!({ "ok": true, "message": word }))
}

async fn resolve_gitlab(ctx: &crate::routes::Ctx, url: &str, thread_id: &str, resolved: bool) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let (token, gl_settings) = gitlab_connector(&settings).ok_or("GitLab connector not connected.")?;
    let base = nekko_connectors::connectors::gitlab_base(gl_settings.as_object().map(|_| &gl_settings))
        .unwrap_or_else(|_| "https://gitlab.com".into());
    let site = base.trim_end_matches('/').to_string();
    let (project_id, iid) =
        crate::git_panel::gitlab::parse_gitlab_mr_url_pub(url, &site).ok_or("Not a valid GitLab MR URL.")?;
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().unwrap_or_default();

    let disc_url = format!("{site}/api/v4/projects/{project_id}/merge_requests/{iid}/discussions/{thread_id}");
    let res = nekko_net::send(
        "gitlab",
        http.put(&disc_url)
            .header("PRIVATE-TOKEN", &token)
            .header("User-Agent", "nekko-agent")
            .json(&json!({ "resolved": resolved })),
    )
    .await
    .map_err(|_| "GitLab request failed.".to_string())?;
    if !res.status().is_success() {
        return Ok(json!({ "ok": false, "message": format!("GitLab returned {}.", res.status().as_u16()) }));
    }
    let word = if resolved { "Thread resolved." } else { "Thread reopened." };
    Ok(json!({ "ok": true, "message": word }))
}
