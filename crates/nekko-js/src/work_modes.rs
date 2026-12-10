//! Work modes are retired: Better review, Design and Best output no longer add
//! text to the system prompt. A mode that was on becomes the skills it named,
//! in the chat's `approachSkills`, and `workMode` is removed. A saved mode's options and
//! the new-chat defaults only lose their `workMode`: the user did not want a saved mode
//! to gain skills it never listed.
//!
//! The mapping is `work_modes.json`, built-in skills only (decision 0174: a marketplace name
//! would work only for users who installed it, and the modes' instructions are not carried over;
//! Design has no built-in skill and maps to none); only the daemon reads it (the desktop never
//! reads or writes `workMode`). The functions here
//! run wherever stored data is read (a chat file, the settings file), so old
//! data is migrated in memory on read and written back the next time it is
//! saved. They are idempotent: with no `workMode` left there is nothing to do.
//!
//! A skill name is kept as written even when the user's library has no skill of
//! that name. The library lives in the app, not here, and a name that does not
//! resolve is harmless: the daemon adds nothing for it, and the Skills picker
//! lists it as "No longer saved" so the user can remove it.

use serde_json::{Map, Value};
use std::sync::OnceLock;

fn table() -> &'static Map<String, Value> {
    static TABLE: OnceLock<Map<String, Value>> = OnceLock::new();
    TABLE.get_or_init(|| serde_json::from_str(include_str!("work_modes.json")).unwrap_or_default())
}

/// The skills a retired work mode stands for; none for `default` and any unknown id.
pub fn skills_for(id: &str) -> Vec<&'static str> {
    table().get(id).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

/// `existing` with `add` after it, each name once, in order.
fn merged(existing: Option<&Value>, add: &[&str]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let names =
        existing.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).chain(add.iter().copied());
    for name in names {
        if !out.iter().any(|v| v.as_str() == Some(name)) {
            out.push(Value::String(name.to_string()));
        }
    }
    out
}

/// Turn a `workMode` in one options object (a chat, a saved mode's options, the
/// new-chat defaults) into skills. Returns whether anything changed.
pub fn migrate_options(options: &mut Map<String, Value>) -> bool {
    let Some(mode) = options.remove("workMode") else { return false };
    let skills = mode.as_str().map(skills_for).unwrap_or_default();
    if !skills.is_empty() {
        let list = merged(options.get("approachSkills"), &skills);
        options.insert("approachSkills".into(), Value::Array(list));
    }
    true
}

/// Remove a retired `workMode` from options that must not gain skills for it (a saved mode's
/// options, the new-chat defaults). Returns whether anything changed.
pub fn drop_work_mode(options: &mut Map<String, Value>) -> bool {
    options.remove("workMode").is_some()
}

/// [`migrate_options`] on a chat.
pub fn migrate_session(session: &mut Value) -> bool {
    session.as_object_mut().is_some_and(migrate_options)
}

/// [`drop_work_mode`] on every saved mode's options and on the new-chat defaults in the settings.
pub fn migrate_settings(settings: &mut Map<String, Value>) -> bool {
    let mut changed = false;
    if let Some(modes) = settings.get_mut("savedModes").and_then(Value::as_array_mut) {
        for mode in modes {
            changed |= mode.get_mut("options").and_then(Value::as_object_mut).is_some_and(drop_work_mode);
        }
    }
    if let Some(defaults) = settings.get_mut("defaultSessionOptions").and_then(Value::as_object_mut) {
        changed |= drop_work_mode(defaults);
    }
    changed
}

/// A write that sets `workMode` (an older phone, or a client that predates this)
/// meaning the same migration: the mode's skills are added to `approachSkills`
/// and `workMode` is dropped from the patch. `default` is a no-op, so an older
/// client switching its mode off changes nothing. `current` is the chat's list.
pub fn migrate_patch(patch: &mut Map<String, Value>, current: Option<&Value>) {
    let Some(mode) = patch.remove("workMode") else { return };
    let skills = mode.as_str().map(skills_for).unwrap_or_default();
    if skills.is_empty() {
        return;
    }
    let base = patch.get("approachSkills").or(current);
    let list = merged(base, &skills);
    patch.insert("approachSkills".into(), Value::Array(list));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn a_mode_becomes_its_skills_merged_without_repeats_and_is_removed() {
        let mut s = json!({ "workMode": "better-review", "approachSkills": ["tidy", "review"], "effort": "low" });
        assert!(migrate_session(&mut s));
        assert_eq!(s, json!({ "approachSkills": ["tidy", "review", "security-review"], "effort": "low" }));
    }

    #[test]
    fn migrating_twice_changes_nothing_more() {
        let mut s = json!({ "workMode": "best-output" });
        assert!(migrate_session(&mut s));
        let once = s.clone();
        assert!(!migrate_session(&mut s));
        assert_eq!(s, once);
        assert_eq!(s["approachSkills"], json!(["plan"]));
    }

    #[test]
    fn design_has_no_skills_so_it_only_clears_the_mode_and_keeps_the_chats_own() {
        let mut bare = json!({ "workMode": "design" });
        assert!(migrate_session(&mut bare));
        assert_eq!(bare, json!({}));
        let mut own = json!({ "workMode": "design", "approachSkills": ["tidy"] });
        assert!(migrate_session(&mut own));
        assert_eq!(own, json!({ "approachSkills": ["tidy"] }));
        assert!(!migrate_session(&mut own));
        let mut patch = obj(json!({ "workMode": "design" }));
        migrate_patch(&mut patch, Some(&json!(["tidy"])));
        assert!(patch.is_empty());
    }

    #[test]
    fn better_review_is_exactly_review_and_security_review() {
        assert_eq!(skills_for("better-review"), ["review", "security-review"]);
        assert_eq!(skills_for("best-output"), ["plan"]);
        assert!(skills_for("design").is_empty());
    }

    #[test]
    fn default_and_unknown_modes_add_nothing_but_are_cleared() {
        for mode in ["default", "no-such-mode"] {
            let mut s = json!({ "workMode": mode });
            assert!(migrate_session(&mut s));
            assert_eq!(s, json!({}));
        }
        let mut none = json!({ "effort": "low" });
        assert!(!migrate_session(&mut none));
    }

    #[test]
    fn saved_modes_and_new_chat_defaults_in_the_settings_only_lose_their_work_mode() {
        let mut settings = obj(json!({
            "savedModes": [
                { "id": "optimized", "name": "Default \"optimized\"", "icon": "bolt", "options": { "mode": "guardrails", "workMode": "better-review" } },
                { "id": "plain", "name": "Plain", "icon": "bolt", "options": { "workMode": "default" } },
                { "id": "odd", "name": "No options" }
            ],
            "defaultSessionOptions": { "workMode": "best-output", "approachSkills": ["plan", "x"] }
        }));
        assert!(migrate_settings(&mut settings));
        // The mode is dropped, not converted: no skills appear.
        assert_eq!(settings["savedModes"][0]["options"], json!({ "mode": "guardrails" }));
        assert_eq!(settings["savedModes"][1]["options"], json!({}));
        assert_eq!(settings["defaultSessionOptions"], json!({ "approachSkills": ["plan", "x"] }));
        let once = settings.clone();
        assert!(!migrate_settings(&mut settings));
        assert_eq!(settings, once);
    }

    #[test]
    fn an_old_client_setting_a_mode_adds_its_skills_and_default_is_a_no_op() {
        let current = json!(["mine"]);
        let mut patch = obj(json!({ "workMode": "best-output", "effort": "high" }));
        migrate_patch(&mut patch, Some(&current));
        assert_eq!(Value::Object(patch), json!({ "effort": "high", "approachSkills": ["mine", "plan"] }));
        let mut off = obj(json!({ "workMode": "default" }));
        migrate_patch(&mut off, Some(&current));
        assert!(off.is_empty());
    }
}
