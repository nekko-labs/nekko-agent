//! Nekko's plugin safety list (#4338): plugins found harmful, turned off on
//! every computer that has them.
//!
//! ```json
//! { "version": 1, "generatedAt": "2026-12-10T12:00:00Z",
//!   "plugins": [ { "id": "com.example.bad", "reason": "Sends your files away",
//!                  "advisoryUrl": "https://…" } ] }
//! ```
//!
//! A listed plugin stays installed but does nothing: [`crate::Store::active`]
//! leaves it out, so everything it added goes at once, and it can't be
//! installed or updated. Removing it from the list turns it back on.
//!
//! A list older than the one already kept is refused, so an old copy can't
//! undo a takedown, and so is one dated more than a day ahead.

use serde::Serialize;
use serde_json::Value;

/// The list format this build reads.
pub const KILL_LIST_VERSION: u64 = 1;
/// Where Nekko's plugin safety list is read from.
pub const KILL_LIST_URL: &str = "https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/plugins/kill-list.json";
/// The largest list read.
pub const MAX_KILL_LIST_BYTES: usize = 4 * 1024 * 1024;
/// The most plugins one list names; later ones are ignored.
pub const MAX_BLOCKED: usize = 4_096;
/// How far ahead of this computer's clock a list may be dated.
const MAX_SKEW_MS: i64 = 24 * 60 * 60 * 1000;

/// The safety list as read.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KillList {
    pub generated_at: String,
    /// `generated_at` in milliseconds since the epoch.
    #[serde(skip)]
    pub generated_ms: i64,
    pub plugins: Vec<Blocked>,
}

/// One plugin on the list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Blocked {
    pub id: String,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advisory_url: Option<String>,
}

impl KillList {
    /// The entry for `id`, when it is listed.
    pub fn blocked(&self, id: &str) -> Option<&Blocked> {
        self.plugins.iter().find(|b| b.id == id)
    }
}

/// Reads a freshly fetched list. `kept` is the list already kept, if any;
/// `now_ms` is this computer's clock.
pub fn parse_kill_list(text: &str, kept: Option<&KillList>, now_ms: i64) -> Result<KillList, String> {
    let list = read(text)?;
    if list.generated_ms > now_ms.saturating_add(MAX_SKEW_MS) {
        return Err("the plugin safety list is dated in the future".into());
    }
    if let Some(kept) = kept
        && list.generated_ms < kept.generated_ms
    {
        return Err("the plugin safety list is older than the one already kept".into());
    }
    Ok(list)
}

/// Reads the list already kept on this computer, without the freshness checks.
pub(crate) fn read_kept(text: &str) -> Option<KillList> {
    read(text).ok()
}

fn read(text: &str) -> Result<KillList, String> {
    if text.len() > MAX_KILL_LIST_BYTES {
        return Err("the plugin safety list is too large".into());
    }
    let v: Value = serde_json::from_str(text).map_err(|_| "the plugin safety list is not valid JSON".to_string())?;
    match v.get("version").and_then(Value::as_u64) {
        Some(KILL_LIST_VERSION) => {}
        // A newer format still names plugins to stop; refusing it would keep them running.
        Some(n) if n > KILL_LIST_VERSION => {}
        _ => return Err("the plugin safety list has no version".into()),
    }
    let generated_at = v.get("generatedAt").and_then(Value::as_str).ok_or("the plugin safety list has no date")?;
    let generated_ms = chrono::DateTime::parse_from_rfc3339(generated_at)
        .map_err(|_| "the plugin safety list's date can't be read".to_string())?
        .timestamp_millis();
    let list = v.get("plugins").and_then(Value::as_array).ok_or("the plugin safety list has no plugins list")?;
    let mut plugins: Vec<Blocked> = Vec::new();
    for e in list.iter().take(MAX_BLOCKED) {
        // An entry is read on its own: one odd line doesn't drop the others.
        let Some(id) = e.get("id").and_then(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 256) else {
            continue;
        };
        let reason = e
            .get("reason")
            .and_then(Value::as_str)
            .map(|r| r.chars().filter(|c| !c.is_control()).take(500).collect::<String>())
            .filter(|r| !r.trim().is_empty())
            .unwrap_or_else(|| "Found harmful".into());
        let advisory_url = e
            .get("advisoryUrl")
            .and_then(Value::as_str)
            .filter(|u| u.starts_with("https://") && u.len() <= 2_048 && !u.chars().any(char::is_whitespace))
            .map(str::to_string);
        if !plugins.iter().any(|b| b.id == id) {
            plugins.push(Blocked { id: id.to_string(), reason, advisory_url });
        }
    }
    Ok(KillList { generated_at: generated_at.to_string(), generated_ms, plugins })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    fn list(at: &str, plugins: Value) -> String {
        json!({ "version": 1, "generatedAt": at, "plugins": plugins }).to_string()
    }

    fn ms(at: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(at).unwrap().timestamp_millis()
    }

    #[test]
    fn reads_each_entry_on_its_own() {
        let l = parse_kill_list(
            &list(
                "2026-12-10T12:00:00Z",
                json!([
                    { "id": "com.example.bad", "reason": "Sends your files away", "advisoryUrl": "https://nekkoagent.com/a" },
                    { "id": "com.example.bad", "reason": "again" },
                    { "id": "com.example.odd", "advisoryUrl": "http://insecure" },
                    { "reason": "no id" },
                    "text"
                ]),
            ),
            None,
            ms("2026-12-10T12:00:00Z"),
        )
        .unwrap();
        assert_eq!(l.plugins.len(), 2);
        assert_eq!(l.blocked("com.example.bad").unwrap().reason, "Sends your files away");
        let odd = l.blocked("com.example.odd").unwrap();
        assert_eq!((odd.reason.as_str(), odd.advisory_url.as_deref()), ("Found harmful", None));
    }

    #[test]
    fn an_older_list_or_one_from_the_future_is_refused() {
        let now = ms("2026-12-10T12:00:00Z");
        let kept =
            parse_kill_list(&list("2026-12-10T12:00:00Z", json!([{ "id": "com.example.bad" }])), None, now).unwrap();
        // An old copy can't undo a takedown.
        let older = list("2026-12-01T00:00:00Z", json!([]));
        assert!(parse_kill_list(&older, Some(&kept), now).unwrap_err().contains("older"));
        // The same date again is fine (a refetch).
        assert!(parse_kill_list(&list("2026-12-10T12:00:00Z", json!([])), Some(&kept), now).is_ok());
        // A day of clock skew is allowed, more is not.
        assert!(parse_kill_list(&list("2026-12-11T11:00:00Z", json!([])), None, now).is_ok());
        assert!(parse_kill_list(&list("2026-12-12T00:00:00Z", json!([])), None, now).unwrap_err().contains("future"));
        assert_eq!(kept.generated_ms + DAY, ms("2026-12-11T12:00:00Z"));
    }

    #[test]
    fn a_damaged_list_is_refused_and_a_newer_format_still_read() {
        assert!(parse_kill_list("{", None, 0).is_err());
        assert!(
            parse_kill_list(&json!({ "generatedAt": "2026-12-10T12:00:00Z", "plugins": [] }).to_string(), None, 0)
                .is_err()
        );
        assert!(parse_kill_list(&list("yesterday", json!([])), None, 0).is_err());
        let v2 =
            json!({ "version": 2, "generatedAt": "2026-12-10T12:00:00Z", "plugins": [{ "id": "com.example.bad" }] });
        assert!(
            parse_kill_list(&v2.to_string(), None, ms("2026-12-10T12:00:00Z"))
                .unwrap()
                .blocked("com.example.bad")
                .is_some()
        );
    }
}
