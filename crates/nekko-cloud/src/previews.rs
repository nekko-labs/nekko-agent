//! On-demand Library stills. The cursor carries only a hint. Authenticate the
//! bytes against the exact file and preview revisions before returning pixels.
use super::*;
use std::fs;

pub(super) const COLLECTION: &str = "library-preview";
const BATCH: usize = 32;
const MAX_URL: usize = 12_000;
const CACHE_LIMIT: usize = 500;

fn still(url: &str) -> bool {
    url.len() <= MAX_URL && url.starts_with("data:image/webp;base64,") && !library::bounded_thumb(url).is_empty()
}

// Cache only ciphertext. A new epoch, file revision or preview revision is a
// miss. The folder is inside the copies removed on account reset.
fn trim(dir: &std::path::Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<_> =
        entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    let remove = files.len().saturating_sub(CACHE_LIMIT);
    if remove > 0 {
        files.sort_unstable();
        for (_, path) in files.into_iter().take(remove) {
            let _ = fs::remove_file(path);
        }
    }
}

impl Cloud {
    pub(super) fn note_preview(&self, o: &Value) -> Result<(), String> {
        let (Some(id), Some(rev)) = (o["objectId"].as_str(), o["revision"].as_u64()) else { return Ok(()) };
        if rev == 0 || o["keyId"] != self.key_id() || !self.library_available() {
            return Ok(());
        }
        self.edit(|s| {
            if s.revisions.contains_key(id) && s.kind_on("library") {
                let seen = s.preview_revisions.entry(id.to_owned()).or_default();
                *seen = (*seen).max(rev);
            }
        })
    }

    pub(super) async fn push_previews(
        &self,
        token: &str,
        st: &State,
        skipped: &BTreeMap<String, &'static str>,
    ) -> Result<bool, String> {
        let account = self.account_id()?;
        let kid = self.key_id();
        let keys = self.keyring(kid).ok_or("No sync keys")?;
        let device = st.device_id.as_deref().unwrap_or_default();
        let mut work = Vec::new();
        for (path, file) in &st.library_files {
            if skipped.contains_key(path) || !still(&file.thumbnail_data) {
                continue;
            }
            let digest = records::digest(file.thumbnail_data.as_bytes());
            let state = lock(&self.state);
            let Some(saved) = state.library.get(path) else { continue };
            if saved.deleted || saved.key_id != kid || saved.thumbnail_digest == digest {
                continue;
            }
            let id = object_id(&keys, LIBRARY, &library::local_id(device, path)).map_err(|e| e.to_string())?;
            let Some(&parent) = state.revisions.get(&id) else { continue };
            let revision = state.preview_revisions.get(&id).copied().unwrap_or_default().saturating_add(1);
            work.push((file, digest, id, parent, revision));
        }
        let mut again = false;
        for batch in work.chunks(BATCH) {
            if !self.ready()
                || !lock(&self.state).kind_on("library")
                || self.account_id()? != account
                || self.key_id() != kid
            {
                break;
            }
            let mut objects = Vec::new();
            for (file, _, id, parent, revision) in batch {
                let plain = serde_json::to_vec(&json!({"v":1,"fileRevision":parent,"thumb":file.thumbnail_data}))
                    .map_err(|e| e.to_string())?;
                let blob =
                    seal_record(&keys, &account, kid, COLLECTION, id, *revision, &plain).map_err(|e| e.to_string())?;
                objects.push(json!({"collection":COLLECTION,"objectId":id,"fileRevision":parent,"revision":revision,"keyId":kid,"blob":blob}));
            }
            let reply = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({"objects":objects})))
                .await
                .map_err(e)?;
            let results = reply["results"].as_array().ok_or("Bad preview response")?;
            let mut sent = 0;
            self.edit(|s| {
                for ((file, digest, id, parent, rev), result) in batch.iter().zip(results) {
                    if result["status"] != "ok" || result["objectId"] != *id || result["revision"] != *rev {
                        again = true;
                        continue;
                    }
                    if s.revisions.get(id) == Some(parent)
                        && let Some(saved) = s.library.get_mut(&file.path)
                    {
                        saved.thumbnail_digest.clone_from(digest);
                        s.preview_revisions.insert(id.clone(), *rev);
                        sent += 1;
                    }
                }
            })?;
            lock(&self.live).pushed += sent;
        }
        Ok(again)
    }

    pub(super) async fn read_previews(&self, requests: &Value) -> Result<Value, String> {
        let requests = requests.as_array().filter(|a| a.len() <= BATCH).ok_or("Invalid preview batch")?;
        if !self.library_available() || !self.ready() || !lock(&self.state).kind_on("library") {
            return Ok(json!({}));
        }
        let account = self.account_id()?;
        let kid = self.key_id();
        let keys = self.keyring(kid).ok_or("No sync keys")?;
        let dir = self.library_dir().join(".previews");
        let mut output = serde_json::Map::new();
        let mut missing = BTreeMap::new();
        let current = |id: &str, parent: u64, rev: u64| {
            let s = lock(&self.state);
            s.enabled
                && s.kind_on("library")
                && s.library_remote.contains_key(id)
                && s.revisions.get(id) == Some(&parent)
                && s.preview_revisions.get(id) == Some(&rev)
        };
        let open = |id: &str, parent: u64, rev: u64, blob: &str| -> Option<String> {
            if blob.len() > 22_000 {
                return None;
            }
            let raw = open_record(&keys, &account, kid, COLLECTION, id, rev, blob).ok()?;
            let value: Value = serde_json::from_slice(&raw).ok()?;
            let url = value["thumb"].as_str()?;
            (value["v"] == 1 && value["fileRevision"] == parent && still(url)).then(|| url.to_owned())
        };
        for item in requests {
            let (Some(id), Some(parent), Some(rev)) =
                (item["id"].as_str(), item["fileRevision"].as_u64(), item["previewRevision"].as_u64())
            else {
                continue;
            };
            if !current(id, parent, rev) {
                continue;
            }
            let path = dir.join(records::digest(format!("{account}:{kid}:{id}:{parent}:{rev}").as_bytes()));
            if let Ok(blob) = fs::read_to_string(&path)
                && let Some(url) = open(id, parent, rev, &blob)
            {
                output.insert(id.to_owned(), Value::String(url));
                let _ = fs::File::options()
                    .write(true)
                    .open(path)
                    .and_then(|f| f.set_modified(std::time::SystemTime::now()));
            } else {
                missing.insert(id, (parent, rev, path));
            }
        }
        if !missing.is_empty() {
            let ids = missing.keys().collect::<Vec<_>>();
            let reply = self
                .api
                .send(&self.token()?, reqwest::Method::POST, "/v1/sync/previews", Some(json!({"objectIds":ids})))
                .await;
            if self.account_id()? != account
                || self.key_id() != kid
                || !self.ready()
                || !self.library_available()
                || !lock(&self.state).kind_on("library")
            {
                return Ok(json!({}));
            }
            if let Ok(page) = reply
                && let Some(rows) = page["objects"].as_array()
            {
                for row in rows.iter().take(BATCH) {
                    let (Some(id), Some(blob)) = (row["objectId"].as_str(), row["blob"].as_str()) else { continue };
                    let Some((parent, rev, path)) = missing.remove(id) else { continue };
                    if row["collection"] != COLLECTION
                        || row["keyId"] != kid
                        || row["revision"] != rev
                        || !current(id, parent, rev)
                    {
                        continue;
                    }
                    if let Some(url) = open(id, parent, rev, blob) {
                        output.insert(id.to_owned(), Value::String(url));
                        let opts = nekko_js::fs::AtomicWrite {
                            mode: nekko_js::fs::Mode::Private,
                            create_dir: true,
                            ..Default::default()
                        };
                        let _ = nekko_js::fs::atomic_write(&path, blob.as_bytes(), opts);
                    }
                }
                trim(&dir);
            }
        }
        Ok(Value::Object(output))
    }
}
