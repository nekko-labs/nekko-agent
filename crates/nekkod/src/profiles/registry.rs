//! [`Profiles`]: which profiles there are, and each one's [`ProfileStores`].
//!
//! Until the migration gives each profile its own folder, the daemon runs the
//! flat layout: one store set, opened from the one [`ProfileScope`] (the data
//! folder), which every profile maps to. Routing already goes through here, so
//! when the stores split nothing that reads a chat, a setting or a log has to
//! learn where they are.
//!
//! The list comes from settings (`profiles` and `activeProfileId`), as the
//! renderer reads it (apps/desktop/src/renderer/profiles.ts): with no list the
//! one profile is the implicit Personal, `p_personal`; a chat with no
//! `profileId`, or one naming a profile that is gone, belongs to the first.

use super::ProfileScope;
use nekko_store::SessionStore;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

/// The implicit profile when settings list none (`DEFAULT_PROFILE` in
/// apps/desktop/src/renderer/profiles.ts): everything a user had before profiles.
pub const DEFAULT_PROFILE_ID: &str = "p_personal";

/// One profile's stores: everything a chat, a turn or a tool of that profile
/// reads and writes. Opened from [`ProfileStores::scope`] and nothing else.
pub struct ProfileStores {
    /// The folder they were opened from.
    pub scope: ProfileScope,
    /// The chats (`sessions/`).
    pub sessions: Arc<SessionStore>,
    /// Pending changes the agent's file tools recorded (`changes/`).
    pub changes: Arc<nekko_tools::ChangeTracker>,
    /// settings.json.
    pub settings: Arc<crate::settings::Settings>,
    /// The chats' agent command logs.
    pub agent_logs: Arc<crate::agent_logs::AgentLogs>,
    /// `agent_watch` and its scheduler (`agent-watches.json`).
    pub watches: Arc<crate::watches::Watches>,
    /// The person's to-dos, notes and reminders (`todos.json`).
    pub todos: Arc<crate::todos::Todos>,
    /// Usage and reply accounting and the limit state (`usage.jsonl`, `replies.jsonl`).
    pub accounts: Arc<crate::accounts::Accounts>,
    /// The profile's sign-ins (`oauth:*`, a subscription provider's token).
    pub oauth: Arc<crate::oauth::OAuth>,
    /// The profile's connector accounts: sign-ins with Google, Microsoft, Jira, Linear, Trello and Discord (`connectorAccount:*`).
    pub connector_accounts: Arc<crate::connector_accounts::ConnectorAccounts>,
    /// The profile's MCP servers: started with its settings and tokens, called
    /// by its chats' turns, never shared with another profile.
    pub mcp: Arc<crate::mcp::Mcp>,
    /// The profile's scheduled tasks, workflows and training runs, and their
    /// schedulers: a run's chat is made in this profile.
    pub automation: Arc<crate::automation::Automation>,
    /// The profile's saved notes, skills, comments, designs and linked files,
    /// and the index of its folders.
    pub workspace: Arc<crate::workspace::Workspace>,
    /// The profile's own Nekko Cloud sign-in (decision 0131): `cloud/` in its
    /// folder, its keys in its vault namespace, its sync into its own chats
    /// and its own Relay account channel (profile_cloud.rs).
    pub cloud: Arc<nekko_cloud::Cloud>,
    /// The profile's connected computers (decision 0131): `computers.json`,
    /// `computers-secrets.json` and `computers/` in its folder, their Model
    /// Servers in its settings only; what its chats may delegate to.
    pub computers: Arc<crate::computers::Computers>,
}

/// Where the profiles' stores are.
enum Layout {
    /// Before the migration: one store set, every profile's.
    Flat(Arc<ProfileStores>),
    /// After it (layout 2): a store set per profile id, each opened from its
    /// own folder. A listed profile with none yet (made since the start) is
    /// opened when first asked for.
    PerProfile(RwLock<HashMap<String, Arc<ProfileStores>>>),
}

/// Opens a listed profile's stores from its own folder (main.rs).
pub type Opener = Arc<dyn Fn(&str) -> Arc<ProfileStores> + Send + Sync>;

/// What every view of the profiles shares: the stores and the list.
struct Shared {
    layout: Layout,
    /// Where the list is read: settings.json in the flat layout, its machine
    /// keys (`profiles`, `activeProfileId`) in layout 2.
    registry: Arc<nekko_settings::SettingsStore>,
    /// How a profile made after the start gets its stores (layout 2).
    opener: std::sync::OnceLock<Opener>,
    /// A profile being opened by [`Profiles::opener`]: one cell each, so it
    /// opens once, outside the stores' lock (its files, its schedulers), and
    /// a second caller for it waits for that one alone.
    opening: std::sync::Mutex<HashMap<String, Arc<std::sync::OnceLock<Arc<ProfileStores>>>>>,
    /// Files no chat's tools may reach with a store set per profile
    /// ([`Profiles::deny_always`]).
    always_denied: std::sync::Mutex<Vec<String>>,
}

/// The profiles and their stores (spec/platform/profiles.md, "Enforcement" 1).
///
/// The daemon holds the whole view, which sees every profile. A caller bound
/// to one profile (an API token, the CLI, an agent: routes/callers.rs) gets a
/// view of that profile alone ([`Profiles::bound_to`]): its "active" profile
/// is that one, its list names only that one, [`Profiles::each`] is that
/// one's stores, and another profile's chat is located in it as no chat at
/// all. The same stores sit behind both views.
pub struct Profiles {
    shared: Arc<Shared>,
    /// `Some` in a view bound to one profile.
    bound: Option<String>,
}

impl Profiles {
    /// The flat layout: every profile's stores are `stores`.
    pub fn flat(stores: Arc<ProfileStores>) -> Arc<Self> {
        let registry = stores.settings.store.clone();
        Self::over(Shared {
            layout: Layout::Flat(stores),
            registry,
            opener: Default::default(),
            opening: Default::default(),
            always_denied: Default::default(),
        })
    }

    /// Layout 2: a store set per profile id, the list read from `registry`.
    pub fn per_profile(
        registry: Arc<nekko_settings::SettingsStore>,
        sets: HashMap<String, Arc<ProfileStores>>,
    ) -> Arc<Self> {
        Self::over(Shared {
            layout: Layout::PerProfile(RwLock::new(sets)),
            registry,
            opener: Default::default(),
            opening: Default::default(),
            always_denied: Default::default(),
        })
    }

    fn over(shared: Shared) -> Arc<Self> {
        Arc::new(Self { shared: Arc::new(shared), bound: None })
    }

    pub fn is_bound(&self) -> bool {
        self.bound.is_some()
    }

    /// A view of `profile` alone, over the same stores: what a caller bound
    /// to that profile acts through. `profile` is a listed one: the callers
    /// are refused before a view is made for an id that is not (callers.rs).
    pub fn bound_to(&self, profile: &str) -> Arc<Self> {
        Arc::new(Self { shared: self.shared.clone(), bound: Some(profile.to_string()) })
    }

    /// How a profile made after the start is opened (layout 2): its folder,
    /// its stores, and whatever the daemon starts for each profile. Until it
    /// is set, such a profile reads as the first one.
    pub fn set_opener(&self, opener: Opener) {
        let _ = self.shared.opener.set(opener);
    }

    /// Whether every profile shares the one store set (layout 1).
    pub fn is_flat(&self) -> bool {
        matches!(self.shared.layout, Layout::Flat(_))
    }

    /// A deleted profile's stores are dropped (layout 2), so nothing reaches
    /// its folder through them again; returned for the caller to stop.
    pub fn forget(&self, profile: &str) -> Option<Arc<ProfileStores>> {
        match &self.shared.layout {
            Layout::Flat(_) => None,
            Layout::PerProfile(sets) => sets.write().unwrap_or_else(|e| e.into_inner()).remove(profile),
        }
    }

    fn sets(&self) -> Option<std::sync::RwLockReadGuard<'_, HashMap<String, Arc<ProfileStores>>>> {
        match &self.shared.layout {
            Layout::Flat(_) => None,
            Layout::PerProfile(sets) => Some(sets.read().unwrap_or_else(|e| e.into_inner())),
        }
    }

    /// The profile ids, in the user's order; never empty. A bound view lists
    /// its own profile only.
    pub fn ids(&self) -> Vec<String> {
        match &self.bound {
            Some(p) => vec![p.clone()],
            None => self.all_ids(),
        }
    }

    /// Every listed profile, whatever the view: for reading which profile a
    /// chat belongs to, which never depends on who asks.
    fn all_ids(&self) -> Vec<String> {
        ids_of(&self.shared.registry.shared())
    }

    /// The listed profile `name_or_id` names: its id, or its name in any
    /// case (`nekko-agent --profile Work`). `None` for no such profile. A
    /// bound view finds its own profile only.
    pub fn find(&self, name_or_id: &str) -> Option<String> {
        let wanted = name_or_id.trim();
        let settings = self.shared.registry.shared();
        let named = settings
            .get("profiles")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|p| p.get("name").and_then(Value::as_str).is_some_and(|n| n.trim().eq_ignore_ascii_case(wanted)))
            .and_then(|p| p.get("id").and_then(Value::as_str))
            .map(str::to_string);
        let id = self.all_ids().into_iter().find(|id| id == wanted).or(named)?;
        self.bound.as_deref().is_none_or(|b| b == id).then_some(id)
    }

    /// The active profile: the one new top-level chats are made in and
    /// Settings shows. A bound view's is its own profile.
    pub fn active(&self) -> String {
        match &self.bound {
            Some(p) => p.clone(),
            None => active_of(&self.shared.registry.shared()),
        }
    }

    /// The profile a chat whose `profileId` field is `field` belongs to: that
    /// one when it is listed, else the first.
    pub fn profile_of(&self, field: Option<&Value>) -> String {
        profile_of(&self.all_ids(), field.and_then(Value::as_str))
    }

    /// `profile`'s stores. An unlisted id gets the first profile's, as its
    /// chats would. A bound view only ever hands out its own profile's.
    pub fn stores(&self, profile: &str) -> Arc<ProfileStores> {
        match &self.bound {
            Some(p) => self.stores_unbound(p),
            None => self.stores_unbound(profile),
        }
    }

    fn stores_unbound(&self, profile: &str) -> Arc<ProfileStores> {
        let sets = match &self.shared.layout {
            Layout::Flat(set) => return set.clone(),
            Layout::PerProfile(sets) => sets,
        };
        if let Some(set) = self.sets().and_then(|s| s.get(profile).cloned()) {
            return set;
        }
        let ids = self.all_ids();
        if ids.iter().any(|id| id == profile)
            && let Some(open) = self.shared.opener.get()
        {
            // A profile made since the start: its own folder, never another's.
            let cell = self
                .shared
                .opening
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry(profile.to_string())
                .or_default()
                .clone();
            let set = cell.get_or_init(|| open(profile)).clone();
            let mut sets = sets.write().unwrap_or_else(|e| e.into_inner());
            return sets.entry(profile.to_string()).or_insert(set).clone();
        }
        let sets = self.sets().expect("layout 2");
        ids.iter()
            .find_map(|id| sets.get(id))
            .or_else(|| sets.values().next())
            .cloned()
            .expect("at least one profile's stores")
    }

    /// The active profile and its stores: for what the user asks of the app
    /// itself, outside any chat (Settings, a new chat, the usage screen).
    pub fn active_stores(&self) -> (String, Arc<ProfileStores>) {
        let id = self.active();
        let stores = self.stores(&id);
        (id, stores)
    }

    /// The stores of the profile that holds chat `chat_id`: those a route
    /// acting on the chat reads and writes. A chat no profile holds gets the
    /// active profile's, where it reads as "not found" as before. Reads no
    /// chat file in the flat layout.
    pub fn stores_of(&self, chat_id: &str) -> Arc<ProfileStores> {
        match &self.shared.layout {
            Layout::Flat(set) => set.clone(),
            Layout::PerProfile(_) => self.locate(chat_id).1,
        }
    }

    /// The profile chat `chat_id` belongs to, and its stores. A chat no
    /// profile holds gets the active profile. In a bound view another
    /// profile's chat is located as one its own profile does not hold.
    pub fn locate(&self, chat_id: &str) -> (String, Arc<ProfileStores>) {
        let (owner, stores) = self.locate_unbound(chat_id);
        match &self.bound {
            Some(p) if *p != owner => (p.clone(), self.stores_unbound(p)),
            _ => (owner, stores),
        }
    }

    /// Whether `chat_id` is a chat of `profile`, whoever asks.
    pub fn holds(&self, profile: &str, chat_id: &str) -> bool {
        let (owner, stores) = self.locate_unbound(chat_id);
        owner == profile && stores.sessions.meta(chat_id).is_some()
    }

    /// Whether `chat_id` is a chat some profile other than `profile` holds.
    pub fn located_elsewhere(&self, profile: &str, chat_id: &str) -> bool {
        let (owner, stores) = self.locate_unbound(chat_id);
        owner != profile && stores.sessions.meta(chat_id).is_some()
    }

    fn locate_unbound(&self, chat_id: &str) -> (String, Arc<ProfileStores>) {
        match &self.shared.layout {
            Layout::Flat(set) => {
                let field = set.sessions.meta(chat_id).and_then(|m| m.get("profileId").cloned());
                let profile = match field {
                    Some(field) => self.profile_of(Some(&field)),
                    None if set.sessions.meta(chat_id).is_some() => self.profile_of(None),
                    None => self.active(),
                };
                (profile, set.clone())
            }
            Layout::PerProfile(_) => {
                // Only listed profiles: a deleted one's chats answer as no chat.
                // Every listed one, whoever asks: a bound view's list is its own.
                let ids = self.all_ids();
                let found = self.sets().and_then(|sets| {
                    ids.iter().find_map(|id| {
                        sets.get(id)
                            .filter(|set| set.sessions.meta(chat_id).is_some())
                            .map(|set| (id.clone(), set.clone()))
                    })
                });
                found.unwrap_or_else(|| self.active_stores())
            }
        }
    }

    /// The stores holding chat `chat_id` when it is `profile`'s, else `None`:
    /// how a tool acting for a chat in `profile` looks up another chat by an
    /// id a model gave it. Another profile's chat reads as no chat at all.
    pub fn find_in(&self, profile: &str, chat_id: &str) -> Option<Arc<ProfileStores>> {
        if self.bound.as_deref().is_some_and(|b| b != profile) {
            return None;
        }
        let (owner, stores) = self.locate_unbound(chat_id);
        (owner == profile && stores.sessions.meta(chat_id).is_some()).then_some(stores)
    }

    /// Deny `files` to every chat once each profile has its own folder:
    /// files at the machine level holding every profile's secrets (a dev
    /// build's keystore stand-ins, `keys::stand_in_files`), which no chat
    /// should read raw. The flat layout has no namespaces to keep apart.
    pub fn deny_always(&self, files: Vec<String>) {
        *self.shared.always_denied.lock().unwrap_or_else(|e| e.into_inner()) = files;
    }

    /// What the tools of a chat in `profile` may never reach, whatever the
    /// sandbox mode or an approval says (`ToolContext::deny`): every other
    /// profile's own folder and the folders (`workspaces`) only other profiles
    /// list. A root that would also cover this profile's folder or one of its
    /// folders is left out: what the profile lists stays its own. With a
    /// folder per profile, also the [`Profiles::deny_always`] files. In the
    /// flat layout every profile shares the one folder and one settings
    /// file, so the set is empty.
    pub fn deny_for(&self, profile: &str) -> nekko_tools::DenySet {
        // Whoever asks: a bound view's own list names one profile only.
        let own = self.stores_unbound(profile);
        let mut own_paths: Vec<String> = workspace_paths(&own.settings.store.shared());
        own_paths.push(own.scope.dir().to_string_lossy().into_owned());
        let covers_own = |root: &str| -> bool {
            own_paths.iter().any(|p| nekko_tools::DenySet::from_roots([(root, None)]).denies(p).is_some())
        };
        let mut deny = nekko_tools::DenySet::new();
        let mut seen: Vec<String> = Vec::new();
        for other in self.all_ids().into_iter().filter(|id| id != profile) {
            let stores = self.stores_unbound(&other);
            let mut roots = vec![stores.scope.dir().to_string_lossy().into_owned()];
            roots.extend(workspace_paths(&stores.settings.store.shared()));
            for root in roots {
                if seen.contains(&root) || own_paths.contains(&root) || covers_own(&root) {
                    continue;
                }
                deny.add(&root, Some(other.clone()));
                seen.push(root);
            }
        }
        if matches!(self.shared.layout, Layout::PerProfile(_)) {
            for file in self.shared.always_denied.lock().unwrap_or_else(|e| e.into_inner()).iter() {
                deny.add(file, None);
            }
        }
        deny
    }

    /// Every listed profile's store set once, in the user's order: for what
    /// has to see every profile (the mixed wall's chat list, a restart's
    /// recovery, the wipe). One in the flat layout. Settings' list is the
    /// authority: a profile deleted there is left out. A bound view's own
    /// profile's only.
    pub fn each(&self) -> Vec<Arc<ProfileStores>> {
        if let Some(p) = &self.bound {
            return vec![self.stores_unbound(p)];
        }
        match &self.shared.layout {
            Layout::Flat(set) => vec![set.clone()],
            Layout::PerProfile(_) => {
                let ids = self.ids();
                let sets = self.sets().expect("layout 2");
                let mut out: Vec<Arc<ProfileStores>> = Vec::new();
                for set in ids.iter().filter_map(|id| sets.get(id)) {
                    if !out.iter().any(|o| Arc::ptr_eq(o, set)) {
                        out.push(set.clone());
                    }
                }
                out
            }
        }
    }

    /// The settings store the list and the active profile are read from.
    pub fn registry_store(&self) -> &Arc<nekko_settings::SettingsStore> {
        &self.shared.registry
    }
}

/// The paths of the folders (`workspaces`) `settings` lists.
fn workspace_paths(settings: &Value) -> Vec<String> {
    let list = settings.get("workspaces").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter_map(|w| w.get("path").and_then(Value::as_str))
        .filter(|p| !p.trim().is_empty())
        .map(str::to_string)
        .collect()
}

/// The listed profile ids in `settings`, or the implicit one (`profilesOf`).
pub fn ids_of(settings: &Value) -> Vec<String> {
    let ids: Vec<String> = settings
        .get("profiles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| p.get("id").and_then(Value::as_str))
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .collect();
    if ids.is_empty() { vec![DEFAULT_PROFILE_ID.to_string()] } else { ids }
}

/// `activeProfile`: `activeProfileId` when it is listed, else the first.
pub fn active_of(settings: &Value) -> String {
    profile_of(&ids_of(settings), settings.get("activeProfileId").and_then(Value::as_str))
}

/// `profileOfChat`: `field` when it is one of `ids`, else the first.
fn profile_of(ids: &[String], field: Option<&str>) -> String {
    field
        .and_then(|f| ids.iter().find(|id| id.as_str() == f))
        .or_else(|| ids.first())
        .cloned()
        .unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_list_and_the_active_profile_read_as_the_renderer_reads_them() {
        assert_eq!(ids_of(&json!({})), vec![DEFAULT_PROFILE_ID]);
        assert_eq!(ids_of(&json!({ "profiles": [] })), vec![DEFAULT_PROFILE_ID]);
        let two =
            json!({ "profiles": [{ "id": "p_a" }, { "name": "no id" }, { "id": "p_b" }], "activeProfileId": "p_b" });
        assert_eq!(ids_of(&two), vec!["p_a", "p_b"]);
        assert_eq!(active_of(&two), "p_b");
        assert_eq!(active_of(&json!({ "profiles": [{ "id": "p_a" }], "activeProfileId": "p_gone" })), "p_a");
        assert_eq!(active_of(&json!({})), DEFAULT_PROFILE_ID);
        let ids = ids_of(&two);
        assert_eq!(profile_of(&ids, Some("p_b")), "p_b");
        assert_eq!(profile_of(&ids, Some("p_gone")), "p_a", "a deleted profile's chat belongs to the first");
        assert_eq!(profile_of(&ids, None), "p_a");
    }

    /// A store set opened from `dir`, holding chats `chats` (`(id, profileId)`).
    pub(crate) fn stores_at(dir: &std::path::Path, chats: &[(&str, Option<&str>)]) -> Arc<ProfileStores> {
        stores_in(dir, ProfileScope::flat(dir), chats)
    }

    /// [`stores_at`] for profile `id` with a folder of its own under `data` (layout 2).
    pub(crate) fn profile_stores_at(
        data: &std::path::Path,
        id: &str,
        chats: &[(&str, Option<&str>)],
    ) -> Arc<ProfileStores> {
        let scope = ProfileScope::of(&crate::profiles::MachineDir::new(data), id, false);
        std::fs::create_dir_all(scope.dir()).unwrap();
        stores_in(data, scope, chats)
    }

    fn stores_in(data: &std::path::Path, scope: ProfileScope, chats: &[(&str, Option<&str>)]) -> Arc<ProfileStores> {
        let hub = crate::hub::Hub::new();
        let machine = crate::profiles::MachineDir::new(data);
        let dir = scope.dir().to_path_buf();
        let dir = dir.as_path();
        let sessions = Arc::new(SessionStore::new(scope.dir()));
        std::fs::create_dir_all(sessions.dir()).unwrap();
        for (id, profile) in chats {
            let mut chat = json!({ "id": id, "title": id, "updatedAt": 1, "messages": [] });
            if let Some(p) = profile {
                chat["profileId"] = json!(p);
            }
            std::fs::write(sessions.dir().join(format!("{id}.json")), chat.to_string()).unwrap();
        }
        let settings = crate::settings::Settings::open(&machine, &scope, hub.clone());
        let read: crate::agent_logs::ReadSettings = Arc::new(|| Value::Null);
        let accounts = Arc::new(crate::accounts::Accounts::new(dir.to_path_buf(), hub.clone(), settings.store.clone()));
        let hub2 = hub.clone();
        let todos = crate::todos::Todos::new(scope.dir(), hub.clone());
        let cloud = crate::profile_cloud::open(
            &machine,
            &scope,
            sessions.clone(),
            &settings,
            &hub,
            "http://127.0.0.1:9",
            &Arc::default(),
            todos.clone(),
        );
        let computers = crate::computers::Computers::of_scope(&machine, &scope, hub.clone(), settings.clone());
        Arc::new(ProfileStores {
            cloud,
            computers,
            changes: Arc::new(nekko_tools::ChangeTracker::persistent(sessions.clone())),
            agent_logs: crate::agent_logs::AgentLogs::new(&scope, sessions.clone(), read, hub.clone()),
            watches: crate::watches::Watches::new(&scope, sessions.clone(), hub.clone()),
            todos,
            mcp: Arc::default(),
            workspace: Arc::new(crate::workspace::Workspace::new(
                scope.clone(),
                machine.clone(),
                Some("http://127.0.0.1:9"),
            )),
            automation: Arc::new(crate::automation::Automation::new(sessions.clone(), settings.clone(), hub.clone())),
            oauth: crate::oauth::OAuth::new(
                dir.to_path_buf(),
                settings.store.clone(),
                accounts.clone(),
                hub,
                true,
                crate::oauth::Endpoints::default(),
            ),
            connector_accounts: crate::connector_accounts::ConnectorAccounts::for_test(
                dir,
                settings.store.clone(),
                hub2,
            ),
            accounts,
            settings,
            sessions,
            scope,
        })
    }

    #[test]
    fn the_flat_layout_gives_every_profile_the_one_store_set_and_reads_the_chat_s_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let set = stores_at(tmp.path(), &[("s_work", Some("p_work")), ("s_old", None), ("s_gone", Some("p_gone"))]);
        set.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }], "activeProfileId": "p_work" }))
            .unwrap();
        let profiles = Profiles::flat(set.clone());
        assert_eq!(profiles.ids(), vec!["p_home", "p_work"]);
        assert_eq!(profiles.active(), "p_work");
        assert_eq!(profiles.locate("s_work").0, "p_work");
        assert_eq!(profiles.locate("s_old").0, "p_home", "a chat from before profiles is the first profile's");
        assert_eq!(profiles.locate("s_gone").0, "p_home", "a deleted profile's chat is the first profile's");
        assert_eq!(profiles.locate("s_never").0, "p_work", "an unknown chat reads in the active profile");
        for id in ["s_work", "s_old", "s_never"] {
            assert!(Arc::ptr_eq(&profiles.stores_of(id), &set));
            assert!(Arc::ptr_eq(&profiles.locate(id).1, &set));
        }
        assert!(Arc::ptr_eq(&profiles.stores("p_home"), &profiles.stores("p_work")));
        assert_eq!(profiles.each().len(), 1);
    }

    #[test]
    fn a_chat_s_tools_are_denied_other_profiles_folders_but_never_its_own() {
        let root = tempfile::tempdir().unwrap();
        let path = |name: &str| {
            let p = root.path().join(name);
            std::fs::create_dir_all(&p).unwrap();
            p.to_string_lossy().into_owned()
        };
        let (home_dir, work_dir) = (path("profiles/p_home"), path("profiles/p_work"));
        let (shared, theirs, parent, inside) = (path("shared"), path("theirs"), path("code"), path("code/mine"));
        let home = stores_at(std::path::Path::new(&home_dir), &[]);
        let work = stores_at(std::path::Path::new(&work_dir), &[]);
        let list = |paths: &[&str]| json!(paths.iter().map(|p| json!({ "id": p, "path": p })).collect::<Vec<_>>());
        home.settings
            .store
            .update(&json!({
                "profiles": [{ "id": "p_home" }, { "id": "p_work" }],
                "activeProfileId": "p_home",
                "workspaces": list(&[&shared, &inside]),
            }))
            .unwrap();
        work.settings.store.update(&json!({ "workspaces": list(&[&shared, &theirs, &parent]) })).unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work.clone())]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);

        let deny = profiles.deny_for("p_home");
        assert!(deny.denies(&format!("{work_dir}/sessions/s.json")).is_some(), "the other profile's folder");
        assert_eq!(deny.denies(&format!("{theirs}/a.txt")).and_then(|h| h.owner), Some("p_work".to_string()));
        for own in [&home_dir, &shared, &inside] {
            assert!(deny.denies(own).is_none(), "{own} is this profile's own");
        }
        assert!(deny.denies(&parent).is_none(), "a root above one of this profile's folders is left out");

        let one = stores_at(root.path(), &[]);
        one.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }], "workspaces": list(&[&theirs]) }))
            .unwrap();
        let flat = Profiles::flat(one);
        assert!(flat.deny_for("p_work").is_empty(), "the flat layout denies nothing");

        // #4615: the machine-level keystore stand-ins hold every profile's
        // secrets, so every chat is denied them, its own profile's included.
        let machine = crate::profiles::MachineDir::new(root.path());
        let files: Vec<String> =
            crate::keys::stand_in_files(&machine).iter().map(|p| p.to_string_lossy().into_owned()).collect();
        assert!(files.iter().any(|f| f.ends_with("settings-keystore.json")));
        assert!(files.iter().any(|f| f.ends_with("tokens-keystore.json")));
        profiles.deny_always(files.clone());
        for profile in ["p_home", "p_work"] {
            let deny = profiles.deny_for(profile);
            for file in &files {
                assert!(deny.denies(file).is_some(), "{profile} may read {file}");
            }
            assert!(deny.denies(&home_dir).is_none() || profile == "p_work", "its own folder stays reachable");
        }
        flat.deny_always(files);
        assert!(flat.deny_for("p_work").is_empty(), "the flat layout has no namespaces to keep apart");
    }

    #[test]
    fn with_a_store_set_per_profile_a_chat_is_found_only_in_its_own() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let home = stores_at(a.path(), &[("s_home", Some("p_home"))]);
        let work = stores_at(b.path(), &[("s_work", Some("p_work"))]);
        home.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }], "activeProfileId": "p_home" }))
            .unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work.clone())]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);
        let (id, stores) = profiles.locate("s_work");
        assert_eq!(id, "p_work");
        assert!(Arc::ptr_eq(&stores, &work));
        assert!(stores.sessions.get("s_home").is_none(), "the other profile's chat is not in this one's store");
        assert!(Arc::ptr_eq(&profiles.stores_of("s_home"), &home));
        assert!(Arc::ptr_eq(&profiles.stores_of("s_nowhere"), &home), "the active profile's");
        assert!(Arc::ptr_eq(&profiles.stores("p_unlisted"), &home), "the first profile's");
        assert_eq!(profiles.each().len(), 2);
        // A chat's turn reads its own profile's settings (settings::of_chat), never the active one's.
        work.settings.store.update(&json!({ "defaultChatMode": "yolo" })).unwrap();
        let mode = |chat: &str| profiles.stores_of(chat).settings.store.get()["defaultChatMode"].clone();
        assert_eq!(mode("s_work"), json!("yolo"));
        assert_ne!(mode("s_home"), json!("yolo"));
    }

    #[test]
    fn a_deleted_profile_s_stores_are_left_out_and_a_new_one_opens_once() {
        let (a, b, c) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let home = stores_at(a.path(), &[("s_home", Some("p_home"))]);
        let gone = stores_at(b.path(), &[("s_gone", Some("p_gone"))]);
        home.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_new" }], "activeProfileId": "p_home" }))
            .unwrap();
        // p_gone has stores (deleted since they opened) but settings no longer list it.
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_gone".to_string(), gone.clone())]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);
        assert!(profiles.each().iter().all(|s| !Arc::ptr_eq(s, &gone)), "a deleted profile is not in each()");
        assert_eq!(profiles.locate("s_gone").0, "p_home", "a deleted profile's chat routes nowhere");
        // A listed profile with no stores yet opens through the opener, once, outside the lock.
        let opened = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (n, dir, weak) = (opened.clone(), c.path().to_path_buf(), Arc::downgrade(&profiles));
        profiles.set_opener(Arc::new(move |_id: &str| {
            n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            // The stores' lock is free meanwhile: reading another profile does not deadlock.
            let _ = weak.upgrade().map(|p| p.stores("p_home"));
            stores_at(&dir, &[])
        }));
        let first = profiles.stores("p_new");
        assert!(Arc::ptr_eq(&first, &profiles.stores("p_new")));
        assert_eq!(opened.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(profiles.each().len(), 2);
    }

    /// Two profiles in the flat layout (one store set), each with a chat.
    fn two_profiles_flat(dir: &std::path::Path) -> (Arc<Profiles>, Arc<ProfileStores>) {
        let set = stores_at(dir, &[("s_home", Some("p_home")), ("s_work", Some("p_work")), ("s_kid", Some("p_work"))]);
        set.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }], "activeProfileId": "p_home" }))
            .unwrap();
        (Profiles::flat(set.clone()), set)
    }

    /// A caller bound to one profile (routes/callers.rs) acts through a view
    /// of it alone: its active profile, its list, its stores, and another
    /// profile's chat located as one it does not hold.
    #[test]
    fn a_bound_view_sees_its_own_profile_alone() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let home = stores_at(a.path(), &[("s_home", Some("p_home"))]);
        let work = stores_at(b.path(), &[("s_work", Some("p_work"))]);
        home.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home", "name": "Home" }, { "id": "p_work", "name": "Work" }], "activeProfileId": "p_home" }))
            .unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work.clone())]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);
        let view = profiles.bound_to("p_work");
        assert_eq!(view.active(), "p_work");
        assert_eq!(view.ids(), vec!["p_work"]);
        assert!(view.each().iter().all(|s| Arc::ptr_eq(s, &work)) && view.each().len() == 1);
        assert!(Arc::ptr_eq(&view.stores("p_home"), &work), "never another profile's stores");
        assert!(Arc::ptr_eq(&view.stores_of("s_home"), &work), "Home's chat is located where it is not");
        assert!(view.find_in("p_home", "s_home").is_none());
        assert!(view.find_in("p_work", "s_work").is_some());
        assert_eq!(view.locate("s_home").0, "p_work");
        // Which profile holds a chat does not depend on who asks.
        assert!(view.holds("p_home", "s_home") && !view.holds("p_work", "s_home"));
        assert!(view.located_elsewhere("p_work", "s_home"));
        // Names and ids resolve, the view's own profile only.
        assert_eq!(profiles.find("work").as_deref(), Some("p_work"));
        assert_eq!(profiles.find(" HOME ").as_deref(), Some("p_home"));
        assert_eq!(profiles.find("p_home").as_deref(), Some("p_home"));
        assert_eq!(profiles.find("nope"), None);
        assert_eq!(view.find("Home"), None);
        assert_eq!(view.find("Work").as_deref(), Some("p_work"));
        // The deny set is the same whoever asks.
        assert_eq!(view.deny_for("p_work").is_empty(), profiles.deny_for("p_work").is_empty());
    }

    #[test]
    fn a_tool_in_one_profile_finds_no_chat_of_another_even_in_the_flat_layout() {
        let tmp = tempfile::tempdir().unwrap();
        let (profiles, _) = two_profiles_flat(tmp.path());
        assert!(profiles.find_in("p_work", "s_kid").is_some(), "its own profile's chat");
        assert!(profiles.find_in("p_home", "s_kid").is_none(), "another profile's chat is no chat at all");
        assert!(profiles.find_in("p_work", "s_home").is_none());
        assert!(profiles.find_in("p_home", "s_never").is_none());
        // The same with a store set per profile.
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let home = stores_at(a.path(), &[("s_home", Some("p_home"))]);
        let work = stores_at(b.path(), &[("s_work", Some("p_work"))]);
        home.settings.store.update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }] })).unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work)]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);
        assert!(profiles.find_in("p_work", "s_work").is_some());
        assert!(profiles.find_in("p_home", "s_work").is_none());
    }

    #[tokio::test]
    async fn each_profile_syncs_and_runs_only_its_own_mcp_servers() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let home = stores_at(a.path(), &[("s_home", Some("p_home"))]);
        let work = stores_at(b.path(), &[("s_work", Some("p_work"))]);
        home.settings.store.update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }] })).unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work.clone())]);
        let profiles = Profiles::per_profile(home.settings.store.clone(), sets);
        // A Work chat's turn syncs Work's servers (turns.rs: `shared.stores.mcp`).
        let config = json!([{ "id": "work_only", "name": "W", "command": "definitely-not-a-real-mcp-server-binary", "args": [], "enabled": true }]);
        let snap = profiles.stores_of("s_work").mcp.sync(&config).await;
        assert!(snap["servers"].get("work_only").is_some());
        assert_eq!(
            profiles.stores_of("s_home").mcp.snapshot()["servers"],
            json!({}),
            "Home runs none of Work's servers"
        );
        // Home syncing its own (empty) list stops nothing of Work's.
        profiles.stores_of("s_home").mcp.sync(&json!([])).await;
        assert!(work.mcp.snapshot()["servers"].get("work_only").is_some());
        work.mcp.stop_all();
    }
}
