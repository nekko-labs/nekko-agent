//! Opt-in sync for what the composer can save for reuse (prompts, personal skills, saved modes and which mode
//! is starred for new chats) and Next up's own to-dos and notes. No paths,
//! installation metadata, or unrelated settings are accepted from the wire.

use super::{Cloud, e, lock, push_batches, records};
use nekko_sync::{Keyring, object_id, seal_record};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, sync::Arc};

pub const COLLECTION: &str = "reusable";
const MAX_BYTES: usize = 1 << 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Item {
    Prompt {
        id: String,
        name: String,
        body: String,
    },
    Skill {
        name: String,
        template: String,
    },
    /// A saved mode: only a bundle of per-chat settings, applied by the app as if flipped by hand.
    Mode {
        id: String,
        name: String,
        icon: String,
        options: serde_json::Value,
    },
    /// The saved mode new chats start in (the starred one). No record, or a deleted one, means none is starred.
    /// Computers from before this kind refuse it as an unknown record and keep their own.
    DefaultMode {
        id: String,
    },
    /// A to-do from Next up's own list (#5366). Times are ms since 1970.
    /// Computers from before this kind refuse it as an unknown record and keep their own.
    Todo {
        id: String,
        text: String,
        done: bool,
        #[serde(rename = "createdAt")]
        created_at: u64,
        #[serde(rename = "doneAt", default, skip_serializing_if = "Option::is_none")]
        done_at: Option<u64>,
    },
    /// A note from Next up's own notes (#5366).
    Note {
        id: String,
        text: String,
        #[serde(rename = "createdAt")]
        created_at: u64,
        #[serde(rename = "updatedAt")]
        updated_at: u64,
    },
    /// The authoritative Next up rows, with order and scheduling fields.
    TodoRow {
        id: String,
        position: usize,
        data: serde_json::Value,
    },
    NoteRow {
        id: String,
        position: usize,
        data: serde_json::Value,
    },
    Workflow {
        options: serde_json::Value,
    },
}

/// The longest to-do and note Next up keeps, in bytes.
pub const TODO_MAX: usize = 2_000;
pub const NOTE_MAX: usize = 20_000;

/// The one key the starred mode syncs under.
pub const WORKFLOW_KEY: &str = "default:workflow";
pub const DEFAULT_MODE_KEY: &str = "default:mode";

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

impl Item {
    pub fn key(&self) -> String {
        match self {
            Self::Prompt { id, .. } => format!("prompt:{id}"),
            Self::Skill { name, .. } => format!("skill:{name}"),
            Self::Mode { id, .. } => format!("mode:{id}"),
            Self::DefaultMode { .. } => DEFAULT_MODE_KEY.into(),
            Self::Todo { id, .. } | Self::TodoRow { id, .. } => format!("todo:{id}"),
            Self::Note { id, .. } | Self::NoteRow { id, .. } => format!("note:{id}"),
            Self::Workflow { .. } => WORKFLOW_KEY.into(),
        }
    }

    pub fn valid(&self) -> bool {
        match self {
            Self::Prompt { id, name, body } => {
                valid_id(id) && !name.trim().is_empty() && name.len() <= 256 && !body.trim().is_empty()
            }
            Self::Skill { name, template } => {
                name.len() <= 64
                    && name.split('-').all(|part| {
                        !part.is_empty() && part.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                    })
                    && !template.trim().is_empty()
            }
            Self::Mode { id, name, icon, options } => {
                valid_id(id)
                    && !name.trim().is_empty()
                    && name.len() <= 256
                    && !icon.is_empty()
                    && icon.len() <= 32
                    && icon.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
                    && options.is_object()
            }
            Self::DefaultMode { id } => valid_id(id),
            Self::Todo { id, text, .. } => valid_id(id) && !text.trim().is_empty() && text.len() <= TODO_MAX,
            Self::Note { id, text, .. } => valid_id(id) && !text.trim().is_empty() && text.len() <= NOTE_MAX,
            Self::TodoRow { id, data, .. } | Self::NoteRow { id, data, .. } => {
                let todo = matches!(self, Self::TodoRow { .. });
                let fields: &[&str] = if todo {
                    &[
                        "id",
                        "text",
                        "done",
                        "createdAt",
                        "doneAt",
                        "parentId",
                        "due",
                        "remindAt",
                        "repeat",
                        "lastDoneAt",
                    ]
                } else {
                    &["id", "text", "createdAt", "updatedAt"]
                };
                valid_id(id)
                    && data["id"] == *id
                    && data.as_object().is_some_and(|m| m.keys().all(|k| fields.contains(&k.as_str())))
                    && data["text"].as_str().is_some_and(|t| {
                        !t.trim().is_empty() && t.chars().count() <= if todo { TODO_MAX } else { NOTE_MAX }
                    })
            }
            Self::Workflow { options } => options.as_object().is_some_and(|map| {
                map.iter().all(|(key, v)| match key.as_str() {
                    "mode" => v.as_str().is_some_and(|m| {
                        matches!(m, "raw" | "optimized")
                            || m.strip_prefix("plugin ")
                                .and_then(|s| s.split_once(':'))
                                .is_some_and(|(p, r)| valid_id(p) && valid_id(r))
                    }),
                    "retry" | "fit" | "shortHistory" => v.is_boolean(),
                    _ => false,
                })
            }),
        }
    }
}

pub trait Store: Send + Sync {
    fn snapshot(&self) -> Result<BTreeMap<String, Item>, String>;
    /// False when the entry changed since it was read or a local-only item owns this id.
    fn compare_set(&self, id: &str, expected: Option<&Item>, next: Option<&Item>) -> Result<bool, String>;
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Synced {
    /// Digest of the last cloud value (or None for a deletion), never the body.
    digest: Option<String>,
    key_id: u32,
    #[serde(default)]
    blocked: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    item: Option<Item>,
}

fn digest(item: Option<&Item>) -> Option<String> {
    item.and_then(|v| serde_json::to_vec(v).ok()).map(|b| records::digest(&b))
}

impl Cloud {
    pub fn attach_reusable(&self, store: Arc<dyn Store>) {
        let _ = self.reusable.set(store);
    }

    pub(crate) fn apply_reusable(
        &self,
        keyring: &Keyring,
        oid: &str,
        rev: u64,
        kid: u32,
        plain: &[u8],
    ) -> Result<(), String> {
        let Some(store) = self.reusable.get() else { return Ok(()) };
        if plain.len() > MAX_BYTES {
            return Ok(());
        }
        let Ok(Record { id, item }) = serde_json::from_slice::<Record>(plain) else { return Ok(()) };
        if id.len() > 135
            || !(["prompt:", "skill:", "mode:", "todo:", "note:"].iter().any(|p| id.starts_with(p))
                || id == DEFAULT_MODE_KEY
                || id == WORKFLOW_KEY)
            || object_id(keyring, COLLECTION, &id).as_deref() != Ok(oid)
            || item.as_ref().is_some_and(|v| !v.valid() || v.key() != id)
        {
            return Ok(());
        }
        let prior = lock(&self.state).reusable.get(&id).cloned();
        let current = store.snapshot()?.remove(&id);
        let current_digest = digest(current.as_ref());
        let remote_digest = digest(item.as_ref());
        // Never discard an unsent edit, deletion or pre-existing entry. An unmodified
        // entry adopts the cloud revision. A same-value revision only updates metadata.
        let clean = prior.as_ref().map_or(current.is_none(), |p| p.digest == current_digest);
        // A competing preset cannot be dropped when our unsent version goes up.
        // A stable copy key also makes replay after interruption idempotent.
        if !clean
            && current_digest != remote_digest
            && prior.as_ref().is_none_or(|p| p.digest != remote_digest)
            && let Some(Item::Mode { name, icon, options, .. }) = item.as_ref()
            && let Some(hash) = remote_digest.as_ref()
        {
            let copy = Item::Mode {
                id: format!("conflict-{hash}"),
                name: format!("{} (conflict)", name.chars().take(60).collect::<String>()),
                icon: icon.clone(),
                options: options.clone(),
            };
            if store.compare_set(&copy.key(), None, Some(&copy))? {
                lock(&self.live).reusable_version += 1;
            } else if store.snapshot()?.get(&copy.key()) != Some(&copy) {
                return Err("A saved configuration conflict could not be preserved.".into());
            }
        }
        let mut blocked = false;
        if clean && current_digest != remote_digest {
            if store.compare_set(&id, current.as_ref(), item.as_ref())? {
                let mut live = lock(&self.live);
                live.reusable_version += 1;
                live.pulled += 1;
            } else if store.snapshot()?.remove(&id) == current {
                // A local-only item can occupy this id. Never echo its absence as a deletion.
                blocked = true;
            }
        }
        self.edit(|s| {
            s.reusable.insert(id, Synced { digest: remote_digest, key_id: kid, blocked });
            s.revisions.insert(oid.into(), rev);
        })
    }

    pub(crate) async fn push_reusable(&self, token: &str) -> Result<bool, String> {
        let Some(store) = self.reusable.get() else { return Ok(false) };
        let prior = {
            let s = lock(&self.state);
            if s.skips_collection(COLLECTION) {
                return Ok(false);
            }
            s.reusable.clone()
        };
        let snapshot = store.snapshot()?;
        let account = self.account_id()?;
        let kid = self.key_id();
        let ring = self.keyring(kid).ok_or("This device has no sync keys.")?;
        let mut queue = Vec::new();
        for id in snapshot.keys().chain(prior.keys().filter(|id| !snapshot.contains_key(*id))) {
            let item = snapshot.get(id);
            if item.is_some_and(|i| !i.valid() || i.key() != *id) {
                continue;
            }
            let digest = digest(item);
            if prior.get(id).is_some_and(|v| (v.blocked && item.is_none()) || (v.digest == digest && v.key_id == kid)) {
                continue;
            }
            let plain =
                serde_json::to_vec(&Record { id: id.clone(), item: item.cloned() }).map_err(|err| err.to_string())?;
            if plain.len() > MAX_BYTES {
                continue;
            }
            let oid = object_id(&ring, COLLECTION, id).map_err(|err| err.to_string())?;
            let seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
            queue.push((id, oid, seen, plain, Synced { digest, key_id: kid, blocked: false }));
        }
        let sizes = queue.iter().map(|(_, _, _, plain, _)| plain.len()).collect::<Vec<_>>();
        let mut again = false;
        for range in push_batches(&sizes) {
            if lock(&self.state).skips_collection(COLLECTION) {
                break;
            }
            let batch = &queue[range];
            let mut objects = Vec::new();
            for (_, oid, seen, plain, _) in batch {
                let revision = seen + 1;
                let blob = seal_record(&ring, &account, kid, COLLECTION, oid, revision, plain)
                    .map_err(|err| err.to_string())?;
                objects.push(json!({"collection": COLLECTION, "objectId": oid, "revision": revision, "keyId": kid, "blob": blob}));
            }
            let result = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({"objects": objects})))
                .await
                .map_err(e)?;
            let results = result["results"].as_array().ok_or("Nekko Cloud did not confirm reusable sync.")?;
            if results.len() != batch.len() {
                return Err("Nekko Cloud did not confirm reusable sync.".into());
            }
            for ((id, oid, seen, _, synced), reply) in batch.iter().zip(results) {
                match reply["status"].as_str() {
                    Some("ok") => {
                        lock(&self.live).pushed += 1;
                        self.edit(|s| {
                            s.revisions.insert(oid.clone(), seen + 1);
                            s.reusable.insert((*id).clone(), synced.clone());
                        })?;
                    }
                    Some("conflict") if reply["revision"].as_u64().unwrap_or(0) >= *seen => again = true,
                    Some("stale-key") => again = true,
                    _ => return Err("Nekko Cloud did not accept a saved prompt, skill or mode.".into()),
                }
            }
        }
        Ok(again)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn todos_and_notes_keep_their_wire_names_and_limits() {
        let todo: Item = serde_json::from_value(
            json!({"kind": "todo", "id": "a1", "text": "Call Sam", "done": true, "createdAt": 1, "doneAt": 2}),
        )
        .unwrap();
        assert_eq!(todo.key(), "todo:a1");
        assert!(todo.valid());
        let open = Item::Todo { id: "b".into(), text: "x".into(), done: false, created_at: 3, done_at: None };
        assert_eq!(
            serde_json::to_value(&open).unwrap(),
            json!({"kind": "todo", "id": "b", "text": "x", "done": false, "createdAt": 3})
        );
        let note = Item::Note { id: "n".into(), text: "y".repeat(NOTE_MAX + 1), created_at: 1, updated_at: 1 };
        assert_eq!(note.key(), "note:n");
        assert!(!note.valid());
        let blank = Item::Todo { id: "c".into(), text: "  ".into(), done: false, created_at: 0, done_at: None };
        assert!(!blank.valid());
        assert!(
            serde_json::from_value::<Item>(
                json!({"kind": "todo", "id": "a", "text": "x", "done": false, "createdAt": 1, "path": "/etc"})
            )
            .is_err()
        );
    }
}
