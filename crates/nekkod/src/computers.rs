//! Other computers this one is connected to (Settings > Computers): one
//! always-on relay link per computer, the way a phone reaches a computer, and
//! `computers.json`, which holds no secrets. The room secret and the device's
//! private key are in the OS key store, in the profile's namespace (keys.rs).
//!
//! `computers:*` is answered for the desktop window only (wire.rs): an agent's
//! tools, the CLI's API and the Local Web UI never reach a paired machine.
//!
//! Per profile (decision 0131): each profile's store set holds its own
//! `Computers`, opened from its folder, with its own links, its own listener
//! for the connected Model Servers, its account's computers from its own Nekko
//! Cloud sign-in, and its providers written into its own settings only.

use crate::federation;
use crate::hub::Hub;
use nekko_cloud::vault::{FileVault, Vault};
use nekko_remote::client::{Client, Config, SigningKey, State, Status};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const CHANNELS: &[&str] = &[
    "computers:list",
    "computers:refresh",
    "computers:pair",
    "computers:rename",
    "computers:setColor",
    "computers:forget",
    "computers:call",
    "computers:catalog",
    "computers:setIcon",
    "computers:createSession",
    "computers:stats",
    "computers:connectFleet",
    // Pairing a computer found on this network (pair_lobby.rs).
    "computers:nearby",
    "computers:lobbyOpen",
    "computers:lobbyAnswer",
    "computers:lobbyClose",
    "computers:lobbyJoin",
];

/// A pairing lobby's news for the window: `asking` (name, code) on the host,
/// `closed` (paired, error) on either side.
pub const LOBBY: &str = "computers:lobby";

/// The event a window refreshes on: a link's state changed, or the list did.
pub const UPDATED: &str = "computers:updated";

/// How long a pairing may take: a dial, a handshake and an enrollment.
const PAIR_LIMIT: Duration = Duration::from_secs(30);
const REFRESH_EVERY: Duration = Duration::from_secs(60);
const REFRESH_DEBOUNCE: Duration = Duration::from_millis(250);
const CALL_LIMIT: Duration = Duration::from_secs(120);
/// A clone over there may take its own 15 minutes (`repos.rs`), and a little to answer.
const CLONE_LIMIT: Duration = Duration::from_secs(16 * 60);
/// How long the Agents refresh button waits on one computer. A link that looks
/// online but stopped answering would otherwise hold it for five calls of
/// `CALL_LIMIT` each; past this the computer is named as not refreshed, and
/// its read carries on in the background.
const REFRESH_LIMIT: Duration = Duration::from_secs(15);
/// `chat:send` answers when the turn is over, which may be hours.
const TURN_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);
/// How many of a computer's most recent chats are kept saved here while it is
/// online, so they open while it is away. A chat opened here is saved too.
const SAVE_RECENT: usize = 12;
/// How often a chat that could not be read for its saved copy is asked for
/// again before it changes.
const SAVE_TRIES: u8 = 2;
/// How long a link that dropped still shows as online while it redials. The
/// window lists a computer's live chats while it is online and their synced
/// copies while it is not, so a shorter blip would swap every row and back.
/// Under the client's handshake wait, so a call made meanwhile goes through.
const BLIP: Duration = Duration::from_secs(10);

/// One paired computer, as `computers.json` holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paired {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    pub relay_url: String,
    pub alts: Vec<String>,
    pub paired_at: f64,
    pub color: u32,
    /// Reached through this org's fleet with the account's keys (decision
    /// 0102), not paired: kept in memory only, never in `computers.json`.
    /// Empty: a computer of this account, from its `reach` record (decision 0128).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fleet: Option<String>,
    /// This machine's own id in the pair's own terms: the id a code pairing
    /// gave it, or its account device id when reached through the fleet. A
    /// picker hides a Model Server whose `computerId` is another machine's,
    /// and this is how it knows which one is its own. Saved with the pairing;
    /// absent on links made before it was recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_id: Option<String>,
}

impl Paired {
    /// A computer of this account reached with no pairing and no org (decision 0128).
    pub fn is_account(&self) -> bool {
        self.fleet.as_deref() == Some("")
    }
}

/// What opens the link, kept in the OS key store under the computer's id.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Secrets {
    room: String,
    secret: String,
    /// The computer's public key, pinned from the pairing link.
    host_key: String,
    device_id: String,
    /// The device's P-256 private key, hex.
    device_key: String,
}

/// What a computer last said, so the panel paints from memory and an offline
/// computer's agents stay on it.
#[derive(Serialize, Deserialize)]
struct Seen {
    summaries: Vec<Value>,
    #[serde(skip)]
    running: Vec<String>,
    #[serde(skip)]
    pending: serde_json::Map<String, Value>,
    /// The switches it set for this one, once read after the welcome.
    #[serde(skip)]
    access: Option<Value>,
    catalog: Option<Value>,
    /// Its `machineIcon`.
    icon: Option<String>,
    /// *Let connected computers use these models*, as of the last read.
    #[serde(default = "shared_by_default")]
    models_shared: bool,
}

fn shared_by_default() -> bool {
    true
}

impl Default for Seen {
    fn default() -> Self {
        Self {
            summaries: Vec::new(),
            running: Vec::new(),
            pending: serde_json::Map::new(),
            access: None,
            catalog: None,
            icon: None,
            models_shared: true,
        }
    }
}

pub struct Computers {
    dir: PathBuf,
    file: PathBuf,
    vault: Box<dyn Vault>,
    hub: Hub,
    list: Mutex<Vec<Paired>>,
    links: Mutex<HashMap<String, Client>>,
    seen: Mutex<HashMap<String, Seen>>,
    /// Refresh this computer's lists soon; several `done`s coalesce.
    refresh: Mutex<HashMap<String, Arc<tokio::sync::Notify>>>,
    /// The daemon, for the network advert of a pairing lobby.
    ctx: std::sync::OnceLock<crate::routes::Ctx>,
    /// The profile's settings, where its connected Model Servers' providers go.
    settings: std::sync::OnceLock<Arc<crate::settings::Settings>>,
    /// Where those providers point: this run's listener and its token.
    tunnel: std::sync::OnceLock<(u16, Arc<str>)>,
    /// Nekko Cloud, for computers of this account found in an org's fleet.
    cloud: Arc<std::sync::OnceLock<Arc<nekko_cloud::Cloud>>>,
    /// The account key the links' proofs were made under, once looked at (`redial_owned`).
    proved_under: Mutex<Option<Option<u32>>>,
    /// The pairing lobby this computer has open, if any: one at a time.
    lobby: Mutex<Option<HostLobby>>,
    /// Each account computer's link (#3795): how it was dialled and when, so a
    /// changed `reach` record or a refused link is dialled again.
    account_dials: Mutex<HashMap<String, (nekko_cloud::ConnectInfo, std::time::Instant)>>,
    /// Paired computers that are also this account's, by id: their account device
    /// id, so a window can match one with its row in an organization's list.
    account_twins: Mutex<HashMap<String, String>>,
    /// The computers whose recent chats are being saved right now (save_recent).
    saving: Mutex<std::collections::HashSet<String>>,
    /// Chats whose copy could not be read: their `updatedAt` then, and how many times.
    unsaved: Mutex<HashMap<String, (f64, u8)>>,
    /// When each link that is redialling after being online dropped ([`BLIP`]).
    dropped: Mutex<HashMap<String, std::time::Instant>>,
}

struct HostLobby {
    id: String,
    /// The owner's Pair or Don't pair, while the host is asking.
    answer: Option<tokio::sync::oneshot::Sender<bool>>,
    stop: Arc<tokio::sync::Notify>,
}

/// Whether a connected computer's chat started there. A copy it holds of
/// another computer's chat (one naming a `home`, decision 0112) is left out:
/// this computer has that chat already, as its own, live from its computer,
/// or as its own synced copy, and listing the other's copy too shows one chat
/// twice under the wrong computer.
fn belongs_there(chat: &Value) -> bool {
    chat.get("home").and_then(|h| h.get("deviceId")).and_then(Value::as_str).is_none_or(str::is_empty)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

fn random_hex(n: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; n];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(hex(&bytes))
}

fn new_key() -> Result<(SigningKey, String), String> {
    let text = random_hex(32)?;
    let bytes = unhex(&text).ok_or("bad key")?;
    Ok((SigningKey::from_slice(&bytes).map_err(|e| e.to_string())?, text))
}

/// The nearest path first: a LAN or loopback address, then the tailnet, then a relay.
pub fn ordered_routes(relay_url: &str, alts: &[String]) -> Vec<String> {
    use nekko_remote::route::{Route, relay_route};
    let rank = |url: &String| match relay_route(url) {
        Route::Loopback => 0,
        Route::Lan => 1,
        Route::Tailscale => 2,
        Route::Internet => 3,
    };
    let mut routes: Vec<String> = std::iter::once(relay_url.to_string()).chain(alts.iter().cloned()).collect();
    routes.sort_by_key(rank);
    routes
}

/// What the window reads of a link. `update` means the computer's build is too
/// old; `denied` that it removed this one, or turned Read off.
fn state_text(s: &State) -> &'static str {
    match s {
        State::Connecting => "connecting",
        State::Online => "online",
        State::Offline | State::Stopped => "offline",
        State::Denied(r) if r == "update-required" => "update",
        State::Denied(_) => "denied",
        State::Stale => "stale",
    }
}

fn status_value(p: &Paired, s: Option<Status>) -> Value {
    let mut v = serde_json::to_value(p).unwrap_or(Value::Null);
    let state = s.as_ref().map_or("offline", |s| state_text(&s.state));
    let on = |k: &str| s.as_ref().is_none_or(|s| s.device.pointer(&format!("/access/{k}")) != Some(&json!(false)));
    if let Some(o) = v.as_object_mut() {
        o.insert("state".into(), json!(state));
        o.insert("route".into(), json!(s.as_ref().and_then(|s| s.route.clone())));
        o.insert("read".into(), json!(on("read")));
        o.insert("change".into(), json!(on("change")));
        // It knows this computer as one of its own account's: its models can be managed from here.
        o.insert("owner".into(), json!(s.as_ref().is_some_and(|s| s.device["owner"] == true)));
        // A computer of this account reached with no pairing (decision 0128, #3795).
        if p.is_account() {
            o.remove("fleet");
            o.insert("account".into(), json!(true));
        }
    }
    v
}

/// The sentence for a pairing that didn't complete.
fn pair_refusal(state: &State, host: &str) -> String {
    match state {
        State::Denied(r) if r == "bad-code" => {
            format!("This link is for a phone, or it expired. On {host}, open Settings, Computers, and make a new one.")
        }
        State::Denied(r) if r == "update-required" => format!("Update Nekko Agent on {host}."),
        State::Denied(_) => format!("{host} refused this computer."),
        State::Offline => format!("{host} is offline."),
        _ => format!("Could not reach {host}."),
    }
}

impl Computers {
    /// `scope`'s connected computers (decision 0131): their keys in the
    /// profile's vault namespace (keys.rs), else its `computers-secrets.json`;
    /// their Model Server providers in `settings`, the profile's own.
    pub fn of_scope(
        machine: &crate::profiles::MachineDir,
        scope: &crate::profiles::ProfileScope,
        hub: Hub,
        settings: Arc<crate::settings::Settings>,
    ) -> Arc<Self> {
        let file = scope.join("computers-secrets.json");
        let vault: Box<dyn Vault> = if cfg!(debug_assertions) && std::env::var("NEKKO_FILE_VAULT").as_deref() == Ok("1")
        {
            // Tests: a test run writes nothing to the login keychain.
            Box::new(FileVault::new(file))
        } else {
            crate::keys::profile_keystore(machine, scope, "computers").unwrap_or_else(|| Box::new(FileVault::new(file)))
        };
        let me = Self::with_vault(scope.dir().to_path_buf(), hub, vault);
        let _ = me.settings.set(settings);
        me
    }

    pub fn with_vault(dir: PathBuf, hub: Hub, vault: Box<dyn Vault>) -> Arc<Self> {
        let file = dir.join("computers.json");
        let list = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let list: Vec<Paired> = list;
        let seen = list
            .iter()
            .map(|p| {
                let path = dir.join("computers").join(&p.id).join("seen.json");
                let seen = std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok());
                (p.id.clone(), seen.unwrap_or_default())
            })
            .collect();
        Arc::new(Self {
            dir,
            file,
            vault,
            hub,
            list: Mutex::new(list),
            links: Mutex::default(),
            seen: Mutex::new(seen),
            refresh: Mutex::default(),
            ctx: std::sync::OnceLock::new(),
            settings: std::sync::OnceLock::new(),
            tunnel: std::sync::OnceLock::new(),
            cloud: Arc::default(),
            proved_under: Mutex::default(),
            lobby: Mutex::default(),
            account_dials: Mutex::default(),
            account_twins: Mutex::default(),
            saving: Mutex::default(),
            unsaved: Mutex::default(),
            dropped: Mutex::default(),
        })
    }

    /// A link per paired computer. Does nothing with none.
    pub fn start(self: &Arc<Self>, ctx: crate::routes::Ctx) {
        let _ = self.ctx.set(ctx);
        for p in lock(&self.list).clone() {
            if let Some(cfg) = self.config(&p) {
                self.open(&p.id, cfg);
            }
        }
        if self.any() {
            let me = self.clone();
            tokio::spawn(async move { me.sync_providers().await });
        }
    }

    /// A provider for each connected computer's Model Server, in settings like
    /// any other, so a chat here, or a phone connected here, can pick one.
    /// Written into this profile's settings only, never the active profile's:
    /// another profile's chats never see these computers nor the listener's token.
    async fn sync_providers(self: &Arc<Self>) {
        const PREFIX: &str = "computer:";
        let Some(store) = self.settings.get().cloned() else { return };
        let paired = lock(&self.list).clone();
        let settings = {
            let store = store.store.clone();
            tokio::task::spawn_blocking(move || store.get()).await.unwrap_or(Value::Null)
        };
        let held = settings.get("providers").and_then(Value::as_array).cloned().unwrap_or_default();
        let ours = |p: &Value| p.get("id").and_then(Value::as_str).is_some_and(|id| id.starts_with(PREFIX));
        if paired.is_empty() && !held.iter().any(ours) {
            return;
        }
        if !paired.is_empty() && self.tunnel.get().is_none() {
            let Ok(token) = random_hex(24) else { return };
            let token: Arc<str> = token.into();
            let app = crate::model_tunnel::Listener { computers: self.clone(), token: token.clone() };
            match crate::model_tunnel::listen(app).await {
                Ok(port) => {
                    let _ = self.tunnel.set((port, token));
                }
                Err(e) => eprintln!("nekkod: no listener for connected Model Servers: {e}"),
            }
        }
        let Some((port, token)) = self.tunnel.get().cloned() else { return };
        let shared: Vec<&Paired> = {
            let seen = lock(&self.seen);
            paired.iter().filter(|p| seen.get(&p.id).is_none_or(|s| s.models_shared)).collect()
        };
        let rows = shared.iter().map(|p| {
            json!({
                "id": format!("{PREFIX}{}", p.id),
                "kind": "openai-compat",
                "label": format!("{} Model Server", p.name),
                "baseUrl": format!("http://127.0.0.1:{port}/{}/v1", p.id),
                "apiKey": &*token,
                "enabled": true,
                // What makes it another machine, though its address is loopback.
                "computerId": p.id,
                // This machine's own id in the pair: a picker hides a Model
                // Server whose computerId is another machine's, and this is
                // how it knows which one is its own. Absent on a link made
                // before own ids were recorded, which then lists as before.
                "ownComputerId": p.own_id.clone(), // omitted when the link predates own ids
            })
        });
        let next: Vec<Value> = held.iter().filter(|p| !ours(p)).cloned().chain(rows).collect();
        if next != held {
            let _ = crate::settings::route(&store, "settings:update", &[json!({ "providers": next })]).await;
        }
    }

    /// The computer a tunneled model request goes to.
    pub fn client_for_models(&self, id: &str) -> Result<(String, Client), String> {
        let name = lock(&self.list).iter().find(|p| p.id == id).map(|p| p.name.clone());
        let name = name.ok_or("That computer isn't connected.")?;
        let client = self.client(id).map_err(|_| format!("{name} isn't connected."))?;
        if client.status().state != State::Online {
            return Err(format!("{name} is offline."));
        }
        Ok((name, client))
    }

    pub fn stop(&self) {
        for (_, c) in lock(&self.links).drain() {
            c.stop();
        }
    }

    fn save(&self) -> Result<(), String> {
        // A fleet link lives as long as the account allows it: never saved.
        let kept: Vec<Paired> = lock(&self.list).iter().filter(|p| p.fleet.is_none()).cloned().collect();
        let text = serde_json::to_vec_pretty(&kept).map_err(|e| e.to_string())?;
        nekko_remote::service::write_json_atomic(&self.file, &serde_json::from_slice(&text).unwrap_or(Value::Null))
            .map_err(|e| e.to_string())
    }

    /// Says on a paired link that this computer is of the same account, when it
    /// is signed in and unlocked. Read at each handshake: Nekko Cloud attaches
    /// after the first links open.
    fn owner_signer(&self) -> nekko_remote::fleet::FleetSigner {
        let cloud = self.cloud.clone();
        Arc::new(move |b| crate::fleet::signer(cloud.get()?.clone(), String::new())(b))
    }

    fn config(&self, p: &Paired) -> Option<Config> {
        let s: Secrets = serde_json::from_str(&self.vault.get(&p.id)?).ok()?;
        let key = SigningKey::from_slice(&unhex(&s.device_key)?).ok()?;
        Some(Config {
            routes: ordered_routes(&p.relay_url, &p.alts),
            room: s.room,
            secret: s.secret,
            host_key: s.host_key,
            device_id: s.device_id,
            name: this_name(),
            key,
            pair_code: None,
            fleet: None,
            owner: Some(self.owner_signer()),
        })
    }

    fn open(self: &Arc<Self>, id: &str, cfg: Config) -> Client {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let client = Client::start(cfg, tx);
        lock(&self.links).insert(id.to_string(), client.clone());
        let soon = Arc::new(tokio::sync::Notify::new());
        lock(&self.refresh).insert(id.to_string(), soon.clone());

        // Each welcome: read its lists, and catch up on turns already running.
        let (me, computer, mut changes) = (self.clone(), id.to_string(), client.watch());
        tokio::spawn(async move {
            let mut was_online = false;
            while changes.changed().await.is_ok() {
                let state = changes.borrow().state.clone();
                let online = state == State::Online;
                if was_online && state == State::Connecting {
                    was_online = false;
                    me.dropped_now(&computer);
                    continue;
                }
                was_online = online;
                if state != State::Connecting {
                    lock(&me.dropped).remove(&computer);
                }
                me.hub.publish(UPDATED, json!({}), false);
                if online && me.refreshed(&computer).await {
                    me.catch_up(&computer).await;
                }
            }
        });

        // A turn's end, a chat changing, and every minute.
        let (me, computer, wake) = (self.clone(), id.to_string(), soon.clone());
        tokio::spawn(async move {
            loop {
                let _ = tokio::time::timeout(REFRESH_EVERY, wake.notified()).await;
                tokio::time::sleep(REFRESH_DEBOUNCE).await;
                if !lock(&me.links).contains_key(&computer) {
                    return;
                }
                me.refreshed(&computer).await;
            }
        });

        let (me, computer) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            while let Some((channel, mut payload)) = rx.recv().await {
                if channel != "agent:event" {
                    continue;
                }
                let turn_over =
                    matches!(payload.get("type").and_then(Value::as_str), Some("done" | "error" | "session_meta"));
                federation::qualify_ids(&computer, &mut payload);
                me.hub.publish_remote(payload);
                if turn_over {
                    soon.notify_one();
                }
            }
        });
        client
    }

    /// A link that was online is redialling: the window hears of it only if it
    /// isn't back within [`BLIP`].
    fn dropped_now(self: &Arc<Self>, id: &str) {
        let at = std::time::Instant::now();
        lock(&self.dropped).insert(id.to_string(), at);
        let (me, id) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            tokio::time::sleep(BLIP).await;
            if lock(&me.dropped).get(&id) == Some(&at) {
                lock(&me.dropped).remove(&id);
                me.hub.publish(UPDATED, json!({}), false);
            }
        });
    }

    /// Whether a chat's copy failed [`SAVE_TRIES`] times as it stands.
    fn gave_up(&self, chat: &str, updated: f64) -> bool {
        lock(&self.unsaved).get(chat).is_some_and(|(at, tries)| *at == updated && *tries >= SAVE_TRIES)
    }

    fn copy_failed(&self, chat: &str, updated: f64) {
        let mut unsaved = lock(&self.unsaved);
        let e = unsaved.entry(chat.to_string()).or_insert((updated, 0));
        *e = if e.0 == updated { (updated, e.1.saturating_add(1)) } else { (updated, 1) };
    }

    /// Whether any computer is paired: with none, no call pays for this.
    pub fn any(&self) -> bool {
        !lock(&self.list).is_empty()
    }

    /// Whether computer `id` is one of these.
    pub fn has(&self, id: &str) -> bool {
        lock(&self.list).iter().any(|p| p.id == id)
    }

    /// Take out of `settings`' providers every connected computer's Model
    /// Server that is not one of these: what a chat of this profile may
    /// delegate to is its own profile's computers only.
    pub fn keep_own_providers(&self, settings: &mut Value) {
        if let Some(providers) = settings.get_mut("providers").and_then(Value::as_array_mut) {
            providers.retain(|p| p.get("computerId").and_then(Value::as_str).is_none_or(|id| self.has(id)));
        }
    }

    /// Connected computers available for a cross-computer hygiene query:
    /// `(id, name, client)` triples for computers that are online. The caller
    /// decides the timeout; the read switch is not checked here because
    /// `gitPanel:worktreesByRepo` is in `COMPUTER_ACCESS.read` and the remote
    /// gate enforces it.
    pub fn online_for_hygiene(&self) -> Vec<(String, String, Client)> {
        let list = lock(&self.list);
        let links = lock(&self.links);
        list.iter()
            .filter_map(|p| {
                let client = links.get(&p.id)?;
                if client.status().state == State::Online {
                    Some((p.id.clone(), p.name.clone(), client.clone()))
                } else {
                    None
                }
            })
            .collect()
    }

    /// Read a computer's chat list. False when it could not be read.
    async fn refreshed(self: &Arc<Self>, id: &str) -> bool {
        let Ok(client) = self.client(id) else { return false };
        let Ok(mut summaries) = client.call("sessions:summaries", json!([])).await else { return false };
        let mut running = client.call("chat:running", json!([])).await.unwrap_or(json!([]));
        let pending = client.call("chat:pending", json!([])).await.unwrap_or(json!({}));
        let access = client.call("device:access", json!([])).await.ok();
        let info = client.call("app:info", json!([])).await.unwrap_or(Value::Null);
        let icon = info.get("machineIcon").and_then(Value::as_str).filter(|i| !i.is_empty()).map(str::to_string);
        let shared = info.get("sharesModels") != Some(&Value::Bool(false));
        federation::qualify_chats(id, &mut summaries);
        for chat in running.as_array_mut().into_iter().flatten() {
            if let Some(raw) = chat.as_str() {
                *chat = json!(federation::qualify(id, raw));
            }
        }
        let pending: serde_json::Map<String, Value> = pending
            .as_object()
            .into_iter()
            .flatten()
            .map(|(raw, p)| {
                let mut p = p.clone();
                federation::qualify_ids(id, &mut p);
                (federation::qualify(id, raw), p)
            })
            .collect();
        let changed;
        {
            let mut seen = lock(&self.seen);
            let s = seen.entry(id.to_string()).or_default();
            s.summaries = summaries.as_array().cloned().unwrap_or_default();
            s.running =
                running.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect();
            s.pending = pending;
            s.access = access;
            s.icon = icon;
            changed = s.models_shared != shared;
            s.models_shared = shared;
        }
        if changed {
            self.sync_providers().await;
        }
        self.keep(id);
        self.hub.publish(UPDATED, json!({}), false);
        self.save_recent(id, summaries.as_array().cloned().unwrap_or_default());
        true
    }

    /// Bring the saved copies of computer `id`'s most recent chats up to date,
    /// one at a time and only those that changed, so they open while it is away
    /// (#5097). That computer trims each before sending it (`saved_copy`). Copies of chats it no longer lists go. One run per computer at a time.
    fn save_recent(self: &Arc<Self>, id: &str, summaries: Vec<Value>) {
        let Some(saved) = self.saved(id) else { return };
        if !lock(&self.saving).insert(id.to_string()) {
            return;
        }
        let (me, computer) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            let saved = Arc::new(saved);
            let listed: Vec<String> =
                summaries.iter().filter_map(|c| c.get("id").and_then(Value::as_str).map(str::to_string)).collect();
            let s = saved.clone();
            let _ = tokio::task::spawn_blocking(move || {
                s.keep_only(&listed.iter().map(String::as_str).collect::<Vec<_>>())
            })
            .await;
            let mut recent: Vec<&Value> = summaries
                .iter()
                .filter(|c| belongs_there(c) && c.get("incognito") != Some(&Value::Bool(true)))
                .filter(|c| c.get("archivedAt").is_none_or(Value::is_null))
                .collect();
            let updated = |c: &Value| c.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0);
            recent.sort_by(|a, b| updated(b).total_cmp(&updated(a)));
            for chat in recent.into_iter().take(SAVE_RECENT) {
                let Some(qualified) = chat.get("id").and_then(Value::as_str) else { continue };
                let Some((_, raw)) = federation::split(qualified) else { continue };
                let (s, q) = (saved.clone(), qualified.to_string());
                let have = tokio::task::spawn_blocking(move || s.updated_at(&q)).await.ok().flatten();
                if have.is_some_and(|at| at >= updated(chat)) || me.gave_up(qualified, updated(chat)) {
                    continue;
                }
                let Ok(client) = me.client(&computer) else { break };
                if client.status().state != State::Online {
                    break;
                }
                let Ok(mut session) = client.call("session:get", json!([raw, { "copy": true }])).await else {
                    me.copy_failed(qualified, updated(chat));
                    continue;
                };
                lock(&me.unsaved).remove(qualified);
                if !session.is_object() {
                    continue;
                }
                federation::qualify_chats(&computer, &mut session);
                let s = saved.clone();
                let _ = tokio::task::spawn_blocking(move || s.save(&session)).await;
            }
            lock(&me.saving).remove(&computer);
        });
    }

    /// What survives a restart, without the chats a person marked incognito.
    /// Nothing for a fleet link: it doesn't survive a restart.
    fn keep(&self, id: &str) {
        if lock(&self.list).iter().any(|p| p.id == id && p.fleet.is_some()) {
            return;
        }
        let path = self.dir.join("computers").join(id).join("seen.json");
        let value = {
            let seen = lock(&self.seen);
            let Some(s) = seen.get(id) else { return };
            let keep: Vec<&Value> =
                s.summaries.iter().filter(|c| c.get("incognito") != Some(&Value::Bool(true))).collect();
            json!({ "summaries": keep, "catalog": s.catalog, "icon": s.icon, "models_shared": s.models_shared })
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = nekko_remote::service::write_json_atomic(&path, &value);
    }

    /// The turns running over there, each replayed so far into this computer's
    /// event stream, so an open chat shows the reply already under way.
    async fn catch_up(&self, id: &str) {
        let Ok(client) = self.client(id) else { return };
        let running = lock(&self.seen).get(id).map(|s| s.running.clone()).unwrap_or_default();
        for chat in running {
            let Some((_, raw)) = federation::split(&chat) else { continue };
            let Ok(replay) = client.call("agent:replay", json!([raw])).await else { continue };
            for event in replay.get("events").and_then(Value::as_array).into_iter().flatten() {
                let mut event = event.clone();
                federation::qualify_ids(id, &mut event);
                self.hub.publish_remote(event);
            }
        }
    }

    /// The saved copies of computer `id`'s chats (saved_chats.rs): a paired
    /// computer's, or one of this account's. None for an org's computer, whose
    /// chats are someone else's and are kept nowhere here.
    fn saved(&self, id: &str) -> Option<crate::saved_chats::SavedChats> {
        if lock(&self.list).iter().any(|p| p.id == id && p.fleet.is_some() && !p.is_account()) {
            return None;
        }
        Some(crate::saved_chats::SavedChats::new(&self.dir.join("computers").join(id)))
    }

    /// Delete an account computer's saved chats: its record is gone, or this
    /// computer signed out of the account or locked it.
    fn drop_saved(&self, id: &str) {
        let _ = std::fs::remove_dir_all(self.dir.join("computers").join(id).join("chats"));
    }

    /// A chat's call, on the computer it belongs to. A chat read while that
    /// computer is away answers from its saved copy when there is one (#5097).
    pub async fn forward(&self, id: &str, channel: &str, mut args: Vec<Value>) -> Result<Value, String> {
        let chat = matches!(channel, "session:get" | "session:delete")
            .then(|| args.first().and_then(Value::as_str).map(|raw| federation::qualify(id, raw)))
            .flatten();
        let status = self.client(id).map(|c| c.status()).ok();
        let online = status.as_ref().is_some_and(|s| s.state == State::Online);
        federation::fit_version(channel, &mut args, status.as_ref().map_or(&[], |s| s.features.as_slice()));
        // A chat opened a page at a time. An older version there is read as before (its newest 300 messages), and
        // while it is away the saved copy is shown; neither has earlier pages to ask for.
        if channel == "session:page" && args.get(1).is_none_or(Value::is_null) {
            let pages = status.as_ref().is_some_and(|s| s.features.iter().any(|f| f == channel));
            let chat = json!([args.first().cloned().unwrap_or_default()]);
            let get = || Box::pin(self.forward(id, "session:get", chat.as_array().cloned().unwrap_or_default()));
            if !online || !pages {
                return get().await;
            }
            let client = self.client(id)?;
            let Ok(mut page) = client.call(channel, Value::Array(args)).await else { return get().await };
            federation::qualify_chats(id, &mut page);
            if let Some(o) = page.as_object_mut() {
                o.insert("earlierPages".into(), json!(true));
            }
            return Ok(page);
        }
        let saved_copy = || async {
            let (saved, chat) = (self.saved(id), chat.clone().filter(|_| channel == "session:get")?);
            tokio::task::spawn_blocking(move || saved.and_then(|s| s.load(&chat))).await.ok().flatten()
        };
        if !online && let Some(copy) = saved_copy().await {
            return Ok(copy);
        }
        let patch = (channel == "session:setOptions").then(|| args.get(1).cloned()).flatten();
        let limit = if federation::LONG.contains(&channel) { TURN_LIMIT } else { CALL_LIMIT };
        let called = match self.client(id) {
            Ok(client) => client.call_for(channel, Value::Array(args), limit).await.map_err(|e| e.to_string()),
            Err(e) => Err(e),
        };
        let mut reply = match called {
            Ok(reply) => reply,
            Err(e) => return saved_copy().await.ok_or(e),
        };
        if channel == "models:list" {
            // A model's own id is the provider's identifier. The composer compares it
            // to the chat's modelId and sends it back unchanged. Only providerId is scoped.
            federation::qualify_ids(id, &mut reply);
        } else {
            federation::qualify_chats(id, &mut reply);
        }
        if channel == "session:setOptions" {
            self.note_options(id, patch.as_ref(), &reply);
        } else if channel == "session:delete"
            && let Some(chat) = &chat
            && let Some(seen) = lock(&self.seen).get_mut(id)
        {
            seen.summaries.retain(|c| c.get("id").and_then(Value::as_str) != Some(chat));
        }
        if let (Some(saved), Some(chat)) = (self.saved(id), chat) {
            if channel == "session:delete" {
                let _ = tokio::task::spawn_blocking(move || saved.drop_chat(&chat)).await;
            } else if reply.is_object() {
                let copy = reply.clone();
                let _ = tokio::task::spawn_blocking(move || saved.save(&copy)).await;
            }
        }
        Ok(reply)
    }

    /// Put what a chat's computer just saved (`reply`, for the options in `patch`) into the list
    /// kept of it. The window reads that list right after the call, and the computer's own is read
    /// again only a moment later (or a minute, from a version that doesn't announce the change), so
    /// an unpinned or archived chat stayed where it was. That read, asked for here, brings the rest:
    /// the sub-agents archived with a chat.
    fn note_options(&self, id: &str, patch: Option<&Value>, reply: &Value) {
        let (Some(patch), Some(saved)) = (patch.and_then(Value::as_object), reply.as_object()) else { return };
        let listed: Vec<&String> =
            patch.keys().filter(|k| crate::routes::LISTED_OPTIONS.contains(&k.as_str())).collect();
        if listed.is_empty() {
            return;
        }
        if let Some(row) = lock(&self.seen)
            .get_mut(id)
            .and_then(|s| s.summaries.iter_mut().find(|c| c.get("id") == saved.get("id")))
            .and_then(Value::as_object_mut)
        {
            for key in listed {
                row.insert(key.clone(), saved.get(key).cloned().unwrap_or(Value::Null));
            }
        }
        if let Some(soon) = lock(&self.refresh).get(id) {
            soon.notify_one();
        }
    }

    /// A list the window reads, with every computer's added to this one's.
    #[cfg(test)]
    pub fn merged(&self, channel: &str, local: Value) -> Value {
        self.merged_for(channel, local, None)
    }

    /// [`Self::merged`], each of these computers' chats marked as `profile`'s
    /// (the profile whose computers these are), so the wall and the agent
    /// panel put it with that profile.
    pub fn merged_for(&self, channel: &str, local: Value, profile: Option<&str>) -> Value {
        if !matches!(channel, "sessions:summaries" | "chat:running" | "chat:pending") || !self.any() {
            return local;
        }
        let mark = |c: &Value| {
            let mut c = c.clone();
            if let (Some(p), Some(o)) = (profile, c.as_object_mut()) {
                o.insert("profileId".into(), json!(p));
            }
            c
        };
        let seen = lock(&self.seen);
        match (channel, local) {
            ("chat:pending", Value::Object(mut all)) => {
                all.extend(seen.values().flat_map(|s| s.pending.clone()));
                Value::Object(all)
            }
            ("chat:running", Value::Array(mut all)) => {
                all.extend(seen.values().flat_map(|s| s.running.iter().map(|id| json!(id))));
                Value::Array(all)
            }
            ("sessions:summaries", Value::Array(mut all)) => {
                all.extend(seen.values().flat_map(|s| s.summaries.iter().filter(|c| belongs_there(c)).map(mark)));
                Value::Array(all)
            }
            (_, other) => other,
        }
    }

    /// A computer's providers and folders, for its pickers (a provider's models
    /// come through `models:list`). Answers from memory while it is away.
    async fn catalog(&self, id: &str) -> Result<Value, String> {
        let client = self.client(id).ok().filter(|c| c.status().state == State::Online);
        if let Some(c) = client {
            let mut providers = c.call("providers:list", json!([])).await.map_err(|e| e.to_string())?;
            let mut workspaces = c.call("workspace:list", json!([])).await.map_err(|e| e.to_string())?;
            federation::qualify_chats(id, &mut providers);
            federation::qualify_chats(id, &mut workspaces);
            let catalog = json!({ "providers": providers, "workspaces": workspaces });
            lock(&self.seen).entry(id.to_string()).or_default().catalog = Some(catalog.clone());
            self.keep(id);
            return Ok(catalog);
        }
        Ok(lock(&self.seen).get(id).and_then(|s| s.catalog.clone()).unwrap_or(Value::Null))
    }

    fn client(&self, id: &str) -> Result<Client, String> {
        lock(&self.links).get(id).cloned().ok_or_else(|| "That computer isn't connected.".to_string())
    }

    pub fn list(&self) -> Value {
        let links = lock(&self.links);
        let list = lock(&self.list);
        let seen = lock(&self.seen);
        let dropped = lock(&self.dropped);
        let twins = lock(&self.account_twins);
        let row = |p: &Paired| {
            let mut v = status_value(p, links.get(&p.id).map(Client::status));
            if let Some(device) = twins.get(&p.id) {
                v["deviceId"] = json!(device);
            }
            if v["state"] == "connecting" && dropped.get(&p.id).is_some_and(|at| at.elapsed() < BLIP) {
                v["state"] = json!("online");
            }
            // Newer than the welcome: the switches can change while linked.
            if let (Some(a), Some(o)) = (seen.get(&p.id).and_then(|s| s.access.as_ref()), v.as_object_mut()) {
                o.insert("read".into(), a.get("read").cloned().unwrap_or(json!(true)));
                o.insert("change".into(), a.get("change").cloned().unwrap_or(json!(true)));
                if let Some(owner) = a.get("owner") {
                    o.insert("owner".into(), owner.clone());
                }
            }
            if let (Some(i), Some(o)) = (seen.get(&p.id).and_then(|s| s.icon.as_ref()), v.as_object_mut()) {
                o.insert("icon".into(), json!(i));
            }
            v
        };
        Value::Array(list.iter().map(row).collect())
    }

    fn edit(&self, id: &str, change: impl FnOnce(&mut Paired)) -> Result<Value, String> {
        {
            let mut list = lock(&self.list);
            change(list.iter_mut().find(|p| p.id == id).ok_or("No computer with that id.")?);
        }
        self.save()?;
        self.hub.publish(UPDATED, json!({}), false);
        Ok(self.list())
    }

    /// Connect with a pairing link the window parsed, and keep the computer
    /// only once it has welcomed this one as a computer.
    async fn pair(self: &Arc<Self>, link: &Value) -> Result<Value, String> {
        let text = |k: &str| link.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (relay_url, room, secret, code) = (text("relayUrl"), text("room"), text("key"), text("pair"));
        if relay_url.is_empty() || room.is_empty() || secret.is_empty() || code.is_empty() {
            return Err("This link has no pairing code. Make a new one on the other computer.".into());
        }
        let host_key = text("hostKey");
        if nekko_remote::proof::parse_key(&host_key).is_none() {
            return Err("Update Nekko Agent on the other computer, then make a new link.".into());
        }
        if let Some(problem) = nekko_remote::route::relay_url_problem(&relay_url) {
            return Err(problem);
        }
        let alts: Vec<String> = link
            .get("alts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|u| nekko_remote::route::relay_url_problem(u).is_none())
            .map(str::to_string)
            .collect();
        // The room, not the address: several computers can share one relay.
        let held = lock(&self.list).clone();
        let same_room = |p: &Paired| {
            let s = self.vault.get(&p.id).and_then(|t| serde_json::from_str::<Secrets>(&t).ok());
            s.is_some_and(|s| s.room == room)
        };
        if held.iter().any(same_room) {
            return Err("This computer is already connected.".into());
        }
        let host = nekko_remote::route::relay_host(&relay_url);
        let (key, key_text) = new_key()?;
        let device_id = random_hex(16)?;
        let cfg = Config {
            routes: ordered_routes(&relay_url, &alts),
            room: room.clone(),
            secret: secret.clone(),
            host_key: host_key.clone(),
            device_id: device_id.clone(),
            name: this_name(),
            key,
            pair_code: Some(code),
            fleet: None,
            owner: Some(self.owner_signer()),
        };
        let (tx, _events) = tokio::sync::mpsc::unbounded_channel();
        let client = Client::start(cfg.clone(), tx);
        let mut rx = client.watch();
        let settled = rx.wait_for(|s| matches!(s.state, State::Online | State::Denied(_) | State::Stale));
        let reached = tokio::time::timeout(PAIR_LIMIT, settled).await.is_ok();
        let status = client.status();
        if !reached || status.state != State::Online {
            client.stop();
            return Err(pair_refusal(&status.state, &host));
        }
        // A build from before computers enrolled this as an unknown phone.
        if status.device.get("kind").and_then(Value::as_str) != Some(nekko_remote::hello::COMPUTER_PLATFORM) {
            let _ = client.call("device:signOut", json!([])).await;
            client.stop();
            return Err(format!("Update Nekko Agent on {host}."));
        }
        let info = client.call("app:info", json!([])).await.unwrap_or(Value::Null);
        client.stop();

        let id = random_hex(4)?;
        let name = ["computerName", "hostname"]
            .iter()
            .find_map(|k| info.get(*k).and_then(Value::as_str).filter(|n| !n.trim().is_empty()))
            .unwrap_or(&host);
        let name: String = name.chars().take(60).collect();
        let platform = info.get("platform").and_then(Value::as_str).map(str::to_string);
        let at = nekko_remote::system_clock()();
        let secrets = Secrets { room, secret, host_key, device_id: device_id.clone(), device_key: key_text };
        self.vault.set(&id, &serde_json::to_string(&secrets).map_err(|e| e.to_string())?)?;
        let color = lock(&self.list).len() as u32;
        let paired = Paired {
            id: id.clone(),
            name,
            platform,
            relay_url,
            alts,
            paired_at: at,
            color,
            fleet: None,
            own_id: Some(device_id.clone()),
        };
        lock(&self.list).push(paired.clone());
        self.save()?;
        self.open(&id, Config { pair_code: None, ..cfg });
        self.sync_providers().await;
        self.hub.publish(UPDATED, json!({}), false);
        Ok(status_value(&paired, None))
    }

    /// Nekko Cloud, for fleet links (fleet.rs).
    pub fn set_cloud(&self, cloud: Arc<nekko_cloud::Cloud>) {
        let _ = self.cloud.set(cloud);
    }

    /// Open a chat link to a computer of this account listed in an org's fleet
    /// (decision 0102): no code, the account's keys prove who this is. Kept in
    /// memory only, like any link it is listed here and its Model Server is
    /// offered to chats. Asking again for one already linked answers its row.
    async fn connect_fleet(self: &Arc<Self>, org_id: &str, device_id: &str) -> Result<Value, String> {
        let cloud = self.cloud.get().ok_or("Nekko Cloud isn't available here.")?.clone();
        let id = fleet_link_id(device_id);
        if let Some(row) = self.row(&id) {
            return Ok(row);
        }
        let target = cloud
            .fleet_target(org_id, device_id)
            .ok_or("That computer can't be reached from here. Open the organization's Computers list again.")?;
        let account_device = cloud.fleet_device().ok_or("Unlock your account on this computer first.")?;
        let routes: Vec<String> = target
            .connect
            .routes
            .iter()
            .filter(|u| nekko_remote::route::relay_url_problem(u).is_none())
            .cloned()
            .collect();
        let relay_url = routes.first().cloned().ok_or("That computer's relay address can't be used from here.")?;
        let (key, _) = new_key()?;
        let cfg = Config {
            routes: ordered_routes(&relay_url, &routes[1..]),
            room: target.connect.room.clone(),
            secret: target.connect.secret.clone(),
            host_key: target.connect.host_key.clone(),
            device_id: nekko_remote::fleet::link_device_id(&account_device),
            name: this_name(),
            key,
            pair_code: None,
            fleet: Some(crate::fleet::signer(cloud.clone(), org_id.to_string())),
            owner: None,
        };
        let name = target.name.clone();
        let mut state = self.try_fleet(&cfg).await;
        // The computer may not have heard of this device or key epoch yet: it
        // catches up when it refuses, so one more try after a moment.
        if matches!(&state, State::Denied(r) if r == "fleet-device" || r == "fleet-epoch") {
            tokio::time::sleep(FLEET_RETRY).await;
            state = self.try_fleet(&cfg).await;
        }
        if state != State::Online {
            return Err(fleet_refusal(&state, &name));
        }
        let platform = Some(
            match target.os.as_str() {
                "windows" => "win32",
                "macos" => "darwin",
                _ => "linux",
            }
            .to_string(),
        );
        let color = lock(&self.list).len() as u32;
        let at = nekko_remote::system_clock()();
        let paired = Paired {
            id: id.clone(),
            name,
            platform,
            relay_url,
            alts: routes[1..].to_vec(),
            paired_at: at,
            color,
            fleet: Some(org_id.to_string()),
            own_id: Some(cloud.fleet_device().unwrap_or_default()),
        };
        lock(&self.list).push(paired.clone());
        self.open(&id, cfg);
        self.sync_providers().await;
        self.hub.publish(UPDATED, json!({}), false);
        Ok(status_value(&paired, None))
    }

    /// By room: the code pairing and the host key it pinned.
    fn paired_rooms(&self) -> HashMap<String, (String, String)> {
        let list = lock(&self.list).clone();
        list.iter()
            .filter(|p| p.fleet.is_none())
            .filter_map(|p| {
                let secrets = serde_json::from_str::<Secrets>(&self.vault.get(&p.id)?).ok()?;
                Some((secrets.room, (p.id.clone(), secrets.host_key)))
            })
            .collect()
    }

    fn update_account_twins(
        &self,
        paired_rooms: &HashMap<String, (String, String)>,
        account: &[nekko_cloud::FleetTarget],
        org_rooms: &[(String, String, String)],
    ) -> bool {
        let account_rooms = account.iter().map(|t| (&t.connect.room, &t.connect.host_key, &t.device_id));
        let twins = org_rooms
            .iter()
            .map(|(room, host, device)| (room, host, device))
            .chain(account_rooms)
            .filter_map(|(room, host, device)| {
                let (id, pinned) = paired_rooms.get(room)?;
                (pinned == host).then(|| (id.clone(), device.clone()))
            })
            .collect();
        let mut current = lock(&self.account_twins);
        if *current == twins {
            return false;
        }
        *current = twins;
        true
    }

    /// Update the pairings as soon as Fleet reads an organization, without waiting for the account poll.
    pub fn refresh_account_twins(&self, cloud: &nekko_cloud::Cloud) {
        let rooms = self.paired_rooms();
        if self.update_account_twins(&rooms, &cloud.account_computers(), &cloud.org_computer_rooms()) {
            self.hub.publish(UPDATED, json!({}), false);
        }
    }

    /// Keep a link to every other computer of this account that publishes a
    /// `reach` record (decision 0128, #3795), with no pairing: a new one is
    /// linked and keeps dialling until it answers (an offline computer is
    /// listed as offline), and one whose record is gone is dropped. A computer
    /// already paired here, or linked through an org, keeps that link.
    pub async fn sync_account(self: &Arc<Self>, targets: Vec<nekko_cloud::FleetTarget>) {
        let Some(cloud) = self.cloud.get().cloned() else { return };
        let wanted: Vec<String> = targets.iter().map(|t| fleet_link_id(&t.device_id)).collect();
        let gone: Vec<String> = lock(&self.list)
            .iter()
            .filter(|p| p.is_account() && !wanted.contains(&p.id))
            .map(|p| p.id.clone())
            .collect();
        let mut changed = !gone.is_empty();
        for id in gone {
            self.unlink(&id);
            self.drop_saved(&id);
        }
        let paired_rooms = self.paired_rooms();
        changed |= self.update_account_twins(&paired_rooms, &targets, &cloud.org_computer_rooms());
        for target in targets {
            let id = fleet_link_id(&target.device_id);
            let known = lock(&self.list).iter().find(|p| p.id == id).cloned();
            let mut color = None;
            if let Some(p) = known {
                if !p.is_account() {
                    continue;
                }
                // Its name follows the record.
                if p.name != target.name {
                    if let Some(q) = lock(&self.list).iter_mut().find(|q| q.id == id) {
                        q.name = target.name.clone();
                    }
                    changed = true;
                }
                if !self.redial_due(&id, &target.connect) {
                    continue;
                }
                // A new room or route, or a link that was refused: dial it again, in its colour.
                color = Some(p.color);
                self.unlink(&id);
                changed = true;
            }
            if paired_rooms.contains_key(&target.connect.room) {
                continue;
            }
            let Some(account_device) = cloud.fleet_device() else { return };
            let routes: Vec<String> = target
                .connect
                .routes
                .iter()
                .filter(|u| nekko_remote::route::relay_url_problem(u).is_none())
                .cloned()
                .collect();
            let Some(relay_url) = routes.first().cloned() else { continue };
            let Ok((key, _)) = new_key() else { continue };
            let cfg = Config {
                routes: ordered_routes(&relay_url, &routes[1..]),
                room: target.connect.room.clone(),
                secret: target.connect.secret.clone(),
                host_key: target.connect.host_key.clone(),
                device_id: nekko_remote::fleet::link_device_id(&account_device),
                name: this_name(),
                key,
                pair_code: None,
                fleet: Some(crate::fleet::signer(cloud.clone(), String::new())),
                owner: None,
            };
            let color = color.unwrap_or_else(|| lock(&self.list).len() as u32);
            let paired = Paired {
                id: id.clone(),
                name: target.name.clone(),
                platform: None,
                relay_url,
                alts: routes[1..].to_vec(),
                paired_at: nekko_remote::system_clock()(),
                color,
                fleet: Some(String::new()),
                own_id: Some(target.device_id.clone()),
            };
            lock(&self.list).push(paired);
            lock(&self.account_dials).insert(id.clone(), (target.connect.clone(), std::time::Instant::now()));
            self.open(&id, cfg);
            changed = true;
        }
        if changed {
            self.sync_providers().await;
            self.hub.publish(UPDATED, json!({}), false);
        }
    }

    /// Whether an account computer's link should be dialled again: its `reach`
    /// record now says something else, or it refused this computer (or its
    /// pairing changed) at least [`ACCOUNT_REDIAL`] ago. A refused link never
    /// retries by itself, and the computer may only now have caught up with
    /// the account, as a just-signed-in laptop's first dial often finds.
    fn redial_due(&self, id: &str, connect: &nekko_cloud::ConnectInfo) -> bool {
        let Some((dialled, at)) = lock(&self.account_dials).get(id).cloned() else { return true };
        if dialled != *connect {
            return true;
        }
        let dead =
            lock(&self.links).get(id).is_none_or(|c| matches!(c.status().state, State::Denied(_) | State::Stale));
        dead && at.elapsed() >= ACCOUNT_REDIAL
    }

    /// Stop a link that was never paired: nothing to sign out of, nothing kept.
    fn unlink(&self, id: &str) {
        lock(&self.account_dials).remove(id);
        if let Some(c) = lock(&self.links).remove(id) {
            c.stop();
        }
        lock(&self.list).retain(|p| p.id != id);
        lock(&self.seen).remove(id);
        lock(&self.refresh).remove(id);
        lock(&self.dropped).remove(id);
    }

    /// One fleet dial, until it is in or refused.
    async fn try_fleet(&self, cfg: &Config) -> State {
        let (tx, _events) = tokio::sync::mpsc::unbounded_channel();
        let client = Client::start(cfg.clone(), tx);
        let mut rx = client.watch();
        let settled = rx.wait_for(|s| matches!(s.state, State::Online | State::Denied(_) | State::Stale));
        let reached = tokio::time::timeout(PAIR_LIMIT, settled).await.is_ok();
        let state = if reached { client.status().state } else { State::Offline };
        client.stop();
        state
    }

    fn row(&self, id: &str) -> Option<Value> {
        let all = self.list();
        all.as_array()?.iter().find(|r| r["id"] == id).cloned()
    }

    /// A paired link says whose account this is only in its handshake, so a
    /// sign-in, a sign-out or a new account key connects those links again. The
    /// first look only does so for links that opened before the account was read.
    async fn redial_owned(self: &Arc<Self>, key: Option<u32>) {
        let before = lock(&self.proved_under).replace(key);
        if before == Some(key) || (before.is_none() && key.is_none()) {
            return;
        }
        let paired: Vec<Paired> = lock(&self.list).iter().filter(|p| p.fleet.is_none()).cloned().collect();
        for p in paired {
            let Some(s) = lock(&self.links).get(&p.id).map(Client::status) else { continue };
            if s.state != State::Online || (before.is_none() && s.device["owner"] == true) {
                continue;
            }
            let Some(cfg) = self.config(&p) else { continue };
            let old = lock(&self.links).remove(&p.id);
            if let Some(c) = old {
                c.stop();
            }
            self.open(&p.id, cfg);
        }
    }

    /// Drop every fleet link once this desktop is signed out or locked: what
    /// opened them is gone, so they go too (fleet.rs runs this).
    pub async fn drop_fleet_unless_ready(self: &Arc<Self>) {
        let key = match self.cloud.get() {
            Some(c) => {
                let c = c.clone();
                tokio::task::spawn_blocking(move || c.fleet_key()).await.unwrap_or(None)
            }
            None => None,
        };
        self.redial_owned(key).await;
        if key.is_some() {
            return;
        }
        if !std::mem::take(&mut *lock(&self.account_twins)).is_empty() {
            self.hub.publish(UPDATED, json!({}), false);
        }
        let ids: Vec<(String, bool)> =
            lock(&self.list).iter().filter(|p| p.fleet.is_some()).map(|p| (p.id.clone(), p.is_account())).collect();
        for (id, account) in ids {
            if account {
                self.unlink(&id);
                self.drop_saved(&id);
                self.hub.publish(UPDATED, json!({}), false);
            } else {
                let _ = self.forget(&id).await;
            }
        }
    }

    /// Stop using a computer, and sign out of it while it can still hear.
    async fn forget(self: &Arc<Self>, id: &str) -> Result<Value, String> {
        let link = lock(&self.links).remove(id);
        if let Some(c) = link {
            if c.status().state == State::Online {
                let _ = c.call("device:signOut", json!([])).await;
            }
            c.stop();
        }
        self.vault.delete(id);
        lock(&self.list).retain(|p| p.id != id);
        lock(&self.seen).remove(id);
        lock(&self.refresh).remove(id);
        let _ = std::fs::remove_dir_all(self.dir.join("computers").join(id));
        self.sync_providers().await;
        self.save()?;
        self.hub.publish(UPDATED, json!({}), false);
        Ok(self.list())
    }

    /// Forget every linked computer (Delete everything): each one's keys
    /// leave the OS keystore and each is signed out of while it can hear.
    pub async fn forget_all(self: &Arc<Self>) -> Result<(), String> {
        let ids: Vec<String> = lock(&self.list).iter().map(|p| p.id.clone()).collect();
        for id in ids {
            self.forget(&id).await?;
        }
        Ok(())
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
        let id = arg(0).as_str().unwrap_or_default();
        match channel {
            "computers:list" => Ok(self.list()),
            "computers:refresh" => {
                let computers = lock(&self.list).clone();
                let unavailable = futures_util::future::join_all(computers.into_iter().map(|p| async move {
                    let online = self.client(&p.id).is_ok_and(|c| c.status().state == State::Online);
                    if !online {
                        return Some(p.name);
                    }
                    let (me, id) = (self.clone(), p.id.clone());
                    let read = tokio::spawn(async move { me.refreshed(&id).await });
                    match tokio::time::timeout(REFRESH_LIMIT, read).await {
                        Ok(Ok(true)) => None,
                        _ => Some(p.name),
                    }
                }))
                .await;
                Ok(json!(unavailable.into_iter().flatten().collect::<Vec<_>>()))
            }
            "computers:pair" => self.pair(arg(0)).await,
            "computers:nearby" => self.nearby().await,
            "computers:lobbyOpen" => self.lobby_open(arg(0)).await,
            "computers:lobbyAnswer" => {
                let tx = lock(&self.lobby)
                    .as_mut()
                    .and_then(|l| l.answer.take())
                    .ok_or("Nothing is waiting for an answer.")?;
                let _ = tx.send(arg(0).as_bool() == Some(true));
                Ok(Value::Null)
            }
            "computers:lobbyClose" => {
                if let Some(l) = lock(&self.lobby).as_ref() {
                    l.stop.notify_one();
                }
                Ok(Value::Null)
            }
            "computers:lobbyJoin" => self.lobby_join(arg(0)).await,
            "computers:rename" => {
                let name = arg(1).as_str().map(str::trim).filter(|n| !n.is_empty()).ok_or("A name is required.")?;
                self.edit(id, |p| p.name = name.chars().take(60).collect())
            }
            "computers:setColor" => {
                let color = arg(1).as_u64().ok_or("A color is required.")? as u32;
                self.edit(id, |p| p.color = color)
            }
            "computers:forget" => self.forget(id).await,
            "computers:connectFleet" => {
                let device = arg(1).as_str().unwrap_or_default();
                self.connect_fleet(id, device).await
            }
            "computers:call" => {
                let channel = arg(1).as_str().ok_or("A channel is required.")?;
                let limit = if channel == "repos:clone" { CLONE_LIMIT } else { CALL_LIMIT };
                self.client(id)?.call_for(channel, arg(2).clone(), limit).await.map_err(|e| e.to_string())
            }
            "computers:catalog" => self.catalog(id).await,
            "computers:stats" => {
                let client = self.client(id)?;
                let system = client.call("system:stats", json!([])).await.unwrap_or(Value::Null);
                let gpu = client.call("gpu:stats", json!([])).await.unwrap_or(Value::Null);
                Ok(json!({ "system": system, "gpu": gpu }))
            }
            "computers:createSession" => {
                let folder = arg(1).as_str().and_then(federation::split).map(|(_, raw)| json!(raw));
                let made = self.forward(id, "session:create", folder.into_iter().collect()).await;
                // Its list is a cache read every minute: re-read it now, so the new chat is in the list the window asks for next.
                if made.is_ok() {
                    let _ = tokio::time::timeout(Duration::from_secs(3), self.refreshed(id)).await;
                }
                made
            }
            "computers:setIcon" => {
                // It lives on that machine, so every device that connects shows the same one.
                let client = self.client(id)?;
                client.call("settings:update", json!([{ "machineIcon": arg(1) }])).await.map_err(|e| e.to_string())?;
                self.refreshed(id).await;
                Ok(self.list())
            }
            _ => Err(format!("No handler for {channel}")),
        }
    }
}

// ------------------------------------------------------------ per profile

/// Every profile's connected computers, the active profile's first, each with
/// its profile's id (`None` in the flat layout, where there is one set).
pub fn of_profiles(profiles: &crate::profiles::Profiles) -> Vec<(Option<String>, Arc<Computers>)> {
    let (_, active) = profiles.active_stores();
    let mut out = vec![(active.scope.id().map(str::to_string), active.computers.clone())];
    for stores in profiles.each() {
        if !out.iter().any(|(_, c)| Arc::ptr_eq(c, &stores.computers)) {
            out.push((stores.scope.id().map(str::to_string), stores.computers.clone()));
        }
    }
    out
}

/// The connected computers that hold computer `id`: the active profile's
/// when it has it, else the profile's that does, else the active profile's
/// (where the call reads as no such computer).
pub fn holding(profiles: &crate::profiles::Profiles, id: &str) -> Arc<Computers> {
    let all = of_profiles(profiles);
    all.iter().find(|(_, c)| c.has(id)).map(|(_, c)| c.clone()).unwrap_or_else(|| all[0].1.clone())
}

/// Every profile's connected computers as rows, each with the set that reaches
/// it: what the window lists, and so what Fleet may send work to.
pub fn roster(profiles: &crate::profiles::Profiles) -> Vec<(Value, Arc<Computers>)> {
    let mut rows = Vec::new();
    for (profile, computers) in of_profiles(profiles) {
        for mut row in computers.list().as_array().cloned().unwrap_or_default() {
            if let (Some(p), Some(o)) = (&profile, row.as_object_mut()) {
                o.insert("profileId".into(), json!(p));
            }
            rows.push((row, computers.clone()));
        }
    }
    rows
}

/// Whether any profile has a connected computer: with none, no call pays for this.
pub fn any_of(profiles: &crate::profiles::Profiles) -> bool {
    profiles.each().iter().any(|s| s.computers.any())
}

/// `computers:*` from the window. A call naming a computer goes to the
/// profile whose computer it is; pairing, a lobby and an org's fleet link go
/// to the active profile; the list is every profile's, each row with its
/// `profileId` so Settings > Computers shows the active profile's and the
/// wall can name any computer whose chats it shows.
pub async fn route_profiles(
    profiles: &crate::profiles::Profiles,
    channel: &str,
    args: &[Value],
) -> Result<Value, String> {
    if channel == "computers:createSession"
        && let Some(expected) = args.get(2).and_then(|v| v.get("expectedProfile")).and_then(Value::as_str)
        && expected != profiles.active()
    {
        return Err("fleet-profile-changed".into());
    }
    match channel {
        "computers:list" => Ok(Value::Array(roster(profiles).into_iter().map(|(row, _)| row).collect())),
        "computers:refresh" => {
            let mut unavailable = Vec::new();
            for (_, computers) in of_profiles(profiles) {
                let out = computers.route(channel, args).await?;
                unavailable.extend(out.as_array().cloned().unwrap_or_default());
            }
            Ok(Value::Array(unavailable))
        }
        "computers:pair"
        | "computers:nearby"
        | "computers:lobbyOpen"
        | "computers:lobbyAnswer"
        | "computers:lobbyClose"
        | "computers:lobbyJoin"
        | "computers:connectFleet" => profiles.active_stores().1.computers.route(channel, args).await,
        _ => {
            let id = args.first().and_then(Value::as_str).unwrap_or_default();
            holding(profiles, id).route(channel, args).await
        }
    }
}

/// A list the window reads, with every profile's computers' added, each
/// computer's chats marked with the profile whose computer it is.
pub fn merged_profiles(profiles: &crate::profiles::Profiles, channel: &str, mut local: Value) -> Value {
    for (profile, computers) in of_profiles(profiles) {
        local = computers.merged_for(channel, local, profile.as_deref());
    }
    local
}

/// Take out of a chat's settings every connected computer's Model Server that
/// is not one of its own profile's computers: a chat in Work delegates only
/// to Work's computers, whatever its settings say.
pub fn keep_chat_s_own(ctx: &crate::routes::Ctx, chat_id: &str, settings: &mut Value) {
    ctx.profiles.stores_of(chat_id).computers.keep_own_providers(settings);
}

/// How long before the one retry of a fleet link the computer refused for
/// not knowing this device or key epoch yet (it catches up meanwhile).
const FLEET_RETRY: Duration = Duration::from_secs(3);
/// How soon an account computer that refused this one, or whose pairing changed,
/// is dialled again (#3795): it may not have caught up with the account yet.
const ACCOUNT_REDIAL: Duration = Duration::from_secs(60);

/// A fleet link's id here: `f` and the first 11 hex digits of the account device id.
fn fleet_link_id(device_id: &str) -> String {
    let hex: String = device_id.chars().filter(char::is_ascii_hexdigit).take(11).collect();
    format!("f{}", hex.to_lowercase())
}

/// The sentence for a fleet link that didn't open.
fn fleet_refusal(state: &State, name: &str) -> String {
    match state {
        State::Denied(r) if r == "update-required" => format!("Update Nekko Agent on {name}."),
        State::Denied(r) if r == "fleet-off" => format!("{name} stopped sharing with this organization."),
        State::Denied(r) if r == "fleet-locked" => format!("{name} is signed out of Nekko Cloud or locked."),
        State::Denied(r) if r == "fleet-epoch" || r == "fleet-device" => {
            format!("{name} doesn't trust this computer yet. Try again in a minute.")
        }
        State::Denied(r) if r == "fleet-account" => format!("{name} belongs to another account."),
        State::Denied(_) => format!("{name} refused this computer."),
        State::Stale => format!("{name}'s remote access changed. Open the Computers list again."),
        _ => format!("Could not reach {name}."),
    }
}

impl Computers {
    fn visibility(&self) -> Option<Arc<crate::mdns::NetworkVisibility>> {
        self.ctx.get()?.desktop.as_ref().map(|d| d.visibility().clone())
    }

    /// `computers:nearby`: computers on this network with a lobby open, not this one's own.
    async fn nearby(&self) -> Result<Value, String> {
        if !nekko_net::allowed("network-visibility") {
            return Err(nekko_net::blocked_message("network-visibility"));
        }
        // Nothing found while the app says why the system is about to ask; looking again after that works.
        if nekko_net::ask::wait_for_ok("network-visibility") {
            return Ok(json!([]));
        }
        let own = lock(&self.lobby).as_ref().map(|l| l.id.clone());
        let found = crate::mdns::browse(Duration::from_millis(1500)).await?;
        Ok(Value::Array(found.into_iter().filter(|f| f["lobby"].as_str() != own.as_deref()).collect()))
    }

    /// `computers:lobbyOpen [link]`: open a lobby on the link's relay for its
    /// life, name it in the network advert, and hand the link over sealed when
    /// the owner approves a joiner whose code matches. Replaces an open one.
    async fn lobby_open(self: &Arc<Self>, link: &Value) -> Result<Value, String> {
        let relay = link.get("relayUrl").and_then(Value::as_str).unwrap_or_default().to_string();
        if let Some(problem) = nekko_remote::route::relay_url_problem(&relay) {
            return Err(problem);
        }
        if let Some(old) = lock(&self.lobby).take() {
            old.stop.notify_one();
        }
        let id = crate::pair_lobby::new_lobby();
        let ticket = if nekko_remote::route::is_cloud_relay(&relay) {
            let cloud = self.cloud.get().ok_or("Sign in to Nekko Cloud to use its relay.")?;
            Some(crate::fleet::relay_tickets(cloud.clone())(id.clone())(None).await?.ticket)
        } else {
            None
        };
        let url = nekko_remote::agent_url(&relay, &id, &id, ticket.as_deref());
        let ws = tokio::time::timeout(PAIR_LIMIT, tokio_tungstenite::connect_async(url.as_str()))
            .await
            .map_err(|_| "The relay didn't answer.".to_string())?
            .map_err(|e| format!("Couldn't open a lobby on the relay: {e}"))?
            .0;
        let stop = Arc::new(tokio::sync::Notify::new());
        *lock(&self.lobby) = Some(HostLobby { id: id.clone(), answer: None, stop: stop.clone() });
        let visibility = self.visibility();
        if let Some(v) = &visibility {
            v.set_lobby(Some((id.clone(), relay))).await;
        }
        let (me, link, lobby) = (self.clone(), link.clone(), id.clone());
        tokio::spawn(async move {
            let ask = |name: String, code: String| {
                let (tx, rx) = tokio::sync::oneshot::channel();
                if let Some(l) = lock(&me.lobby).as_mut().filter(|l| l.id == lobby) {
                    l.answer = Some(tx);
                }
                me.hub.publish(LOBBY, json!({ "state": "asking", "name": name, "code": code }), false);
                async move { rx.await.unwrap_or(false) }
            };
            let done = tokio::select! {
                r = crate::pair_lobby::host(ws, &lobby, &link, ask) => r,
                _ = tokio::time::sleep(crate::pair_lobby::TTL) => Err("The link ran out.".into()),
                _ = stop.notified() => Ok(false),
            };
            let mine = {
                let mut held = lock(&me.lobby);
                let mine = held.as_ref().is_some_and(|l| l.id == lobby);
                if mine {
                    *held = None;
                }
                mine
            };
            if mine && let Some(v) = &visibility {
                v.set_lobby(None).await;
            }
            let (paired, error) = match done {
                Ok(p) => (p, None),
                Err(e) => (false, Some(e)),
            };
            me.hub.publish(
                LOBBY,
                json!({ "state": "closed", "role": "host", "paired": paired, "error": error }),
                false,
            );
        });
        Ok(json!({ "lobby": id }))
    }

    /// `computers:lobbyJoin [{ lobby, relay }]`: join a lobby found nearby,
    /// answer with the code to compare, and pair in the background once the
    /// other computer's owner approves.
    async fn lobby_join(self: &Arc<Self>, found: &Value) -> Result<Value, String> {
        let text = |k: &str| found.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (lobby, relay) = (text("lobby"), text("relay"));
        if lobby.len() != 32 || !lobby.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("That computer's lobby isn't valid.".into());
        }
        if let Some(problem) = nekko_remote::route::relay_url_problem(&relay) {
            return Err(problem);
        }
        let url = nekko_remote::client::client_url(&relay, &lobby, &lobby);
        let ws = tokio::time::timeout(PAIR_LIMIT, tokio_tungstenite::connect_async(url.as_str()))
            .await
            .map_err(|_| "The relay didn't answer.".to_string())?
            .map_err(|_| "That computer's lobby has closed. Make a new link there.".to_string())?
            .0;
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<String>();
        let me = self.clone();
        tokio::spawn(async move {
            let joined = tokio::time::timeout(
                crate::pair_lobby::TTL,
                crate::pair_lobby::join(ws, &lobby, &this_name(), |c| {
                    let _ = tx.send(c);
                }),
            )
            .await
            .unwrap_or_else(|_| Err("The other computer didn't answer in time.".into()));
            let result = match joined {
                Ok(link) => me.pair(&link).await.map(|_| ()),
                Err(e) => Err(e),
            };
            if let Err(e) = &result {
                let _ = done_tx.send(e.clone());
            }
            me.hub.publish(
                LOBBY,
                json!({ "state": "closed", "role": "joiner", "paired": result.is_ok(), "error": result.err() }),
                false,
            );
        });
        tokio::select! {
            code = rx => code.map(|code| json!({ "code": code })).map_err(|_| "That computer's lobby closed.".into()),
            e = done_rx => Err(e.unwrap_or_else(|_| "That computer's lobby closed.".into())),
        }
    }
}

/// What the other computer calls this one.
fn this_name() -> String {
    crate::host_name::friendly_host_name()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn computers(dir: &std::path::Path) -> Arc<Computers> {
        let vault = Box::new(FileVault::new(dir.join("secrets.json")));
        Computers::with_vault(dir.to_path_buf(), Hub::new(), vault)
    }

    fn paired(id: &str) -> Paired {
        Paired {
            id: id.into(),
            name: "gomi".into(),
            platform: Some("win32".into()),
            relay_url: "ws://100.100.1.1:4400".into(),
            alts: vec!["ws://192.168.1.20:4400".into()],
            paired_at: 5.0,
            color: 0,
            fleet: None,
            own_id: Some("dev-self".into()),
        }
    }

    #[test]
    fn a_chat_that_cannot_be_copied_is_not_asked_for_until_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        assert!(!c.gave_up("@ab:s_big", 5.0));
        c.copy_failed("@ab:s_big", 5.0);
        assert!(!c.gave_up("@ab:s_big", 5.0), "one failure may be the network");
        c.copy_failed("@ab:s_big", 5.0);
        assert!(c.gave_up("@ab:s_big", 5.0));
        assert!(!c.gave_up("@ab:s_big", 6.0), "it changed, so it is asked for again");
        c.copy_failed("@ab:s_big", 6.0);
        assert!(!c.gave_up("@ab:s_big", 6.0), "and counted afresh");
    }

    #[tokio::test]
    async fn a_short_drop_keeps_a_computer_online_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        // Nothing listens there, so the link stays on Connecting.
        let cfg = Config {
            routes: vec!["ws://127.0.0.1:9".into()],
            room: "room".into(),
            secret: "secret".into(),
            host_key: String::new(),
            device_id: "d".into(),
            name: "n".into(),
            key: new_key().unwrap().0,
            pair_code: None,
            fleet: None,
            owner: None,
        };
        lock(&c.links).insert("ab12cd34".into(), Client::start(cfg, tx));
        assert_eq!(c.list()[0]["state"], "connecting", "never online: shown as it is");
        c.dropped_now("ab12cd34");
        assert_eq!(c.list()[0]["state"], "online");
        let earlier = std::time::Instant::now().checked_sub(BLIP).unwrap();
        lock(&c.dropped).insert("ab12cd34".into(), earlier);
        assert_eq!(c.list()[0]["state"], "connecting", "not back in time");
        c.stop();
    }

    #[tokio::test]
    async fn an_offline_computer_s_chat_opens_from_its_saved_copy() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        // No link at all: it has never answered since this computer started.
        let err = c.forward("ab12cd34", "session:get", vec![json!("s_abc")]).await.unwrap_err();
        assert!(!err.is_empty(), "nothing saved yet, so the call fails as before");
        c.saved("ab12cd34").unwrap().save(&json!({
            "id": "@ab12cd34:s_abc", "updatedAt": 3, "messages": [{ "id": "m1", "role": "user", "content": "hi" }]
        }));
        let copy = c.forward("ab12cd34", "session:get", vec![json!("s_abc")]).await.unwrap();
        assert_eq!(copy["id"], "@ab12cd34:s_abc");
        assert_eq!(copy["messages"][0]["content"], "hi");
        assert!(copy["savedCopy"]["at"].is_u64());
        // Only reading a chat answers from a copy.
        assert!(c.forward("ab12cd34", "session:setOptions", vec![json!({ "sessionId": "s_abc" })]).await.is_err());
        // An org's computer keeps no copies; this account's own computers do.
        lock(&c.list).push(Paired { fleet: Some("org".into()), ..paired("f7e1f0a9") });
        assert!(c.saved("f7e1f0a9").is_none());
        lock(&c.list).push(Paired { fleet: Some(String::new()), ..paired("a0a0a0a0") });
        c.saved("a0a0a0a0")
            .unwrap()
            .save(&json!({ "id": "@a0a0a0a0:s", "updatedAt": 1, "messages": [{ "id": "m", "content": "x" }] }));
        assert!(c.saved("a0a0a0a0").unwrap().load("@a0a0a0a0:s").is_some());
        c.drop_saved("a0a0a0a0");
        assert!(c.saved("a0a0a0a0").unwrap().load("@a0a0a0a0:s").is_none(), "signing out deletes them");
    }

    #[test]
    fn the_nearest_route_comes_first() {
        let alts = vec!["ws://192.168.1.20:4400".to_string(), "wss://relay.example".to_string()];
        assert_eq!(
            ordered_routes("ws://100.100.1.1:4400", &alts),
            ["ws://192.168.1.20:4400", "ws://100.100.1.1:4400", "wss://relay.example"]
        );
    }

    #[test]
    fn the_list_file_holds_no_secrets_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        c.vault
            .set(
                "ab12cd34",
                &serde_json::to_string(&Secrets {
                    room: "r00m".into(),
                    secret: "s3cret".into(),
                    host_key: "h0stkey".into(),
                    device_id: "d".into(),
                    device_key: "k3y".into(),
                })
                .unwrap(),
            )
            .unwrap();
        c.save().unwrap();
        let text = std::fs::read_to_string(dir.path().join("computers.json")).unwrap();
        assert!(!text.contains("s3cret") && !text.contains("r00m") && !text.contains("k3y"));
        assert_eq!(*lock(&computers(dir.path()).list), vec![paired("ab12cd34")]);
    }

    #[test]
    fn a_computers_copies_of_other_computers_chats_are_not_listed_again() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        lock(&c.seen).entry("ab12cd34".into()).or_default().summaries = vec![
            json!({ "id": "@ab12cd34:s_mine" }),
            json!({ "id": "@ab12cd34:s_empty", "home": { "deviceId": "", "device": "" } }),
            // Its synced copy of this computer's own chat, and of a third computer's.
            json!({ "id": "@ab12cd34:s_here", "home": { "deviceId": "dev-here", "device": "Desk" } }),
            json!({ "id": "@ab12cd34:s_third", "home": { "deviceId": "dev-3", "device": "Laptop" } }),
        ];
        let merged = c.merged("sessions:summaries", json!([{ "id": "s_here" }]));
        let ids: Vec<&str> = merged.as_array().unwrap().iter().filter_map(|s| s["id"].as_str()).collect();
        assert_eq!(ids, ["s_here", "@ab12cd34:s_mine", "@ab12cd34:s_empty"]);
    }

    #[tokio::test]
    async fn rename_and_color_edit_the_record() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        c.route("computers:rename", &[json!("ab12cd34"), json!("  studio ")]).await.unwrap();
        c.route("computers:setColor", &[json!("ab12cd34"), json!(3)]).await.unwrap();
        let v = c.list();
        assert_eq!((v[0]["name"].as_str(), v[0]["color"].as_u64()), (Some("studio"), Some(3)));
        assert_eq!(v[0]["state"], "offline", "no link yet");
        assert!(c.route("computers:rename", &[json!("ab12cd34"), json!("  ")]).await.is_err());
        assert!(c.route("computers:rename", &[json!("nope"), json!("x")]).await.is_err());
    }

    #[tokio::test]
    async fn pairing_refuses_a_link_it_cant_use() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        let host_key = nekko_remote::proof::public_key(&new_key().unwrap().0);
        let link = |relay: &str, pair: &str| json!({ "relayUrl": relay, "room": "abcd1234", "key": "0123456789abcdef", "hostKey": host_key, "pair": pair, "alts": [] });
        let e = c.route("computers:pair", &[link("ws://100.100.1.1:4400", "")]).await.unwrap_err();
        assert!(e.contains("no pairing code"), "{e}");
        let e = c.route("computers:pair", &[link("ws://example.com", "ABCD2345")]).await.unwrap_err();
        assert!(e.contains("not encrypted"), "{e}");
        assert_eq!(c.list(), json!([]));
    }

    #[test]
    fn a_refusal_says_what_to_do() {
        assert!(pair_refusal(&State::Denied("bad-code".into()), "gomi").contains("for a phone"));
        assert!(pair_refusal(&State::Denied("update-required".into()), "gomi").contains("Update"));
    }

    #[test]
    fn the_state_a_window_reads() {
        assert_eq!(state_text(&State::Denied("update-required".into())), "update");
        assert_eq!(state_text(&State::Denied("kicked".into())), "denied");
    }

    #[test]
    fn a_fleet_link_is_listed_but_never_saved() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        lock(&c.list).push(Paired { fleet: Some("org".into()), ..paired(&fleet_link_id("7e1f0a9c-2b3d-4e5f")) });
        c.save().unwrap();
        let saved = std::fs::read_to_string(dir.path().join("computers.json")).unwrap();
        assert!(saved.contains("ab12cd34") && !saved.contains("f7e1f0a9c2b3") && !saved.contains("fleet"), "{saved}");
        let listed = c.list();
        assert_eq!(listed.as_array().unwrap().len(), 2);
        assert_eq!(listed[1]["fleet"], "org", "the window can tell a fleet link from a paired one");
        // Restarted: only the paired one comes back.
        let again = computers(dir.path());
        assert_eq!(again.list().as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn an_account_computer_is_listed_as_one_never_saved_and_drops_with_its_record() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        lock(&c.list).push(Paired { fleet: Some(String::new()), ..paired(&fleet_link_id("7e1f0a9c-2b3d-4e5f")) });
        c.save().unwrap();
        let saved = std::fs::read_to_string(dir.path().join("computers.json")).unwrap();
        assert!(!saved.contains("f7e1f0a9c2b3"), "{saved}");
        let listed = c.list();
        assert_eq!(listed[1]["account"], true, "the window can tell an account computer: {listed}");
        assert!(listed[1].get("fleet").is_none() && listed[0].get("account").is_none(), "{listed}");
        // Signed out (no Nekko Cloud here at all): it goes, the paired one stays.
        c.drop_fleet_unless_ready().await;
        let ids: Vec<String> = lock(&c.list).iter().map(|p| p.id.clone()).collect();
        assert_eq!(ids, ["ab12cd34"]);
    }

    #[tokio::test]
    async fn a_paired_computer_with_only_an_org_record_names_its_device_until_signed_out() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        lock(&c.list).push(paired("ab12cd34"));
        lock(&c.list).push(paired("ef56ab78"));
        let rooms = HashMap::from([
            ("room-a".into(), ("ab12cd34".into(), "host-a".into())),
            ("room-b".into(), ("ef56ab78".into(), "host-b".into())),
        ]);
        // Code-free account access is off: the account has no reach record.
        // Only the verified organization record with the pairing's pinned host matches.
        assert!(c.update_account_twins(
            &rooms,
            &[],
            &[
                ("room-a".into(), "host-a".into(), "7e1f0a9c-2b3d-4e5f".into()),
                ("room-b".into(), "wrong-host".into(), "other".into())
            ],
        ));
        let listed = c.list();
        assert_eq!(listed[0]["deviceId"], "7e1f0a9c-2b3d-4e5f");
        assert!(listed[1].get("deviceId").is_none(), "a mismatched host is not named: {listed}");
        c.save().unwrap();
        assert!(!std::fs::read_to_string(dir.path().join("computers.json")).unwrap().contains("7e1f0a9c"));
        c.drop_fleet_unless_ready().await;
        assert!(c.list()[0].get("deviceId").is_none(), "signed out: nothing ties it to the account");
    }

    #[test]
    fn an_account_computer_is_dialled_again_when_its_record_changes_or_it_refused() {
        let dir = tempfile::tempdir().unwrap();
        let c = computers(dir.path());
        let info = |room: &str| {
            nekko_cloud::ConnectInfo::new(
                vec!["wss://nekko-agent-relay.fly.dev".into()],
                room.into(),
                "0123456789abcdef".into(),
                "BAAA".into(),
            )
            .unwrap()
        };
        let id = fleet_link_id("7e1f0a9c-2b3d-4e5f");
        assert!(c.redial_due(&id, &info("faa985fa39488785")), "never dialled");
        let now = std::time::Instant::now();
        lock(&c.account_dials).insert(id.clone(), (info("faa985fa39488785"), now));
        // No live link (refused, say) but dialled just now: not yet, so a refusing computer isn't hammered.
        assert!(!c.redial_due(&id, &info("faa985fa39488785")));
        assert!(c.redial_due(&id, &info("0b1c2d3e4f506172")), "a new room is dialled at once");
        lock(&c.account_dials).insert(id.clone(), (info("faa985fa39488785"), now - ACCOUNT_REDIAL));
        assert!(c.redial_due(&id, &info("faa985fa39488785")), "a minute on, a refused link is tried again");
        c.unlink(&id);
        assert!(lock(&c.account_dials).is_empty());
    }

    #[test]
    fn fleet_link_ids_and_refusals_read_well() {
        assert_eq!(fleet_link_id("7e1f0a9c-2b3d-4e5f-8a6b-9c0d1e2f3a4b"), "f7e1f0a9c2b3");
        let r = |reason: &str| fleet_refusal(&State::Denied(reason.into()), "gomi");
        assert_eq!(r("fleet-off"), "gomi stopped sharing with this organization.");
        assert_eq!(r("fleet-device"), "gomi doesn't trust this computer yet. Try again in a minute.");
        assert_eq!(r("update-required"), "Update Nekko Agent on gomi.");
    }

    /// Home and Work in folders of their own, each with its own connected
    /// computers (decision 0131): Home has `ab12cd34`, Work `cd56ef78`.
    fn two_profiles(data: &std::path::Path) -> Arc<crate::profiles::Profiles> {
        use crate::profiles::registry_tests::profile_stores_at;
        let home = profile_stores_at(data, "p_home", &[("s_home", Some("p_home"))]);
        let work = profile_stores_at(data, "p_work", &[("s_work", Some("p_work"))]);
        home.settings
            .store
            .update(&json!({ "profiles": [{ "id": "p_home" }, { "id": "p_work" }], "activeProfileId": "p_home" }))
            .unwrap();
        lock(&home.computers.list).push(paired("ab12cd34"));
        lock(&work.computers.list).push(Paired { name: "office".into(), ..paired("cd56ef78") });
        let registry = home.settings.store.clone();
        let sets = HashMap::from([("p_home".to_string(), home), ("p_work".to_string(), work)]);
        crate::profiles::Profiles::per_profile(registry, sets)
    }

    fn computer_rows(settings: &Value) -> Vec<String> {
        settings["providers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["computerId"].as_str().map(str::to_string))
            .collect()
    }

    #[tokio::test]
    async fn a_synced_model_server_carries_this_machine_s_own_id() {
        let data = tempfile::tempdir().unwrap();
        let profiles = two_profiles(data.path());
        let work = profiles.stores("p_work");
        work.computers.sync_providers().await;
        let row = &work.settings.store.get()["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["computerId"].as_str() == Some("cd56ef78"))
            .cloned()
            .unwrap();
        // A picker hides a Model Server whose computerId is another machine's:
        // the synced row must say which id this machine is, so it can tell.
        assert_eq!(row["ownComputerId"].as_str(), Some("dev-self"));
    }

    #[tokio::test]
    async fn each_profile_s_computers_go_into_that_profile_s_settings_only() {
        let data = tempfile::tempdir().unwrap();
        let profiles = two_profiles(data.path());
        let (home, work) = (profiles.stores("p_home"), profiles.stores("p_work"));
        // Home is active, and Work's computers sync their Model Servers.
        work.computers.sync_providers().await;
        assert_eq!(computer_rows(&work.settings.store.get()), ["cd56ef78"]);
        let home_settings = home.settings.store.get();
        assert!(computer_rows(&home_settings).is_empty(), "never into the active profile: {home_settings}");
        let token = work.computers.tunnel.get().unwrap().1.clone();
        assert!(!home_settings.to_string().contains(&*token), "Work's tunnel token stays in Work");
        home.computers.sync_providers().await;
        assert_eq!(computer_rows(&home.settings.store.get()), ["ab12cd34"]);
        assert_eq!(computer_rows(&work.settings.store.get()), ["cd56ef78"]);
        assert_ne!(home.computers.tunnel.get().unwrap().0, work.computers.tunnel.get().unwrap().0, "a listener each");
    }

    #[test]
    fn a_chat_delegates_only_to_its_own_profile_s_computers() {
        let data = tempfile::tempdir().unwrap();
        let profiles = two_profiles(data.path());
        // Settings naming both computers (a hand-edited file, say): a Work chat keeps Work's only.
        let both = json!({ "providers": [
            { "id": "p1", "kind": "openai" },
            { "id": "computer:ab12cd34", "computerId": "ab12cd34" },
            { "id": "computer:cd56ef78", "computerId": "cd56ef78" },
        ] });
        let mut work = both.clone();
        profiles.stores_of("s_work").computers.keep_own_providers(&mut work);
        assert_eq!(computer_rows(&work), ["cd56ef78"]);
        assert_eq!(work["providers"][0]["id"], "p1", "other providers stay");
        let mut home = both;
        profiles.stores_of("s_home").computers.keep_own_providers(&mut home);
        assert_eq!(computer_rows(&home), ["ab12cd34"]);
    }

    #[tokio::test]
    async fn the_window_lists_every_profile_s_computers_and_routes_each_to_its_own() {
        let data = tempfile::tempdir().unwrap();
        let profiles = two_profiles(data.path());
        let list = route_profiles(&profiles, "computers:list", &[]).await.unwrap();
        let rows: Vec<(String, String)> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["id"].as_str().unwrap().to_string(), r["profileId"].as_str().unwrap().to_string()))
            .collect();
        assert_eq!(rows, [("ab12cd34".into(), "p_home".into()), ("cd56ef78".into(), "p_work".into())], "active first");
        // Fleet's Allocation reads the same list, and asks each through the profile that holds it.
        let asked: Vec<bool> = roster(&profiles)
            .iter()
            .map(|(row, c)| Arc::ptr_eq(c, &holding(&profiles, row["id"].as_str().unwrap())))
            .collect();
        assert_eq!(asked, [true, true]);
        // A bound caller's is its own profile's.
        assert_eq!(roster(&profiles.bound_to("p_work")).len(), 1);
        // A rename names the computer: it goes to the profile whose computer it is.
        route_profiles(&profiles, "computers:rename", &[json!("cd56ef78"), json!("studio")]).await.unwrap();
        assert_eq!(lock(&profiles.stores("p_work").computers.list)[0].name, "studio");
        assert!(Arc::ptr_eq(&holding(&profiles, "cd56ef78"), &profiles.stores("p_work").computers));
        assert!(Arc::ptr_eq(&holding(&profiles, "nope"), &profiles.stores("p_home").computers));
        // The agent panel: each computer's chats are marked with the profile whose computer it is.
        lock(&profiles.stores("p_work").computers.seen).entry("cd56ef78".into()).or_default().summaries =
            vec![json!({ "id": "@cd56ef78:s_far", "profileId": "p_their_own" })];
        lock(&profiles.stores("p_home").computers.seen).entry("ab12cd34".into()).or_default().summaries =
            vec![json!({ "id": "@ab12cd34:s_near" })];
        let merged =
            merged_profiles(&profiles, "sessions:summaries", json!([{ "id": "s_home", "profileId": "p_home" }]));
        let marks: Vec<(&str, &str)> = merged
            .as_array()
            .unwrap()
            .iter()
            .map(|c| (c["id"].as_str().unwrap(), c["profileId"].as_str().unwrap()))
            .collect();
        assert_eq!(marks, [("s_home", "p_home"), ("@ab12cd34:s_near", "p_home"), ("@cd56ef78:s_far", "p_work")]);
    }
}
