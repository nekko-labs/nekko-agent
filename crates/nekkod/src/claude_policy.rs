//! The Claude policy nekkod enforces: the shipped table
//! (`nekko_agent::claude_policy`), plus a signed `claudePolicy` override, plus
//! the dev-only preview, and the gate points the Claude paths call.
//!
//! **Signed override.** A release can carry `claude-policy.json` beside its
//! update feed file (native.rs fetches it on each update check):
//!
//! ```json
//! { "payload": "<base64 of the JSON below>", "signature": "<base64 Ed25519 signature of those bytes>" }
//! { "type": "nekko.claudePolicy", "version": 1, "serial": 3, "issuedAt": "2026-11-02T00:00:00Z",
//!   "rows": { "subscription": { "unattended_runs": "enabled" } } }
//! ```
//!
//! It is verified against [`RELEASE_POLICY_KEY`], may only move rows between
//! `enabled` and `awaiting_approval` (`apply_override`), must carry a higher
//! serial than the one applied before (no rollback to an older document), and
//! is kept in the data directory so it survives restarts. This is how a row
//! turns on after Anthropic approves it without a release, and how one turns
//! off within hours if they ask.
//!
//! **The user's own approval.** Settings > Agents has one switch,
//! [`USER_APPROVAL_SETTING`], for a user who has Anthropic's permission
//! themselves (an agreement of their own with Anthropic). On, it turns every
//! `awaiting_approval` row for `subscription` on for that user. It never
//! touches an `unsupported` row and never the `unknown` rows (an unread
//! sign-in still fails closed), and it is off unless the setting is exactly
//! `true`. The responsibility is the user's, and Settings says so.
//!
//! **Preview.** `NEKKO_CLAUDE_POLICY_PREVIEW=subscription` renders the plan's
//! approval-gated rows as enabled, for recording what we would turn on. It
//! exists only in builds with the `dev-tools` feature (`npm run dev`'s daemon;
//! never the release build `stage-daemon.mjs` packages) and never in a
//! packaged app.

use base64::Engine as _;
use ed25519_dalek::{Signature, VerifyingKey};
use nekko_agent::claude_policy::{self as policy, Capability, ClaudeAuth, Engine, Policy};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

/// The release's file name beside its update feed, and the cached copy in the data directory.
pub const FEED_FILE: &str = "claude-policy.json";

/// The Ed25519 public key `claudePolicy` documents are signed with: the one
/// release signing key, shared with the update feed
/// (`nekko_native::release_key`). While it is the all-zero placeholder, every
/// signed override is refused, so the shipped table is the whole policy.
pub use nekko_native::release_key::RELEASE_SIGNING_KEY as RELEASE_POLICY_KEY;

/// The setting a user turns on when Anthropic has approved their use of the
/// plan's approval-gated features (`AppSettings.claudePlanFeaturesApproved`).
pub const USER_APPROVAL_SETTING: &str = "claudePlanFeaturesApproved";

const DOC_TYPE: &str = "nekko.claudePolicy";
const DOC_VERSION: u64 = 1;

/// Why a gate refused: the reason's id and its user-facing line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal {
    pub capability: Capability,
    pub reason: policy::ReasonId,
    pub message: &'static str,
}

/// `claude:planUsage` before the chat's Claude Code has printed any usage.
const NOT_REPORTED_YET: &str = "Claude Code has not reported plan usage yet.";

/// A plan usage read for the Claude Agent limits UI.
#[derive(Clone, Debug, PartialEq)]
pub enum PlanUsage {
    /// Nothing to show; the row's reason says why.
    Unavailable(&'static str),
    /// The dev-only preview: the UI renders `claudePlanUsageExample()`,
    /// labelled "Example data". Never real data.
    Example,
    /// What the user's own Claude Code last reported in its stream
    /// (`SubscriptionLimits`), with the row allowing it to be shown.
    Observed(Value),
}

#[derive(Clone, Debug)]
struct Applied {
    serial: u64,
    issued_at: String,
    rows: Value,
}

struct State {
    effective: Policy,
    applied: Option<Applied>,
}

pub struct ClaudePolicyStore {
    key: [u8; 32],
    cache: Option<PathBuf>,
    preview: Option<ClaudeAuth>,
    state: RwLock<State>,
    /// The daemon's settings, for [`USER_APPROVAL_SETTING`]; read on every
    /// gate (the store keeps them in memory) so a change applies at once.
    settings: Option<Arc<nekko_settings::SettingsStore>>,
    /// Each Claude Code harness provider's last `claude auth status --json`,
    /// by [`status_key`]: the provider id and its Claude Code account, so two
    /// profiles' providers that share an id but not a login never share a row.
    auth_status: Mutex<HashMap<String, Value>>,
    /// Who each Claude Code harness provider is signed in as, from the same
    /// read, and when it was read ([`account_view`]).
    identity: Mutex<HashMap<String, CheckedIdentity>>,
}

struct CheckedIdentity {
    identity: AccountIdentity,
    profile: Option<String>,
    at: std::time::Instant,
}

/// The account a Claude Code login belongs to, as `claude auth status` prints
/// it: never a credential. One email can have a personal plan and an
/// organization seat; each is its own login folder, told apart here.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct AccountIdentity {
    pub signed_in: bool,
    pub email: Option<String>,
    pub org_id: Option<String>,
    pub org_name: Option<String>,
    /// `pro`, `max`, `team`, `enterprise`, or whatever a newer CLI prints.
    pub plan: Option<String>,
}

impl AccountIdentity {
    pub fn from_status(s: &nekko_harness::AuthStatus) -> Self {
        let plan_login = s.logged_in && s.email.is_some();
        Self {
            signed_in: s.logged_in,
            email: s.email.clone().filter(|_| plan_login),
            org_id: s.org_id.clone().filter(|_| plan_login),
            org_name: s.org_name.clone().filter(|_| plan_login),
            plan: s.subscription_type.clone().filter(|_| plan_login),
        }
    }

    /// Whether this login is an organization's seat (Team, Enterprise) rather
    /// than the person's own plan. Claude names a personal plan's
    /// organization "<email>'s Organization", so the plan decides, and the
    /// name only when the CLI prints no plan.
    pub fn is_organization(&self) -> bool {
        match self.plan.as_deref() {
            Some("team" | "enterprise") => true,
            Some(_) => false,
            None => self.org_name.as_deref().is_some_and(|n| !n.ends_with("'s Organization")),
        }
    }

    /// `account` on a Claude Code provider in `providers:list`: the login
    /// email, which account on it (`personal` or `organization`), its
    /// display name ("Personal", or the organization's name) and plan.
    pub fn view(&self) -> Value {
        if !self.signed_in {
            return json!({ "signedIn": false });
        }
        let Some(email) = &self.email else { return json!({ "signedIn": true }) };
        let org = self.is_organization();
        let name = if org { self.org_name.clone().unwrap_or_else(|| "Organization".into()) } else { "Personal".into() };
        let mut v = json!({ "signedIn": true, "email": email, "scope": if org { "organization" } else { "personal" }, "name": name });
        if let Some(plan) = &self.plan {
            v["plan"] = json!(plan);
        }
        if let Some(id) = &self.org_id {
            v["orgId"] = json!(id);
        }
        v
    }
}

impl ClaudePolicyStore {
    /// The daemon's store: the release key, the cached override in `data_dir`,
    /// and the preview when this build and launch allow it.
    pub fn new(
        data_dir: Option<PathBuf>,
        is_packaged: bool,
        settings: Option<Arc<nekko_settings::SettingsStore>>,
    ) -> Self {
        Self::with_key(RELEASE_POLICY_KEY, data_dir.map(|d| d.join(FEED_FILE)), preview_from_env(is_packaged))
            .with_settings(settings)
    }

    pub fn with_settings(mut self, settings: Option<Arc<nekko_settings::SettingsStore>>) -> Self {
        self.settings = settings;
        self
    }

    pub fn with_key(key: [u8; 32], cache: Option<PathBuf>, preview: Option<ClaudeAuth>) -> Self {
        let store = Self {
            key,
            cache,
            preview,
            settings: None,
            state: RwLock::new(State { effective: Policy::shipped(), applied: None }),
            auth_status: Mutex::new(HashMap::new()),
            identity: Mutex::new(HashMap::new()),
        };
        store.recompute(None);
        if let Some(doc) = store.cache.as_ref().and_then(|p| std::fs::read_to_string(p).ok()) {
            match serde_json::from_str::<Value>(&doc).map_err(|e| e.to_string()).and_then(|d| store.verify(&d)) {
                Ok(applied) => store.recompute(Some(applied)),
                Err(e) => eprintln!("nekkod: cached claude policy ignored: {e}"),
            }
        }
        store
    }

    fn recompute(&self, applied: Option<Applied>) {
        let base = Policy::shipped();
        let overridden = match &applied {
            // Verified before it got here; a failure keeps the shipped table.
            Some(a) => policy::apply_override(&base, &a.rows).unwrap_or(base),
            None => base,
        };
        let effective = match self.preview {
            Some(auth) => policy::preview(&overridden, auth),
            None => overridden,
        };
        let mut st = self.state.write().unwrap_or_else(|e| e.into_inner());
        st.effective = effective;
        st.applied = applied;
    }

    /// Check a signed document: key, signature, type, version and rows.
    fn verify(&self, doc: &Value) -> Result<Applied, String> {
        if nekko_native::release_key::is_placeholder(&self.key) {
            return Err("no Claude policy signing key is configured".into());
        }
        let b64 = base64::engine::general_purpose::STANDARD;
        let payload = doc.get("payload").and_then(Value::as_str).ok_or("missing payload")?;
        let signature = doc.get("signature").and_then(Value::as_str).ok_or("missing signature")?;
        let payload = b64.decode(payload).map_err(|_| "payload is not base64")?;
        let signature: [u8; 64] = b64
            .decode(signature)
            .map_err(|_| "signature is not base64")?
            .try_into()
            .map_err(|_| "signature is not 64 bytes")?;
        let key = VerifyingKey::from_bytes(&self.key).map_err(|_| "the signing key is invalid")?;
        key.verify_strict(&payload, &Signature::from_bytes(&signature)).map_err(|_| "bad signature")?;
        let body: Value = serde_json::from_slice(&payload).map_err(|_| "payload is not JSON")?;
        if body.get("type").and_then(Value::as_str) != Some(DOC_TYPE) {
            return Err("not a claudePolicy document".into());
        }
        if body.get("version").and_then(Value::as_u64) != Some(DOC_VERSION) {
            return Err("unsupported claudePolicy version".into());
        }
        let serial = body.get("serial").and_then(Value::as_u64).ok_or("missing serial")?;
        let rows = body.get("rows").cloned().ok_or("missing rows")?;
        policy::apply_override(&Policy::shipped(), &rows)?;
        let issued_at = body.get("issuedAt").and_then(Value::as_str).unwrap_or_default().to_string();
        Ok(Applied { serial, issued_at, rows })
    }

    /// Verify and apply a signed `claudePolicy` document, and keep it for the
    /// next start. Refuses one whose serial is not above the applied one's.
    pub fn apply_signed(&self, doc: &Value) -> Result<(), String> {
        let applied = self.verify(doc)?;
        let current = self.state.read().unwrap_or_else(|e| e.into_inner()).applied.clone();
        if let Some(cur) = current {
            if applied.serial == cur.serial && applied.rows == cur.rows {
                return Ok(());
            }
            if applied.serial <= cur.serial {
                return Err(format!("serial {} is not newer than the applied {}", applied.serial, cur.serial));
            }
        }
        if let Some(path) = &self.cache {
            let text = serde_json::to_string(doc).map_err(|e| e.to_string())?;
            std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))?;
        }
        self.recompute(Some(applied));
        Ok(())
    }

    /// Whether the user turned on [`USER_APPROVAL_SETTING`].
    pub fn user_approved(&self) -> bool {
        self.settings.as_ref().is_some_and(|s| s.shared().get(USER_APPROVAL_SETTING) == Some(&Value::Bool(true)))
    }

    /// The effective table, with the user's own approval applied.
    pub fn policy(&self) -> Policy {
        let effective = self.state.read().unwrap_or_else(|e| e.into_inner()).effective.clone();
        if self.user_approved() { policy::preview(&effective, ClaudeAuth::Subscription) } else { effective }
    }

    /// `claude:policy`: the effective table, where it came from, and every
    /// reason's copy, so the renderer shows exactly what is enforced.
    pub fn status(&self) -> Value {
        let applied = self.state.read().unwrap_or_else(|e| e.into_inner()).applied.clone();
        json!({
            "policy": self.policy(),
            "override": applied.map(|a| json!({ "serial": a.serial, "issuedAt": a.issued_at })),
            "preview": self.preview.map(ClaudeAuth::as_str),
            "userApproved": self.user_approved(),
        })
    }

    /// Record a harness provider's `claude auth status --json`; its
    /// `authMethod` picks the row its next turns get. The harness calls this
    /// before each session launch and when the app regains focus.
    pub fn note_auth_status(&self, provider_id: &str, status: Value) {
        self.auth_status.lock().unwrap_or_else(|e| e.into_inner()).insert(provider_id.to_string(), status);
    }

    /// Record who a harness provider is signed in as.
    fn note_identity(&self, provider_id: &str, identity: AccountIdentity, profile: Option<String>) {
        self.identity
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(provider_id.to_string(), CheckedIdentity { identity, profile, at: std::time::Instant::now() });
    }

    /// Match saved snapshots to the verified login and organization, not just
    /// the email (which a personal plan and a Team seat can share).
    pub fn usage_account(&self, provider: &Value) -> Option<String> {
        use sha2::{Digest, Sha256};
        if self.auth_for(provider) != Some(ClaudeAuth::Subscription) {
            return None;
        }
        let ids = self.identity.lock().unwrap_or_else(|e| e.into_inner());
        let checked = ids.get(&key_of(provider))?;
        if !checked.identity.signed_in || checked.profile.as_deref() != crate::harness::provider_account(provider) {
            return None;
        }
        let org = checked.identity.org_id.as_deref().filter(|org| !org.is_empty())?;
        let email = checked.identity.email.as_deref().filter(|email| !email.is_empty())?;
        let key = json!([checked.profile, org, email.to_lowercase(), checked.identity.is_organization()]);
        Some(format!("{:x}", Sha256::digest(key.to_string().as_bytes())))
    }

    /// The provider's `account` view and how old the read is; `None` before
    /// any read.
    pub fn account_view(&self, provider_id: &str) -> Option<(Value, std::time::Duration)> {
        let ids = self.identity.lock().unwrap_or_else(|e| e.into_inner());
        ids.get(provider_id).map(|checked| (checked.identity.view(), checked.at.elapsed()))
    }

    /// Whether a status has been recorded for `provider_id`.
    pub fn has_auth_status(&self, provider_id: &str) -> bool {
        self.auth_status.lock().unwrap_or_else(|e| e.into_inner()).contains_key(provider_id)
    }

    /// How the Claude behind `provider` is paid for; `None` for a non-Claude provider.
    pub fn auth_for(&self, provider: &Value) -> Option<ClaudeAuth> {
        let statuses = self.auth_status.lock().unwrap_or_else(|e| e.into_inner());
        policy::auth_for(provider, statuses.get(&key_of(provider)))
    }

    /// Whether `provider` may use `cap`. A non-Claude provider always may.
    pub fn gate(&self, provider: &Value, cap: Capability) -> Result<(), Refusal> {
        let Some(auth) = self.auth_for(provider) else { return Ok(()) };
        let kind = provider.get("kind").and_then(Value::as_str).unwrap_or_default();
        let row = policy::capability(&self.policy(), auth, cap, Engine::for_kind(kind));
        if row.enabled() {
            return Ok(());
        }
        let reason = row.reason.unwrap_or_else(|| cap.awaiting_reason());
        Err(Refusal { capability: cap, reason, message: reason.reason().text })
    }

    /// The admission gate for a turn nobody is watching start (a scheduled
    /// task, a workflow or goal step, an agent watch, auto-continue: their
    /// `chat:send` carries `unattended: true`). Refuses a Claude Code harness
    /// turn when `unattended_runs` is off for its auth. Nekko-engine Claude
    /// providers are not gated here: on an API key or cloud the row is
    /// enabled, and a Claude plan sign-in left by an older build is refused
    /// outright by the Anthropic provider (`CLAUDE_PLAN_REMOVED`, H6).
    pub fn gate_turn(&self, provider: &Value, opts: &Value) -> Result<(), Refusal> {
        let kind = provider.get("kind").and_then(Value::as_str).unwrap_or_default();
        if kind != policy::CLAUDE_CODE_KIND || !is_unattended(opts) {
            return Ok(());
        }
        self.gate(provider, Capability::UnattendedRuns)
    }

    /// Plan usage for a Claude provider's limits UI: `observed` is what its
    /// Claude Code last printed in its own documented stream output
    /// (`rate_limit_event`, `/usage`), never a plan endpoint or a credential.
    /// Shown only when `usage_limits` allows it for the auth; the preview shows
    /// example data.
    pub fn plan_usage(&self, provider: &Value, observed: Option<Value>) -> PlanUsage {
        if let Err(r) = self.gate(provider, Capability::UsageLimits) {
            return PlanUsage::Unavailable(r.message);
        }
        if self.preview.is_some() && self.auth_for(provider) == self.preview {
            return PlanUsage::Example;
        }
        match observed {
            Some(limits) => PlanUsage::Observed(limits),
            None => PlanUsage::Unavailable(NOT_REPORTED_YET),
        }
    }
}

/// Where a provider's auth status and identity are kept: its id, and its
/// Claude Code account when it names one (the login the status describes).
pub fn status_key(provider_id: &str, account: Option<&str>) -> String {
    match account.filter(|a| !a.is_empty()) {
        Some(account) => format!("{provider_id}\u{1f}{account}"),
        None => provider_id.to_string(),
    }
}

/// [`status_key`] for a saved provider.
pub fn key_of(provider: &Value) -> String {
    status_key(
        provider.get("id").and_then(Value::as_str).unwrap_or_default(),
        crate::harness::provider_account(provider),
    )
}

/// `claude:codeStatus(providerId?, account?)`: whether the user's own Claude
/// Code is installed and how it is signed in, for the Claude Agent setup
/// states. It runs `claude --version` and `claude auth status`, never reads
/// Claude Code's credentials, and records the status for `providerId` so the
/// policy rows its turns get match what the user sees. The Claude Code
/// account is the saved provider's, or `account` before one is saved (the
/// setup panel); neither means the default login.
pub async fn code_status_route(ctx: &crate::routes::Ctx, args: &[Value]) -> Result<Value, String> {
    let provider_id = args.first().and_then(Value::as_str).filter(|id| !id.is_empty());
    let saved = match provider_id {
        Some(id) => provider(ctx, None, id).await.ok(),
        None => None,
    };
    let account = args.get(1).and_then(Value::as_str).filter(|a| !a.is_empty());
    read_status(ctx, provider_id, saved.as_ref(), account).await
}

/// `claude:codeStatus` for `provider_id` (`saved`, the provider as its
/// profile saved it, when there is one; else `account`, before it is saved).
async fn read_status(
    ctx: &crate::routes::Ctx,
    provider_id: Option<&str>,
    saved: Option<&Value>,
    account: Option<&str>,
) -> Result<Value, String> {
    let account = match saved {
        Some(p) => crate::harness::provider_account(p).map(str::to_string),
        None => account.map(str::to_string),
    };
    let config_dir = nekko_harness::account_config_dir(account.as_deref())?;
    let bin = match nekko_harness::locate(None).await {
        Ok(bin) => bin,
        Err(message) => return Ok(json!({ "installed": false, "message": message })),
    };
    match nekko_harness::auth_status(&bin, config_dir.as_deref()).await {
        Ok(s) => {
            let status = json!({ "loggedIn": s.logged_in, "authMethod": s.auth_method, "apiProvider": s.api_provider });
            if let Some(id) = provider_id {
                let key = status_key(id, account.as_deref());
                ctx.claude_policy.note_auth_status(&key, status.clone());
                ctx.claude_policy.note_identity(&key, AccountIdentity::from_status(&s), account);
            }
            let auth = if s.logged_in { policy::auth_from_status(Some(&status)) } else { ClaudeAuth::Unknown };
            Ok(json!({
                "installed": true,
                "version": bin.version,
                "loggedIn": s.logged_in,
                "authMethod": s.auth_method,
                "apiProvider": s.api_provider,
                "auth": auth.as_str(),
                "email": s.email,
                "orgId": s.org_id,
                "orgName": s.org_name,
                "subscriptionType": s.subscription_type,
            }))
        }
        Err(message) => Ok(json!({ "installed": true, "version": bin.version, "loggedIn": false, "message": message })),
    }
}

/// Whether two `claude:codeStatus` answers are one plan login: the same email
/// in the same organization. When either did not name the organization, the
/// plan decides. The setup applies the same rule (`sameClaudeLogin`).
fn same_claude_login(a: &Value, b: &Value) -> bool {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let signed_in = |v: &Value| v.get("loggedIn") == Some(&Value::Bool(true));
    if !signed_in(a) || !signed_in(b) || text(a, "email").is_empty() || text(a, "email") != text(b, "email") {
        return false;
    }
    let (org_a, org_b) = (text(a, "orgId"), text(b, "orgId"));
    if org_a.is_empty() || org_b.is_empty() {
        return text(a, "subscriptionType") == text(b, "subscriptionType");
    }
    org_a == org_b
}

/// Refuse to save `new` when it is a Claude login `saved` already has: the
/// same Claude Code folder, or another folder signed in to the same account.
/// Every client saves through here, so none can connect one account twice. A
/// login that cannot be read is let through: it names nobody.
pub async fn refuse_second_copy(ctx: &crate::routes::Ctx, saved: &[Value], new: &Value) -> Result<(), String> {
    let is_login = |p: &Value| {
        p.get("kind").and_then(Value::as_str) == Some(policy::CLAUDE_CODE_KIND)
            && matches!(p.pointer("/claudeCode/authSource").and_then(Value::as_str), None | Some("" | "cli"))
    };
    if !is_login(new) || saved.iter().any(|p| p.get("id") == new.get("id")) {
        return Ok(());
    }
    let others: Vec<&Value> = saved.iter().filter(|p| is_login(p)).collect();
    if others.is_empty() {
        return Ok(());
    }
    let account = crate::harness::provider_account(new);
    let refused = "This Claude account is already connected.";
    if others.iter().any(|p| crate::harness::provider_account(p) == account) {
        return Err(refused.into());
    }
    let read = |p: &Value| {
        let account = crate::harness::provider_account(p).map(str::to_string);
        async move { read_status(ctx, None, None, account.as_deref()).await.unwrap_or_default() }
    };
    let (mine, theirs) = tokio::join!(read(new), futures_util::future::join_all(others.iter().map(|p| read(p))));
    if theirs.iter().any(|t| same_claude_login(&mine, t)) { Err(refused.into()) } else { Ok(()) }
}

/// Read Claude Code's auth status for a Claude Agent provider that has none
/// recorded yet, so its first turn gets the right rows rather than `unknown`.
/// `provider` is the chat's, as its profile saved it. Any failure leaves it
/// unrecorded, which fails closed.
pub async fn ensure_auth_status(ctx: &crate::routes::Ctx, provider: &Value) {
    let id = provider.get("id").and_then(Value::as_str).unwrap_or_default();
    if provider.get("kind").and_then(Value::as_str) != Some(policy::CLAUDE_CODE_KIND)
        || ctx.claude_policy.has_auth_status(&key_of(provider))
    {
        return;
    }
    let _ = read_status(ctx, Some(id), Some(provider), None).await;
}

/// Saved provider `id`: from chat `chat`'s profile, else the active one's.
async fn provider(ctx: &crate::routes::Ctx, chat: Option<&str>, id: &str) -> Result<Value, String> {
    let settings = crate::settings::of_chat_or_active(ctx, chat).await;
    settings
        .get("providers")
        .and_then(Value::as_array)
        .and_then(|ps| ps.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id)).cloned())
        .ok_or_else(|| "Provider not found.".into())
}

/// `claude:capability(providerId, capability, sessionId?)`: the row a
/// provider gets, with its reason's id and line, for a greyed control and its
/// "Why?" link. `{ claude: false }` for a provider that is not Claude. The
/// provider is the chat `sessionId`'s profile's when given, else the active
/// profile's; a turn passes the provider itself in place of the id.
pub async fn capability_route(ctx: &crate::routes::Ctx, args: &[Value]) -> Result<Value, String> {
    let cap = args.get(1).and_then(Value::as_str).and_then(Capability::parse).ok_or("unknown capability")?;
    let provider = match args.first() {
        Some(p @ Value::Object(_)) => p.clone(),
        other => {
            let id = other.and_then(Value::as_str).ok_or("claude:capability needs a provider id")?;
            provider(ctx, args.get(2).and_then(Value::as_str), id).await?
        }
    };
    let store = &ctx.claude_policy;
    let Some(auth) = store.auth_for(&provider) else { return Ok(json!({ "claude": false })) };
    let kind = provider.get("kind").and_then(Value::as_str).unwrap_or_default();
    let row = policy::capability(&store.policy(), auth, cap, Engine::for_kind(kind));
    Ok(json!({
        "claude": true,
        "auth": auth.as_str(),
        "state": row.state,
        "reason": row.reason,
        "message": row.reason_text(),
    }))
}

/// `claude:planUsage(providerId)`: `{ source: "claude-code", limits }` where
/// the policy allows it, `{ source: "none", message }` otherwise, or in the
/// dev-only preview `{ source: "example", label: "Example data" }` (the UI
/// renders `claudePlanUsageExample()`).
pub async fn plan_usage_route(ctx: &crate::routes::Ctx, args: &[Value]) -> Result<Value, String> {
    let id = args.first().and_then(Value::as_str).ok_or("claude:planUsage needs a provider id")?;
    let provider = provider(ctx, None, id).await?;
    Ok(match plan_usage_status(ctx, &provider, id).await {
        PlanUsage::Unavailable(message) => json!({ "source": "none", "message": message }),
        PlanUsage::Example => json!({ "source": "example", "label": "Example data" }),
        PlanUsage::Observed(limits) => json!({ "source": "claude-code", "limits": limits }),
    })
}

/// The Claude Agent provider a limits read names (`claude-code:<id>`, see
/// `limitsKeyFor`), for `limits:get` and `limits:poll` only.
pub fn limits_key_provider<'a>(channel: &str, args: &'a [Value]) -> Option<&'a str> {
    if !matches!(channel, "limits:get" | "limits:poll") {
        return None;
    }
    args.first()?.as_str()?.strip_prefix("claude-code:")
}

/// `limits:get` for a Claude Agent: the plan usage its own Claude Code
/// printed, where `usage_limits` allows it; `null` otherwise (nothing yet,
/// an unread sign-in, or the dev preview, whose example the UI renders itself).
pub async fn plan_usage_limits(ctx: &crate::routes::Ctx, id: &str) -> Result<Value, String> {
    let Ok(provider) = provider(ctx, None, id).await else { return Ok(Value::Null) };
    Ok(match plan_usage_status(ctx, &provider, id).await {
        PlanUsage::Observed(limits) => limits,
        PlanUsage::Unavailable(_) | PlanUsage::Example => Value::Null,
    })
}

async fn plan_usage_status(ctx: &crate::routes::Ctx, provider: &Value, id: &str) -> PlanUsage {
    if ctx.turns.harness.has_saved_plan_usage(id) {
        ensure_auth_status(ctx, provider).await;
    }
    let account = ctx.claude_policy.usage_account(provider);
    ctx.claude_policy.plan_usage(provider, ctx.turns.harness.plan_usage(id, account.as_deref()))
}

/// Whether a `chat:send` was started by automation rather than a person.
pub fn is_unattended(opts: &Value) -> bool {
    opts.get("unattended").and_then(Value::as_bool) == Some(true)
}

/// Mark a `chat:send` as unattended.
pub fn mark_unattended(mut opts: Value) -> Value {
    if let Some(o) = opts.as_object_mut() {
        o.insert("unattended".into(), Value::Bool(true));
    }
    opts
}

/// `NEKKO_CLAUDE_POLICY_PREVIEW`, in a `dev-tools` build of an unpackaged app only.
#[cfg(any(test, feature = "dev-tools"))]
fn preview_from_env(is_packaged: bool) -> Option<ClaudeAuth> {
    if is_packaged {
        return None;
    }
    let value = std::env::var("NEKKO_CLAUDE_POLICY_PREVIEW").ok()?;
    let auth = ClaudeAuth::parse(value.trim()).filter(|a| *a == ClaudeAuth::Subscription);
    if auth.is_some() {
        eprintln!("nekkod: Claude policy preview on: subscription rows render as enabled (dev build only)");
    }
    auth
}

#[cfg(not(any(test, feature = "dev-tools")))]
fn preview_from_env(_is_packaged: bool) -> Option<ClaudeAuth> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(json: &str) -> nekko_harness::AuthStatus {
        nekko_harness::parse_auth_status(json, true).unwrap()
    }

    #[test]
    fn one_email_with_a_personal_plan_and_an_organization_seat_is_two_accounts() {
        let personal = AccountIdentity::from_status(&status(
            r#"{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com","orgId":"o1","orgName":"me@example.com's Organization","subscriptionType":"max"}"#,
        ));
        let seat = AccountIdentity::from_status(&status(
            r#"{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com","orgId":"o2","orgName":"Nekko Labs","subscriptionType":"team"}"#,
        ));
        assert_eq!(
            personal.view(),
            json!({ "signedIn": true, "email": "me@example.com", "scope": "personal", "name": "Personal", "plan": "max", "orgId": "o1" })
        );
        assert_eq!(
            seat.view(),
            json!({ "signedIn": true, "email": "me@example.com", "scope": "organization", "name": "Nekko Labs", "plan": "team", "orgId": "o2" })
        );
    }

    #[test]
    fn one_login_is_one_email_in_one_organization() {
        let login = |email: &str, org: Value, plan: &str| json!({ "loggedIn": true, "email": email, "orgId": org, "subscriptionType": plan });
        let me = login("me@example.com", json!("o1"), "max");
        assert!(same_claude_login(&me, &login("ME@example.com", json!("o1"), "max")));
        assert!(!same_claude_login(&me, &login("me@example.com", json!("o2"), "team")));
        assert!(!same_claude_login(&me, &login("you@example.com", json!("o1"), "max")));
        // An organization neither read named: the plan decides.
        assert!(same_claude_login(&me, &login("me@example.com", Value::Null, "max")));
        assert!(!same_claude_login(&me, &login("me@example.com", Value::Null, "team")));
        // Signed out, or an API key: nobody to compare.
        assert!(!same_claude_login(&json!({ "loggedIn": false }), &json!({ "loggedIn": false })));
        assert!(!same_claude_login(&json!({ "loggedIn": true }), &json!({ "loggedIn": true })));
    }

    #[test]
    fn an_unknown_plan_falls_back_to_the_organization_name() {
        let org = AccountIdentity {
            signed_in: true,
            email: Some("a@b".into()),
            org_name: Some("Acme".into()),
            ..Default::default()
        };
        assert!(org.is_organization());
        let own = AccountIdentity { org_name: Some("a@b's Organization".into()), ..org.clone() };
        assert!(!own.is_organization());
        let enterprise = AccountIdentity { plan: Some("enterprise".into()), ..own };
        assert!(enterprise.is_organization());
    }

    #[test]
    fn signed_out_and_api_key_logins_name_no_one() {
        let out = AccountIdentity::from_status(
            &nekko_harness::parse_auth_status(r#"{"loggedIn":false,"authMethod":"none","email":"stale@x"}"#, false)
                .unwrap(),
        );
        assert_eq!(out.view(), json!({ "signedIn": false }));
        let key = AccountIdentity::from_status(&status(r#"{"loggedIn":true,"authMethod":"api_key"}"#));
        assert_eq!(key.view(), json!({ "signedIn": true }));
    }

    #[test]
    fn the_store_keeps_each_providers_identity() {
        let store = ClaudePolicyStore::with_key([7; 32], None, None);
        assert!(store.account_view("p").is_none());
        store.note_identity(
            "p",
            AccountIdentity {
                signed_in: true,
                email: Some("me@x".into()),
                plan: Some("pro".into()),
                ..Default::default()
            },
            None,
        );
        let (view, age) = store.account_view("p").unwrap();
        assert_eq!(view["scope"], "personal");
        assert!(age.as_secs() < 5);
    }
    use ed25519_dalek::{Signer, SigningKey};

    const SEED: [u8; 32] = [7; 32];

    fn key() -> [u8; 32] {
        SigningKey::from_bytes(&SEED).verifying_key().to_bytes()
    }

    fn sign_with(seed: [u8; 32], body: &Value) -> Value {
        let b64 = base64::engine::general_purpose::STANDARD;
        let payload = serde_json::to_vec(body).unwrap();
        let sig = SigningKey::from_bytes(&seed).sign(&payload);
        json!({ "payload": b64.encode(&payload), "signature": b64.encode(sig.to_bytes()) })
    }

    fn signed(serial: u64, rows: Value) -> Value {
        sign_with(
            SEED,
            &json!({ "type": DOC_TYPE, "version": 1, "serial": serial, "issuedAt": "2026-11-01T00:00:00Z", "rows": rows }),
        )
    }

    fn harness(source: Option<&str>) -> Value {
        match source {
            Some(s) => json!({ "id": "cc", "kind": "claude-code", "claudeCode": { "authSource": s } }),
            None => json!({ "id": "cc", "kind": "claude-code" }),
        }
    }

    const ALL_GATED: [Capability; 3] = [Capability::UnattendedRuns, Capability::NekkoTools, Capability::UsageLimits];

    fn store(preview: Option<ClaudeAuth>) -> ClaudePolicyStore {
        ClaudePolicyStore::with_key(key(), None, preview)
    }

    fn on_plan(s: &ClaudePolicyStore) -> Value {
        s.note_auth_status("cc", json!({ "loggedIn": true, "authMethod": "claude.ai" }));
        harness(Some("cli"))
    }

    #[test]
    fn every_gate_is_off_for_a_plan_and_on_for_an_api_key() {
        let s = store(None);
        let plan = on_plan(&s);
        for cap in ALL_GATED.into_iter().filter(|c| *c != Capability::UsageLimits) {
            let refusal = s.gate(&plan, cap).unwrap_err();
            assert_eq!(refusal.message, cap.awaiting_reason().reason().text);
            assert!(s.gate(&harness(Some("nekko-anthropic-key")), cap).is_ok());
            assert!(s.gate(&harness(Some("vertex")), cap).is_ok());
        }
        assert!(s.gate(&plan, Capability::NekkoTools).is_err());
        // The context note is Claude Code's own --append-system-prompt: on for a plan.
        assert!(s.gate(&plan, Capability::ContextNote).is_ok());
        // Plan usage is on for a plan: what its own Claude Code printed, once it has.
        assert_eq!(s.plan_usage(&plan, None), PlanUsage::Unavailable(NOT_REPORTED_YET));
        let seen = json!({ "windows": [] });
        assert_eq!(s.plan_usage(&plan, Some(seen.clone())), PlanUsage::Observed(seen.clone()));
        // An unread sign-in fails closed.
        let unread = json!({ "id": "unread", "kind": "claude-code" });
        assert_eq!(
            s.plan_usage(&unread, Some(seen.clone())),
            PlanUsage::Unavailable("Check your plan's usage in Claude Code.")
        );
        assert_eq!(s.plan_usage(&harness(Some("vertex")), Some(seen.clone())), PlanUsage::Observed(seen));
        // Interactive chat and the phone stay on.
        assert!(s.gate(&plan, Capability::InteractiveChat).is_ok());
        assert!(s.gate(&plan, Capability::PhoneRemote).is_ok());
    }

    #[test]
    fn the_users_own_approval_turns_the_plan_rows_on_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("nekkod-claude-approval-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let settings = Arc::new(nekko_settings::SettingsStore::new(&dir));
        let s = store(None).with_settings(Some(settings.clone()));
        let plan = on_plan(&s);
        // Off by default, and anything but `true` stays off.
        settings.update(&json!({ USER_APPROVAL_SETTING: "true" })).unwrap();
        assert!(!s.user_approved());
        assert!(s.gate_turn(&plan, &json!({ "unattended": true })).is_err());

        settings.update(&json!({ USER_APPROVAL_SETTING: true })).unwrap();
        assert!(s.user_approved());
        assert_eq!(s.status()["userApproved"], true);
        for cap in ALL_GATED {
            assert!(s.gate(&plan, cap).is_ok(), "{cap:?}");
        }
        assert!(s.gate_turn(&plan, &json!({ "unattended": true })).is_ok());
        // Real usage, never the dev preview's example.
        let seen = json!({ "windows": [] });
        assert_eq!(s.plan_usage(&plan, Some(seen.clone())), PlanUsage::Observed(seen));
        // Unsupported rows and an unread sign-in stay off.
        assert!(s.gate(&plan, Capability::CostEstimate).is_err());
        assert!(s.gate(&plan, Capability::ModelRouting).is_err());
        let unread = json!({ "id": "other", "kind": "claude-code" });
        assert!(s.gate(&unread, Capability::UnattendedRuns).is_err());

        settings.update(&json!({ USER_APPROVAL_SETTING: false })).unwrap();
        assert!(s.gate_turn(&plan, &json!({ "unattended": true })).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_status_is_kept_per_login_so_two_profiles_providers_with_one_id_never_share_it() {
        let s = store(None);
        let home = json!({ "id": "cc", "kind": "claude-code", "claudeCode": { "account": "home" } });
        let work = json!({ "id": "cc", "kind": "claude-code", "claudeCode": { "account": "work" } });
        s.note_auth_status(&key_of(&home), json!({ "loggedIn": true, "authMethod": "claude.ai" }));
        assert!(s.has_auth_status(&key_of(&home)));
        assert!(!s.has_auth_status(&key_of(&work)), "another login's status is not this one's");
        assert_eq!(s.auth_for(&work), s.auth_for(&json!({ "id": "unread", "kind": "claude-code" })));
        assert_ne!(s.auth_for(&home), s.auth_for(&work));
        let identity = AccountIdentity {
            signed_in: true,
            email: Some("me@example.com".into()),
            org_id: Some("personal".into()),
            ..Default::default()
        };
        s.note_identity(&key_of(&home), identity, Some("home".into()));
        assert!(s.usage_account(&home).is_some(), "the matching login can recover its usage");
        assert!(s.usage_account(&work).is_none(), "another login cannot recover that usage");
        assert_eq!(key_of(&harness(None)), "cc", "a provider on the default login keeps its id as the key");
    }

    #[test]
    fn every_gate_turns_on_with_a_signed_override() {
        let s = store(None);
        let plan = on_plan(&s);
        let rows = json!({ "subscription": {
            "unattended_runs": "enabled", "nekko_tools": "enabled", "context_note": "enabled", "usage_limits": "enabled"
        } });
        s.apply_signed(&signed(1, rows)).unwrap();
        for cap in ALL_GATED {
            assert!(s.gate(&plan, cap).is_ok(), "{cap:?}");
        }
        assert!(s.gate_turn(&plan, &json!({ "unattended": true })).is_ok());
        // Usage is allowed: Claude Code's own report shows once it has printed one.
        assert_eq!(s.plan_usage(&plan, None), PlanUsage::Unavailable(NOT_REPORTED_YET));
        let seen = json!({ "windows": [{ "id": "session", "usedPercent": 42 }] });
        assert_eq!(s.plan_usage(&plan, Some(seen.clone())), PlanUsage::Observed(seen));
        assert_eq!(s.status()["override"], json!({ "serial": 1, "issuedAt": "2026-11-01T00:00:00Z" }));
        // And off again with a newer one.
        s.apply_signed(&signed(2, json!({ "subscription": { "nekko_tools": "awaiting_approval" } }))).unwrap();
        assert!(s.gate(&plan, Capability::NekkoTools).is_err());
        assert!(s.gate(&plan, Capability::UnattendedRuns).is_err(), "a new document replaces the old one whole");
    }

    #[test]
    fn unattended_harness_turns_are_refused_on_a_plan() {
        let s = store(None);
        let plan = on_plan(&s);
        let refusal = s.gate_turn(&plan, &mark_unattended(json!({ "sessionId": "x" }))).unwrap_err();
        assert_eq!(refusal.message, "Scheduled runs need Claude with an API key.");
        // A person's own message is never gated, nor a Nekko-engine provider.
        assert!(s.gate_turn(&plan, &json!({ "sessionId": "x" })).is_ok());
        assert!(s.gate_turn(&json!({ "id": "a", "kind": "anthropic" }), &json!({ "unattended": true })).is_ok());
        assert!(s.gate_turn(&json!({ "id": "o", "kind": "openai" }), &json!({ "unattended": true })).is_ok());
        // An API key in Claude Code runs unattended.
        assert!(s.gate_turn(&harness(Some("nekko-anthropic-key")), &json!({ "unattended": true })).is_ok());
    }

    #[test]
    fn unknown_auth_fails_closed() {
        let s = store(None);
        // No status recorded yet.
        assert!(s.gate_turn(&harness(Some("cli")), &json!({ "unattended": true })).is_err());
        s.note_auth_status("cc", json!({ "loggedIn": false, "authMethod": "none" }));
        assert!(s.gate(&harness(None), Capability::NekkoTools).is_err());
        s.note_auth_status("cc", json!({ "loggedIn": true, "authMethod": "api_key" }));
        assert!(s.gate(&harness(None), Capability::NekkoTools).is_ok());
    }

    #[test]
    fn refuses_bad_documents() {
        let s = store(None);
        let rows = json!({ "subscription": { "unattended_runs": "enabled" } });
        let mut tampered = signed(1, rows.clone());
        let other = signed(1, json!({ "subscription": { "nekko_tools": "enabled" } }));
        tampered["payload"] = other["payload"].clone();
        let foreign = sign_with([9; 32], &json!({ "type": DOC_TYPE, "version": 1, "serial": 1, "rows": rows }));
        let wrong_type = sign_with(SEED, &json!({ "type": "other", "version": 1, "serial": 1, "rows": rows }));
        let unsupported = signed(1, json!({ "subscription": { "model_routing": "enabled" } }));
        for doc in [tampered, foreign, wrong_type, unsupported, json!({}), json!({ "payload": "!!", "signature": "" })]
        {
            assert!(s.apply_signed(&doc).is_err(), "{doc}");
        }
        assert!(s.status()["override"].is_null());
        // No rollback to an older serial.
        s.apply_signed(&signed(5, rows.clone())).unwrap();
        assert!(s.apply_signed(&signed(4, json!({}))).is_err());
        assert!(s.apply_signed(&signed(5, rows)).is_ok(), "the same document again is a no-op");
    }

    #[test]
    fn the_placeholder_key_refuses_every_override() {
        let s = ClaudePolicyStore::with_key(RELEASE_POLICY_KEY, None, None);
        let err = s.apply_signed(&signed(1, json!({ "subscription": { "unattended_runs": "enabled" } }))).unwrap_err();
        assert!(err.contains("no Claude policy signing key"));
    }

    #[test]
    fn an_applied_override_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("nekkod-claude-policy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FEED_FILE);
        let s = ClaudePolicyStore::with_key(key(), Some(path.clone()), None);
        s.apply_signed(&signed(3, json!({ "subscription": { "nekko_tools": "enabled" } }))).unwrap();
        let again = ClaudePolicyStore::with_key(key(), Some(path.clone()), None);
        assert!(again.policy().row(ClaudeAuth::Subscription, Capability::NekkoTools).enabled());
        // A cache file someone edited by hand does not verify, so it is ignored.
        std::fs::write(&path, r#"{"payload":"e30=","signature":"AAAA"}"#).unwrap();
        let tampered = ClaudePolicyStore::with_key(key(), Some(path), None);
        assert!(!tampered.policy().row(ClaudeAuth::Subscription, Capability::NekkoTools).enabled());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn preview_turns_the_plan_rows_on_with_example_usage() {
        let s = store(Some(ClaudeAuth::Subscription));
        let plan = on_plan(&s);
        for cap in ALL_GATED {
            assert!(s.gate(&plan, cap).is_ok(), "{cap:?}");
        }
        assert_eq!(s.plan_usage(&plan, Some(json!({ "windows": [] }))), PlanUsage::Example);
        assert_eq!(s.status()["preview"], json!("subscription"));
        // Structural limits stay.
        assert!(s.gate(&plan, Capability::ModelRouting).is_err());
    }

    #[test]
    fn preview_never_runs_in_a_packaged_app() {
        // The env var is read in this (test) build, but a packaged app ignores it.
        assert_eq!(preview_from_env(true), None);
    }
}
