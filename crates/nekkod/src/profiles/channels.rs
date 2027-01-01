//! The profile registry's channels (spec/platform/profiles.md): the daemon is
//! the only writer of the profile list. The renderer used to edit
//! `settings.profiles` and `activeProfileId` itself; `settings:update` now
//! refuses both, and these channels write them (to every profile's settings
//! store, which all cache the one machine file) and keep `profiles.json` in
//! step in layout 2.
//!
//! - `profiles:list()`: [`state`].
//! - `profiles:create({ name, color, icon }, { copy? })`: a new profile with a
//!   fresh id, its folder and stores (layout 2), and the one-time copies from
//!   the active profile that `copy` asks for ([`COPIES`]). Answers
//!   `{ profile, ...state }`.
//! - `profiles:rename(id, name)`, `profiles:recolor(id, { color?, icon? })`.
//! - `profiles:setActive(id)`.
//! - `profiles:delete(id)`: the last profile cannot be deleted. In layout 2
//!   its running chats stop, its MCP servers stop, its stores are dropped, its
//!   vault namespace and its folder are removed and its id is never used again.
//!   In the flat layout (no folders yet) its chats move to the first other profile.
//! - `sessions:move(ids, profileId, { restore? })`: Move to profile, the
//!   user's act only. A chat's sub-agents go with it; folders, checkouts and
//!   connector choices are dropped ([`nekko_store::MOVE_DROPS`]) and returned
//!   per chat for the Undo, which moves back with them as `restore`. In layout
//!   2 the chat's files move to the target profile's folder.
//!
//! None of these is a phone channel (packages/shared/src/phone-access.ts), and
//! no agent tool reaches them.

use super::migrate;
use crate::routes::Ctx;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::sync::Arc;

pub const CHANNELS: &[&str] = &[
    "profiles:list",
    "profiles:create",
    "profiles:rename",
    "profiles:recolor",
    "profiles:setActive",
    "profiles:delete",
    "sessions:move",
];

/// The longest name a profile takes (`PROFILE_NAME_MAX` in ProfileEditor.tsx).
pub const NAME_MAX: usize = 40;
/// An uploaded picture is a 160 px WebP data URL, near 10 KB; far more is refused.
const IMAGE_MAX: usize = 512 * 1024;

/// What a new profile may copy from the active one, once (spec "New profile"):
/// look and layout, permission rules, prompts, and skills (files, below).
/// Never chats, notes, folders, connectors, model accounts or sign-ins.
pub const COPIES: &[(&str, &[&str])] = &[
    (
        "look",
        &[
            "theme",
            "themePreset",
            "accent",
            "accent2",
            "fontSans",
            "fontMono",
            "textScale",
            "density",
            "planDisplay",
            "mascotEnabled",
            "backgroundAnimation",
            "agentActivityAnimation",
            "navOrder",
            "navOrderVersion",
            "sidebarViews",
        ],
    ),
    ("permissions", &["guardrails", "defaultChatMode", "sandboxMode", "privacyMode", "privacyDisabledKinds"]),
    ("skills", &["prompts", "promptProfiles", "skillSources"]),
];

/// The files under `skills` copied with skills and prompts.
const SKILL_FILES: &[&str] = &["skills.json", "skills"];

/// The legacy profile holds what is still daemon-wide (Nekko Cloud, connected
/// computers, the messaging bridges, sandboxes): it stays until those are per profile.
const LEGACY_KEPT: &str = "This profile holds this computer's Nekko Cloud sign-in and connected computers for now, so it cannot be deleted yet.";

/// One profile change at a time: each reads the list and writes it back.
static OPS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Commit a checked write to its original profile, serialized with deletion.
/// Move the guard into the blocking job so cancellation cannot release it while the write runs.
pub(crate) async fn commit_if_listed<T: Send + 'static>(
    profiles: &super::Profiles,
    profile: &str,
    commit: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let held = OPS.lock().await;
    // A caller bound to a profile still reports that id after deletion. Read the real list.
    if !super::registry_ids(&profiles.registry_store().shared()).iter().any(|id| id == profile) {
        return Err("That profile is gone.".into());
    }
    blocking(move || {
        let _held = held;
        commit()
    })
    .await?
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
    match channel {
        "profiles:list" => Ok(state(ctx)),
        "profiles:create" => create(ctx, arg(0), arg(1)).await,
        "profiles:rename" => {
            let name = valid_name(arg(1))?;
            edit(ctx, arg(0), |p| {
                p.insert("name".into(), json!(name));
                Ok(())
            })
            .await
        }
        "profiles:recolor" => {
            let look = arg(1).clone();
            edit(ctx, arg(0), move |p| {
                if let Some(c) = look.get("color") {
                    p.insert("color".into(), valid_color(c)?);
                }
                if let Some(i) = look.get("icon") {
                    p.insert("icon".into(), valid_icon(i)?);
                }
                Ok(())
            })
            .await
        }
        "profiles:setActive" => {
            let _held = OPS.lock().await;
            let id = listed(ctx, arg(0))?;
            let _revoked = (id != ctx.profiles.active()).then(|| ctx.turns.dependency_setup.change(None));
            write_list(ctx, json!({ "activeProfileId": id })).await?;
            Ok(state(ctx))
        }
        "profiles:delete" => delete(ctx, arg(0)).await,
        "sessions:move" => move_chats(ctx, arg(0), arg(1), arg(2)).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// What Personal is when no profile was made yet (`DEFAULT_PROFILE` in
/// apps/desktop/src/renderer/profiles.ts).
fn default_profile() -> Value {
    json!({ "id": super::registry::DEFAULT_PROFILE_ID, "name": "Personal", "color": 0, "icon": { "kind": "cat", "id": "lucide" }, "createdAt": 0 })
}

/// What the profile's account keeps of it (`nekko_cloud::look`): name, colour and icon.
fn look_of(p: &Value) -> Value {
    json!({ "name": p["name"], "color": p["color"], "icon": p["icon"] })
}

/// `id`'s look (None: the first profile's), or None while nobody has chosen one.
pub fn chosen_look(settings: &Value, id: Option<&str>) -> Option<Value> {
    let list = list_of(settings);
    let p = id.map_or(list.first(), |id| list.iter().find(|p| p["id"] == *id))?;
    let look = look_of(p);
    (look != look_of(&default_profile())).then_some(look)
}

/// Give `id` (None: the first profile) the look its account has, if it is still `expected`.
/// False when a profile change is under way or the look is not one this version can keep.
pub fn take_look(
    settings: &nekko_settings::SettingsStore,
    id: Option<&str>,
    expected: Option<&Value>,
    next: &Value,
) -> Result<bool, String> {
    let Ok(_held) = OPS.try_lock() else { return Ok(false) };
    let now = settings.shared();
    if chosen_look(&now, id).as_ref() != expected {
        return Ok(false);
    }
    let (Ok(name), Ok(color), Ok(icon)) =
        (valid_name(&next["name"]), valid_color(&next["color"]), valid_icon(&next["icon"]))
    else {
        return Ok(false);
    };
    let mut list = list_of(&now);
    let at = id.map_or(Some(0), |id| list.iter().position(|p| p["id"] == *id));
    let Some(Value::Object(p)) = at.and_then(|i| list.get_mut(i)) else { return Ok(false) };
    p.insert("name".into(), json!(name));
    p.insert("color".into(), color);
    p.insert("icon".into(), icon);
    settings.update(&json!({ "profiles": list }))?;
    Ok(true)
}

/// The profiles as written, or the implicit Personal when none are.
fn listed_profiles(ctx: &Ctx) -> Vec<Value> {
    list_of(&ctx.profiles.registry_store().shared())
}

fn list_of(settings: &Value) -> Vec<Value> {
    let list: Vec<Value> = settings
        .get("profiles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|p| p.get("id").and_then(Value::as_str).is_some_and(|id| !id.is_empty()))
        .cloned()
        .collect();
    if list.is_empty() { vec![default_profile()] } else { list }
}

/// `profiles:list`: `{ profiles, activeProfileId, isolated, legacyProfileId }`.
/// `isolated` is layout 2 (each profile has its own folder); `legacyProfileId`
/// is the profile that cannot be deleted there (null in the flat layout).
pub fn state(ctx: &Ctx) -> Value {
    let legacy = (!ctx.profiles.is_flat())
        .then(|| migrate::read_registry(&ctx.machine_dir).map(|r| r.legacy_profile_id))
        .flatten();
    json!({
        "profiles": listed_profiles(ctx),
        "activeProfileId": ctx.profiles.active(),
        "isolated": !ctx.profiles.is_flat(),
        "legacyProfileId": legacy,
    })
}

/// The id in `v` when it names a listed profile.
fn listed(ctx: &Ctx, v: &Value) -> Result<String, String> {
    let id = v.as_str().ok_or("Which profile?")?;
    if ctx.profiles.ids().iter().any(|p| p == id) { Ok(id.to_string()) } else { Err("That profile is gone.".into()) }
}

fn valid_name(v: &Value) -> Result<String, String> {
    let name = v.as_str().unwrap_or("").trim().to_string();
    if name.is_empty() {
        return Err("Give the profile a name.".into());
    }
    if name.chars().count() > NAME_MAX {
        return Err(format!("A profile's name can be up to {NAME_MAX} characters."));
    }
    if name.chars().any(char::is_control) {
        return Err("A profile's name is one line of text.".into());
    }
    Ok(name)
}

/// A chat-group colour: a preset index or `#rrggbb`.
fn valid_color(v: &Value) -> Result<Value, String> {
    match v {
        Value::Number(n) if n.as_u64().is_some_and(|n| n < 64) => Ok(v.clone()),
        Value::String(s) if s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit()) => {
            Ok(json!(s.to_ascii_lowercase()))
        }
        _ => Err("That is not a colour the picker makes.".into()),
    }
}

/// `{ kind: 'cat', id }` or `{ kind: 'image', dataUrl }` (a picture the editor made).
fn valid_icon(v: &Value) -> Result<Value, String> {
    match v.get("kind").and_then(Value::as_str) {
        Some("cat") => {
            let id = v.get("id").and_then(Value::as_str).unwrap_or("");
            let ok = !id.is_empty()
                && id.len() <= 64
                && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if ok { Ok(json!({ "kind": "cat", "id": id })) } else { Err("That icon is not one of the cats.".into()) }
        }
        Some("image") => {
            let url = v.get("dataUrl").and_then(Value::as_str).unwrap_or("");
            let ok = url.len() <= IMAGE_MAX
                && ["data:image/webp;base64,", "data:image/png;base64,", "data:image/jpeg;base64,"]
                    .iter()
                    .any(|p| url.starts_with(p));
            if ok {
                Ok(json!({ "kind": "image", "dataUrl": url }))
            } else {
                Err("That picture could not be used.".into())
            }
        }
        _ => Err("Choose an icon.".into()),
    }
}

/// `p_` and 12 random hex characters, never one listed, deleted or with a folder.
fn new_id(ctx: &Ctx, deleted: &[String]) -> Result<String, String> {
    loop {
        let mut bytes = [0u8; 6];
        getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
        let id = format!("p_{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>());
        let taken =
            ctx.profiles.ids().contains(&id) || deleted.contains(&id) || ctx.machine_dir.profile_dir(&id).exists();
        if !taken {
            return Ok(id);
        }
    }
}

/// Write `patch` (`profiles`, `activeProfileId`) to every profile's settings
/// store at once, so whichever one the next read goes through has it.
async fn write_list(ctx: &Ctx, patch: Value) -> Result<(), String> {
    let mut stores = vec![ctx.profiles.registry_store().clone()];
    for s in ctx.profiles.each() {
        if !stores.iter().any(|o| Arc::ptr_eq(o, &s.settings.store)) {
            stores.push(s.settings.store.clone());
        }
    }
    blocking(move || {
        for store in stores {
            store.update(&patch)?;
        }
        Ok::<_, String>(())
    })
    .await?
}

/// `profiles.json`'s list in step with the settings' (layout 2 only).
fn write_registry(ctx: &Ctx, deleted: Option<&str>) -> Result<(), String> {
    if ctx.profiles.is_flat() {
        return Ok(());
    }
    let Some(mut r) = migrate::read_registry(&ctx.machine_dir) else {
        return Err("profiles.json cannot be read".into());
    };
    r.profiles = ctx.profiles.ids();
    if let Some(id) = deleted
        && !r.deleted.iter().any(|d| d == id)
    {
        r.deleted.push(id.to_string());
    }
    migrate::write_registry(&ctx.machine_dir, &r)
}

async fn create(ctx: &Ctx, draft: &Value, opts: &Value) -> Result<Value, String> {
    let name = valid_name(draft.get("name").unwrap_or(&Value::Null))?;
    let color = valid_color(draft.get("color").unwrap_or(&json!(0)))?;
    let icon = valid_icon(draft.get("icon").unwrap_or(&json!({ "kind": "cat", "id": "lucide" })))?;
    let copy: BTreeSet<String> = opts
        .get("copy")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .filter(|k| COPIES.iter().any(|(c, _)| c == k))
        .map(str::to_string)
        .collect();
    let _held = OPS.lock().await;
    let deleted = migrate::read_registry(&ctx.machine_dir).map(|r| r.deleted).unwrap_or_default();
    let id = new_id(ctx, &deleted)?;
    let from = ctx.profiles.active();
    let profile = json!({ "id": id, "name": name, "color": color, "icon": icon, "createdAt": nekko_oauth::now_ms() });
    let mut list = listed_profiles(ctx);
    list.push(profile.clone());
    // The active profile is written out too: once there are two, new chats name theirs.
    // A new profile can also change the setup filesystem deny scope.
    let _revoked = ctx.turns.dependency_setup.change(None);
    write_list(ctx, json!({ "profiles": list, "activeProfileId": from })).await?;
    // Layout 2: its folder and stores, started like every other profile's.
    let stores = ctx.profiles.stores(&id);
    write_registry(ctx, None)?;
    if !ctx.profiles.is_flat() && !copy.is_empty() {
        copy_from(ctx, &from, &stores, &copy).await?;
    }
    let mut out = state(ctx);
    out["profile"] = profile;
    Ok(out)
}

/// The one-time copies into a new profile `to`, from profile `from`.
async fn copy_from(
    ctx: &Ctx,
    from: &str,
    to: &Arc<super::ProfileStores>,
    copy: &BTreeSet<String>,
) -> Result<(), String> {
    let source = crate::settings::current_for(ctx, from).await;
    let mut patch = Map::new();
    for (group, keys) in COPIES {
        if copy.contains(*group) {
            for k in *keys {
                if let Some(v) = source.get(*k).filter(|v| !v.is_null()) {
                    patch.insert((*k).to_string(), v.clone());
                }
            }
        }
    }
    if !patch.is_empty() {
        crate::settings::route(&to.settings, "settings:update", &[Value::Object(patch)]).await?;
    }
    if copy.contains("skills") {
        let (src, dst) = (ctx.profiles.stores(from).scope.dir().to_path_buf(), to.scope.dir().to_path_buf());
        blocking(move || {
            for name in SKILL_FILES {
                copy_tree(&src.join(name), &dst.join(name))?;
            }
            Ok::<_, String>(())
        })
        .await??;
    }
    Ok(())
}

/// Copy a file, or a folder and everything in it, unless `to` is there.
fn copy_tree(from: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(from) else { return Ok(()) };
    if meta.file_type().is_symlink() || to.exists() {
        return Ok(());
    }
    if meta.is_dir() {
        std::fs::create_dir_all(to).map_err(|e| format!("{}: {e}", to.display()))?;
        for entry in std::fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {e}", from.display()))
}

/// Change one listed profile's fields.
async fn edit(
    ctx: &Ctx,
    id: &Value,
    change: impl FnOnce(&mut Map<String, Value>) -> Result<(), String>,
) -> Result<Value, String> {
    let id = listed(ctx, id)?;
    let _held = OPS.lock().await;
    let mut list = listed_profiles(ctx);
    let Some(Value::Object(p)) = list.iter_mut().find(|p| p["id"] == json!(id)) else {
        return Err("That profile is gone.".into());
    };
    change(p)?;
    write_list(ctx, json!({ "profiles": list })).await?;
    Ok(state(ctx))
}

async fn delete(ctx: &Ctx, id: &Value) -> Result<Value, String> {
    let id = listed(ctx, id)?;
    let _held = OPS.lock().await;
    let list = listed_profiles(ctx);
    if list.len() <= 1 {
        return Err("Keep at least one profile.".into());
    }
    let rest: Vec<Value> = list.into_iter().filter(|p| p["id"] != json!(id)).collect();
    let home = rest[0]["id"].as_str().unwrap_or_default().to_string();
    let active = ctx.profiles.active();
    let next_active = if active == id { home.clone() } else { active };
    let mut removed = json!({ "chats": 0, "keys": 0 });

    if ctx.profiles.is_flat() {
        let revoked = ctx.turns.dependency_setup.change(None);
        revoked.drain().await;
        // No folders yet: its chats are kept, in the first other profile.
        let stores = ctx.profiles.stores(&id);
        let ids = ctx.profiles.ids();
        let mine: Vec<String> = stores
            .sessions
            .summaries()
            .iter()
            .filter(|s| profile_of(&ids, s.get("profileId")) == id)
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        for chat in &mine {
            let (sessions, chat, home) = (stores.sessions.clone(), chat.clone(), home.clone());
            blocking(move || sessions.reassign(&chat, &home, false, None)).await??;
        }
        write_list(ctx, json!({ "profiles": rest, "activeProfileId": next_active })).await?;
        let mut out = state(ctx);
        out["moved"] = json!(mine.len());
        return Ok(out);
    }

    let legacy = migrate::read_registry(&ctx.machine_dir).map(|r| r.legacy_profile_id);
    if legacy.as_deref() == Some(id.as_str()) {
        return Err(LEGACY_KEPT.into());
    }
    let revoked = ctx.turns.dependency_setup.change(None);
    revoked.drain().await;
    let stores = ctx.profiles.stores(&id);
    // Stop what runs for it: its chats' turns, then its MCP servers.
    let chats: Vec<String> = stores
        .sessions
        .summaries()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    for chat in &chats {
        ctx.turns.abort_session(chat);
        stores.sessions.discard_deferred(chat);
    }
    stores.mcp.stop_all();
    write_list(ctx, json!({ "profiles": rest, "activeProfileId": next_active })).await?;
    ctx.profiles.forget(&id);
    write_registry(ctx, Some(&id))?;
    let machine = ctx.machine_dir.clone();
    let (keys, folder) = blocking(move || {
        let keys = crate::keys::delete_profile(&machine, &id);
        let folder = migrate::remove_profile_dir(&machine, &id);
        (keys, folder)
    })
    .await?;
    removed["chats"] = json!(chats.len());
    removed["keys"] = json!(keys.as_ref().copied().unwrap_or(0));
    let mut out = state(ctx);
    out["removed"] = removed;
    // The profile is gone either way; what could not be removed is said, and
    // a folder left behind goes at the next start (`migrate::sweep_deleted`).
    let problems: Vec<String> = [keys.err(), folder.err()].into_iter().flatten().collect();
    if !problems.is_empty() {
        crate::logs::note(&format!("nekkod: deleting a profile: {}", problems.join("; ")));
        out["problem"] = json!(problems.join("; "));
    }
    Ok(out)
}

/// `profileOfChat`: the chat's `profileId` when listed, else the first.
fn profile_of(ids: &[String], field: Option<&Value>) -> String {
    field
        .and_then(Value::as_str)
        .filter(|f| ids.iter().any(|id| id == f))
        .map(str::to_string)
        .or_else(|| ids.first().cloned())
        .unwrap_or_default()
}

/// `sessions:move(ids, profileId, { restore? })`.
async fn move_chats(ctx: &Ctx, ids: &Value, target: &Value, opts: &Value) -> Result<Value, String> {
    let target = listed(ctx, target)?;
    let requested: Vec<String> = match ids {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    };
    if requested.is_empty() {
        return Err("Which chats?".into());
    }
    let restore = opts.get("restore").and_then(Value::as_object).cloned().unwrap_or_default();
    let _held = OPS.lock().await;

    // Each chat with its sub-agents, from the profile that holds it.
    let mut all: Vec<(String, String, Arc<super::ProfileStores>)> = Vec::new();
    for id in &requested {
        let (from, stores) = ctx.profiles.locate(id);
        let Some(meta) = stores.sessions.meta(id) else { return Err("That chat is gone.".into()) };
        let parent = meta.get("parentSessionId").and_then(Value::as_str).filter(|p| !p.is_empty());
        if parent.is_some_and(|p| !requested.iter().any(|r| r == p)) {
            return Err("A sub-agent moves with its chat. Move the chat it belongs to.".into());
        }
        let summaries = stores.sessions.summaries();
        for kid in nekko_store::chat_and_descendants(id, &summaries) {
            if !all.iter().any(|(k, _, _)| *k == kid) {
                all.push((kid, from.clone(), stores.clone()));
            }
        }
    }
    let running = crate::routes::running_chats(ctx);
    if all.iter().any(|(id, _, _)| running.contains(id)) {
        return Err("Stop the chat before moving it to another profile.".into());
    }

    let moving: Vec<String> = all.iter().filter(|(_, from, _)| *from != target).map(|(id, _, _)| id.clone()).collect();
    if moving.is_empty() {
        return Ok(json!({ "moved": [], "profileId": target }));
    }
    let _moving = ctx.turns.dependency_setup.move_scope(moving)?;
    // Also wait for cleanup from a disconnected pilot request, whose route
    // guard can drop before the blocking worker has finished unwinding.
    let _pilot = crate::dependency_manager::pilots::reserve_foreground(ctx.turns.dependency_setup.clone()).await;

    // An Undo puts back only the target profile's own folders.
    let folders: BTreeSet<String> = crate::settings::current_for(ctx, &target).await["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| w.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let to = ctx.profiles.stores(&target);
    let mut moved = Vec::new();
    for (id, from, stores) in all {
        if from == target {
            continue;
        }
        let back = restore.get(&id).and_then(Value::as_object).map(|r| own_folders(r, &folders));
        let (sessions, chat, profile) = (stores.sessions.clone(), id.clone(), target.clone());
        let dropped = blocking(move || sessions.reassign(&chat, &profile, true, back.as_ref())).await??;
        let Some(dropped) = dropped else { continue };
        if !Arc::ptr_eq(&stores, &to) {
            // Layout 2: the chat's files go to the other profile's folder.
            let (src, dst, chat) = (stores.scope.dir().to_path_buf(), to.scope.dir().to_path_buf(), id.clone());
            blocking(move || migrate::move_chat_between(&src, &dst, &chat)).await??;
            stores.sessions.released(&id);
            to.sessions.adopted(&id);
        }
        ctx.hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
        moved.push(json!({ "id": id, "from": from, "dropped": dropped }));
    }
    Ok(json!({ "moved": moved, "profileId": target }))
}

/// The restore fields of an Undo, with folder ids the target profile does not list taken out.
fn own_folders(restore: &Map<String, Value>, folders: &BTreeSet<String>) -> Map<String, Value> {
    let mut out = restore.clone();
    if out.get("workspaceId").and_then(Value::as_str).is_some_and(|w| !folders.contains(w)) {
        out.remove("workspaceId");
        out.remove("gitWorktrees");
    }
    if let Some(Value::Array(more)) = out.get_mut("supportingWorkspaceIds") {
        more.retain(|w| w.as_str().is_some_and(|w| folders.contains(w)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_goes_out_once_chosen_and_comes_in_only_over_what_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let settings = nekko_settings::SettingsStore::new(dir.path());
        assert_eq!(chosen_look(&settings.shared(), None), None, "nobody chose one yet");

        let sumi = json!({ "name": "Work", "color": 3, "icon": { "kind": "cat", "id": "sumi" } });
        assert_eq!(take_look(&settings, None, None, &sumi), Ok(true));
        assert_eq!(chosen_look(&settings.shared(), None), Some(sumi.clone()));

        let luna = json!({ "name": "Work", "color": "#a0b1c2", "icon": { "kind": "cat", "id": "luna" } });
        assert_eq!(take_look(&settings, None, None, &luna), Ok(false), "changed here since it was read");
        assert_eq!(take_look(&settings, Some("p_gone"), None, &luna), Ok(false), "no such profile");
        let bad =
            json!({ "name": "Work", "color": 3, "icon": { "kind": "image", "dataUrl": "https://example.com/a.png" } });
        assert_eq!(take_look(&settings, None, Some(&sumi), &bad), Ok(false));
        assert_eq!(take_look(&settings, None, Some(&sumi), &luna), Ok(true));
        assert_eq!(chosen_look(&settings.shared(), None), Some(luna));
    }

    #[test]
    fn names_colours_and_icons_are_checked() {
        assert_eq!(valid_name(&json!("  Work ")).unwrap(), "Work");
        assert!(valid_name(&json!("   ")).is_err());
        assert!(valid_name(&json!("a".repeat(NAME_MAX + 1))).is_err());
        assert!(valid_name(&json!("two\nlines")).is_err());
        assert_eq!(valid_color(&json!(3)).unwrap(), json!(3));
        assert_eq!(valid_color(&json!("#A0B1C2")).unwrap(), json!("#a0b1c2"));
        assert!(valid_color(&json!("red")).is_err());
        assert!(valid_color(&json!(-1)).is_err());
        assert_eq!(
            valid_icon(&json!({ "kind": "cat", "id": "lucide", "x": 1 })).unwrap(),
            json!({ "kind": "cat", "id": "lucide" })
        );
        assert!(valid_icon(&json!({ "kind": "cat", "id": "../x" })).is_err());
        assert!(valid_icon(&json!({ "kind": "image", "dataUrl": "data:image/webp;base64,AAAA" })).is_ok());
        assert!(valid_icon(&json!({ "kind": "image", "dataUrl": "https://example.com/a.png" })).is_err());
        assert!(
            valid_icon(
                &json!({ "kind": "image", "dataUrl": format!("data:image/png;base64,{}", "A".repeat(IMAGE_MAX)) })
            )
            .is_err()
        );
    }

    #[test]
    fn an_undo_puts_back_only_the_target_profile_s_folders() {
        let folders = BTreeSet::from(["w_mine".to_string()]);
        let r = json!({ "workspaceId": "w_other", "gitWorktrees": { "w_other": {} }, "supportingWorkspaceIds": ["w_mine", "w_other"], "disabledConnectors": ["x"] });
        let out = own_folders(r.as_object().unwrap(), &folders);
        assert!(out.get("workspaceId").is_none() && out.get("gitWorktrees").is_none());
        assert_eq!(out["supportingWorkspaceIds"], json!(["w_mine"]));
        assert_eq!(out["disabledConnectors"], json!(["x"]));
    }

    #[test]
    fn copies_never_name_a_secret_or_content_key() {
        for (_, keys) in COPIES {
            for k in *keys {
                assert!(
                    !matches!(
                        *k,
                        "providers"
                            | "connectors"
                            | "mcpServers"
                            | "workspaces"
                            | "typesafeApiKey"
                            | "aboutUser"
                            | "systemInstructions"
                            | "messaging"
                    ),
                    "{k} is never copied"
                );
                assert!(!nekko_settings::MACHINE_KEYS.contains(k), "{k} is a profile key");
            }
        }
    }
}
