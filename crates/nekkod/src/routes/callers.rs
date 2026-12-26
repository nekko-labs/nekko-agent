//! Who is calling the router, and which profiles they reach
//! (spec/platform/profiles.md, "Enforcement" 1 and 7).
//!
//! The desktop window and the Local Web UI are the person at the computer:
//! they see every profile (the mixed wall). An API token, the CLI, Claude
//! Code's tool bridge and an agent are bound to one profile: their calls act
//! on that profile's stores alone (a [`Profiles::bound_to`] view), a chat id
//! of another profile is "not found" exactly as one that never existed, a
//! `profileId` naming another profile is "no such profile", their listings and
//! events show their own profile's chats only, and nothing they read names
//! another profile. A paired phone still sees every profile; it is routed as
//! its own caller so a later change can give it a list.

use super::Ctx;
use crate::profiles::Profiles;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::Arc;

/// Who a call comes from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Caller {
    /// The desktop window's socket (`/api/ws`): the person, every profile.
    Window,
    /// The Local Web UI (`POST /api/{channel}` with the daemon's token): the
    /// person, every profile.
    LocalWebUi,
    /// The daemon's own services calling as the UI would (scheduled tasks,
    /// workflows, auto-continue, the messaging bridges, webhooks): each names
    /// the chat or profile it acts for.
    Daemon,
    /// A paired phone: every profile, as before profiles. The phone protocol
    /// gives a phone its list of profiles (#4595); this is where it will apply.
    Phone,
    /// A token from Settings > API server (also the CLI's and the MCP
    /// entries' link token): the profile it was minted for.
    ApiToken { profile: String },
    /// `nekko-agent` on the daemon's own wire (a private daemon it started):
    /// `--profile <name|id>`, else the profile active when it called.
    Cli { profile: String },
    /// Claude Code's tool bridge (`nekko-agent mcp --bridge`) for one chat.
    HarnessBridge { profile: String, chat: String },
    /// A chat's agent, or a sub-agent, calling back into the app (spawning a
    /// sub-agent, delegation targets, a decision, cloud pictures).
    Agent { profile: String, chat: String },
}

impl Caller {
    /// The one profile this caller is bound to; `None` for a caller that sees
    /// every profile.
    pub fn profile(&self) -> Option<&str> {
        match self {
            Caller::Window | Caller::LocalWebUi | Caller::Daemon | Caller::Phone => None,
            Caller::ApiToken { profile }
            | Caller::Cli { profile }
            | Caller::HarnessBridge { profile, .. }
            | Caller::Agent { profile, .. } => Some(profile),
        }
    }

    /// Whether this caller may act on chat `chat`: any chat for a caller
    /// that sees every profile, else only its own profile's.
    pub fn reaches(&self, profiles: &Profiles, chat: &str) -> bool {
        self.profile().is_none_or(|p| profiles.holds(p, chat))
    }
}

/// What a bound caller hears for a chat it may not reach: the same as for a
/// chat that does not exist.
pub const NOT_FOUND: &str = "Session not found";

/// Settings keys a bound caller never reads or changes: the profile list (its
/// names), which profile is active, and the API server's tokens, which open
/// other profiles.
const PERSON_SETTINGS: &[&str] = &["profiles", "activeProfileId", "apiServer", "apiTokens"];

/// Channels only the person reaches: the canary inventory's person-level
/// ones (routes/inventory.rs), which cross profiles or hand out access to
/// all of them (managing profiles, pairing a phone or another computer,
/// security, the API server's tokens, every profile's logs, processes and
/// terminals). Every served channel is classified (inventory_tests.rs).
pub fn person_only(channel: &str) -> bool {
    super::inventory::level(channel) == Some(super::inventory::Level::Person)
}

/// A chat id as the store mints it (`s_<base36 time>_<base64url>`), or an
/// agent command log's terminal id for one (`agent_<chat id>`).
fn chat_id_of(s: &str) -> Option<&str> {
    let id = s.strip_prefix(super::AGENT_PREFIX).unwrap_or(s);
    let rest = id.strip_prefix("s_")?;
    let (time, tail) = rest.split_once('_')?;
    let ok = id.len() <= 96
        && !time.is_empty()
        && time.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        && !tail.is_empty()
        && tail.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then_some(id)
}

/// Fields whose string value names a chat in a call's arguments.
const CHAT_FIELDS: &[&str] = &["sessionId", "chatId", "parentSessionId", "childId", "agentSessionId", "id"];

/// Which chats a bound caller's call or reply names, answered once per call.
struct Reach<'a> {
    profiles: &'a Profiles,
    profile: &'a str,
    seen: HashMap<String, bool>,
}

impl Reach<'_> {
    /// Whether `id` is a chat of this caller's profile.
    fn mine(&mut self, id: &str) -> bool {
        if let Some(&known) = self.seen.get(id) {
            return known;
        }
        let mine = self.profiles.holds(self.profile, id);
        self.seen.insert(id.to_string(), mine);
        mine
    }

    /// Whether string `s` in a call names a chat this caller may not reach:
    /// a chat-shaped id that is not its profile's, or (for a field that names
    /// a chat) any chat another profile holds.
    fn refuses(&mut self, s: &str, names_chat: bool) -> bool {
        if s.is_empty() || s.len() > 128 {
            return false;
        }
        if let Some(id) = chat_id_of(s) {
            return !self.mine(id);
        }
        let id = s.strip_prefix(super::AGENT_PREFIX).unwrap_or(s);
        names_chat && !self.mine(id) && self.profiles.located_elsewhere(self.profile, id)
    }

    fn scan(&mut self, v: &Value, depth: usize, names_chat: bool) -> bool {
        match v {
            Value::String(s) => self.refuses(s, names_chat),
            Value::Array(list) if depth < 4 => list.iter().any(|x| self.scan(x, depth + 1, names_chat)),
            Value::Object(o) if depth < 4 => {
                o.iter().any(|(k, x)| self.scan(x, depth + 1, CHAT_FIELDS.contains(&k.as_str()) || k == "ids"))
            }
            _ => false,
        }
    }

    /// `v` without what names another profile's chat: list entries that are
    /// such a chat's id or a record of one (`id`, `sessionId`,
    /// `agentSessionId`), and map entries keyed by one.
    fn redact(&mut self, v: &mut Value, depth: usize) {
        if depth > 8 {
            return;
        }
        match v {
            Value::Array(list) => {
                list.retain(|x| !self.foreign_entry(x));
                for x in list {
                    self.redact(x, depth + 1);
                }
            }
            Value::Object(o) => {
                o.retain(|k, _| chat_id_of(k).is_none_or(|id| self.mine(id)));
                for (_, x) in o.iter_mut() {
                    self.redact(x, depth + 1);
                }
            }
            _ => {}
        }
    }

    fn foreign_entry(&mut self, x: &Value) -> bool {
        let chat = match x {
            Value::String(s) => chat_id_of(s),
            Value::Object(o) => ["id", "sessionId", "agentSessionId"]
                .iter()
                .find_map(|k| o.get(*k).and_then(Value::as_str).and_then(chat_id_of)),
            _ => None,
        };
        chat.is_some_and(|id| !self.mine(id))
    }
}

/// Channels whose first argument makes a record stamped with its creator's
/// profile (`nekko_automation::json::creator_profile`).
const STAMPED: &[&str] = &["task:create", "workflow:create"];

/// Whether a call's arguments name a profile other than `profile` in a
/// `profileId` field (a new chat's, a settings scope's, a task's).
fn names_other_profile(v: &Value, profile: &str, depth: usize) -> bool {
    match v {
        Value::Object(o) if depth < 4 => o.iter().any(|(k, x)| {
            (k == "profileId" && x.as_str().is_some_and(|p| p != profile)) || names_other_profile(x, profile, depth + 1)
        }),
        Value::Array(list) if depth < 4 => list.iter().any(|x| names_other_profile(x, profile, depth + 1)),
        _ => false,
    }
}

/// Whether `s` reads as an absolute path: `C:\…` or `C:/…`, a UNC or device
/// path (`\\…`), or a Unix one (`/…`).
fn absolute_path(s: &str) -> bool {
    let b = s.as_bytes();
    s.len() <= 4096
        && (s.starts_with('/')
            || s.starts_with("\\\\")
            || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/')))
}

/// The strings in a call's arguments that read as absolute paths.
fn paths_in<'a>(v: &'a Value, depth: usize, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) if absolute_path(s) => out.push(s),
        Value::Array(list) if depth < 4 => list.iter().for_each(|x| paths_in(x, depth + 1, out)),
        Value::Object(o) if depth < 4 => o.values().for_each(|x| paths_in(x, depth + 1, out)),
        _ => {}
    }
}

/// The checks a bound caller's call passes before its handler runs, and the
/// context the handler runs in: `ctx` itself for a caller that sees every
/// profile, else a copy whose profiles are its own profile's view.
pub fn admit(ctx: &Ctx, caller: &Caller, channel: &str, args: &mut [Value]) -> Result<Option<Ctx>, String> {
    let Some(profile) = caller.profile() else { return Ok(None) };
    if ctx.profiles.find(profile).as_deref() != Some(profile) {
        // A token for a profile that was deleted reaches nothing.
        return Err(NOT_FOUND.into());
    }
    if person_only(channel) {
        return Err(format!("{channel} is only available in the app."));
    }
    if args.iter().any(|a| names_other_profile(a, profile, 0)) {
        return Err(format!("{channel}: no such profile"));
    }
    if channel == "settings:update"
        && let Some(Value::Object(patch)) = args.first()
        && PERSON_SETTINGS.iter().any(|k| patch.contains_key(*k))
    {
        return Err("These settings can only be changed in the app.".into());
    }
    let mut reach = Reach { profiles: &ctx.profiles, profile, seen: HashMap::new() };
    if args.iter().any(|a| reach.scan(a, 0, true)) {
        return Err(NOT_FOUND.into());
    }
    // A path into another profile's folders or data (`file:read`, `dir:list`,
    // `files:search`, a git folder): refused as a chat's tools are, by the
    // same deny set, without saying whose it is.
    let mut paths = Vec::new();
    for a in args.iter() {
        paths_in(a, 0, &mut paths);
    }
    if !paths.is_empty() {
        let deny = ctx.profiles.deny_for(profile);
        if paths.iter().any(|p| deny.denies(p).is_some()) {
            return Err(format!("{channel}: that path is outside what this profile may use."));
        }
    }
    // What it makes is its profile's: a scheduled task or workflow otherwise
    // takes the `activeProfileId` setting, which is not this caller's.
    if STAMPED.contains(&channel)
        && let Some(Value::Object(input)) = args.first_mut()
        && input.get("profileId").is_none_or(Value::is_null)
    {
        input.insert("profileId".into(), Value::String(profile.to_string()));
    }
    let mut bound = ctx.clone();
    bound.profiles = ctx.profiles.bound_to(profile);
    Ok(Some(bound))
}

/// A bound caller's reply without anything of another profile: no other
/// profile's chats in a list, and settings that name its own profile only.
pub fn redact(ctx: &Ctx, caller: &Caller, channel: &str, mut out: Value) -> Value {
    let Some(profile) = caller.profile() else { return out };
    if matches!(channel, "settings:get" | "settings:update" | "settings:reset")
        && let Value::Object(settings) = &mut out
    {
        own_settings(settings, profile);
    }
    Reach { profiles: &ctx.profiles, profile, seen: HashMap::new() }.redact(&mut out, 0);
    out
}

/// Settings as a caller bound to `profile` reads them: the profile list holds
/// its own entry, it is the active one, and the API server's tokens are gone.
fn own_settings(settings: &mut Map<String, Value>, profile: &str) {
    if let Some(Value::Array(list)) = settings.get_mut("profiles") {
        list.retain(|p| p.get("id").and_then(Value::as_str) == Some(profile));
    }
    if settings.contains_key("activeProfileId") {
        settings.insert("activeProfileId".into(), Value::String(profile.to_string()));
    }
    for key in ["apiServer", "apiTokens", nekko_settings::DEPENDENCY_PROJECTS] {
        settings.remove(key);
    }
}

/// Whether event `ev` reaches a socket bound to `profile`: one chat's agent
/// events, when the chat is that profile's. Events for everyone (settings,
/// downloads, terminals) name other profiles' chats and settings, so a bound
/// socket takes none. `seen` remembers each chat's answer for the socket.
pub fn event_reaches(
    profiles: &Arc<Profiles>,
    profile: &str,
    ev: &crate::hub::Event,
    seen: &mut HashMap<Arc<str>, bool>,
) -> bool {
    let crate::hub::Scope::Session { id, .. } = &ev.scope else { return false };
    if let Some(&known) = seen.get(id) {
        return known;
    }
    if seen.len() > 4096 {
        seen.clear();
    }
    // A chat is written before its first event, and keeps its profile.
    let mine = profiles.holds(profile, id);
    seen.insert(id.clone(), mine);
    mine
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chat_ids_are_recognized_as_the_store_mints_them() {
        assert_eq!(chat_id_of("s_mk2x9a_AbC-d_e"), Some("s_mk2x9a_AbC-d_e"));
        assert_eq!(chat_id_of("agent_s_mk2x9a_AbC"), Some("s_mk2x9a_AbC"));
        for not in ["", "s_", "s__x", "s_ABC_x", "s_abc_", "p_personal", "session", "s_abc_x y"] {
            assert_eq!(chat_id_of(not), None, "{not}");
        }
    }

    #[test]
    fn a_profile_id_field_naming_another_profile_is_found_at_any_depth() {
        assert!(names_other_profile(&json!({ "profileId": "p_home" }), "p_work", 0));
        assert!(names_other_profile(&json!([{ "task": { "profileId": "p_home" } }]), "p_work", 0));
        assert!(!names_other_profile(&json!({ "profileId": "p_work" }), "p_work", 0));
        assert!(!names_other_profile(&json!({ "profileId": null }), "p_work", 0));
    }

    #[test]
    fn a_bound_caller_reads_settings_that_name_its_profile_only() {
        let mut s = json!({
            "profiles": [{ "id": "p_home", "name": "Home" }, { "id": "p_work", "name": "Work" }],
            "activeProfileId": "p_home",
            "apiServer": { "token": "t" },
            "apiTokens": [{ "id": "p_home", "token": "h" }],
            "theme": "dark",
        });
        own_settings(s.as_object_mut().unwrap(), "p_work");
        assert_eq!(
            s,
            json!({ "profiles": [{ "id": "p_work", "name": "Work" }], "activeProfileId": "p_work", "theme": "dark" })
        );
    }

    #[test]
    fn who_is_bound() {
        assert_eq!(Caller::Window.profile(), None);
        assert_eq!(Caller::Phone.profile(), None);
        assert_eq!(Caller::Cli { profile: "p_w".into() }.profile(), Some("p_w"));
        assert_eq!(Caller::Agent { profile: "p_w".into(), chat: "s_1_a".into() }.profile(), Some("p_w"));
        assert!(person_only("profiles:sharedFolders"));
        assert!(person_only("remote:pairing"));
        assert!(!person_only("sessions:summaries"));
    }

    #[test]
    fn absolute_paths_are_recognised_in_any_form() {
        for path in ["C:\\Users\\a", "c:/Users/a", "\\\\?\\C:\\a", "\\\\server\\share", "/home/a"] {
            assert!(absolute_path(path), "{path}");
        }
        for not in ["", "w_personal", "s_mk1_a", "a/b", "C:", "https://x/y"] {
            assert!(!absolute_path(not), "{not}");
        }
        let (args, mut found) = (json!([{ "path": "/a" }, ["C:\\b"], "rel"]), Vec::new());
        paths_in(&args, 0, &mut found);
        assert_eq!(found, ["/a", "C:\\b"]);
    }
}
