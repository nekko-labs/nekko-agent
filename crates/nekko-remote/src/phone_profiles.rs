//! Profiles on a paired phone (spec/platform/profiles.md, slice 4; #3680,
//! #3681). Limits and keys come from `phone-access.json` (`profiles`), written
//! from `PHONE_PROFILES` in packages/shared/src/phone-access.ts.
//!
//! - `settings:get` (and `settings:update`'s reply) adds `profiles`, each one's
//!   `id`, `name`, `color` and `icon`, and `activeProfileId`, when Experimental
//!   profiles is on and there is more than one profile. Otherwise neither key
//!   is sent, and a phone shows one list, as an older computer's.
//! - `sessions:summaries` carries each chat's `profileId` as stored. A chat
//!   with none, or one naming a profile that is gone, belongs to the first
//!   profile: the phone resolves it the way the desktop does (`profileOfChat`).
//! - `session:create` may name a profile, `[workspaceId, { profileId }]`. The
//!   daemon makes the chat there when it is one of the profiles, else in the
//!   active one.
//!
//! The list is every profile on this computer. Which ones a given phone may
//! open, and refusing the rest on the computer, come with isolation (slice 3).

use serde_json::{Map, Value, json};
use std::sync::OnceLock;

fn policy() -> &'static Value {
    static POLICY: OnceLock<Value> = OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json")).unwrap_or(Value::Null)["profiles"].clone()
    })
}

/// A missing number allows nothing.
fn limit(key: &str) -> usize {
    policy()[key].as_u64().unwrap_or(0) as usize
}

fn listed(key: &str, value: &str) -> bool {
    policy()[key].as_array().is_some_and(|a| a.iter().any(|v| v.as_str() == Some(value)))
}

/// UTF-16 length, as the TS gate's `.length`.
fn chars(s: &str) -> usize {
    s.encode_utf16().count()
}

fn short_text(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty() && chars(s) <= limit("idChars"))
}

/// A cat face by id, or an uploaded picture as a data URL; anything else is left out.
fn icon(v: &Value) -> Option<Value> {
    match v.get("kind").and_then(Value::as_str)? {
        "cat" => short_text(v.get("id")).map(|id| json!({ "kind": "cat", "id": id })),
        "image" => v
            .get("dataUrl")
            .and_then(Value::as_str)
            .filter(|u| u.starts_with("data:image/") && chars(u) <= limit("iconChars"))
            .map(|u| json!({ "kind": "image", "dataUrl": u })),
        _ => None,
    }
}

/// A chat-group colour: a preset index or a `#rrggbb` string.
fn color(v: &Value) -> Option<Value> {
    match v {
        Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => Some(v.clone()),
        Value::String(_) => short_text(Some(v)).map(|_| v.clone()),
        _ => None,
    }
}

/// One profile as a phone sees it, or `None` when it has no usable id or name.
fn profile(v: &Value) -> Option<Value> {
    let id = short_text(v.get("id"))?;
    let name = v.get("name").and_then(Value::as_str)?;
    let mut out = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value
            && listed("view", key)
        {
            out.insert(key.to_string(), value);
        }
    };
    put("id", Some(json!(id)));
    put("name", Some(json!(name)));
    put("color", v.get("color").and_then(color));
    put("icon", v.get("icon").and_then(icon));
    Some(Value::Object(out))
}

/// The profiles a phone is sent, and the active one, from the computer's
/// settings: `None` with Experimental profiles off or one profile or fewer.
pub fn view(settings: &Value) -> Option<(Vec<Value>, String)> {
    if settings.pointer("/experimental/profiles") != Some(&Value::Bool(true)) {
        return None;
    }
    let list: Vec<Value> = settings.get("profiles")?.as_array()?.iter().filter_map(profile).collect();
    if list.len() < 2 {
        return None;
    }
    let id_of = |p: &Value| p["id"].as_str().unwrap_or_default().to_string();
    let wanted = settings.get("activeProfileId").and_then(Value::as_str);
    // Unset or unknown is the first, as on the desktop (`activeProfile`).
    let active = list.iter().find(|p| p["id"].as_str() == wanted).map_or_else(|| id_of(&list[0]), id_of);
    Some((list, active))
}

/// `settings:get` for a phone: the settings view, plus the profiles when there are some to show.
pub fn add_to_settings(view: &mut Value, settings: &Value) {
    let (Some(o), Some((list, active))) = (view.as_object_mut(), self::view(settings)) else { return };
    o.insert("profiles".into(), Value::Array(list));
    o.insert("activeProfileId".into(), Value::String(active));
}

/// `session:create` from a phone: an optional folder, then optionally `{ profileId }`.
pub fn screen_create(args: &[Value]) -> Result<(), (&'static str, String)> {
    if args.len() > 2 {
        return Err(("option-denied", "extra argument".into()));
    }
    match args.get(1) {
        None | Some(Value::Null) => Ok(()),
        Some(Value::Object(o)) => {
            if let Some(key) = o.keys().find(|k| !listed("createKeys", k)) {
                return Err(("option-denied", key.clone()));
            }
            match o.get("profileId") {
                None | Some(Value::Null) => Ok(()),
                Some(p) if short_text(Some(p)).is_some() => Ok(()),
                Some(_) => Err(("value-invalid", "profile id".into())),
            }
        }
        Some(_) => Err(("value-invalid", "session:create options".into())),
    }
}
