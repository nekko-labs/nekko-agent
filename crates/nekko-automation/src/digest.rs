//! What happened in a period, as facts an automation can write a summary
//! from: the "What I did" system automations (`spec/agents/next-up-panel.md`).
//!
//! Made from the chat list's summaries (no transcript is read): each chat the
//! person worked in during the period with what they asked, the newest reply
//! and its pull requests; the automations and workflows that ran for them; how
//! many sub-agents helped. Incognito chats, training runs and the summaries
//! themselves are left out.

use chrono::TimeZone;
use serde_json::Value;

/// The digest's length cap, in characters: about 6,000 tokens, so a small
/// local model still has room to write.
pub const DIGEST_CAP: usize = 24_000;
const ASK_CAP: usize = 240;
const REPLY_CAP: usize = 400;
const RUN_CAP: usize = 200;

/// A local time, for the digest and a summary chat's title.
pub fn local_time(ms: f64, format: &str) -> String {
    chrono::Local.timestamp_millis_opt(ms as i64).single().map(|t| t.format(format).to_string()).unwrap_or_default()
}

fn cap(s: &str, n: usize) -> String {
    let folded = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if folded.chars().count() <= n {
        return folded;
    }
    let cut: String = folded.chars().take(n).collect();
    format!("{}…", cut.trim_end())
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn truthy(v: &Value, k: &str) -> bool {
    nekko_js::truthy(v.get(k))
}

fn at(v: &Value) -> f64 {
    let n = nekko_js::to_number(v.get("updatedAt"));
    if n.is_nan() { 0.0 } else { n }
}

/// The digest of `[from, to]` (epoch ms), from `summaries` as the chat list
/// holds them. `skip_tasks`: automations whose chats are not activity (the
/// summaries themselves). Empty when nothing happened.
pub fn period_digest(summaries: &[Value], from: f64, to: f64, skip_tasks: &[String]) -> String {
    let in_period = |s: &&Value| {
        let t = at(s);
        t >= from && t <= to && !truthy(s, "incognito") && !truthy(s, "trainingRunId")
    };
    let mut chats: Vec<&Value> = summaries.iter().filter(in_period).collect();
    chats.sort_by(|a, b| at(b).total_cmp(&at(a)));
    let skipped = |s: &Value| skip_tasks.iter().any(|t| t == text(s, "taskId"));
    let yours: Vec<&Value> = chats
        .iter()
        .copied()
        .filter(|s| !truthy(s, "parentSessionId") && !truthy(s, "taskId") && !truthy(s, "workflowRunId"))
        .collect();
    let runs: Vec<&Value> = chats
        .iter()
        .copied()
        .filter(|s| !truthy(s, "parentSessionId") && (truthy(s, "taskId") || truthy(s, "workflowRunId")))
        .filter(|s| !skipped(s))
        .collect();
    let helpers = |id: &str| chats.iter().filter(|s| text(s, "parentSessionId") == id).count();
    if yours.is_empty() && runs.is_empty() {
        return String::new();
    }

    let fmt = "%a %b %-d %H:%M";
    let mut out = format!(
        "Activity from {} to {} (local time): {} chat{} you worked in, {} automation run{}.\n",
        local_time(from, fmt),
        local_time(to, fmt),
        yours.len(),
        if yours.len() == 1 { "" } else { "s" },
        runs.len(),
        if runs.len() == 1 { "" } else { "s" },
    );
    let mut left_out = 0usize;
    let mut push = |out: &mut String, block: String| {
        if out.chars().count() + block.chars().count() > DIGEST_CAP {
            left_out += 1;
        } else {
            out.push_str(&block);
        }
    };
    if !yours.is_empty() {
        out.push_str("\n## Chats you worked in\n");
    }
    for s in &yours {
        let created = nekko_js::to_number(s.get("createdAt"));
        let new = created >= from;
        let title = match cap(text(s, "title"), 120) {
            t if t.is_empty() => "Untitled chat".to_string(),
            t => t,
        };
        let mut block = format!("\n### {title} ({})\n", if new { "new" } else { "continued" });
        let ask = cap(text(s, "firstUserText"), ASK_CAP);
        if !ask.is_empty() {
            block.push_str(&format!("Asked: {ask}\n"));
        }
        let reply = cap(text(s, "lastReplyText"), REPLY_CAP);
        if !reply.is_empty() {
            block.push_str(&format!("Latest reply: {reply}\n"));
        }
        let prs: Vec<&str> = s
            .get("prUrls")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if !prs.is_empty() {
            block.push_str(&format!("Pull requests: {}\n", prs.join(", ")));
        }
        let n = helpers(text(s, "id"));
        if n > 0 {
            block.push_str(&format!("Sub-agents: {n}\n"));
        }
        push(&mut out, block);
    }
    if !runs.is_empty() {
        out.push_str("\n## Automations and workflows that ran\n");
    }
    for s in &runs {
        let title = match cap(text(s, "title"), 120) {
            t if t.is_empty() => "Untitled automation".to_string(),
            t => t,
        };
        let reply = cap(text(s, "lastReplyText"), RUN_CAP);
        let block = if reply.is_empty() { format!("- {title}\n") } else { format!("- {title}: {reply}\n") };
        push(&mut out, block);
    }
    if left_out > 0 {
        out.push_str(&format!("\n({left_out} more not shown, to keep this short.)\n"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DAY: f64 = 86_400_000.0;

    fn chats() -> Vec<Value> {
        vec![
            json!({ "id": "a", "title": "Fix the login bug", "createdAt": 0.5 * DAY, "updatedAt": 1.5 * DAY,
                    "firstUserText": "Login fails   on Safari", "lastReplyText": "Fixed and opened a PR.",
                    "prUrls": ["https://github.com/o/r/pull/7"] }),
            json!({ "id": "b", "title": "Plan the launch", "createdAt": 1.2 * DAY, "updatedAt": 1.8 * DAY,
                    "firstUserText": "Draft the launch plan" }),
            json!({ "id": "c", "title": "Helper", "parentSessionId": "a", "updatedAt": 1.4 * DAY }),
            json!({ "id": "d", "title": "Secret", "incognito": true, "updatedAt": 1.6 * DAY }),
            json!({ "id": "e", "title": "Old", "updatedAt": 0.2 * DAY }),
            json!({ "id": "f", "title": "Inbox triage", "taskId": "t9", "updatedAt": 1.3 * DAY, "lastReplyText": "3 emails need you." }),
            json!({ "id": "g", "title": "What I did today", "taskId": "sys", "updatedAt": 1.1 * DAY }),
            json!({ "id": "h", "title": "Run", "trainingRunId": "r", "updatedAt": 1.1 * DAY }),
        ]
    }

    #[test]
    fn lists_the_periods_chats_and_runs_and_nothing_private() {
        let d = period_digest(&chats(), DAY, 2.0 * DAY, &["sys".to_string()]);
        assert!(d.contains("2 chats you worked in, 1 automation run."), "{d}");
        // Newest first; new and continued told apart.
        let plan = d.find("### Plan the launch (new)").unwrap();
        let login = d.find("### Fix the login bug (continued)").unwrap();
        assert!(plan < login, "{d}");
        assert!(d.contains("Asked: Login fails on Safari"), "whitespace folded: {d}");
        assert!(d.contains("Pull requests: https://github.com/o/r/pull/7"));
        assert!(d.contains("Sub-agents: 1"));
        assert!(d.contains("- Inbox triage: 3 emails need you."));
        for gone in ["Secret", "Old", "What I did today", "### Helper", "### Run", "- Run"] {
            assert!(!d.contains(gone), "{gone} left in: {d}");
        }
    }

    #[test]
    fn nothing_in_the_period_is_empty() {
        assert_eq!(period_digest(&chats(), 5.0 * DAY, 6.0 * DAY, &[]), "");
    }

    #[test]
    fn a_busy_period_is_capped() {
        let long = "x".repeat(380);
        let many: Vec<Value> = (0..200)
            .map(|i| json!({ "id": format!("c{i}"), "title": format!("Chat {i}"), "updatedAt": DAY + i as f64, "lastReplyText": long }))
            .collect();
        let d = period_digest(&many, DAY, 2.0 * DAY, &[]);
        assert!(d.chars().count() <= DIGEST_CAP + 80, "{}", d.len());
        assert!(d.contains("more not shown"));
    }
}
