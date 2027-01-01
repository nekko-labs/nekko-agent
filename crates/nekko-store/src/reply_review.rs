//! Profile-local read receipts, separate from transcript writes and chat ordering.
use crate::{SessionStore, write::write_atomic_bytes};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Reviews {
    start: u64,
    seen: HashMap<String, Value>,
}

fn eligible(row: &Value) -> bool {
    row.get("incognito") != Some(&Value::Bool(true))
        && row.get("archivedAt").is_none_or(Value::is_null)
        && row
            .get("latestReply")
            .is_some_and(|r| r.get("interrupted").is_none() && r["id"].is_string() && r["at"].is_number())
}

impl SessionStore {
    fn reviews(&self, update: impl FnOnce(&mut Reviews) -> bool) -> Result<bool, String> {
        let mut cache = self.reviews.lock().unwrap_or_else(|e| e.into_inner());
        let path = self.dir.with_file_name("reply-review.json");
        if cache.is_none() {
            *cache = Some(match std::fs::read(&path) {
                Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Reviews::default(),
                Err(e) => return Err(e.to_string()),
            });
        }
        let state = cache.as_mut().unwrap();
        if !update(state) {
            return Ok(false);
        }
        let bytes = serde_json::to_vec(state).map_err(|e| e.to_string())?;
        if let Err(e) = write_atomic_bytes(&path, &bytes) {
            *cache = None;
            return Err(e.to_string());
        }
        Ok(true)
    }

    /// Delete everything: what is in memory goes, and the file with the rest.
    pub fn forget_reviews(&self) {
        *self.reviews.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Only the local renderer supplies the old first-use date and exact seen stamps.
    pub fn annotate_reviews(&self, rows: &mut [Value], migration: &Value) {
        let _ = self.reviews(|state| {
            let mut dirty = false;
            if let Some(start) = migration.get("start").and_then(Value::as_u64).filter(|t| *t > 0)
                && (state.start == 0 || start < state.start)
            {
                state.start = start;
                dirty = true;
            }
            let seen = migration.get("seen").and_then(Value::as_object);
            for row in rows.iter_mut().filter(|r| eligible(r)) {
                let Some(id) = row["id"].as_str() else { continue };
                let reply = &row["latestReply"];
                let stamp = json!([reply["at"], reply["id"]]);
                if seen.and_then(|s| s.get(id)) == Some(&stamp) && !state.seen.contains_key(id) {
                    state.seen.insert(id.into(), stamp.clone());
                    dirty = true;
                }
                if state.start != 0 {
                    let pending =
                        reply["at"].as_u64().unwrap_or_default() >= state.start && state.seen.get(id) != Some(&stamp);
                    row["latestReply"]["needsReview"] = json!(pending);
                }
            }
            dirty
        });
    }

    pub fn review_reply(&self, id: &str, reply: &Value) -> Result<bool, String> {
        self.reviews(|state| {
            let Some(row) = self.summary(id).filter(eligible) else { return false };
            if row["latestReply"] != *reply {
                return false;
            }
            let stamp = json!([reply["at"], reply["id"]]);
            state.seen.insert(id.into(), stamp.clone()) != Some(stamp)
        })
    }
}
