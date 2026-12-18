//! Reading the person's other chats: `search_chats` and `read_chat`.
//!
//! Both read the chat finder's text view of a chat (`SessionStore::finder_text`:
//! user and assistant text only, no pictures, reasoning or tool output), which
//! the store keeps per chat while its file is unchanged. A search is a keyword
//! scan over those views: a heavy user's few thousand chats are text the
//! finder already holds, so no index of its own is kept.
//!
//! Only chats a person had: not this chat, not sub-agents, automations or
//! training runs, and never an incognito chat (which is not saved anyway).

use serde_json::Value;

/// The most chats one search returns.
pub const SEARCH_LIMIT: usize = 8;
/// The most characters one `read_chat` part holds.
pub const READ_BUDGET_CHARS: usize = 12_000;
/// A matching line's length in a search result.
const SNIPPET_CHARS: usize = 160;
/// One message's share of a part, so one huge message does not fill it alone.
const MESSAGE_CHARS: usize = 4_000;

/// Whether a chat (by its summary) is one this chat may read.
pub fn readable(summary: &Value, own_id: &str) -> bool {
    let truthy = |k: &str| nekko_js::truthy(summary.get(k));
    summary.get("id").and_then(Value::as_str).is_some_and(|id| id != own_id)
        && !truthy("incognito")
        && !truthy("parentSessionId")
        && !truthy("taskId")
        && !truthy("trainingRunId")
        && !truthy("workflowRunId")
}

/// The words a query searches for: lowercase, two characters or more, each once.
fn terms(query: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in query.split(|c: char| !c.is_alphanumeric()).map(str::to_lowercase) {
        if w.chars().count() >= 2 && !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// One chat a search found.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub id: String,
    pub title: String,
    pub updated_at: f64,
    pub score: f64,
    pub snippet: String,
}

/// How well one chat's view matches the query terms, with a matching line;
/// `None` when no term is in it. A title word counts three times a message
/// word, a term counts at most five times, and a chat with every term ranks
/// above one with some.
pub fn score(view: &Value, terms: &[String]) -> Option<(f64, String)> {
    let title = view.get("title").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let messages: Vec<&str> = view
        .get("messages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| m.get("content").and_then(Value::as_str))
        .collect();
    let lowered: Vec<String> = messages.iter().map(|m| m.to_lowercase()).collect();
    let mut total = 0.0;
    let mut matched = 0;
    for t in terms {
        let in_title = title.matches(t.as_str()).count().min(5) as f64;
        let in_body = lowered.iter().map(|m| m.matches(t.as_str()).count()).sum::<usize>().min(5) as f64;
        if in_title + in_body > 0.0 {
            matched += 1;
            total += 3.0 * in_title + in_body;
        }
    }
    if matched == 0 {
        return None;
    }
    if matched == terms.len() {
        total += 10.0;
    }
    // The line to show: the message with the most terms, around its first one.
    let best = lowered
        .iter()
        .enumerate()
        .map(|(i, m)| (i, terms.iter().filter(|t| m.contains(t.as_str())).count()))
        .filter(|(_, n)| *n > 0)
        .max_by_key(|(i, n)| (*n, std::cmp::Reverse(*i)));
    let snippet = best.map_or_else(String::new, |(i, _)| {
        let at = terms.iter().filter_map(|t| lowered[i].find(t.as_str())).min().unwrap_or(0);
        around(messages[i], &lowered[i], at)
    });
    Some((total, snippet))
}

/// About [`SNIPPET_CHARS`] of `text` around byte `at` of its lowercase copy,
/// on one line. Lowercasing can change byte lengths, so the cut is found by
/// character count.
fn around(text: &str, lowered: &str, at: usize) -> String {
    let at_char = lowered[..at.min(lowered.len())].chars().count();
    let start = at_char.saturating_sub(SNIPPET_CHARS / 3);
    let chars: Vec<char> = text.chars().collect();
    let start = start.min(chars.len());
    let end = (start + SNIPPET_CHARS).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        s.insert(0, '…');
    }
    if end < chars.len() {
        s.push('…');
    }
    s
}

/// The best [`SEARCH_LIMIT`] chats of `chats` (summary, text view) for `query`,
/// best first and newest first among equals.
pub fn search<'a>(chats: impl IntoIterator<Item = (&'a Value, &'a Value)>, query: &str) -> Vec<Hit> {
    let terms = terms(query);
    if terms.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<Hit> = chats
        .into_iter()
        .filter_map(|(summary, view)| {
            let (score, snippet) = score(view, &terms)?;
            Some(Hit {
                id: summary.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
                title: chat_title(summary),
                updated_at: summary.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0),
                score,
                snippet,
            })
        })
        .collect();
    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.updated_at.partial_cmp(&a.updated_at).unwrap_or(std::cmp::Ordering::Equal))
    });
    hits.truncate(SEARCH_LIMIT);
    hits
}

fn chat_title(summary: &Value) -> String {
    let title = summary.get("title").and_then(Value::as_str).map(str::trim).unwrap_or_default();
    if title.is_empty() { "Untitled chat".to_string() } else { title.to_string() }
}

/// A day as `YYYY-MM-DD` from epoch milliseconds, or nothing.
fn day(millis: f64) -> String {
    chrono::DateTime::from_timestamp_millis(millis as i64).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default()
}

/// What `search_chats` tells the model.
pub fn search_output(hits: &[Hit]) -> String {
    if hits.is_empty() {
        return "No other chat uses these words. A chat may say it with other words or in another language: try other keywords before telling the user it was never discussed.".to_string();
    }
    let rows: Vec<String> = hits
        .iter()
        .map(|h| {
            let when = day(h.updated_at);
            let when = if when.is_empty() { String::new() } else { format!(" ({when})") };
            format!("- id: {}\n  title: {}{}\n  match: {}", h.id, h.title, when, h.snippet)
        })
        .collect();
    format!("{}\n\nRead one with read_chat and its id.", rows.join("\n"))
}

/// What `read_chat` tells the model: the chat's messages from `from`, as much
/// as [`READ_BUDGET_CHARS`] holds, then where the next part starts.
pub fn transcript(summary: &Value, view: &Value, from: usize) -> String {
    let messages: Vec<&Value> = view.get("messages").and_then(Value::as_array).into_iter().flatten().collect();
    let when = day(summary.get("updatedAt").and_then(Value::as_f64).unwrap_or(f64::NAN));
    let mut out = format!(
        "# Chat: {}\nLast updated: {}\nMessages: {}\n",
        chat_title(summary),
        if when.is_empty() { "unknown" } else { &when },
        messages.len()
    );
    if from >= messages.len() {
        out.push_str(if messages.is_empty() {
            "\nThis chat has no messages."
        } else {
            "\nNo messages from there: the chat is shorter."
        });
        return out;
    }
    let mut used = 0;
    let mut next = None;
    for (i, m) in messages.iter().enumerate().skip(from) {
        let role = if m.get("role").and_then(Value::as_str) == Some("user") { "User" } else { "Assistant" };
        let text = m.get("content").and_then(Value::as_str).unwrap_or_default().trim();
        if text.is_empty() {
            continue;
        }
        let cut: String = text.chars().take(MESSAGE_CHARS).collect();
        let more = if cut.len() < text.len() { " […]" } else { "" };
        let block = format!("\n[{i}] {role}: {cut}{more}\n");
        if used > 0 && used + block.len() > READ_BUDGET_CHARS {
            next = Some(i);
            break;
        }
        used += block.len();
        out.push_str(&block);
    }
    if let Some(n) = next {
        out.push_str(&format!("\nMore of this chat: read_chat with from={n}."));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn view(title: &str, messages: &[(&str, &str)]) -> Value {
        json!({ "title": title, "messages": messages.iter().map(|(r, c)| json!({ "role": r, "content": c })).collect::<Vec<_>>() })
    }

    #[test]
    fn readable_skips_this_chat_incognito_and_agent_runs() {
        assert!(readable(&json!({ "id": "a" }), "b"));
        assert!(!readable(&json!({ "id": "a" }), "a"));
        assert!(!readable(&json!({ "id": "a", "incognito": true }), "b"));
        assert!(!readable(&json!({ "id": "a", "parentSessionId": "p" }), "b"));
        assert!(!readable(&json!({ "id": "a", "taskId": "t" }), "b"));
        assert!(!readable(&json!({ "id": "a", "trainingRunId": "t" }), "b"));
        assert!(!readable(&json!({}), "b"));
    }

    #[test]
    fn search_ranks_title_and_every_term_first() {
        let s = [
            json!({ "id": "x", "title": "Staging deploy", "updatedAt": 1.0 }),
            json!({ "id": "y", "title": "Lunch", "updatedAt": 2.0 }),
            json!({ "id": "z", "title": "Other", "updatedAt": 3.0 }),
        ];
        let v = [
            view("Staging deploy", &[("user", "How do I deploy to staging?")]),
            view("Lunch", &[("user", "Where should we eat?")]),
            view("Other", &[("assistant", "The deploy failed.")]),
        ];
        let hits = search(s.iter().zip(v.iter()), "staging deploy");
        assert_eq!(hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["x", "z"]);
        assert!(hits[0].snippet.contains("deploy to staging"));
        assert!(search(s.iter().zip(v.iter()), "?!").is_empty());
    }

    #[test]
    fn snippet_cuts_on_characters_not_bytes() {
        let long = format!("{}ÉTÉ deploy {}", "é".repeat(200), "ü".repeat(200));
        let (_, snippet) = score(&view("", &[("user", &long)]), &terms("deploy")).unwrap();
        assert!(snippet.contains("deploy") && snippet.starts_with('…') && snippet.ends_with('…'));
    }

    #[test]
    fn transcript_pages_long_chats() {
        let body = "word ".repeat(1_000);
        let msgs: Vec<(&str, &str)> =
            (0..10).map(|i| (if i % 2 == 0 { "user" } else { "assistant" }, body.as_str())).collect();
        let v = view("Long", &msgs);
        let first = transcript(&json!({ "title": "Long" }), &v, 0);
        assert!(
            first.starts_with("# Chat: Long") && first.contains("[0] User:") && first.contains("read_chat with from=")
        );
        let from: usize = first.rsplit("from=").next().unwrap().trim_end_matches('.').parse().unwrap();
        let second = transcript(&json!({ "title": "Long" }), &v, from);
        assert!(second.contains(&format!("[{from}]")));
        assert!(transcript(&json!({}), &v, 99).contains("shorter"));
    }
}
