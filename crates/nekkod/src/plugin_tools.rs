//! `tools:run` for plugins (decision 0033, #4334).
//!
//! A plugin granted `tools:run` asks the engine to run one agent tool (files
//! or the shell). The plugin is the actor:
//!
//! - only while it is on, and only the tools in `RUNNABLE_TOOLS`;
//! - only inside the folders the person picked for it (`plugins:setToolAccess`),
//!   never wider: a path outside them is refused, not asked about;
//! - its policy starts at **Ask** (every run asks the person) and goes no
//!   further than **Guardrails**; guardrail denials stand, and reading
//!   credentials is denied rather than asked;
//! - the shell gets a plain environment, never the engine's variables, and
//!   no chat secrets;
//! - every run and every answer is logged under the plugin's name (the plugin
//!   log and `audit/plugin-<id>.jsonl`);
//! - turning the plugin off or removing it stops its runs and says no to its
//!   waiting questions.

use crate::routes::Ctx;
use nekko_plugins::Store;
use nekko_plugins::tool_access::{RUNNABLE_TOOLS, RunPolicy, ToolAccess, secret_path};
use nekko_tools::{
    Action, Approver, BoxFuture, Cancel, ChatMode, SandboxMode, Severity, ToolCall, ToolContext, Workspace,
    classify_command, default_guardrails, execute,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::oneshot;

pub const CHANNELS: &[&str] =
    &["plugins:runTool", "plugins:toolAccess", "plugins:setToolAccess", "plugins:toolAsks", "plugins:answerToolAsk"];

/// The event a question to the person goes out on, and the one saying it was answered.
pub const ASK_EVENT: &str = "plugins:toolAsk";
pub const ASK_DONE_EVENT: &str = "plugins:toolAskDone";

/// How long a question waits for an answer before it counts as no.
const ASK_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// The most output one run returns to the plugin.
const MAX_OUTPUT: usize = 200_000;

/// What a running plugin's runs watch: cancelled when it is turned off.
static RUNS: LazyLock<Mutex<HashMap<String, Cancel>>> = LazyLock::new(Default::default);
/// Questions waiting for the person, by id.
static ASKS: LazyLock<Mutex<HashMap<String, Ask>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

struct Ask {
    plugin: String,
    view: Value,
    tx: oneshot::Sender<bool>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Stops every run a plugin started and says no to its waiting questions.
/// Called when it is turned off or removed.
pub fn stop(plugin: &str) {
    if let Some(cancel) = lock(&RUNS).remove(plugin) {
        cancel.cancel();
    }
    let asks: Vec<Ask> = {
        let mut all = lock(&ASKS);
        let ids: Vec<String> = all.iter().filter(|(_, a)| a.plugin == plugin).map(|(id, _)| id.clone()).collect();
        ids.into_iter().filter_map(|id| all.remove(&id)).collect()
    };
    for a in asks {
        let _ = a.tx.send(false);
    }
}

fn cancel_for(plugin: &str) -> Cancel {
    lock(&RUNS).entry(plugin.to_string()).or_default().clone()
}

/// The guardrails a plugin's shell runs use: the defaults, with reading
/// credentials denied instead of asked.
fn plugin_guardrails() -> Vec<nekko_tools::GuardrailRule> {
    let mut rules = default_guardrails();
    for r in &mut rules {
        if r.id == "secret-exfil" {
            r.action = Action::Deny;
            r.enabled = true;
        }
    }
    rules
}

/// Whether one of `plugin`'s questions is waiting for the person.
fn waiting(plugin: &str) -> bool {
    lock(&ASKS).values().any(|a| a.plugin == plugin)
}

/// What the first question says. A yes to it covers the guardrails' own
/// questions about the same call, so it names what they would ask about.
fn ask_reason(call: &ToolCall) -> (String, Severity) {
    let command = call.input.get("command").and_then(Value::as_str).filter(|_| call.name == "bash");
    let Some(command) = command else { return ("Run a tool".into(), Severity::Medium) };
    let decision = classify_command(command, &plugin_guardrails());
    let labels: Vec<&str> =
        decision.matches.iter().filter(|m| m.action == Action::Ask).map(|m| m.label.as_str()).collect();
    if labels.is_empty() {
        return ("Run a tool".into(), Severity::Medium);
    }
    (format!("The guardrails flag it: {}", labels.join(", ")), decision.severity.max(Severity::Medium))
}

/// The audit file a plugin's runs go to: `audit/plugin-<id>.jsonl`.
fn audit_id(plugin: &str) -> String {
    format!("plugin-{}", plugin.replace('.', "-"))
}

/// Who answers a plugin run's questions: the person, through the app.
struct PluginApprover {
    hub: crate::hub::Hub,
    data_dir: PathBuf,
    plugin: String,
    name: String,
    /// The person already said yes to this exact call (Ask policy): the
    /// guardrails' own question about it is not asked twice.
    approved: bool,
}

impl PluginApprover {
    async fn ask(&self, call: &ToolCall, reason: &str, severity: Severity) -> bool {
        let id = format!("ask_{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let view = json!({
            "id": id,
            "plugin": self.plugin,
            "name": self.name,
            "tool": call.name,
            "input": call.input,
            "reason": reason,
            "severity": severity,
        });
        let (tx, rx) = oneshot::channel();
        {
            // One question per plugin at a time: a plugin can't queue a pile
            // of them for the person to click through (#4337).
            let mut asks = lock(&ASKS);
            if asks.values().any(|a| a.plugin == self.plugin) {
                return false;
            }
            asks.insert(id.clone(), Ask { plugin: self.plugin.clone(), view: view.clone(), tx });
        }
        self.hub.publish(ASK_EVENT, view, false);
        let answer = matches!(tokio::time::timeout(ASK_TIMEOUT, rx).await, Ok(Ok(true)));
        lock(&ASKS).remove(&id);
        self.hub.publish(ASK_DONE_EVENT, json!({ "id": id, "approved": answer }), false);
        crate::audit::record(
            &self.data_dir,
            &audit_id(&self.plugin),
            json!({ "type": "approval", "callId": call.id, "tool": call.name, "severity": severity,
                    "answer": if answer { "approved" } else { "denied" }, "by": { "via": "plugin-ask" } }),
        );
        answer
    }
}

impl Approver for PluginApprover {
    fn approve<'a>(&'a self, call: &'a ToolCall, reason: &'a str, severity: Severity) -> BoxFuture<'a, bool> {
        Box::pin(async move { self.approved || self.ask(call, reason, severity).await })
    }

    /// A plugin's runs never reach past its folders.
    fn approve_folder<'a>(&'a self, _call: &'a ToolCall, _reason: &'a str, _severity: Severity) -> BoxFuture<'a, bool> {
        Box::pin(async { false })
    }
}

/// Every string in a tool's input that names a path.
fn paths_in(tool: &str, input: &Value) -> Vec<String> {
    if tool == "bash" {
        return Vec::new();
    }
    ["path", "file_path", "dir", "cwd", "pattern"]
        .iter()
        .filter_map(|k| input.get(*k).and_then(Value::as_str).map(String::from))
        .collect()
}

fn refusal(message: impl Into<String>) -> Value {
    json!({ "isError": true, "output": message.into() })
}

/// Runs one tool for `plugin`. Errors are for calls that never reach a run
/// (the plugin is off, has no folders); a run that fails or is refused
/// returns `{ isError: true, output }`.
async fn run_tool(ctx: &Ctx, data_dir: &Path, plugin: &str, tool: &str, input: Value) -> Result<Value, String> {
    let store = Store::new(data_dir);
    let p = store
        .active(nekko_plugins::safe_mode())?
        .into_iter()
        .find(|p| p.id == plugin)
        .ok_or_else(|| format!("{plugin} is not on"))?;
    if !p.permissions.iter().any(|x| x == "tools:run") {
        return Err(format!("{} can't run tools", p.name));
    }
    if !RUNNABLE_TOOLS.contains(&tool) {
        return Err(format!("{tool} is not a tool plugins can run"));
    }
    if !input.is_object() {
        return Err("the tool's input must be an object".into());
    }
    let ToolAccess { folders, policy } = store.tool_access(plugin);
    if folders.is_empty() {
        return Err(format!("Pick the folders {} may use in Settings › Plugins first", p.name));
    }
    let call =
        ToolCall { id: format!("plugin_{}", NEXT.fetch_add(1, Ordering::Relaxed)), name: tool.to_string(), input };
    let detail = crate::audit::detail(tool, &call.input);
    let log = |answer: &str, is_error: bool| {
        store.log_tool_run(&p, json!({ "tool": tool, "detail": detail, "answer": answer, "isError": is_error }));
    };

    if paths_in(tool, &call.input).iter().any(|s| secret_path(s)) {
        log("refused", true);
        return Ok(refusal("Plugins can't read or change files that hold credentials"));
    }
    if waiting(plugin) {
        log("refused", true);
        return Ok(refusal(format!("{} is still waiting for an answer to its last question", p.name)));
    }
    let cancel = cancel_for(plugin);
    let mut approver = PluginApprover {
        hub: ctx.hub.clone(),
        data_dir: data_dir.to_path_buf(),
        plugin: p.id.clone(),
        name: p.name.clone(),
        approved: false,
    };
    // A command's reach is read from its words, not fenced by the system, so
    // commands ask every time, under either policy.
    let asks = policy == RunPolicy::Ask || tool == "bash";
    if asks {
        let (reason, severity) = ask_reason(&call);
        let ok = tokio::select! {
            ok = approver.ask(&call, &reason, severity) => ok,
            _ = cancel.cancelled() => false,
        };
        if !ok {
            log("denied", true);
            return Ok(refusal("The person said no"));
        }
        approver.approved = true;
    }

    let mut tc = ToolContext::new(Arc::new(approver));
    tc.mode = ChatMode::Guardrails;
    tc.sandbox_mode = SandboxMode::WorkspaceJail;
    tc.guardrails = Some(plugin_guardrails());
    tc.workspaces = folders
        .iter()
        .enumerate()
        .map(|(i, f)| Workspace { id: format!("plugin-folder-{i}"), path: f.clone() })
        .collect();
    tc.default_cwd = folders.first().cloned();
    tc.plain_env = true;
    // Commands also run under the OS sandbox where there is one (#4337): they
    // write only to the picked folders and can't read Nekko's data or logins.
    tc.runner = Arc::new(nekko_tools::os_sandbox::SandboxRunner {
        policy: nekko_tools::os_sandbox::Policy { read: Vec::new(), write: folders.clone() },
        cache: store.data_dir_of(plugin).join("cache"),
    });
    tc.cancel = cancel;

    let started = std::time::Instant::now();
    let result = execute(&call, &tc).await;
    crate::audit::record(
        data_dir,
        &audit_id(plugin),
        json!({ "type": "tool", "callId": call.id, "tool": tool, "isError": result.is_error,
                "ms": started.elapsed().as_millis() as u64, "outputChars": result.output.chars().count(), "detail": detail }),
    );
    log(if asks { "approved" } else { "ran" }, result.is_error);
    let mut output = result.output;
    if output.len() > MAX_OUTPUT {
        let mut cut = MAX_OUTPUT;
        while !output.is_char_boundary(cut) {
            cut -= 1;
        }
        output.truncate(cut);
        output.push_str("\n[output cut]");
    }
    Ok(json!({ "isError": result.is_error, "output": output }))
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let data_dir = ctx.profiles.active_stores().1.scope.dir().to_path_buf();
    let id = || args.first().and_then(Value::as_str).map(str::to_string).ok_or("give the plugin's id");
    match channel {
        // [plugin, { tool, input }]
        "plugins:runTool" => {
            let plugin = id()?;
            let req = args.get(1).ok_or("say which tool to run")?;
            let tool = req.get("tool").and_then(Value::as_str).ok_or("say which tool to run")?;
            let input = req.get("input").cloned().unwrap_or_else(|| json!({}));
            run_tool(ctx, &data_dir, &plugin, tool, input).await
        }
        "plugins:toolAccess" => {
            let plugin = id()?;
            serde_json::to_value(Store::new(&data_dir).tool_access(&plugin)).map_err(|e| e.to_string())
        }
        // [plugin, { folders, policy }]: from Settings or the CLI, never from the plugin.
        "plugins:setToolAccess" => {
            let plugin = id()?;
            let access: ToolAccess = serde_json::from_value(args.get(1).cloned().unwrap_or_default())
                .map_err(|_| "give folders and a policy")?;
            let home = nekko_js::home_dir();
            let out = tokio::task::spawn_blocking(move || {
                Store::new(&data_dir).set_tool_access(&plugin, &access, home.as_deref())
            })
            .await
            .map_err(|e| e.to_string())??;
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "plugins:toolAsks" => Ok(Value::Array(lock(&ASKS).values().map(|a| a.view.clone()).collect())),
        // [askId, approved]
        "plugins:answerToolAsk" => {
            let ask = args.first().and_then(Value::as_str).ok_or("give the question's id")?;
            let approved = args.get(1).and_then(Value::as_bool).ok_or("say yes (true) or no (false)")?;
            let a = lock(&ASKS).remove(ask).ok_or("that question was already answered")?;
            let _ = a.tx.send(approved);
            Ok(json!({ "ok": true }))
        }
        other => Err(format!("{other} is not a plugin tools channel")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_guardrails_deny_reading_credentials() {
        let rules = plugin_guardrails();
        let r = rules.iter().find(|r| r.id == "secret-exfil").expect("the rule exists");
        assert_eq!(r.action, Action::Deny);
        let d = nekko_tools::classify_command("cat ~/.ssh/id_rsa", &rules);
        assert_eq!(d.action, Action::Deny);
    }

    #[test]
    fn only_file_tools_paths_are_checked_for_credentials() {
        assert_eq!(paths_in("read_file", &json!({ "path": ".env", "x": 1 })), [".env"]);
        assert!(paths_in("bash", &json!({ "command": "cat .env" })).is_empty());
    }

    #[test]
    fn the_first_question_names_what_the_guardrails_would_ask_about() {
        let call = |name: &str, input: Value| ToolCall { id: "c".into(), name: name.into(), input };
        assert_eq!(ask_reason(&call("bash", json!({ "command": "echo hi" }))), ("Run a tool".into(), Severity::Medium));
        assert_eq!(ask_reason(&call("write_file", json!({ "path": "a" }))).0, "Run a tool");
        let (reason, severity) = ask_reason(&call("bash", json!({ "command": "rm -rf build" })));
        assert!(reason.starts_with("The guardrails flag it: "), "{reason}");
        assert!(reason.len() > "The guardrails flag it: ".len(), "{reason}");
        assert!(severity >= Severity::Medium);
    }

    #[test]
    fn stopping_a_plugin_says_no_to_its_questions_and_cancels_its_runs() {
        let cancel = cancel_for("com.example.a");
        let (tx, mut rx) = oneshot::channel();
        lock(&ASKS).insert("ask_test".into(), Ask { plugin: "com.example.a".into(), view: json!({}), tx });
        stop("com.example.a");
        assert!(cancel.is_cancelled());
        assert_eq!(rx.try_recv(), Ok(false));
        assert!(!lock(&ASKS).contains_key("ask_test"));
    }
}
