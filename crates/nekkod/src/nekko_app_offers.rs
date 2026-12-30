//! Long-poll loop for Nekko App offers (decision 0168).
//!
//! When this computer is signed in to Nekko Cloud and has at least one enabled
//! **Answer @nekko-agent** workflow (`answer-nekko-agent-mentions`) with a
//! `github_mention` trigger that names a repo, it holds
//! `GET /v1/nekko-app/offers?wait=25&repos=<repos>&idle=<0|1>` open. Cloud
//! offers the requests of this computer's owner that it routed here.
//!
//! An accepted offer is dispatched into the workflow engine as the same
//! `github_mention` connector event the poll would make, with
//! `payload.claimed = "true"` (the template then skips `github.claimComment`:
//! Cloud already added the reaction). While the run goes, a heartbeat renews
//! the lease every 30 s; when it ends, `done` says whether it answered.
//!
//! A request still waiting for its turn at a quit resumes from the engine's
//! stored events, as any event does. Cloud does not bring it back: its own eyes
//! reaction marks the request as picked up.

use nekko_automation::workflows::Workflows;
use nekko_cloud::Cloud;
use nekko_cloud::nekko_app::{OfferOutcome, offer_to_event};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// The template id this loop serves (must match shared/src/workflows.ts).
const ANSWER_TEMPLATE: &str = "answer-nekko-agent-mentions";
/// Heartbeat interval while a run is in progress.
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
/// How often the loop rechecks whether it should poll at all.
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(15);
/// The longest pause after failed polls.
const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// The pause when Cloud says the Nekko App is off for this account (404).
const SWITCHED_OFF_PAUSE: Duration = Duration::from_secs(5 * 60);

/// Async predicate: `true` when the computer is idle (no chat replying, nobody at the keyboard).
pub type ActivityFn = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

/// Start the offers poll loop in the background.
pub fn start(cloud: Arc<Cloud>, workflows: Arc<Workflows>, activity: ActivityFn) {
    tokio::spawn(async move {
        let mut failures: u32 = 0;
        loop {
            let repos = eligible_repos_in(&workflows.snapshot());
            if repos.is_empty() || !cloud.nekko_app_enabled() {
                failures = 0;
                tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
                continue;
            }
            let idle = (activity)().await;
            let offer = match cloud.nekko_app_poll(&repos, idle).await {
                Ok(Some(o)) => {
                    failures = 0;
                    o
                }
                Ok(None) => {
                    failures = 0;
                    continue;
                }
                Err((status, why)) => {
                    failures = failures.saturating_add(1);
                    let pause = pause_after(status, failures);
                    eprintln!("nekko-app offers: poll failed ({status}): {why}; next try in {}s", pause.as_secs());
                    tokio::time::sleep(pause).await;
                    continue;
                }
            };
            // Only a repo this computer serves (Cloud should never send another).
            let repo = offer.request.get("repo").and_then(Value::as_str).unwrap_or("");
            if !repos.iter().any(|r| r.eq_ignore_ascii_case(repo)) {
                eprintln!("nekko-app offers: ignored an offer for {repo}, which this computer does not serve");
                continue;
            }
            if offer.accept_by_ms > 0.0 && now_ms() > offer.accept_by_ms {
                continue;
            }
            if !cloud.nekko_app_accept(&offer.offer_id).await {
                continue;
            }
            let (outcome, error) = run_offer(&cloud, &workflows, &offer.offer_id, offer_to_event(&offer.request)).await;
            cloud.nekko_app_done(&offer.offer_id, outcome, error.as_deref()).await;
        }
    });
}

/// How long to wait after `failures` failed polls in a row.
fn pause_after(status: u16, failures: u32) -> Duration {
    if status == 404 {
        return SWITCHED_OFF_PAUSE;
    }
    let secs = 2u64.saturating_pow(failures.min(6)).min(MAX_BACKOFF.as_secs());
    Duration::from_secs(secs)
}

/// Run the event's workflows, renewing the lease meanwhile; how it went.
async fn run_offer(
    cloud: &Arc<Cloud>,
    workflows: &Arc<Workflows>,
    offer_id: &str,
    event: Value,
) -> (OfferOutcome, Option<String>) {
    let hb_cloud = cloud.clone();
    let hb_offer = offer_id.to_string();
    let heartbeat = tokio::spawn(async move {
        let mut interval = tokio::time::interval(HEARTBEAT_INTERVAL);
        interval.tick().await; // the first tick is immediate
        loop {
            interval.tick().await;
            hb_cloud.nekko_app_heartbeat(&hb_offer).await;
        }
    });
    let runs = workflows.dispatch_event(&event).await;
    heartbeat.abort();
    let _ = heartbeat.await;
    outcome_of(&runs)
}

/// `Answered` when a workflow ran and none failed.
fn outcome_of(runs: &[Value]) -> (OfferOutcome, Option<String>) {
    if runs.is_empty() {
        return (
            OfferOutcome::Failed,
            Some("no Answer @nekko-agent workflow on this computer took the request".into()),
        );
    }
    match runs.iter().find(|r| r.get("status").and_then(Value::as_str) != Some("success")) {
        None => (OfferOutcome::Answered, None),
        Some(r) => (
            OfferOutcome::Failed,
            Some(r.get("message").and_then(Value::as_str).unwrap_or("the run did not finish").to_string()),
        ),
    }
}

/// The repos served by enabled Answer @nekko-agent workflows: their enabled
/// `github_mention` connector triggers that name a repo. A trigger with no
/// `enabled` flag is on, as the engine treats it.
fn eligible_repos_in(snapshot: &Value) -> Vec<String> {
    let mut repos: Vec<String> = Vec::new();
    for wf in snapshot.get("workflows").and_then(Value::as_array).into_iter().flatten() {
        if !nekko_js::truthy(wf.get("enabled")) || wf.get("templateId").and_then(Value::as_str) != Some(ANSWER_TEMPLATE)
        {
            continue;
        }
        for t in wf.get("triggers").and_then(Value::as_array).into_iter().flatten() {
            let on = t.get("enabled") != Some(&Value::Bool(false));
            let mention = t.get("kind").and_then(Value::as_str) == Some("connector")
                && t.get("connector").and_then(Value::as_str) == Some("github")
                && t.get("event").and_then(Value::as_str) == Some("github_mention");
            if let Some(repo) = t.get("repo").and_then(Value::as_str).map(str::trim).filter(|r| !r.is_empty())
                && on
                && mention
                && !repos.iter().any(|r| r.eq_ignore_ascii_case(repo))
            {
                repos.push(repo.to_string());
            }
        }
    }
    repos.sort();
    repos
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn wf(enabled: bool, template: &str, triggers: Value) -> Value {
        json!({ "enabled": enabled, "templateId": template, "triggers": triggers })
    }

    fn trigger(repo: &str, enabled: Option<bool>) -> Value {
        let mut t = json!({ "kind": "connector", "connector": "github", "event": "github_mention", "repo": repo });
        if let Some(e) = enabled {
            t["enabled"] = json!(e);
        }
        t
    }

    #[test]
    fn serves_enabled_answer_workflows_only() {
        let snap = json!({ "workflows": [
            wf(true, ANSWER_TEMPLATE, json!([trigger("alice/app", Some(true))])),
            // No flag: on, as the engine treats it.
            wf(true, ANSWER_TEMPLATE, json!([trigger("alice/noflag", None)])),
            wf(true, ANSWER_TEMPLATE, json!([trigger("alice/off", Some(false))])),
            wf(true, "some-other-template", json!([trigger("alice/other", Some(true))])),
            wf(false, ANSWER_TEMPLATE, json!([trigger("alice/disabled", Some(true))])),
            wf(true, ANSWER_TEMPLATE, json!([trigger("Alice/App", Some(true)), { "kind": "connector", "connector": "github", "event": "pr_opened", "repo": "alice/pr" }])),
        ]});
        assert_eq!(eligible_repos_in(&snap), ["alice/app", "alice/noflag"]);
        assert!(eligible_repos_in(&json!({})).is_empty());
    }

    #[test]
    fn a_run_that_failed_or_never_started_is_reported_failed() {
        assert_eq!(outcome_of(&[json!({ "status": "success" })]), (OfferOutcome::Answered, None));
        let (o, why) = outcome_of(&[json!({ "status": "failure", "message": "\"Review\" failed: model offline" })]);
        assert_eq!(o, OfferOutcome::Failed);
        assert_eq!(why.as_deref(), Some("\"Review\" failed: model offline"));
        assert_eq!(outcome_of(&[]).0, OfferOutcome::Failed);
    }

    #[test]
    fn backs_off_and_pauses_long_when_switched_off() {
        assert_eq!(pause_after(0, 1), Duration::from_secs(2));
        assert_eq!(pause_after(502, 3), Duration::from_secs(8));
        assert_eq!(pause_after(502, 20), MAX_BACKOFF);
        assert_eq!(pause_after(404, 1), SWITCHED_OFF_PAUSE);
    }
}
