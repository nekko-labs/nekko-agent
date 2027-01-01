//! `settings.json`: the daemon is its single writer (`nekko-settings`).
//!
//! settings.json is per profile. The UI's `settings:get/update/reset` are
//! served here from the active profile's. A service acting on a chat's behalf
//! reads that chat's profile's with [`of_chat`] (or [`current_for`] when it
//! holds the profile); what the user asks of the app itself reads the active
//! profile's with [`current`] and writes with [`update`].

use crate::profiles::{MachineDir, ProfileScope};
use crate::routes::Ctx;
use nekko_settings::{MachineSettings, SettingsStore};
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
    /// layout both are the one file, as before profiles. Every profile's store
    /// over one machine folder shares one [`MachineSettings`] ([`machine_file`]):
    /// one copy of the machine keys and one lock, so a save through one
    /// profile never writes back another's older machine values, and the
    /// others' subscribers hear it.
    pub fn open(machine: &MachineDir, scope: &ProfileScope, hub: crate::hub::Hub) -> Arc<Self> {
        let profile_vault = crate::keys::profile_keystore(machine, scope, "settings");
        let store = match scope.id() {
            None => Arc::new(SettingsStore::split(
                machine.dir(),
                crate::keys::machine_keystore(machine, "settings"),
                scope.dir(),
                profile_vault,
            )),
            Some(_) => SettingsStore::over(machine_file(machine), scope.dir(), profile_vault),
        };
        Arc::new(Settings { store, dir: scope.dir().to_path_buf(), hub })
    }

    fn changed(&self, settings: &Value, patch: &Value) {
        // A paired phone mirrors the desktop's look; it hears the public part only.
        if touches_appearance(patch) {
            self.hub.publish(APPEARANCE_UPDATED, appearance_of(settings), false);
        }
    }
}

/// The machine settings files opened so far, by folder: held weakly, so the
/// last profile store over one lets it go.
static MACHINE_FILES: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, std::sync::Weak<MachineSettings>>>,
> = std::sync::LazyLock::new(Default::default);

/// `<machine>/settings.json`, shared by every profile's store over it (one
/// per data folder for the run, however many times a profile's store opens).
fn machine_file(machine: &MachineDir) -> Arc<MachineSettings> {
    let mut open = MACHINE_FILES.lock().unwrap_or_else(|e| e.into_inner());
    open.retain(|_, w| w.strong_count() > 0);
    let key = machine.dir().to_path_buf();
    if let Some(file) = open.get(&key).and_then(std::sync::Weak::upgrade) {
        return file;
    }
    let file = MachineSettings::new(machine.dir(), crate::keys::machine_keystore(machine, "settings"));
    open.insert(key, Arc::downgrade(&file));
    file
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
        && (is_preset_id(p) || is_plugin_theme_id(p))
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

fn is_preset_id(p: &str) -> bool {
    (1..=32).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A plugin's theme, `<plugin id>:<theme id>` (#4327), so a phone matching
/// this computer can use it too (decision 0179).
fn is_plugin_theme_id(p: &str) -> bool {
    p.split_once(':')
        .is_some_and(|(plugin, theme)| nekko_plugins::is_plugin_id(plugin) && nekko_plugins::is_part_id(theme))
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

pub async fn phone_allocation(s: &Arc<Settings>, patch: Value) -> Result<(), String> {
    let store = s.store.clone();
    let p = patch.clone();
    let next = blocking(move || store.update_phone_allocation(&p)).await??;
    s.changed(&next, &patch);
    Ok(())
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

/// [`of_chat`] when the work is for chat `chat`, else the active profile's
/// ([`current`]): for a channel both a chat and a screen call.
pub async fn of_chat_or_active(ctx: &Ctx, chat: Option<&str>) -> Value {
    match chat.filter(|c| !c.is_empty()) {
        Some(chat) => of_chat(ctx, chat).await,
        None => current(ctx).await,
    }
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
    if named.is_none() && !ctx.profiles.is_bound() && channel == "settings:get" {
        // The registry is replicated into each store. Never label an old store's Allocation with a new id.
        for _ in 0..2 {
            let id = ctx.profiles.active();
            let settings = ctx.profiles.stores(&id).settings.clone();
            let snapshot = route(&settings, channel, args).await?;
            if same_profile(&snapshot, &id, &ctx.profiles.active()) {
                return Ok(snapshot);
            }
        }
        return Err("settings:get: active profile changed, try again".into());
    }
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

fn same_profile(snapshot: &Value, store: &str, active: &str) -> bool {
    store == active && snapshot["activeProfileId"].as_str().is_none_or(|id| id == store)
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
            // Read, act, then take it off the list: a save that fails leaves it pending.
            let (m, wanted) = (machine.clone(), id.clone());
            let pending = blocking(move || migrate::shared_folders(&m)).await?;
            let Some(entry) = pending.into_iter().find(|p| p.workspace_id == wanted) else {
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
            blocking(move || migrate::take_shared_folder(&machine, &id)).await??;
            Ok(json!(true))
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// Where this computer's own settings are read (the network switch, crash
/// reports, the engine, keep-awake), by a service that follows them for the
/// whole run: the first profile's store. Its machine keys are
/// `<data>/settings.json`, one shared copy every profile's store reads and
/// writes ([`Settings::open`]), so a change made through any profile's store
/// reaches a subscriber here.
pub fn machine(ctx: &Ctx) -> Arc<Settings> {
    ctx.profiles.stores(&ctx.profiles.ids()[0]).settings.clone()
}

/// Reset everything in `s`: its profile's settings and secrets and, unlike
/// `settings:reset`, the machine's file and its secrets too, which every
/// profile shares. Only for a full wipe.
pub async fn reset_all(s: &Arc<Settings>) -> Result<Value, String> {
    let store = s.store.clone();
    let next = blocking(move || store.reset_all()).await??;
    s.changed(&next, &Value::Null);
    Ok(next)
}

/// Save a patch to the active profile's settings as `saveSettings` would, from a daemon service.
pub async fn update(ctx: &Ctx, patch: Value) -> Result<Value, String> {
    route(&active(ctx), "settings:update", &[patch]).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn reject_mixed_profile_reads() {
        let snapshot = serde_json::json!({"activeProfileId":"work"});
        assert!(!super::same_profile(&snapshot, "home", "work"));
        assert!(!super::same_profile(&snapshot, "home", "home"));
        assert!(super::same_profile(&snapshot, "work", "work"));
    }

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
    fn a_plugin_theme_reaches_a_phone_that_matches_the_computer() {
        let look = |p: &str| appearance_of(&json!({ "themePreset": p }))["themePreset"].clone();
        assert_eq!(look("nekko.dusk:dusk"), json!("nekko.dusk:dusk"));
        assert_eq!(look("com.example.x:night-2"), json!("com.example.x:night-2"));
        for bad in ["nekko.dusk:", ":dusk", "Nekko.Dusk:dusk", "a:b:c", "x:<script>"] {
            assert_eq!(look(bad), Value::Null, "{bad}");
        }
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

        // A machine key saved through Work is what Home reads next (one
        // shared machine file), and Home's subscribers hear it.
        let mut heard = h.store.subscribe();
        w.store.update(&json!({ "machineName": "Laptop" })).unwrap();
        assert_eq!(h.store.get()["machineName"], "Laptop");
        assert_eq!(heard.borrow_and_update()["machineName"], "Laptop");
        assert_eq!(h.store.get()["theme"], "dark", "Home's own keys are untouched");
        assert_eq!(file(tmp.path())["machineName"], "Laptop");
        // Saves alternating between the two never write back an older machine value.
        for round in 0..20 {
            let (a, b) = if round % 2 == 0 { (&h, &w) } else { (&w, &h) };
            a.store.update(&json!({ "machineName": format!("m{round}") })).unwrap();
            b.store.update(&json!({ "theme": "light" })).unwrap();
            assert_eq!(file(tmp.path())["machineName"], format!("m{round}"), "round {round}");
            assert_eq!(h.store.get()["machineName"], w.store.get()["machineName"], "round {round}");
        }

        // `settings:reset` with Work's id resets Work alone: the machine's
        // keys and secrets (the profile list, hfToken) stay.
        w.store.update(&json!({ "providers": [{ "id": "y", "kind": "openai", "apiKey": "sk-work" }] })).unwrap();
        route(&w, "settings:reset", &[]).await.unwrap();
        let items = keystore.all();
        assert!(!items.keys().any(|k| k.starts_with("p_work.")), "{items:?}");
        assert_eq!(items.get("hfToken").map(String::as_str), Some("hf_1"));
        assert_eq!(items.get("p_home.providers.x.apiKey").map(String::as_str), Some("sk-home"));
        assert_eq!(h.store.get()["machineName"], "m19");
        assert_eq!(w.store.get()["hfToken"], "hf_1");
        assert_eq!(file(tmp.path())["machineName"], "m19");
        // A full wipe's reset takes the machine's file too.
        reset_all(&w).await.unwrap();
        assert!(!keystore.all().contains_key("hfToken"));
        assert!(h.store.get().get("machineName").is_none_or(|n| n != "m19"));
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
