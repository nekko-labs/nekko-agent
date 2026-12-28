//! Deliberately narrow, operator-enabled dependency experiments. The wire
//! accepts decisions, never source locations, toolchains or commands.
use super::*;
use crate::routes::Ctx;
use std::sync::Arc;

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod adapter;

const DENIED: &str = "This dependency pilot is not available for the current checkout and permissions.";
const CHANGED: &str = "The dependency pilot recipe changed. Review the current options before confirming.";

#[derive(Clone, Copy, Debug, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum OptionId {
    Restore,
    Seed,
    WarmRust,
}

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Request {
    PilotStatus { session_id: String, workspace_id: String },
    Pilot { session_id: String, workspace_id: String, option: OptionId, recipe_id: String, confirm: bool },
}

#[derive(Default)]
pub(crate) struct Jobs(Mutex<Registry>);
#[derive(Default)]
struct Registry {
    active: Option<Active>,
    foreground: usize,
    closed: bool,
}
struct Active {
    profile: String,
    session: String,
    workspace: String,
    recipe: String,
    cancel: nekko_tools::Cancel,
    done: nekko_tools::Cancel,
}
#[cfg(any(test, all(target_os = "macos", target_arch = "aarch64")))]
struct Job(Arc<SetupStates>);
#[cfg(any(test, all(target_os = "macos", target_arch = "aarch64")))]
impl Drop for Job {
    fn drop(&mut self) {
        if let Some(active) = self.0.pilots.lock().active.take() {
            active.done.cancel();
        }
    }
}

pub(crate) struct Foreground(Arc<SetupStates>);
impl Drop for Foreground {
    fn drop(&mut self) {
        self.0.pilots.lock().foreground -= 1;
    }
}

impl Jobs {
    fn lock(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(any(test, all(target_os = "macos", target_arch = "aarch64")))]
    fn claim(states: Arc<SetupStates>, active: Active) -> Result<Job, String> {
        let mut reg = states.pilots.lock();
        if reg.foreground != 0 || reg.closed || reg.active.is_some() {
            return Err(DENIED.into());
        }
        reg.active = Some(active);
        drop(reg);
        Ok(Job(states))
    }

    pub(super) fn cancel_session(&self, session: &str) {
        if let Some(active) = self.lock().active.as_ref().filter(|a| a.session == session) {
            active.cancel.cancel();
        }
    }

    fn cancel(&self, profile: &str, sid: &str, wid: &str, recipe: &str) -> bool {
        let reg = self.lock();
        let Some(active) = reg.active.as_ref() else { return false };
        if active.profile != profile || active.session != sid || active.workspace != wid || active.recipe != recipe {
            return false;
        }
        active.cancel.cancel();
        true
    }

    pub(crate) async fn shutdown(&self) {
        let done = {
            let mut reg = self.lock();
            reg.closed = true;
            Self::preempt(&reg)
        };
        if let Some(done) = done {
            done.cancelled().await;
        }
    }

    fn preempt(reg: &Registry) -> Option<nekko_tools::Cancel> {
        let active = reg.active.as_ref()?;
        active.cancel.cancel();
        Some(active.done.clone())
    }
}

/// Foreground dispatch owns this guard through completion. Do not release an
/// overlapping route until the pilot has discarded staging and reaped workers.
pub(crate) async fn foreground(ctx: &Ctx, channel: &str, args: &[Value]) -> Option<Foreground> {
    if !foreground_channel(channel, args.first().unwrap_or(&Value::Null)) {
        return None;
    }
    Some(reserve_foreground(ctx.turns.dependency_setup.clone()).await)
}

pub(crate) async fn reserve_foreground(states: Arc<SetupStates>) -> Foreground {
    let done = {
        let mut reg = states.pilots.lock();
        reg.foreground += 1;
        Jobs::preempt(&reg)
    };
    let guard = Foreground(states);
    if let Some(done) = done {
        done.cancelled().await;
    }
    guard
}

fn foreground_channel(channel: &str, input: &Value) -> bool {
    if channel == CHANNEL {
        return s(input, "action") == "run";
    }
    // Include mutating surfaces and process admission. Read-only pollers must
    // not cancel pilots merely by refreshing their status.
    matches!(
        channel,
        "chat:send"
            | "chat:turn"
            | "chat:sendQueued"
            | "chat:interruptQueued"
            | "chat:generateImage"
            | "chat:compact"
            | "chat:task-background"
            | "mcp:call"
            | "file:write"
            | "files:write"
            | "settings:update"
            | "settings:reset"
            | "ssh:open"
    ) || channel.starts_with("worktree:")
        || channel.starts_with("worktrees:")
        || channel.starts_with("gitPanel:")
        || channel.starts_with("workspace:")
            && !matches!(channel, "workspace:gitStatus" | "workspace:files" | "workspace:icon")
        || channel.starts_with("session:")
            && !matches!(
                channel,
                "session:get" | "session:page" | "session:getComposerDraft" | "session:images" | "session:watches"
            )
        || channel.starts_with("profiles:") && !matches!(channel, "profiles:list" | "profiles:sharedFolders")
        || channel.starts_with("terminal:")
            && !matches!(channel, "terminal:snapshot" | "terminal:tail" | "terminal:shells")
        || channel.starts_with("git:")
            && !matches!(channel, "git:branches" | "git:compare" | "git:diff" | "git:log" | "git:show")
}

pub(crate) fn pilot_action(channel: &str, args: &[Value]) -> bool {
    channel == CHANNEL && args.first().is_some_and(|v| matches!(s(v, "action"), "pilot" | "pilotStatus"))
}

pub(super) fn cancel(ctx: &Ctx, profile: &str, sid: &str, wid: &str, input: &Value) -> bool {
    s(input, "action") == "cancel" && ctx.turns.dependency_setup.pilots.cancel(profile, sid, wid, s(input, "recipeId"))
}

pub(super) async fn route(ctx: &Ctx, input: &Value) -> Result<Value, String> {
    let request: Request = serde_json::from_value(input.clone()).map_err(|_| DENIED)?;
    let (sid, wid) = match &request {
        Request::PilotStatus { session_id, workspace_id } => (session_id, workspace_id),
        Request::Pilot { session_id, workspace_id, option: _option, recipe_id, confirm } => {
            if !confirm || !valid_recipe(recipe_id) {
                return Err(CHANGED.into());
            }
            (session_id, workspace_id)
        }
    };
    if !nekko_store::valid_id(sid) || wid.is_empty() || wid.len() > 256 {
        return Err(DENIED.into());
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        let ctx = ctx.clone();
        // Dropping the HTTP future never detaches a still-approved worker.
        let cancel = nekko_tools::Cancel::new();
        struct CancelOnDrop(nekko_tools::Cancel);
        impl Drop for CancelOnDrop {
            fn drop(&mut self) {
                self.0.cancel();
            }
        }
        let _cancel = CancelOnDrop(cancel.clone());
        let runtime = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || adapter::route(&ctx, request, cancel, runtime)).await.map_err(|_| DENIED)?
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (ctx, request);
        Err(DENIED.into())
    }
}

fn valid_recipe(recipe: &str) -> bool {
    recipe.len() == 64 && recipe.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_wire_execution_inputs_and_unknown_options() {
        let base = json!({"sessionId":"s","workspaceId":"w","action":"pilot","recipeId":"reviewed","option":"seed","confirm":true});
        assert!(serde_json::from_value::<Request>(base.clone()).is_ok());
        for field in ["path", "command", "trust", "scope", "registry", "toolchain", "revision"] {
            let mut input = base.clone();
            input[field] = json!("not allowed");
            assert!(serde_json::from_value::<Request>(input).is_err(), "{field}");
        }
        let mut input = base;
        input["option"] = json!("install");
        assert!(serde_json::from_value::<Request>(input).is_err());
    }

    #[tokio::test]
    async fn foreground_cancels_and_waits_for_cleanup_and_blocks_new_jobs() {
        let states = Arc::new(SetupStates::default());
        let cancel = nekko_tools::Cancel::new();
        let active = || Active {
            profile: "p".into(),
            session: "s".into(),
            workspace: "w".into(),
            recipe: "r".into(),
            cancel: cancel.clone(),
            done: nekko_tools::Cancel::new(),
        };
        let job = Jobs::claim(states.clone(), active()).unwrap();
        assert!(!states.pilots.cancel("other", "s", "w", "r"));
        assert!(!states.pilots.cancel("p", "s", "w", "stale"));
        assert!(!cancel.is_cancelled());
        let pending = tokio::spawn(reserve_foreground(states.clone()));
        cancel.cancelled().await;
        assert!(!pending.is_finished());
        drop(job);
        let foreground = pending.await.unwrap();
        assert!(Jobs::claim(states.clone(), active()).is_err());
        drop(foreground);
        assert!(Jobs::claim(states.clone(), active()).is_ok());
        states.pilots.shutdown().await;
        assert!(Jobs::claim(states.clone(), active()).is_err());
    }
}
