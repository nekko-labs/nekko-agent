//! Expansion for queued desktop /unfinished turns. The saved queue entry is
//! unchanged so claiming it still matches the exact item the user queued.

use crate::routes::Ctx;
use nekko_js::{fold_space, len16, slice16, trim, truthy};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::Arc;

const LIST_CAP: usize = 24_000;
const WEEK_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const REVIEW_START: &str = "Go through my unfinished chats and give me one short list of what is worth doing next.";
const DENIED: &str = "This chat may not read my other chats, so there is no list. Tell me to run /unfinished in a chat with Read other chats on, and stop.";

pub async fn expand(
    ctx: &Ctx,
    store: Arc<nekko_store::SessionStore>,
    id: &str,
    opts: &mut Value,
) -> Result<(), String> {
    let Some(skill) = opts.get_mut("skill").and_then(Value::as_object_mut) else { return Ok(()) };
    if skill.shift_remove("reviewUnfinished") != Some(Value::Bool(true)) {
        return Ok(());
    }
    let mut excluded = crate::routes::busy_chats(ctx);
    let stores = ctx.profiles.stores_of(id);
    let harness = ctx.turns.harness.clone();
    let id = id.to_string();
    let list = tokio::task::spawn_blocking(move || {
        // Read after admission's awaits, not from the earlier turn snapshot.
        let allowed = store.get_refs(&id).is_some_and(|chat| {
            nekko_turn::plan::reads_other_chats(&chat) && crate::worktrees::execution_mode(&chat) != "sandbox"
        });
        if !allowed {
            return DENIED.to_string();
        }
        excluded.insert(id);
        excluded.extend(harness.background_watchers().into_keys());
        for watch in stores.watches.list(None).unwrap_or_default() {
            if watch["status"] == "active"
                && let Some(id) = watch["sessionId"].as_str()
            {
                excluded.insert(id.into());
            }
        }
        list(&store.summaries_with_reply_follow_ups(), &excluded, chrono::Utc::now().timestamp_millis())
    })
    .await
    .map_err(|e| e.to_string())?;
    let text = opts["text"].as_str().unwrap_or_default();
    opts["text"] = json!(format!("{text}\n\n{list}"));
    Ok(())
}

fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn line(text: &str, max: usize) -> String {
    let folded = fold_space(text);
    let folded = trim(&folded);
    if len16(folded) > max { format!("{}…", slice16(folded, max).trim_end()) } else { folded.into() }
}

/// Mirrors the desktop Next up eligibility, ordering and excerpt limits.
fn list(summaries: &[Value], excluded: &HashSet<String>, now: i64) -> String {
    let mut rows = Vec::new();
    for s in summaries {
        let Some(id) = s["id"].as_str() else { continue };
        if excluded.contains(id)
            || ["incognito", "trainingRunId", "workflowRunId", "archivedAt", "parentSessionId", "unattended", "taskId"]
                .iter()
                .any(|key| truthy(s.get(key)))
            || !truthy(s.get("messageCount"))
            || items(&s["queue"]).next().is_some()
            || s["turnFailure"]["continueAt"].as_i64().is_some_and(|at| at > now)
            || s["firstUserText"].as_str().is_some_and(|text| text.starts_with(REVIEW_START))
        {
            continue;
        }
        let updated = s["updatedAt"].as_i64().unwrap_or_default();
        let stopped =
            (truthy(s.get("stalled")) || truthy(s.get("turnFailure"))) && now.saturating_sub(updated) <= WEEK_MS;
        let mut plan: Vec<_> = items(&s["agentPlan"])
            .filter(|p| {
                matches!(p["status"].as_str(), Some("active" | "pending"))
                    || (p["status"] != "skipped"
                        && matches!(p["verification"]["status"].as_str(), Some("failed" | "blocked")))
            })
            .collect();
        plan.sort_by_key(|p| p["status"] != "active");
        let mut seen = HashSet::new();
        let mut steps = Vec::new();
        for text in
            plan.iter().filter_map(|p| p["title"].as_str()).map(trim).filter(|t| !t.is_empty()).chain(
                items(&s["replyFollowUps"]).filter(|p| p["kind"] == "unfinished").filter_map(|p| p["text"].as_str()),
            )
        {
            if seen.insert(text) {
                steps.push(line(text, 120));
            }
        }
        let suggestions: Vec<_> = items(&s["replyFollowUps"])
            .filter(|p| p["kind"] == "suggestion")
            .filter_map(|p| p["text"].as_str())
            .filter(|t| !seen.contains(t))
            .map(|t| line(t, 120))
            .collect();
        let why = if stopped {
            if truthy(s.get("turnFailure")) { "stopped on an error" } else { "stopped part-way through a reply" }
        } else if !steps.is_empty() {
            if plan.is_empty() { "reported unfinished work" } else { "open plan" }
        } else if !suggestions.is_empty() {
            "suggested by the agent"
        } else {
            continue;
        };

        let title = s["title"].as_str().map(trim).filter(|t| !t.is_empty()).unwrap_or("Untitled chat");
        let day = chrono::DateTime::from_timestamp_millis(updated)
            .map(|t| t.format("%Y-%m-%d").to_string())
            .unwrap_or_default();
        let mut block = format!("### {}\nid: {id} · updated {day} · {why}", line(title, 120));
        let prs: Vec<_> = items(&s["prUrls"]).filter_map(Value::as_str).collect();
        for (label, text) in [
            ("Asked", line(s["firstUserText"].as_str().unwrap_or_default(), 200)),
            ("Open", steps.join("; ")),
            ("Suggested", suggestions.join("; ")),
            ("Latest reply", line(s["lastReplyText"].as_str().unwrap_or_default(), 200)),
            ("Pull requests", prs[prs.len().saturating_sub(5)..].join(", ")),
        ] {
            if !text.is_empty() {
                block.push_str(&format!("\n{label}: {text}"));
            }
        }
        rows.push((!stopped && steps.is_empty(), std::cmp::Reverse(updated), block));
    }
    if rows.is_empty() {
        return "Nekko found no unfinished chats. Say so, and stop.".into();
    }
    rows.sort_by_key(|(suggestion, updated, _)| (*suggestion, *updated));
    let mut out = format!("## Unfinished chats ({})\n\n{}", rows.len(), crate::taint::OTHER_CHATS_MARK);
    let mut used = 0;
    for (i, (_, _, block)) in rows.iter().enumerate() {
        let size = len16(block);
        if used + size > LIST_CAP {
            let left = rows.len() - i;
            let chats = if left == 1 { "chat is" } else { "chats are" };
            out.push_str(&format!("\n\n{left} older {chats} not shown, to keep this short."));
            break;
        }
        used += size + 2;
        out.push_str("\n\n");
        out.push_str(block);
    }
    out
}
