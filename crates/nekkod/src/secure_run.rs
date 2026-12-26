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

use crate::routes::Ctx;
use base64::Engine as _;
use nekko_tools::Cancel;
use nekko_tools::secure_run::{self as block, Card, Given, Kind};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

pub const CHANNELS: &[&str] = &["chat:secureRunCard", "chat:secureRunState", "chat:secureRun", "chat:secureRunEnd"];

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
        })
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
            return Err("This card is finished. The agent has to write a new one.".into());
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
    fn finish(&self, key: &Key, attempt: u64, outcome: block::Outcome) -> bool {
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
}

/// Find the block in the saved chat and read it, or say why it can't run.
fn find(ctx: &Ctx, key: &Key) -> Result<(Card, Place, Option<Status>), String> {
    let (chat_id, message_id, body) = key;
    let stores = ctx.profiles.stores_of(chat_id);
    let chat = stores.sessions.get(chat_id).ok_or("This chat can't be found.")?;
    let set = |k: &str| nekko_js::truthy(chat.get(k));
    if chat.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
        return Err("This chat works in a sandbox, and a card's command would run outside it.".into());
    }
    if set("archivedAt") || set("imported") || set("parentSessionId") {
        return Err("Nothing runs from this chat.".into());
    }
    let messages = chat.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let text = |m: &Value| m.get("content").and_then(Value::as_str).unwrap_or_default().to_string();
    let role = |m: &Value, r: &str| m.get("role").and_then(Value::as_str) == Some(r);
    let at = messages
        .iter()
        .position(|m| m.get("id").and_then(Value::as_str) == Some(message_id) && role(m, "assistant"))
        .ok_or("This reply isn't saved yet.")?;
    let reply = text(&messages[at]);
    let saved = block::blocks(&reply).into_iter().find(|b| block::normal(b) == *body);
    let card = block::parse(saved.ok_or("This block isn't in the saved reply.")?)?;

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
    // A card that ended before a restart left its message in the chat.
    let ended = messages[at + 1..].iter().filter(|m| role(m, "user")).find_map(|m| {
        let first = text(m).lines().next().unwrap_or_default().to_string();
        let says = |s: &str, end: &str| first == format!("{s}: {}{end}", card.title);
        says("Ran", ". It worked.")
            .then_some(Status::Worked)
            .or(says("Skipped", ".").then_some(Status::Skipped))
            .or(says("Stopped", ".").then_some(Status::Stopped))
    });
    let audit = (!set("incognito")).then(|| stores.scope.dir().to_path_buf());
    Ok((card, Place { cwd, writable, audit }, ended))
}

async fn find_blocking(ctx: &Ctx, key: &Key) -> Result<(Card, Place, Option<Status>, PathBuf), String> {
    let (ctx, key) = (ctx.clone(), key.clone());
    tokio::task::spawn_blocking(move || {
        let (card, place, ended) = find(&ctx, &key)?;
        let path = std::env::var("PATH").unwrap_or_default();
        let program = block::resolve_program(card.program_path(), &path, &place.writable)?;
        Ok((card, place, ended, program))
    })
    .await
    .map_err(|e| e.to_string())?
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
        out.insert(f.name.clone(), Given { bytes, file_name });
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
            Err(reason) => Ok(json!({ "refused": reason })),
            Ok((card, _, ended, _)) => {
                let mut run = runs.state(&key);
                if let Some(e) = ended.filter(|_| run["status"] == "open") {
                    run = json!({ "status": e.name() });
                }
                Ok(json!({ "card": card, "run": run }))
            }
        },
        "chat:secureRun" => {
            let (card, place, ended, program) = find_blocking(ctx, &key).await?;
            if ended.is_some() {
                return Err("This card is finished. The agent has to write a new one.".into());
            }
            let new = values(&card, args.get(3).unwrap_or(&Value::Null))?;
            let (attempt, given, cancel) = runs.start(&key, &card, new)?;
            let ready = temp_dir(&ctx.machine_dir).and_then(|dir| Ok((block::plan(&card, &given, dir.path())?, dir)));
            drop(given);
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
                if turns.secure_runs.finish(&at, attempt, outcome) && failed {
                    tokio::time::sleep(KEEP).await;
                    turns.secure_runs.expire(&at, attempt);
                }
            });
            Ok(runs.state(&key))
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// What ran, with its blanks, and how it ended. Never a value or the output.
fn audit_event(card: &Card, o: &block::Outcome) -> Value {
    json!({
        "type": "secure_run",
        "title": card.title,
        "command": card.command,
        "fields": card.fields.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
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
        pairs.iter().map(|(n, v)| (n.to_string(), Given { bytes: v.as_bytes().to_vec(), file_name: None })).collect()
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
        assert!(runs.finish(&key(), n, outcome(false, false)));
        let state = runs.state(&key());
        assert_eq!((state["status"].as_str(), state["kept"]["B"]["bytes"].as_u64()), (Some("failed"), Some(5)));
        assert!(!state.to_string().contains("wrong"), "{state}");
        assert!(!runs.end(&key(), "tell"), "a failure is the person's to tell");
        let (n, g, _) = runs.start(&key(), &card(), given(&[("B", "right")])).unwrap();
        assert_eq!((g["A"].bytes.as_slice(), g["B"].bytes.as_slice()), (&b"1"[..], &b"right"[..]));
        // A timer from the first attempt leaves the second alone.
        runs.finish(&key(), n, outcome(false, false));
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
        runs.finish(&key(), n, outcome(true, false));
        assert!(runs.lock()[&key()].given.is_empty());
        assert!(runs.end(&key(), "tell") && !runs.end(&key(), "tell"));
        assert!(runs.start(&key(), &card(), given(&[("A", "1")])).is_err());
        assert!(!runs.end(&key(), "skip"));
    }

    #[test]
    fn stop_and_a_deleted_chat_end_the_run() {
        let runs = SecureRuns::default();
        let (n, _, cancel) = runs.start(&key(), &card(), given(&[("A", "1"), ("B", "2")])).unwrap();
        assert!(runs.end(&key(), "stop") && cancel.is_cancelled());
        runs.finish(&key(), n, outcome(false, true));
        assert_eq!(runs.state(&key())["status"], "stopped");
        let other: Key = ("d".into(), "m".into(), "b".into());
        let (n, _, cancel) = runs.start(&other, &card(), given(&[("A", "1"), ("B", "2")])).unwrap();
        runs.forget("d");
        assert!(cancel.is_cancelled() && !runs.finish(&other, n, outcome(true, false)));
        assert_eq!(runs.state(&other)["status"], "open");
    }
}
