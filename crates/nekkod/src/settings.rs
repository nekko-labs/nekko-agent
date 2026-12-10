//! `settings.json`: the daemon is its single writer (`nekko-settings`).
//!
//! settings.json is per profile. The UI's `settings:get/update/reset` are
//! served here from the active profile's. A service acting on a chat's behalf
//! reads that chat's profile's with [`of_chat`] (or [`current_for`] when it
//! holds the profile); what the user asks of the app itself reads the active
//! profile's with [`current`] and writes with [`update`].

use crate::profiles::{MachineDir, ProfileScope};
use crate::routes::Ctx;
use nekko_settings::SettingsStore;
use serde_json::{Value, json};
use std::sync::Arc;

/// The channels served here.
pub const CHANNELS: &[&str] = &["settings:get", "settings:update", "settings:reset", "fonts:list"];

/// The settings store, and the hub a change is announced on.
pub struct Settings {
    pub store: Arc<SettingsStore>,
    /// The data directory; its `fonts` folder holds the user's own fonts.
    dir: std::path::PathBuf,
    hub: crate::hub::Hub,
}

impl Settings {
    /// The flat layout's settings in `dir` (tests).
    #[cfg(test)]
    pub fn new(dir: std::path::PathBuf, hub: crate::hub::Hub) -> Arc<Self> {
        Self::open(&MachineDir::new(&dir), &ProfileScope::flat(&dir), hub)
    }

    /// `scope`'s settings over this computer's: `<data>/settings.json` holds
    /// the machine keys (`nekko_settings::MACHINE_KEYS`) and their secrets
    /// under their own names, the profile's `settings.json` every other key
    /// and its secrets in the profile's vault namespace (keys.rs). In the flat
    /// layout both are the one file, as before profiles.
    pub fn open(machine: &MachineDir, scope: &ProfileScope, hub: crate::hub::Hub) -> Arc<Self> {
        let store = SettingsStore::split(
            machine.dir(),
            crate::keys::machine_keystore(machine, "settings"),
            scope.dir(),
            crate::keys::profile_keystore(machine, scope, "settings"),
        );
        Arc::new(Settings { store: Arc::new(store), dir: scope.dir().to_path_buf(), hub })
    }

    fn changed(&self, settings: &Value, patch: &Value) {
        // A paired phone mirrors the desktop's look; it hears the public part only.
        if touches_appearance(patch) {
            self.hub.publish(APPEARANCE_UPDATED, appearance_of(settings), false);
        }
    }
}

/// The event a paired phone follows the desktop's theme by (`IpcEvents.appearanceUpdated`).
pub const APPEARANCE_UPDATED: &str = "appearance:updated";

const APPEARANCE_KEYS: [&str; 4] = ["theme", "themePreset", "accent", "accent2"];

/// Whether a settings patch can change [`appearance_of`] (a reset is `null`).
pub fn touches_appearance(patch: &Value) -> bool {
    match patch {
        Value::Null => true,
        Value::Object(o) => APPEARANCE_KEYS.iter().any(|k| o.contains_key(*k)),
        _ => false,
    }
}

/// The public look of the settings, field by field (`appearanceOf` in
/// packages/shared/src/themes.ts): nothing else in the settings reaches the
/// relay. The mode, anything unknown reading as `system`; a preset id shaped
/// like one; the accents as lowercase 6-digit hex.
pub fn appearance_of(settings: &Value) -> Value {
    let str_of = |k: &str| settings.get(k).and_then(Value::as_str);
    let theme = str_of("theme").filter(|t| matches!(*t, "light" | "dark")).unwrap_or("system");
    let mut out = serde_json::Map::new();
    out.insert("theme".into(), json!(theme));
    if let Some(p) = str_of("themePreset")
        && (1..=32).contains(&p.len())
        && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        out.insert("themePreset".into(), json!(p));
    }
    for k in ["accent", "accent2"] {
        if let Some(v) = str_of(k)
            && v.len() == 7
            && v.starts_with('#')
            && v[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            out.insert(k.into(), json!(v.to_ascii_lowercase()));
        }
    }
    Value::Object(out)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

pub async fn route(s: &Arc<Settings>, channel: &str, args: &[Value]) -> Result<Value, String> {
    let store = s.store.clone();
    let patch = args.first().cloned().unwrap_or(Value::Null);
    match channel {
        "settings:get" => blocking(move || store.get()).await,
        "settings:update" => {
            let p = patch.clone();
            let expected_prompts = args.get(1).and_then(Value::as_array).cloned();
            let next = blocking(move || store.update_checked(&p, expected_prompts.as_ref())).await??;
            s.changed(&next, &patch);
            Ok(next)
        }
        "settings:reset" => {
            let next = blocking(move || store.reset()).await??;
            s.changed(&next, &Value::Null);
            Ok(next)
        }
        "fonts:list" => {
            let dir = s.dir.join("fonts");
            blocking(move || list_fonts(&dir)).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// Font files the user dropped in `dir` (Settings > Style), created when
/// missing so the folder is there to open. Each file is one family named after
/// it, its bytes base64 for the UI's `FontFace`. Nothing outside `dir` is read.
fn list_fonts(dir: &std::path::Path) -> Value {
    use base64::Engine as _;
    const MAX_FONTS: usize = 64;
    const MAX_BYTES: u64 = 16 * 1024 * 1024;
    let _ = std::fs::create_dir_all(dir);
    let mut files: Vec<_> =
        std::fs::read_dir(dir).map(|it| it.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    files.sort();
    let fonts: Vec<Value> = files
        .iter()
        .filter(|p| {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            matches!(ext.as_str(), "ttf" | "otf" | "woff" | "woff2")
        })
        .filter(|p| p.metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES))
        .take(MAX_FONTS)
        .filter_map(|p| {
            let family = p.file_stem()?.to_str()?.trim().to_string();
            let bytes = std::fs::read(p).ok()?;
            Some(json!({
                "family": family,
                "file": p.file_name()?.to_str()?,
                "data": base64::engine::general_purpose::STANDARD.encode(bytes),
            }))
        })
        .collect();
    json!({ "dir": dir.display().to_string(), "fonts": fonts })
}

/// The active profile's settings: what Settings shows, and what the app does
/// outside any chat.
pub async fn current(ctx: &Ctx) -> Value {
    current_for(ctx, &ctx.profiles.active()).await
}

/// `profile`'s settings: for work that runs under a profile it carries (a
/// scheduled task, a workflow run).
pub async fn current_for(ctx: &Ctx, profile: &str) -> Value {
    read(&ctx.profiles.stores(profile).settings).await
}

/// The settings of the profile chat `chat_id` belongs to: what a turn, a
/// tool or a service acting for that chat reads. A chat no profile holds
/// reads the active profile's, as a new chat would.
pub async fn of_chat(ctx: &Ctx, chat_id: &str) -> Value {
    read(&ctx.profiles.stores_of(chat_id).settings).await
}

async fn read(settings: &Arc<Settings>) -> Value {
    let store = settings.store.clone();
    blocking(move || store.get()).await.unwrap_or(Value::Null)
}

/// The active profile's settings store, for the UI's `settings:*` channels.
pub fn active(ctx: &Ctx) -> Arc<Settings> {
    ctx.profiles.active_stores().1.settings.clone()
}

/// The UI's `settings:*` channels. `settings:get`, `settings:update` and
/// `settings:reset` take an optional `{ profileId }` (the first argument of
/// `get` and `reset`, the third of `update`, after the expected prompts) and
/// act on that profile's settings, else the active profile's. An id that is
/// not a profile is refused, never read as another profile.
pub async fn serve(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let named = match channel {
        "settings:get" | "settings:reset" => args.first(),
        "settings:update" => args.get(2),
        _ => None,
    }
    .and_then(|o| o.get("profileId"))
    .filter(|id| !id.is_null());
    let settings = match named {
        None => active(ctx),
        Some(Value::String(id)) if ctx.profiles.ids().contains(id) => ctx.profiles.stores(id).settings.clone(),
        Some(_) => return Err(format!("{channel}: no such profile")),
    };
    // The profile list is the `profiles:*` channels' (profiles/channels.rs).
    if channel == "settings:update" && REGISTRY_KEYS.iter().any(|k| args.first().and_then(|p| p.get(*k)).is_some()) {
        return Err("Profiles are changed in Settings > Profiles, not as settings.".into());
    }
    if channel == "settings:reset" {
        // A reset puts every setting back but keeps the profiles and their folders.
        let kept: serde_json::Map<String, Value> = {
            let now = settings.store.shared();
            REGISTRY_KEYS.iter().filter_map(|k| now.get(*k).map(|v| ((*k).to_string(), v.clone()))).collect()
        };
        let next = route(&settings, channel, args).await?;
        if kept.is_empty() {
            return Ok(next);
        }
        return route(&settings, "settings:update", &[Value::Object(kept)]).await;
    }
    route(&settings, channel, args).await
}

/// The settings keys only the `profiles:*` channels write.
pub const REGISTRY_KEYS: &[&str] = &["profiles", "activeProfileId"];

/// The folders chats of more than one profile used before the move into
/// profile folders, asked about once (spec/platform/profiles.md, "Migration").
pub const SHARED_FOLDER_CHANNELS: &[&str] = &["profiles:sharedFolders", "profiles:resolveSharedFolder"];

/// `profiles:sharedFolders()`: the pending ones (`[]` in the flat layout).
/// `profiles:resolveSharedFolder(workspaceId, share)`: `share` adds the
/// folder to every other profile whose chats used it; either way it stays
/// with the profile that kept it and is no longer pending. Answers whether it
/// was pending.
pub async fn shared_folders(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    use crate::profiles::migrate;
    let machine = ctx.machine_dir.clone();
    match channel {
        "profiles:sharedFolders" => {
            let list = blocking(move || migrate::shared_folders(&machine)).await?;
            serde_json::to_value(list).map_err(|e| e.to_string())
        }
        "profiles:resolveSharedFolder" => {
            let id =
                args.first().and_then(Value::as_str).ok_or("profiles:resolveSharedFolder: a folder id")?.to_string();
            let share = args.get(1).and_then(Value::as_bool).ok_or("profiles:resolveSharedFolder: share or not")?;
            let Some(entry) = blocking(move || migrate::take_shared_folder(&machine, &id)).await?? else {
                return Ok(json!(false));
            };
            if share {
                let owner = entry.profiles.first().cloned().unwrap_or_default();
                let folder = ctx.profiles.stores(&owner).settings.store.get()["workspaces"]
                    .as_array()
                    .and_then(|list| list.iter().find(|w| w["id"] == json!(entry.workspace_id)).cloned())
                    .unwrap_or_else(|| json!({ "id": entry.workspace_id, "name": entry.name, "path": entry.path, "addedAt": nekko_oauth::now_ms() }));
                for profile in entry.profiles.iter().skip(1).filter(|p| ctx.profiles.ids().contains(p)) {
                    let settings = ctx.profiles.stores(profile).settings.clone();
                    let mut list = settings.store.get()["workspaces"].as_array().cloned().unwrap_or_default();
                    if !list.iter().any(|w| w["id"] == folder["id"]) {
                        list.push(folder.clone());
                        route(&settings, "settings:update", &[json!({ "workspaces": list })]).await?;
                    }
                }
            }
            Ok(json!(true))
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// Where this computer's own settings are read (the network switch, crash
/// reports, the engine, keep-awake), by a service that follows them for the
/// whole run: the first profile's store. Its machine keys are read from
/// `<data>/settings.json`, which every profile's store shares, and
/// [`follow_machine_keys`] carries a change made through any profile's
/// store to this one, so a subscriber here hears it.
pub fn machine(ctx: &Ctx) -> Arc<Settings> {
    ctx.profiles.stores(&ctx.profiles.ids()[0]).settings.clone()
}

/// The machine keys (`nekko_settings::MACHINE_KEYS`) of `settings`.
fn machine_part(settings: &Value) -> serde_json::Map<String, Value> {
    nekko_settings::split_keys(settings.as_object().unwrap_or(&serde_json::Map::new())).0
}

/// Every profile's store reads and writes the one machine file, but caches
/// it: after a save through `from` changes a machine key, every other
/// profile's store takes the new machine values too (saving them, which
/// rewrites the machine file with the same values, and tells its own
/// subscribers). Nothing happens with one store (the flat layout).
pub fn follow_machine_keys(profiles: &Arc<crate::profiles::Profiles>, from: &Arc<Settings>) {
    let profiles = Arc::downgrade(profiles);
    let me = Arc::downgrade(from);
    follow(from, move || {
        let (Some(profiles), Some(me)) = (profiles.upgrade(), me.upgrade()) else { return Vec::new() };
        profiles.each().into_iter().map(|s| s.settings.clone()).filter(|s| !Arc::ptr_eq(s, &me)).collect()
    });
}

fn follow(from: &Arc<Settings>, others: impl Fn() -> Vec<Arc<Settings>> + Send + 'static) {
    let mut changes = from.store.subscribe();
    let mut seen = machine_part(&from.store.get());
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            let now = machine_part(&changes.borrow_and_update().clone());
            if now == seen {
                continue;
            }
            seen = now.clone();
            for other in others() {
                let store = other.store.clone();
                let now = now.clone();
                let _ = blocking(move || {
                    let theirs = machine_part(&store.get());
                    // Only the keys that differ (a save never removes a top-level key).
                    let mut patch = serde_json::Map::new();
                    for (k, v) in &now {
                        if theirs.get(k) != Some(v) {
                            patch.insert(k.clone(), v.clone());
                        }
                    }
                    if !patch.is_empty() {
                        let _ = store.update(&Value::Object(patch));
                    }
                })
                .await;
            }
        }
    });
}

/// Save a patch to the active profile's settings as `saveSettings` would, from a daemon service.
pub async fn update(ctx: &Ctx, patch: Value) -> Result<Value, String> {
    route(&active(ctx), "settings:update", &[patch]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_keeps_only_the_public_look() {
        let a = appearance_of(&json!({
            "theme": "dark", "themePreset": "nebula", "accent": "#FB923C", "accent2": "red",
            "providers": [{ "apiKey": "sk-secret" }], "hfToken": "hf_x"
        }));
        assert_eq!(a, json!({ "theme": "dark", "themePreset": "nebula", "accent": "#fb923c" }));
        assert!(!a.to_string().contains("secret"));
        assert_eq!(appearance_of(&Value::Null), json!({ "theme": "system" }));
        assert_eq!(
            appearance_of(&json!({ "theme": "sepia", "themePreset": "<script>", "accent": "#12345" })),
            json!({ "theme": "system" })
        );
    }

    #[test]
    fn only_look_patches_and_resets_are_announced() {
        assert!(touches_appearance(&json!({ "theme": "light" })));
        assert!(touches_appearance(&json!({ "accent2": "#000000" })));
        assert!(touches_appearance(&Value::Null));
        assert!(!touches_appearance(&json!({ "providers": [] })));
    }

    #[test]
    fn fonts_folder_is_created_and_lists_only_font_files() {
        let dir = std::env::temp_dir().join(format!("nekkod-fonts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(list_fonts(&dir)["fonts"], json!([]));
        assert!(dir.is_dir());
        std::fs::write(dir.join("Comic Neue.ttf"), b"abc").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        let v = list_fonts(&dir);
        assert_eq!(v["fonts"], json!([{ "family": "Comic Neue", "file": "Comic Neue.ttf", "data": "YWJj" }]));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Two profiles in their own folders over one machine file and one keystore.
    #[tokio::test]
    async fn a_profile_keeps_its_settings_and_secrets_to_itself_and_machine_keys_stay_in_step() {
        let tmp = tempfile::tempdir().unwrap();
        let machine = MachineDir::new(tmp.path());
        let keystore = Arc::new(crate::keys::Mem::default());
        crate::keys::use_test_keystore(tmp.path(), "settings", keystore.clone());
        let (home, work) = (ProfileScope::of(&machine, "p_home", true), ProfileScope::of(&machine, "p_work", false));
        for s in [&home, &work] {
            std::fs::create_dir_all(s.dir()).unwrap();
        }
        let hub = crate::hub::Hub::new();
        let (h, w) = (Settings::open(&machine, &home, hub.clone()), Settings::open(&machine, &work, hub));
        h.store
            .update(&json!({
                "providers": [{ "id": "x", "kind": "openai", "apiKey": "sk-home" }],
                "hfToken": "hf_1", "theme": "dark", "machineName": "Desk",
            }))
            .unwrap();
        let items = keystore.all();
        assert_eq!(items.get("p_home.providers.x.apiKey").map(String::as_str), Some("sk-home"), "{items:?}");
        assert_eq!(items.get("hfToken").map(String::as_str), Some("hf_1"), "a machine secret keeps its name");
        assert!(!items.keys().any(|k| k.starts_with("p_work.")));
        let file = |p: &std::path::Path| -> Value {
            serde_json::from_str(&std::fs::read_to_string(p.join("settings.json")).unwrap()).unwrap()
        };
        let (m, p) = (file(tmp.path()), file(home.dir()));
        assert_eq!(p["theme"], "dark");
        assert!(p.get("machineName").is_none() && m.get("theme").is_none());
        assert_eq!(m["machineName"], "Desk");
        assert!(!p.to_string().contains("sk-home") && !m.to_string().contains("hf_1"), "secrets stay in the keystore");

        // Work sees the machine's keys, never Home's.
        let seen = w.store.get();
        assert_eq!(seen["providers"], json!([]));
        assert_ne!(seen["theme"], "dark");
        assert_eq!(seen["hfToken"], "hf_1");
        assert_eq!(seen["machineName"], "Desk");

        // A machine key saved through Work reaches Home's store too.
        let (hh, ww) = (h.clone(), w.clone());
        follow(&h, move || vec![ww.clone()]);
        follow(&w, move || vec![hh.clone()]);
        w.store.update(&json!({ "machineName": "Laptop" })).unwrap();
        for _ in 0..100 {
            if h.store.get()["machineName"] == "Laptop" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(h.store.get()["machineName"], "Laptop");
        assert_eq!(h.store.get()["theme"], "dark", "Home's own keys are untouched");
        assert_eq!(file(tmp.path())["machineName"], "Laptop");
    }

    #[tokio::test]
    async fn a_theme_change_reaches_the_hub_with_the_public_look_only() {
        let hub = crate::hub::Hub::new();
        let mut rx = hub.subscribe();
        let dir = std::env::temp_dir().join(format!("nekkod-appearance-{}", std::process::id()));
        let s = Settings::new(dir.clone(), hub);
        route(&s, "settings:update", &[json!({ "theme": "dark", "accent": "#FB923C" })]).await.unwrap();
        let ev = rx.recv().await.unwrap();
        let v: Value = serde_json::from_str(&ev.text).unwrap();
        assert_eq!(v["channel"], APPEARANCE_UPDATED);
        assert_eq!(v["payload"]["theme"], "dark");
        assert_eq!(v["payload"]["accent"], "#fb923c");
        assert_eq!(v["payload"].as_object().unwrap().len(), 2, "{v}");
        // Something that is not the look stays off the relay.
        route(&s, "settings:update", &[json!({ "mascotEnabled": false })]).await.unwrap();
        assert!(rx.try_recv().is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
