//! A short-lived recovery session for a load stopped by memory protection.
//! Only opaque, one-use app choices leave this host, never process handles.
use crate::routes::Ctx;
use nekko_engine::{
    capacity::{LaunchShape, largest_launch_context},
    library::{default_context_tokens, model_facts_for},
};
use serde_json::{Value, json};
use std::{sync::Mutex, time::Instant};

const EXPIRED: &str = "That choice expired. Review the apps again.";
const MIN: u64 = 512;
const STEP: u64 = 256;

struct Choice {
    token: String,
    failure: Instant,
    offered: Instant,
    app: Candidate,
}
static CHOICES: Mutex<Vec<Choice>> = Mutex::new(Vec::new());

#[derive(Debug)]
struct Candidate {
    name: String,
    bytes: u64,
    processes: Vec<(u32, u64)>,
}

// A positive list of interactive applications, not a denylist of services.
fn eligible(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "chrome"
            | "google chrome"
            | "msedge"
            | "microsoft edge"
            | "safari"
            | "firefox"
            | "slack"
            | "discord"
            | "spotify"
            | "teams"
            | "ms-teams"
            | "zoom"
            | "brave"
            | "brave browser"
            | "figma"
    )
}

fn candidates() -> Vec<Candidate> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    if !cfg!(any(windows, target_os = "macos")) {
        return vec![];
    }
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_memory().with_user(sysinfo::UpdateKind::Always),
    );
    let Some(user) = sys.process(sysinfo::Pid::from_u32(std::process::id())).and_then(|p| p.user_id()) else {
        return vec![];
    };
    let mut apps = std::collections::BTreeMap::new();
    for (pid, process) in sys.processes() {
        let name = nekko_machine::memory::app_name(&process.name().to_string_lossy());
        if !eligible(&name) || process.user_id() != Some(user) || process.start_time() == 0 {
            continue;
        }
        let app =
            apps.entry(name.to_ascii_lowercase()).or_insert_with(|| Candidate { name, bytes: 0, processes: vec![] });
        app.bytes += process.memory();
        app.processes.push((pid.as_u32(), process.start_time()));
    }
    let mut ranked: Vec<_> = apps.into_values().filter(|a| a.bytes >= 128 << 20).collect();
    ranked.sort_by_key(|a| std::cmp::Reverse(a.bytes));
    ranked.truncate(5);
    for a in &mut ranked {
        a.processes.sort_unstable();
    }
    ranked
}

fn review(failure: Instant) -> Result<Value, String> {
    let mut rows = vec![];
    let mut offers = vec![];
    for app in candidates() {
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random).map_err(|_| "Could not prepare app choices.")?;
        let token = format!("{:032x}", u128::from_le_bytes(random));
        rows.push(json!({"name":app.name,"bytes":app.bytes,"token":token}));
        offers.push(Choice { token, failure, offered: Instant::now(), app });
    }
    *CHOICES.lock().unwrap() = offers;
    Ok(json!({"apps":rows}))
}

fn take(choices: &mut Vec<Choice>, failure: Instant, token: &str) -> Result<Candidate, String> {
    let index = choices
        .iter()
        .position(|c| c.failure == failure && c.token == token && c.offered.elapsed().as_secs() < 60)
        .ok_or(EXPIRED)?;
    Ok(choices.swap_remove(index).app)
}

fn confirm(failure: Instant, token: &str) -> Result<Value, String> {
    let app = take(&mut CHOICES.lock().unwrap(), failure, token)?;
    if !candidates().iter().any(|a| a.name == app.name && a.processes == app.processes) {
        return Err(EXPIRED.into());
    }
    let pids: Vec<_> = app.processes.iter().map(|p| p.0).collect();
    nekko_machine::memory::request_window_close(&app.name, &pids)?;
    Ok(json!({"ok":true}))
}

fn recommend(current: u64, fit: Option<f64>) -> Option<u64> {
    if current <= MIN {
        return None;
    }
    let max = (current - 1).min(1048576) / STEP * STEP;
    Some((fit.map_or(current / 2, |n| n as u64) / STEP * STEP).clamp(MIN, max))
}

pub(super) async fn recover(ctx: &Ctx, id: &str, action: &str, value: &Value) -> Result<Value, String> {
    let settings = crate::library::engine_settings(&ctx.library.settings());
    if settings.get("clientModelSettings") == Some(&Value::Bool(false)) {
        return Err("The server keeps its own settings.".into());
    }
    let (_, failure, mut params) = ctx
        .server
        .model
        .recent_pressure()
        .filter(|(m, _, _)| m == id)
        .ok_or("This load is no longer waiting for memory.")?;
    if action == "apps" || action == "confirm" {
        let token = value.as_str().unwrap_or_default().to_owned();
        let close = action == "confirm";
        let turn = ctx.server.model.lock_pressure(id, failure).await?;
        return tokio::task::spawn_blocking(move || {
            // A disconnected caller must not release the lock while the worker still acts.
            let _turn = turn;
            if close { confirm(failure, &token) } else { review(failure) }
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let model = ctx.library.find(id).await?.ok_or("The model is no longer installed.")?;
    let current = params["contextTokens"]
        .as_f64()
        .filter(|n| *n > 0.)
        .unwrap_or_else(|| default_context_tokens(model["maxContext"].as_f64())) as u64;
    if action == "retry" {
        let tokens = value
            .as_u64()
            .filter(|n| (MIN..=1048576).contains(n) && *n < current && n % STEP == 0)
            .ok_or("Choose a smaller context.")?;
        params["contextTokens"] = json!(tokens);
        return ctx.server.model.retry_pressure(id, failure, params).await;
    }
    if action != "inspect" {
        return Err("Unknown recovery action.".into());
    }
    let ram = tokio::task::spawn_blocking(nekko_machine::memory::headroom).await.map_err(|e| e.to_string())? as f64;
    let free = ctx.server.model.free_vram().await.map_or(ram, |v| v.min(ram));
    let reserve = settings.get("overloadReserveMB").and_then(Value::as_f64).unwrap_or(500.).max(1024.) * 1048576.;
    let shape = LaunchShape {
        context_tokens: current.saturating_sub(1) as f64,
        parallel_slots: params["parallelSlots"].as_f64().unwrap_or(1.),
        kv_cache_dtype: nekko_engine::launch::effective_kv(&params),
        ubatch: 512.,
        projector_bytes: 0.,
        mtp: false,
    };
    let fit = largest_launch_context(&model_facts_for(&model), &shape, free - reserve);
    Ok(json!({"current":current,"recommended":recommend(current,fit),"estimatedFit":fit.is_some()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recommendations_reduce_and_stop_at_floor() {
        assert_eq!(recommend(512, None), None);
        assert_eq!(recommend(2048, None), Some(1024));
        assert_eq!(recommend(32768, Some(16384.)), Some(16384));
        assert_eq!(recommend(4096, Some(4096.)), Some(3840));
    }
    #[test]
    fn only_the_reviewed_choice_for_this_load_once() {
        assert!(!eligible("nekko"));
        assert!(!eligible("system"));
        assert!(eligible("Chrome"));
        let now = Instant::now();
        let mut choices = vec![Choice {
            failure: now,
            offered: now,
            token: "test".into(),
            app: Candidate { name: "Chrome".into(), bytes: 1, processes: vec![] },
        }];
        assert!(take(&mut choices, now, "Chrome").is_err());
        assert!(take(&mut choices, now - std::time::Duration::from_secs(1), "test").is_err());
        assert!(take(&mut choices, now, "test").is_ok());
        assert!(take(&mut choices, now, "test").is_err());
    }
}
