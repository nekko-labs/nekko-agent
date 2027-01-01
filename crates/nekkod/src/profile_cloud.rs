//! Nekko Cloud per profile (decision 0131, spec/platform/profiles.md slice 4).
//!
//! Each profile's [`ProfileStores`] holds its own [`Cloud`]: `cloud/` in the
//! profile's folder, its token, device key and keyrings in the profile's vault
//! namespace (keys.rs), its sync reading and writing only that profile's
//! chats and saved prompts, and its own Relay account channel, opened with a
//! ticket from its own sign-in. A nudge on one account's channel therefore
//! reaches only the `Cloud` of the profile signed in to that account, and the
//! pass it starts pulls into that profile's chats.
//!
//! - **One account, one profile.** A sign-in to an account another profile on
//!   this computer already uses is refused ([`account_guard`]), and the
//!   session it made is ended.
//! - **What the window reads.** `cloud:*`, `sync:*`, `org:*`, `fleet:*`,
//!   `chatGroups:*` and `library:sync` act on the active profile's `Cloud`;
//!   only the active profile's `cloud:status` events reach the window, and
//!   switching profile publishes the newly active one's status.
//! - **This computer's own.** Remote access (its fleet gate and Relay
//!   tickets), the `reach` record, this computer's CI runners and the runner
//!   picker are machine level and stay with the legacy profile's account (the
//!   one the migration gave everything from before profiles).
//!
//! In the flat layout there is one store set, so one `Cloud`, exactly as before.

use crate::hub::Hub;
use crate::profiles::{MachineDir, ProfileScope, ProfileStores, Profiles};
use crate::routes::Ctx;
use nekko_cloud::{AccountGuard, Cloud};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, Weak};

/// What a refused sign-in says: nothing of the other profile but that it exists.
pub const IN_ANOTHER_PROFILE: &str = "This Nekko account is already signed in on another profile on this computer. Sign out of it there first, or use another account here.";

/// The turns, once the daemon has them: a chat a turn runs in is never overwritten by sync.
pub type Running = Arc<OnceLock<Arc<crate::turns::Turns>>>;

/// `scope`'s Nekko Cloud, on its own folder, vault namespace and chats.
/// Nothing is started: [`start`] does that once the router exists.
#[allow(clippy::too_many_arguments)]
pub fn open(
    machine: &MachineDir,
    scope: &ProfileScope,
    sessions: Arc<nekko_store::SessionStore>,
    settings: &Arc<crate::settings::Settings>,
    hub: &Hub,
    api_url: &str,
    running: &Running,
    todos: Arc<crate::todos::Todos>,
) -> Arc<Cloud> {
    let dir = scope.join("cloud");
    // Tests: a test run writes nothing to the login keychain (as computers.rs).
    // The profile's namespace of the keystore `cloud/` always had (keys.rs).
    let vault: Box<dyn nekko_cloud::vault::Vault> =
        if cfg!(debug_assertions) && std::env::var("NEKKO_FILE_VAULT").as_deref() == Ok("1") {
            Box::new(nekko_cloud::vault::FileVault::new(dir.join("secrets.json")))
        } else {
            crate::keys::profile_keystore_in(machine, scope, "cloud", "cloud")
                .unwrap_or_else(|| Box::new(nekko_cloud::vault::FileVault::new(dir.join("secrets.json"))))
        };
    let publish = {
        // Only the active profile's status reaches the window, which shows the active profile's.
        let (hub, store, me) = (hub.clone(), settings.store.clone(), scope.id().map(str::to_string));
        Arc::new(move |status: serde_json::Value| {
            let active = me.as_deref().is_none_or(|me| crate::profiles::active_of(&store.shared()) == me);
            if active {
                hub.publish(nekko_cloud::EVENT, status, false);
            }
        })
    };
    let busy = running.clone();
    let cloud_sessions = sessions.clone();
    let cloud = Cloud::new(nekko_cloud::Options {
        vault,
        dir,
        api_url: api_url.to_string(),
        device_label: crate::host_name::friendly_host_name().chars().take(40).collect(),
        sessions,
        publish,
        busy: Arc::new(move |id| busy.get().is_some_and(|t| t.running_sessions().iter().any(|s| s == id))),
    });
    cloud.attach_reusable(crate::reusable::store(settings.store.clone(), scope.dir().to_path_buf(), todos));
    cloud.attach_look(crate::prefs_sync::look(settings.store.clone(), scope.id().map(str::to_string)));
    cloud.attach_prefs(crate::prefs_sync::store(settings.store.clone(), scope.dir().to_path_buf(), hub.clone()));
    {
        // A store-level notifier covers setOptions, cascades and complete_session alike.
        // Keep only a weak reference: Cloud itself holds the session store.
        let weak = Arc::downgrade(&cloud);
        crate::archive_sync::start(&cloud_sessions, move || {
            let cloud = weak.upgrade();
            async move {
                if let Some(cloud) = cloud {
                    let _ = cloud.sync_archive_change().await;
                }
            }
        });
    }
    cloud
}

/// The active profile's Nekko Cloud: what Settings, sign-in and the account
/// screens act on.
pub fn active(ctx: &Ctx) -> Arc<Cloud> {
    ctx.profiles.active_stores().1.cloud.clone()
}

/// Sign-ins under way, by account: the `Cloud` (as an address) holding each.
static CLAIMS: std::sync::LazyLock<Mutex<HashMap<String, usize>>> = std::sync::LazyLock::new(Default::default);

/// A sign-in to an account in progress; let go once it is written.
struct Claim(String);

impl Drop for Claim {
    fn drop(&mut self) {
        CLAIMS.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// The guard for `me`'s sign-ins: refused when another profile's `Cloud` is
/// signed in to the account, or is signing in to it right now.
pub fn account_guard(profiles: Weak<Profiles>, me: Weak<Cloud>) -> AccountGuard {
    Arc::new(move |account: &str| {
        let (Some(profiles), Some(me)) = (profiles.upgrade(), me.upgrade()) else {
            return Err("Nekko Agent is shutting down.".into());
        };
        let mine = Arc::as_ptr(&me) as usize;
        let mut claims = CLAIMS.lock().unwrap_or_else(|e| e.into_inner());
        let elsewhere = claims.get(account).is_some_and(|holder| *holder != mine)
            || profiles
                .each()
                .iter()
                .filter(|s| !Arc::ptr_eq(&s.cloud, &me))
                .any(|s| s.cloud.signed_in_as().as_deref() == Some(account));
        if elsewhere {
            return Err(IN_ANOTHER_PROFILE.into());
        }
        claims.insert(account.to_string(), mine);
        Ok(Box::new(Claim(account.to_string())))
    })
}

/// What this computer tells each profile's account's organizations about it.
/// `legacy`: the profile whose account also learns how to reach this computer
/// and its CI runners (both machine level).
pub type HostOf = Arc<dyn Fn(bool) -> nekko_cloud::HostInfo + Send + Sync>;

/// Start `stores`' Nekko Cloud once the router exists: the guard, the sync
/// timer, the Relay account channel (its own account's), its fleet alerts and
/// its Nekko App offers.
pub fn start(ctx: &Ctx, stores: &ProfileStores, host: &HostOf) {
    let cloud = &stores.cloud;
    cloud.set_account_guard(account_guard(Arc::downgrade(&ctx.profiles), Arc::downgrade(cloud)));
    let data = stores.scope.dir().to_path_buf();
    cloud.set_kept_files(Arc::new(move |path| crate::kept_files::find(&data, path)));
    // Read from the scope, not the registry: a profile made since the start is
    // started while the registry is being written.
    let legacy = stores.scope.id().is_none() || stores.scope.adopts_legacy();
    cloud.set_host(host(legacy));
    cloud.start(std::time::Duration::from_secs(60));
    follow_changes(cloud, &stores.settings.store);
    // Presence and sync nudges through Nekko Cloud Relay, for accounts whose plan includes it (decision 0116).
    cloud.start_relay_channel(nekko_remote::route::cloud_relay_url());
    crate::fleet_alerts::spawn(cloud.clone(), ctx.hub.clone());
    stores.automation.start_nekko_app_offers();
}

/// A change to the profile's look or settings goes to its other devices in a couple of seconds,
/// not at the next timer pass.
fn follow_changes(cloud: &Arc<Cloud>, settings: &nekko_settings::SettingsStore) {
    let (weak, mut changes) = (Arc::downgrade(cloud), settings.subscribe());
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            // A drag through colours or a text field saves many times: send where it ended.
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            changes.borrow_and_update();
            let Some(cloud) = weak.upgrade() else { return };
            cloud.profile_changed().await;
        }
    });
}

/// The window shows the active profile's account: when the active profile
/// changes, its status goes out as a `cloud:status` event.
pub fn follow_active(profiles: &Arc<Profiles>, hub: &Hub) {
    let weak = Arc::downgrade(profiles);
    let mut changes = profiles.registry_store().subscribe();
    let mut shown = profiles.active();
    let hub = hub.clone();
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            let Some(profiles) = weak.upgrade() else { return };
            let now = profiles.active();
            if now == shown {
                continue;
            }
            shown = now.clone();
            let cloud = profiles.stores(&now).cloud.clone();
            let status = tokio::task::spawn_blocking(move || cloud.status()).await.unwrap_or_default();
            hub.publish(nekko_cloud::EVENT, status, false);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::registry_tests::stores_at;
    use nekko_cloud::vault::Vault;
    use serde_json::json;

    /// A profile's Nekko Cloud signed in to `account`, as its files say.
    fn sign_in(dir: &std::path::Path, account: &str) {
        let cloud = dir.join("cloud");
        std::fs::create_dir_all(&cloud).unwrap();
        let state = json!({ "account": { "id": account, "email": "x@example.com", "plan": "free" } });
        std::fs::write(cloud.join("state.json"), state.to_string()).unwrap();
        nekko_cloud::vault::FileVault::new(cloud.join("secrets.json")).set("token", "nk_x").unwrap();
    }

    fn two(home: &std::path::Path, work: &std::path::Path) -> Arc<Profiles> {
        let home = stores_at(home, &[]);
        let work = stores_at(work, &[]);
        home.settings.store.update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }] })).unwrap();
        let sets = HashMap::from([("p_home".to_string(), home.clone()), ("p_work".to_string(), work)]);
        Profiles::per_profile(home.settings.store.clone(), sets)
    }

    #[test]
    fn an_account_another_profile_uses_is_refused_and_says_nothing_of_it() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        sign_in(a.path(), "u_shared");
        let profiles = two(a.path(), b.path());
        let (home, work) = (profiles.stores("p_home").cloud.clone(), profiles.stores("p_work").cloud.clone());
        assert_eq!(home.signed_in_as().as_deref(), Some("u_shared"));
        let guard = account_guard(Arc::downgrade(&profiles), Arc::downgrade(&work));
        let Err(refused) = guard("u_shared") else { panic!("refused") };
        assert_eq!(refused, IN_ANOTHER_PROFILE);
        assert!(!refused.contains("p_home") && !refused.contains("Home"));
        // Another account is fine, and Home signing in to its own account again is too.
        assert!(guard("u_work").is_ok());
        assert!(account_guard(Arc::downgrade(&profiles), Arc::downgrade(&home))("u_shared").is_ok());
    }

    #[test]
    fn two_sign_ins_to_one_account_at_once_let_only_the_first_through() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let profiles = two(a.path(), b.path());
        let (home, work) = (profiles.stores("p_home").cloud.clone(), profiles.stores("p_work").cloud.clone());
        let home_guard = account_guard(Arc::downgrade(&profiles), Arc::downgrade(&home));
        let work_guard = account_guard(Arc::downgrade(&profiles), Arc::downgrade(&work));
        let held = home_guard("u_race").expect("first");
        assert_eq!(work_guard("u_race").err().as_deref(), Some(IN_ANOTHER_PROFILE));
        drop(held);
        assert!(work_guard("u_race").is_ok(), "nothing holds it once the first is written or gone");
    }

    #[test]
    fn each_profile_reads_its_own_sign_in() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        sign_in(a.path(), "u_home");
        sign_in(b.path(), "u_work");
        let profiles = two(a.path(), b.path());
        assert_eq!(profiles.stores("p_home").cloud.signed_in_as().as_deref(), Some("u_home"));
        assert_eq!(profiles.stores("p_work").cloud.signed_in_as().as_deref(), Some("u_work"));
        assert!(!Arc::ptr_eq(&profiles.stores("p_home").cloud, &profiles.stores("p_work").cloud));
    }
}
