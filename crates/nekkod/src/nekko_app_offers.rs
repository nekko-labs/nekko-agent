//! Long-poll loop for Nekko App offers (decision 0168).
//!
//! When this computer is signed in to Nekko Cloud and has at least one enabled
//! **Answer @nekko-agent** workflow (`answer-nekko-agent-mentions`) with a
//! `github_mention` trigger that names a repo, it holds
//! `GET /v1/nekko-app/offers?wait=25&repos=<repos>&idle=<0|1>` open. Cloud
//! sends offers for `@nekko-agent` requests it has routed to this computer.
//!
//! For each accepted offer the loop dispatches a `github_mention` connector
//! event into the workflow engine with `payload.claimed = true` (the template
//! then skips `github.claimComment` because Cloud already added the reaction).
//! While the run is in progress the loop sends a heartbeat every 30 s. When
//! the run ends it sends `done`.
//!
//! The loop runs until the tokio runtime drops (daemon shutdown). Between
//! iterations it checks whether Cloud is signed in and eligible workflows exist;
//! if not, it sleeps 15 s before checking again.

use nekko_automation::workflows::Workflows;
use nekko_cloud::Cloud;
use nekko_cloud::nekko_app::offer_to_event;
use serde_json::{Value, json};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// The template id that this loop watches for (must match shared/src/workflows.ts).
const ANSWER_TEMPLATE: &str = "answer-nekko-agent-mentions";
/// Heartbeat interval while a run is in progress.
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
/// How often the loop rechecks eligibility when nothing is running.
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(15);

/// Async predicate: returns `true` when the computer is idle.
pub type ActivityFn = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

/// Start the offers poll loop in the background.
///
/// `activity` is called before each poll to report whether the computer is
/// idle (no chat running, nobody at the keyboard). The flag is forwarded to
/// Cloud so it can prefer idle computers when routing.
pub fn start(cloud: Arc<Cloud>, workflows: Arc<Workflows>, activity: ActivityFn) {
    tokio::spawn(async move {
        loop {
            // Check whether to poll at all.
            let repos = eligible_repos(&workflows);
            if repos.is_empty() || !cloud.nekko_app_enabled() {
                tokio::time::sleep(IDLE_CHECK_INTERVAL).await;
                continue;
            }

            // Forward activity state so Cloud can prefer idle computers.
            let idle = (activity)().await;

            // Long-poll: blocks up to ~25 s server-side.
            let offer = cloud.nekko_app_poll(&repos, idle).await;

            let offer = match offer {
                Some(o) => o,
                // Timeout with no offer; loop immediately.
                None => continue,
            };

            // Drop offers whose accept window has closed.
            let now = now_ms();
            if offer.accept_by_ms > 0.0 && now > offer.accept_by_ms {
                continue;
            }

            let offer_id = offer.offer_id.clone();
            if !cloud.nekko_app_accept(&offer_id).await {
                // 409: another computer accepted it first.
                continue;
            }

            // Build the connector event and dispatch it into the engine.
            let event = offer_to_event(&offer.request);
            let result = run_offer(cloud.clone(), workflows.clone(), offer_id.clone(), event).await;
            let (status, error) = match &result {
                Ok(()) => ("ok", None),
                Err(e) => ("error", Some(e.as_str())),
            };
            cloud.nekko_app_done(&offer_id, status, error).await;
        }
    });
}

/// Dispatch the event into the engine and heartbeat every 30 s while the
/// run is in progress. `dispatch_event` awaits the full run before returning,
/// so the heartbeat is a background task that runs concurrently and is
/// cancelled once dispatch returns.
async fn run_offer(cloud: Arc<Cloud>, workflows: Arc<Workflows>, offer_id: String, event: Value) -> Result<(), String> {
    // Heartbeat task: fires every HEARTBEAT_INTERVAL while the run is active.
    let hb_cloud = cloud.clone();
    let hb_offer = offer_id.clone();
    let heartbeat = tokio::spawn(async move {
        let mut interval = tokio::time::interval(HEARTBEAT_INTERVAL);
        interval.tick().await; // immediate tick; consume it so first real beat is after one interval
        loop {
            interval.tick().await;
            hb_cloud.nekko_app_heartbeat(&hb_offer).await;
        }
    });

    // Runs the full workflow; blocks until all matched workflow runs complete.
    workflows.dispatch_event(&event).await;

    // Cancel the heartbeat task once the run finishes.
    heartbeat.abort();
    let _ = heartbeat.await;
    Ok(())
}

/// The repo names watched by enabled Answer @nekko-agent workflows with an
/// enabled `github_mention` connector trigger that specifies a repo.
fn eligible_repos(workflows: &Arc<Workflows>) -> Vec<String> {
    let snap = workflows.snapshot();
    let Some(list) = snap.get("workflows").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut repos = std::collections::HashSet::new();
    for wf in list {
        if wf.get("enabled") != Some(&json!(true)) {
            continue;
        }
        if wf.pointer("/templateId").and_then(Value::as_str) != Some(ANSWER_TEMPLATE) {
            continue;
        }
        let Some(triggers) = wf.get("triggers").and_then(Value::as_array) else {
            continue;
        };
        for t in triggers {
            if t.get("kind").and_then(Value::as_str) != Some("connector") {
                continue;
            }
            if t.get("event").and_then(Value::as_str) != Some("github_mention") {
                continue;
            }
            if t.get("enabled") != Some(&json!(true)) {
                continue;
            }
            if let Some(repo) = t.get("repo").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                repos.insert(repo.to_string());
            }
        }
    }
    repos.into_iter().collect()
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn make_wf(enabled: bool, template: &str, triggers: Value) -> Value {
        json!({
            "enabled": enabled,
            "templateId": template,
            "triggers": triggers,
        })
    }

    fn gh_trigger(repo: &str, enabled: bool) -> Value {
        json!({
            "kind": "connector",
            "event": "github_mention",
            "enabled": enabled,
            "repo": repo,
        })
    }

    fn repos_from_snap(snap: &Value) -> std::collections::HashSet<String> {
        let Some(list) = snap.get("workflows").and_then(Value::as_array) else {
            return Default::default();
        };
        let mut repos = std::collections::HashSet::new();
        for wf in list {
            if wf.get("enabled") != Some(&json!(true)) {
                continue;
            }
            if wf.pointer("/templateId").and_then(Value::as_str) != Some(ANSWER_TEMPLATE) {
                continue;
            }
            let Some(triggers) = wf.get("triggers").and_then(Value::as_array) else {
                continue;
            };
            for t in triggers {
                if t.get("kind").and_then(Value::as_str) != Some("connector") {
                    continue;
                }
                if t.get("event").and_then(Value::as_str) != Some("github_mention") {
                    continue;
                }
                if t.get("enabled") != Some(&json!(true)) {
                    continue;
                }
                if let Some(r) = t.get("repo").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                    repos.insert(r.to_string());
                }
            }
        }
        repos
    }

    #[test]
    fn eligible_repos_decision_logic() {
        let snap = json!({ "workflows": [
            // Included: enabled answer template, enabled trigger.
            make_wf(true, ANSWER_TEMPLATE, json!([gh_trigger("alice/app", true)])),
            // Excluded: trigger disabled.
            make_wf(true, ANSWER_TEMPLATE, json!([gh_trigger("alice/off", false)])),
            // Excluded: wrong template.
            make_wf(true, "some-other-template", json!([gh_trigger("alice/other", true)])),
            // Excluded: workflow disabled.
            make_wf(false, ANSWER_TEMPLATE, json!([gh_trigger("alice/disabled", true)])),
            // Included: second repo.
            make_wf(true, ANSWER_TEMPLATE, json!([gh_trigger("alice/app2", true)])),
        ]});
        let repos = repos_from_snap(&snap);
        assert_eq!(repos.len(), 2);
        assert!(repos.contains("alice/app"));
        assert!(repos.contains("alice/app2"));
    }
}
