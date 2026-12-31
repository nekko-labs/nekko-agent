//! Connector accounts (#4973, decision 0183), the stateful half: sign-in
//! sessions and their loopback listeners, the accounts in `connectorAccounts`
//! in settings, their tokens in the token store (the keystore, never
//! settings.json), renewal, and the reads an account serves.
//!
//! The pure half (providers, scopes, the authorize URL, the token requests,
//! who signed in, the live choices and the resources) is `nekko-connectors`'
//! `accounts` and `account_reads`. Every request here goes out through
//! `nekko_connectors::Http`, the `connectors` connection, so the Connections
//! switch and log cover it. A token is never written to settings, a log line,
//! a status event or an error message.

use crate::hub::Hub;
use nekko_connectors::Http;
use nekko_connectors::accounts as a;
use nekko_oauth as o;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const CHANNELS: &[&str] = &[
    "connectorAccounts:list",
    "connectorAccounts:providers",
    "connectorAccount:begin",
    "connectorAccount:cancel",
    "connectorAccount:choices",
    "connectorAccount:update",
    "connectorAccount:remove",
];

/// The Local Web UI's answer: it has no loopback sign-in (as model sign-in).
const UNSUPPORTED: &str = "Signing in to a service is only available in the desktop app.";

/// Renew a token this long before it ends.
const RENEW_BEFORE_MS: f64 = 2.0 * 60.0 * 1000.0;

/// The client ids, the Google desktop secret, the Trello key and the Nekko
/// Cloud address: compiled in from `NEKKO_<SERVICE>_CLIENT_ID` (and
/// `NEKKO_GOOGLE_CLIENT_SECRET`, `NEKKO_TRELLO_APP_KEY`) at release build time,
/// and overridden by the same names in the environment.
#[derive(Clone, Default)]
pub struct Clients {
    ids: HashMap<&'static str, String>,
    google_secret: Option<String>,
    cloud_base: String,
}

fn env_or(name: &str, built: Option<&'static str>) -> Option<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| built.filter(|v| !v.trim().is_empty()).map(str::to_string))
        .map(|v| v.trim().to_string())
}

impl Clients {
    pub fn from_env() -> Self {
        let mut ids = HashMap::new();
        let mut put = |provider: &'static str, v: Option<String>| {
            if let Some(v) = v {
                ids.insert(provider, v);
            }
        };
        put("google", env_or("NEKKO_GOOGLE_CLIENT_ID", option_env!("NEKKO_GOOGLE_CLIENT_ID")));
        put("microsoft", env_or("NEKKO_MICROSOFT_CLIENT_ID", option_env!("NEKKO_MICROSOFT_CLIENT_ID")));
        put("atlassian", env_or("NEKKO_ATLASSIAN_CLIENT_ID", option_env!("NEKKO_ATLASSIAN_CLIENT_ID")));
        put("linear", env_or("NEKKO_LINEAR_CLIENT_ID", option_env!("NEKKO_LINEAR_CLIENT_ID")));
        put("trello", env_or("NEKKO_TRELLO_APP_KEY", option_env!("NEKKO_TRELLO_APP_KEY")));
        put("slack", env_or("NEKKO_SLACK_CLIENT_ID", option_env!("NEKKO_SLACK_CLIENT_ID")));
        put("discord", env_or("NEKKO_DISCORD_CLIENT_ID", option_env!("NEKKO_DISCORD_CLIENT_ID")));
        Clients {
            ids,
            google_secret: env_or("NEKKO_GOOGLE_CLIENT_SECRET", option_env!("NEKKO_GOOGLE_CLIENT_SECRET")),
            cloud_base: std::env::var("NEKKO_CLOUD_API_URL")
                .ok()
                .filter(|u| !u.is_empty())
                .unwrap_or_else(crate::feedback::cloud_url),
        }
    }

    fn id(&self, provider: &str) -> Option<&str> {
        self.ids.get(provider).map(String::as_str)
    }

    fn secret(&self, provider: &str) -> Option<&str> {
        if provider == "google" { self.google_secret.as_deref() } else { None }
    }

    fn app_key(&self) -> &str {
        self.id("trello").unwrap_or("")
    }
}

struct Listener {
    shutdown: tokio::sync::oneshot::Sender<()>,
}

struct Session {
    provider: String,
    products: Vec<String>,
    /// A sign-in that only adds "Save drafts and send email" to this account (#6107).
    compose_for: Option<String>,
    scopes: Vec<String>,
    verifier: String,
    state: String,
    redirect_uri: String,
    listener: Option<Listener>,
}

pub struct ConnectorAccounts {
    tokens: o::TokenStore,
    settings: Arc<nekko_settings::SettingsStore>,
    hub: Hub,
    http: Arc<dyn Http>,
    clients: Clients,
    sign_in: bool,
    sessions: Mutex<HashMap<String, Session>>,
    renewing: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn arg_str(args: &[Value], i: usize) -> String {
    match args.get(i) {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

fn not_set_up(provider: &str) -> String {
    let label = a::spec(provider).map(|s| s.label).unwrap_or(provider);
    format!("Sign-in with {label} is not set up in this build.")
}

fn accounts_of(settings: &Value) -> Vec<Value> {
    settings.get("connectorAccounts").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Whether an account serves a product: it is on and its scopes were granted.
fn serves(account: &Value, kind: &str) -> bool {
    account.pointer(&format!("/products/{kind}/on")).and_then(Value::as_bool) == Some(true)
}

/// The kinds accounts serve, each once, as `connectors:list` reports them.
pub fn served_kinds(settings: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for acct in accounts_of(settings) {
        for (kind, _) in acct.get("products").and_then(Value::as_object).into_iter().flatten() {
            if serves(&acct, kind) && !out.contains(kind) {
                out.push(kind.clone());
            }
        }
    }
    out
}

/// `{ kind, connected: true, via: 'accounts' }` for each kind an account serves
/// and no key-based entry already covers. Computed for the answer, never saved.
pub fn served_entries(settings: &Value) -> Vec<Value> {
    let keyed: Vec<&str> = settings
        .get("connectors")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| nekko_js::truthy(c.get("connected")))
        .filter_map(|c| c.get("kind").and_then(Value::as_str))
        .collect();
    served_kinds(settings)
        .into_iter()
        .filter(|k| !keyed.contains(&k.as_str()))
        .map(|k| json!({ "kind": k, "connected": true, "via": "accounts" }))
        .collect()
}

fn signed_out_of(workspace: &str) -> String {
    format!("Nekko is signed out of Slack ({workspace}). Sign in again under Connectors.")
}

/// Selections must be `{ key: [ids] }`.
fn clean_selection(v: &Value) -> Result<Map<String, Value>, String> {
    let obj = v.as_object().ok_or("A selection is a list of ids for each kind of thing.")?;
    let mut out = Map::new();
    for (k, list) in obj {
        let items = list.as_array().ok_or("A selection is a list of ids for each kind of thing.")?;
        let mut ids: Vec<Value> = Vec::new();
        for i in items {
            let id = i.as_str().filter(|s| !s.is_empty() && s.len() <= 300).ok_or("A selected id must be text.")?;
            if !ids.iter().any(|x| x == id) {
                ids.push(json!(id));
            }
        }
        out.insert(k.clone(), Value::Array(ids));
    }
    Ok(out)
}

fn html(body: &str) -> axum::response::Response {
    use axum::response::IntoResponse;
    (axum::http::StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")], body.to_string())
        .into_response()
}

const DONE_PAGE: &str = "<html><body>Sign-in complete. You can close this tab.</body></html>";

/// Trello puts the token in the URL fragment, which a server never sees: this
/// page posts the fragment back to the listener, with the `state` it came with.
const FRAGMENT_PAGE: &str = "<html><body><p id=\"m\">Finishing sign-in...</p><script>\
const s=new URLSearchParams(location.search).get('state')||'';\
fetch('/callback/fragment',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({state:s,fragment:location.hash})})\
.then(r=>{document.getElementById('m').textContent=r.ok?'Sign-in complete. You can close this tab.':'Sign-in failed. Go back to Nekko Agent and try again.'})\
.catch(()=>{document.getElementById('m').textContent='Sign-in failed. Go back to Nekko Agent and try again.'});\
history.replaceState(null,'',location.pathname);\
</script></body></html>";

/// One product's change from an update: its kind, whether it is on, its new selection, and (Gmail) whether it may compose.
type ProductEdit = (String, Option<bool>, Option<Map<String, Value>>, Option<bool>);

enum Source {
    Code(String),
    Token(String),
}

impl ConnectorAccounts {
    /// This profile's accounts: tokens in its keystore namespace.
    pub fn open(
        machine: &crate::profiles::MachineDir,
        scope: &crate::profiles::ProfileScope,
        settings: Arc<nekko_settings::SettingsStore>,
        hub: Hub,
        sign_in: bool,
    ) -> Arc<Self> {
        Self::build(
            crate::keys::tokens(machine, scope),
            settings,
            hub,
            crate::connectors::NET.clone(),
            Clients::from_env(),
            sign_in,
        )
    }

    /// A flat store in `dir` that signs in to nothing (profile tests).
    #[cfg(test)]
    pub fn for_test(dir: &std::path::Path, settings: Arc<nekko_settings::SettingsStore>, hub: Hub) -> Arc<Self> {
        Self::build(o::TokenStore::new(dir), settings, hub, crate::connectors::NET.clone(), Clients::default(), true)
    }

    fn build(
        tokens: o::TokenStore,
        settings: Arc<nekko_settings::SettingsStore>,
        hub: Hub,
        http: Arc<dyn Http>,
        clients: Clients,
        sign_in: bool,
    ) -> Arc<Self> {
        Arc::new(ConnectorAccounts {
            tokens,
            settings,
            hub,
            http,
            clients,
            sign_in,
            sessions: Mutex::default(),
            renewing: Mutex::default(),
        })
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        match channel {
            "connectorAccounts:list" => self.list().await,
            "connectorAccounts:providers" => Ok(self.providers()),
            "connectorAccount:begin" => self.begin(args).await,
            "connectorAccount:cancel" => {
                let id = arg_str(args, 0);
                if self.close(&id) {
                    self.emit(json!({ "sessionId": id, "state": "cancelled" }));
                }
                Ok(Value::Null)
            }
            "connectorAccount:choices" => {
                let parent = Some(arg_str(args, 2)).filter(|p| !p.is_empty());
                self.choices(&arg_str(args, 0), &arg_str(args, 1), parent.as_deref()).await
            }
            "connectorAccount:update" => self.update(&arg_str(args, 0), args.get(1).unwrap_or(&Value::Null)).await,
            "connectorAccount:remove" => self.remove(&arg_str(args, 0)).await,
            other => Err(format!("{other} is not a connector account channel")),
        }
    }

    fn emit(&self, status: Value) {
        self.hub.publish("connectorAccount:status", status, false);
    }

    // ---- storage -----------------------------------------------------------

    async fn blocking<T: Send + 'static>(
        self: &Arc<Self>,
        f: impl FnOnce(&ConnectorAccounts) -> T + Send + 'static,
    ) -> Result<T, String> {
        let me = self.clone();
        tokio::task::spawn_blocking(move || f(&me)).await.map_err(|e| e.to_string())
    }

    async fn token_get(self: &Arc<Self>, key: &str) -> Option<Value> {
        let key = key.to_string();
        self.blocking(move |me| me.tokens.get(&key)).await.ok().flatten()
    }

    async fn token_set(self: &Arc<Self>, key: &str, token: Value) -> Result<(), String> {
        let key = key.to_string();
        self.blocking(move |me| me.tokens.set(&key, token)).await?
    }

    fn account(&self, id: &str) -> Option<Value> {
        accounts_of(&self.settings.get()).into_iter().find(|a| a["id"] == id)
    }

    fn token_key(account: &Value) -> String {
        account["tokenKey"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("connector:{}", account["id"].as_str().unwrap_or("")))
    }

    /// An account as the UI sees it: no token key, and a status.
    fn view(account: &Value, token: Option<&Value>) -> Value {
        let (status, message) = match token {
            None => ("error", Some("This sign-in's saved token is missing. Reconnect.".to_string())),
            Some(t) => match t.get("failure") {
                Some(f) => (
                    match f["state"].as_str() {
                        Some("revoked") => "revoked",
                        Some("error") => "error",
                        _ => "expired",
                    },
                    f["message"].as_str().map(str::to_string),
                ),
                None => ("ok", None),
            },
        };
        let mut out = Map::new();
        for k in ["id", "provider", "account", "name", "workspace", "avatar"] {
            if let Some(v) = account.get(k).filter(|v| !v.is_null()) {
                out.insert(k.into(), v.clone());
            }
        }
        let mut products = account.get("products").cloned().unwrap_or(json!({}));
        // Whether Google has already allowed drafts and sending, so turning it on again needs no sign-in.
        if token.is_some_and(|t| a::has_scope(t["scopes"].as_str().unwrap_or(""), a::GMAIL_COMPOSE))
            && let Some(g) = products.get_mut("gmail").and_then(Value::as_object_mut)
        {
            g.insert("composeGranted".into(), json!(true));
        }
        out.insert("products".into(), products);
        out.insert("status".into(), json!(status));
        if let Some(m) = message {
            out.insert("message".into(), json!(m));
        }
        out.insert("connectedAt".into(), account.get("connectedAt").cloned().unwrap_or(json!(0)));
        Value::Object(out)
    }

    async fn list(self: &Arc<Self>) -> Result<Value, String> {
        let accounts = accounts_of(&self.settings.get());
        if accounts.is_empty() {
            return Ok(json!([]));
        }
        let tokens = self.blocking(|me| me.tokens.load()).await?;
        Ok(Value::Array(
            accounts.iter().map(|acct| Self::view(acct, tokens.get(Self::token_key(acct).as_str()))).collect(),
        ))
    }

    fn providers(&self) -> Value {
        Value::Array(
            a::SPECS
                .iter()
                .map(|s| {
                    let reason = if !self.sign_in {
                        Some(UNSUPPORTED.to_string())
                    } else if self.clients.id(s.id).is_none() {
                        Some(not_set_up(s.id))
                    } else {
                        None
                    };
                    match reason {
                        None => json!({ "provider": s.id, "signIn": true }),
                        Some(r) => json!({ "provider": s.id, "signIn": false, "reason": r }),
                    }
                })
                .collect(),
        )
    }

    // ---- sign-in -----------------------------------------------------------

    async fn begin(self: &Arc<Self>, args: &[Value]) -> Result<Value, String> {
        if !self.sign_in {
            return Err(UNSUPPORTED.into());
        }
        let provider = arg_str(args, 0);
        let spec = a::spec(&provider).ok_or_else(|| format!("{provider} is not a service Nekko Agent signs in to."))?;
        let client_id = self.clients.id(&provider).ok_or_else(|| not_set_up(&provider))?.to_string();
        let products: Vec<String> = args
            .get(1)
            .and_then(Value::as_array)
            .map(|l| l.iter().filter_map(|p| p.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let opts = args.get(2).cloned().unwrap_or(Value::Null);
        // Adding "Save drafts and send email" asks for that one scope, for one existing Google account.
        let compose_for = match opts.get("access").and_then(Value::as_str) {
            None | Some("") | Some("read") => None,
            Some("compose") => {
                let id = opts.get("accountId").and_then(Value::as_str).filter(|i| !i.is_empty());
                let acct = id.and_then(|i| self.account(i)).filter(|acct| acct["provider"] == "google");
                let acct = acct.ok_or("Save drafts and send email is added to a connected Google account.")?;
                if !serves(&acct, "gmail") {
                    return Err("Turn Gmail on for this account first.".into());
                }
                id.map(str::to_string)
            }
            Some(_) => return Err("access must be read or compose.".into()),
        };
        let (products, scopes) = if compose_for.is_some() {
            (Vec::new(), a::compose_scopes())
        } else {
            (products.clone(), a::request_scopes(&provider, &products)?)
        };
        let mut hint = opts.get("loginHint").and_then(Value::as_str).filter(|h| !h.is_empty()).map(str::to_string);
        if let Some(id) = opts.get("accountId").and_then(Value::as_str).filter(|i| !i.is_empty()) {
            let existing = self.account(id).filter(|acct| acct["provider"] == provider);
            let existing = existing.ok_or("That account is not connected any more.")?;
            hint = hint.or_else(|| existing["account"].as_str().map(str::to_string));
        }

        let (verifier, challenge) = o::pkce_pair();
        let session_id = o::random_uuid();
        let expires_at = o::now_ms() + o::SESSION_TTL_MS;
        lock(&self.sessions).insert(
            session_id.clone(),
            Session {
                provider: provider.clone(),
                products,
                compose_for,
                scopes: scopes.clone(),
                verifier,
                state: String::new(),
                redirect_uri: String::new(),
                listener: None,
            },
        );
        let ports: &[u16] = match spec.redirect {
            a::Redirect::LoopbackPorts(_, ports) => ports,
            _ => &[0],
        };
        let Some(port) = self.listen(&session_id, ports).await else {
            self.close(&session_id);
            if ports != [0] {
                return Err(format!(
                    "Another program is using the addresses {} sends you back to (ports {}). Close it, then try again.",
                    spec.label,
                    ports.iter().map(u16::to_string).collect::<Vec<_>>().join(", ")
                ));
            }
            return Err("Could not open a local listener for the sign-in callback. Check nothing else is saturating the port range, then try again.".into());
        };
        let random = o::generate_state();
        let (state, redirect_uri) = match spec.redirect {
            a::Redirect::Loopback(host) | a::Redirect::LoopbackPorts(host, _) => {
                (random, format!("http://{host}:{port}/callback"))
            }
            a::Redirect::Relay => (format!("{port}.{random}"), a::RELAY_URI.to_string()),
        };
        if let Some(s) = lock(&self.sessions).get_mut(&session_id) {
            s.state = state.clone();
            s.redirect_uri = redirect_uri.clone();
        }
        let auth_url = a::authorize_url(&a::Authorize {
            provider: &provider,
            client_id: &client_id,
            redirect_uri: &redirect_uri,
            state: &state,
            challenge: &challenge,
            scopes: &scopes,
            login_hint: hint.as_deref(),
            app_key: self.clients.app_key(),
        });
        let auth_url = match auth_url {
            Ok(u) => u,
            Err(e) => {
                self.close(&session_id);
                return Err(e);
            }
        };
        {
            let (me, id) = (self.clone(), session_id.clone());
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(o::SESSION_TTL_MS as u64)).await;
                if me.close(&id) {
                    me.emit(json!({ "sessionId": id, "state": "error", "message": "The sign-in took too long. Start again." }));
                }
            });
        }
        self.emit(json!({ "sessionId": session_id, "state": "pending" }));
        Ok(
            json!({ "sessionId": session_id, "provider": provider, "authUrl": auth_url, "expiresAt": o::num(expires_at) }),
        )
    }

    /// Whether a session was open (and is closed now).
    fn close(&self, id: &str) -> bool {
        let Some(session) = lock(&self.sessions).remove(id) else { return false };
        if let Some(l) = session.listener {
            let _ = l.shutdown.send(());
        }
        true
    }

    /// Bind loopback on the first of `ports` that is free, 0 being any (IPv6 too when it can, since `localhost`
    /// may resolve to either) and serve the callback until the session closes.
    async fn listen(self: &Arc<Self>, id: &str, ports: &[u16]) -> Option<u16> {
        let mut bound = None;
        for port in ports {
            bound = tokio::net::TcpListener::bind(("127.0.0.1", *port)).await.ok();
            if bound.is_some() {
                break;
            }
        }
        let v4 = bound?;
        let port = v4.local_addr().ok()?.port();
        let v6 = tokio::net::TcpListener::bind(("::1", port)).await.ok();
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let (me, sid) = (self.clone(), id.to_string());
        let app =
            axum::Router::new().fallback(move |method: axum::http::Method, uri: axum::http::Uri, body: String| {
                let (me, sid) = (me.clone(), sid.clone());
                async move { me.serve(&sid, method, &uri, &body).await }
            });
        tokio::spawn(async move {
            let stop = futures_util::future::FutureExt::shared(async move {
                let _ = rx.await;
            });
            let first = axum::serve(v4, app.clone()).with_graceful_shutdown(stop.clone());
            match v6 {
                Some(v6) => {
                    let second = axum::serve(v6, app).with_graceful_shutdown(stop);
                    let _ = tokio::join!(first, second);
                }
                None => {
                    let _ = first.await;
                }
            }
        });
        match lock(&self.sessions).get_mut(id) {
            Some(s) => {
                s.listener = Some(Listener { shutdown: tx });
                Some(port)
            }
            None => {
                let _ = tx.send(());
                None
            }
        }
    }

    async fn serve(
        self: Arc<Self>,
        sid: &str,
        method: axum::http::Method,
        uri: &axum::http::Uri,
        body: &str,
    ) -> axum::response::Response {
        use axum::http::StatusCode;
        use axum::response::IntoResponse;
        let plain = |code: StatusCode, text: &str| (code, text.to_string()).into_response();
        let Some((provider, state)) = lock(&self.sessions).get(sid).map(|s| (s.provider.clone(), s.state.clone()))
        else {
            return plain(StatusCode::NOT_FOUND, "not found");
        };
        let Ok(url) =
            url::Url::parse(&format!("http://localhost{}", uri.path_and_query().map(|p| p.as_str()).unwrap_or("/")))
        else {
            return plain(StatusCode::NOT_FOUND, "not found");
        };
        let query = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
        match (method.as_str(), url.path()) {
            ("GET", "/callback") => {
                // A request without our state is not ours; the session stays open for the real one.
                if query("state").as_deref() != Some(state.as_str()) {
                    return plain(StatusCode::BAD_REQUEST, "invalid state");
                }
                if let Some(err) = query("error") {
                    let detail = query("error_description").unwrap_or(err);
                    let message: String = detail.chars().take(200).collect();
                    self.fail(sid, &message);
                    return plain(StatusCode::BAD_REQUEST, "Sign-in was not completed. You can close this tab.");
                }
                if provider == "trello" {
                    return html(FRAGMENT_PAGE);
                }
                let Some(code) = query("code").filter(|c| !c.is_empty()) else {
                    return plain(StatusCode::BAD_REQUEST, "missing code");
                };
                match self.complete(sid, Source::Code(code)).await {
                    Ok(()) => html(DONE_PAGE),
                    Err(e) => plain(StatusCode::BAD_REQUEST, &format!("Sign-in failed: {e}")),
                }
            }
            ("POST", "/callback/fragment") if provider == "trello" => {
                let posted: Value = serde_json::from_str(body).unwrap_or(Value::Null);
                if posted["state"].as_str() != Some(state.as_str()) {
                    return plain(StatusCode::BAD_REQUEST, "invalid state");
                }
                let fragment = posted["fragment"].as_str().unwrap_or("").trim_start_matches('#');
                let token = url::form_urlencoded::parse(fragment.as_bytes())
                    .find(|(k, _)| k == "token")
                    .map(|(_, v)| v.into_owned())
                    .filter(|t| !t.is_empty());
                let Some(token) = token else { return plain(StatusCode::BAD_REQUEST, "missing token") };
                match self.complete(sid, Source::Token(token)).await {
                    Ok(()) => plain(StatusCode::OK, "ok"),
                    Err(e) => plain(StatusCode::BAD_REQUEST, &format!("Sign-in failed: {e}")),
                }
            }
            _ => plain(StatusCode::NOT_FOUND, "not found"),
        }
    }

    /// End a session with a failure and say so.
    fn fail(&self, sid: &str, message: &str) {
        if self.close(sid) {
            self.emit(json!({ "sessionId": sid, "state": "error", "message": message }));
        }
    }

    /// Exchange, identify, save and announce. The session is used up: a second
    /// request with the same state finds nothing.
    async fn complete(self: &Arc<Self>, sid: &str, source: Source) -> Result<(), String> {
        let session = lock(&self.sessions).remove(sid).ok_or("This sign-in is no longer open. Start again.")?;
        let result = self.finish(&session, source).await;
        if let Some(l) = session.listener {
            let _ = l.shutdown.send(());
        }
        match &result {
            Ok((account_id, merged)) => {
                self.emit(json!({ "sessionId": sid, "state": "success", "accountId": account_id, "merged": merged }))
            }
            Err(message) => self.emit(json!({ "sessionId": sid, "state": "error", "message": message })),
        }
        result.map(|_| ())
    }

    async fn finish(self: &Arc<Self>, session: &Session, source: Source) -> Result<(String, bool), String> {
        let provider = session.provider.as_str();
        let now = o::now_ms();
        let grant = match source {
            Source::Token(token) => {
                a::Grant { access: token, refresh: None, expires_at: None, scope: session.scopes.join(" ") }
            }
            Source::Code(code) => {
                let client = self.clients.id(provider).ok_or_else(|| not_set_up(provider))?;
                let call = a::exchange_call(
                    provider,
                    client,
                    self.clients.secret(provider),
                    &code,
                    &session.redirect_uri,
                    &session.verifier,
                    &self.clients.cloud_base,
                )?;
                self.token_call(&call, now).await?
            }
        };
        let identity = a::identity(self.http.as_ref(), provider, &grant.access, self.clients.app_key())
            .await
            .map_err(|e| format!("Signed in, but could not read who signed in ({e})."))?;
        self.save(session, grant, identity).await
    }

    /// POST a token request and read the grant. Only HTTPS goes out (a loopback address too, for tests).
    async fn token_call(&self, call: &a::TokenCall, now: f64) -> Result<a::Grant, String> {
        let (status, body) = self.token_send(call).await?;
        a::parse_grant(status, &body, now).map_err(|e| e.message)
    }

    async fn token_send(&self, call: &a::TokenCall) -> Result<(u16, String), String> {
        let url = url::Url::parse(&call.url).map_err(|e| e.to_string())?;
        let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if url.scheme() != "https" && !(url.scheme() == "http" && loopback) {
            return Err(format!("refusing to send a sign-in request over {}", url.scheme()));
        }
        let res = self.http.send(call.request()).await.map_err(|e| {
            if e == nekko_connectors::http::FETCH_FAILED { "Could not reach the service.".into() } else { e }
        })?;
        Ok((res.status, res.body))
    }

    async fn save(
        self: &Arc<Self>,
        session: &Session,
        grant: a::Grant,
        who: a::Identity,
    ) -> Result<(String, bool), String> {
        let provider = session.provider.clone();
        // Who is already signed in: the identity key lives beside each account's token.
        let tokens = self.blocking(|me| me.tokens.load()).await?;
        let existing = accounts_of(&self.settings.get()).into_iter().find(|acct| {
            if acct["provider"] != provider.as_str() {
                return false;
            }
            match tokens.get(Self::token_key(acct).as_str()).and_then(|t| t["identityKey"].as_str().map(str::to_string))
            {
                Some(k) => k == who.key,
                None => acct["account"].as_str().is_some_and(|x| x.eq_ignore_ascii_case(&who.account)),
            }
        });
        if let Some(target) = &session.compose_for {
            // The browser may have signed in as someone else: nothing changes, and nothing is kept.
            if existing.as_ref().and_then(|e| e["id"].as_str()) != Some(target.as_str()) {
                let want = self.account(target).and_then(|x| x["account"].as_str().map(str::to_string));
                return Err(format!(
                    "That was a different Google account. Sign in as {} to allow this.",
                    want.unwrap_or_else(|| "the account you chose".into())
                ));
            }
        }
        let merged = existing.is_some();
        let id = existing
            .as_ref()
            .and_then(|e| e["id"].as_str().map(str::to_string))
            .unwrap_or_else(|| format!("acct_{}", &o::random_uuid()[..8]));
        let token_key = existing.as_ref().map(Self::token_key).unwrap_or_else(|| format!("connector:{id}"));

        // The token: the old refresh token and scopes stay when this grant brings none.
        let old = tokens.get(token_key.as_str()).cloned().unwrap_or(Value::Null);
        let granted = if grant.scope.is_empty() { session.scopes.join(" ") } else { grant.scope.clone() };
        let mut scopes: Vec<String> =
            old["scopes"].as_str().unwrap_or("").split_whitespace().map(str::to_string).collect();
        for s in granted.split([' ', ',']).filter(|s| !s.is_empty()) {
            if !scopes.iter().any(|x| x == s) {
                scopes.push(s.to_string());
            }
        }
        let mut token = Map::new();
        token.insert("provider".into(), json!(provider));
        token.insert("accessToken".into(), json!(grant.access));
        if let Some(r) = grant.refresh.as_deref().or(old["refreshToken"].as_str()) {
            token.insert("refreshToken".into(), json!(r));
        }
        if let Some(e) = grant.expires_at {
            token.insert("expiresAt".into(), o::num(e));
        }
        token.insert("scopes".into(), json!(scopes.join(" ")));
        token.insert("obtainedAt".into(), o::num(o::now_ms()));
        token.insert("identityKey".into(), json!(who.key));
        self.token_set(&token_key, Value::Object(token)).await?;

        // What each requested product got from the scopes granted.
        let all_scopes = scopes.join(" ");
        let mut products: Vec<(String, Value)> = Vec::new();
        for kind in &session.products {
            products.push((
                kind.clone(),
                match a::product_grant(kind, &all_scopes) {
                    a::ProductGrant::Full => json!({ "on": true }),
                    a::ProductGrant::NeedsAdmin => json!({ "on": true, "missing": "needs-admin" }),
                    a::ProductGrant::Declined => json!({ "on": false, "missing": "declined" }),
                },
            ));
        }
        // The person's yes to composing is only recorded when Google granted it.
        let compose = session.compose_for.is_some().then(|| a::has_scope(&all_scopes, a::GMAIL_COMPOSE));
        let (idc, keyc, whoc) = (id.clone(), token_key.clone(), who.clone());
        self.settings.edit_list("connectorAccounts", Vec::new(), move |list| {
            let at = list.iter().position(|x| x["id"] == idc.as_str());
            let entry = match at {
                Some(i) => &mut list[i],
                None => {
                    list.push(
                        json!({ "id": idc, "provider": provider, "products": {}, "connectedAt": o::num(o::now_ms()) }),
                    );
                    list.last_mut().expect("just pushed")
                }
            };
            entry["tokenKey"] = json!(keyc);
            entry["account"] = json!(whoc.account);
            for (k, v) in [("name", &whoc.name), ("workspace", &whoc.workspace), ("avatar", &whoc.avatar)] {
                if let Some(v) = v {
                    entry[k] = json!(v);
                }
            }
            if !entry["products"].is_object() {
                entry["products"] = json!({});
            }
            if let Some(granted) = compose {
                let gmail = &mut entry["products"]["gmail"];
                if !gmail.is_object() {
                    *gmail = json!({});
                }
                if granted {
                    gmail["compose"] = json!(true);
                    if let Some(m) = gmail.as_object_mut() {
                        m.remove("composeMissing");
                    }
                } else {
                    gmail["compose"] = json!(false);
                    gmail["composeMissing"] = json!("declined");
                }
            }
            for (kind, mut state) in products {
                // A product signed in again keeps what was chosen inside it.
                if let Some(sel) = entry["products"][&kind].get("selection").filter(|s| !s.is_null()) {
                    state["selection"] = sel.clone();
                }
                entry["products"][&kind] = state;
            }
            true
        })?;
        Ok((id, merged))
    }

    // ---- renewal -----------------------------------------------------------

    fn mark(&self, key: &str, token: &Value, state: &str, message: &str) {
        let mut t = token.clone();
        t["failure"] = json!({ "state": state, "message": message });
        let _ = self.tokens.set(key, t);
    }

    /// A usable access token for an account: the stored one while it has more
    /// than two minutes left (or never ends), else renewed and saved. One
    /// renewal at a time per token, since a service may rotate the refresh
    /// token and the next caller must see the new one.
    pub async fn fresh_token(self: &Arc<Self>, account_id: &str) -> Result<String, String> {
        let account = self.account(account_id).ok_or("That account is not connected any more.")?;
        let key = Self::token_key(&account);
        let gate = lock(&self.renewing).entry(key.clone()).or_default().clone();
        let _held = gate.lock().await;
        let token = self.token_get(&key).await.ok_or("This sign-in's saved token is missing. Reconnect.")?;
        let access = token["accessToken"].as_str().unwrap_or("").to_string();
        if let Some(f) = token.get("failure") {
            return Err(f["message"].as_str().unwrap_or("This sign-in needs to be reconnected.").to_string());
        }
        let expires_at = token["expiresAt"].as_f64();
        if expires_at.is_none_or(|e| e - RENEW_BEFORE_MS > o::now_ms()) {
            return Ok(access);
        }
        let provider = account["provider"].as_str().unwrap_or("");
        let Some(refresh) = token["refreshToken"].as_str().filter(|r| !r.is_empty()) else {
            let msg = "This sign-in has ended and cannot be renewed. Reconnect.";
            self.mark_async(&key, &token, "expired", msg).await;
            return Err(msg.into());
        };
        let client = self.clients.id(provider).ok_or_else(|| not_set_up(provider))?;
        let call = a::refresh_call(provider, client, self.clients.secret(provider), refresh, &self.clients.cloud_base)?;
        let now = o::now_ms();
        let (status, body) = self.token_send(&call).await?;
        match a::parse_grant(status, &body, now) {
            Ok(grant) => {
                let mut next = token.clone();
                if let Some(m) = next.as_object_mut() {
                    m.remove("failure");
                    m.insert("accessToken".into(), json!(grant.access));
                    // A rotated refresh token replaces the old one.
                    if let Some(r) = &grant.refresh {
                        m.insert("refreshToken".into(), json!(r));
                    }
                    match grant.expires_at {
                        Some(e) => m.insert("expiresAt".into(), o::num(e)),
                        None => m.remove("expiresAt"),
                    };
                    m.insert("obtainedAt".into(), o::num(now));
                    // What the grant covers now: a permission taken back on the service's page is gone here too.
                    if !grant.scope.is_empty() {
                        m.insert("scopes".into(), json!(grant.scope));
                    }
                }
                self.token_set(&key, next).await?;
                Ok(grant.access)
            }
            Err(e) if e.is_grant_gone() => {
                let (state, msg) = if e.is_revoked() {
                    ("revoked", "Access was taken away at the service. Reconnect.")
                } else {
                    ("expired", "The sign-in has ended. Reconnect.")
                };
                self.mark_async(&key, &token, state, msg).await;
                Err(msg.into())
            }
            // A service that is down is not a lost sign-in: try again later.
            Err(e) => Err(e.message),
        }
    }

    async fn mark_async(self: &Arc<Self>, key: &str, token: &Value, state: &str, message: &str) {
        let (key, token, state, message) = (key.to_string(), token.clone(), state.to_string(), message.to_string());
        let _ = self.blocking(move |me| me.mark(&key, &token, &state, &message)).await;
    }

    // ---- choices, update, remove ---------------------------------------------

    async fn choices(self: &Arc<Self>, account_id: &str, product: &str, parent: Option<&str>) -> Result<Value, String> {
        let account = self.account(account_id).ok_or("That account is not connected any more.")?;
        let provider = account["provider"].as_str().unwrap_or("");
        if a::provider_of(product) != Some(provider) {
            return Err(format!("{product} is not part of this sign-in."));
        }
        let token = self.fresh_token(account_id).await?;
        let list = nekko_connectors::account_reads::choices(
            self.http.as_ref(),
            product,
            &token,
            parent,
            self.clients.app_key(),
        )
        .await?;
        Ok(Value::Array(list))
    }

    async fn update(self: &Arc<Self>, account_id: &str, patch: &Value) -> Result<Value, String> {
        let account = self.account(account_id).ok_or("That account is not connected any more.")?;
        let provider = account["provider"].as_str().unwrap_or("").to_string();
        let changes = match patch.get("products") {
            None | Some(Value::Null) => Map::new(),
            Some(Value::Object(m)) => m.clone(),
            Some(_) => return Err("products must be an object.".into()),
        };
        let mut edits: Vec<ProductEdit> = Vec::new();
        for (kind, change) in &changes {
            if a::provider_of(kind) != Some(provider.as_str()) {
                return Err(format!("{kind} is not part of this sign-in."));
            }
            let on = match change.get("on") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_bool().ok_or("on must be true or false.")?),
            };
            let selection = match change.get("selection") {
                None | Some(Value::Null) => None,
                Some(v) => Some(clean_selection(v)?),
            };
            let compose = match change.get("compose") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_bool().ok_or("compose must be true or false.")?),
            };
            if compose.is_some() && kind != "gmail" {
                return Err(format!("{kind} has no drafts or sending to turn on."));
            }
            if compose == Some(true) {
                if account.pointer("/products/gmail/on").and_then(Value::as_bool) != Some(true) {
                    return Err("Turn Gmail on for this account first.".into());
                }
                // The switch only records a yes to something Google has been asked and agreed to.
                let key = Self::token_key(&account);
                let granted = self
                    .token_get(&key)
                    .await
                    .is_some_and(|t| a::has_scope(t["scopes"].as_str().unwrap_or(""), a::GMAIL_COMPOSE));
                if !granted {
                    return Err("Google has not allowed this yet. Turn it on to sign in and allow it.".into());
                }
            }
            if on == Some(true) {
                let missing = account.pointer(&format!("/products/{kind}/missing")).and_then(Value::as_str);
                if missing == Some("declined") || account.pointer(&format!("/products/{kind}")).is_none() {
                    return Err(format!("{kind} was not allowed in this sign-in. Reconnect the account and allow it."));
                }
            }
            edits.push((kind.clone(), on, selection, compose));
        }
        self.settings.edit_list("connectorAccounts", Vec::new(), |list| {
            let Some(entry) = list.iter_mut().find(|x| x["id"] == account_id) else { return false };
            for (kind, on, selection, compose) in edits {
                let product = &mut entry["products"][&kind];
                if !product.is_object() {
                    *product = json!({});
                }
                if let Some(on) = on {
                    product["on"] = json!(on);
                }
                if let Some(sel) = selection {
                    product["selection"] = Value::Object(sel);
                }
                if let Some(c) = compose {
                    product["compose"] = json!(c);
                    if c && let Some(m) = product.as_object_mut() {
                        m.remove("composeMissing");
                    }
                }
            }
            true
        })?;
        self.list().await
    }

    async fn remove(self: &Arc<Self>, account_id: &str) -> Result<Value, String> {
        if let Some(account) = self.account(account_id) {
            let key = Self::token_key(&account);
            if let Some(token) = self.token_get(&key).await {
                // Revoke where the service offers it; forgetting the token does not wait on that.
                let provider = account["provider"].as_str().unwrap_or("");
                let kept = |k: &str| token[k].as_str();
                // Slack ends an access token; Google takes either, and the refresh token ends more.
                let revoked = match provider {
                    "slack" => kept("accessToken"),
                    _ => kept("refreshToken").or(kept("accessToken")),
                };
                let revoked = revoked.unwrap_or("");
                if !revoked.is_empty() {
                    a::revoke(self.http.as_ref(), provider, revoked).await;
                }
            }
            let k = key.clone();
            self.blocking(move |me| me.tokens.delete(&k)).await??;
            self.settings.edit_list("connectorAccounts", Vec::new(), |list| {
                let before = list.len();
                list.retain(|x| x["id"] != account_id);
                list.len() != before
            })?;
        }
        self.list().await
    }

    // ---- reads ---------------------------------------------------------------

    /// One entry per account with `kind` on, ready for `nekko_connectors::fetch_entry`:
    /// the token renewed, the selection and the account's label with it. An
    /// account that cannot be read is an `Err` naming it.
    pub async fn read_entries(self: &Arc<Self>, kind: &str) -> Vec<Result<Value, String>> {
        let mut out = Vec::new();
        for acct in accounts_of(&self.settings.get()) {
            if !serves(&acct, kind) {
                continue;
            }
            let label = acct["account"].as_str().unwrap_or("").to_string();
            let id = acct["id"].as_str().unwrap_or("").to_string();
            out.push(match self.fresh_token(&id).await {
                Ok(token) => Ok(json!({
                    "kind": kind,
                    "connected": true,
                    "token": token,
                    "accountId": id,
                    "accountRead": {
                        "label": label,
                        "selection": acct.pointer(&format!("/products/{kind}/selection")).cloned().unwrap_or(json!({})),
                        "appKey": self.clients.app_key(),
                    },
                })),
                Err(e) => Err(format!("{label}: {e}")),
            });
        }
        out
    }

    /// The token for one Gmail draft or send, and only when the person has turned "Save drafts and send
    /// email" on for that account and Google has granted it (#6107). `wanted` names the account (its email,
    /// or its id); without it the one account that has the permission is used. Every refusal says what to do.
    /// Nothing here is reachable from a chat tool or a phone: only the automation engine calls it.
    pub async fn gmail_compose(self: &Arc<Self>, wanted: Option<&str>) -> Result<(String, String), String> {
        let wanted = wanted.map(str::trim).filter(|w| !w.is_empty());
        let gmail: Vec<Value> = accounts_of(&self.settings.get())
            .into_iter()
            .filter(|x| x["provider"] == "google" && serves(x, "gmail"))
            .collect();
        if gmail.is_empty() {
            return Err("No Gmail account is connected. Connect one under Connectors, then turn on \"Save drafts and send email\" for it.".into());
        }
        let name = |x: &Value| x["account"].as_str().unwrap_or("").to_string();
        let pool: Vec<Value> = match wanted {
            Some(w) => {
                let hit: Vec<Value> =
                    gmail.iter().filter(|x| name(x).eq_ignore_ascii_case(w) || x["id"] == w).cloned().collect();
                if hit.is_empty() {
                    return Err(format!(
                        "No connected Gmail account matches \"{}\".",
                        w.chars().take(80).collect::<String>()
                    ));
                }
                hit
            }
            None => gmail.clone(),
        };
        let mut allowed: Vec<Value> = Vec::new();
        for x in &pool {
            if x.pointer("/products/gmail/compose").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            let granted = self
                .token_get(&Self::token_key(x))
                .await
                .is_some_and(|t| a::has_scope(t["scopes"].as_str().unwrap_or(""), a::GMAIL_COMPOSE));
            if granted {
                allowed.push(x.clone());
            }
        }
        let chosen = match allowed.len() {
            1 => allowed.remove(0),
            0 if pool.len() == 1 => {
                return Err(format!(
                    "{} can only read email. Turn on \"Save drafts and send email\" for it under Connectors.",
                    name(&pool[0])
                ));
            }
            0 => {
                let names: Vec<String> = pool.iter().map(name).collect();
                return Err(format!(
                    "None of your Gmail accounts ({}) has \"Save drafts and send email\" turned on. Turn it on for one under Connectors.",
                    names.join(", ")
                ));
            }
            _ => {
                let names: Vec<String> = allowed.iter().map(name).collect();
                return Err(format!(
                    "More than one Gmail account can save drafts and send ({}). Name one in the step's Account field.",
                    names.join(", ")
                ));
            }
        };
        let id = chosen["id"].as_str().unwrap_or("").to_string();
        let token = self.fresh_token(&id).await?;
        Ok((name(&chosen), token))
    }

    /// A Slack account's token. An error says whether the sign-in is lost, and is then in the words the
    /// automation engine knows that by.
    async fn slack_token(self: &Arc<Self>, id: &str, name: &str) -> Result<String, (bool, String)> {
        match self.fresh_token(id).await {
            Ok(t) => Ok(t),
            Err(e) => {
                let key = self.account(id).map(|x| Self::token_key(&x)).unwrap_or_default();
                let lost = self.token_get(&key).await.is_none_or(|t| t.get("failure").is_some());
                Err((lost, if lost { signed_out_of(name) } else { format!("Slack: {e}") }))
            }
        }
    }

    /// The signed-in Slack workspaces that are on, as `(id, name)`.
    fn slack_accounts(&self) -> Vec<(String, String)> {
        let text = |x: &Value, k: &str| x[k].as_str().unwrap_or("").to_string();
        accounts_of(&self.settings.get())
            .iter()
            .filter(|x| x["provider"] == "slack" && serves(x, "slack"))
            .map(|x| (text(x, "id"), text(x, "account")))
            .collect()
    }

    /// An automation's `slack.postMessage` through a signed-in workspace, so it is the person who posts.
    /// `account` names the workspace; without it there must be only one. No chat tool or phone reaches this.
    pub async fn slack_post(self: &Arc<Self>, params: &Value, ctx: &Value) -> Value {
        let fail = |m: String| json!({ "output": m, "isError": true });
        let all = self.slack_accounts();
        let wanted = params["account"].as_str().map(str::trim).filter(|w| !w.is_empty());
        let hits: Vec<&(String, String)> = match wanted {
            Some(w) => all.iter().filter(|(id, name)| id == w || name.eq_ignore_ascii_case(w)).collect(),
            None => all.iter().collect(),
        };
        let (id, name) = match (hits.as_slice(), wanted) {
            ([one], _) => *one,
            ([], Some(w)) => {
                return fail(format!(
                    "No signed-in Slack workspace matches \"{}\".",
                    w.chars().take(80).collect::<String>()
                ));
            }
            ([], None) => return fail("The Slack connector isn't connected. Connect it under Connectors.".into()),
            _ => {
                let names: Vec<&str> = hits.iter().map(|(_, n)| n.as_str()).collect();
                return fail(format!(
                    "You are signed in to more than one Slack workspace ({}). Name one in the step's Workspace field.",
                    names.join(", ")
                ));
            }
        };
        let token = match self.slack_token(id, name).await {
            Ok(t) => t,
            Err((_, e)) => return fail(e),
        };
        let config = json!({ "token": token });
        let out =
            nekko_connectors::run_action(self.http.as_ref(), "slack.postMessage", Some(&config), params, ctx).await;
        let out = out.value();
        if out["isError"] == true && nekko_connectors::slack_signed_out(out["output"].as_str().unwrap_or("")) {
            self.note_refused(id).await;
            return fail(signed_out_of(name));
        }
        out
    }

    /// New messages in a trigger's channel, from every signed-in workspace that has it. A workspace that did
    /// not answer holds the shared cursor, so its messages are not passed over; one signed out does not.
    pub async fn slack_poll(self: &Arc<Self>, settings: &Value, cursor: f64) -> Result<Value, String> {
        let (mut events, mut next, mut read) = (Vec::new(), cursor, false);
        // Why a workspace had nothing to read; told only when none had.
        let mut passed: Option<String> = None;
        for (id, name) in self.slack_accounts() {
            let token = match self.slack_token(&id, &name).await {
                Ok(t) => t,
                Err((true, e)) => {
                    passed = Some(e);
                    continue;
                }
                Err((false, e)) => return Err(e),
            };
            match nekko_connectors::poll(self.http.as_ref(), "slack", &token, settings, cursor).await {
                Ok(got) => {
                    read = true;
                    events.extend(got["events"].as_array().cloned().unwrap_or_default());
                    next = next.max(got["nextCursor"].as_f64().unwrap_or(cursor));
                }
                Err(e) if nekko_connectors::slack_signed_out(&e) => {
                    self.note_refused(&id).await;
                    passed = Some(signed_out_of(&name));
                }
                // The channel is another workspace's.
                Err(e) if e.contains("not found") || e.contains("channel_not_found") => passed = passed.or(Some(e)),
                Err(e) => return Err(e),
            }
        }
        match passed {
            Some(e) if !read => Err(e),
            _ => Ok(json!({ "events": events, "nextCursor": o::num(next) })),
        }
    }

    /// A read that the service refused as unauthorised: the sign-in is no longer good.
    pub async fn note_refused(self: &Arc<Self>, account_id: &str) {
        if let Some(account) = self.account(account_id) {
            let key = Self::token_key(&account);
            if let Some(token) = self.token_get(&key).await {
                self.mark_async(&key, &token, "expired", "The service no longer accepts this sign-in. Reconnect.")
                    .await;
            }
        }
    }
}

#[cfg(test)]
mod tests;
