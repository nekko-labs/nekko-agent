//! Map the two composer saves to sync records. This adapter never follows a
//! skill path or changes connector, account, or installation settings.

use nekko_cloud::reusable::{Item, Store};
use nekko_settings::SettingsStore;
use nekko_workspace::skills;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

struct Local {
    settings: Arc<SettingsStore>,
    dir: PathBuf,
}

pub fn store(settings: Arc<SettingsStore>, dir: PathBuf) -> Arc<dyn Store> {
    Arc::new(Local { settings, dir })
}

fn prompt(v: &Value) -> Option<Item> {
    let item = Item::Prompt {
        id: v["id"].as_str()?.into(),
        name: v["name"].as_str()?.into(),
        body: v["body"].as_str()?.into(),
    };
    item.valid().then_some(item)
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
        Ok(prompts
            .iter()
            .filter_map(prompt)
            .chain(skills::sync_snapshot(&self.dir)?.iter().filter_map(skill))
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
        let local = store(settings.clone(), dir.path().into());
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
        assert_eq!(local.snapshot().unwrap().into_values().collect::<Vec<_>>(), vec![p.clone(), s.clone()]);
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
}
