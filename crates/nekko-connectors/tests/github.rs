//! The GitHub CI and PR sources and actions (#682) against scripted replies:
//! the requests they send and what they return.

use nekko_connectors::http::{BoxFut, Http, Request, Response};
use nekko_connectors::{poll, run_action};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Mutex;

/// Replies in order (`(status, body, location)`) and the requests seen.
#[derive(Default)]
struct Scripted {
    replies: Mutex<VecDeque<(u16, String, Option<String>)>>,
    seen: Mutex<Vec<Request>>,
}

impl Scripted {
    fn new(replies: Vec<(u16, Value)>) -> Self {
        let s = Self::default();
        for (status, body) in replies {
            s.push(status, body);
        }
        s
    }
    fn push(&self, status: u16, body: Value) {
        let text = match body {
            Value::String(t) => t,
            v => v.to_string(),
        };
        self.replies.lock().unwrap().push_back((status, text, None));
    }
    fn redirect(&self, to: &str) {
        self.replies.lock().unwrap().push_back((302, String::new(), Some(to.into())));
    }
    fn urls(&self) -> Vec<String> {
        self.seen.lock().unwrap().iter().map(|r| format!("{} {}", r.method, r.url)).collect()
    }
    fn request(&self, i: usize) -> Request {
        self.seen.lock().unwrap()[i].clone()
    }
}

impl Http for Scripted {
    fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
        self.seen.lock().unwrap().push(req);
        let next = self.replies.lock().unwrap().pop_front();
        Box::pin(async move {
            let (status, body, location) = next.ok_or_else(|| "fetch failed".to_string())?;
            Ok(Response { status, body, location })
        })
    }
}

fn header<'a>(r: &'a Request, name: &str) -> Option<&'a str> {
    r.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

const T0: f64 = 1_767_225_600_000.0; // 2026-01-01T00:00:00Z

fn run(id: u64, attempt: u64, conclusion: &str, updated: &str, prs: Value) -> Value {
    json!({
        "id": id, "run_attempt": attempt, "run_number": id + 100, "name": "CI", "head_branch": "feat",
        "head_sha": format!("sha{id}"), "html_url": format!("https://github.com/o/r/actions/runs/{id}"),
        "conclusion": conclusion, "event": "pull_request", "updated_at": updated, "created_at": "2025-12-31T00:00:00Z",
        "pull_requests": prs, "triggering_actor": { "login": "dev" },
    })
}

fn runs_settings() -> Value {
    json!({ "repo": "o/r", "event": "workflow_run_failed" })
}

/* ---------------------------- failed runs ---------------------------- */

#[tokio::test]
async fn failed_runs_keep_failures_and_timeouts_only() {
    let http = Scripted::new(vec![(
        200,
        json!({ "workflow_runs": [
            run(4, 1, "timed_out", "2026-01-01T00:04:00Z", json!([{ "number": 9 }])),
            run(3, 1, "cancelled", "2026-01-01T00:03:00Z", json!([{ "number": 9 }])),
            run(2, 1, "success", "2026-01-01T00:02:00Z", json!([{ "number": 9 }])),
            run(1, 1, "failure", "2026-01-01T00:01:00Z", json!([{ "number": 9 }])),
        ] }),
    )]);
    let out = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap();
    assert_eq!(http.urls(), ["GET https://api.github.com/repos/o/r/actions/runs?status=completed&per_page=25"]);
    assert_eq!(header(&http.request(0), "Authorization"), Some("Bearer tok"));
    let events = out["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    // Oldest first.
    assert_eq!(
        events[0],
        json!({
            "id": "1:1", "cursor": T0 as i64 + 60_000, "event": "workflow_run_failed",
            "text": "CI failed on feat (run 101)", "source": "o/r",
            "payload": {
                "run_id": 1, "run_attempt": 1, "workflow": "CI", "branch": "feat", "sha": "sha1",
                "html_url": "https://github.com/o/r/actions/runs/1", "conclusion": "failure",
                "trigger_event": "pull_request", "number": 9,
            },
            "actor": "dev",
        })
    );
    assert_eq!(events[1]["id"], "4:1");
    assert_eq!(events[1]["payload"]["conclusion"], "timed_out");
    assert_eq!(out["nextCursor"], json!(T0 as i64 + 240_000));
}

#[tokio::test]
async fn fork_pr_number_comes_from_the_commit_lookup() {
    let http = Scripted::new(vec![
        (200, json!({ "workflow_runs": [run(5, 1, "failure", "2026-01-01T00:05:00Z", json!([]))] })),
        (200, json!([{ "number": 3, "head": { "sha": "other" } }, { "number": 12, "head": { "sha": "sha5" } }])),
    ]);
    let out = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap();
    assert_eq!(http.urls()[1], "GET https://api.github.com/repos/o/r/commits/sha5/pulls");
    assert_eq!(out["events"][0]["payload"]["number"], 12);
}

#[tokio::test]
async fn a_push_with_no_pr_leaves_the_number_unset() {
    let http = Scripted::new(vec![
        (200, json!({ "workflow_runs": [run(6, 1, "failure", "2026-01-01T00:05:00Z", json!([]))] })),
        (200, json!([])),
    ]);
    let out = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap();
    assert!(out["events"][0]["payload"].get("number").is_none());
    // A failed lookup does not fail the poll either.
    let http = Scripted::new(vec![
        (200, json!({ "workflow_runs": [run(6, 1, "failure", "2026-01-01T00:05:00Z", json!([]))] })),
        (500, json!("oops")),
    ]);
    let out = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap();
    assert_eq!(out["events"].as_array().unwrap().len(), 1);
    assert!(out["events"][0]["payload"].get("number").is_none());
}

#[tokio::test]
async fn a_rerun_that_fails_again_fires_again_and_old_runs_do_not() {
    let http = Scripted::new(vec![(
        200,
        json!({ "workflow_runs": [
            run(7, 2, "failure", "2026-01-01T00:10:00Z", json!([{ "number": 9 }])),
            run(8, 1, "failure", "2026-01-01T00:00:00Z", json!([{ "number": 9 }])),
        ] }),
    )]);
    // The cursor sits after attempt 1 of run 7 and at run 8's update.
    let out = poll(&http, "github", "tok", &runs_settings(), T0 + 300_000.0).await.unwrap();
    let ids: Vec<&str> = out["events"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["7:2"]);
    assert_eq!(out["nextCursor"], json!(T0 as i64 + 600_000));
    // Nothing new: the cursor stays.
    let http = Scripted::new(vec![(200, json!({ "workflow_runs": [] }))]);
    let out = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap();
    assert_eq!(out["nextCursor"], json!(T0 as i64));
}

#[tokio::test]
async fn failed_runs_need_a_repo_and_name_the_missing_scope() {
    let http = Scripted::default();
    let err = poll(&http, "github", "tok", &json!({ "event": "workflow_run_failed" }), T0).await.unwrap_err();
    assert!(err.contains("needs a repo (owner/name)"), "{err}");
    assert!(http.urls().is_empty());

    for status in [403, 404] {
        let http = Scripted::new(vec![(status, json!({ "message": "Resource not accessible by integration" }))]);
        let err = poll(&http, "github", "tok", &runs_settings(), T0).await.unwrap_err();
        assert!(err.starts_with(&format!("GitHub {status}: can't read Actions runs on o/r")), "{err}");
        assert!(err.contains("Actions: read") && err.contains("repo scope"), "{err}");
    }
}

/* ------------------------------- PRs -------------------------------- */

fn pr(number: u64, sha: &str, updated: &str, draft: bool, head_repo: Option<&str>) -> Value {
    json!({
        "number": number, "title": format!("PR {number}"), "draft": draft, "updated_at": updated,
        "html_url": format!("https://github.com/o/r/pull/{number}"), "author_association": "CONTRIBUTOR",
        "user": { "login": "alice" },
        "head": { "ref": "feat", "sha": sha, "repo": head_repo.map(|r| json!({ "full_name": r })) },
        "base": { "ref": "main", "repo": { "full_name": "o/r" } },
    })
}

async fn poll_prs(event: &str, prs: Value, state: Option<&Value>, cursor: f64, drafts: bool) -> (Value, Scripted) {
    let http = Scripted::new(vec![(200, prs)]);
    let mut settings = json!({ "repo": "o/r", "event": event });
    if let Some(s) = state {
        settings["pollState"] = s.clone();
    }
    if drafts {
        settings["includeDrafts"] = json!(true);
    }
    let out = poll(&http, "github", "tok", &settings, cursor).await.unwrap();
    (out, http)
}

fn ids(out: &Value) -> Vec<String> {
    out["events"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn arming_records_open_prs_without_firing() {
    let (out, http) = poll_prs(
        "pr_opened",
        json!([
            pr(2, "b", "2026-01-01T00:02:00Z", false, Some("o/r")),
            pr(1, "a", "2026-01-01T00:01:00Z", false, Some("o/r"))
        ]),
        None,
        T0,
        false,
    )
    .await;
    assert_eq!(
        http.urls(),
        ["GET https://api.github.com/repos/o/r/pulls?state=open&sort=updated&direction=desc&per_page=25"]
    );
    assert!(ids(&out).is_empty());
    assert_eq!(out["pollState"], json!({ "prHeads": { "1": "a", "2": "b" } }));
    assert_eq!(out["nextCursor"], json!(T0 as i64));
}

#[tokio::test]
async fn opened_fires_once_and_a_new_push_fires_updated() {
    let armed = json!({ "prHeads": { "1": "a" } });
    let list = json!([
        pr(2, "b", "2026-01-01T00:02:00Z", false, Some("fork/r")),
        pr(1, "a", "2026-01-01T00:01:00Z", false, Some("o/r")),
    ]);
    let (out, _) = poll_prs("pr_opened", list.clone(), Some(&armed), T0, false).await;
    assert_eq!(ids(&out), ["2:b"]);
    let ev = &out["events"][0];
    assert_eq!(ev["event"], "pr_opened");
    assert_eq!(ev["text"], "PR #2 opened: PR 2");
    assert_eq!(ev["actor"], "alice");
    assert_eq!(
        ev["payload"],
        json!({
            "number": 2, "title": "PR 2", "branch": "feat", "base": "main", "sha": "b", "author": "alice",
            "author_association": "CONTRIBUTOR", "head_repo": "fork/r", "is_fork": true, "draft": false,
            "html_url": "https://github.com/o/r/pull/2",
        })
    );
    // The state carried to the next poll (as the cursor record keeps it) fires nothing again.
    let state = out["pollState"].clone();
    let (again, _) = poll_prs("pr_opened", list, Some(&state), out["nextCursor"].as_f64().unwrap(), false).await;
    assert!(ids(&again).is_empty());
    assert_eq!(again["pollState"], state);

    // A push to PR 1: pr_updated fires, pr_opened does not.
    let pushed = json!([
        pr(1, "a2", "2026-01-01T00:05:00Z", false, Some("o/r")),
        pr(2, "b", "2026-01-01T00:02:00Z", false, Some("fork/r"))
    ]);
    let (upd, _) = poll_prs("pr_updated", pushed.clone(), Some(&state), T0 + 120_000.0, false).await;
    assert_eq!(ids(&upd), ["1:a2"]);
    assert_eq!(upd["events"][0]["payload"]["is_fork"], false);
    assert_eq!(upd["events"][0]["text"], "PR #1 updated: PR 1");
    let (opened, _) = poll_prs("pr_opened", pushed, Some(&state), T0 + 120_000.0, false).await;
    assert!(ids(&opened).is_empty());
    assert_eq!(opened["pollState"]["prHeads"]["1"], "a2");
}

#[tokio::test]
async fn drafts_are_skipped_unless_asked_for() {
    let armed = json!({ "prHeads": {} });
    let list = json!([pr(3, "c", "2026-01-01T00:03:00Z", true, Some("o/r"))]);
    let (out, _) = poll_prs("pr_opened", list.clone(), Some(&armed), T0, false).await;
    assert!(ids(&out).is_empty());
    // Not recorded, so marking it ready later fires pr_opened.
    assert_eq!(out["pollState"], json!({ "prHeads": {} }));
    let (out, _) = poll_prs("pr_opened", list, Some(&armed), T0, true).await;
    assert_eq!(ids(&out), ["3:c"]);
    assert_eq!(out["events"][0]["payload"]["draft"], true);
}

#[tokio::test]
async fn a_deleted_fork_is_still_a_fork_and_a_clock_ahead_of_github_still_fires() {
    let armed = json!({ "prHeads": {} });
    let list = json!([pr(4, "d", "2026-01-01T00:00:00Z", false, None)]);
    // This machine's cursor is ahead of the PR's updated_at.
    let (out, _) = poll_prs("pr_opened", list, Some(&armed), T0 + 60_000.0, false).await;
    assert_eq!(out["events"][0]["payload"]["is_fork"], true);
    assert_eq!(out["events"][0]["payload"]["head_repo"], Value::Null);
    assert_eq!(out["events"][0]["cursor"], json!(T0 as i64 + 60_001));
}

#[tokio::test]
async fn the_head_map_is_bounded() {
    let heads: serde_json::Map<String, Value> = (0..200).map(|i| (format!("{}", 1000 + i), json!("x"))).collect();
    let state = json!({ "prHeads": heads });
    let (out, _) =
        poll_prs("pr_opened", json!([pr(7, "s", "2026-01-01T00:03:00Z", false, Some("o/r"))]), Some(&state), T0, false)
            .await;
    let kept = out["pollState"]["prHeads"].as_object().unwrap();
    assert_eq!(kept.len(), 200);
    assert!(!kept.contains_key("1000"));
    assert_eq!(kept.keys().next_back().unwrap(), "7");
}

/* --------------------------- failure logs ---------------------------- */

fn gh_config() -> Value {
    json!({ "token": "tok" })
}

fn logs_ctx() -> Value {
    json!({ "event": { "repo": "o/r", "payload": { "run_id": 77 } }, "run": { "workflowName": "CI fixer" } })
}

fn jobs(list: Value) -> Value {
    json!({ "total_count": 3, "jobs": list })
}

#[tokio::test]
async fn logs_follow_the_redirect_without_the_token() {
    let http = Scripted::new(vec![(
        200,
        jobs(json!([
            { "id": 11, "name": "build", "conclusion": "failure", "steps": [
                { "name": "Checkout", "conclusion": "success" }, { "name": "Run tests", "conclusion": "failure" } ] },
            { "id": 12, "name": "lint", "conclusion": "success", "steps": [] },
        ])),
    )]);
    http.redirect("https://pipelines.actions.githubusercontent.com/logs/11?sig=abc");
    let log =
        "2026-01-01T00:00:00.0000000Z setup\n2026-01-01T00:00:01.0000000Z \u{1b}[31m##[error]tests failed\u{1b}[0m\n";
    http.push(200, json!(log));
    let out = run_action(&http, "github.runFailureLogs", Some(&gh_config()), &json!({}), &logs_ctx()).await;
    assert!(!out.is_error, "{}", out.output);
    assert_eq!(out.output, "### build / Run tests\nsetup\n##[error]tests failed");
    assert_eq!(
        http.urls(),
        [
            "GET https://api.github.com/repos/o/r/actions/runs/77/jobs?filter=latest&per_page=100",
            "GET https://api.github.com/repos/o/r/actions/jobs/11/logs",
            "GET https://pipelines.actions.githubusercontent.com/logs/11?sig=abc",
        ]
    );
    let api = http.request(1);
    assert!(api.no_redirect, "the API hop must not be followed automatically");
    assert_eq!(header(&api, "Authorization"), Some("Bearer tok"));
    let blob = http.request(2);
    assert_eq!(header(&blob, "Authorization"), None);
    assert!(blob.headers.iter().all(|(_, v)| !v.contains("tok")));
}

#[tokio::test]
async fn logs_cap_each_job_and_the_job_count() {
    let failing = |id: u64| json!({ "id": id, "name": format!("job{id}"), "conclusion": "failure", "steps": [] });
    let http = Scripted::new(vec![(200, jobs(json!([failing(1), failing(2), failing(3)])))]);
    let long: String = (0..5000).map(|i| format!("line {i}\n")).collect();
    for _ in 0..2 {
        http.redirect("https://blob.example/x");
        http.push(200, json!(long.clone()));
    }
    let params = json!({ "max_bytes_per_job": 1000, "max_jobs": 2 });
    let out = run_action(&http, "github.runFailureLogs", Some(&gh_config()), &params, &logs_ctx()).await;
    assert!(!out.is_error, "{}", out.output);
    let sections: Vec<&str> = out.output.split("\n\n").collect();
    assert_eq!(sections.len(), 3);
    assert!(sections[0].starts_with("### job1\n… (earlier lines trimmed)\n"));
    assert!(sections[0].ends_with("line 4999"));
    assert!(sections[0].len() <= 1000 + "### job1\n".len());
    assert!(sections[1].starts_with("### job2\n"));
    assert_eq!(sections[2], "(1 more failed jobs not shown)");
    assert_eq!(http.urls().len(), 5);
}

#[tokio::test]
async fn no_failed_jobs_and_unreadable_logs() {
    let http = Scripted::new(vec![(200, jobs(json!([{ "id": 1, "name": "a", "conclusion": "success" }])))]);
    let out = run_action(&http, "github.runFailureLogs", Some(&gh_config()), &json!({}), &logs_ctx()).await;
    assert_eq!(out.output, "No failed jobs in o/r run 77.");
    assert!(!out.is_error);

    let http = Scripted::new(vec![
        (200, jobs(json!([{ "id": 1, "name": "a", "conclusion": "failure", "steps": [] }]))),
        (404, json!({ "message": "Not Found" })),
    ]);
    let out = run_action(&http, "github.runFailureLogs", Some(&gh_config()), &json!({}), &logs_ctx()).await;
    assert!(out.is_error);
    assert_eq!(out.output, "### a\n(log unavailable: HTTP 404)");

    let http = Scripted::new(vec![(404, json!({ "message": "Not Found" }))]);
    let out = run_action(&http, "github.runFailureLogs", Some(&gh_config()), &json!({}), &logs_ctx()).await;
    assert!(out.is_error);
    assert_eq!(out.output, "GitHub jobs for o/r run 77 failed: 404: {\"message\":\"Not Found\"}");

    // Params win over the event.
    let http = Scripted::new(vec![(200, jobs(json!([])))]);
    let params = json!({ "repo": "a/b", "run_id": "5" });
    run_action(&http, "github.runFailureLogs", Some(&gh_config()), &params, &logs_ctx()).await;
    assert_eq!(http.urls(), ["GET https://api.github.com/repos/a/b/actions/runs/5/jobs?filter=latest&per_page=100"]);
}

/* ---------------------------- PR comment ----------------------------- */

fn comment_ctx(number: Option<u64>) -> Value {
    let mut payload = json!({ "run_id": 77 });
    if let Some(n) = number {
        payload["number"] = json!(n);
    }
    json!({ "event": { "repo": "o/r", "payload": payload }, "run": { "workflowName": "CI Fixer" } })
}

#[tokio::test]
async fn upsert_creates_when_no_comment_has_the_marker() {
    let http = Scripted::new(vec![
        (200, json!([{ "id": 1, "body": "LGTM" }, { "id": 2, "body": "<!-- nekko-agent:other -->" }])),
        (201, json!({ "id": 3, "html_url": "https://github.com/o/r/pull/9#issuecomment-3" })),
    ]);
    let out = run_action(
        &http,
        "github.upsertPRComment",
        Some(&gh_config()),
        &json!({ "body": "Fixed, @octocat" }),
        &comment_ctx(Some(9)),
    )
    .await;
    assert_eq!(out.output, "Created the comment on o/r#9 https://github.com/o/r/pull/9#issuecomment-3");
    assert_eq!(
        http.urls(),
        [
            "GET https://api.github.com/repos/o/r/issues/9/comments?per_page=100&page=1",
            "POST https://api.github.com/repos/o/r/issues/9/comments",
        ]
    );
    // The mention goes out with a zero-width space after the @, so nobody is pinged.
    let body: Value = serde_json::from_str(&http.request(1).body.unwrap()).unwrap();
    assert_eq!(body, json!({ "body": "Fixed, @\u{200b}octocat\n\n<!-- nekko-agent:ci-fixer -->" }));
}

#[tokio::test]
async fn upsert_updates_the_comment_with_the_marker() {
    let page1: Vec<Value> = (0..100).map(|i| json!({ "id": i, "body": "noise" })).collect();
    let http = Scripted::new(vec![
        (200, json!(page1)),
        (200, json!([{ "id": 500, "body": "old\n\n<!-- mine -->" }])),
        (200, json!({ "id": 500, "html_url": "https://github.com/o/r/pull/9#issuecomment-500" })),
    ]);
    let params = json!({ "body": "new", "marker": "mine", "number": "#9" });
    let out = run_action(&http, "github.upsertPRComment", Some(&gh_config()), &params, &comment_ctx(None)).await;
    assert_eq!(out.output, "Updated the comment on o/r#9 https://github.com/o/r/pull/9#issuecomment-500");
    assert_eq!(
        http.urls(),
        [
            "GET https://api.github.com/repos/o/r/issues/9/comments?per_page=100&page=1",
            "GET https://api.github.com/repos/o/r/issues/9/comments?per_page=100&page=2",
            "PATCH https://api.github.com/repos/o/r/issues/comments/500",
        ]
    );
    assert_eq!(http.request(2).body.unwrap(), r#"{"body":"new\n\n<!-- mine -->"}"#);
}

#[tokio::test]
async fn upsert_with_no_pr_skips_cleanly() {
    let http = Scripted::default();
    let out =
        run_action(&http, "github.upsertPRComment", Some(&gh_config()), &json!({ "body": "x" }), &comment_ctx(None))
            .await;
    assert_eq!(out.output, "No PR, skipped.");
    assert!(!out.is_error);
    assert!(http.urls().is_empty());

    let http = Scripted::new(vec![(403, json!({ "message": "Forbidden" }))]);
    let out =
        run_action(&http, "github.upsertPRComment", Some(&gh_config()), &json!({ "body": "x" }), &comment_ctx(Some(9)))
            .await;
    assert!(out.is_error);
    assert!(out.output.starts_with("GitHub comments on o/r#9 failed: 403"), "{}", out.output);
}

/* ----------------------------- mentions ------------------------------ */

fn comment(id: u64, number: u64, body: &str, created: &str, updated: &str, assoc: &str, kind: &str) -> Value {
    let page = if number.is_multiple_of(2) { "pull" } else { "issues" };
    json!({
        "id": id, "body": body, "created_at": created, "updated_at": updated,
        "author_association": assoc, "user": { "login": "alice", "type": kind },
        "html_url": format!("https://github.com/o/r/{page}/{number}#issuecomment-{id}"),
        "issue_url": format!("https://api.github.com/repos/o/r/issues/{number}"),
    })
}

async fn poll_mentions(comments: Value, cursor: f64) -> (Value, Scripted) {
    poll_mentions_then(comments, vec![], cursor).await
}

/// The comment page, then the replies to each PR lookup a request on a PR makes.
/// A GET /user response (alice, id 42) is inserted after comments because
/// poll_mentions fetches the connector's GitHub identity after the comment listing.
async fn poll_mentions_then(comments: Value, prs: Vec<(u16, Value)>, cursor: f64) -> (Value, Scripted) {
    let owner = json!({ "login": "alice", "id": 42 });
    let http = Scripted::new([vec![(200, comments), (200, owner)], prs].concat());
    let settings = json!({ "repo": "o/r", "event": "github_mention" });
    let out = poll(&http, "github", "tok", &settings, cursor).await.unwrap();
    (out, http)
}

#[tokio::test]
async fn mentions_fire_for_new_requests_from_people_with_write_access() {
    let (out, http) = poll_mentions_then(
        json!([
            // Created before the cursor and edited since: an edit never asks again.
            comment(1, 2, "@nekko-agent review", "2025-12-31T00:00:00Z", "2026-01-01T00:01:00Z", "OWNER", "User"),
            comment(
                2,
                2,
                "@nekko-agent review security",
                "2026-01-01T00:02:00Z",
                "2026-01-01T00:02:00Z",
                "MEMBER",
                "User"
            ),
            comment(3, 2, "looks good", "2026-01-01T00:03:00Z", "2026-01-01T00:03:00Z", "OWNER", "User"),
            comment(4, 3, "@nekko-agent review", "2026-01-01T00:04:00Z", "2026-01-01T00:04:00Z", "CONTRIBUTOR", "User"),
            comment(5, 3, "@nekko-agent help", "2026-01-01T00:05:00Z", "2026-01-01T00:05:00Z", "OWNER", "Bot"),
            comment(
                6,
                3,
                "@nekko-agent how is the cursor kept?",
                "2026-01-01T00:06:00Z",
                "2026-01-01T00:07:00Z",
                "COLLABORATOR",
                "User"
            ),
        ]),
        vec![(200, pr(2, "abc", "2026-01-01T00:02:00Z", false, Some("o/r")))],
        T0,
    )
    .await;
    assert_eq!(
        http.urls(),
        [
            "GET https://api.github.com/repos/o/r/issues/comments?since=2026-01-01T00%3A00%3A00.000Z&sort=updated&direction=asc&per_page=100",
            "GET https://api.github.com/user",
            "GET https://api.github.com/repos/o/r/pulls/2",
        ]
    );
    assert_eq!(header(&http.request(0), "authorization"), Some("Bearer tok"));
    assert_eq!(ids(&out), ["mention:2", "mention:6"]);
    let review = &out["events"][0];
    assert_eq!(review["event"], "github_mention");
    assert_eq!(review["text"], "alice asked for review on #2");
    assert_eq!(review["actor"], "alice");
    assert_eq!(review["source"], "o/r");
    assert_eq!(
        review["payload"],
        json!({
            "comment_id": 2, "number": 2, "is_pr": true, "command": "review", "text": "security",
            "author": "alice", "author_association": "MEMBER",
            "html_url": "https://github.com/o/r/pull/2#issuecomment-2",
            // The PR's own facts: whose code it is and whether it is a fork.
            "is_fork": false, "pr_author": "alice", "pr_author_association": "CONTRIBUTOR", "title": "PR 2",
            "branch": "feat", "base": "main", "sha": "abc", "draft": false,
        })
    );
    let ask = &out["events"][1];
    assert_eq!(ask["text"], "alice asked on #3");
    assert_eq!(ask["payload"]["command"], "ask");
    assert_eq!(ask["payload"]["text"], "how is the cursor kept?");
    assert_eq!(ask["payload"]["is_pr"], false);
    // The cursor moves past every comment read, requests or not.
    assert_eq!(out["nextCursor"], json!((T0 + 420_000.0) as i64));
}

#[tokio::test]
async fn quiet_polls_still_move_the_cursor_and_need_a_repo() {
    let (out, _) = poll_mentions(
        json!([comment(9, 2, "thanks", "2026-01-01T00:09:00Z", "2026-01-01T00:09:00Z", "OWNER", "User")]),
        T0,
    )
    .await;
    assert!(ids(&out).is_empty());
    assert_eq!(out["nextCursor"], json!((T0 + 540_000.0) as i64));

    let (empty, _) = poll_mentions(json!([]), T0).await;
    assert_eq!(empty["nextCursor"], json!(T0 as i64));

    let http = Scripted::new(vec![]);
    let err = poll(&http, "github", "tok", &json!({ "event": "github_mention" }), T0).await.unwrap_err();
    assert!(err.contains("needs a repo"), "{err}");

    let http = Scripted::new(vec![(404, json!({ "message": "Not Found" }))]);
    let err = poll(&http, "github", "tok", &json!({ "repo": "o/r", "event": "github_mention" }), T0).await.unwrap_err();
    assert!(err.contains("Issues: read"), "{err}");
}

#[tokio::test]
async fn a_request_on_a_pr_whose_lookup_fails_reads_as_an_untrusted_fork() {
    let (out, http) = poll_mentions_then(
        json!([comment(2, 2, "@nekko-agent review", "2026-01-01T00:02:00Z", "2026-01-01T00:02:00Z", "OWNER", "User")]),
        vec![(404, json!({ "message": "Not Found" }))],
        T0,
    )
    .await;
    // comments listing + GET /user + PR lookup (which 404s)
    assert_eq!(http.urls().len(), 3);
    let p = &out["events"][0]["payload"];
    assert_eq!(p["is_fork"], true);
    assert_eq!(p["pr_author_association"], "");

    let (out, _) = poll_mentions_then(
        json!([comment(2, 2, "@nekko-agent review", "2026-01-01T00:02:00Z", "2026-01-01T00:02:00Z", "OWNER", "User")]),
        vec![(200, pr(2, "abc", "2026-01-01T00:02:00Z", false, Some("fork/r")))],
        T0,
    )
    .await;
    assert_eq!(out["events"][0]["payload"]["is_fork"], true);
}

/* ----------------------- owner-only filter tests ---------------------- */

#[tokio::test]
async fn owner_filter_skips_mentions_from_other_accounts() {
    // The connector token belongs to "alice" (id 42). "bob"'s comment must not fire.
    let bob_comment = json!({
        "id": 7, "body": "@nekko-agent review",
        "created_at": "2026-01-01T00:07:00Z",
        "updated_at": "2026-01-01T00:07:00Z",
        "author_association": "OWNER",
        "user": { "login": "bob", "id": 99, "type": "User" },
        "html_url": "https://github.com/o/r/pull/2#issuecomment-7",
        "issue_url": "https://api.github.com/repos/o/r/issues/2",
    });
    let owner = json!({ "login": "alice", "id": 42 });
    let http = Scripted::new(vec![(200, json!([bob_comment])), (200, owner)]);
    let settings = json!({ "repo": "o/r", "event": "github_mention" });
    let out = poll(&http, "github", "tok", &settings, T0).await.unwrap();
    // bob's comment is from a different account; no event fires.
    assert!(ids(&out).is_empty(), "expected no events but got {:?}", ids(&out));
    // Cursor still advances past bob's comment.
    assert_eq!(out["nextCursor"], json!((T0 + 7.0 * 60_000.0) as i64));
}

#[tokio::test]
async fn owner_identity_is_cached_in_poll_state_and_not_re_fetched() {
    // First poll: GET /user is called because no pollState cached yet.
    let alice_comment = json!({
        "id": 3, "body": "@nekko-agent help",
        "created_at": "2026-01-01T00:03:00Z",
        "updated_at": "2026-01-01T00:03:00Z",
        "author_association": "OWNER",
        "user": { "login": "alice", "id": 42, "type": "User" },
        "html_url": "https://github.com/o/r/issues/1#issuecomment-3",
        "issue_url": "https://api.github.com/repos/o/r/issues/1",
    });
    let owner = json!({ "login": "alice", "id": 42 });
    let http1 = Scripted::new(vec![(200, json!([alice_comment.clone()])), (200, owner.clone())]);
    let settings1 = json!({ "repo": "o/r", "event": "github_mention" });
    let out1 = poll(&http1, "github", "tok", &settings1, T0).await.unwrap();
    assert_eq!(ids(&out1), ["mention:3"]);
    // The owner was fetched.
    assert!(http1.urls().contains(&"GET https://api.github.com/user".to_string()));
    // pollState contains the cached owner.
    let poll_state = &out1["pollState"];
    assert_eq!(poll_state["owner"]["login"], "alice");
    assert_eq!(poll_state["owner"]["id"], 42);

    // Second poll: pass the pollState from the first poll. GET /user must NOT be called.
    let new_cursor = out1["nextCursor"].as_f64().unwrap_or(T0);
    // Need a later comment so the cursor advances and the event fires again.
    let alice_comment2 = json!({
        "id": 4, "body": "@nekko-agent help",
        "created_at": "2026-01-01T00:04:00Z",
        "updated_at": "2026-01-01T00:04:00Z",
        "author_association": "OWNER",
        "user": { "login": "alice", "id": 42, "type": "User" },
        "html_url": "https://github.com/o/r/issues/1#issuecomment-4",
        "issue_url": "https://api.github.com/repos/o/r/issues/1",
    });
    let http2 = Scripted::new(vec![(200, json!([alice_comment2]))]);
    let settings2 = json!({ "repo": "o/r", "event": "github_mention", "pollState": poll_state });
    let out2 = poll(&http2, "github", "tok", &settings2, new_cursor).await.unwrap();
    // GET /user should NOT appear in the second poll's HTTP calls.
    assert!(
        !http2.urls().contains(&"GET https://api.github.com/user".to_string()),
        "GET /user was called on second poll with cached owner"
    );
    assert_eq!(ids(&out2), ["mention:4"]);
}

/* --------------------------- claim comment --------------------------- */

async fn claim(status: u16, comment_id: &str) -> (Value, Scripted) {
    let http = Scripted::new(vec![(status, json!({ "id": 1, "content": "eyes" }))]);
    let out = run_action(
        &http,
        "github.claimComment",
        Some(&gh_config()),
        &json!({ "repo": "o/r", "comment_id": comment_id }),
        &json!({}),
    )
    .await;
    (out.value(), http)
}

#[tokio::test]
async fn a_new_reaction_claims_the_request_and_a_repeat_does_not() {
    let (out, http) = claim(201, "9001").await;
    assert_eq!(out, json!({ "output": "Picked up comment 9001 on o/r" }));
    let req = http.request(0);
    assert_eq!(
        format!("{} {}", req.method, req.url),
        "POST https://api.github.com/repos/o/r/issues/comments/9001/reactions"
    );
    assert_eq!(req.body.as_deref(), Some(r#"{"content":"eyes"}"#));
    assert_eq!(header(&req, "authorization"), Some("Bearer tok"));

    let (out, _) = claim(200, "9001").await;
    assert_eq!(out["isError"], true);
    assert!(out["output"].as_str().unwrap().starts_with("Already picked up"), "{out}");

    // A reaction GitHub refuses still lets the run answer.
    let (out, _) = claim(403, "9001").await;
    assert!(out.get("isError").is_none(), "{out}");
    assert!(out["output"].as_str().unwrap().contains("answering anyway"), "{out}");

    let (out, http) = claim(201, "9001/../x").await;
    assert_eq!(out["isError"], true);
    assert!(http.urls().is_empty());
}

#[tokio::test]
async fn a_new_token_looks_the_owner_up_again() {
    let comment = |id: u64, login: &str, uid: u64| {
        json!({
            "id": id, "body": "@nekko-agent help", "created_at": "2026-01-01T00:03:00Z", "updated_at": "2026-01-01T00:03:00Z",
            "author_association": "OWNER", "user": { "login": login, "id": uid, "type": "User" },
            "html_url": format!("https://github.com/o/r/issues/1#issuecomment-{id}"),
            "issue_url": "https://api.github.com/repos/o/r/issues/1",
        })
    };
    let first =
        Scripted::new(vec![(200, json!([comment(3, "alice", 42)])), (200, json!({ "login": "alice", "id": 42 }))]);
    let out =
        poll(&first, "github", "alice-token", &json!({ "repo": "o/r", "event": "github_mention" }), T0).await.unwrap();
    assert_eq!(ids(&out), ["mention:3"]);
    // Reconnected as bob: the cached alice must not answer, and bob is looked up.
    let settings = json!({ "repo": "o/r", "event": "github_mention", "pollState": out["pollState"] });
    let second =
        Scripted::new(vec![(200, json!([comment(3, "alice", 42)])), (200, json!({ "login": "bob", "id": 7 }))]);
    let again = poll(&second, "github", "bob-token", &settings, T0).await.unwrap();
    assert!(second.urls().contains(&"GET https://api.github.com/user".to_string()));
    assert!(ids(&again).is_empty());
    assert_eq!(again["pollState"]["owner"]["login"], "bob");
}
