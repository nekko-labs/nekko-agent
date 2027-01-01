//! Apple Notes and Apple Reminders, read on this Mac through the apps' own
//! scripting (`osascript -l JavaScript`). Nothing leaves the computer and no
//! account is involved; macOS asks once whether Nekko Agent may control each
//! app (Privacy & Security, Automation). On any other system they say so.

use serde_json::{Value, json};

/// Most notes a read lists, how many of the newest bring their text, and how much of each.
const MAX_NOTES: usize = 20;
const NOTE_TEXTS: usize = 5;
const NOTE_CHARS: usize = 4000;
/// Most open reminders a read lists.
const MAX_REMINDERS: usize = 50;

/// The newest notes first: `[{ id, title, modified (ms), body }]`, filtered by name.
const NOTES_SCRIPT: &str = r#"
function run(argv) {
  const q = String(argv[0] || '').toLowerCase();
  const Notes = Application('Notes');
  const all = Notes.notes;
  const ids = all.id(), names = all.name(), mods = all.modificationDate();
  let rows = ids.map((id, i) => ({ id, title: names[i] || '', modified: mods[i] ? mods[i].getTime() : 0 }));
  if (q) rows = rows.filter((r) => r.title.toLowerCase().includes(q));
  rows.sort((a, b) => b.modified - a.modified);
  rows = rows.slice(0, MAX_NOTES);
  rows.forEach((r, i) => { r.body = i < NOTE_TEXTS ? String(Notes.notes.byId(r.id).plaintext() || '').slice(0, NOTE_CHARS) : ''; });
  return JSON.stringify(rows);
}
"#;

/// Every list's open reminders: `[{ id, title, list, due (YYYY-MM-DD local), body }]`.
const REMINDERS_SCRIPT: &str = r#"
function run(argv) {
  const q = String(argv[0] || '').toLowerCase();
  const R = Application('Reminders');
  const pad = (n) => String(n).padStart(2, '0');
  const day = (d) => d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : null;
  const out = [];
  R.lists().forEach((l) => {
    const open = l.reminders.whose({ completed: false });
    const ids = open.id(), names = open.name(), dues = open.dueDate(), bodies = open.body();
    const list = l.name();
    ids.forEach((id, i) => out.push({ id, title: names[i] || '', list, due: day(dues[i]), body: bodies[i] || '' }));
  });
  const rows = q ? out.filter((r) => (r.title + '\n' + r.body).toLowerCase().includes(q)) : out;
  return JSON.stringify(rows);
}
"#;

/// The script with its limits filled in.
fn script(kind: &str) -> String {
    match kind {
        "applenotes" => NOTES_SCRIPT
            .replace("MAX_NOTES", &MAX_NOTES.to_string())
            .replace("NOTE_TEXTS", &NOTE_TEXTS.to_string())
            .replace("NOTE_CHARS", &NOTE_CHARS.to_string()),
        _ => REMINDERS_SCRIPT.to_string(),
    }
}

fn app_name(kind: &str) -> &'static str {
    if kind == "applenotes" { "Notes" } else { "Reminders" }
}

/// What the person can do about a failed run, from osascript's error text.
pub fn explain(kind: &str, stderr: &str) -> String {
    let app = app_name(kind);
    if stderr.contains("-1743") || stderr.contains("Not authorized") || stderr.contains("not allowed") {
        return format!(
            "Nekko Agent isn't allowed to read {app}. Turn it on in System Settings, Privacy & Security, Automation, then try again."
        );
    }
    if stderr.contains("-1712") || stderr.contains("timed out") {
        return format!("{app} took too long to answer. Open {app} once, then try again.");
    }
    format!("Couldn't read {app}.")
}

/// Notes as resources: the newest first, the first few with their text.
pub fn notes_items(raw: &str) -> Result<Value, String> {
    let rows: Vec<Value> = serde_json::from_str(raw.trim()).map_err(|_| "Notes gave an answer Nekko can't read.")?;
    Ok(Value::Array(
        rows.iter()
            .take(MAX_NOTES)
            .map(|r| {
                let modified = r.get("modified").and_then(Value::as_f64).unwrap_or(0.0);
                let edited = crate::js::iso_string(modified).map(|d| d.chars().take(10).collect::<String>());
                json!({
                    "id": r.get("id").and_then(Value::as_str).unwrap_or(""),
                    "title": r.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or("Untitled note"),
                    "subtitle": edited.filter(|_| modified > 0.0).map_or("Apple Note".to_string(), |d| format!("Apple Note \u{b7} edited {d}")),
                    "body": r.get("body").and_then(Value::as_str).unwrap_or("").chars().take(NOTE_CHARS).collect::<String>(),
                })
            })
            .collect(),
    ))
}

/// Open reminders as resources, dated ones first. A reminder's id is its
/// `x-apple-reminder://` link, which opens it in Reminders.
pub fn reminders_items(raw: &str) -> Result<Value, String> {
    let mut rows: Vec<Value> =
        serde_json::from_str(raw.trim()).map_err(|_| "Reminders gave an answer Nekko can't read.")?;
    rows.sort_by_key(|r| r.get("due").and_then(Value::as_str).map_or_else(|| "~".to_string(), str::to_string));
    Ok(Value::Array(
        rows.iter()
            .take(MAX_REMINDERS)
            .map(|r| {
                let id = r.get("id").and_then(Value::as_str).unwrap_or("");
                let list = r.get("list").and_then(Value::as_str).unwrap_or("");
                let mut item = json!({
                    "id": id,
                    "title": r.get("title").and_then(Value::as_str).unwrap_or(""),
                    "subtitle": if list.is_empty() { "Reminder".to_string() } else { format!("Reminder \u{b7} {list}") },
                    "body": r.get("body").and_then(Value::as_str).unwrap_or(""),
                });
                if id.starts_with("x-apple-reminder://") {
                    item["url"] = json!(id);
                }
                if let Some(due) = r.get("due").and_then(Value::as_str).filter(|d| d.len() == 10) {
                    item["due"] = json!(due);
                }
                item
            })
            .collect(),
    ))
}

/// Reads Apple Notes (`applenotes`) or Reminders (`applereminders`) on this Mac.
#[cfg(target_os = "macos")]
pub async fn fetch(kind: &str, query: Option<&str>) -> Result<Value, String> {
    use std::time::Duration;
    // The first read can wait on macOS's "allow to control" question.
    const WAIT: Duration = Duration::from_secs(60);
    let mut cmd = tokio::process::Command::new("/usr/bin/osascript");
    cmd.args(["-l", "JavaScript", "-e", &script(kind), query.unwrap_or("")])
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(WAIT, cmd.output())
        .await
        .map_err(|_| explain(kind, "timed out"))?
        .map_err(|_| explain(kind, ""))?;
    if !out.status.success() {
        return Err(explain(kind, &String::from_utf8_lossy(&out.stderr)));
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    if kind == "applenotes" { notes_items(&raw) } else { reminders_items(&raw) }
}

/// Reads Apple Notes or Reminders: only on a Mac.
#[cfg(not(target_os = "macos"))]
pub async fn fetch(kind: &str, _query: Option<&str>) -> Result<Value, String> {
    let _ = script(kind);
    Err(format!("Apple {} is only on a Mac.", app_name(kind)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_come_back_newest_first_with_their_text() {
        let raw = r#"[{"id":"x-coredata://1","title":"Trip","modified":1798070400000,"body":"Pack the charger"},{"id":"x-coredata://2","title":"","modified":0,"body":""}]"#;
        let out = notes_items(raw).unwrap();
        assert_eq!(out[0]["title"], "Trip");
        assert_eq!(out[0]["subtitle"], "Apple Note \u{b7} edited 2026-12-24");
        assert_eq!(out[0]["body"], "Pack the charger");
        assert!(out[0].get("url").is_none());
        assert_eq!(out[1]["title"], "Untitled note");
        assert_eq!(out[1]["subtitle"], "Apple Note");
    }

    #[test]
    fn reminders_put_dated_ones_first_and_link_to_the_app() {
        let raw = r#"[{"id":"x-apple-reminder://B","title":"Call the bank","list":"Errands","due":null,"body":""},{"id":"x-apple-reminder://A","title":"Renew passport","list":"Personal","due":"2026-12-20","body":"Photos first"}]"#;
        let out = reminders_items(raw).unwrap();
        assert_eq!(out[0]["title"], "Renew passport");
        assert_eq!(out[0]["due"], "2026-12-20");
        assert_eq!(out[0]["url"], "x-apple-reminder://A");
        assert_eq!(out[0]["subtitle"], "Reminder \u{b7} Personal");
        assert!(out[1].get("due").is_none());
    }

    #[test]
    fn a_refused_automation_says_where_to_allow_it() {
        let msg = explain("applenotes", "execution error: Not authorized to send Apple events to Notes. (-1743)");
        assert!(msg.contains("Privacy & Security, Automation"), "{msg}");
        assert_eq!(explain("applereminders", "boom"), "Couldn't read Reminders.");
        assert!(notes_items("not json").is_err());
    }

    #[test]
    fn the_notes_script_has_its_limits_filled_in() {
        let s = script("applenotes");
        assert!(s.contains(".slice(0, 20)") && s.contains("i < 5") && s.contains(".slice(0, 4000)"), "{s}");
        assert!(!s.contains("MAX_NOTES"));
    }

    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    async fn elsewhere_it_says_it_is_mac_only() {
        assert_eq!(fetch("applenotes", None).await.unwrap_err(), "Apple Notes is only on a Mac.");
    }
}
