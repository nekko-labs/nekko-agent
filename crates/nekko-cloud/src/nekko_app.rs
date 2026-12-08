//! Long-poll offer API for the Nekko App (`@nekko-agent` routing, decision 0168).
//!
//! When a computer is signed in to Nekko Cloud and has at least one enabled
//! **Answer @nekko-agent** workflow, it long-polls `GET /v1/nekko-app/offers`
//! to receive requests that Cloud routed to it. Each accepted offer is
//! dispatched into the workflow engine as a `github_mention` connector event
//! with `payload.claimed = true` (so the template's claim step is skipped).

use crate::http::{Api, HttpError};
use serde_json::{Value, json};

/// An offer from Nekko Cloud: a `@nekko-agent` request ready for this computer.
#[derive(Debug)]
pub struct Offer {
    pub offer_id: String,
    /// Unix timestamp (ms) by which the computer must accept, or Cloud moves on.
    pub accept_by_ms: f64,
    /// The request payload (snake_case fields per the contract in decision 0168).
    pub request: Value,
}

/// Long-poll for one offer.
///
/// Sends `GET /v1/nekko-app/offers?wait=25&repos=<repos>&idle=<0|1>`.
/// Returns `Ok(Some(offer))` on `200`, `Ok(None)` on 204 (timeout / no offer),
/// and `Err` on HTTP errors.
pub async fn poll_offers(api: &Api, token: &str, repos: &[String], idle: bool) -> Result<Option<Offer>, HttpError> {
    if repos.is_empty() {
        return Ok(None);
    }
    let repos_param = repos.join(",");
    let idle_param = if idle { "1" } else { "0" };
    let path = format!("/v1/nekko-app/offers?wait=25&repos={}&idle={}", repos_param, idle_param);
    match api.send(token, reqwest::Method::GET, &path, None).await {
        Ok(body) => {
            let offer_id = body["offerId"].as_str().unwrap_or("").to_string();
            if offer_id.is_empty() {
                return Ok(None);
            }
            let accept_by_ms = body["acceptBy"].as_f64().unwrap_or(0.0);
            Ok(Some(Offer { offer_id, accept_by_ms, request: body["request"].clone() }))
        }
        // 204 No Content: the long-poll timed out with no offer waiting.
        Err(e) if e.status == 204 => Ok(None),
        Err(e) => Err(e),
    }
}

/// Accept an offer. Returns `true` when accepted, `false` when it was already
/// taken (409) and should be dropped.
pub async fn accept_offer(api: &Api, token: &str, offer_id: &str) -> Result<bool, HttpError> {
    match api.send(token, reqwest::Method::POST, &format!("/v1/nekko-app/offers/{offer_id}/accept"), None).await {
        Ok(_) => Ok(true),
        Err(e) if e.status == 409 => Ok(false),
        Err(e) => Err(e),
    }
}

/// Renew the lease while the run is in progress (every ~30 s).
pub async fn heartbeat_offer(api: &Api, token: &str, offer_id: &str) -> Result<(), HttpError> {
    api.send(token, reqwest::Method::POST, &format!("/v1/nekko-app/offers/{offer_id}/heartbeat"), None)
        .await
        .map(|_| ())
}

/// Signal that the run finished. `status` is `"ok"` or `"error"`.
pub async fn done_offer(
    api: &Api,
    token: &str,
    offer_id: &str,
    status: &str,
    error: Option<&str>,
) -> Result<(), HttpError> {
    let mut body = json!({ "status": status });
    if let Some(msg) = error {
        body["error"] = json!(msg);
    }
    api.send(token, reqwest::Method::POST, &format!("/v1/nekko-app/offers/{offer_id}/done"), Some(body))
        .await
        .map(|_| ())
}

/// Build a `github_mention` connector event from a Cloud offer's request
/// (snake_case fields as sent by the Cloud API).
///
/// The `claimed` field is set to `"true"` so the template skips
/// `github.claimComment` (Cloud already added the bot reaction).
pub fn offer_to_event(request: &Value) -> Value {
    let repo = request["repo"].as_str().unwrap_or("").to_string();
    let number = request.get("number").cloned().unwrap_or(Value::Null);
    let is_pr = request["is_pr"].as_bool().unwrap_or(false);
    let comment_id = request.get("comment_id").cloned().unwrap_or(Value::Null);
    let command = request["command"].as_str().unwrap_or("ask").to_string();
    let text = request["text"].as_str().unwrap_or("").to_string();
    let author = request["author"].as_str().unwrap_or("").to_string();
    let author_id = request.get("author_id").cloned().unwrap_or(Value::Null);
    let author_association = request["author_association"].as_str().unwrap_or("").to_string();
    let html_url = request["html_url"].as_str().unwrap_or("").to_string();
    let is_fork = request["is_fork"].as_bool().unwrap_or(false);

    // Build the payload with all fields the engine and template expect.
    let mut payload = json!({
        "comment_id": comment_id,
        "number": number,
        "is_pr": is_pr,
        "command": command,
        "text": text,
        "author": author,
        "author_id": author_id,
        "author_association": author_association,
        "html_url": html_url,
        "is_fork": is_fork,
        // Cloud already added the eyes reaction; skip the claim step.
        "claimed": "true",
    });

    // PR-only fields: only include when present.
    for key in &["pr_author_association", "title", "sha", "branch", "base"] {
        if let Some(v) = request.get(*key) {
            payload[key] = v.clone();
        }
    }

    // Unique event id: `offer:<comment_id>` mirrors the poll's `mention:<comment_id>`.
    let comment_id_str = comment_id.as_u64().map(|n| n.to_string()).unwrap_or_else(|| comment_id.to_string());
    let ev_id = format!("offer:{}", comment_id_str);
    // Cursor is now; the offer loop is not cursor-based.
    let cursor =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);

    json!({
        "id": ev_id,
        "cursor": cursor,
        "event": "github_mention",
        "source": repo,
        "payload": payload,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_to_event_sets_claimed_and_maps_fields() {
        let req = json!({
            "repo": "o/r",
            "number": 42,
            "is_pr": true,
            "comment_id": 999,
            "command": "review",
            "text": "",
            "author": "alice",
            "author_id": 7,
            "author_association": "COLLABORATOR",
            "html_url": "https://github.com/o/r/pull/42#issuecomment-999",
            "is_fork": false,
            "pr_author_association": "OWNER",
            "title": "My PR",
            "sha": "abc123",
            "branch": "feat",
            "base": "main",
        });
        let ev = offer_to_event(&req);
        assert_eq!(ev["event"], "github_mention");
        assert_eq!(ev["source"], "o/r");
        assert_eq!(ev["id"], "offer:999");
        let p = &ev["payload"];
        assert_eq!(p["claimed"], "true");
        assert_eq!(p["number"], 42);
        assert_eq!(p["is_pr"], true);
        assert_eq!(p["command"], "review");
        assert_eq!(p["author"], "alice");
        assert_eq!(p["is_fork"], false);
        assert_eq!(p["title"], "My PR");
        assert_eq!(p["sha"], "abc123");
    }

    #[test]
    fn offer_to_event_works_for_issues() {
        let req = json!({
            "repo": "o/r",
            "number": 5,
            "is_pr": false,
            "comment_id": 100,
            "command": "ask",
            "text": "What does this do?",
            "author": "bob",
            "author_id": 8,
            "author_association": "MEMBER",
            "html_url": "https://github.com/o/r/issues/5#issuecomment-100",
            "is_fork": false,
        });
        let ev = offer_to_event(&req);
        assert_eq!(ev["payload"]["claimed"], "true");
        assert_eq!(ev["payload"]["is_pr"], false);
        // PR-only fields absent.
        assert!(ev["payload"]["title"].is_null());
    }
}
