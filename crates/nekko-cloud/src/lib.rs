//! Nekko Cloud for the engine daemon (`cloud:*`, `sync:*`).
//!
//! **Sign-in.** Supabase Auth proves who the user is (an emailed code, or
//! GitHub, Google or Apple in the browser with PKCE and a loopback redirect).
//! The Supabase access token is traded once for this device's Nekko Cloud
//! token and dropped; the token goes in the [`vault`].
//!
//! **Sync (Pro and Enterprise).** Every chat is sealed on this device with
//! `nekko-sync` and only ciphertext is uploaded; see `docs/SYNC-ENCRYPTION.md`.
//! Turning sync on for an account's first device makes the keyring and the
//! recovery key (shown once). Another device joins either with the recovery
//! key or by being approved on a device that already syncs, where the user
//! types the one-time join code the new device shows (it checks the new
//! device's key on the approver, and the approver on the new device).
//! Revoking a device starts a new key epoch, wrapped (authenticated by this
//! device's key) only to the devices in the sealed account record, and
//! everything is sealed again under it.
//!
//! **Trust.** A device holds one key epoch and that epoch's account record.
//! It takes a newer epoch only from a wrap made by a device that record
//! trusts, and only once the new epoch's own record lists it. Records under an
//! older epoch are ignored, revisions never go backwards, and the recovery
//! key's public half is pinned. See `docs/SYNC-ENCRYPTION.md` for what this
//! does and doesn't stop.
//!
//! Merging is per chat, newest `updatedAt` wins; a chat a turn is running in
//! is never overwritten (its local copy is newer by the time it saves).

mod chat_groups;
mod coalesce;
mod fleet_link;
pub mod github_app;
mod http;
pub mod library;
pub mod look;
pub mod nekko_app;
mod org_records;
mod orgs;
mod pace;
pub mod prefs;
mod previews;
mod project_icons;
pub mod reach;
pub mod records;
pub mod relay_channel;
pub mod reusable;
pub mod state;
pub use nekko_vault as vault;

use http::{Api, HttpError, Supabase};
use library::{LIBRARY, LibraryRecord};
use nekko_store::SessionStore;
use nekko_sync::{
    DeviceKey, JoinCode, Keyring, Recipient, RecoveryKey, b64_decode, b64_encode, epoch_proof, fingerprint, object_id,
    open_record, open_recovery, seal_record, seal_recovery, unwrap_join, unwrap_keyring, wrap_for_join, wrap_keyring,
};
use records::{AccountRecord, ChatRecord, Skip, TrustedDevice};
use serde_json::{Value, json};
use state::{Account, LibrarySynced, State, Synced};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vault::Vault;
use zeroize::Zeroize;

pub use fleet_link::{ConnectInfo, FleetAdmitted, FleetTarget, HelloBinding};
pub use http::client;
pub use org_records::{LocalModel, RunnerSummary};
/// How many wanted pictures are fetched at once.
const PICTURE_FETCHES: usize = 3;

pub use orgs::{HEARTBEAT, HostInfo, ModelFuture};

pub const CHANNELS: &[&str] = &[
    "chatGroups:list",
    "chatGroups:change",
    "cloud:status",
    "cloud:refresh",
    "cloud:sendCode",
    "cloud:verifyCode",
    "cloud:beginOAuth",
    "cloud:cancelOAuth",
    "cloud:providers",
    "cloud:availability",
    "cloud:signOut",
    "cloud:deleteAccount",
    "cloud:projectIcons",
    "cloud:setProjectIcon",
    "cloud:billingPlans",
    "cloud:billingCheckout",
    "cloud:billingPortal",
    "cloud:referral",
    "cloud:referralAttribute",
    "cloud:teamFeatures",
    "cloud:setTeamFeature",
    // Generic account/billing/referral/offers API proxy (Floop #4585).
    // Takes (method, path, body?) and forwards with the device token.
    "cloud:api",
    "sync:turnOn",
    "sync:confirmRecoveryKey",
    "sync:restore",
    "sync:requestJoin",
    "sync:devices",
    "sync:approve",
    "sync:revoke",
    "sync:now",
    "sync:setEnabled",
    "sync:setKind",
    "sync:deleteAll",
    "library:sync",
    "library:previews",
    "org:list",
    "org:create",
    "org:get",
    "org:invite",
    "org:revokeInvite",
    "org:acceptInvite",
    "org:removeMember",
    "org:rename",
    "org:delete",
    "fleet:setSharing",
    "fleet:list",
    "fleet:status",
    "fleet:runners",
];

/// Pushed whenever the status changes (the animation follows `sync.phase` and `sync.progress`).
pub const EVENT: &str = "cloud:status";

/// The OAuth providers offered next to the emailed code.
pub const OAUTH_PROVIDERS: &[&str] = &["github", "google", "apple"];

/// The providers listed in `/v1/auth/config`'s `providers`, limited to ones this engine can start.
fn enabled_providers(cfg: &Value) -> Vec<&'static str> {
    OAUTH_PROVIDERS
        .iter()
        .copied()
        .filter(|p| cfg["providers"].as_array().is_some_and(|l| l.iter().any(|v| v.as_str() == Some(p))))
        .collect()
}

const PUSH_BATCH: usize = 50;
/// Plaintext per push request; a chat bigger than this goes alone. Base64 of a full batch, or of
/// one chat at `records::MAX_CHAT_BYTES`, stays under the 24 MiB push body Nekko Cloud accepts.
const PUSH_BYTES: usize = 6 << 20;

/// Split queued records (their plaintext sizes, in order) into push requests.
fn push_batches(sizes: &[usize]) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let (mut start, mut bytes) = (0, 0);
    for (i, &n) in sizes.iter().enumerate() {
        if i > start && (i - start == PUSH_BATCH || bytes + n > PUSH_BYTES) {
            out.push(start..i);
            (start, bytes) = (i, 0);
        }
        bytes += n;
    }
    if start < sizes.len() {
        out.push(start..sizes.len());
    }
    out
}
const PULL_PAGE: u32 = 200;

/// How applying one pulled page ended.
enum PageEnd {
    Applied,
    /// It holds a record under a newer key epoch than this device's.
    NewerEpoch,
    /// A kind came back on meanwhile and moved the cursor back.
    Rewound,
}
const OAUTH_TTL: Duration = Duration::from_secs(10 * 60);

pub struct Options {
    /// `<data>/cloud`.
    pub dir: PathBuf,
    pub api_url: String,
    /// This device's name for the session list and the trusted devices ("MacBook Pro").
    pub device_label: String,
    pub sessions: Arc<SessionStore>,
    pub vault: Box<dyn Vault>,
    pub publish: Arc<dyn Fn(Value) + Send + Sync>,
    /// A turn is running in this chat: never overwrite it from the cloud.
    pub busy: Arc<dyn Fn(&str) -> bool + Send + Sync>,
}

#[derive(Default)]
struct Live {
    // Reuse the account decision across beats, never across sign-ins.
    picker_gate: Option<(coalesce::Refreshed, Result<(), String>)>,
    /// The `reach` digest a pass was last started for, and when (decision 0128):
    /// the same one again waits five minutes, so a failing write isn't retried every few seconds.
    reach_kicked: Option<(String, std::time::Instant)>,
    syncing: bool,
    preview_batches: bool,
    reusable_version: u64,
    chat_metadata_version: u64,
    /// Counts the profile's look and settings taken from the cloud, so clients know to re-read them.
    prefs_version: u64,
    progress: Option<(usize, usize)>,
    /// The last `/v1/sync/state`.
    remote: Option<Value>,
    oauth: Option<tokio::sync::oneshot::Sender<()>>,
    /// Counts from the last pass, for the status line.
    skipped: BTreeMap<&'static str, usize>,
    pushed: usize,
    pulled: usize,
    /// The (token, key epoch) Nekko Cloud last accepted this device's epoch proof for.
    proven: Option<(String, u32)>,
    /// The last `GET /v1/orgs` list, for the `orgs` summary on the status.
    orgs: Option<Vec<Value>>,
    /// The `/v1/orgs` rows the runner read reuses: the token they were read with, and when.
    runner_orgs: Option<(String, std::time::Instant, Vec<Value>)>,
    /// How sharing with each org is going.
    shares: BTreeMap<String, orgs::ShareLive>,
    /// Each org's computers as last opened, so a refresh opens only what changed.
    fleet_opened: BTreeMap<String, orgs::OpenedFleet>,
    /// Computers of this account that can be reached, from the last fleet
    /// lists (`org/device`), with how to reach them (decision 0102).
    fleet_targets: BTreeMap<String, fleet_link::FleetTarget>,
    /// The account's other computers, from their `reach` records (decision 0128),
    /// by account device id. Holds room secrets: memory only, never saved.
    account_computers: BTreeMap<String, fleet_link::FleetTarget>,
    /// When every `reach` record was last read straight from the store.
    reach_read_at: Option<std::time::Instant>,
    /// A fleet HELLO named a device or epoch this computer hadn't heard of: reading the account again.
    fleet_catching_up: bool,
    /// Library files the last pass could not sync, per path, and why (`tooLarge`, `unreadable`).
    library_skipped: BTreeMap<String, &'static str>,
    /// Library files being pushed right now.
    library_sending: BTreeSet<String>,
}

pub struct Cloud {
    dir: PathBuf,
    api: Api,
    sessions: Arc<SessionStore>,
    reusable: std::sync::OnceLock<Arc<dyn reusable::Store>>,
    prefs: std::sync::OnceLock<Arc<dyn prefs::Store>>,
    /// The profile's name, colour and icon, kept with the account (look.rs).
    look: std::sync::OnceLock<Arc<dyn look::Store>>,
    /// One comparison of the look at a time.
    look_run: tokio::sync::Mutex<()>,
    vault: Box<dyn Vault>,
    publish: Arc<dyn Fn(Value) + Send + Sync>,
    busy: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    state: Mutex<State>,
    live: Mutex<Live>,
    supabase: tokio::sync::Mutex<Option<Supabase>>,
    run: tokio::sync::Mutex<()>,
    /// What the daemon says about this computer (name, models, version) for org descriptors.
    host: Mutex<Option<Arc<HostInfo>>>,
    /// One publish, withdrawal or sharing change at a time.
    share: tokio::sync::Mutex<()>,
    /// The Nekko Cloud Relay account channel: presence and sync nudges (decision 0116).
    relay: relay_channel::Channel,
    /// When `refresh` last finished; held while `cloud:refresh` runs so concurrent callers share it.
    refreshed: tokio::sync::Mutex<coalesce::Refreshed>,
    /// Relay tickets kept until they are due for renewal (`renewAfterSeconds`).
    tickets: pace::Tickets,
    /// A pass started by a Relay nudge is waiting out its jitter; more nudges join it.
    nudge_pending: pace::Pending,
    /// The lease, in seconds, the API last said it granted this computer's heartbeat (0: not known).
    lease_seconds: std::sync::atomic::AtomicU64,
    /// A nudge in that burst said settings or organizations changed: the pass reads the account in full.
    nudge_full: std::sync::atomic::AtomicBool,
    /// The longest a nudge's pass is held, in milliseconds (a field so tests need not wait).
    nudge_window_ms: std::sync::atomic::AtomicU64,
    /// When the account and sync state were last read in full.
    full_read: Mutex<pace::FullRead>,
    /// Per-repo GitHub App installation token cache (decision 0140, phase 3).
    app_token_cache: github_app::AppTokenCache,
    /// Asked before a sign-in is kept: the daemon refuses an account another
    /// profile on this computer already uses ([`Cloud::set_account_guard`]).
    account_guard: std::sync::OnceLock<AccountGuard>,
    /// Finds this computer's own copy of a file a chat showed, once the file is gone
    /// ([`Cloud::set_kept_files`]).
    kept_files: std::sync::OnceLock<KeptFiles>,
    /// How many times `state.json` was written.
    #[cfg(test)]
    saves: std::sync::atomic::AtomicUsize,
}

/// The kept copy of a path nothing is at any more, or None.
pub type KeptFiles = Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>;

/// Asked with the account id a sign-in is about to keep. `Err` refuses it
/// with a message the user reads; `Ok` holds a claim until the sign-in is
/// written, so two sign-ins to the same account cannot both pass.
pub type AccountGuard = Arc<dyn Fn(&str) -> Result<Box<dyn std::any::Any + Send>, String> + Send + Sync>;

thread_local! {
    /// This thread is inside [`Cloud::saving_once`].
    static HOLDING_SAVES: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn arg(args: &[Value], i: usize) -> String {
    args.get(i).and_then(Value::as_str).unwrap_or("").trim().to_string()
}

fn e(err: HttpError) -> String {
    err.message
}

/// Validates a path for the `cloud:api` generic proxy channel.
///
/// Allowed prefixes: `/v1/account/`, `/v1/billing/`, `/v1/referrals/`, `/v1/offers/`,
/// `/v1/shares/` and `/v1/s/` (shared Library files, #4485), or the exact paths
/// `/v1/account` and `/v1/shares` (no trailing slash).
///
/// Rejected: non-ASCII, `..` segments, `//`, any `://` scheme, backslashes,
/// paths over 200 characters.
pub fn validate_api_path(path: &str) -> bool {
    const ALLOWED_PREFIXES: &[&str] =
        &["/v1/account/", "/v1/billing/", "/v1/referrals/", "/v1/offers/", "/v1/shares/", "/v1/s/"];
    if path.len() > 200 {
        return false;
    }
    if !path.is_ascii() {
        return false;
    }
    if path.contains("..") {
        return false;
    }
    if path.contains("//") {
        return false;
    }
    if path.contains("://") {
        return false;
    }
    if path.contains('\\') {
        return false;
    }
    if path == "/v1/account" || path == "/v1/shares" {
        return true;
    }
    // The suffix after the prefix must be non-empty (no bare trailing slash).
    ALLOWED_PREFIXES.iter().any(|prefix| path.starts_with(prefix) && path.len() > prefix.len())
}

/// Whether a `cloud:api` call may go out without a sign-in (#4727): reading one
/// shared file's sealed bytes, `GET /v1/s/<id>`. A share anyone with the link can
/// open needs no account; a restricted one still answers 401 to a signed-out caller.
pub fn anonymous_read(method: &str, path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/v1/s/") else { return false };
    let id = match method {
        "GET" => rest,
        "POST" => rest.strip_suffix("/redeem").unwrap_or_default(),
        _ => return false,
    };
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl Cloud {
    pub fn new(o: Options) -> Arc<Cloud> {
        let mut state = State::load(&o.dir);
        state.device_label = o.device_label.clone();
        let http = http::client();
        Arc::new(Cloud {
            api: Api { base: o.api_url, http },
            dir: o.dir,
            sessions: o.sessions,
            reusable: Default::default(),
            prefs: Default::default(),
            look: Default::default(),
            look_run: Default::default(),
            vault: o.vault,
            publish: o.publish,
            busy: o.busy,
            state: Mutex::new(state),
            live: Mutex::new(Live::default()),
            supabase: tokio::sync::Mutex::new(None),
            run: tokio::sync::Mutex::new(()),
            host: Mutex::new(None),
            share: tokio::sync::Mutex::new(()),
            relay: relay_channel::Channel::default(),
            refreshed: tokio::sync::Mutex::new(coalesce::Refreshed::default()),
            tickets: pace::Tickets::default(),
            nudge_pending: pace::Pending::default(),
            lease_seconds: std::sync::atomic::AtomicU64::new(0),
            nudge_full: Default::default(),
            nudge_window_ms: std::sync::atomic::AtomicU64::new(pace::NUDGE_WINDOW.as_millis() as u64),
            full_read: Mutex::default(),
            app_token_cache: github_app::new_cache(),
            #[cfg(test)]
            saves: Default::default(),
            account_guard: std::sync::OnceLock::new(),
            kept_files: std::sync::OnceLock::new(),
        })
    }

    /// What every sign-in asks before it is kept (see [`AccountGuard`]). Set once.
    pub fn set_account_guard(&self, guard: AccountGuard) {
        let _ = self.account_guard.set(guard);
    }

    /// Where a file a chat showed is once its own path is gone (nekkod's kept_files.rs). While there
    /// is such a copy, the file stays in Nekko Cloud: the chat still shows it everywhere. Set once.
    pub fn set_kept_files(&self, find: KeptFiles) {
        let _ = self.kept_files.set(find);
    }

    /// Where to read `path` from: itself, or its kept copy.
    fn on_disk(&self, path: &str) -> PathBuf {
        let gone = std::fs::metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
        gone.then(|| self.kept_files.get()?(path)).flatten().unwrap_or_else(|| PathBuf::from(path))
    }

    /// The account this computer is signed in to here: its id while a token is
    /// held. `None` signed out, even with the account still remembered.
    pub fn signed_in_as(&self) -> Option<String> {
        self.vault.get("token")?;
        self.account().map(|a| a.id).filter(|id| !id.is_empty())
    }

    /// Sync in the background while it is on. Without the Relay account channel the pass runs about
    /// every `every`; with it up, changes arrive as nudges and the timer is a 5 minute safety poll.
    /// A timer pass only pulls (one call); the account and sync state are read in full on start, on
    /// a settings or organizations nudge, on a user action, when a pull meets a newer key epoch, and
    /// every 10 minutes. Each computer starts at a random point in the first quarter of the
    /// interval and each wait varies by 20% either way, so computers that started or stalled
    /// together don't call Nekko Cloud together. The loop also looks at the clock every 30 s: a
    /// jump means the computer woke from sleep, and it pulls at once.
    pub fn start(self: &Arc<Self>, every: Duration) {
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(pace::start_offset(every, pace::unit())).await;
            let mut watch = pace::WakeWatch::new(std::time::SystemTime::now());
            loop {
                if me.ready() {
                    let _ = me.sync_quick().await;
                } else {
                    me.read_account_when_due().await;
                }
                let spread = pace::unit();
                let mut waited = Duration::ZERO;
                loop {
                    // The target follows the channel: it may come up or go down while waiting.
                    let target = pace::jittered(pace::poll_interval(me.relay.connected(), every), spread);
                    if waited >= target {
                        break;
                    }
                    let step = (target - waited).min(pace::WAKE_TICK);
                    tokio::time::sleep(step).await;
                    waited += step;
                    if watch.woke(std::time::SystemTime::now()) {
                        // Several computers may wake together (a shared power event): don't call in step.
                        tokio::time::sleep(pace::nudge_delay(pace::NUDGE_WINDOW, pace::unit())).await;
                        break;
                    }
                }
            }
        });
        // Sharing with organizations: a beat about every 30 seconds (it also picks up after sleep or a lost
        // connection). On the Relay channel, with an API lease that outlasts it, every 10 minutes (see
        // `orgs::heartbeat_wait`; off in this build). A descriptor is published only when it changed.
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(pace::start_offset(HEARTBEAT, pace::unit())).await;
            loop {
                me.share_tick().await;
                tokio::time::sleep(pace::jittered(me.next_heartbeat(), pace::unit())).await;
            }
        });
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        match channel {
            "chatGroups:list" => Ok(self.list_chat_groups()),
            "chatGroups:change" => self.change_chat_groups(args.first().cloned().unwrap_or(Value::Null)),
            "cloud:status" => Ok(self.status()),
            "cloud:refresh" => {
                self.refresh_coalesced().await?;
                Ok(self.status())
            }
            "cloud:sendCode" => self.send_code(&arg(args, 0)).await,
            "cloud:verifyCode" => self.verify_code(&arg(args, 0), &arg(args, 1)).await,
            "cloud:beginOAuth" => self.begin_oauth(&arg(args, 0)).await,
            "cloud:cancelOAuth" => {
                if let Some(stop) = lock(&self.live).oauth.take() {
                    let _ = stop.send(());
                }
                Ok(self.changed())
            }
            "cloud:providers" => Ok(self.providers().await),
            "cloud:availability" => Ok(self.api.availability().await),
            "cloud:signOut" => self.sign_out().await,
            "cloud:deleteAccount" => self.delete_account().await,
            "cloud:projectIcons" => Ok(self.project_icons()),
            "cloud:setProjectIcon" => self.set_project_icon(args),
            // Plans and billing (#2724): the app opens the answered `url` in the browser.
            "cloud:billingPlans" => self.api.get(&self.token()?, "/v1/billing/plans").await.map_err(e),
            "cloud:billingCheckout" => {
                let mut body = json!({ "plan": arg(args, 0) });
                // An offer code from a discount link and the yearly price; the API ignores a code it does not honour.
                for (i, key) in [(1, "code"), (2, "interval")] {
                    let v = arg(args, i);
                    if !v.is_empty() {
                        body[key] = json!(v);
                    }
                }
                self.api
                    .send(&self.token()?, reqwest::Method::POST, "/v1/billing/checkout", Some(body))
                    .await
                    .map_err(e)
            }
            // Invite friends.
            "cloud:referral" => self.api.get(&self.token()?, "/v1/referrals/me").await.map_err(e),
            "cloud:referralAttribute" => {
                let body = json!({ "code": arg(args, 0) });
                self.api
                    .send(&self.token()?, reqwest::Method::PUT, "/v1/referrals/attribution", Some(body))
                    .await
                    .map_err(e)
            }
            "cloud:billingPortal" => {
                self.api.send(&self.token()?, reqwest::Method::POST, "/v1/billing/portal", None).await.map_err(e)
            }
            // Generic account/billing/referral/offers API proxy (Floop #4585).
            // args[0] = method (GET/POST/PUT/DELETE), args[1] = path, args[2] = JSON body (optional).
            "cloud:api" => {
                let method_str = arg(args, 0).to_ascii_uppercase();
                let path = arg(args, 1);
                let body_str = if args.len() > 2 {
                    args[2].as_str().map(str::to_string).unwrap_or_default()
                } else {
                    String::new()
                };
                // Validate method.
                let method = match method_str.as_str() {
                    "GET" => reqwest::Method::GET,
                    "POST" => reqwest::Method::POST,
                    "PUT" => reqwest::Method::PUT,
                    "DELETE" => reqwest::Method::DELETE,
                    _ => return Err("cloud:api: method must be GET, POST, PUT or DELETE".into()),
                };
                // Validate path: ASCII, no .., no //, no scheme, no backslash, max 200 chars,
                // and must start with an allowed prefix or be exactly /v1/account.
                if !validate_api_path(&path) {
                    return Err("cloud:api: path not allowed".into());
                }
                let body: Option<Value> = if body_str.is_empty() {
                    None
                } else {
                    match serde_json::from_str(&body_str) {
                        Ok(v) => Some(v),
                        Err(_) => return Err("cloud:api: body is not valid JSON".into()),
                    }
                };
                // A shared file is read signed in when this computer is (a restricted share
                // needs it), and without an account otherwise (#4727).
                let token = match self.vault.get("token") {
                    Some(t) => Some(t),
                    None if anonymous_read(&method_str, &path) => None,
                    None => Some(self.token()?),
                };
                self.api.send_as(token.as_deref(), method, &path, body).await.map_err(e)
            }
            // Team accounts only (decision 0092); the API answers 404 to everyone else.
            "cloud:teamFeatures" => self.api.get(&self.token()?, "/v1/staff/features").await.map_err(e),
            "cloud:setTeamFeature" => {
                let key = arg(args, 0);
                if key.is_empty() || !key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
                    return Err("Unknown feature.".into());
                }
                let path = format!("/v1/staff/features/{key}");
                let body = json!({ "state": arg(args, 1) });
                let out = self.api.send(&self.token()?, reqwest::Method::PUT, &path, Some(body)).await.map_err(e)?;
                // What this account sees follows the switch at once.
                self.refresh().await?;
                self.changed();
                Ok(out)
            }
            "sync:turnOn" => self.turn_on().await,
            "sync:confirmRecoveryKey" => self.confirm_recovery_key(&arg(args, 0)),
            "sync:restore" => self.restore(&arg(args, 0)).await,
            "sync:requestJoin" => self.request_join().await,
            "sync:devices" => self.read_devices().await,
            "sync:approve" => self.approve(&arg(args, 0), &arg(args, 1)).await,
            "sync:revoke" => self.revoke(&arg(args, 0)).await,
            "sync:now" => {
                self.sync_once().await?;
                Ok(self.status())
            }
            "sync:setEnabled" => {
                let on = args.first().and_then(Value::as_bool).unwrap_or(false);
                if on && self.keyring(self.key_id()).is_none() {
                    return self.turn_on().await;
                }
                self.edit(|s| s.enabled = on)?;
                if on {
                    self.kick();
                }
                Ok(self.changed())
            }
            // One kind of record (`chats`, `library`) on or off for this computer (#3089).
            "sync:setKind" => {
                let kind = arg(args, 0);
                let on = args.get(1).and_then(Value::as_bool).unwrap_or(false);
                let _one = self.run.lock().await;
                if kind == reusable::COLLECTION && self.reusable.get().is_none() {
                    return Err("Saved prompts and skills sync is unavailable on this computer.".into());
                }
                let mut known = false;
                self.edit(|s| known = s.set_kind(&kind, on))?;
                if !known {
                    return Err("Unknown kind of sync.".into());
                }
                if on && self.ready() {
                    self.kick();
                }
                Ok(self.changed())
            }
            "sync:deleteAll" => self.delete_all().await,
            // The files Library lists on this computer (#2748). Kept only while Library sync is
            // available to this account; a new or changed file starts a sync at once.
            "library:previews" => self.read_previews(args.first().unwrap_or(&Value::Null)).await,
            "library:sync" => {
                if !self.library_available() {
                    return Ok(self.status());
                }
                let files = library::files_from_app(args.first().unwrap_or(&Value::Null));
                let mut fresh = false;
                self.edit(|s| {
                    for mut f in files {
                        if let Some(old) = s.library_files.get(&f.path) {
                            library::keep_preview(&mut f, old);
                        } else if s.library_files.len() >= library::MAX_FILES {
                            continue;
                        }
                        if s.library_files.get(&f.path) != Some(&f) {
                            fresh = true;
                            s.library_files.insert(f.path.clone(), f);
                        }
                    }
                })?;
                if fresh && self.ready() && lock(&self.state).kind_on("library") {
                    self.kick();
                }
                Ok(self.changed())
            }
            c if c.starts_with("org:") || c.starts_with("fleet:") => self.route_org(c, args).await,
            _ => Err(format!("unknown channel {channel}")),
        }
    }

    // ------------------------------------------------------------------ state

    fn edit(&self, f: impl FnOnce(&mut State)) -> Result<(), String> {
        let mut s = lock(&self.state);
        f(&mut s);
        if HOLDING_SAVES.get() {
            return Ok(());
        }
        self.save(&s)
    }

    fn save(&self, s: &State) -> Result<(), String> {
        #[cfg(test)]
        self.saves.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        s.save(&self.dir)
    }

    /// Run `work` with its `edit`s kept in memory, then save once, also when it fails. The whole
    /// state is one file (megabytes on an account with thousands of chats), so a save per pulled
    /// record made a page of 200 take seconds. A stop before the save pulls the page again, which
    /// changes nothing already applied. `work` can't await, so only its own edits are held: one
    /// from another thread meanwhile saves at once, with everything held so far.
    fn saving_once<T>(&self, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        struct Hold(bool);
        impl Drop for Hold {
            fn drop(&mut self) {
                HOLDING_SAVES.set(self.0);
            }
        }
        let hold = Hold(HOLDING_SAVES.replace(true));
        let done = work();
        drop(hold);
        let saved = self.save(&lock(&self.state));
        let done = done?;
        saved.map(|()| done)
    }

    fn token(&self) -> Result<String, String> {
        self.vault.get("token").ok_or_else(|| "Sign in to Nekko Cloud first.".to_string())
    }

    /// A Nekko Cloud Relay ticket (decision 0116): `agent` for this computer's
    /// relay room, `account` for the account channel. The ticket, and how long
    /// to keep it before asking for the next. Errors are what the owner reads.
    pub async fn relay_ticket(&self, scope: &str, room: Option<&str>) -> Result<(String, Duration), String> {
        let token = self.token().map_err(|_| "Sign in to Nekko Cloud to use Nekko Cloud Relay.".to_string())?;
        // Kept until it is due for renewal: a redial, or a second user of the same room, doesn't ask again.
        if let Some(held) = self.tickets.get(&token, scope, room, Instant::now()) {
            return Ok(held);
        }
        let mut body = json!({ "scope": scope });
        if let Some(room) = room {
            body["room"] = json!(room);
        }
        match self.api.send(&token, reqwest::Method::POST, "/v1/relay/ticket", Some(body)).await {
            Ok(v) => {
                let ticket = v["ticket"]
                    .as_str()
                    .filter(|t| t.starts_with("nkr1."))
                    .ok_or("Nekko Cloud sent no relay ticket.")?;
                // At least a minute, so a short answer can't make the agent ask in a loop.
                let renew = Duration::from_secs(v["renewAfterSeconds"].as_u64().unwrap_or(3 * 3600).max(60));
                self.tickets.put(&token, scope, room, ticket, renew, Instant::now());
                Ok((ticket.to_string(), renew))
            }
            Err(err) => Err(match (err.status, err.code.as_str()) {
                (402, _) => "Nekko Cloud Relay is part of Nekko Cloud Pro. Upgrade, or use Tailscale for free.".into(),
                (404, _) => "Nekko Cloud Relay isn't available for this account yet.".into(),
                (401, _) => "Sign in to Nekko Cloud again to use Nekko Cloud Relay.".into(),
                _ => format!("Couldn't get a Nekko Cloud Relay ticket: {}", err.message),
            }),
        }
    }

    /// The Relay refused `ticket` (#5117): the next [`Cloud::relay_ticket`] for this scope and
    /// room asks Nekko Cloud for a fresh one. A newer ticket held meanwhile is kept.
    pub fn refused_relay_ticket(&self, scope: &str, room: Option<&str>, ticket: &str) {
        if let Ok(token) = self.token() {
            self.tickets.refused(&token, scope, room, ticket);
        }
    }

    /// Tells Nekko Cloud which CI runners its picker may send jobs to (decision 0064), or
    /// takes this computer out with `None`. Errors are what the owner reads.
    pub async fn runner_presence(&self, body: Option<Value>) -> Result<(), String> {
        let token = self.token().map_err(|_| "Sign in to Nekko Cloud to use the Nekko Cloud picker.".to_string())?;
        const OFF: &str = "The Nekko Cloud picker isn't available for this account yet.";
        const SIGN_IN: &str = "Sign in to Nekko Cloud again to use the Nekko Cloud picker.";
        const PATH: &str = "/v1/runners/presence";
        let Some(body) = body else {
            // Withdrawal is allowed even after a downgrade or a feature switch.
            return self.api.send(&token, reqwest::Method::DELETE, PATH, None).await.map(|_| ()).map_err(e);
        };
        let remember = |decision: Result<(), String>| {
            let mut checked = coalesce::Refreshed::default();
            checked.mark(&token, Instant::now());
            lock(&self.live).picker_gate = Some((checked, decision.clone()));
            decision
        };
        let cached = lock(&self.live)
            .picker_gate
            .as_ref()
            .filter(|(checked, _)| checked.is_fresh(&token, Instant::now(), Duration::from_secs(300)))
            .map(|(_, decision)| decision.clone());
        if let Some(decision) = cached {
            decision?;
        } else {
            let me = match self.api.get(&token, "/v1/auth/me").await {
                Ok(me) => me,
                Err(err) if err.status == 401 => return remember(Err(SIGN_IN.into())),
                Err(err) => return Err(e(err)),
            };
            remember(match me["account"]["features"]["ci-fleet"].as_bool() {
                Some(true) => Ok(()),
                Some(false) => Err(OFF.into()),
                None => return Err("Nekko Cloud didn't return the picker feature flag.".into()),
            })?;
        }
        match self.api.send(&token, reqwest::Method::PUT, PATH, Some(body)).await {
            Ok(_) => Ok(()),
            Err(err) => match err.status {
                402 => remember(Err("The Nekko Cloud picker is part of Nekko Cloud Pro.".into())),
                404 => remember(Err(OFF.into())),
                401 => remember(Err(SIGN_IN.into())),
                _ => Err(format!("Nekko Cloud didn't take this Mac's runners: {}", err.message)),
            },
        }
    }

    /// Mint (or return a cached) GitHub App installation token for `repo`
    /// ("owner/name") so automation replies post as `nekko-agent[bot]`.
    ///
    /// Returns `Err(BrokerError::NotSignedIn)` when no Cloud token is stored.
    /// All other errors are logged by the caller and the action falls back to
    /// the user's own GitHub token.
    pub async fn broker_github_token(&self, repo: &str, github_token: &str) -> Result<String, github_app::BrokerError> {
        let cloud_token = self.vault.get("token").ok_or(github_app::BrokerError::NotSignedIn)?;
        github_app::broker_token(&self.app_token_cache, &self.api, &cloud_token, repo, github_token).await
    }

    // -------------------------------------------------------- Nekko App offers

    /// Whether this computer is signed in to Nekko Cloud and may long-poll for offers.
    pub fn nekko_app_enabled(&self) -> bool {
        self.vault.get("token").is_some()
    }

    /// Long-poll for one offer (decision 0168): `Ok(None)` when the wait ended
    /// with nothing, `Err` (with the HTTP status, 0 for a network failure or
    /// no sign-in) so the caller can back off.
    pub async fn nekko_app_poll(
        &self,
        repos: &[String],
        idle: bool,
    ) -> Result<Option<nekko_app::Offer>, (u16, String)> {
        let token = self.token().map_err(|e| (0, e))?;
        nekko_app::poll_offers(&self.api, &token, repos, idle).await.map_err(|e| (e.status, e.message))
    }

    /// Accept an offer. `true` when it is ours; `false` when it is gone (409)
    /// or the accept failed, so the loop drops it (Cloud re-offers it).
    pub async fn nekko_app_accept(&self, offer_id: &str) -> bool {
        let Ok(token) = self.token() else { return false };
        nekko_app::accept_offer(&self.api, &token, offer_id).await.unwrap_or(false)
    }

    /// Send a heartbeat for an in-flight offer (every ~30 s). Errors are
    /// ignored; a missed heartbeat at most causes the offer to time out.
    pub async fn nekko_app_heartbeat(&self, offer_id: &str) {
        let Ok(token) = self.token() else { return };
        let _ = nekko_app::heartbeat_offer(&self.api, &token, offer_id).await;
    }

    /// Say how an offered run went.
    pub async fn nekko_app_done(&self, offer_id: &str, outcome: nekko_app::OfferOutcome, error: Option<&str>) {
        let Ok(token) = self.token() else { return };
        let _ = nekko_app::done_offer(&self.api, &token, offer_id, outcome, error).await;
    }

    fn key_id(&self) -> u32 {
        lock(&self.state).key_id.unwrap_or(0)
    }

    fn account(&self) -> Option<Account> {
        lock(&self.state).account.clone()
    }

    /// Signed in with a Nekko team account (decision 0092).
    pub fn is_staff(&self) -> bool {
        self.account().is_some_and(|a| a.staff)
    }

    /// Signed in as someone on the Nekko team, for marking usage reports
    /// `internal`: a staff account, or any account whose email (proven at
    /// sign-in) is at nekkolabs.com. Wider than [`Self::is_staff`], which
    /// unlocks unreleased features and stays a deliberate list.
    pub fn is_team(&self) -> bool {
        self.account().is_some_and(|a| a.is_team())
    }

    /// The signed-in account's id, for usage reports a person chose to link
    /// to their account (`settings.telemetry.linkAccount`). Never the email.
    pub fn signed_in_account_id(&self) -> Option<String> {
        self.account().map(|a| a.id)
    }

    fn account_id(&self) -> Result<String, String> {
        self.account().map(|a| a.id).ok_or_else(|| "Sign in to Nekko Cloud first.".to_string())
    }

    fn keyring(&self, key_id: u32) -> Option<Keyring> {
        let mut raw = b64_decode(&self.vault.get(&format!("keyring:{key_id}"))?).ok()?;
        let k = Keyring::from_bytes(&raw).ok();
        raw.zeroize();
        k
    }

    fn store_keyring(&self, key_id: u32, k: &Keyring) -> Result<(), String> {
        let mut raw = k.to_bytes();
        let out = self.vault.set(&format!("keyring:{key_id}"), &b64_encode(&raw));
        raw.zeroize();
        out
    }

    /// The epoch proof for a keyring, base64url: a one-way value Nekko Cloud
    /// checks before it counts this sign-in as holding the epoch's keys.
    fn proof(keyring: &Keyring, key_id: u32) -> String {
        b64_encode(&epoch_proof(keyring, key_id))
    }

    fn mark_proven(&self, token: &str, key_id: u32) {
        lock(&self.live).proven = Some((token.to_string(), key_id));
    }

    /// Show Nekko Cloud this sign-in holds the epoch's keyring, once per
    /// (token, epoch). Changing keys, devices or data needs it.
    async fn prove(&self, token: &str, key_id: u32) -> Result<(), String> {
        if lock(&self.live).proven.as_ref().is_some_and(|(t, k)| t == token && *k == key_id) {
            return Ok(());
        }
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
        let body = json!({ "proof": Self::proof(&keyring, key_id) });
        self.api
            .send(token, reqwest::Method::POST, &format!("/v1/sync/keyrings/{key_id}/proof"), Some(body))
            .await
            .map_err(e)?;
        self.mark_proven(token, key_id);
        Ok(())
    }

    fn device_key(&self) -> Option<DeviceKey> {
        let mut raw = b64_decode(&self.vault.get("device-key")?).ok()?;
        let k = DeviceKey::from_bytes(&raw).ok();
        raw.zeroize();
        k
    }

    fn account_record(&self) -> Option<AccountRecord> {
        lock(&self.state).account_record.as_deref().and_then(|t| AccountRecord::parse(t.as_bytes()))
    }

    /// Signed in without sync (its plan, or it is off here): the account is still read every 10
    /// minutes, so the profile's look follows.
    async fn read_account_when_due(&self) {
        let Ok(token) = self.token() else { return };
        if lock(&self.full_read).due(&token, Instant::now()) && self.refresh().await.is_ok() {
            self.changed();
        }
    }

    /// The profile's look or settings may have changed here: send what did, now rather than at the
    /// next timer pass.
    pub async fn profile_changed(self: &Arc<Self>) {
        if self.look_waits() {
            let _ = self.refresh().await;
        }
        if self.ready() && self.prefs_wait() {
            let _ = self.sync_quick().await;
        }
    }

    fn ready(&self) -> bool {
        let s = lock(&self.state);
        s.enabled && s.account.as_ref().is_some_and(|a| a.can_sync) && self.vault.get("token").is_some()
    }

    /// Back up files a reply just made, without Library open (nekkod's made_files.rs). Only while
    /// Library sync is on here. What the app said about a file (its title, its thumbnail) is kept.
    /// Syncs at once when one is new or changed since it was last sent.
    pub async fn note_files(self: &Arc<Self>, files: Vec<state::LibraryFile>) -> Result<(), String> {
        if !self.library_available() || !self.ready() || !lock(&self.state).kind_on("library") {
            return Ok(());
        }
        let mut fresh = Vec::new();
        let mut waiting = false;
        {
            let s = lock(&self.state);
            for f in files {
                let sent = s.library.get(&f.path).filter(|k| !k.deleted);
                waiting |= std::fs::metadata(&f.path).is_ok_and(|m| {
                    let modified = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
                    let modified = modified.map_or(0.0, |d| d.as_millis() as f64);
                    m.len() <= library::MAX_FILE_BYTES
                        && sent.is_none_or(|k| k.size != m.len() || k.modified_at != modified)
                });
                if !s.library_files.contains_key(&f.path) && s.library_files.len() + fresh.len() < library::MAX_FILES {
                    fresh.push(f);
                }
            }
        }
        if !fresh.is_empty() {
            self.edit(|s| {
                for f in fresh {
                    s.library_files.entry(f.path.clone()).or_insert(f);
                }
            })?;
            self.changed();
        }
        if waiting { self.sync_quick().await } else { Ok(()) }
    }

    /// Library sync is open to this account: a plan that syncs and the `library-cloud` switch.
    fn library_available(&self) -> bool {
        lock(&self.state).account.as_ref().is_some_and(|a| a.can_sync && a.library_cloud)
    }

    /// Where other computers' Library files are copied.
    fn library_dir(&self) -> PathBuf {
        self.dir.join("library")
    }

    /// Run a pass soon when this computer's `reach` record is out of date (decision 0128).
    pub fn publish_reach_soon(self: &Arc<Self>) {
        if !self.ready() || self.keyring(self.key_id()).is_none() {
            return;
        }
        let Some(want) = self.reach_wanted() else { return };
        {
            let mut live = lock(&self.live);
            let recent = live
                .reach_kicked
                .as_ref()
                .is_some_and(|(d, at)| *d == want && at.elapsed() < std::time::Duration::from_secs(300));
            if recent {
                return;
            }
            live.reach_kicked = Some((want, std::time::Instant::now()));
        }
        self.kick();
    }

    fn kick(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            let _ = me.sync_once().await;
        });
    }

    fn changed(&self) -> Value {
        let s = self.status();
        (self.publish)(s.clone());
        s
    }

    /// What Settings shows. Local only, no network.
    pub fn status(&self) -> Value {
        let (s, signed_in) = {
            let s = lock(&self.state);
            (s.clone(), self.signed_in_project_account(&s).is_some())
        };
        let live = lock(&self.live);
        let has_keys = s.key_id.is_some_and(|k| self.keyring(k).is_some());
        let remote_key = live.remote.as_ref().and_then(|r| r.get("currentKeyId")).and_then(Value::as_u64);
        let my_device = s.device_id.clone();
        let phase = if !signed_in {
            "signed-out"
        } else if !s.account.as_ref().is_some_and(|a| a.can_sync) {
            "needs-plan"
        } else if live.syncing {
            "syncing"
        } else if has_keys && s.enabled {
            if s.last_error.is_some() { "error" } else { "idle" }
        } else if has_keys {
            "paused"
        } else if s.enabled && my_device.is_some() {
            "awaiting-approval"
        } else if remote_key.is_some() {
            "needs-join"
        } else {
            "off"
        };
        let trusted = self.account_record().map(|a| a.devices).unwrap_or_default();
        let devices: Vec<Value> = live
            .remote
            .as_ref()
            .and_then(|r| r.get("devices"))
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|d| {
                        let id = d.get("id").and_then(Value::as_str).unwrap_or("");
                        let pk = d.get("publicKey").and_then(Value::as_str).and_then(|p| b64_decode(p).ok());
                        json!({
                            "id": id,
                            "label": d.get("label"),
                            "fingerprint": pk.map(|p| fingerprint(&p)),
                            // Asked to join and can be approved with its code.
                            "askedToJoin": d.get("joinTag").is_some_and(|t| !t.is_null()),
                            "createdAt": d.get("createdAt"),
                            "revoked": d.get("revokedAt").is_some_and(|v| !v.is_null()),
                            "trusted": trusted.iter().any(|t| t.id == id),
                            "thisDevice": my_device.as_deref() == Some(id),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let my_fingerprint = self.device_key().map(|k| fingerprint(&k.public()));
        // Shown only on this device while it waits: the user types it on a device that syncs.
        let join_code = if phase == "awaiting-approval" { self.vault.get("join-code") } else { None };
        // Library sync (#2748): each listed file's state, and other computers' files. Null when it
        // isn't open to this account, so the app shows no trace of it.
        let library = if s.account.as_ref().is_some_and(|a| a.can_sync && a.library_cloud) {
            let key = s.key_id.unwrap_or(0);
            let on = has_keys && s.enabled && s.kind_on("library");
            let files: serde_json::Map<String, Value> = s
                .library_files
                .keys()
                .map(|p| {
                    let state = if !on {
                        "off"
                    } else if live.library_sending.contains(p) {
                        "syncing"
                    } else if let Some(why) = live.library_skipped.get(p) {
                        why
                    } else if s.library.get(p).is_some_and(|k| !k.deleted && k.key_id == key) {
                        "synced"
                    } else {
                        "pending"
                    };
                    (p.clone(), json!(state))
                })
                .collect();
            let remote: Vec<Value> = s
                .library_remote
                .iter()
                // Include files with a local copy, and thumb-only files that have a thumbnail.
                .filter(|(_, f)| !f.copy.is_empty() || (f.thumb_only && !f.thumbnail_data.is_empty()))
                .map(|(id, f)| {
                    // Thumb-only files have no local copy; expose the original path instead.
                    let path = if f.thumb_only { f.path.clone() } else { f.copy.clone() };
                    let mut obj = json!({
                        "id": id, "deviceId": f.device_id, "device": f.device, "path": path, "originalPath": f.path,
                        "title": f.title, "kind": f.kind, "chat": f.chat, "modifiedAt": f.modified_at, "size": f.size,
                    });
                    if let Some(rev) = s.preview_revisions.get(id).filter(|_| on) {
                        obj["previewRevision"] = json!(rev);
                        obj["fileRevision"] = json!(s.revisions.get(id));
                    } else if !f.thumbnail_data.is_empty() {
                        obj["thumbnailData"] = json!(f.thumbnail_data);
                    }
                    if f.thumb_only {
                        obj["thumbOnly"] = json!(true);
                    }
                    obj
                })
                .collect();
            json!({ "on": on, "files": files, "remote": remote })
        } else {
            Value::Null
        };
        // What syncs on this computer, kind by kind (#3089).
        let mut kinds = json!({ "chats": s.kind_on("chats"), "library": s.kind_on("library") });
        if self.reusable.get().is_some() {
            kinds["reusable"] = json!(s.kind_on(reusable::COLLECTION));
        }
        json!({
            "signedIn": signed_in,
            "projectIcons": if signed_in {
                s.account.as_ref().map(|a| json!({ "accountId": a.id, "version": s.project_icons_version }))
            } else { None },
            // Decision 0116: the account channel, while this account may use Nekko Cloud Relay.
            "relay": if self.relay_included() { self.relay.status() } else { Value::Null },
            "account": s.account.as_ref().map(|a| json!({
                "email": a.email, "plan": a.plan, "canSync": a.can_sync,
                "staff": a.staff, "features": { "billing": a.billing, "libraryCloud": a.library_cloud, "cloudRelay": a.cloud_relay },
            })),
            "library": library,
            "oauthPending": live.oauth.is_some(),
            "keysStoredIn": self.vault.kind(),
            "orgs": orgs::orgs_summary(&s, &live),
            "sync": {
                "phase": phase,
                "enabled": s.enabled,
                // What syncs on this computer, kind by kind (#3089).
                "kinds": kinds,
                "reusableVersion": live.reusable_version,
                "chatMetadataVersion": live.chat_metadata_version,
                "prefsVersion": live.prefs_version,
                "recoveryConfirmed": s.recovery_confirmed,
                "keyEpoch": s.key_id,
                "lastSyncAt": s.last_sync_at,
                "error": s.last_error,
                "progress": live.progress.map(|(done, total)| json!({ "done": done, "total": total })),
                "chats": s.chats.values().filter(|c| !c.deleted).count(),
                "pushed": live.pushed,
                "pulled": live.pulled,
                "skipped": live.skipped,
                "fingerprint": my_fingerprint,
                "joinCode": join_code,
                "devices": devices,
                "usage": live.remote.as_ref().and_then(|r| r.get("usage")).cloned(),
            },
        })
    }

    /// `sync:devices`: the Nekko Cloud page reads the device list again every few seconds while it
    /// is open, so a device that asks to join shows up with Approve without a Sync now (#4031). One
    /// call (`/v1/sync/state`, not the account); the status is published only when the list changed.
    async fn read_devices(&self) -> Result<Value, String> {
        let token = self.token()?;
        let remote = self.api.get(&token, "/v1/sync/state").await.map_err(e)?;
        let moved = {
            let mut live = lock(&self.live);

            // Signed out (or into another account) during the read: sign-out already cleared this.
            if self.token().as_deref() != Ok(token.as_str()) {
                return Err("The Nekko Cloud account changed. Try again.".into());
            }

            let before = live.remote.as_ref().and_then(|r| r.get("devices")).cloned();
            let moved = before.as_ref() != remote.get("devices");
            live.remote = Some(remote);
            moved
        };
        Ok(if moved { self.changed() } else { self.status() })
    }

    /// `cloud:refresh` from a window: the account and sync state are read again unless a refresh
    /// finished in the last few seconds (Settings > Nekko Cloud on every mount, sign-in and Plan on every
    /// window focus all ask), and callers that arrive together share one.
    async fn refresh_coalesced(&self) -> Result<(), String> {
        let token = self.token()?;
        let mut last = self.refreshed.lock().await;
        if last.is_fresh(&token, Instant::now(), coalesce::REFRESH_WITHIN) {
            return Ok(());
        }
        self.refresh().await?;
        last.mark(&token, Instant::now());
        Ok(())
    }

    /// Fetch the account and the sync state from Nekko Cloud.
    async fn refresh(&self) -> Result<(), String> {
        let token = self.token()?;
        let me = self.api.get(&token, "/v1/auth/me").await.map_err(e)?;
        let account = Account::from_api(&me["account"]);
        let look_rev = me["account"]["lookRev"].as_u64();
        {
            let mut s = lock(&self.state);
            if self.token().as_deref() != Ok(token.as_str()) || s.account.as_ref().is_some_and(|a| a.id != account.id) {
                return Err("The Nekko Cloud account changed. Try again.".into());
            }
            s.account = Some(account);
            s.save(&self.dir)?;
        }
        // Never holds up the account; what did not arrive is made up by the next read.
        if let Err(err) = self.sync_look(&token, look_rev).await {
            eprintln!("nekkod: the profile's look did not sync: {err}");
        }
        let remote = self.api.get(&token, "/v1/sync/state").await.map_err(e)?;
        lock(&self.live).remote = Some(remote);
        lock(&self.full_read).done(&token, Instant::now());
        Ok(())
    }

    // ---------------------------------------------------------------- sign-in

    async fn supabase(&self) -> Result<Supabase, String> {
        let mut cached = self.supabase.lock().await;
        if let Some(s) = cached.as_ref() {
            return Ok(s.clone());
        }
        let cfg = self.api.config().await.map_err(|err| {
            if err.code == "sign-in-not-configured" {
                "Nekko Cloud sign-in isn't switched on yet.".to_string()
            } else {
                err.message
            }
        })?;
        let s = Supabase {
            url: cfg["supabaseUrl"].as_str().unwrap_or("").to_string(),
            anon_key: cfg["supabaseAnonKey"].as_str().unwrap_or("").to_string(),
            http: self.api.http.clone(),
        };
        if s.url.is_empty() || s.anon_key.is_empty() {
            return Err("Nekko Cloud sent no sign-in settings.".into());
        }
        *cached = Some(s.clone());
        Ok(s)
    }

    /// The OAuth providers Nekko Cloud says are switched on in Supabase (`providers` in its auth
    /// config, which reads Supabase's public settings). Anything that goes wrong, and an API that
    /// does not list them yet, gives none: the emailed code alone, never a button that cannot work.
    async fn providers(&self) -> Value {
        match self.api.config().await {
            Ok(cfg) => json!(enabled_providers(&cfg)),
            Err(_) => json!([]),
        }
    }

    async fn send_code(&self, email: &str) -> Result<Value, String> {
        if !email.contains('@') || email.len() > 320 {
            return Err("Enter your email address.".into());
        }
        self.supabase().await?.send_code(email).await.map_err(e)?;
        Ok(json!({ "sent": true }))
    }

    async fn verify_code(self: &Arc<Self>, email: &str, code: &str) -> Result<Value, String> {
        let code: String = code.chars().filter(char::is_ascii_digit).collect();
        if code.len() < 6 {
            return Err("Enter the code from the email.".into());
        }
        let access = self.supabase().await?.verify_code(email, &code).await.map_err(e)?;
        self.finish_sign_in(&access).await
    }

    async fn begin_oauth(self: &Arc<Self>, provider: &str) -> Result<Value, String> {
        if !OAUTH_PROVIDERS.contains(&provider) {
            return Err("That sign-in isn't offered.".into());
        }
        let supabase = self.supabase().await?;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|err| format!("Couldn't open the sign-in callback: {err}"))?;
        let port = listener.local_addr().map_err(|err| err.to_string())?.port();
        let redirect = format!("http://127.0.0.1:{port}/callback");
        let (verifier, challenge) = http::pkce();
        let url = supabase.authorize_url(provider, &redirect, &challenge);
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
        if let Some(old) = lock(&self.live).oauth.replace(stop_tx) {
            let _ = old.send(());
        }
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
        let done_tx = Arc::new(Mutex::new(Some(done_tx)));
        let me = self.clone();
        let app = axum::Router::new().route(
            "/callback",
            axum::routing::get(move |q: axum::extract::Query<BTreeMap<String, String>>| {
                let (me, supabase, verifier, done_tx) = (me.clone(), supabase.clone(), verifier.clone(), done_tx.clone());
                async move {
                    // Anything on this machine can open this URL, so nothing it sends is shown
                    // as is, and only a code that PKCE accepts ends the wait.
                    let outcome = match q.get("code") {
                        Some(code) => match supabase.exchange(code, &verifier).await {
                            // Our own API's answer (a plan or account problem) is worth showing.
                            Ok(access) => me.finish_sign_in(&access).await.map(|_| ()).map_err(Some),
                            Err(_) => Err(None),
                        },
                        None => Err(None),
                    };
                    let (title, body) = match &outcome {
                        Ok(()) => ("Signed in", "You're signed in to Nekko Cloud. You can close this tab."),
                        Err(_) => ("Sign-in didn't finish", "Go back to Nekko Agent and try again."),
                    };
                    if outcome.is_ok() {
                        if let Some(tx) = lock(&done_tx).take() {
                            let _ = tx.send(());
                        }
                    } else if let Err(why) = outcome {
                        let why = why.unwrap_or_else(|| "Sign-in didn't finish. Try again.".into());
                        me.edit(|s| s.last_error = Some(why)).ok();
                        me.changed();
                    }
                    axum::response::Html(format!(
                        "<!doctype html><meta charset=utf-8><title>{title}</title><body style=\"font:15px system-ui;display:grid;place-items:center;height:90vh;color:#333\"><div><h1 style=\"font-size:20px\">{title}</h1><p>{body}</p></div>"
                    ))
                }
            }),
        );
        let me = self.clone();
        tokio::spawn(async move {
            let stop = async move {
                tokio::select! {
                    _ = stop_rx => {},
                    _ = done_rx => {},
                    _ = tokio::time::sleep(OAUTH_TTL) => {},
                }
                // Let the browser receive its page before the listener goes.
                tokio::time::sleep(Duration::from_millis(300)).await;
            };
            let _ = axum::serve(listener, app).with_graceful_shutdown(stop).await;
            lock(&me.live).oauth = None;
            me.changed();
        });
        self.changed();
        Ok(json!({ "authUrl": url }))
    }

    async fn finish_sign_in(self: &Arc<Self>, access_token: &str) -> Result<Value, String> {
        let label = lock(&self.state).device_label.clone();
        let res = self.api.session(access_token, &label).await.map_err(e)?;
        let token = res["token"].as_str().ok_or("Nekko Cloud sent no token.")?.to_string();
        let account = Account::from_api(&res["account"]);
        // Refused before anything here changes, and the session just made is ended.
        if let Err(why) = self.account_claim(&account.id) {
            let _ = self.api.send(&token, reqwest::Method::DELETE, "/v1/auth/session", None).await;
            return Err(why);
        }
        let other_account = lock(&self.state).account.as_ref().is_some_and(|old| old.id != account.id);
        if other_account {
            // This computer leaves the old account's org lists, then another account's keys never mix with this one's.
            let old = self.vault.get("token");
            self.withdraw_all(old.as_deref()).await;
            lock(&self.live).orgs = None;
            self.forget_keys();
        }
        {
            // Asked again and held while the sign-in is written: a second sign-in to the same
            // account elsewhere on this computer meanwhile is refused.
            let _claim = match self.account_claim(&account.id) {
                Ok(claim) => claim,
                Err(why) => {
                    let _ = self.api.send(&token, reqwest::Method::DELETE, "/v1/auth/session", None).await;
                    return Err(why);
                }
            };
            let mut s = lock(&self.state);
            if s.account.as_ref().is_some_and(|old| old.id != account.id) {
                s.reset_sync();
                s.chat_groups.clear();
            }
            s.account = Some(account);
            s.last_error = None;
            s.save(&self.dir)?;
            self.vault.set("token", &token)?;
        }
        let _ = self.refresh().await;
        if self.ready() {
            self.kick();
        }
        Ok(self.changed())
    }

    /// The guard's answer for `account_id`; with no guard, nothing to hold.
    fn account_claim(&self, account_id: &str) -> Result<Box<dyn std::any::Any + Send>, String> {
        match self.account_guard.get() {
            Some(guard) => guard(account_id),
            None => Ok(Box::new(())),
        }
    }

    async fn sign_out(&self) -> Result<Value, String> {
        let token = self.token().ok();
        // This computer stops sharing and leaves every org's list while its token still works.
        self.withdraw_all(token.as_deref()).await;
        if let Some(token) = token {
            let _ = self.api.send(&token, reqwest::Method::DELETE, "/v1/auth/session", None).await;
        }
        {
            let _state = lock(&self.state);
            self.vault.delete("token");
        }
        // The device key and keyrings stay: signing in again to the same account
        // picks sync up where it was. Another account's sign-in clears them.
        self.edit(|s| s.enabled = false)?;
        {
            let mut live = lock(&self.live);
            live.remote = None;
            live.orgs = None;
            // How to reach this account's computers goes with the sign-in.
            live.fleet_targets.clear();
            live.fleet_opened.clear();
            live.account_computers.clear();
            live.reach_read_at = None;
        }
        Ok(self.changed())
    }

    /// `DELETE /v1/account`: Nekko Cloud erases the account, its synced data
    /// and its cloud machines. Only once it says so (204) does this device
    /// forget its token, keys and sync state; any other answer keeps them.
    async fn delete_account(&self) -> Result<Value, String> {
        let token = self.token()?;
        match self.api.send(&token, reqwest::Method::DELETE, "/v1/account", None).await {
            Ok(_) => {}
            Err(err) if err.status == 401 => {
                return Err("You're signed out of Nekko Cloud. Sign in again, then delete the account.".into());
            }
            Err(err) if err.status == 502 && err.code == "billing-teardown-failed" => {
                return Err("Nekko Cloud couldn't cancel your subscription, so your account was not deleted. Try again in a few minutes.".into());
            }
            Err(err) if err.status == 502 => {
                return Err("Nekko Cloud couldn't shut down your cloud computer, so your account was not deleted. Try again in a few minutes.".into());
            }
            Err(err) => return Err(err.message),
        }
        self.forget_this_device()?;
        Ok(self.changed())
    }

    /// Forget Nekko Cloud on this device: the token, the device key, every
    /// keyring and the sync state, from the OS keystore and the cloud folder.
    /// Nothing is sent: [`Self::sign_out`] first to end the session too.
    pub fn forget_this_device(&self) -> Result<(), String> {
        // Leave the org lists while the token still exists (in the background; nothing waits on the network).
        self.withdraw_in_background(self.vault.get("token"));
        self.forget_keys();
        self.vault.delete("token");
        let label = lock(&self.state).device_label.clone();
        *lock(&self.state) = State { device_label: label, ..State::default() };
        *lock(&self.live) = Live::default();
        match std::fs::remove_file(State::path(&self.dir)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    /// `cloud:signOut`, for Delete everything.
    pub async fn sign_out_and_forget(&self) -> Result<(), String> {
        self.sign_out().await?;
        self.forget_this_device()
    }

    fn forget_keys(&self) {
        let top = lock(&self.state).key_id.unwrap_or(0);
        for k in 1..=top.max(1) {
            self.vault.delete(&format!("keyring:{k}"));
        }
        self.vault.delete("device-key");
        self.vault.delete("join-code");
        self.forget_org_keys();
        lock(&self.live).proven = None;
        // Other computers' Library files were copies of synced data: they go with the keys.
        let _ = std::fs::remove_dir_all(self.library_dir());
    }

    // ------------------------------------------------------------ keys, devices

    fn device_key_or_new(&self) -> Result<DeviceKey, String> {
        if let Some(k) = self.device_key() {
            return Ok(k);
        }
        let k = DeviceKey::generate();
        let mut raw = k.to_bytes();
        self.vault.set("device-key", &b64_encode(&raw))?;
        raw.zeroize();
        Ok(k)
    }

    /// This device's key and its registered id. Registers the key when this
    /// sign-in's token isn't bound to it yet (first use, or after signing in
    /// again), so revoking the device always ends the token it is using.
    async fn ensure_device(&self, token: &str, join_tag: Option<&[u8; 32]>) -> Result<(DeviceKey, String), String> {
        let key = self.device_key_or_new()?;
        let known = lock(&self.state).device_id.clone();
        let bound = lock(&self.live).remote.as_ref().and_then(|r| r["device"].as_str().map(String::from));
        if let Some(id) = &known
            && bound.as_deref() == Some(id.as_str())
            && join_tag.is_none()
        {
            return Ok((key, id.clone()));
        }
        let label = lock(&self.state).device_label.clone();
        let mut body = json!({ "publicKey": b64_encode(&key.public()), "label": label });
        if let Some(tag) = join_tag {
            body["joinTag"] = json!(b64_encode(tag));
        }
        let id = match self.api.send(token, reqwest::Method::POST, "/v1/sync/devices", Some(body)).await {
            Ok(v) => v["deviceId"].as_str().unwrap_or("").to_string(),
            Err(err) if err.code == "device-revoked" => {
                // This key was revoked: start over with a new one.
                self.forget_keys();
                self.edit(|s| s.reset_sync())?;
                return Err("This device was removed from sync. Turn sync on again to add it back.".into());
            }
            Err(err) => return Err(err.message),
        };
        if known.as_deref().is_some_and(|k| k != id) {
            return Err("Nekko Cloud gave this device a different id. Turn sync off and on again.".into());
        }
        self.edit(|s| s.device_id = Some(id.clone()))?;
        if let Some(r) = lock(&self.live).remote.as_mut() {
            r["device"] = json!(id);
        }
        Ok((key, id))
    }

    fn account_oid(keyring: &Keyring, epoch: u32) -> Result<String, String> {
        object_id(keyring, records::ACCOUNT, &records::account_local_id(epoch)).map_err(|err| err.to_string())
    }

    /// Open an epoch's account record and check it: the right object, the
    /// epoch it claims, the pinned recovery key, and newer than any seen.
    fn open_account(
        &self,
        keyring: &Keyring,
        account_id: &str,
        epoch: u32,
        o: &Value,
    ) -> Result<(AccountRecord, String, u64), String> {
        let bad = || "Nekko Cloud sent an account record that doesn't check out.".to_string();
        let oid = Self::account_oid(keyring, epoch)?;
        let (Some(got_oid), Some(rev), Some(kid), Some(blob)) =
            (o["objectId"].as_str(), o["revision"].as_u64(), o["keyId"].as_u64(), o["blob"].as_str())
        else {
            return Err(bad());
        };
        if got_oid != oid || kid != u64::from(epoch) || o["collection"].as_str() != Some(records::ACCOUNT) {
            return Err(bad());
        }
        let plain = open_record(keyring, account_id, epoch, records::ACCOUNT, &oid, rev, blob).map_err(|_| bad())?;
        let record = AccountRecord::parse(&plain).ok_or_else(bad)?;
        if record.epoch != epoch {
            return Err(bad());
        }
        let pinned = lock(&self.state).recovery_public.clone();
        // The recovery key's public half never changes; a record naming another one is refused.
        if pinned.as_ref().is_some_and(|p| *p != record.recovery_public) {
            return Err(bad());
        }
        if lock(&self.state).revisions.get(&oid).is_some_and(|seen| *seen > rev) {
            return Err("Nekko Cloud sent an older account record than this device has seen.".into());
        }
        Ok((record, oid, rev))
    }

    /// Fetch an epoch's account record (out of feed order). None while it isn't written yet.
    async fn fetch_account(
        &self,
        token: &str,
        keyring: &Keyring,
        account_id: &str,
        epoch: u32,
    ) -> Result<Option<(AccountRecord, String, u64)>, String> {
        let oid = Self::account_oid(keyring, epoch)?;
        match self.api.get(token, &format!("/v1/sync/objects/{}/{oid}", records::ACCOUNT)).await {
            Ok(o) => self.open_account(keyring, account_id, epoch, &o).map(Some),
            Err(err) if err.status == 404 => Ok(None),
            Err(err) => Err(err.message),
        }
    }

    fn keep_account(&self, record: &AccountRecord, oid: &str, rev: u64) -> Result<(), String> {
        let text = String::from_utf8_lossy(&record.to_bytes()).to_string();
        let rp = record.recovery_public.clone();
        self.edit(|s| {
            s.recovery_public = Some(rp);
            s.account_record = Some(text);
            let seen = s.revisions.entry(oid.to_string()).or_insert(0);
            *seen = (*seen).max(rev);
        })
    }

    /// Change the current epoch's account record: apply `f` to the newest one
    /// and push it. When another device moved it first, read theirs and apply
    /// `f` again.
    async fn update_account(&self, token: &str, f: impl Fn(&mut AccountRecord)) -> Result<(), String> {
        let account_id = self.account_id()?;
        for _ in 0..3 {
            let key_id = self.key_id();
            let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
            let mut record = self
                .account_record()
                .filter(|r| r.epoch == key_id)
                .ok_or("This device hasn't read the account record yet. Sync, then try again.")?;
            f(&mut record);
            let oid = Self::account_oid(&keyring, key_id)?;
            let seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
            let revision = seen + 1;
            let blob = seal_record(&keyring, &account_id, key_id, records::ACCOUNT, &oid, revision, &record.to_bytes())
                .map_err(|err| err.to_string())?;
            let obj = json!({ "collection": records::ACCOUNT, "objectId": oid, "revision": revision, "keyId": key_id, "blob": blob });
            self.prove(token, key_id).await?;
            let res = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": [obj] })))
                .await
                .map_err(e)?;
            let r = &res["results"][0];
            match r["status"].as_str() {
                Some("ok") => return self.keep_account(&record, &oid, revision),
                Some("conflict") => {
                    // The server's revision can only be newer than ours; anything else is a rollback.
                    if r["revision"].as_u64().unwrap_or(0) < seen {
                        return Err("Nekko Cloud sent an older account record than this device has seen.".into());
                    }
                    if let Some((rec, oid, rev)) = self.fetch_account(token, &keyring, &account_id, key_id).await? {
                        self.keep_account(&rec, &oid, rev)?;
                    }
                }
                Some("stale-key") => return Err("Another device changed the sync keys. Sync, then try again.".into()),
                other => return Err(format!("Couldn't save the account record ({}).", other.unwrap_or("error"))),
            }
        }
        Err("Couldn't save the account record.".into())
    }

    /// Hold `keyring` as the current epoch, forgetting older ones: records
    /// under an older epoch are never accepted again.
    fn hold_epoch(
        &self,
        epoch: u32,
        keyring: &Keyring,
        record: &AccountRecord,
        oid: &str,
        rev: u64,
    ) -> Result<(), String> {
        let old = lock(&self.state).key_id;
        self.store_keyring(epoch, keyring)?;
        self.edit(|s| {
            if s.key_id != Some(epoch) {
                chat_groups::carry_to_epoch(&mut s.chat_groups);
                s.key_id = Some(epoch);
            }
        })?;
        self.keep_account(record, oid, rev)?;
        if let Some(old) = old.filter(|o| *o != epoch) {
            for k in 1..=old {
                self.vault.delete(&format!("keyring:{k}"));
            }
        }
        Ok(())
    }

    /// First device: make the keyring and the recovery key. Returns the recovery key, shown once.
    async fn turn_on(self: &Arc<Self>) -> Result<Value, String> {
        let token = self.token()?;
        self.refresh().await?;
        if !self.account().is_some_and(|a| a.can_sync) {
            return Err("Sync needs a Pro or Enterprise plan.".into());
        }
        if self.keyring(self.key_id()).is_some() {
            self.edit(|s| s.enabled = true)?;
            self.kick();
            return Ok(json!({ "status": self.changed() }));
        }
        let remote_key = lock(&self.live).remote.as_ref().and_then(|r| r["currentKeyId"].as_u64());
        if remote_key.is_some() {
            self.changed();
            return Err("needs-join: This account already syncs on another device. Add this one with your recovery key, or approve it on that device.".into());
        }
        let account_id = self.account_id()?;
        let (key, device_id) = self.ensure_device(&token, None).await?;
        let keyring = Keyring::generate();
        let recovery = RecoveryKey::generate();
        let recovery_public = recovery.public_key();
        let me = key.public();
        let wrap = wrap_keyring(&keyring, &account_id, 1, Recipient { id: &device_id, public: &me }, &device_id, &key)
            .map_err(|err| err.to_string())?;
        let recovery_wrap = seal_recovery(&recovery_public, &keyring, &account_id, 1).map_err(|err| err.to_string())?;
        self.api
            .send(
                &token,
                reqwest::Method::PUT,
                "/v1/sync/keyrings/1",
                Some(json!({
                    "recoveryWrap": recovery_wrap,
                    "proof": Self::proof(&keyring, 1),
                    "wraps": [{ "deviceId": device_id, "wrap": wrap }],
                })),
            )
            .await
            .map_err(e)?;
        self.mark_proven(&token, 1);
        let label = lock(&self.state).device_label.clone();
        let record = AccountRecord {
            epoch: 1,
            recovery_public: b64_encode(&recovery_public),
            devices: vec![TrustedDevice {
                id: device_id,
                public_key: b64_encode(&me),
                label,
                caps: vec![records::CAP_DEFLATE.into()],
            }],
            compressed: false,
        };
        // Held before it is pushed, so a failed push leaves a record to push again.
        let oid = Self::account_oid(&keyring, 1)?;
        self.hold_epoch(1, &keyring, &record, &oid, 0)?;
        self.edit(|s| {
            s.recovery_confirmed = false;
            s.enabled = true;
            s.last_error = None;
        })?;
        self.update_account(&token, |_| {}).await?;
        let text = recovery.to_text();
        drop(recovery);
        self.kick();
        Ok(json!({ "recoveryKey": text, "status": self.changed() }))
    }

    /// The user typed the recovery key back: it is this account's.
    fn confirm_recovery_key(&self, text: &str) -> Result<Value, String> {
        let rk = RecoveryKey::parse(text).map_err(|err| match err {
            nekko_sync::Error::Checksum => "There's a typo in that recovery key.".to_string(),
            _ => "That isn't a recovery key. It's 11 groups of 5 letters and numbers.".to_string(),
        })?;
        let pinned = lock(&self.state).recovery_public.clone();
        if pinned.as_deref() != Some(b64_encode(&rk.public_key()).as_str()) {
            return Err("That's a recovery key, but not this account's.".into());
        }
        self.edit(|s| s.recovery_confirmed = true)?;
        Ok(self.changed())
    }

    /// Join with the recovery key: open the current epoch's recovery wrap,
    /// check its account record names this recovery key, then add this device.
    async fn restore(self: &Arc<Self>, text: &str) -> Result<Value, String> {
        let token = self.token()?;
        let rk =
            RecoveryKey::parse(text).map_err(|_| "That isn't a valid recovery key. Check it for typos.".to_string())?;
        self.refresh().await?;
        let account_id = self.account_id()?;
        let current = self.remote_key().ok_or("This account doesn't sync yet. Turn sync on instead.")?;
        let (key, device_id) = self.ensure_device(&token, None).await?;
        let ring = self.api.get(&token, &format!("/v1/sync/keyrings/{current}")).await.map_err(e)?;
        let keyring = open_recovery(&rk, &account_id, current, ring["recoveryWrap"].as_str().unwrap_or(""))
            .map_err(|_| "That recovery key doesn't belong to this account.".to_string())?;
        let rp = b64_encode(&rk.public_key());
        self.edit(|s| s.recovery_public = Some(rp.clone()))?;
        // Never invent a record: without the account's own, the other devices would be dropped.
        let (record, oid, rev) = self
            .fetch_account(&token, &keyring, &account_id, current)
            .await?
            .ok_or("Nekko Cloud didn't send this account's record. Try again in a moment.")?;
        let me = key.public();
        let wrap =
            wrap_keyring(&keyring, &account_id, current, Recipient { id: &device_id, public: &me }, &device_id, &key)
                .map_err(|err| err.to_string())?;
        match self
            .api
            .send(
                &token,
                reqwest::Method::PUT,
                &format!("/v1/sync/keyrings/{current}/wraps/{device_id}"),
                Some(json!({ "wrap": wrap, "proof": Self::proof(&keyring, current) })),
            )
            .await
        {
            Ok(_) => self.mark_proven(&token, current),
            Err(err) if err.code == "wrap-exists" => {}
            Err(err) => return Err(err.message),
        }
        self.hold_epoch(current, &keyring, &record, &oid, rev)?;
        self.prove(&token, current).await?;
        self.edit(|s| {
            s.recovery_confirmed = true;
            s.enabled = true;
            s.last_error = None;
        })?;
        let label = lock(&self.state).device_label.clone();
        let me = TrustedDevice {
            id: device_id,
            public_key: b64_encode(&me),
            label,
            caps: vec![records::CAP_DEFLATE.into()],
        };
        self.update_account(&token, |r| r.add(me.clone())).await?;
        self.sync_once().await?;
        Ok(self.changed())
    }

    /// Join by approval: register with a join tag, and show the code to type on a device that syncs.
    async fn request_join(self: &Arc<Self>) -> Result<Value, String> {
        let token = self.token()?;
        let _ = self.refresh().await;
        let account_id = self.account_id()?;
        let key = self.device_key_or_new()?;
        let code = match self.vault.get("join-code").and_then(|t| JoinCode::parse(&t).ok()) {
            Some(c) => c,
            None => {
                let c = JoinCode::generate();
                self.vault.set("join-code", &c.to_text())?;
                c
            }
        };
        let tag = code.tag(&account_id, &key.public());
        self.ensure_device(&token, Some(&tag)).await?;
        self.edit(|s| s.enabled = true)?;
        let _ = self.refresh().await;
        self.changed();
        Ok(json!({ "joinCode": code.to_text(), "status": self.status() }))
    }

    /// The keyring a syncing device wrapped to this one with its join code, once approved.
    async fn finish_join(&self, token: &str) -> Result<bool, String> {
        let (Some(key), Some(device_id)) = (self.device_key(), lock(&self.state).device_id.clone()) else {
            return Ok(false);
        };
        let Some(code) = self.vault.get("join-code").and_then(|t| JoinCode::parse(&t).ok()) else {
            return Ok(false);
        };
        let account_id = self.account_id()?;
        let Some(current) = self.remote_key() else { return Ok(false) };
        // The approval may predate a rotation: look back a few epochs, then catch up through the chain.
        for k in (current.saturating_sub(4).max(1)..=current).rev() {
            let ring = self.api.get(token, &format!("/v1/sync/keyrings/{k}")).await.map_err(e)?;
            let Some(w) = ring["wrap"].as_str() else { continue };
            let Ok(keyring) = unwrap_join(&key, &account_id, k, &device_id, &code, w) else { continue };
            let Some((record, oid, rev)) = self.fetch_account(token, &keyring, &account_id, k).await? else {
                return Ok(false);
            };
            if !record.lists(&device_id, &b64_encode(&key.public())) {
                return Ok(false);
            }
            self.hold_epoch(k, &keyring, &record, &oid, rev)?;
            self.vault.delete("join-code");
            self.edit(|s| s.recovery_confirmed = true)?;
            if k < current {
                self.adopt(token, current).await?;
            }
            return Ok(true);
        }
        Ok(false)
    }

    /// Move to a newer key epoch, one at a time. Each epoch's keyring is taken
    /// only from a wrap made by a device the record of the epoch this device
    /// holds trusts, and only once that epoch's own record lists this device.
    /// True when caught up; false while the new epoch's record isn't written yet.
    async fn adopt(&self, token: &str, target: u32) -> Result<bool, String> {
        let (key, device_id) = match (self.device_key(), lock(&self.state).device_id.clone()) {
            (Some(k), Some(id)) => (k, id),
            _ => return Err("This device has no sync keys.".into()),
        };
        let account_id = self.account_id()?;
        let me = b64_encode(&key.public());
        while self.key_id() < target {
            let next = self.key_id() + 1;
            let trusted = self
                .account_record()
                .filter(|r| r.epoch + 1 == next)
                .ok_or("This device hasn't read the account record yet.")?;
            let ring = self.api.get(token, &format!("/v1/sync/keyrings/{next}")).await.map_err(e)?;
            let Some(w) = ring["wrap"].as_str() else {
                return Err(REMOVED.into());
            };
            let keyring = trusted
                .devices
                .iter()
                .find_map(|d| {
                    let public = b64_decode(&d.public_key).ok()?;
                    unwrap_keyring(&key, &account_id, next, &device_id, &d.id, &public, w).ok()
                })
                .ok_or("A new sync key came from a device this one doesn't trust. It was refused.")?;
            let Some((record, oid, rev)) = self.fetch_account(token, &keyring, &account_id, next).await? else {
                return Ok(false);
            };
            if !record.lists(&device_id, &me) {
                return Err(REMOVED.into());
            }
            self.hold_epoch(next, &keyring, &record, &oid, rev)?;
        }
        Ok(true)
    }

    /// On a syncing device: add a device that asked to join, with the code it shows.
    async fn approve(self: &Arc<Self>, device_id: &str, code: &str) -> Result<Value, String> {
        let token = self.token()?;
        let code = JoinCode::parse(code).map_err(|_| "Type the 16-character code the new device shows.".to_string())?;
        self.sync_once().await?;
        let account_id = self.account_id()?;
        let remote = lock(&self.live).remote.clone().unwrap_or(Value::Null);
        let d = remote["devices"]
            .as_array()
            .and_then(|l| l.iter().find(|d| d["id"].as_str() == Some(device_id)))
            .cloned()
            .ok_or("That device isn't on this account.")?;
        if d["revokedAt"].as_str().is_some() {
            return Err("That device was removed.".into());
        }
        let label = d["label"].as_str().unwrap_or("").to_string();
        // The key Nekko Cloud shows must be the one the code was made for; a swapped key fails here.
        let public = b64_decode(d["publicKey"].as_str().unwrap_or("")).map_err(|_| "bad device key")?;
        let tag = d["joinTag"].as_str().and_then(|t| b64_decode(t).ok()).unwrap_or_default();
        if !code.verifies(&account_id, &public, &tag) {
            return Err(format!("That code doesn't match {label}. Check the code on that device and type it again."));
        }
        // Its caps are its own to say: it lists them itself once it syncs (`compression_step`).
        let joining = TrustedDevice { id: device_id.into(), public_key: b64_encode(&public), label, caps: Vec::new() };
        self.update_account(&token, |r| r.add(joining.clone())).await?;
        let key_id = self.key_id();
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
        let wrap = wrap_for_join(&keyring, &account_id, key_id, Recipient { id: device_id, public: &public }, &code)
            .map_err(|err| err.to_string())?;
        self.prove(&token, key_id).await?;
        self.api
            .send(
                &token,
                reqwest::Method::PUT,
                &format!("/v1/sync/keyrings/{key_id}/wraps/{device_id}"),
                Some(json!({ "wrap": wrap })),
            )
            .await
            .map_err(e)?;
        let _ = self.refresh().await;
        Ok(self.changed())
    }

    /// Remove a device and move every other trusted device to a new key epoch,
    /// then seal everything again under it.
    async fn revoke(self: &Arc<Self>, device_id: &str) -> Result<Value, String> {
        let token = self.token()?;
        let my_id = lock(&self.state).device_id.clone().unwrap_or_default();
        if my_id == device_id {
            return Err("To stop syncing this device, turn sync off or sign out.".into());
        }
        // Catch up first: a rotation starts from the newest epoch and record.
        self.sync_once().await?;
        // And hold every org key this account has: they are written again under the new epoch.
        self.collect_all_org_keys(&token).await;
        let account_id = self.account_id()?;
        let key = self.device_key().ok_or("This device has no sync keys.")?;
        let current = self.key_id();
        let mut record = self
            .account_record()
            .filter(|r| r.epoch == current)
            .ok_or("This device hasn't read the account record yet.")?;
        self.prove(&token, current).await?;
        self.api
            .send(&token, reqwest::Method::DELETE, &format!("/v1/sync/devices/{device_id}"), None)
            .await
            .map_err(e)?;
        self.refresh().await?;
        record.devices.retain(|d| d.id != device_id);
        // Devices Nekko Cloud no longer has (removed elsewhere) can't take a wrap.
        let remote = lock(&self.live).remote.clone().unwrap_or(Value::Null);
        let live_ids: BTreeSet<String> = remote["devices"]
            .as_array()
            .map(|l| {
                l.iter()
                    .filter(|d| d["revokedAt"].is_null())
                    .filter_map(|d| d["id"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        record.devices.retain(|d| live_ids.contains(&d.id) || d.id == my_id);
        let old = self.keyring(current).ok_or("This device has no sync keys.")?;
        let next = current + 1;
        let new = old.rotate();
        let mut wraps = Vec::new();
        for d in &record.devices {
            let public = b64_decode(&d.public_key).map_err(|_| "bad device key")?;
            let wrap = wrap_keyring(&new, &account_id, next, Recipient { id: &d.id, public: &public }, &my_id, &key)
                .map_err(|err| err.to_string())?;
            wraps.push(json!({ "deviceId": d.id, "wrap": wrap }));
        }
        let rp = b64_decode(&record.recovery_public).map_err(|_| "bad recovery key")?;
        let recovery_wrap = seal_recovery(&rp, &new, &account_id, next).map_err(|err| err.to_string())?;
        self.api
            .send(
                &token,
                reqwest::Method::PUT,
                &format!("/v1/sync/keyrings/{next}"),
                Some(json!({ "recoveryWrap": recovery_wrap, "proof": Self::proof(&new, next), "wraps": wraps })),
            )
            .await
            .map_err(e)?;
        self.mark_proven(&token, next);
        record.epoch = next;
        let oid = Self::account_oid(&new, next)?;
        self.hold_epoch(next, &new, &record, &oid, 0)?;
        self.update_account(&token, |_| {}).await?;
        // Org keys follow the account to the new epoch, and each org this account can rotate gets a
        // new key too: the removed device may have held the old one. Best effort; the next list retries.
        let _ = self.reseal_org_keys(&token).await;
        let _ = self.rotate_org_keys(&token).await;
        // Every chat is pushed again under the new epoch (Synced.key_id is now behind).
        self.sync_once().await?;
        Ok(self.changed())
    }

    async fn delete_all(&self) -> Result<Value, String> {
        let token = self.token()?;
        // A device holding the current keys proves it; one that doesn't falls back to a fresh sign-in.
        let _ = self.refresh().await;
        if let Some(current) = self.remote_key().filter(|k| *k == self.key_id() && self.keyring(*k).is_some()) {
            let _ = self.prove(&token, current).await;
        }
        self.api.send(&token, reqwest::Method::DELETE, "/v1/sync", None).await.map_err(|err| {
            if err.code == "needs-fresh-sign-in" {
                "To delete everything without a synced device, sign out and sign in again first.".to_string()
            } else {
                err.message
            }
        })?;
        self.forget_keys();
        self.edit(|s| s.reset_sync())?;
        {
            let mut live = lock(&self.live);
            live.shares.clear();
            live.orgs = None;
        }
        let _ = self.refresh().await;
        Ok(self.changed())
    }

    // ------------------------------------------------------------------- sync

    fn remote_key(&self) -> Option<u32> {
        lock(&self.live).remote.as_ref().and_then(|r| r["currentKeyId"].as_u64()).and_then(|k| u32::try_from(k).ok())
    }

    fn set_progress(&self, p: Option<(usize, usize)>) {
        lock(&self.live).progress = p;
        self.changed();
    }

    /// One pass, from a user action: the account and sync state are read in full first, then one
    /// pull and push, repeated (up to three times) while pushes conflict.
    pub async fn sync_once(self: &Arc<Self>) -> Result<(), String> {
        self.sync_with(false).await
    }

    /// A local archive or restore should wake sync only for a participating computer.
    pub async fn sync_archive_change(self: &Arc<Self>) -> Result<(), String> {
        if self.ready() && lock(&self.state).kind_on("chats") {
            self.sync_quick().await?;
        }
        Ok(())
    }

    /// A pass from a timer, a nudge, the channel coming up or a wake from sleep: it only pulls (and
    /// pushes what changed here), without reading the account and sync state again, unless a full
    /// read is due (on start, asked for by a settings or organizations nudge, or 10 minutes old).
    pub async fn sync_quick(self: &Arc<Self>) -> Result<(), String> {
        let token = self.token()?;
        let due = lock(&self.full_read).due(&token, Instant::now()) || lock(&self.live).remote.is_none();
        self.sync_with(!due).await
    }

    async fn sync_with(self: &Arc<Self>, pull_only: bool) -> Result<(), String> {
        let _one = self.run.lock().await;
        let token = self.token()?;
        {
            let mut live = lock(&self.live);
            live.syncing = true;
            live.pushed = 0;
            live.pulled = 0;
        }
        self.changed();
        let result = self.pass(&token, pull_only).await;
        {
            let mut live = lock(&self.live);
            live.syncing = false;
            live.progress = None;
        }
        let err = result.as_ref().err().cloned();
        self.edit(|s| {
            s.last_error = err.clone();
            if err.is_none() {
                s.last_sync_at = Some(nekko_js::now_ms_f64());
            }
        })?;
        // Something new is in Nekko Cloud: the account's other devices pull now (decision 0116).
        if err.is_none() && lock(&self.live).pushed > 0 {
            self.relay.nudge("sync");
        }
        self.changed();
        result
    }

    async fn pass(self: &Arc<Self>, token: &str, pull_only: bool) -> Result<(), String> {
        if !pull_only {
            self.refresh().await?;
        }
        let held = lock(&self.state).key_id;
        let remote_key = self.remote_key();
        if held.is_some() && remote_key.is_none() {
            // Everything synced was deleted (on another device, or by the server).
            self.forget_keys();
            self.edit(|s| s.reset_sync())?;
            return Err("Everything synced was deleted from Nekko Cloud. Turn sync on to start again.".into());
        }
        if self.keyring(self.key_id()).is_none() {
            if !self.finish_join(token).await? {
                return Ok(()); // still waiting to be approved
            }
        } else {
            // Signed in again since this device registered: bind the new token to it.
            self.ensure_device(token, None).await?;
        }
        let remote_key = remote_key.unwrap_or(0);
        if remote_key < self.key_id() {
            return Err("Nekko Cloud reports an older sync key than this device holds. Nothing was synced.".into());
        }
        if remote_key > self.key_id() && !self.adopt(token, remote_key).await? {
            return Ok(()); // the new epoch's record isn't written yet
        }
        self.edit(|s| {
            if !s.chat_groups_ready {
                s.chat_groups_ready = true;
                s.cursor = 0;
                s.rewinds += 1;
            }
            // An older build passed over the settings it did not know: pull them once.
            if !s.profile_settings_ready {
                s.profile_settings_ready = true;
                s.cursor = 0;
                s.rewinds += 1;
            }
            if !s.z_ready {
                s.z_ready = true;
                s.z_catchup = s.cursor > 0;
            }
        })?;
        for _ in 0..3 {
            if !self.pull(token).await? {
                // A newer epoch appeared mid-pull.
                let top = self.refresh().await.ok().and_then(|_| self.remote_key()).unwrap_or(0);
                if !self.adopt(token, top).await? {
                    return Ok(());
                }
                continue;
            }
            if !pull_only && self.compression_step(token).await? {
                self.pull(token).await?;
            }
            // Pictures chats here are still waiting for; one that fails waits for the next pass.
            let _ = self.fetch_wanted_pictures(token).await;
            // Merge all pulled pins records and apply the result to chat files (decision 0139).
            if let Err(err) = self.apply_merged_pins() {
                eprintln!("nekkod: apply_merged_pins: {err}");
            }
            self.prove(token, self.key_id()).await?;
            let icons_again = self.push_project_icons(token).await?;
            let chats_again = self.push(token).await?;
            let groups_again = self.push_chat_groups(token).await?;
            let library_again = self.push_library(token).await?;
            let reusable_again = self.push_reusable(token).await?;
            // The profile's settings; a failure waits for the next pass.
            let prefs_again = self.push_prefs(token).await.unwrap_or(false);
            // This device's pins record; a failure waits for the next pass.
            let pins_again = self.push_pins(token).await.unwrap_or(false);
            // How this computer is reached (decision 0128); a failure waits for the next pass.
            if let Err(err) = self.push_reach(token).await {
                eprintln!("nekkod: {err}");
            }
            if !chats_again
                && !groups_again
                && !library_again
                && !reusable_again
                && !prefs_again
                && !pins_again
                && !icons_again
            {
                return Ok(());
            }
        }
        // Org keys written under an older account epoch are written again for the other devices.
        let _ = self.reseal_org_keys(token).await;
        Ok(())
    }

    /// After a pull has read the account record (decision 0124): pull again from the start once if
    /// this computer predates deflated records and the account has used them (true then), and list
    /// that this computer opens them. Listing it is a one-time write that never fails a pass.
    async fn compression_step(&self, token: &str) -> Result<bool, String> {
        let key_id = self.key_id();
        let Some(record) = self.account_record().filter(|r| r.epoch == key_id) else { return Ok(false) };
        let mut again = false;
        if lock(&self.state).z_catchup {
            // The saved copy may come from a build that dropped the mark: ask for the newest.
            let mut used = record.compressed;
            if !used
                && let (Ok(account_id), Some(keyring)) = (self.account_id(), self.keyring(key_id))
                && let Ok(Some((fresh, _, _))) = self.fetch_account(token, &keyring, &account_id, key_id).await
            {
                used = fresh.compressed;
            }
            self.edit(|s| {
                s.z_catchup = false;
                if used {
                    s.cursor = 0;
                    s.rewinds += 1;
                }
            })?;
            again = used;
        }
        let me = lock(&self.state).device_id.clone().unwrap_or_default();
        if record.devices.iter().any(|d| d.id == me && !d.can(records::CAP_DEFLATE)) {
            let _ = self
                .update_account(token, |r| {
                    if let Some(d) = r.devices.iter_mut().find(|d| d.id == me)
                        && !d.can(records::CAP_DEFLATE)
                    {
                        d.caps.push(records::CAP_DEFLATE.into());
                    }
                })
                .await;
        }
        Ok(again)
    }

    /// Pull and apply everything new. False when it stopped at a record under
    /// a newer key epoch than this device holds (it stays unread until then).
    /// A record whose kind is off here is passed over unapplied (`State::kinds_off`).
    /// A kind turned back on mid-pull moves the cursor back: the pull notices
    /// (`State::rewinds`) and carries on from there rather than past it.
    async fn pull(&self, token: &str) -> Result<bool, String> {
        let account_id = self.account_id()?;
        loop {
            let (since, rewinds) = {
                let s = lock(&self.state);
                (s.cursor, s.rewinds)
            };
            let page = self
                .api
                .get(token, &format!("/v1/sync/pull?since={since}&limit={PULL_PAGE}&previews=defer"))
                .await
                .map_err(e)?;
            lock(&self.live).preview_batches = page["previewBatches"] == true;
            let objects = page["objects"].as_array().cloned().unwrap_or_default();
            let held = self.key_id();
            // Moves the cursor on, unless a kind came back on since this page began.
            let advance = |to: u64| -> Result<bool, String> {
                let mut rewound = false;
                self.edit(|s| {
                    if s.rewinds == rewinds {
                        s.cursor = s.cursor.max(to);
                    } else {
                        rewound = true;
                    }
                })?;
                Ok(!rewound)
            };
            let page_end = self.saving_once(|| {
                for o in &objects {
                    if o["keyId"].as_u64().is_some_and(|k| k > u64::from(held)) {
                        return Ok(PageEnd::NewerEpoch);
                    }
                    let skip = lock(&self.state).skips_collection(o["collection"].as_str().unwrap_or(""));
                    if !skip {
                        self.apply(&account_id, o)?;
                    }
                    if let Some(seq) = o["seq"].as_u64()
                        && !advance(seq)?
                    {
                        return Ok(PageEnd::Rewound);
                    }
                }
                let next = page["next"].as_u64().unwrap_or(since);
                Ok(if advance(next)? { PageEnd::Applied } else { PageEnd::Rewound })
            })?;
            match page_end {
                PageEnd::NewerEpoch => return Ok(false),
                PageEnd::Rewound => continue,
                PageEnd::Applied => {}
            }
            if page["more"].as_bool() != Some(true) || objects.is_empty() {
                return Ok(true);
            }
        }
    }

    /// Open and apply one pulled object. Only records under the epoch this
    /// device holds count: an older epoch's are what a revoked device could
    /// still write. Anything that doesn't open, or isn't newer than a revision
    /// seen before (a rollback), is ignored.
    fn apply(&self, account_id: &str, o: &Value) -> Result<(), String> {
        if o["collection"] == previews::COLLECTION {
            return self.note_preview(o);
        }
        let (Some(collection), Some(oid), Some(rev), Some(kid), Some(blob)) = (
            o["collection"].as_str(),
            o["objectId"].as_str(),
            o["revision"].as_u64(),
            o["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()),
            o["blob"].as_str(),
        ) else {
            return Ok(());
        };
        let key_id = self.key_id();
        // A picture is checked against its own name, so an older revision of one is no rollback:
        // it is opened again when a chat here still wants it (fetched one by one).
        let seen_before = lock(&self.state).revisions.get(oid).is_some_and(|seen| *seen >= rev);
        if kid != key_id || (seen_before && collection != records::PICTURE) {
            return Ok(());
        }
        let Some(keyring) = self.keyring(kid) else { return Ok(()) };
        match collection {
            chat_groups::COLLECTION => self.apply_chat_group(account_id, &keyring, kid, oid, rev, blob)?,
            reach::REACH => self.apply_reach(&keyring, account_id, kid, oid, rev, blob)?,
            records::ACCOUNT => {
                if Self::account_oid(&keyring, kid).as_deref() != Ok(oid) {
                    return Ok(());
                }
                if let Ok((record, oid, rev)) = self.open_account(&keyring, account_id, kid, o) {
                    self.keep_account(&record, &oid, rev)?;
                    let me = lock(&self.state).device_id.clone().unwrap_or_default();
                    if !record.trusts(&me) {
                        return Err(REMOVED.into());
                    }
                }
            }
            reusable::COLLECTION => {
                let Ok(plain) = open_record(&keyring, account_id, kid, collection, oid, rev, blob) else {
                    return Ok(());
                };
                self.apply_reusable(&keyring, oid, rev, kid, &plain)?;
            }
            prefs::COLLECTION => {
                let Ok(plain) = open_record(&keyring, account_id, kid, collection, oid, rev, blob) else {
                    return Ok(());
                };
                self.apply_prefs(&keyring, oid, rev, kid, &plain)?;
            }
            records::CHAT => {
                let Ok(plain) = open_record(&keyring, account_id, kid, collection, oid, rev, blob) else {
                    return Ok(());
                };
                let Some(rec) = records::parse_chat(&plain) else { return Ok(()) };
                let id = match &rec {
                    ChatRecord::Chat(c) => c["id"].as_str().unwrap_or("").to_string(),
                    ChatRecord::Deleted { .. } => {
                        // A tombstone names its chat only through the object id: find it among ours.
                        let known = lock(&self.state).chats.keys().cloned().collect::<Vec<_>>();
                        match known.into_iter().find(|id| object_id(&keyring, records::CHAT, id).as_deref() == Ok(oid))
                        {
                            Some(id) => id,
                            None => {
                                return self.edit(|s| {
                                    s.revisions.insert(oid.into(), rev);
                                });
                            }
                        }
                    }
                };
                // The record must be the one filed under this chat's id: the server can't swap chats.
                if object_id(&keyring, records::CHAT, &id).as_deref() != Ok(oid) || !nekko_store::valid_id(&id) {
                    return Ok(());
                }
                let local = self.sessions.get(&id);
                let busy = (self.busy)(&id);
                match rec {
                    ChatRecord::Chat(mut chat) => {
                        // A home refresh must not clear a local sync exclusion before we
                        // collect this device's pin and archive decisions for publication.
                        if records::excluded(&chat).is_some()
                            || local.as_ref().is_some_and(|l| records::excluded(l).is_some())
                        {
                            return self.edit(|s| {
                                s.revisions.insert(oid.into(), rev);
                            });
                        }
                        let theirs = records::updated_at(&chat);
                        let me = lock(&self.state).device_id.clone().unwrap_or_default();
                        // Its pictures (#3298): the chat store puts each back from beside the
                        // chats; those not there yet are fetched after the pull.
                        let home = records::home_of(&chat).unwrap_or(&me).to_string();
                        let pictures: Vec<String> =
                            records::picture_refs(&chat).iter().map(|n| records::picture_local_id(&home, n)).collect();
                        let missing: Vec<String> = records::picture_refs(&chat)
                            .into_iter()
                            .filter(|n| !self.sessions.has_blob(n))
                            .map(|n| records::picture_local_id(&home, &n))
                            .collect();
                        // Whose chat it is (#3143): another computer's, this one's, or not said
                        // (a record from before records named their computer).
                        let named = records::home_of(&chat).is_some();
                        let foreign = records::home_of(&chat).is_some_and(|h| h != me);
                        let take = if foreign {
                            // A copy removed here stays removed.
                            let removed = lock(&self.state).chats.get(&id).is_some_and(|k| k.foreign && k.deleted);
                            // Its computer's copy wins, unless this computer carried on a chat
                            // nobody had claimed yet: then this one claims it with its newer copy.
                            !removed
                                && local
                                    .as_ref()
                                    .is_none_or(|l| records::home_of(l).is_some() || theirs >= records::updated_at(l))
                        } else {
                            local.as_ref().is_none_or(|l| theirs > records::updated_at(l))
                        };
                        let same = !foreign && local.as_ref().is_some_and(|l| theirs == records::updated_at(l));
                        if foreign {
                            if let Some(l) = &local {
                                records::preserve_copy(l, &mut chat, &me);
                            }
                        } else if let Some(o) = chat.as_object_mut() {
                            // This computer's own chat: the file says nothing about a home.
                            o.remove(records::HOME);
                        }
                        if take && !busy && self.sessions.put_synced(&chat).is_ok() {
                            lock(&self.live).pulled += 1;
                        }
                        let synced = Synced {
                            updated_at: theirs,
                            project_key: chat["chatProject"]["projectKey"].as_str().map(str::to_owned),
                            digest: records::digest(&plain),
                            deleted: false,
                            key_id: kid,
                            homed: named,
                            foreign,
                            pictured: true,
                            pictures,
                        };
                        self.edit(|s| {
                            s.revisions.insert(oid.into(), rev);
                            // Only when we took it (or already had it); otherwise our newer copy still needs pushing.
                            if (take && !busy) || same {
                                s.chats.insert(id.clone(), synced);
                                s.pictures_wanted.extend(missing);
                            }
                        })?;
                    }
                    ChatRecord::Deleted { at } => {
                        let foreign = local.as_ref().is_some_and(|l| {
                            records::home_of(l).is_some_and(|h| Some(h) != lock(&self.state).device_id.as_deref())
                        });
                        if let Some(l) = &local
                            && (foreign || records::updated_at(l) <= at)
                            && !busy
                        {
                            let _ = self.sessions.delete(&id);
                        }
                        self.edit(|s| {
                            s.revisions.insert(oid.into(), rev);
                            s.chats.insert(
                                id.clone(),
                                Synced {
                                    updated_at: at,
                                    project_key: None,
                                    digest: String::new(),
                                    deleted: true,
                                    key_id: kid,
                                    homed: true,
                                    foreign,
                                    pictured: true,
                                    pictures: Vec::new(),
                                },
                            );
                        })?;
                    }
                }
            }
            records::PICTURE => self.apply_picture(&keyring, account_id, kid, oid, rev, blob, seen_before)?,
            LIBRARY => self.apply_library(&keyring, account_id, kid, oid, rev, blob)?,
            records::PINS => self.apply_pins(&keyring, account_id, kid, oid, rev, blob)?,
            project_icons::COLLECTION => self.apply_project_icon(&keyring, account_id, kid, oid, rev, blob)?,
            _ => {}
        }
        Ok(())
    }

    /// A chat's picture (#3298): kept beside the chats under its blob name, where a chat's
    /// `nekko-blob:` reference finds it. One that isn't the record filed under its computer and
    /// name, or whose bytes don't hash to its name, is ignored. A tombstone only notes that its
    /// computer's chats no longer refer to it; a copy here that still does keeps its picture.
    #[allow(clippy::too_many_arguments)]
    fn apply_picture(
        &self,
        keyring: &Keyring,
        account_id: &str,
        kid: u32,
        oid: &str,
        rev: u64,
        blob: &str,
        seen_before: bool,
    ) -> Result<(), String> {
        let Ok(plain) = open_record(keyring, account_id, kid, records::PICTURE, oid, rev, blob) else {
            return Ok(());
        };
        let Some(rec) = records::parse_picture(&plain) else { return Ok(()) };
        let local = rec.local_id();
        if object_id(keyring, records::PICTURE, &local).as_deref() != Ok(oid) {
            return Ok(());
        }
        let deleted = matches!(rec, records::PictureRecord::Deleted { .. });
        if let records::PictureRecord::Picture { name, bytes, .. } = &rec
            && self.sessions.put_blob(name, bytes).is_ok()
        {
            lock(&self.live).pulled += usize::from(!seen_before);
        }
        self.edit(|s| {
            s.pictures_wanted.remove(&local);
            if !seen_before {
                s.revisions.insert(oid.into(), rev);
                s.pictures.insert(local.clone(), state::PictureSynced { key_id: kid, deleted });
            }
        })
    }

    /// Fetch, a few at a time, the pictures chats here refer to that are not beside them yet (a chat
    /// that arrived before its picture, or a picture removed here since). One Nekko Cloud has no
    /// record of, or only a tombstone for, is no longer looked for.
    async fn fetch_wanted_pictures(&self, token: &str) -> Result<(), String> {
        let wanted: Vec<String> = lock(&self.state).pictures_wanted.iter().take(PULL_PAGE as usize).cloned().collect();
        if wanted.is_empty() {
            return Ok(());
        }
        let account_id = self.account_id()?;
        let Some(keyring) = self.keyring(self.key_id()) else { return Ok(()) };
        coalesce::for_each_bounded(wanted, PICTURE_FETCHES, |local| {
            let (account_id, keyring) = (&account_id, &keyring);
            async move {
                let name = local.rsplit('\n').next().unwrap_or("");
                if !self.sessions.has_blob(name) {
                    let oid = object_id(keyring, records::PICTURE, &local).map_err(|err| err.to_string())?;
                    match self.api.get(token, &format!("/v1/sync/objects/{}/{oid}", records::PICTURE)).await {
                        Ok(o) => self.apply(account_id, &o)?,
                        Err(err) if err.status == 404 => {}
                        Err(err) => return Err(e(err)),
                    }
                }
                // Arrived, or nothing more will: either way it is not looked for again.
                self.edit(|s| {
                    s.pictures_wanted.remove(&local);
                })
            }
        })
        .await
    }

    /// Another computer's Library file: a read-only copy under `<data>/cloud/library/<folder key>/`,
    /// replaced by each newer revision and removed by its tombstone. This computer's own records only
    /// move the revision on. A record that doesn't open, or isn't the one filed under its own
    /// computer and path, is ignored. Applied whatever the switch says, so nothing pulled is lost.
    fn apply_library(
        &self,
        keyring: &Keyring,
        account_id: &str,
        kid: u32,
        oid: &str,
        rev: u64,
        blob: &str,
    ) -> Result<(), String> {
        let Ok(plain) = open_record(keyring, account_id, kid, LIBRARY, oid, rev, blob) else { return Ok(()) };
        let Some(rec) = library::parse(&plain) else { return Ok(()) };
        if object_id(keyring, LIBRARY, &rec.local_id()).as_deref() != Ok(oid) {
            return Ok(());
        }
        let mine = lock(&self.state).device_id.clone().unwrap_or_default();
        let from = match &rec {
            LibraryRecord::File(f, _) => f.device_id.clone(),
            LibraryRecord::Deleted { device_id, .. } => device_id.clone(),
        };
        if from == mine {
            return self.edit(|s| {
                s.preview_revisions.remove(oid);
                s.revisions.insert(oid.into(), rev);
            });
        }
        // The copy this record replaces, if any, goes first (and its folder, once empty).
        if let Some(old) = lock(&self.state).library_remote.get(oid).map(|f| PathBuf::from(&f.copy)) {
            let _ = std::fs::remove_file(&old);
            if let Some(dir) = old.parent() {
                let _ = std::fs::remove_dir(dir);
            }
        }
        match rec {
            LibraryRecord::File(mut f, data) => {
                if f.thumb_only {
                    // Thumb-only record (#3044): the file was too large on the other computer.
                    // Store the metadata and thumbnail but write nothing to disk.
                    lock(&self.live).pulled += 1;
                    return self.edit(|s| {
                        s.preview_revisions.remove(oid);
                        s.revisions.insert(oid.into(), rev);
                        s.library_remote.insert(oid.into(), f);
                    });
                }
                // Files from one folder on one computer share a folder here, so a design's
                // numbered versions still read as one design.
                let folder = self.library_dir().join(library::folder_key(&f.device_id, &f.path));
                let copy = folder.join(library::safe_name(&f.path));
                let written = std::fs::create_dir_all(&folder).and_then(|_| std::fs::write(&copy, &data)).is_ok();
                if written {
                    f.copy = copy.to_string_lossy().into_owned();
                    lock(&self.live).pulled += 1;
                }
                self.edit(|s| {
                    s.preview_revisions.remove(oid);
                    s.revisions.insert(oid.into(), rev);
                    if written {
                        s.library_remote.insert(oid.into(), f);
                    } else {
                        s.library_remote.remove(oid);
                    }
                })
            }
            LibraryRecord::Deleted { .. } => self.edit(|s| {
                s.preview_revisions.remove(oid);
                s.revisions.insert(oid.into(), rev);
                s.library_remote.remove(oid);
            }),
        }
    }

    /// A per-device pins record (decision 0139): store the other device's pin decisions so they
    /// can be merged after the pull completes. This device's own record is ignored (we read pins
    /// from local chat files). The record must hash to its declared object id.
    fn apply_pins(
        &self,
        keyring: &Keyring,
        account_id: &str,
        kid: u32,
        oid: &str,
        rev: u64,
        blob: &str,
    ) -> Result<(), String> {
        let Ok(plain) = open_record(keyring, account_id, kid, records::PINS, oid, rev, blob) else {
            return Ok(());
        };
        let Some(rec) = records::parse_pins(&plain) else { return Ok(()) };
        if object_id(keyring, records::PINS, &records::pins_local_id(&rec.device_id)).as_deref() != Ok(oid) {
            return Ok(());
        }
        let me = lock(&self.state).device_id.clone().unwrap_or_default();
        self.edit(|s| {
            s.revisions.insert(oid.into(), rev);
            if rec.device_id != me {
                s.device_pins.insert(rec.device_id.clone(), rec.entries);
                s.device_archives.insert(rec.device_id, rec.archives);
            }
        })
    }

    /// Merge pins and archives independently. Save own chats so their record also
    /// carries the result to older readers; a foreign copy keeps its home clock.
    fn apply_merged_pins(&self) -> Result<(), String> {
        let mut st = lock(&self.state).clone();
        let me = st.device_id.clone().unwrap_or_default();
        if me.is_empty() || !st.kind_on("chats") {
            return Ok(());
        }
        let summaries = self.sessions.summaries();
        let deleted = |id: &str| st.chats.get(id).is_some_and(|c| c.deleted);
        let local = records::PinsRecord::from_summaries(&me, &summaries, deleted);
        st.device_pins.insert(me.clone(), local.entries);
        st.device_archives.insert(me.clone(), local.archives);
        let pins = records::merge_decisions(st.device_pins.iter().map(|(id, m)| (id.as_str(), m)), |e| e.at);
        let archives = records::merge_decisions(st.device_archives.iter().map(|(id, m)| (id.as_str(), m)), |e| e.at);
        for summary in &summaries {
            let Some(id) = summary["id"].as_str() else { continue };
            if deleted(id) || records::excluded(summary).is_some() {
                continue;
            }
            let pin = pins.get(id).map(|(e, _)| *e);
            let archive = archives.get(id).map(|(e, _)| *e);
            if !records::decisions_differ(summary, pin, archive) {
                continue;
            }
            // A remote action cannot stop a turn on its owner. Leave the decision in
            // the device record and apply it on a later pass once the tree is idle.
            let archive = archive.filter(|a| {
                a.archived_at.is_none()
                    || !nekko_store::chat_and_descendants(id, &summaries).iter().any(|chat| (self.busy)(chat))
            });
            if !records::decisions_differ(summary, pin, archive) {
                continue;
            }
            if records::home_of(summary).is_some_and(|h| h != me) {
                let Some(mut chat) = self.sessions.get(id) else { continue };
                if let Some(o) = chat.as_object_mut()
                    && records::apply_decisions(o, pin, archive)
                {
                    self.sessions.put_synced(&chat)?;
                }
            } else {
                self.sessions.update_if(id, |chat| Ok(records::apply_decisions(chat, pin, archive)))?;
            }
            lock(&self.live).chat_metadata_version += 1;
        }
        Ok(())
    }

    /// Push this device's pins record when it changed or the key epoch did (decision 0139).
    /// Like reach, this device is the only writer of its own pins record.
    async fn push_pins(&self, token: &str) -> Result<bool, String> {
        if !lock(&self.state).kind_on("chats") {
            return Ok(false);
        }
        let key_id = self.key_id();
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
        let account_id = self.account_id()?;
        let me = {
            let s = lock(&self.state);
            s.device_id.clone().unwrap_or_default()
        };
        if me.is_empty() {
            return Ok(false);
        }
        let summaries = self.sessions.summaries();
        let record = {
            let st = lock(&self.state);
            records::PinsRecord::from_summaries(&me, &summaries, |id| st.chats.get(id).is_some_and(|c| c.deleted))
        };
        let plain = records::lifecycle_plaintext(&me, &record.entries, &record.archives);
        let now_digest = records::digest(&plain);
        {
            let s = lock(&self.state);
            if s.pins.as_ref().is_some_and(|p| p.digest == now_digest && p.key_id == key_id) {
                return Ok(false); // unchanged
            }
            // Skip the first push of an empty record: other devices treat an absent pins record
            // as "no pins from this device", which is semantically identical. We push as soon as
            // at least one chat has a timestamped pin or archive decision.
            if record.entries.is_empty() && record.archives.is_empty() && s.pins.is_none() {
                return Ok(false);
            }
        }
        let local_id = records::pins_local_id(&me);
        let oid = object_id(&keyring, records::PINS, &local_id).map_err(|e| e.to_string())?;
        let mut seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
        let mut again = false;
        for _ in 0..4 {
            let revision = seen + 1;
            let blob = seal_record(&keyring, &account_id, key_id, records::PINS, &oid, revision, &plain)
                .map_err(|e| e.to_string())?;
            let obj = serde_json::json!({ "collection": records::PINS, "objectId": oid, "revision": revision, "keyId": key_id, "blob": blob });
            let res = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(serde_json::json!({ "objects": [obj] })))
                .await
                .map_err(e)?;
            match res["results"][0]["status"].as_str() {
                Some("ok") => {
                    self.edit(|s| {
                        s.revisions.insert(oid.clone(), revision);
                        s.pins = Some(state::PinsSynced { digest: now_digest.clone(), key_id });
                    })?;
                    // An archive on a foreign copy may be the pass's only write.
                    // Count it so sync_with notifies peers over Relay.
                    lock(&self.live).pushed += 1;
                    break;
                }
                Some("conflict") => {
                    seen = seen.max(res["results"][0]["revision"].as_u64().unwrap_or(revision));
                }
                Some("stale-key") => {
                    again = true;
                    break;
                }
                _ => {
                    // Only acknowledge a decision the service actually stored.
                    return Err("The chat metadata update was not accepted; it will be retried.".into());
                }
            }
        }
        Ok(again)
    }

    /// Push what changed here, and anything last written under an older
    /// epoch. True when a conflict needs another pass. Nothing while Chats is
    /// off here: chats changed or deleted meanwhile go up once it is back on.
    async fn push(&self, token: &str) -> Result<bool, String> {
        if !lock(&self.state).kind_on("chats") {
            lock(&self.live).skipped.clear();
            return Ok(false);
        }
        let account_id = self.account_id()?;
        let key_id = self.key_id();
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
        let st = lock(&self.state).clone();
        let mut queue: Vec<(String, Vec<u8>, Synced)> = Vec::new();
        // Chats synced before pictures did that hold none: noted, not sent again.
        let mut pictured: Vec<String> = Vec::new();
        let mut skipped: BTreeMap<&'static str, usize> = BTreeMap::new();
        let me = st.device_id.clone().ok_or("This device isn't registered for sync.")?;
        let summaries = self.sessions.summaries();
        let here: BTreeSet<String> = summaries.iter().filter_map(|s| s["id"].as_str().map(String::from)).collect();
        for s in &summaries {
            let Some(id) = s["id"].as_str() else { continue };
            let updated = s["updatedAt"].as_f64().unwrap_or(0.0);
            // Another computer's chat: only that computer changes it (#3143). This computer pushes
            // its copy, as it is and still naming that computer, only to carry it into a newer key
            // epoch, so a chat of a removed computer stays readable to the computers left.
            let foreign = records::home_of(s).is_some_and(|h| h != me);
            if foreign && st.chats.get(id).is_none_or(|k| k.deleted || !k.foreign || k.key_id == key_id) {
                continue;
            }
            let known = st.chats.get(id).filter(|k| k.key_id == key_id);
            let project_key = s["chatProject"]["projectKey"].as_str();
            if known.is_some_and(|k| {
                !k.deleted
                    && k.homed
                    && k.pictured
                    && k.updated_at == updated
                    && k.project_key.as_deref() == project_key
            }) {
                continue;
            }
            let Some(chat) = self.sessions.get(id) else { continue };
            match records::chat_plaintext(&chat, &me, &st.device_label) {
                Ok(plain) => {
                    let digest = records::digest(&plain.bytes);
                    if known.is_some_and(|k| k.digest == digest) {
                        // Synced before pictures did, and has none: nothing to send again.
                        if known.is_some_and(|k| !k.pictured) {
                            pictured.push(id.to_string());
                        }
                        continue;
                    }
                    // Each picture is read again from beside the chats when it is sent.
                    let mut pictures = Vec::new();
                    for (name, bytes) in &plain.pictures {
                        if let Some(bytes) = bytes {
                            let _ = self.sessions.put_blob(name, bytes);
                        }
                        pictures.push(records::picture_local_id(&plain.home, name));
                    }
                    queue.push((
                        id.to_string(),
                        plain.bytes,
                        Synced {
                            updated_at: updated,
                            project_key: chat["chatProject"]["projectKey"].as_str().map(str::to_owned),
                            digest,
                            deleted: false,
                            key_id,
                            homed: true,
                            foreign,
                            pictured: true,
                            pictures,
                        },
                    ));
                }
                Err(skip) => {
                    *skipped
                        .entry(match skip {
                            Skip::Incognito => "incognito",
                            Skip::SyncOff => "syncOff",
                            Skip::TooLarge => "tooLarge",
                        })
                        .or_default() += 1;
                }
            }
        }
        // Chats deleted here since they were synced. Another computer's copy removed here is only
        // forgotten here: its computer still has it, and a newer copy isn't taken again.
        let mut removed_copies = Vec::new();
        for (id, k) in &st.chats {
            if !k.deleted && !here.contains(id) {
                if k.foreign {
                    removed_copies.push(id.clone());
                    continue;
                }
                let at = nekko_js::now_ms_f64();
                queue.push((
                    id.clone(),
                    records::tombstone(at),
                    Synced {
                        updated_at: at,
                        project_key: None,
                        digest: String::new(),
                        deleted: true,
                        key_id,
                        homed: true,
                        foreign: false,
                        pictured: true,
                        pictures: Vec::new(),
                    },
                ));
            }
        }
        if !removed_copies.is_empty() || !pictured.is_empty() {
            self.edit(|s| {
                for id in &removed_copies {
                    if let Some(k) = s.chats.get_mut(id) {
                        k.deleted = true;
                    }
                }
                for id in &pictured {
                    if let Some(k) = s.chats.get_mut(id) {
                        k.pictured = true;
                    }
                }
            })?;
        }
        // Pictures go first, so a computer pulling the chat finds them already there (#3298).
        let (sends, removes) = picture_work(&st, &me, key_id, &queue, |name| self.sessions.has_blob(name));
        let (unsent, mut again) = self.push_pictures(token, &sends, false).await?;
        if unsent > 0 {
            skipped.insert("pictures", unsent);
        }
        lock(&self.live).skipped = skipped;
        let total = queue.len();
        let mut done = 0;
        let sizes: Vec<usize> = queue.iter().map(|(_, plain, _)| plain.len()).collect();
        for range in push_batches(&sizes) {
            let batch = &queue[range];
            self.set_progress(Some((done, total)));
            let mut objects = Vec::new();
            let mut meta = Vec::new();
            for (id, plain, synced) in batch {
                let oid = object_id(&keyring, records::CHAT, id).map_err(|err| err.to_string())?;
                let seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
                let revision = seen + 1;
                let blob = seal_record(&keyring, &account_id, key_id, records::CHAT, &oid, revision, plain)
                    .map_err(|err| err.to_string())?;
                objects.push(json!({ "collection": records::CHAT, "objectId": oid, "revision": revision, "keyId": key_id, "blob": blob }));
                meta.push((id.clone(), oid, revision, seen, synced.clone()));
            }
            let res = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": objects })))
                .await
                .map_err(e)?;
            let results = res["results"].as_array().cloned().unwrap_or_default();
            for ((id, oid, revision, seen, synced), r) in meta.into_iter().zip(results) {
                match r["status"].as_str() {
                    Some("ok") => {
                        lock(&self.live).pushed += 1;
                        self.edit(|s| {
                            s.revisions.insert(oid, revision);
                            s.chats.insert(id, synced);
                        })?;
                    }
                    Some("conflict") => {
                        // Another device wrote it: pull, merge by updatedAt, and try again. The
                        // server's revision can only be ahead of ours; behind is a rollback.
                        if r["revision"].as_u64().unwrap_or(0) < seen {
                            return Err("Nekko Cloud sent an older copy of a chat than this device has seen. Nothing more was synced.".into());
                        }
                        again = true;
                    }
                    Some("stale-key") => again = true,
                    _ => {}
                }
            }
            done += batch.len();
        }
        // Then the pictures no chat of this computer refers to any more leave Nekko Cloud.
        if !removes.is_empty() {
            again |= self.push_pictures(token, &removes, true).await?.1;
        }
        Ok(again)
    }

    /// Push `picture` records (#3298), each read from beside the chats as its request is made,
    /// or (`gone`) their tombstones. Returns how many could not be sent because the plan's
    /// storage is full, and whether a conflict (another computer wrote one) needs another pass.
    async fn push_pictures(
        &self,
        token: &str,
        items: &[(String, String, String)],
        gone: bool,
    ) -> Result<(usize, bool), String> {
        if items.is_empty() {
            return Ok((0, false));
        }
        let account_id = self.account_id()?;
        let key_id = self.key_id();
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;
        let (mut again, mut i) = (false, 0);
        while i < items.len() {
            let (mut objects, mut meta, mut bytes) = (Vec::new(), Vec::new(), 0);
            while i < items.len() && objects.len() < PUSH_BATCH {
                let (local, home, name) = &items[i];
                let plain = if gone {
                    records::picture_tombstone(home, name)
                } else {
                    match self.sessions.blob(name).filter(|b| b.len() <= records::MAX_PICTURE_BYTES) {
                        Some(b) => records::picture_plaintext(home, name, &b),
                        None => {
                            i += 1;
                            continue;
                        }
                    }
                };
                if !objects.is_empty() && bytes + plain.len() > PUSH_BYTES {
                    break;
                }
                i += 1;
                bytes += plain.len();
                let oid = object_id(&keyring, records::PICTURE, local).map_err(|err| err.to_string())?;
                let revision = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0) + 1;
                let blob = seal_record(&keyring, &account_id, key_id, records::PICTURE, &oid, revision, &plain)
                    .map_err(|err| err.to_string())?;
                objects.push(json!({ "collection": records::PICTURE, "objectId": oid, "revision": revision, "keyId": key_id, "blob": blob }));
                meta.push((local.clone(), oid, revision));
            }
            if objects.is_empty() {
                continue;
            }
            let sent =
                self.api.send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": objects }))).await;
            let res = match sent {
                Ok(res) => res,
                // The plan's storage is full: these and the rest wait, and the chats still sync.
                Err(err) if err.status == 413 => return Ok((meta.len() + items.len() - i, again)),
                Err(err) => return Err(e(err)),
            };
            let results = res["results"].as_array().cloned().unwrap_or_default();
            for ((local, oid, revision), r) in meta.into_iter().zip(results) {
                match r["status"].as_str() {
                    Some("ok") => {
                        lock(&self.live).pushed += 1;
                        self.edit(|s| {
                            s.revisions.insert(oid, revision);
                            s.pictures.insert(local, state::PictureSynced { key_id, deleted: gone });
                        })?;
                    }
                    // Another computer wrote it (the same picture, checked by its name): the pull takes it in.
                    Some("conflict") | Some("stale-key") => again = true,
                    _ => {}
                }
            }
        }
        Ok((0, again))
    }

    /// Push the Library files that are new or changed here, and a tombstone for each synced
    /// one gone from disk (#2748) that no chat keeps a copy of. Files are read a request at a time, never all at once. A file
    /// over `MAX_FILE_BYTES` or that can't be read is skipped and says why; a full plan stops
    /// the Library push without failing the sync. True when a conflict needs another pass.
    async fn push_library(&self, token: &str) -> Result<bool, String> {
        let st = lock(&self.state).clone();
        let device_id = st.device_id.clone().unwrap_or_default();
        if !st.account.as_ref().is_some_and(|a| a.library_cloud) || device_id.is_empty() || !st.kind_on("library") {
            lock(&self.live).library_skipped.clear();
            return Ok(false);
        }
        let account_id = self.account_id()?;
        let key_id = self.key_id();
        let keyring = self.keyring(key_id).ok_or("This device has no sync keys.")?;

        let separate = lock(&self.live).preview_batches;
        enum Work {
            File {
                path: String,
                size: u64,
                modified: f64,
            },
            /// A file over 8 MB: push only a thumbnail record (#3044).
            Thumb {
                path: String,
                size: u64,
                modified: f64,
            },
            Gone {
                path: String,
            },
        }
        let mut work = Vec::new();
        let mut skipped: BTreeMap<String, &'static str> = BTreeMap::new();
        let mut gone_from_list = Vec::new();
        // Everything listed, and everything still synced that might have been deleted since.
        let paths: BTreeSet<&String> =
            st.library_files.keys().chain(st.library.iter().filter(|(_, k)| !k.deleted).map(|(p, _)| p)).collect();
        for path in paths {
            let synced = st.library.get(path).filter(|k| !k.deleted);
            match std::fs::metadata(self.on_disk(path)) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    gone_from_list.push(path.clone());
                    if synced.is_some() {
                        work.push(Work::Gone { path: path.clone() });
                    }
                }
                Ok(m) if m.is_file() => {
                    if !st.library_files.contains_key(path) {
                        continue; // synced once, no longer listed, still there: left as it is
                    }
                    let size = m.len();
                    let modified = m
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0.0, |d| d.as_millis() as f64);
                    if size > library::MAX_FILE_BYTES {
                        skipped.insert(path.clone(), "tooLarge");
                        // Even for oversized files, sync a thumbnail record if one is available (#3044).
                        let thumb = st.library_files.get(path).map(|f| f.thumbnail_data.as_str()).unwrap_or("");
                        if !thumb.is_empty() {
                            let thumb_digest = records::digest(thumb.as_bytes());
                            if synced.is_none_or(|k| k.key_id != key_id || k.thumbnail_digest != thumb_digest) {
                                work.push(Work::Thumb { path: path.clone(), size, modified });
                            }
                        }
                    } else if !synced.is_some_and(|k| {
                        k.key_id == key_id
                            && k.size == size
                            && k.modified_at == modified
                            && (separate
                                || k.thumbnail_digest
                                    == st
                                        .library_files
                                        .get(path)
                                        .map(|f| {
                                            if f.thumbnail_data.is_empty() {
                                                String::new()
                                            } else {
                                                records::digest(f.thumbnail_data.as_bytes())
                                            }
                                        })
                                        .unwrap_or_default())
                    }) {
                        work.push(Work::File { path: path.clone(), size, modified });
                    }
                }
                _ => {
                    skipped.insert(path.clone(), "unreadable");
                }
            }
        }
        if !gone_from_list.is_empty() {
            self.edit(|s| {
                for p in &gone_from_list {
                    s.library_files.remove(p);
                }
            })?;
        }

        let total = work.len();
        let mut again = false;
        let mut done = 0;
        let mut items = work.into_iter().peekable();
        while items.peek().is_some() {
            // One request: up to PUSH_BATCH records and PUSH_BYTES of plaintext (a big file goes alone).
            let mut objects = Vec::new();
            let mut meta: Vec<(String, String, u64, u64, LibrarySynced)> = Vec::new();
            let mut bytes = 0usize;
            while let Some(next) = items.peek() {
                let estimate = match next {
                    Work::File { size, .. } => (*size as usize) * 4 / 3 + 1024,
                    Work::Thumb { .. } | Work::Gone { .. } => 512,
                };
                if !objects.is_empty() && (objects.len() == PUSH_BATCH || bytes + estimate > PUSH_BYTES) {
                    break;
                }
                let Some(item) = items.next() else { break };
                done += 1;
                let (path, plain, synced) = match item {
                    Work::Gone { path } => {
                        let at = nekko_js::now_ms_f64();
                        let plain = library::tombstone(&device_id, &path, at);
                        (
                            path,
                            plain,
                            LibrarySynced {
                                modified_at: at,
                                size: 0,
                                digest: String::new(),
                                deleted: true,
                                key_id,
                                thumbnail_digest: String::new(),
                            },
                        )
                    }
                    Work::Thumb { path, size, modified } => {
                        // Thumb-only record for a file over 8 MB (#3044).
                        let Some(f) = st.library_files.get(&path) else { continue };
                        if f.thumbnail_data.is_empty() {
                            continue;
                        }
                        let thumbnail_digest = records::digest(f.thumbnail_data.as_bytes());
                        let plain = library::thumb_plaintext(&device_id, &st.device_label, f, modified, size);
                        let synced = LibrarySynced {
                            modified_at: modified,
                            size,
                            digest: String::new(),
                            deleted: false,
                            key_id,
                            thumbnail_digest,
                        };
                        (path, plain, synced)
                    }
                    Work::File { path, size, modified } => {
                        let Some(f) = st.library_files.get(&path) else { continue };
                        let Ok(data) = std::fs::read(self.on_disk(&path)) else {
                            skipped.insert(path, "unreadable");
                            continue;
                        };
                        if data.len() as u64 > library::MAX_FILE_BYTES {
                            skipped.insert(path, "tooLarge");
                            continue;
                        }
                        // The content, metadata, and thumbnail: a file saved again unchanged (and
                        // whose thumbnail hasn't changed) is only noted, not uploaded.
                        let what = serde_json::to_vec(&json!([f.title, f.kind, f.chat])).unwrap_or_default();
                        let digest = records::digest(&[what, data.clone()].concat());
                        // A saved file can change before a new screen capture arrives.
                        // Don't attach the old still to the new contents. A re-key of
                        // unchanged contents does need a freshly sealed preview.
                        let thumbnail_digest = if !separate && !f.thumbnail_data.is_empty() {
                            records::digest(f.thumbnail_data.as_bytes())
                        } else {
                            st.library
                                .get(&path)
                                .filter(|old| old.digest != digest)
                                .map(|old| old.thumbnail_digest.clone())
                                .unwrap_or_default()
                        };
                        let synced = LibrarySynced {
                            modified_at: modified,
                            size,
                            digest,
                            deleted: false,
                            key_id,
                            thumbnail_digest,
                        };
                        if st.library.get(&path).is_some_and(|k| {
                            !k.deleted
                                && k.key_id == key_id
                                && k.digest == synced.digest
                                && (separate || k.thumbnail_digest == synced.thumbnail_digest)
                        }) {
                            self.edit(|s| {
                                if let Some(previous) = s.library.get_mut(&path) {
                                    previous.modified_at = modified;
                                    previous.size = size;
                                }
                            })?;
                            continue;
                        }
                        let mut original = f.clone();
                        if separate {
                            original.thumbnail_data.clear();
                        }
                        let plain = library::file_plaintext(&device_id, &st.device_label, &original, modified, &data);
                        (path, plain, synced)
                    }
                };
                let local = library::local_id(&device_id, &path);
                let oid = object_id(&keyring, LIBRARY, &local).map_err(|err| err.to_string())?;
                let seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
                let revision = seen + 1;
                let blob = seal_record(&keyring, &account_id, key_id, LIBRARY, &oid, revision, &plain)
                    .map_err(|err| err.to_string())?;
                bytes += plain.len();
                objects.push(json!({ "collection": LIBRARY, "objectId": oid, "revision": revision, "keyId": key_id, "blob": blob }));
                meta.push((path, oid, revision, seen, synced));
            }
            if objects.is_empty() {
                continue;
            }
            lock(&self.live).library_sending = meta.iter().map(|(p, ..)| p.clone()).collect();
            self.set_progress(Some((done - meta.len(), total)));
            let sent =
                self.api.send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": objects }))).await;
            lock(&self.live).library_sending.clear();
            let res = match sent {
                Ok(res) => res,
                // The plan's storage is full: these and the rest wait, and the chats still sync.
                Err(err) if err.status == 413 => {
                    for (path, ..) in &meta {
                        skipped.insert(path.clone(), "noRoom");
                    }
                    for rest in items {
                        if let Work::File { path, .. } = rest {
                            skipped.insert(path, "noRoom");
                        }
                    }
                    break;
                }
                Err(err) => {
                    lock(&self.live).library_skipped = skipped;
                    return Err(e(err));
                }
            };
            let results = res["results"].as_array().cloned().unwrap_or_default();
            for ((path, oid, revision, seen, synced), r) in meta.into_iter().zip(results) {
                match r["status"].as_str() {
                    Some("ok") => {
                        lock(&self.live).pushed += 1;
                        self.edit(|s| {
                            s.preview_revisions.remove(&oid);
                            s.revisions.insert(oid, revision);
                            s.library.insert(path, synced);
                        })?;
                    }
                    Some("conflict") => {
                        if r["revision"].as_u64().unwrap_or(0) < seen {
                            lock(&self.live).library_skipped = skipped;
                            return Err("Nekko Cloud sent an older copy of a Library file than this device has seen. Nothing more was synced.".into());
                        }
                        again = true;
                    }
                    Some("stale-key") => again = true,
                    _ => {}
                }
            }
        }
        if separate && !again {
            // A missing picture must never block originals or unrelated sync kinds.
            again |= self.push_previews(token, &st, &skipped).await.unwrap_or(false);
        }
        lock(&self.live).library_skipped = skipped;
        Ok(again)
    }
}

const REMOVED: &str = "This device was removed from sync on another device.";

/// A `picture` record to push: its local id, its computer and its blob name.
type PictureItem = (String, String, String);

/// Which `picture` records a push sends (#3298), as `(local id, home, name)`: each picture the
/// chats being pushed refer to, and each a chat of this computer synced before refers to (one a
/// full plan held back), that Nekko Cloud doesn't hold under this key epoch and that is here to
/// send. And which it removes: this computer's pictures that none of its chats refers to any more.
fn picture_work(
    st: &State,
    me: &str,
    key_id: u32,
    queue: &[(String, Vec<u8>, Synced)],
    here: impl Fn(&str) -> bool,
) -> (Vec<PictureItem>, Vec<PictureItem>) {
    let split = |local: &str| {
        let (home, name) = local.rsplit_once('\n').unwrap_or(("", local));
        (local.to_string(), home.to_string(), name.to_string())
    };
    // What each chat refers to once this push lands: the queued copy, else the one synced before.
    let mut refers: BTreeMap<&str, &Synced> =
        st.chats.iter().filter(|(_, k)| !k.deleted && !k.foreign).map(|(id, k)| (id.as_str(), k)).collect();
    for (id, _, k) in queue {
        refers.insert(id.as_str(), k);
    }
    let used: BTreeSet<&String> = refers.values().filter(|k| !k.deleted).flat_map(|k| k.pictures.iter()).collect();
    let queued = queue.iter().flat_map(|(_, _, k)| k.pictures.iter());
    let held = |local: &str| st.pictures.get(local).is_some_and(|p| p.key_id == key_id && !p.deleted);
    let mut sends: BTreeSet<&String> = BTreeSet::new();
    for local in used.iter().copied().chain(queued) {
        let (_, _, name) = split(local);
        if !held(local) && here(&name) {
            sends.insert(local);
        }
    }
    let removes = st
        .pictures
        .iter()
        .filter(|(local, p)| !p.deleted && !used.contains(local) && split(local).1 == me)
        .map(|(local, _)| split(local))
        .collect();
    (sends.into_iter().map(|l| split(l)).collect(), removes)
}

#[cfg(test)]
mod compression_tests;
#[cfg(test)]
mod idle_tests;
#[cfg(test)]
mod profile_tests;
#[cfg(test)]
mod pull_saves_tests;
#[cfg(test)]
mod relay_ticket_tests;

#[cfg(test)]
mod push_batch_tests {
    use super::*;

    #[test]
    fn pictures_go_up_once_per_epoch_and_only_this_computers_leave() {
        let pic = |home: &str, n: &str| records::picture_local_id(home, &format!("{}.png", n.repeat(64)));
        let synced = |pictures: Vec<String>, foreign: bool| Synced {
            pictures,
            foreign,
            key_id: 2,
            pictured: true,
            homed: true,
            ..Synced::default()
        };
        let mut st = State::default();
        // A chat of this computer synced before, with a picture held under the current epoch and
        // one a full plan held back; another computer's copy, whose picture is that computer's.
        st.chats.insert("s_old".into(), synced(vec![pic("me", "a"), pic("me", "b")], false));
        st.chats.insert("s_copy".into(), synced(vec![pic("lap", "c")], true));
        st.pictures.insert(pic("me", "a"), state::PictureSynced { key_id: 2, deleted: false });
        // Pictures no chat refers to any more: this computer's, held under an older epoch, and another's.
        st.pictures.insert(pic("me", "d"), state::PictureSynced { key_id: 1, deleted: false });
        st.pictures.insert(pic("me", "f"), state::PictureSynced { key_id: 2, deleted: true });
        st.pictures.insert(pic("lap", "e"), state::PictureSynced { key_id: 2, deleted: false });
        // Pushed now: a new chat with a new picture and one already held; a picture not here.
        let queue =
            vec![("s_new".to_string(), vec![], synced(vec![pic("me", "a"), pic("me", "g"), pic("me", "h")], false))];
        let here = |name: &str| !name.starts_with('h');
        let (sends, removes) = picture_work(&st, "me", 2, &queue, here);
        let locals = |v: &[PictureItem]| v.iter().map(|(l, ..)| l.clone()).collect::<Vec<_>>();
        assert_eq!(locals(&sends), vec![pic("me", "b"), pic("me", "g")]);
        assert_eq!(sends[0].1, "me");
        assert_eq!(sends[0].2, format!("{}.png", "b".repeat(64)));
        assert_eq!(locals(&removes), vec![pic("me", "d")]);
        // The new chat deleted in the same push: its pictures are no longer needed.
        let gone = vec![("s_old".to_string(), vec![], Synced { deleted: true, ..Synced::default() })];
        let (_, removes) = picture_work(&st, "me", 2, &gone, here);
        assert_eq!(locals(&removes), vec![pic("me", "a"), pic("me", "d")]);
    }

    #[test]
    fn batches_cap_count_and_bytes_and_send_a_big_chat_alone() {
        assert_eq!(push_batches(&[]), Vec::<std::ops::Range<usize>>::new());
        assert_eq!(push_batches(&vec![10; 120]), vec![0..50, 50..100, 100..120]);
        let mb = 1 << 20;
        assert_eq!(push_batches(&[2 * mb, 3 * mb, 2 * mb, 15 * mb, mb]), vec![0..2, 2..3, 3..4, 4..5]);
        // Never an empty request, whatever the sizes.
        assert!(push_batches(&[20 * mb, 20 * mb]).iter().all(|r| !r.is_empty()));
    }
}

#[cfg(test)]
mod provider_tests {
    use super::*;

    #[test]
    fn only_listed_providers_show_and_none_without_the_field() {
        assert_eq!(enabled_providers(&json!({ "providers": ["google", "apple", "azure"] })), vec!["google", "apple"]);
        assert_eq!(enabled_providers(&json!({ "providers": ["apple", "github"] })), vec!["github", "apple"]);
        // An API that does not list providers yet, or a bad body: the emailed code alone.
        assert!(enabled_providers(&json!({ "supabaseUrl": "https://x" })).is_empty());
        assert!(enabled_providers(&json!({ "providers": "google" })).is_empty());
        assert!(enabled_providers(&Value::Null).is_empty());
    }
}
