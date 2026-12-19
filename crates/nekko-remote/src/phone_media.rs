//! Saved Voice, Photo and Video configurations from a phone, shared with the TS policy
//! (`packages/shared/src/phone-access-media.ts`).
//!
//! A phone reads the list in `settings:get` (`mediaConfigurations`, `defaultMediaConfigurations`) and
//! applies one with `mediaConfigurations:apply(chatId, configId)`; it never saves, renames, stars or
//! deletes one. The daemon (`crates/nekkod/src/media_configurations.rs`) builds the chat's settings.
//! Limits and keys come from `phone-access.json` (`mediaConfigurations`), never from a phone's request.
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

pub const APPLY: &str = "mediaConfigurations:apply";

fn policy() -> &'static Value {
    static POLICY: OnceLock<Value> = OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json")).unwrap_or(Value::Null)["mediaConfigurations"]
            .clone()
    })
}

fn limit(key: &str) -> usize {
    policy()[key].as_u64().unwrap_or(0) as usize
}

fn ascii_id(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A configuration id as the computer makes one: lowercase letters, digits and `-`, starting with a letter or digit.
pub fn config_id(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= limit("idChars")
            && s.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// The offending field of a `mediaConfigurations:apply` call, or None.
pub fn apply_problem(args: &[Value]) -> Option<&'static str> {
    if args.len() > 2 {
        return Some("extra argument");
    }
    if !args.first().and_then(Value::as_str).is_some_and(|s| ascii_id(s, limit("chatIdChars"))) {
        return Some("chat id");
    }
    if args.get(1).and_then(config_id).is_none() {
        return Some("configuration id");
    }
    None
}

/// The keys a mode keeps (`voice`: the voice settings; `photo` and `video`: its image settings).
pub fn keys(mode: &str) -> Vec<&'static str> {
    if mode == "voice" {
        return crate::phone_voice::param_keys();
    }
    policy()["imageKeys"][mode].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

/// A configuration's settings narrowed to the keys its mode holds and to plain values.
pub fn params_of(mode: &str, params: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(src) = params.as_object() else { return out };
    for key in keys(mode) {
        match src.get(key) {
            Some(v @ (Value::String(_) | Value::Bool(_))) => {
                out.insert(key.into(), v.clone());
            }
            Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => {
                out.insert(key.into(), Value::Number(n.clone()));
            }
            _ => {}
        }
    }
    out
}

fn is_mode(m: &str) -> bool {
    policy()["modes"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(m)))
}

fn entry_view(entry: &Value) -> Option<Value> {
    let o = entry.as_object()?;
    let id = config_id(o.get("id")?)?;
    let name_raw = o.get("name")?.as_str()?;
    let mode = o.get("mode")?.as_str().filter(|m| is_mode(m))?;
    let name = nekko_js::slice16(nekko_js::trim(name_raw), limit("nameChars"));
    if name.is_empty() || name.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}') {
        return None;
    }
    let params = params_of(mode, o.get("params").unwrap_or(&Value::Null));
    Some(json!({ "id": id, "name": name, "mode": mode, "params": params }))
}

/// `settings:get` as a phone reads it: the configurations (at most the per-mode cap of each) and each mode's star.
pub fn view(settings: &Value) -> Option<(Value, Value)> {
    // A computer that never saved one has neither key, and the phone reads that as none.
    settings
        .as_object()
        .filter(|o| o.contains_key("mediaConfigurations") || o.contains_key("defaultMediaConfigurations"))?;
    let list = settings["mediaConfigurations"].as_array().cloned().unwrap_or_default();
    let mut counts = std::collections::HashMap::<String, usize>::new();
    let mut out: Vec<Value> = Vec::new();
    for entry in &list {
        let Some(v) = entry_view(entry) else { continue };
        let mode = v["mode"].as_str().unwrap_or_default().to_string();
        let n = counts.entry(mode).or_insert(0);
        *n += 1;
        if *n > limit("perMode") {
            continue;
        }
        out.push(v);
    }
    let stars = settings["defaultMediaConfigurations"].as_object();
    let mut defaults = Map::new();
    for mode in policy()["modes"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some(id) = stars.and_then(|s| s.get(mode)).and_then(Value::as_str)
            && out.iter().any(|c| c["mode"] == mode && c["id"] == id)
        {
            defaults.insert(mode.into(), json!(id));
        }
    }
    Some((Value::Array(out), Value::Object(defaults)))
}
