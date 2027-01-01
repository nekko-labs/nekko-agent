//! The secure run card's runs (spec/chat/secure-run-card.md): the person fills
//! in an agent's `secure-run` block and clicks Run, and the program runs here.
//! The block's rules and the run itself are `nekko_tools::secure_run`.
//!
//! The card names its block by chat, message and text. The engine looks that
//! text up in the saved message and runs what it reads there, so a card can
//! only ever run a block the agent wrote, exactly as the card showed it.
//!
//! Values live in this process's memory: from Run until the command works, the
//! person skips or stops it, the chat is deleted, or [`KEEP`] passes after a
//! failure. They are in no event, log, audit entry, chat file or model request.

use crate::hypergate::Vault;
use crate::routes::Ctx;
use base64::Engine as _;
use nekko_tools::Cancel;
use nekko_tools::secure_run::{self as block, Card, Given, Kind};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

pub const CHANNELS: &[&str] = &[
    "chat:secureRunCard",
    "chat:secureRunState",
    "chat:secureRun",
    "chat:secureRunEnd",
    "chat:secureRunKey",
    "chat:secureRunTrash",
];

/// How long values are kept after a failure, so the person can try again.
const KEEP: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Status {
    #[default]
    Open,
    Running,
    Worked,
    Failed,
    Stopped,
    Skipped,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Running => "running",
            Self::Worked => "worked",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
            Self::Skipped => "skipped",
        }
    }

    /// The card is spent: nothing runs from it again.
    fn over(self) -> bool {
        matches!(self, Self::Worked | Self::Stopped | Self::Skipped)
    }
}

#[derive(Default)]
struct Run {
    status: Status,
    /// Counts runs, so a late timer or a forgotten run changes nothing newer.
    attempt: u64,
    given: HashMap<String, Given>,
    started_at: u64,
    ended_at: Option<u64>,
    exit_code: Option<i32>,
    output: String,
    cancel: Cancel,
    /// The outcome has been handed to one window to send.
    told: bool,
    /// Values the person asked to keep are on their way to Hypergate.
    saving: bool,
    /// What became of them: `{ label, error? }`.
    saved: Vec<Value>,
    /// The key files a run that worked used, offered for the Trash.
    files: Vec<KeyFile>,
}

/// A file the person chose, remembered by what was in it: only that same file
/// may go to the Trash.
#[derive(Clone)]
struct KeyFile {
    field: String,
    path: PathBuf,
    sha256: [u8; 32],
    /// `None` until **Move to Trash**, then how it went.
    trashed: Option<Result<(), String>>,
}

impl KeyFile {
    fn move_to_trash(&self) -> Result<(), String> {
        let meta = std::fs::symlink_metadata(&self.path).map_err(|_| "It isn't there any more.")?;
        if !meta.is_file() {
            return Err("It isn't a plain file, so it was left where it is.".into());
        }
        // The length first: a file that grew is not worth reading.
        let same = meta.len() <= block::MAX_VALUE as u64
            && std::fs::read(&self.path)
                .map_err(|_| "Nekko can't read that folder.")
                .map(|b| <[u8; 32]>::from(Sha256::digest(b)) == self.sha256)?;
        if !same {
            return Err("It has changed since the run, so it was left where it is.".into());
        }
        // Tests never touch the real Trash.
        if cfg!(debug_assertions)
            && let Some(dir) = std::env::var_os("NEKKO_TRASH_DIR")
        {
            let to = Path::new(&dir).join(self.path.file_name().unwrap_or_default());
            return std::fs::rename(&self.path, to).map_err(|e| e.to_string());
        }
        nekko_native::trash::move_to_trash(&self.path)
    }
}

/// A card: its chat, message and block text.
type Key = (String, String, String);

#[derive(Default)]
pub struct SecureRuns {
    runs: Mutex<HashMap<Key, Run>>,
}

impl SecureRuns {
    fn lock(&self) -> MutexGuard<'_, HashMap<Key, Run>> {
        self.runs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A deleted chat's runs stop, and its values go with it.
    pub fn forget(&self, chat: &str) {
        self.lock().retain(|(c, _, _), run| {
            if c == chat {
                run.cancel.cancel();
            }
            c != chat
        });
    }

    fn state(&self, key: &Key) -> Value {
        let runs = self.lock();
        let Some(r) = runs.get(key) else { return json!({ "status": "open" }) };
        let kept: serde_json::Map<String, Value> = r
            .given
            .iter()
            .map(|(n, g)| (n.clone(), json!({ "fileName": g.file_name, "bytes": g.bytes.len() })))
            .collect();
        json!({
            "status": r.status.name(),
            "startedAt": r.started_at,
            "endedAt": r.ended_at,
            "exitCode": r.exit_code,
            "output": r.output,
            "kept": kept,
            "saving": r.saving,
            "saved": r.saved,
            "files": r.files.iter().map(|f| json!({
                "field": f.field,
                "fileName": f.path.file_name().map(|n| n.to_string_lossy()),
                "trashed": matches!(f.trashed, Some(Ok(()))),
                "error": f.trashed.as_ref().and_then(|t| t.as_ref().err()),
            })).collect::<Vec<_>>(),
        })
    }

    /// The key file of `field`, unless it is in the Trash already.
    fn file(&self, key: &Key, field: &str) -> Option<KeyFile> {
        let runs = self.lock();
        let f = runs.get(key)?.files.iter().find(|f| f.field == field)?;
        (!matches!(f.trashed, Some(Ok(())))).then(|| f.clone())
    }

    fn set_trashed(&self, key: &Key, field: &str, done: Result<(), String>) {
        let mut runs = self.lock();
        if let Some(f) = runs.get_mut(key).and_then(|r| r.files.iter_mut().find(|f| f.field == field)) {
            f.trashed = Some(done);
        }
    }

    fn set_saved(&self, key: &Key, attempt: u64, saved: Vec<Value>) {
        if let Some(r) = self.lock().get_mut(key).filter(|r| r.attempt == attempt) {
            (r.saving, r.saved) = (false, saved);
        }
    }

    /// Take a card to run, with `new` values over the kept ones.
    fn start(
        &self,
        key: &Key,
        card: &Card,
        new: HashMap<String, Given>,
    ) -> Result<(u64, HashMap<String, Given>, Cancel), String> {
        let mut runs = self.lock();
        let r = runs.entry(key.clone()).or_default();
        if r.status == Status::Running {
            return Err("It is already running.".into());
        }
        if r.status.over() {
            return Err("This form is finished. The agent has to write a new one.".into());
        }
        r.given.extend(new);
        r.given.retain(|n, _| card.fields.iter().any(|f| f.name == *n));
        let given = r.given.clone();
        *r = Run {
            status: Status::Running,
            attempt: r.attempt + 1,
            given: std::mem::take(&mut r.given),
            started_at: nekko_js::now_ms(),
            ..Run::default()
        };
        Ok((r.attempt, given, r.cancel.clone()))
    }

    /// Settle attempt `attempt`. False when the card was forgotten meanwhile.
    fn finish(&self, key: &Key, attempt: u64, outcome: block::Outcome, saving: bool) -> bool {
        let mut runs = self.lock();
        let Some(r) = runs.get_mut(key).filter(|r| r.attempt == attempt) else { return false };
        r.status = match (outcome.stopped, outcome.ok) {
            (true, _) => Status::Stopped,
            (_, true) => Status::Worked,
            _ => Status::Failed,
        };
        r.ended_at = Some(nekko_js::now_ms());
        r.exit_code = outcome.exit_code;
        r.output = outcome.output;
        r.saving = saving;
        if r.status == Status::Worked {
            let files = r.given.iter().filter_map(|(n, g)| {
                Some(KeyFile {
                    field: n.clone(),
                    path: g.path.clone()?,
                    sha256: Sha256::digest(&g.bytes).into(),
                    trashed: None,
                })
            });
            r.files = files.collect();
            r.files.sort_by(|a, b| a.path.cmp(&b.path));
            // One file can fill two fields.
            r.files.dedup_by(|a, b| a.path == b.path);
        }
        if r.status.over() {
            r.given.clear();
        }
        true
    }

    /// A run that never started: open again, with what was entered kept.
    fn reopen(&self, key: &Key, attempt: u64) {
        if let Some(r) = self.lock().get_mut(key).filter(|r| r.attempt == attempt) {
            r.status = Status::Open;
        }
    }

    fn expire(&self, key: &Key, attempt: u64) {
        if let Some(r) = self.lock().get_mut(key).filter(|r| r.attempt == attempt && r.status != Status::Running) {
            r.given.clear();
        }
    }

    /// Stop a run, skip a card, or claim the outcome's message. True when it did.
    fn end(&self, key: &Key, how: &str) -> bool {
        let mut runs = self.lock();
        match how {
            "stop" => match runs.get(key).filter(|r| r.status == Status::Running) {
                Some(r) => {
                    r.cancel.cancel();
                    true
                }
                None => false,
            },
            "skip" => {
                let r = runs.entry(key.clone()).or_default();
                if r.status == Status::Running || r.status.over() {
                    return false;
                }
                (r.status, r.told) = (Status::Skipped, true);
                r.given.clear();
                true
            }
            // Two windows can show one card: only the first to ask tells the agent.
            "tell" => match runs.get_mut(key).filter(|r| r.status.over() && !r.told) {
                Some(r) => {
                    r.told = true;
                    true
                }
                None => false,
            },
            _ => false,
        }
    }
}

/// A card's place: its folder to run in and what the program must not be in.
struct Place {
    cwd: PathBuf,
    writable: Vec<PathBuf>,
    audit: Option<PathBuf>,
    vault: Option<Vault>,
}

/// Where a reply is: the chat's messages, its place among them, and where its
/// commands run. Or why nothing runs from it, whatever its blocks say.
fn look(ctx: &Ctx, chat_id: &str, message_id: Option<&str>) -> Result<(Vec<Value>, usize, Place), String> {
    let stores = ctx.profiles.stores_of(chat_id);
    let chat = stores.sessions.get(chat_id).ok_or("This chat can't be found.")?;
    let set = |k: &str| nekko_js::truthy(chat.get(k));
    if chat.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
        return Err("This chat works in a sandbox, and a key form's command would run outside it.".into());
    }
    if set("archivedAt") || set("imported") || set("parentSessionId") {
        return Err("Nothing runs from this chat.".into());
    }
    let messages = chat.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let at = messages
        .iter()
        .rposition(|m| role(m, "assistant") && message_id.is_none_or(|id| m["id"].as_str() == Some(id)))
        .ok_or("This reply isn't saved yet.")?;

    let settings = stores.settings.store.get();
    let folders = crate::worktrees::chat_access_workspaces(Some(&chat), &settings);
    let path = |w: &Value| w.get("path").and_then(Value::as_str).map(PathBuf::from).filter(|p| p.is_dir());
    let main = chat.get("workspaceId").and_then(Value::as_str);
    let cwd = folders
        .iter()
        .find(|w| w.get("id").and_then(Value::as_str) == main)
        .and_then(path)
        .or_else(|| folders.iter().find_map(path))
        .or_else(nekko_js::home_dir)
        .ok_or("This chat has no folder to run in.")?;
    let mut writable: Vec<PathBuf> = folders.iter().filter_map(path).collect();
    writable.extend([std::env::temp_dir(), ctx.machine_dir.dir().to_path_buf()]);
    if cfg!(unix) {
        writable.extend(["/tmp", "/var/tmp"].map(PathBuf::from));
    }
    let audit = (!set("incognito")).then(|| stores.scope.dir().to_path_buf());
    Ok((messages, at, Place { cwd, writable, audit, vault: Vault::of(&settings) }))
}

fn text(m: &Value) -> &str {
    m.get("content").and_then(Value::as_str).unwrap_or_default()
}

fn role(m: &Value, r: &str) -> bool {
    m.get("role").and_then(Value::as_str) == Some(r)
}

/// Read a block and find its program, or say what the agent got wrong.
fn read(body: &str, place: &Place) -> Result<(Card, PathBuf), String> {
    let card = block::parse(body)?;
    let path = std::env::var("PATH").unwrap_or_default();
    let program = block::resolve_program(card.program_path(), &path, &place.writable)?;
    Ok((card, program))
}

/// Put right the marks around `secure-run` blocks in a turn's replies, before
/// they are saved: every window and phone then draws them from the same text.
pub fn mend(messages: &mut [Value], from: usize) {
    for m in messages.iter_mut().skip(from).filter(|m| role(m, "assistant")) {
        if let Some(fixed) = block::mend(text(m)) {
            m["content"] = json!(fixed);
        }
    }
}

/// How a message that sends a refused card back begins.
const FIX: &str = "The key form can't run:";

fn fix_message(reasons: &[String]) -> String {
    format!(
        "{FIX} {}\nWrite the whole `secure-run` block again with that fixed. If the command needs no key, give it in an ordinary code block.",
        reasons.join(" ")
    )
}

/// What to tell the agent about reply `message_id`'s refused cards, while the
/// person has said nothing since. `None` where nothing is wrong with a card.
fn fix(ctx: &Ctx, chat_id: &str, message_id: Option<&str>) -> Option<(String, bool)> {
    let (messages, at, place) = look(ctx, chat_id, message_id).ok()?;
    if messages[at + 1..].iter().any(|m| role(m, "user")) {
        return None;
    }
    let read: Vec<_> = block::blocks(text(&messages[at])).into_iter().map(|b| read(b, &place)).collect();
    let good = read.iter().any(Result::is_ok);
    let reasons: Vec<String> = read.into_iter().filter_map(Result::err).collect();
    let again = messages[..at].iter().rev().find(|m| role(m, "user")).is_some_and(|m| text(m).starts_with(FIX));
    (!reasons.is_empty()).then(|| (fix_message(&reasons), !good && !again))
}

/// The message Nekko sends by itself when a reply ends with cards that can't
/// run: once, so an agent that can't get it right doesn't go round in circles,
/// and never beside a card the person can use.
pub async fn fix_by_itself(ctx: &Ctx, chat_id: &str) -> Option<String> {
    let (ctx, id) = (ctx.clone(), chat_id.to_string());
    let found = tokio::task::spawn_blocking(move || fix(&ctx, &id, None)).await.ok()??;
    found.1.then_some(found.0)
}

/// Find the block in the saved chat and read it, or say why it can't run.
fn find(ctx: &Ctx, key: &Key) -> Result<(Card, Place, Option<Status>, PathBuf), String> {
    let (chat_id, message_id, body) = key;
    let (messages, at, place) = look(ctx, chat_id, Some(message_id))?;
    let saved = block::blocks(text(&messages[at])).into_iter().find(|b| block::normal(b) == *body);
    let (card, program) = read(saved.ok_or("This block isn't in the saved reply.")?, &place)?;
    // A card that ended before a restart left its message in the chat.
    let ended = messages[at + 1..].iter().filter(|m| role(m, "user")).find_map(|m| {
        let first = text(m).lines().next().unwrap_or_default();
        let says = |s: &str, end: &str| first == format!("{s}: {}{end}", card.title);
        says("Ran", ". It worked.")
            .then_some(Status::Worked)
            .or(says("Skipped", ".").then_some(Status::Skipped))
            .or(says("Stopped", ".").then_some(Status::Stopped))
    });
    Ok((card, place, ended, program))
}

async fn find_blocking(ctx: &Ctx, key: &Key) -> Result<(Card, Place, Option<Status>, PathBuf), String> {
    let (ctx, key) = (ctx.clone(), key.clone());
    tokio::task::spawn_blocking(move || find(&ctx, &key)).await.map_err(|e| e.to_string())?
}

/// Where a `use` line's key stands: `ready`, `ask` (stored, not allowed for
/// Nekko), `missing`, `several`, `stopped` or `unpaired`.
#[derive(Debug, PartialEq)]
struct HeldKey {
    name: String,
    state: &'static str,
    id: Option<String>,
    /// The variable it fills.
    var: Option<String>,
}

/// Match a `use` line to a stored key: by id, or by service.
fn held(wanted: &str, rows: &[Value]) -> HeldKey {
    let of = |field: &str| rows.iter().filter(|r| r[field].as_str() == Some(wanted)).collect::<Vec<_>>();
    let mut found = of("id");
    if found.is_empty() {
        found = of("service");
    }
    // Among several accounts, one that Nekko may already use is the answer.
    let allowed: Vec<_> = found.iter().copied().filter(|r| r["allowed"] == true).collect();
    if allowed.len() == 1 {
        found = allowed;
    }
    let mut var = None;
    let (name, state, id) = match found.as_slice() {
        [] => (wanted, "missing", None),
        [r] => {
            let state = if r["allowed"] == true { "ready" } else { "ask" };
            var = r["envVar"].as_str().map(str::to_string);
            (r["name"].as_str().unwrap_or(wanted), state, r["id"].as_str().map(str::to_string))
        }
        _ => (wanted, "several", None),
    };
    HeldKey { name: name.to_string(), state, id, var }
}

/// Every `use` line's key, and the secret fields Hypergate could keep. A field
/// that only asks again for what one of those keys fills leaves the card.
async fn keys(card: &mut Card, vault: Option<&Vault>) -> (Vec<HeldKey>, Vec<String>) {
    let all = |state| card.uses.iter().map(|u| HeldKey { name: u.clone(), state, id: None, var: None }).collect();
    let secret = |f: &&block::Field| f.kind == Kind::Secret && env_name(&f.name);
    if card.uses.is_empty() && !card.fields.iter().any(|f| secret(&f)) {
        return (Vec::new(), Vec::new());
    }
    let Some(vault) = vault else { return (all("unpaired"), Vec::new()) };
    match vault.keys().await {
        None => (all("stopped"), Vec::new()),
        Some(Err(_)) => (all("unpaired"), Vec::new()),
        Some(Ok(rows)) => {
            let stored = |f: &&block::Field| rows.iter().any(|r| r["envVar"].as_str() == Some(&f.name));
            let new = card.fields.iter().filter(|f| secret(f) && !stored(f)).map(|f| f.name.clone()).collect();
            let held: Vec<HeldKey> = card.uses.iter().map(|u| held(u, &rows)).collect();
            card.drop_env_fields(|name| held.iter().any(|k| k.var.as_deref() == Some(name)));
            (held, new)
        }
    }
}

/// What Hypergate takes as a variable's name.
fn env_name(n: &str) -> bool {
    n.starts_with(|c: char| c.is_ascii_uppercase())
        && n.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

/// `{ NAME: { text } | { base64, fileName } }`
fn values(card: &Card, given: &Value) -> Result<HashMap<String, Given>, String> {
    let mut out = HashMap::new();
    for f in &card.fields {
        let Some(v) = given.get(&f.name).filter(|v| v.is_object()) else { continue };
        let bytes = match (f.kind, v.get("base64").and_then(Value::as_str), v.get("text").and_then(Value::as_str)) {
            (Kind::File, Some(b), _) if b.len() <= block::MAX_VALUE * 2 => base64::engine::general_purpose::STANDARD
                .decode(b)
                .map_err(|_| format!("{} could not be read.", f.label))?,
            (_, None, Some(t)) => t.as_bytes().to_vec(),
            _ => return Err(format!("{} could not be read.", f.label)),
        };
        let file_name = v.get("fileName").and_then(Value::as_str).map(|n| n.chars().take(200).collect());
        let path = v.get("path").and_then(Value::as_str).map(PathBuf::from).filter(|p| p.is_absolute());
        out.insert(f.name.clone(), Given { bytes, file_name, path });
    }
    Ok(out)
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let s = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or_default();
    let key: Key = (s(0).to_string(), s(1).to_string(), block::normal(s(2)));
    let runs = &ctx.turns.secure_runs;
    match channel {
        "chat:secureRunState" => Ok(runs.state(&key)),
        "chat:secureRunEnd" => {
            let how = s(3);
            // Skip is the one that can make a card's entry: only for a real block.
            if how == "skip" {
                find_blocking(ctx, &key).await?;
            }
            Ok(json!(runs.end(&key, how)))
        }
        "chat:secureRunCard" => match find_blocking(ctx, &key).await {
            Err(reason) => {
                let (ctx, chat, message) = (ctx.clone(), key.0.clone(), key.1.clone());
                let fix = tokio::task::spawn_blocking(move || fix(&ctx, &chat, Some(&message))).await.ok().flatten();
                Ok(json!({ "refused": reason, "fix": fix.map(|f| f.0) }))
            }
            Ok((mut card, place, ended, _)) => {
                let mut run = runs.state(&key);
                if let Some(e) = ended.filter(|_| run["status"] == "open") {
                    run = json!({ "status": e.name() });
                }
                let (held, can_save) = match run["status"].as_str() {
                    Some("open" | "failed") => keys(&mut card, place.vault.as_ref()).await,
                    _ => Default::default(),
                };
                let held: Vec<Value> = held
                    .iter()
                    .zip(&card.uses)
                    .map(|(k, u)| json!({ "use": u, "name": k.name, "state": k.state }))
                    .collect();
                Ok(json!({ "card": card, "run": run, "keys": held, "canSave": can_save }))
            }
        },
        // Only a file this card used, and only while it is still that file.
        "chat:secureRunTrash" => {
            let field = s(3).to_string();
            let file = runs.file(&key, &field).ok_or("This form has no such file.")?;
            let done = tokio::task::spawn_blocking(move || file.move_to_trash()).await.map_err(|e| e.to_string())?;
            runs.set_trashed(&key, &field, done);
            Ok(runs.state(&key))
        }
        // Ask for a key the card needs. Answers where in Hypergate's manager to go.
        "chat:secureRunKey" => {
            let (card, place, ..) = find_blocking(ctx, &key).await?;
            let wanted = card.uses.iter().find(|u| *u == s(3)).ok_or("This form doesn't use that key.")?;
            let vault = place.vault.as_ref().ok_or("Connect Hypergate on the Connectors page first.")?;
            let rows = vault.keys().await.ok_or("Hypergate is not running.")??;
            let what = match held(wanted, &rows) {
                HeldKey { state: "ready", .. } => return Ok(Value::Null),
                HeldKey { id: Some(id), .. } => json!({ "id": id }),
                HeldKey { state: "several", .. } => return Ok(json!("#credentials")),
                _ => json!({ "service": wanted }),
            };
            Ok(json!(vault.ask(what, &format!("For a command in a chat: {}", card.title)).await?))
        }
        "chat:secureRun" => {
            let (mut card, place, ended, program) = find_blocking(ctx, &key).await?;
            if ended.is_some() {
                return Err("This form is finished. The agent has to write a new one.".into());
            }
            // Before the card is taken: a key that isn't ready leaves it as it was.
            let mut ids = Vec::new();
            if !card.uses.is_empty() {
                let (held, _) = keys(&mut card, place.vault.as_ref()).await;
                for k in held {
                    ids.push(
                        k.id.filter(|_| k.state == "ready").ok_or(format!("{} isn't ready in Hypergate.", k.name))?,
                    );
                }
            }
            let new = values(&card, args.get(3).unwrap_or(&Value::Null))?;
            let (attempt, given, cancel) = runs.start(&key, &card, new)?;
            let ready = temp_dir(&ctx.machine_dir).and_then(|dir| Ok((block::plan(&card, &given, dir.path())?, dir)));
            let save = to_save(&card, &given, args.get(4));
            drop(given);
            let ready = match (ready, place.vault.as_ref()) {
                (Ok((mut plan, dir)), Some(vault)) if !ids.is_empty() => vault
                    .resolve(&ids, &program, plan.args())
                    .await
                    .and_then(|vars| plan.add_keys(vars))
                    .map(|()| (plan, dir)),
                (r, _) => r,
            };
            let (plan, dir) = match ready {
                Ok(r) => r,
                Err(e) => {
                    runs.reopen(&key, attempt);
                    return Err(e);
                }
            };
            let (turns, at) = (ctx.turns.clone(), key.clone());
            tokio::spawn(async move {
                let outcome = block::run(&program, &place.cwd, plan, &cancel).await;
                // The temporary files go before anything says it ended.
                drop(dir);
                if let Some(audit) = &place.audit {
                    crate::audit::record(audit, &at.0, audit_event(&card, &outcome));
                }
                let failed = !outcome.ok && !outcome.stopped;
                let save = if outcome.ok { save } else { Vec::new() };
                let known = turns.secure_runs.finish(&at, attempt, outcome, !save.is_empty());
                if let (Some(vault), false) = (&place.vault, save.is_empty()) {
                    let mut saved = Vec::new();
                    for (name, label, value) in save {
                        let done = vault.save(&name, &label, &value).await;
                        saved.push(json!({ "label": label, "error": done.err() }));
                    }
                    turns.secure_runs.set_saved(&at, attempt, saved);
                }
                if known && failed {
                    tokio::time::sleep(KEEP).await;
                    turns.secure_runs.expire(&at, attempt);
                }
            });
            Ok(runs.state(&key))
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// The secret fields ticked **Save to Hypergate**, as name, label and value.
fn to_save(card: &Card, given: &HashMap<String, Given>, ticked: Option<&Value>) -> Vec<(String, String, String)> {
    let ticked = ticked.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    card.fields
        .iter()
        .filter(|f| f.kind == Kind::Secret && env_name(&f.name) && ticked.iter().any(|t| t.as_str() == Some(&f.name)))
        .filter_map(|f| {
            let value = String::from_utf8(given.get(&f.name)?.bytes.clone()).ok()?;
            Some((f.name.clone(), f.label.clone(), value))
        })
        .collect()
}

/// What ran, with its blanks, and how it ended. Never a value or the output.
fn audit_event(card: &Card, o: &block::Outcome) -> Value {
    json!({
        "type": "secure_run",
        "title": card.title,
        "command": card.command,
        "fields": card.fields.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
        "keys": card.uses,
        "exitCode": o.exit_code,
        "stopped": o.stopped,
    })
}

/// `<data>/run/secure`: each run's private folder for `{{NAME.path}}` files.
fn temp_root(machine: &crate::profiles::MachineDir) -> PathBuf {
    crate::procgroup::run_dir(machine).join("secure")
}

fn temp_dir(machine: &crate::profiles::MachineDir) -> Result<tempfile::TempDir, String> {
    let root = temp_root(machine);
    let made = std::fs::create_dir_all(&root).and_then(|()| tempfile::Builder::new().prefix("r").tempdir_in(&root));
    made.map_err(|e| format!("Could not make a temporary folder: {e}"))
}

/// Delete what a crash left, at startup.
pub fn sweep(machine: &crate::profiles::MachineDir) {
    let root: &Path = &temp_root(machine);
    let _ = std::fs::remove_dir_all(root);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> Key {
        ("c".into(), "m".into(), "b".into())
    }

    fn card() -> Card {
        block::parse("T\nsecret A: a\nsecret B: b\nrun gh x").unwrap()
    }

    fn given(pairs: &[(&str, &str)]) -> HashMap<String, Given> {
        pairs
            .iter()
            .map(|(n, v)| (n.to_string(), Given { bytes: v.as_bytes().to_vec(), file_name: None, path: None }))
            .collect()
    }

    fn outcome(ok: bool, stopped: bool) -> block::Outcome {
        block::Outcome { exit_code: Some(i32::from(!ok)), ok, stopped, output: "out".into() }
    }

    #[test]
    fn a_failure_keeps_the_values_and_a_retry_changes_only_what_was_fixed() {
        let runs = SecureRuns::default();
        let (n, g, _) = runs.start(&key(), &card(), given(&[("A", "1"), ("B", "wrong"), ("C", "x")])).unwrap();
        assert_eq!(g.len(), 2, "a value for no field is dropped");
        assert!(runs.start(&key(), &card(), HashMap::new()).is_err(), "one run at a time");
        assert!(runs.finish(&key(), n, outcome(false, false), false));
        let state = runs.state(&key());
        assert_eq!((state["status"].as_str(), state["kept"]["B"]["bytes"].as_u64()), (Some("failed"), Some(5)));
        assert!(!state.to_string().contains("wrong"), "{state}");
        assert!(!runs.end(&key(), "tell"), "a failure is the person's to tell");
        let (n, g, _) = runs.start(&key(), &card(), given(&[("B", "right")])).unwrap();
        assert_eq!((g["A"].bytes.as_slice(), g["B"].bytes.as_slice()), (&b"1"[..], &b"right"[..]));
        // A timer from the first attempt leaves the second alone.
        runs.finish(&key(), n, outcome(false, false), false);
        runs.expire(&key(), n - 1);
        assert_eq!(runs.lock()[&key()].given.len(), 2);
        runs.expire(&key(), n);
        assert!(runs.lock()[&key()].given.is_empty());
    }

    #[test]
    fn a_card_that_worked_is_spent_and_told_once() {
        let runs = SecureRuns::default();
        let (n, ..) = runs.start(&key(), &card(), given(&[("A", "1"), ("B", "2")])).unwrap();
        assert!(!runs.end(&key(), "skip"), "a running card can't be skipped");
        runs.finish(&key(), n, outcome(true, false), false);
        assert!(runs.lock()[&key()].given.is_empty());
        assert!(runs.end(&key(), "tell") && !runs.end(&key(), "tell"));
        assert!(runs.start(&key(), &card(), given(&[("A", "1")])).is_err());
        assert!(!runs.end(&key(), "skip"));
    }

    #[test]
    fn a_use_line_finds_its_key_by_id_or_service() {
        let row = |id: &str, service: &str, allowed: bool| json!({ "id": id, "name": id.to_uppercase(), "service": service, "allowed": allowed });
        let rows = [row("gh-work", "github", false), row("gh-home", "github", true), row("fly-io", "fly", false)];
        let state = |u: &str| {
            let k = held(u, &rows);
            (k.state, k.id)
        };
        assert_eq!(state("github"), ("ready", Some("gh-home".into())), "the one Nekko may use");
        assert_eq!(state("gh-work"), ("ask", Some("gh-work".into())), "an id means that key");
        assert_eq!(state("fly"), ("ask", Some("fly-io".into())));
        assert_eq!(state("stripe"), ("missing", None));
        let two = [row("a", "npm", false), row("b", "npm", false)];
        assert_eq!(held("npm", &two).state, "several");
    }

    #[test]
    fn stop_and_a_deleted_chat_end_the_run() {
        let runs = SecureRuns::default();
        let (n, _, cancel) = runs.start(&key(), &card(), given(&[("A", "1"), ("B", "2")])).unwrap();
        assert!(runs.end(&key(), "stop") && cancel.is_cancelled());
        runs.finish(&key(), n, outcome(false, true), false);
        assert_eq!(runs.state(&key())["status"], "stopped");
        let other: Key = ("d".into(), "m".into(), "b".into());
        let (n, _, cancel) = runs.start(&other, &card(), given(&[("A", "1"), ("B", "2")])).unwrap();
        runs.forget("d");
        assert!(cancel.is_cancelled() && !runs.finish(&other, n, outcome(true, false), false));
        assert_eq!(runs.state(&other)["status"], "open");
    }
}
