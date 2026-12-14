//! Unsent composer state belongs to the chat host, not to its transcript or cloud record.
use std::io::{ErrorKind, Read};
use std::path::PathBuf;

use nekko_js::fs::{AtomicWrite, atomic_write};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{SessionStore, valid_id};

const TEXT_MAX: usize = 256 * 1024;
// Headroom below the 25 MiB HTTP limit and the sealed relay frame limit.
const MEDIA_MAX: usize = 16 * 1024 * 1024;
const ITEMS_MAX: usize = 16;
const HEADER_LEN: usize = 33; // random 128-bit revision as hex, then a newline
const FILE_MAX: usize = HEADER_LEN + 6 * TEXT_MAX + MEDIA_MAX + 256;
const READ_ERROR: &str = "Could not read the composer draft.";
const WRITE_ERROR: &str = "Could not save the composer draft.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft<'a> {
    text: &'a str,
    images: Vec<&'a str>,
    videos: Vec<&'a str>,
}

fn media_url(url: &str, video: bool) -> bool {
    let Some((mime, data)) = url.strip_prefix("data:").and_then(|url| url.split_once(";base64,")) else {
        return false;
    };
    let allowed = if video {
        matches!(
            mime,
            "video/mp4" | "video/webm" | "video/quicktime" | "video/x-m4v" | "video/mpeg" | "video/ogg" | "video/3gpp"
        )
    } else {
        matches!(
            mime,
            "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "image/avif"
                | "image/bmp"
                | "image/heic"
                | "image/heif"
                | "image/tiff"
                | "image/x-icon"
                | "image/vnd.microsoft.icon"
        )
    };
    let unpadded = data.trim_end_matches('=');
    allowed
        && !unpadded.is_empty()
        && data.len() % 4 == 0
        && data.len() - unpadded.len() <= 2
        && unpadded.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

// Validate before writing any bytes. Empty input is a clear, but whitespace
// is preserved when the caller supplies it as text.
fn has_content(value: &Value) -> Result<bool, String> {
    if value.is_null() {
        return Ok(false);
    }
    let draft = Draft::deserialize(value).map_err(|_| "Invalid composer draft.")?;
    if draft.text.len() > TEXT_MAX
        || draft.images.len() + draft.videos.len() > ITEMS_MAX
        || draft.images.iter().chain(&draft.videos).map(|s| s.len()).sum::<usize>() > MEDIA_MAX
    {
        return Err("Composer draft exceeds the size limit.".into());
    }
    if !draft.images.iter().all(|s| media_url(s, false)) || !draft.videos.iter().all(|s| media_url(s, true)) {
        return Err("Composer media must be a supported base64 image or video data URL.".into());
    }
    Ok(!draft.text.is_empty() || !draft.images.is_empty() || !draft.videos.is_empty())
}

fn next_revision() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| WRITE_ERROR)?;
    Ok(random.iter().map(|b| format!("{b:02x}")).collect())
}

fn revision_valid(s: &str) -> bool {
    s.len() == HEADER_LEN - 1 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn private(chat: &Value) -> bool {
    ["incognito", "syncOff"].iter().any(|k| nekko_js::truthy(chat.get(k)))
        || chat.pointer("/home/deviceId").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
}

impl SessionStore {
    fn composer_path(&self, id: &str) -> PathBuf {
        self.dir().join("composer-drafts").join(format!("{id}.draft"))
    }

    fn check_composer_session(&self, id: &str) -> Result<(), String> {
        let chat = self
            .meta_raw(id)
            .filter(|m| m.get("id").and_then(Value::as_str) == Some(id))
            .ok_or("Session not found.")?;
        if ["incognito", "syncOff"].iter().any(|k| nekko_js::truthy(chat.get(k)))
            || chat.get("home").and_then(|h| h.get("deviceId")).and_then(Value::as_str).is_some_and(|s| !s.is_empty())
        {
            return Err("composer-draft-private: Draft sync is unavailable for this chat on this computer.".into());
        }
        Ok(())
    }

    // Reads only the fixed header for CAS; the old media never needs to be loaded.
    fn open_composer_draft(&self, id: &str) -> Result<Option<(String, std::fs::File)>, String> {
        let mut file = match std::fs::File::open(self.composer_path(id)) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(READ_ERROR.into()),
        };
        let mut header = [0; HEADER_LEN];
        file.read_exact(&mut header).map_err(|_| READ_ERROR)?;
        let revision = std::str::from_utf8(&header[..HEADER_LEN - 1]).map_err(|_| READ_ERROR)?;
        if header[HEADER_LEN - 1] != b'\n' || !revision_valid(revision) {
            return Err(READ_ERROR.into());
        }
        Ok(Some((revision.to_string(), file)))
    }

    pub fn composer_draft(&self, id: &str) -> Result<Value, String> {
        if !valid_id(id) {
            return Err("Invalid chat id.".into());
        }
        self.with_chat(id, || {
            self.check_composer_session(id)?;
            let Some((revision, file)) = self.open_composer_draft(id)? else {
                return Ok(json!({ "revision": "", "draft": null }));
            };
            let mut bytes = Vec::new();
            file.take((FILE_MAX - HEADER_LEN + 1) as u64).read_to_end(&mut bytes).map_err(|_| READ_ERROR)?;
            if bytes.len() > FILE_MAX - HEADER_LEN {
                return Err(READ_ERROR.into());
            }
            let draft = if bytes.is_empty() {
                Value::Null
            } else {
                let v = serde_json::from_slice(&bytes).map_err(|_| READ_ERROR)?;
                if !has_content(&v).map_err(|_| READ_ERROR)? {
                    return Err(READ_ERROR.into());
                }
                v
            };
            Ok(json!({ "revision": revision, "draft": draft }))
        })
    }

    /// The reply carries only the new revision. A clear retains that revision
    /// (not the old payload), so an older writer cannot resurrect the draft.
    pub fn set_composer_draft(&self, id: &str, expected: &str, draft: &Value) -> Result<String, String> {
        if !valid_id(id) || !(expected.is_empty() || revision_valid(expected)) {
            return Err("Invalid chat id or composer draft revision.".into());
        }
        let nonempty = has_content(draft)?;
        self.with_chat(id, || {
            self.check_composer_session(id)?;
            let current = self.open_composer_draft(id)?.map(|(revision, _)| revision).unwrap_or_default();
            if current != expected {
                return Err("composer-draft-conflict: The composer draft changed on its host.".into());
            }
            let revision = next_revision()?;
            let mut bytes = revision.as_bytes().to_vec();
            bytes.push(b'\n');
            if nonempty {
                serde_json::to_writer(&mut bytes, draft).map_err(|_| WRITE_ERROR)?;
            }
            atomic_write(&self.composer_path(id), &bytes, AtomicWrite::PRIVATE).map_err(|_| WRITE_ERROR)?;
            Ok(revision)
        })
    }

    /// Inspect only the sidecar's length: a cleared draft contains just the
    /// fixed-size revision header. No chat list reads or forwards the payload.
    pub fn has_composer_draft(&self, id: &str) -> bool {
        valid_id(id)
            && match std::fs::symlink_metadata(self.composer_path(id)) {
                Ok(meta) => !meta.is_file() || meta.len() != HEADER_LEN as u64,
                Err(e) => e.kind() != ErrorKind::NotFound,
            }
    }

    /// Opting out removes payload bytes but must not make an old revision valid again.
    pub(crate) fn discard_composer_payload(&self, id: &str) -> Result<(), String> {
        if self.has_composer_draft(id) {
            let header = format!("{}\n", next_revision()?);
            atomic_write(&self.composer_path(id), header.as_bytes(), AtomicWrite::PRIVATE).map_err(|_| WRITE_ERROR)?;
        }
        Ok(())
    }

    pub(crate) fn remove_composer_draft(&self, id: &str) -> Result<(), String> {
        match std::fs::remove_file(self.composer_path(id)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not remove the composer draft.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed(store: &SessionStore, id: &str) {
        store.put_synced(&json!({ "id": id, "messages": [], "updatedAt": 1 })).unwrap();
    }

    fn draft() -> Value {
        json!({ "text": "unsent draft", "images": ["data:image/jpeg;base64,AAAA"], "videos": ["data:video/mp4;base64,Ag=="] })
    }

    #[test]
    fn composer_draft_cas_survives_restart_and_clear_without_resurrection() {
        let root = std::env::temp_dir().join(format!("nekko-draft-cas-{}", std::process::id()));
        let store = SessionStore::new(&root);
        seed(&store, "s_draft");
        assert_eq!(store.composer_draft("s_draft").unwrap(), json!({ "revision": "", "draft": null }));
        let writes = std::thread::scope(|scope| {
            let a = scope.spawn(|| store.set_composer_draft("s_draft", "", &draft()));
            let b = scope.spawn(|| store.set_composer_draft("s_draft", "", &draft()));
            [a.join().unwrap(), b.join().unwrap()]
        });
        let revision = writes.iter().find_map(|r| r.as_ref().ok()).unwrap();
        assert!(writes.iter().any(|r| r.as_ref().is_err_and(|e| e.starts_with("composer-draft-conflict:"))));
        drop(store);
        let store = SessionStore::new(&root);
        assert_eq!(store.composer_draft("s_draft").unwrap(), json!({ "revision": revision, "draft": draft() }));
        assert_eq!(store.get("s_draft").unwrap(), json!({ "id": "s_draft", "messages": [], "updatedAt": 1 }));
        assert!(store.has_composer_draft("s_draft"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(store.composer_path("s_draft")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let cleared = store.set_composer_draft("s_draft", revision, &Value::Null).unwrap();
        assert!(!store.has_composer_draft("s_draft"));
        let store = SessionStore::new(&root);
        assert_eq!(store.composer_draft("s_draft").unwrap(), json!({ "revision": cleared, "draft": null }));
        for stale in [revision.as_str(), ""] {
            assert!(
                store
                    .set_composer_draft("s_draft", stale, &draft())
                    .unwrap_err()
                    .starts_with("composer-draft-conflict:")
            );
        }
        store.delete("s_draft").unwrap();
        assert!(!store.composer_path("s_draft").exists());
        assert!(store.composer_draft("s_draft").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn composer_draft_rejects_paths_excess_media_and_private_sessions() {
        let root = std::env::temp_dir().join(format!("nekko-draft-privacy-{}", std::process::id()));
        let store = SessionStore::new(&root);
        seed(&store, "s_draft");
        for bad in [
            json!({ "text": "x", "paths": ["/tmp/example"], "images": [], "videos": [] }),
            json!({ "text": "x", "images": ["file:///tmp/example"], "videos": [] }),
            json!({ "text": "x", "images": ["https://example.com/a.png"], "videos": [] }),
            json!({ "text": "x", "images": ["data:image/svg+xml;base64,AAAA"], "videos": [] }),
            json!({ "text": "x", "images": [], "videos": ["data:image/jpeg;base64,AAAA"] }),
            json!({ "text": "x", "images": vec!["data:image/png;base64,AAAA"; ITEMS_MAX + 1], "videos": [] }),
            json!({ "text": "a".repeat(TEXT_MAX + 1), "images": [], "videos": [] }),
            json!({ "text": "x", "images": [], "videos": [format!("data:video/mp4;base64,{}", "A".repeat(MEDIA_MAX))] }),
        ] {
            assert!(store.set_composer_draft("s_draft", "", &bad).is_err());
            assert!(!store.composer_path("s_draft").exists());
        }
        assert!(store.set_composer_draft("../s_draft", "", &draft()).is_err());
        assert!(store.set_composer_draft("missing", "", &draft()).is_err());
        for flag in ["incognito", "syncOff"] {
            let current = store.composer_draft("s_draft").unwrap();
            let revision =
                store.set_composer_draft("s_draft", current["revision"].as_str().unwrap(), &draft()).unwrap();
            store.set_options("s_draft", &json!({ (flag): true })).unwrap();
            assert!(store.composer_draft("s_draft").unwrap_err().starts_with("composer-draft-private:"));
            assert!(store.set_composer_draft("s_draft", &revision, &draft()).is_err());
            assert!(!store.has_composer_draft("s_draft"));
            store.set_options("s_draft", &json!({ (flag): false })).unwrap();
            assert!(store.composer_draft("s_draft").unwrap()["draft"].is_null());
            assert!(store.set_composer_draft("s_draft", &revision, &draft()).is_err());
        }
        store.put_synced(&json!({ "id": "s_copy", "messages": [], "home": { "deviceId": "elsewhere" } })).unwrap();
        assert!(store.composer_draft("s_copy").unwrap_err().starts_with("composer-draft-private:"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
