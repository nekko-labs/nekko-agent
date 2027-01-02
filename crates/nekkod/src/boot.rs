//! What the TS host did when it started (`createHost`), done here
//! (PF14 step 5 prep, part 6):
//!
//! - chats a previous run left mid-reply are written off
//!   (`reconcileInterruptedChats`): nothing else drives a turn, so every
//!   `activeRun` a fresh daemon finds is stale;
//! - the model server's provider entry exists from the first launch
//!   (`ensureEngineProvider`), since the Models tab addresses the engine
//!   through it, and the server starts when `engine.autoStart` says so;
//! - chat worktrees whose PR merged are removed, a minute after launch and
//!   hourly (`removeMergedChatWorktrees`);
//! - a chat that runs out of context with nobody watching is compacted and
//!   carried on (`startAutoContinue`, auto_continue.rs);
//! - a chat the user asked to continue when its usage limit resets is armed
//!   again (limit_resume.rs);
//! - a Hypergate gateway saved before the renames gets its name and its own
//!   agent token back (`hypergate::start_migration`).

use crate::routes::Ctx;
use serde_json::{Map, Value, json};
use std::time::Duration;

/// The note a reply cut off by a closed app ends with (`INTERRUPTED_NOTE`, packages/core).
pub const INTERRUPTED_NOTE: &str =
    "_This reply was cut off before it finished. Everything above is kept, resume to carry on from here._";
const SWEEP_FIRST: Duration = Duration::from_secs(60);
const SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);
/// A picture file this new may belong to a chat save still on its way.
const BLOB_MIN_AGE: Duration = Duration::from_secs(60 * 60);

/// `auto_start_engine` off (a one-shot CLI command): the model server is left as it is.
pub fn start(ctx: &Ctx, auto_start_engine: bool) {
    // Every profile's chats.
    let marked: usize =
        ctx.profiles.each().iter().map(|stores| reconcile(&stores.sessions, auto_start_engine.then_some(ctx))).sum();
    if marked > 0 {
        eprintln!("nekkod: {marked} chat(s) were mid-reply when the app last closed");
    }
    {
        let ctx = ctx.clone();
        tokio::spawn(async move { start_engine(&ctx, auto_start_engine).await });
    }
    keep_awake(ctx);
    // A Hypergate gateway saved before the renames: its name and token brought forward.
    crate::hypergate::start_migration(ctx);
    {
        // Sub-agents an older archive left live under their archived parent go with it.
        let sets = ctx.profiles.each();
        tokio::spawn(async move {
            let swept = tokio::task::spawn_blocking(move || {
                sets.iter().map(|stores| crate::routes::archive_orphaned_subagents(&stores.sessions)).sum::<usize>()
            })
            .await;
            if let Ok(n @ 1..) = swept {
                eprintln!("[sessions] archived {n} sub-agent chat(s) with their archived parent");
            }
        });
    }
    {
        // Sub-agent chats that stopped recording early, from Claude Code's own copy (#2645).
        let sets = ctx.profiles.each();
        tokio::spawn(async move {
            let filled = tokio::task::spawn_blocking(move || {
                sets.iter().map(|stores| crate::subagents::fill_short_chats(&stores.sessions)).sum::<usize>()
            })
            .await;
            if let Ok(n @ 1..) = filled {
                eprintln!("[sessions] filled {n} sub-agent chat(s) from Claude Code's saved transcripts");
            }
        });
    }
    {
        crate::auto_continue::start(ctx);
        crate::limit_resume::start(ctx);
        crate::connectivity_resume::start(ctx);
        let ctx = ctx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(SWEEP_FIRST).await;
            let mut tick = tokio::time::interval(SWEEP_EVERY);
            loop {
                tick.tick().await;
                for (root, branch) in crate::worktrees::sweep_merged(&ctx).await {
                    eprintln!("[worktrees] removed {root} ({branch}): its PR merged");
                }
                // Pictures no chat refers to any more (deleted or cleared chats).
                let sets = ctx.profiles.each();
                let removed = tokio::task::spawn_blocking(move || {
                    sets.iter().map(|stores| stores.sessions.gc_blobs(BLOB_MIN_AGE)).sum::<usize>()
                })
                .await
                .unwrap_or(0);
                if removed > 0 {
                    eprintln!("[sessions] removed {removed} unused picture file(s)");
                }
            }
        });
    }
}

/// How often the hold is re-decided: a turn that starts waits at most this long for it.
const KEEP_AWAKE_EVERY: Duration = Duration::from_secs(15);

/// *Keep this computer awake while agents run*: hold off idle sleep while the
/// setting is on and any turn runs here. Off, nothing is spawned.
fn keep_awake(ctx: &Ctx) {
    use crate::awake::{Awake, Hold};
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let hold = Hold::default();
        let mut tick = tokio::time::interval(KEEP_AWAKE_EVERY);
        loop {
            tick.tick().await;
            let on = crate::settings::current(&ctx).await.get("keepAwakeWhileAgentsRun") == Some(&Value::Bool(true));
            hold.set(on && !ctx.turns.running_sessions().is_empty());
        }
    });
}

/// What the windows and phones show as an interruption, not a failure (`PERSISTED_INTERRUPTION`, interruption.ts).
pub const INTERRUPTED: &str = "This reply was interrupted before it finished.";

/// `reconcileInterruptedChats` with nothing still running: every chat that
/// still carries `activeRun` gets the interrupted reply (unless its last
/// message is the user's or already says so) and loses the marker.
#[cfg(test)]
pub fn reconcile_interrupted(store: &nekko_store::SessionStore) -> usize {
    reconcile(store, None)
}
fn reconcile(store: &nekko_store::SessionStore, ctx: Option<&Ctx>) -> usize {
    let mut marked = 0;
    // From the chat list's index, saved between launches: a launch reads only
    // the chats changed since, not every chat file before it can answer (#4132).
    // The same index then answers the window's first chat list.
    for session in store.with_field("activeRun") {
        let Some(id) = session.get("id").and_then(Value::as_str) else { continue };
        let changed = store.update_if(id, |s| {
            if !nekko_js::truthy(s.get("activeRun")) {
                return Ok(false);
            }
            let messages = s.entry("messages").or_insert_with(|| json!([]));
            if let Value::Array(list) = messages {
                let last = list.last();
                let already = last.is_some_and(|m| m["role"] == "assistant" && nekko_js::truthy(m.get("interrupted")));
                if last.is_some_and(|m| m["role"] != "user") && !already {
                    list.push(interrupted_reply());
                }
            }
            if ctx.is_some()
                && let Some(token) = s["activeRun"].get("recoveryId").cloned()
                && let Some(last) = s["messages"].as_array().and_then(|ms| ms.last())
                && matches!(last["role"].as_str(), Some("assistant" | "user"))
                && last.get("toolCalls").is_none()
            {
                s.insert(
                    "turnFailure".into(),
                    json!({"message":INTERRUPTED,"afterMessageId":last["id"],"recoveryId":token}),
                );
            }
            // Nothing was written, so no reply carries the mark: the record is what offers Continue.
            if s.get("turnFailure").is_none_or(Value::is_null)
                && let Some(last) = s.get("messages").and_then(Value::as_array).and_then(|ms| ms.last())
                && last["role"] == "user"
            {
                let failure = json!({ "message": INTERRUPTED, "afterMessageId": last["id"] });
                s.insert("turnFailure".into(), failure);
            }
            crate::orchestrate_state::interrupt_spawn(s);
            s.remove("activeRun");
            Ok(true)
        });
        if let Ok(Some(saved)) = changed {
            if let Some(ctx) = ctx
                && saved.pointer("/turnFailure/recoveryId").is_some()
            {
                crate::recovery::schedule(ctx, id.to_owned(), saved["turnFailure"].clone());
            }
            marked += 1;
        }
    }
    marked
}

fn interrupted_reply() -> Value {
    let mut rand = [0u8; 4];
    let _ = getrandom::fill(&mut rand);
    let r = crate::turns::base36(u32::from_le_bytes(rand) as u64);
    let mut m = Map::new();
    m.insert(
        "id".into(),
        json!(format!("msg_{}_{}", crate::turns::base36(nekko_js::now_ms()), &format!("{r:0>6}")[..6])),
    );
    m.insert("role".into(), json!("assistant"));
    m.insert("content".into(), json!(format!("_The app closed while this reply was running._\n\n{INTERRUPTED_NOTE}")));
    m.insert("interrupted".into(), json!(true));
    m.insert("createdAt".into(), json!(nekko_js::now_ms()));
    Value::Object(m)
}

/// `ensureEngineProvider` at launch, then `engine.start()` when `engine.autoStart` is on.
async fn start_engine(ctx: &Ctx, auto_start: bool) {
    let settings = crate::settings::current(ctx).await;
    let engine = crate::library::engine_settings(&settings);
    let base_url = format!("http://127.0.0.1:{}/v1", nekko_js::display(engine.get("port").unwrap_or(&json!(11500))));
    // Every profile's provider list gets the Model Server.
    for stores in ctx.profiles.each() {
        crate::model_server::ensure_engine_provider(&stores.settings, &base_url).await;
    }
    // Opt-in only, and never fatal: a port taken by something else leaves a
    // line in the engine's log for the Models tab, not a failed launch.
    if auto_start && nekko_js::truthy(engine.get("autoStart")) {
        let _ = crate::routes::route(ctx, "engine:start", vec![]).await;
    }
}
