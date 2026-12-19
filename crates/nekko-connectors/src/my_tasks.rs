//! Next up's tasks: the open tasks assigned to the connected account itself
//! (the token's owner is "me"), with due dates and status, and the opt-in
//! write-back that marks one done or adds a comment. Linear and Floop for now;
//! any other task tool reads as `fetch` does, without dates or an owner.

use crate::connectors::{fetch_entry, floop_site};
use crate::http::{Http, Request, Response};
use crate::js::{self, arr, at, encode_uri_component, obj, or_empty, string};
use serde_json::{Value, json};

/// Task tools Next up can write back to, when the person turns it on for that tool.
pub const WRITABLE: &[&str] = &["linear", "floop"];

/// What write-back may do to a task.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    Done,
    Comment,
}

impl Act {
    pub fn parse(word: &str) -> Option<Act> {
        match word {
            "done" => Some(Act::Done),
            "comment" => Some(Act::Comment),
            _ => None,
        }
    }
}

/// The longest comment write-back sends.
const MAX_COMMENT: usize = 4000;

fn ok_or(res: &Response, label: &str) -> Result<(), String> {
    if res.ok() { Ok(()) } else { Err(format!("{label} {}", res.status)) }
}

/// A Linear API key goes in `Authorization` as it is; an account's OAuth token as `Bearer`.
fn linear_auth(entry: &Value, token: &str) -> String {
    if entry.get("accountRead").is_some_and(Value::is_object) { format!("Bearer {token}") } else { token.to_string() }
}

async fn linear_gql(http: &dyn Http, auth: &str, query: &str, variables: Value) -> Result<Value, String> {
    let body = nekko_js::stringify(&json!({ "query": query, "variables": variables }));
    let res = http
        .send(Request::post(
            "https://api.linear.app/graphql",
            &[("Content-Type", "application/json"), ("Authorization", auth)],
            Some(body),
        ))
        .await?;
    ok_or(&res, "Linear")?;
    let json = js::parse_json(&res.body)?;
    if let Some(e) = json.get("errors").and_then(Value::as_array).and_then(|e| e.first()) {
        return Err(format!("Linear: {}", or_empty(e.get("message"))));
    }
    Ok(json)
}

/// `YYYY-MM-DD` or nothing: the only due-date shape Next up shows.
fn day(v: Option<&Value>) -> Option<Value> {
    let s = v.and_then(Value::as_str)?.get(..10)?;
    let b = s.as_bytes();
    let shaped = b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit());
    shaped.then(|| json!(s))
}

const LINEAR_ASSIGNED: &str = "{ viewer { name displayName assignedIssues(first: 50, orderBy: updatedAt, filter: { state: { type: { nin: [\"completed\", \"canceled\"] } } }) { nodes { id identifier title url description dueDate state { name } } } } }";

async fn linear_assigned(http: &dyn Http, entry: &Value, token: &str) -> Result<Value, String> {
    let json = linear_gql(http, &linear_auth(entry, token), LINEAR_ASSIGNED, json!({})).await?;
    let viewer = at(&json, &["data", "viewer"]).cloned().unwrap_or(Value::Null);
    let me = [viewer.get("displayName"), viewer.get("name")].into_iter().map(or_empty).find(|n| !n.is_empty());
    let items: Vec<Value> = arr(at(&viewer, &["assignedIssues", "nodes"]))
        .iter()
        .map(|n| {
            let status = or_empty(n.get("state").and_then(|s| s.get("name")));
            obj(vec![
                ("id", n.get("id").cloned()),
                ("title", Some(json!(format!("{} {}", string(n.get("identifier")), string(n.get("title")))))),
                (
                    "subtitle",
                    Some(json!(if status.is_empty() {
                        "Linear issue".into()
                    } else {
                        format!("Linear issue \u{b7} {status}")
                    })),
                ),
                ("url", n.get("url").cloned()),
                ("body", Some(json!(or_empty(n.get("description"))))),
                ("due", day(n.get("dueDate"))),
                ("status", (!status.is_empty()).then(|| json!(status))),
            ])
        })
        .collect();
    Ok(json!({ "me": me, "items": items }))
}

fn floop_status(raw: &str) -> &'static str {
    match raw {
        "in_progress" => "in progress",
        "in_review" => "in review",
        "blocked" => "blocked",
        "backlog" => "backlog",
        _ => "to do",
    }
}

async fn floop_assigned(http: &dyn Http, entry: &Value, token: &str) -> Result<Value, String> {
    let site = floop_site(entry.get("settings"))?;
    let auth = format!("Bearer {token}");
    let headers = [("Authorization", auth.as_str()), ("Accept", "application/json")];
    let (me, list) = futures_util::future::join(
        http.send(Request::get(format!("{site}/api/v1/me"), &headers)),
        http.send(Request::get(format!("{site}/api/v1/items?assignee=me&open=true&limit=100"), &headers)),
    )
    .await;
    let list = list?;
    ok_or(&list, "Floop")?;
    let json = js::parse_json(&list.body)?;
    // Who the token is: shown beside the source so people can see whose tasks these are.
    let me = me.ok().filter(Response::ok).and_then(|r| js::parse_json(&r.body).ok()).and_then(|j| {
        let actor = j.get("actor")?;
        [actor.get("name"), actor.get("handle")].into_iter().map(or_empty).find(|n| !n.is_empty())
    });
    let items: Vec<Value> = arr(Some(&json))
        .iter()
        .map(|t| {
            let status = floop_status(&or_empty(t.get("status")));
            let stream = if or_empty(t.get("stream")) == "agent" { "agent task" } else { "task" };
            let project = or_empty(t.get("project").and_then(|p| p.get("name")));
            let subtitle = if project.is_empty() {
                format!("Floop {stream} \u{b7} {status}")
            } else {
                format!("Floop {stream} \u{b7} {status} \u{b7} {project}")
            };
            let number = string(t.get("number"));
            obj(vec![
                ("id", Some(json!(number.clone()))),
                ("title", Some(json!(format!("#{number} {}", or_empty(t.get("title")))))),
                ("subtitle", Some(json!(subtitle))),
                ("url", Some(json!(format!("{site}/items/{number}")))),
                ("body", Some(json!(or_empty(t.get("body"))))),
                ("due", day(t.get("dueOn"))),
                ("status", Some(json!(status))),
            ])
        })
        .collect();
    Ok(json!({ "me": me, "items": items }))
}

/// `{ me, items }` for one connected entry (key-based or an account), as `fetch_entry`
/// takes it: `me` is the account's own name when the tool says, `items` the open tasks
/// assigned to it, each with `due` (`YYYY-MM-DD`) and `status` where the tool has them.
pub async fn assigned_entry(http: &dyn Http, entry: &Value) -> Result<Value, String> {
    let kind = entry.get("kind").and_then(Value::as_str).unwrap_or("");
    let token = entry.get("token").map(nekko_js::display).unwrap_or_default();
    match kind {
        "linear" => linear_assigned(http, entry, &token).await,
        "floop" => floop_assigned(http, entry, &token).await,
        _ => Ok(json!({ "me": null, "items": fetch_entry(http, entry, None).await? })),
    }
}

/// Marks a task done or adds a comment to it, for a kind in `WRITABLE`. The caller
/// checks the person turned write-back on for this tool.
pub async fn act_entry(http: &dyn Http, entry: &Value, id: &str, act: Act, text: &str) -> Result<(), String> {
    let kind = entry.get("kind").and_then(Value::as_str).unwrap_or("");
    let token = entry.get("token").map(nekko_js::display).unwrap_or_default();
    let text = text.trim();
    if act == Act::Comment && text.is_empty() {
        return Err("Write the comment first.".into());
    }
    if text.chars().count() > MAX_COMMENT {
        return Err(format!("Keep the comment under {MAX_COMMENT} characters."));
    }
    match kind {
        "linear" => linear_act(http, entry, &token, id, act, text).await,
        "floop" => floop_act(http, entry, &token, id, act, text).await,
        _ => Err("Next up can't update this tool.".into()),
    }
}

async fn linear_act(http: &dyn Http, entry: &Value, token: &str, id: &str, act: Act, text: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("That isn't a Linear issue.".into());
    }
    let auth = linear_auth(entry, token);
    let ok = match act {
        Act::Comment => {
            let j = linear_gql(
                http,
                &auth,
                "mutation($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }",
                json!({ "id": id, "body": text }),
            )
            .await?;
            at(&j, &["data", "commentCreate", "success"]).and_then(Value::as_bool)
        }
        Act::Done => {
            // The issue's team decides which state is "done": its first completed one.
            let j = linear_gql(
                http,
                &auth,
                "query($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: \"completed\" } }) { nodes { id position } } } } }",
                json!({ "id": id }),
            )
            .await?;
            let states = arr(at(&j, &["data", "issue", "team", "states", "nodes"]));
            let done = states
                .iter()
                .min_by(|a, b| {
                    let p = |s: &Value| s.get("position").and_then(Value::as_f64).unwrap_or(f64::MAX);
                    p(a).total_cmp(&p(b))
                })
                .map(|s| or_empty(s.get("id")))
                .filter(|s| !s.is_empty())
                .ok_or("Linear has no done state for this issue's team.")?;
            let j = linear_gql(
                http,
                &auth,
                "mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }",
                json!({ "id": id, "state": done }),
            )
            .await?;
            at(&j, &["data", "issueUpdate", "success"]).and_then(Value::as_bool)
        }
    };
    if ok == Some(true) { Ok(()) } else { Err("Linear didn't take the change.".into()) }
}

async fn floop_act(http: &dyn Http, entry: &Value, token: &str, id: &str, act: Act, text: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 12 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("That isn't a Floop task.".into());
    }
    let site = floop_site(entry.get("settings"))?;
    let auth = format!("Bearer {token}");
    let number = encode_uri_component(id);
    let (url, body) = match act {
        Act::Done => (format!("{site}/api/v1/items/{number}/done"), json!({})),
        Act::Comment => (format!("{site}/api/v1/items/{number}/comments"), json!({ "body": text })),
    };
    let res = http
        .send(Request::post(
            url,
            &[("Authorization", auth.as_str()), ("Content-Type", "application/json"), ("Accept", "application/json")],
            Some(nekko_js::stringify(&body)),
        ))
        .await?;
    ok_or(&res, "Floop")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::BoxFut;
    use std::sync::Mutex;

    /// Answers each request with the next scripted body and records `METHOD url auth body`.
    struct Scripted(Mutex<Vec<String>>, Mutex<Vec<(u16, Value)>>);

    impl Http for Scripted {
        fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
            Box::pin(async move {
                let auth =
                    req.headers.iter().find(|(k, _)| k == "Authorization").map(|(_, v)| v.clone()).unwrap_or_default();
                self.0.lock().unwrap().push(format!(
                    "{} {} {auth} {}",
                    req.method,
                    req.url,
                    req.body.clone().unwrap_or_default()
                ));
                let (status, body) = self.1.lock().unwrap().remove(0);
                Ok(Response { status, body: body.to_string(), location: None })
            })
        }
    }

    fn scripted(replies: Vec<(u16, Value)>) -> Scripted {
        Scripted(Mutex::default(), Mutex::new(replies))
    }

    #[tokio::test]
    async fn linear_reads_the_keys_own_open_issues_with_due_dates() {
        let http = scripted(vec![(
            200,
            json!({ "data": { "viewer": { "name": "Sam Lee", "displayName": "sam", "assignedIssues": { "nodes": [
                { "id": "u1", "identifier": "ENG-4", "title": "Fix sync", "url": "https://linear.app/x/ENG-4", "description": null, "dueDate": "2026-12-22", "state": { "name": "In Progress" } },
                { "id": "u2", "identifier": "ENG-5", "title": "Docs", "url": "https://linear.app/x/ENG-5", "dueDate": "soon" }
            ] } } } }),
        )]);
        let out = assigned_entry(&http, &json!({ "kind": "linear", "token": "lin_api_K" })).await.unwrap();
        assert_eq!(out["me"], "sam");
        assert_eq!(out["items"][0]["title"], "ENG-4 Fix sync");
        assert_eq!(out["items"][0]["due"], "2026-12-22");
        assert_eq!(out["items"][0]["status"], "In Progress");
        assert_eq!(out["items"][0]["subtitle"], "Linear issue \u{b7} In Progress");
        assert!(out["items"][1].get("due").is_none(), "a malformed date is dropped");
        let sent = http.0.lock().unwrap();
        assert!(sent[0].contains("viewer") && sent[0].contains("assignedIssues"), "{sent:?}");
        assert!(sent[0].contains(" lin_api_K "), "an API key goes as it is: {sent:?}");
    }

    #[tokio::test]
    async fn a_linear_account_sends_its_token_as_bearer() {
        let http = scripted(vec![(200, json!({ "data": { "viewer": { "assignedIssues": { "nodes": [] } } } }))]);
        let entry = json!({ "kind": "linear", "token": "oauth", "accountRead": { "selection": {} } });
        assert_eq!(assigned_entry(&http, &entry).await.unwrap()["me"], Value::Null);
        assert!(http.0.lock().unwrap()[0].contains(" Bearer oauth "));
    }

    #[tokio::test]
    async fn floop_reads_me_and_due_dates() {
        let http = scripted(vec![
            (200, json!({ "actor": { "name": "Sam", "handle": "sam" } })),
            (
                200,
                json!([{ "number": 12, "title": "Ship", "status": "in_progress", "dueOn": "2026-12-20", "project": { "name": "Launch" } }]),
            ),
        ]);
        let entry = json!({ "kind": "floop", "token": "T", "settings": { "url": "https://floop.example/" } });
        let out = assigned_entry(&http, &entry).await.unwrap();
        assert_eq!(out["me"], "Sam");
        assert_eq!(out["items"][0]["id"], "12");
        assert_eq!(out["items"][0]["due"], "2026-12-20");
        assert_eq!(out["items"][0]["status"], "in progress");
        assert_eq!(out["items"][0]["url"], "https://floop.example/items/12");
    }

    #[tokio::test]
    async fn linear_done_moves_the_issue_to_its_teams_first_completed_state() {
        let http = scripted(vec![
            (
                200,
                json!({ "data": { "issue": { "team": { "states": { "nodes": [{ "id": "late", "position": 9 }, { "id": "done", "position": 1 }] } } } } }),
            ),
            (200, json!({ "data": { "issueUpdate": { "success": true } } })),
        ]);
        act_entry(&http, &json!({ "kind": "linear", "token": "K" }), "u1", Act::Done, "").await.unwrap();
        let sent = http.0.lock().unwrap();
        assert!(sent[1].contains("issueUpdate") && sent[1].contains("\"state\":\"done\""), "{sent:?}");
    }

    #[tokio::test]
    async fn floop_writes_go_to_the_done_and_comments_routes() {
        let entry = json!({ "kind": "floop", "token": "T", "settings": { "url": "https://floop.example" } });
        let http = scripted(vec![(200, json!({})), (200, json!({}))]);
        act_entry(&http, &entry, "12", Act::Done, "").await.unwrap();
        act_entry(&http, &entry, "12", Act::Comment, " Looks good ").await.unwrap();
        let sent = http.0.lock().unwrap();
        assert!(sent[0].starts_with("POST https://floop.example/api/v1/items/12/done "));
        assert!(
            sent[1].starts_with("POST https://floop.example/api/v1/items/12/comments ")
                && sent[1].ends_with("{\"body\":\"Looks good\"}")
        );
    }

    #[tokio::test]
    async fn write_back_refuses_odd_ids_empty_comments_and_other_tools() {
        let http = scripted(vec![]);
        let floop = json!({ "kind": "floop", "token": "T", "settings": { "url": "https://floop.example" } });
        assert_eq!(act_entry(&http, &floop, "12/../x", Act::Done, "").await.unwrap_err(), "That isn't a Floop task.");
        assert_eq!(act_entry(&http, &floop, "12", Act::Comment, "  ").await.unwrap_err(), "Write the comment first.");
        let jira = json!({ "kind": "jira", "token": "T" });
        assert_eq!(act_entry(&http, &jira, "1", Act::Done, "").await.unwrap_err(), "Next up can't update this tool.");
        assert!(http.0.lock().unwrap().is_empty());
    }
}
