//! Long-poll offer API for the Nekko App (`@nekko-agent` routing, decision 0168).
//!
//! When a computer is signed in to Nekko Cloud and has at least one enabled
//! **Answer @nekko-agent** workflow, it long-polls `GET /v1/nekko-app/offers`
//! to receive requests that Cloud routed to it. Each accepted offer is
//! dispatched into the workflow engine as a `github_mention` connector event
//! with `payload.claimed = "true"` (so the template's claim step is skipped:
//! Cloud already added the bot's eyes reaction).
//!
//! The wire format is the Cloud API's (`apps/nekko-agent-api/src/github-offers.ts`):
//! `200 { offerId: number, acceptBy: ISO time, request: {...camelCase} }` or 204.

use crate::http::{Api, HttpError};
use serde_json::{Map, Value, json};

/// An offer from Nekko Cloud: a `@nekko-agent` request ready for this computer.
#[derive(Debug)]
pub struct Offer {
    pub offer_id: String,
    /// Unix time (ms) by which the computer must accept, or Cloud moves on; 0 when unknown.
    pub accept_by_ms: f64,
    /// The request, camelCase as Cloud sends it (see [`offer_to_event`]).
    pub request: Value,
}

/// How a run went, as `POST .../done` takes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfferOutcome {
    Answered,
    Failed,
}

impl OfferOutcome {
    fn as_str(self) -> &'static str {
        match self {
            Self::Answered => "answered",
            Self::Failed => "failed",
        }
    }
}

/// An offer from a 200 answer; `None` for 204 (empty body) or anything without an id.
pub fn parse_offer(body: &Value) -> Option<Offer> {
    let offer_id = match body.get("offerId") {
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => return None,
    };
    let accept_by_ms = match body.get("acceptBy") {
        Some(Value::String(s)) => {
            chrono::DateTime::parse_from_rfc3339(s).map(|t| t.timestamp_millis() as f64).unwrap_or(0.0)
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        _ => 0.0,
    };
    let request = body.get("request").cloned().filter(Value::is_object)?;
    Some(Offer { offer_id, accept_by_ms, request })
}

/// Long-poll for one offer: `Ok(None)` when the wait ended with nothing.
pub async fn poll_offers(api: &Api, token: &str, repos: &[String], idle: bool) -> Result<Option<Offer>, HttpError> {
    if repos.is_empty() {
        return Ok(None);
    }
    let repos_param: Vec<String> = repos.iter().map(|r| urlencoding(r)).collect();
    let path =
        format!("/v1/nekko-app/offers?wait=25&repos={}&idle={}", repos_param.join(","), if idle { 1 } else { 0 });
    let body = api.send(token, reqwest::Method::GET, &path, None).await?;
    Ok(parse_offer(&body))
}

/// `owner/name` is safe in a query already; anything else is percent-encoded.
fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Accept an offer: `Ok(true)` when it is ours, `Ok(false)` when it is gone (409).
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

/// Say how the run went.
pub async fn done_offer(
    api: &Api,
    token: &str,
    offer_id: &str,
    outcome: OfferOutcome,
    error: Option<&str>,
) -> Result<(), HttpError> {
    let mut body = json!({ "status": outcome.as_str() });
    if let Some(msg) = error {
        body["error"] = json!(msg.chars().take(500).collect::<String>());
    }
    api.send(token, reqwest::Method::POST, &format!("/v1/nekko-app/offers/{offer_id}/done"), Some(body))
        .await
        .map(|_| ())
}

/// The engine event for an offered request: the same shape the GitHub
/// connector poll dispatches (`kind: connector`, `connector: github`, the
/// repo, and the payload in the poll's snake_case names), so the Answer
/// workflow's `github_mention` trigger for that repo matches it, plus
/// `claimed: "true"`.
pub fn offer_to_event(request: &Value) -> Value {
    let s = |k: &str| request.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let b = |k: &str| request.get(k).and_then(Value::as_bool).unwrap_or(false);
    let repo = s("repo");
    let author = s("author");
    let command = s("command");
    let number = request.get("number").cloned().unwrap_or(Value::Null);
    let comment_id = request.get("commentId").cloned().unwrap_or(Value::Null);
    let mut payload = Map::new();
    payload.insert("comment_id".into(), comment_id);
    payload.insert("number".into(), number.clone());
    payload.insert("is_pr".into(), json!(b("isPr")));
    payload.insert("command".into(), json!(command));
    payload.insert("text".into(), json!(s("text")));
    payload.insert("author".into(), json!(author));
    payload.insert("author_association".into(), json!(s("authorAssociation")));
    payload.insert("html_url".into(), json!(s("htmlUrl")));
    payload.insert("claimed".into(), json!("true"));
    if b("isPr") {
        // A missing fork flag reads as a fork: its code is then never checked out.
        payload.insert("is_fork".into(), json!(request.get("isFork").and_then(Value::as_bool).unwrap_or(true)));
        for (from, to) in [
            ("prAuthorAssociation", "pr_author_association"),
            ("title", "title"),
            ("sha", "sha"),
            ("branch", "branch"),
            ("base", "base"),
        ] {
            if let Some(v) = request.get(from).filter(|v| !v.is_null()) {
                payload.insert(to.into(), v.clone());
            }
        }
    }
    let what = if command == "ask" { "asked".to_string() } else { format!("asked for {command}") };
    json!({
        "kind": "connector",
        "connector": "github",
        "event": "github_mention",
        "repo": repo,
        "text": format!("{author} {what} on #{number}"),
        "actor": author,
        "payload": Value::Object(payload),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_cloud_api_answer() {
        let body = json!({ "offerId": 17, "acceptBy": "2026-12-08T10:00:15.000Z", "request": { "repo": "o/r" } });
        let o = parse_offer(&body).unwrap();
        assert_eq!(o.offer_id, "17");
        assert_eq!(o.accept_by_ms, 1_796_724_015_000.0);
        assert_eq!(o.request["repo"], "o/r");
        // 204 arrives as an empty body.
        assert!(parse_offer(&Value::Null).is_none());
        assert!(parse_offer(&json!({ "offerId": 1 })).is_none());
    }

    #[test]
    fn a_pr_request_becomes_the_event_the_answer_trigger_matches() {
        let req = json!({
            "repo": "o/r", "number": 42, "isPr": true, "commentId": 999, "command": "review", "text": "the SQL",
            "author": "alice", "authorId": 7, "authorAssociation": "COLLABORATOR",
            "htmlUrl": "https://github.com/o/r/pull/42#issuecomment-999", "isFork": false,
            "prAuthorAssociation": "OWNER", "title": "My PR", "sha": "abc123", "branch": "feat", "base": "main",
        });
        let ev = offer_to_event(&req);
        assert_eq!(ev["kind"], "connector");
        assert_eq!(ev["connector"], "github");
        assert_eq!(ev["event"], "github_mention");
        assert_eq!(ev["repo"], "o/r");
        assert_eq!(ev["actor"], "alice");
        assert_eq!(ev["text"], "alice asked for review on #42");
        assert_eq!(
            ev["payload"],
            json!({
                "comment_id": 999, "number": 42, "is_pr": true, "command": "review", "text": "the SQL",
                "author": "alice", "author_association": "COLLABORATOR",
                "html_url": "https://github.com/o/r/pull/42#issuecomment-999", "claimed": "true",
                "is_fork": false, "pr_author_association": "OWNER", "title": "My PR", "sha": "abc123",
                "branch": "feat", "base": "main",
            })
        );
    }

    #[test]
    fn an_issue_request_has_no_pr_fields_and_a_pr_without_a_fork_flag_counts_as_a_fork() {
        let issue = offer_to_event(
            &json!({ "repo": "o/r", "number": 5, "isPr": false, "commentId": 100, "command": "ask", "text": "why?", "author": "bob" }),
        );
        assert_eq!(issue["text"], "bob asked on #5");
        assert!(issue["payload"].get("is_fork").is_none());
        assert!(issue["payload"].get("title").is_none());
        let pr = offer_to_event(
            &json!({ "repo": "o/r", "number": 6, "isPr": true, "commentId": 1, "command": "ask", "author": "bob" }),
        );
        assert_eq!(pr["payload"]["is_fork"], true);
    }

    #[test]
    fn repos_are_query_safe() {
        assert_eq!(urlencoding("o/r.js"), "o/r.js");
        assert_eq!(urlencoding("o/a&b"), "o/a%26b");
    }
}
