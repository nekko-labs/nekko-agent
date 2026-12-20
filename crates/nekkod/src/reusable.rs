//! Map the composer's saves (prompts, personal skills, saved modes and the starred one) and Next up's own
//! to-dos and notes (`crate::notebook`) to sync records. This adapter never follows a
//! skill path or changes connector, account, or installation settings.

use nekko_cloud::reusable::{DEFAULT_MODE_KEY, Item, Store, WORKFLOW_KEY};
use nekko_settings::SettingsStore;
use nekko_workspace::skills;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

struct Local {
    settings: Arc<SettingsStore>,
    dir: PathBuf,
    /// Where a to-do or note arriving from another computer is announced.
    hub: Option<crate::hub::Hub>,
}

pub fn store(settings: Arc<SettingsStore>, dir: PathBuf, hub: Option<crate::hub::Hub>) -> Arc<dyn Store> {
    Arc::new(Local { settings, dir, hub })
}

fn prompt(v: &Value) -> Option<Item> {
    let item = Item::Prompt {
        id: v["id"].as_str()?.into(),
        name: v["name"].as_str()?.into(),
        body: v["body"].as_str()?.into(),
    };
    item.valid().then_some(item)
}

fn mode(v: &Value) -> Option<Item> {
    let item = Item::Mode {
        id: v["id"].as_str()?.into(),
        name: v["name"].as_str()?.into(),
        icon: v["icon"].as_str()?.into(),
        options: v["options"].clone(),
    };
    item.valid().then_some(item)
}

/// The saved modes as the app reads them: the starters until the user changes any.
fn saved_modes(settings: &Value) -> Result<Vec<Value>, String> {
    match settings.get("savedModes") {
        None | Some(Value::Null) => Ok(starter_modes()),
        Some(Value::Array(list)) => Ok(list.clone()),
        _ => Err("Could not read saved modes.".into()),
    }
}

/// The setting that names the starred mode new chats start in.
const DEFAULT_SETTING: &str = "defaultSavedModeId";

/// The starred mode as a sync record, when one is starred.
fn default_mode(settings: &Value) -> Option<Item> {
    let item = Item::DefaultMode { id: settings.get(DEFAULT_SETTING)?.as_str()?.into() };
    item.valid().then_some(item)
}

fn starter_modes() -> Vec<Value> {
    serde_json::from_str(nekko_store::STARTER_MODES).unwrap_or_default()
}

fn skill(v: &Value) -> Option<Item> {
    let payload = &v["skill"];
    let name = payload["name"].as_str()?;
    if v["target"] != "nekko-agent"
        || v.get("path").is_some()
        || v["skillId"] != format!("custom:{name}")
        || payload["id"] != v["skillId"]
        || payload["author"] != "You"
        || payload["description"] != "Personal skill"
        || payload["source"] != "community"
        || payload["category"] != "Imported"
        || payload["instructions"] != ""
    {
        return None;
    }
    let item = Item::Skill { name: name.into(), template: payload["template"].as_str()?.into() };
    item.valid().then_some(item)
}

fn edit_entry(
    entries: &mut Vec<Value>,
    owns_id: impl Fn(&Value) -> bool,
    convert: fn(&Value) -> Option<Item>,
    expected: Option<&Item>,
    next: Option<Value>,
) -> bool {
    let mut hits = entries.iter().enumerate().filter(|(_, v)| owns_id(v));
    match (hits.next(), expected, next) {
        (None, None, Some(new)) => entries.push(new),
        (Some((i, old)), Some(expected), next) if hits.next().is_none() && convert(old).as_ref() == Some(expected) => {
            if let Some(new) = next {
                entries[i] = new;
            } else {
                entries.remove(i);
            }
        }
        _ => return false,
    }
    true
}

impl Store for Local {
    fn snapshot(&self) -> Result<BTreeMap<String, Item>, String> {
        let settings = self.settings.shared();
        let prompts: &[Value] = match settings.get("prompts") {
            None => &[],
            Some(Value::Array(list)) => list,
            _ => return Err("Could not read saved prompts.".into()),
        };
        let modes = saved_modes(&settings)?;
        let book = crate::notebook::load(&self.dir)?;
        Ok(prompts
            .iter()
            .filter_map(prompt)
            .chain(modes.iter().filter_map(mode))
            .chain(default_mode(&settings))
            .chain(settings.get("agentWorkflow").cloned().map(|options| Item::Workflow { options }).filter(Item::valid))
            .chain(skills::sync_snapshot(&self.dir)?.iter().filter_map(skill))
            .chain(book.todos.into_iter().chain(book.notes))
            .map(|item| (item.key(), item))
            .collect())
    }

    fn compare_set(&self, key: &str, expected: Option<&Item>, next: Option<&Item>) -> Result<bool, String> {
        if next.is_some_and(|v| !v.valid() || v.key() != key) {
            return Ok(false);
        }
        if let Some(id) = key.strip_prefix("prompt:") {
            let next = match next {
                Some(Item::Prompt { id, name, body }) => Some(json!({ "id": id, "name": name, "body": body })),
                _ => None,
            };
            return self
                .settings
                .edit_prompts(|entries| edit_entry(entries, |v| v["id"] == id, prompt, expected, next));
        }
        if let Some(id) = key.strip_prefix("mode:") {
            let next = match next {
                Some(Item::Mode { id, name, icon, options }) => {
                    Some(json!({ "id": id, "name": name, "icon": icon, "options": options }))
                }
                _ => None,
            };
            return self.settings.edit_list("savedModes", starter_modes(), |entries| {
                edit_entry(entries, |v| v["id"] == id, mode, expected, next)
            });
        }
        if key == WORKFLOW_KEY {
            let value = |v: Option<&Item>| match v {
                Some(Item::Workflow { options }) => Some(options.clone()),
                _ => None,
            };
            return self.settings.compare_set_key("agentWorkflow", value(expected).as_ref(), value(next).as_ref());
        }
        if key == DEFAULT_MODE_KEY {
            let id = |item: Option<&Item>| match item {
                Some(Item::DefaultMode { id }) => Some(Value::String(id.clone())),
                _ => None,
            };
            // Only while the star is still what was read does it follow the other computer.
            return self.settings.compare_set_key(DEFAULT_SETTING, id(expected).as_ref(), id(next).as_ref());
        }
        if key.starts_with("todo:") || key.starts_with("note:") {
            if next.is_some_and(|v| !matches!(v, Item::Todo { .. } | Item::Note { .. })) {
                return Ok(false);
            }
            // Only while the entry is still what was read does it follow the other computer.
            let edited = crate::notebook::edit(&self.dir, |book| {
                if book.get(key) != expected {
                    return false;
                }
                match next {
                    Some(item) => book.put(item.clone()),
                    None => book.remove(key),
                }
            })?;
            let Some(book) = edited else { return Ok(false) };
            if let Some(hub) = &self.hub {
                hub.publish(crate::notebook::CHANGED, crate::notebook::view(&book), false);
            }
            return Ok(true);
        }
        if let Some(name) = key.strip_prefix("skill:") {
            let id = format!("custom:{name}");
            let next = match next {
                Some(Item::Skill { name, template }) => Some(json!({
                    "skillId": id, "target": "nekko-agent", "installedAt": nekko_js::now_ms_f64(),
                    "skill": { "id": id, "name": name, "template": template, "instructions": "",
                        "description": "Personal skill", "author": "You", "source": "community", "category": "Imported" },
                })),
                _ => None,
            };
            return skills::edit_for_sync(&self.dir, |entries| {
                edit_entry(entries, |v| v["skillId"] == id && v["target"] == "nekko-agent", skill, expected, next)
            });
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_only_composer_fields_and_preserves_unrelated_local_data() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        settings.update(&json!({ "theme": "dark", "prompts": [] })).unwrap();
        let local = store(settings.clone(), dir.path().into(), None);
        let p = Item::Prompt { id: "local-first".into(), name: "Heading".into(), body: "Body".into() };
        let s = Item::Skill { name: "recipe".into(), template: "A recipe".into() };
        let other = json!({"target":"claude","skillId":"custom:recipe","path":"a path"});
        let market = json!({"target":"nekko-agent","skillId":"a-market-skill"});
        skills::edit_for_sync(dir.path(), |entries| {
            entries.extend([other.clone(), market.clone()]);
            true
        })
        .unwrap();
        for item in [&p, &s] {
            assert!(local.compare_set(&item.key(), None, Some(item)).unwrap());
            assert!(!local.compare_set(&item.key(), None, Some(item)).unwrap());
        }
        let own =
            local.snapshot().unwrap().into_values().filter(|v| !matches!(v, Item::Mode { .. })).collect::<Vec<_>>();
        assert_eq!(own, vec![p.clone(), s.clone()]);
        assert!(settings.update_checked(&json!({"prompts": []}), Some(&Vec::new())).is_err());
        assert_eq!(settings.get()["prompts"][0]["id"], "local-first");
        for item in [&p, &s] {
            assert!(local.compare_set(&item.key(), Some(item), None).unwrap());
        }
        assert_eq!(skills::sync_snapshot(dir.path()).unwrap(), vec![other, market]);
        assert_eq!(settings.get()["theme"], "dark");
        std::fs::write(dir.path().join("skills.json"), "broken").unwrap();
        assert!(local.snapshot().is_err());
    }

    #[test]
    fn saved_modes_sync_and_an_arriving_mode_keeps_the_starters() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        let local = store(settings.clone(), dir.path().into(), None);
        let starters = local.snapshot().unwrap().into_keys().filter(|k| k.starts_with("mode:")).count();
        assert_eq!(starters, starter_modes().len());
        let m = Item::Mode {
            id: "focus".into(),
            name: "Focus".into(),
            icon: "bolt".into(),
            options: json!({ "offline": true }),
        };
        assert!(local.compare_set(&m.key(), None, Some(&m)).unwrap());
        let modes = settings.get()["savedModes"].as_array().unwrap().clone();
        assert_eq!(modes.len(), starters + 1);
        assert_eq!(local.snapshot().unwrap().get("mode:focus"), Some(&m));
        let starter = local.snapshot().unwrap().remove("mode:cloud").unwrap();
        assert!(local.compare_set("mode:cloud", Some(&starter), None).unwrap());
        assert!(!local.snapshot().unwrap().contains_key("mode:cloud"));
        let bad = Item::Mode { id: "x".into(), name: "X".into(), icon: "Bolt!".into(), options: json!([]) };
        assert!(!local.compare_set(&bad.key(), None, Some(&bad)).unwrap());
    }

    #[test]
    fn todos_and_notes_sync_and_a_newer_local_edit_wins() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        let local = store(settings, dir.path().into(), None);
        let todo = Item::Todo { id: "t1".into(), text: "Call Sam".into(), done: false, created_at: 1, done_at: None };
        let note = Item::Note { id: "n1".into(), text: "Ideas".into(), created_at: 1, updated_at: 1 };
        for item in [&todo, &note] {
            assert!(local.compare_set(&item.key(), None, Some(item)).unwrap());
            assert_eq!(local.snapshot().unwrap().get(&item.key()), Some(item));
        }
        // Edited here since it was read: the arriving copy is refused.
        let mine =
            Item::Todo { id: "t1".into(), text: "Call Sam today".into(), done: false, created_at: 1, done_at: None };
        crate::notebook::edit(dir.path(), |b| b.put(mine.clone())).unwrap();
        let theirs = Item::Todo { id: "t1".into(), text: "Done".into(), done: true, created_at: 1, done_at: Some(2) };
        assert!(!local.compare_set("todo:t1", Some(&todo), Some(&theirs)).unwrap());
        assert_eq!(local.snapshot().unwrap().get("todo:t1"), Some(&mine));
        assert!(local.compare_set("todo:t1", Some(&mine), Some(&theirs)).unwrap());
        assert!(local.compare_set("note:n1", Some(&note), None).unwrap());
        assert!(!local.snapshot().unwrap().contains_key("note:n1"));
        // A record whose key and kind disagree never lands.
        assert!(!local.compare_set("note:t1", None, Some(&theirs)).unwrap());
    }

    #[test]
    fn workflow_round_trip_does_not_accept_unrelated_settings() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        let local = store(settings.clone(), dir.path().into(), None);
        let item = Item::Workflow { options: json!({"mode":"optimized","fit":false,"shortHistory":true}) };
        let bad = Item::Workflow { options: json!({"mode":"raw","workspaces":[]}) };
        assert!(!local.compare_set(WORKFLOW_KEY, None, Some(&bad)).unwrap());
        assert!(local.compare_set(WORKFLOW_KEY, None, Some(&item)).unwrap());
        assert_eq!(local.snapshot().unwrap().get(WORKFLOW_KEY), Some(&item));
        assert!(local.compare_set(WORKFLOW_KEY, Some(&item), None).unwrap());
        assert!(!local.snapshot().unwrap().contains_key(WORKFLOW_KEY));
    }

    #[test]
    fn the_starred_mode_syncs_and_never_overwrites_a_newer_local_star() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        let local = store(settings.clone(), dir.path().into(), None);
        assert!(!local.snapshot().unwrap().contains_key(DEFAULT_MODE_KEY));
        let everyday = Item::DefaultMode { id: "everyday".into() };
        assert!(local.compare_set(DEFAULT_MODE_KEY, None, Some(&everyday)).unwrap());
        assert_eq!(settings.get()["defaultSavedModeId"], "everyday");
        assert_eq!(local.snapshot().unwrap().get(DEFAULT_MODE_KEY), Some(&everyday));
        // Starred here since it was read: the arriving one is refused.
        settings.update(&json!({ "defaultSavedModeId": "fusion" })).unwrap();
        let other = Item::DefaultMode { id: "local".into() };
        assert!(!local.compare_set(DEFAULT_MODE_KEY, Some(&everyday), Some(&other)).unwrap());
        assert_eq!(settings.get()["defaultSavedModeId"], "fusion");
        // A cleared star on the other computer clears it here.
        let fusion = Item::DefaultMode { id: "fusion".into() };
        assert!(local.compare_set(DEFAULT_MODE_KEY, Some(&fusion), None).unwrap());
        assert!(settings.get()["defaultSavedModeId"].is_null());
        assert!(!local.snapshot().unwrap().contains_key(DEFAULT_MODE_KEY));
        let bad = Item::DefaultMode { id: "../x".into() };
        assert!(!local.compare_set(DEFAULT_MODE_KEY, None, Some(&bad)).unwrap());
    }
}
