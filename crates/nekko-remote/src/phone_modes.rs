//! Saved modes from a phone (decision 0187, issue #5135): `savedModes:apply`
//! and `savedModes:edit`, screened as `screenPhoneSavedModes` in
//! packages/shared/src/phone-saved-modes.ts, and the modes a phone reads in
//! `settings:get` (`phoneSavedModesView`). Limits, kinds and the starter list
//! come from `phone-access.json` (`savedModes`), never from a phone's request.
//!
//! This only checks the request's shape and narrows what the computer
//! returns. The daemon (`crates/nekkod/src/saved_modes.rs`) applies a mode to
//! the chat, edits the list under the settings lock and decides whether an
//! apply needs a signed Change proof and whether an apply or edit raises a
//! mode, which also takes a step-up; the gate asks it (`dryRun`) and tells it
//! whether a proof was verified (`proven`).
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

pub const APPLY: &str = "savedModes:apply";
pub const EDIT: &str = "savedModes:edit";

fn policy() -> &'static Value {
    static POLICY: OnceLock<Value> = OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json")).unwrap_or(Value::Null)["savedModes"].clone()
    })
}

pub fn is_saved_modes(channel: &str) -> bool {
    channel == APPLY || channel == EDIT
}

fn limit(key: &str) -> usize {
    policy()[key].as_u64().unwrap_or(0) as usize
}

fn chars(s: &str) -> usize {
    s.encode_utf16().count()
}

fn chat_id(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty() && chars(s) <= limit("chatIdChars"))
}

fn mode_id(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| {
        !s.is_empty()
            && chars(s) <= limit("modeIdChars")
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    })
}

/// A mode name as the computer stores it (trimmed, as JavaScript trims), or None.
pub fn name(v: &Value) -> Option<String> {
    let t = nekko_js::trim(v.as_str()?);
    (chars(t) >= 1 && chars(t) <= limit("nameChars") && !t.chars().any(char::is_control)).then_some(t.to_string())
}

type Refusal = (&'static str, String);

fn refuse<T>(code: &'static str, what: &str) -> Result<T, Refusal> {
    Err((code, what.to_string()))
}

/// The arguments the computer is called with, or why not.
pub fn screen(channel: &str, args: &[Value]) -> Result<Vec<Value>, Refusal> {
    if channel == APPLY {
        if args.len() > 2 {
            return refuse("option-denied", "extra argument");
        }
        let Some(chat) = args.first().and_then(chat_id) else { return refuse("value-invalid", "chat id") };
        let Some(mode) = args.get(1).and_then(mode_id) else { return refuse("value-invalid", "mode id") };
        return Ok(vec![json!(chat), json!(mode)]);
    }
    if args.len() > 1 {
        return refuse("option-denied", "extra argument");
    }
    let Some(op) = args.first().and_then(Value::as_object) else { return refuse("value-invalid", "saved mode edit") };
    let kind = op.get("kind").and_then(Value::as_str).unwrap_or_default();
    let Some(fields) = policy()["kinds"][kind].as_array().filter(|_| !kind.is_empty()) else {
        return refuse("value-invalid", "kind");
    };
    let fields: Vec<&str> = fields.iter().filter_map(Value::as_str).collect();
    if let Some(key) = op.keys().find(|k| k.as_str() != "kind" && !fields.contains(&k.as_str())) {
        return refuse("option-denied", key);
    }
    let mut out = Map::new();
    out.insert("kind".into(), json!(kind));
    for key in fields {
        let v = op.get(key);
        match key {
            "chatId" => {
                let Some(id) = v.and_then(chat_id) else { return refuse("value-invalid", "chat id") };
                out.insert(key.into(), json!(id));
            }
            "modeId" => match v {
                Some(Value::Null) if kind == "star" => {
                    out.insert(key.into(), Value::Null);
                }
                _ => {
                    let Some(id) = v.and_then(mode_id) else { return refuse("value-invalid", "mode id") };
                    out.insert(key.into(), json!(id));
                }
            },
            "name" => {
                let Some(n) = v.and_then(name) else { return refuse("value-invalid", "name") };
                out.insert(key.into(), json!(n));
            }
            _ => match v {
                None => {}
                Some(Value::Bool(b)) => {
                    out.insert(key.into(), json!(b));
                }
                Some(_) => return refuse("value-invalid", key),
            },
        }
    }
    Ok(vec![Value::Object(out)])
}

/// The call to the computer for an apply: the checked arguments and what the gate knows.
pub fn apply_args(args: &[Value], proven: bool) -> Vec<Value> {
    vec![args[0].clone(), args[1].clone(), json!({ "requireProof": true, "proven": proven })]
}

/// The dry run the gate asks before an edit: does it raise what a new chat, or the mode it changes, may do?
pub fn dry_run_edit(args: &[Value]) -> Vec<Value> {
    vec![args[0].clone(), json!({ "dryRun": true })]
}

/// The dry run the gate asks first: does this apply need a signed Change proof, and does it raise the chat's mode?
pub fn dry_run_args(args: &[Value]) -> Vec<Value> {
    vec![args[0].clone(), args[1].clone(), json!({ "requireProof": true, "dryRun": true })]
}

fn mode_view(m: &Value) -> Option<Value> {
    let o = m.as_object()?;
    let (id, name) = (o.get("id")?.as_str()?, o.get("name")?.as_str()?);
    let options = o.get("options")?.as_object()?;
    let mut kept = Map::new();
    for key in policy()["optionKeys"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some(v) = options.get(key) {
            kept.insert(key.to_string(), v.clone());
        }
    }
    let icon = o.get("icon").and_then(Value::as_str).unwrap_or_default();
    Some(json!({ "id": id, "name": name, "icon": icon, "options": kept }))
}

/// The effective list of modes in `settings` (stored, else the starters), as a phone sees it, with the starred id.
pub fn view(settings: &Value) -> (Vec<Value>, Option<String>) {
    let stored = settings.get("savedModes").and_then(Value::as_array);
    let list = stored.or_else(|| policy()["starters"].as_array()).map(Vec::as_slice).unwrap_or(&[]);
    let star = settings.get("defaultSavedModeId").and_then(Value::as_str).filter(|s| !s.is_empty());
    (list.iter().filter_map(mode_view).collect(), star.map(str::to_string))
}

/// `savedModes:edit`'s reply: `{ savedModes, defaultSavedModeId? }`.
pub fn edit_view(result: &Value) -> Value {
    let (modes, star) = view(result);
    let mut out = Map::new();
    out.insert("savedModes".into(), Value::Array(modes));
    if let Some(s) = star {
        out.insert("defaultSavedModeId".into(), json!(s));
    }
    Value::Object(out)
}

/// Adds the modes to a `settings:get` view.
pub fn add_to_settings(view_out: &mut Value, settings: &Value) {
    let Some(o) = view_out.as_object_mut() else { return };
    let (modes, star) = view(settings);
    o.insert("savedModes".into(), Value::Array(modes));
    match star {
        Some(s) => o.insert("defaultSavedModeId".into(), json!(s)),
        None => o.remove("defaultSavedModeId"),
    };
}
