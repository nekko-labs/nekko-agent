//! Automations from a paired phone (#5832): what a phone may send when it
//! makes, changes, stops or deletes one, and what it gets back to draw one.
//!
//! An automation keeps running after the phone is gone, with the computer's
//! connected accounts and, in a shell step, its command line. So beside the
//! Change switch and a signed proof the gate asks the owner, on the computer,
//! once per phone ([`crate::phone::Devices::automations_asked`]). This file
//! holds the rest of that boundary:
//!
//! - [`screen`] lets through known keys of the right type and nothing else, and
//!   says whether a call is nothing but turning an automation off, which never
//!   waits for the yes.
//! - [`flow_view`] leaves keys and passwords on the computer, each replaced by a
//!   `{ "hidden": true }` marker; [`prepare`] puts the stored value back when the
//!   phone returns the marker, and only into the step it came from, unchanged, so
//!   a phone can't move a key to where it could read it.
//! - [`widens`] names a change that lets an automation do more than before,
//!   which also takes the authenticator when the owner turned that on.
//!
//! The key lists and limits come from `phone-access.json` (`automations`,
//! packages/shared/src/phone-automations.ts).

use crate::phone::{Denied, denied};
use nekko_privacy::holds_secret;
/// The one set of rules, shared with automations drafted in a chat (#5804).
pub use nekko_privacy::secretish;
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

pub const ACCESS: &str = "automations:access";
pub const FLOW: &str = "automations:flow";

struct Policy {
    channels: Vec<String>,
    workflow: Vec<String>,
    task: Vec<String>,
    step: Vec<String>,
    trigger: Vec<String>,
    flow: Vec<String>,
    run: Vec<String>,
    step_run: Vec<String>,
    limits: Value,
}

/// An unreadable policy lists no key and no limit, so every call is refused.
fn policy() -> &'static Policy {
    static POLICY: OnceLock<Policy> = OnceLock::new();
    POLICY.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("phone-access.json")).unwrap_or(Value::Null);
        let list = |v: &Value| -> Vec<String> {
            v.as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
        };
        let a = &v["automations"];
        let keys = |k: &str| list(&a["keys"][k]);
        Policy {
            channels: list(&a["channels"]),
            workflow: keys("workflow"),
            task: keys("task"),
            step: keys("step"),
            trigger: keys("trigger"),
            flow: keys("flow"),
            run: keys("run"),
            step_run: keys("stepRun"),
            limits: a["limits"].clone(),
        }
    })
}

fn limit(key: &str) -> usize {
    policy().limits[key].as_u64().unwrap_or(0) as usize
}

/// After *Not now* or *Take back*, how long the computer does not ask again.
pub fn ask_again_ms() -> f64 {
    limit("askAgainMs") as f64
}

/// Whether `channel` changes an automation, and so needs the owner's yes.
pub fn is_change(channel: &str) -> bool {
    policy().channels.iter().any(|c| c == channel)
}

/* ------------------------------ what a phone sends ------------------------------ */

/// A phone's call, its arguments checked.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub args: Vec<Value>,
    /// Nothing but turning an automation off or pausing it: never waits for the yes.
    pub off: bool,
}

type Check = Result<(), String>;

fn need(ok: bool, what: &str) -> Check {
    if ok { Ok(()) } else { Err(what.to_string()) }
}

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Free text: an instruction, a command, a parameter.
fn text(v: &Value) -> bool {
    v.as_str().is_some_and(|s| len16(s) <= limit("textChars"))
}

/// One line: a name, a filter, a channel.
fn line(v: &Value) -> bool {
    v.as_str().is_some_and(|s| len16(s) <= limit("nameChars") && !s.chars().any(char::is_control))
}

fn id_ok(v: &Value) -> bool {
    line(v) && v.as_str().is_some_and(|s| !s.trim().is_empty())
}

fn one_of(v: &Value, list: &[&str]) -> bool {
    v.as_str().is_some_and(|s| list.contains(&s))
}

fn positive(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n > 0.0)
}

fn lines(v: &Value) -> bool {
    v.as_array().is_some_and(|a| a.len() <= limit("listItems") && a.iter().all(line))
}

fn keys_in(o: &Map<String, Value>, allowed: &[String], what: &str) -> Check {
    match o.keys().find(|k| !allowed.contains(k)) {
        Some(k) => Err(format!("{what} {}", crate::hello::cut16(k, 60))),
        None => Ok(()),
    }
}

/// `{ "hidden": true, "hint"?: string }`: a value the computer kept.
fn is_hidden(v: &Value) -> bool {
    v.as_object().is_some_and(|o| {
        o.get("hidden") == Some(&Value::Bool(true))
            && o.iter().all(|(k, v)| k == "hidden" || (k == "hint" && v.is_string()))
    })
}

fn transition(v: &Value) -> bool {
    let Some(o) = v.as_object() else { return false };
    match o.get("goto").and_then(Value::as_str) {
        Some("next" | "end" | "fail") => o.len() == 1,
        Some("step") => o.len() == 2 && o.get("stepId").is_some_and(id_ok),
        _ => false,
    }
}

fn conditions(v: &Value) -> bool {
    v.as_array().is_some_and(|a| {
        a.len() <= limit("listItems")
            && a.iter().all(|c| {
                c.as_object().is_some_and(|o| o.len() == 2 && o.get("value").is_some_and(text))
                    && c.get("in")
                        .and_then(Value::as_array)
                        .is_some_and(|l| l.len() <= limit("listItems") && l.iter().all(text))
            })
    })
}

fn step(v: &Value) -> Check {
    let o = v.as_object().ok_or("step")?;
    keys_in(o, &policy().step, "step field")?;
    need(o.get("id").is_some_and(id_ok), "step id")?;
    need(o.get("kind").is_some_and(|k| one_of(k, &["prompt", "skill", "workflow", "shell", "action"])), "step kind")?;
    need(o.contains_key("name") && o.contains_key("run"), "step name and run")?;
    for (k, v) in o {
        let ok = match k.as_str() {
            "id" | "kind" => true,
            _ if HIDEABLE.contains(&k.as_str()) && is_hidden(v) => true,
            "name" => line(v),
            "run" | "with" | "args" | "cwd" => text(v),
            "params" => v.as_object().is_some_and(|p| {
                p.len() <= limit("listItems") && p.iter().all(|(k, v)| line(&json!(k)) && (text(v) || is_hidden(v)))
            }),
            "providerId" | "modelId" => line(v),
            "retries" => v.as_u64().is_some_and(|n| n <= 100),
            "timeoutSec" => positive(v),
            "continueOnError" => v.is_boolean(),
            "onSuccess" | "onFailure" => transition(v),
            "tools" => one_of(v, &["none"]),
            "allowedTools" => lines(v),
            "when" => conditions(v),
            _ => false,
        };
        need(ok, &format!("step {k}"))?;
    }
    Ok(())
}

fn trigger(v: &Value) -> Check {
    let o = v.as_object().ok_or("trigger")?;
    for (k, v) in o {
        // What the computer said about a webhook, sent back; `prepare` drops it.
        if k == "hasSecret" {
            need(v == &Value::Bool(true), "trigger hasSecret")?;
            continue;
        }
        need(policy().trigger.contains(k), &format!("trigger field {}", crate::hello::cut16(k, 60)))?;
        let ok = match k.as_str() {
            "id" => id_ok(v),
            "kind" => one_of(v, &["manual", "schedule", "cli", "slack", "git", "connector", "webhook"]),
            "enabled" | "includeDrafts" => v.is_boolean(),
            "intervalMs" | "pollIntervalMs" | "runAt" | "startAt" => positive(v),
            "events" | "branches" => lines(v),
            _ => line(v) || is_hidden(v),
        };
        need(ok, &format!("trigger {k}"))?;
    }
    need(o.contains_key("id") && o.contains_key("kind"), "trigger id and kind")
}

/// Every id once: a value put back by id must have one place to go.
fn unique(list: &[Value], what: &str) -> Check {
    let mut ids: Vec<&str> = list.iter().filter_map(|v| v["id"].as_str()).collect();
    ids.sort_unstable();
    need(ids.windows(2).all(|w| w[0] != w[1]), what)
}

fn list(v: &Value, max: &str, what: &str, each: fn(&Value) -> Check) -> Check {
    let a = v.as_array().filter(|a| a.len() <= limit(max)).ok_or(what)?;
    a.iter().try_for_each(each)?;
    unique(a, &format!("{what} ids"))
}

fn run_policy(v: &Value) -> bool {
    v.is_null() || one_of(v, &["idle", "lowPriority", "always"])
}

fn workflow_fields(v: &Value) -> Check {
    let o = v.as_object().ok_or("automation")?;
    keys_in(o, &policy().workflow, "automation field")?;
    for (k, v) in o {
        let ok = match k.as_str() {
            "name" | "category" => line(v),
            "description" => v.is_null() || text(v),
            "enabled" => v.is_boolean(),
            "workspaceId" | "providerId" | "modelId" => v.is_null() || line(v),
            "localModelOnly" | "prCheckout" => v.is_null() || v.is_boolean(),
            "notify" => one_of(v, &["failure", "always", "off"]),
            "toolAccess" => v.is_null() || one_of(v, &["none", "read", "allowlist", "workspace"]),
            "runPolicy" => run_policy(v),
            "steps" => {
                list(v, "steps", "steps", step)?;
                true
            }
            "triggers" => {
                list(v, "triggers", "triggers", trigger)?;
                true
            }
            _ => false,
        };
        need(ok, k)?;
    }
    Ok(())
}

fn task_fields(v: &Value, patch: bool) -> Check {
    let o = v.as_object().ok_or("task")?;
    for (k, v) in o {
        let ok = match k.as_str() {
            "status" if patch => one_of(v, &["active", "paused"]),
            k if !policy().task.iter().any(|a| a == k) => {
                return Err(format!("task field {}", crate::hello::cut16(k, 60)));
            }
            "title" => line(v),
            "kind" => one_of(v, &["scheduled", "recurring", "background"]),
            "prompt" | "condition" => text(v),
            "workspaceId" | "providerId" | "modelId" => v.is_null() || line(v),
            "runAt" | "intervalMs" => positive(v),
            "keepAlive" => one_of(v, &["forever", "until"]),
            "runPolicy" => run_policy(v),
            _ => false,
        };
        need(ok, k)?;
    }
    Ok(())
}

/// A phone's call: known keys of the right type, or `value-invalid` with what was wrong.
pub fn screen(channel: &str, args: &Value) -> Result<Call, Denied> {
    let bad = |what: String| denied("value-invalid", what);
    let list = args.as_array().ok_or_else(|| bad("arguments".into()))?;
    if serde_json::to_string(args).map_or(true, |s| s.len() > limit("callBytes")) {
        return Err(bad("too long".into()));
    }
    let count = match channel {
        "workflow:create" | "task:create" | "workflow:delete" | "workflow:cancel" | "task:delete" => 1,
        "workflow:update" | "task:update" => 2,
        _ => return Err(denied("channel-denied", channel)),
    };
    if list.len() != count {
        return Err(bad("arguments".into()));
    }
    let mut off = false;
    if channel.ends_with(":create") {
        let (key, checked) = if channel == "task:create" {
            ("title", task_fields(&list[0], false))
        } else {
            ("name", workflow_fields(&list[0]))
        };
        checked.map_err(bad)?;
        need(list[0].get(key).is_some(), key).map_err(bad)?;
        if channel == "task:create" {
            need(list[0].get("kind").is_some() && list[0].get("prompt").is_some(), "kind and prompt").map_err(bad)?;
        }
    } else {
        need(id_ok(&list[0]), "id").map_err(bad)?;
    }
    if channel == "workflow:update" {
        workflow_fields(&list[1]).map_err(bad)?;
        off = list[1] == json!({ "enabled": false });
    }
    if channel == "task:update" {
        task_fields(&list[1], true).map_err(bad)?;
        off = list[1] == json!({ "status": "paused" });
    }
    Ok(Call { args: list.clone(), off })
}

/// `automations:flow [workflowId]`: the id.
pub fn flow_id(args: &Value) -> Result<&str, Denied> {
    args.as_array()
        .filter(|a| a.len() == 1 && id_ok(&a[0]))
        .and_then(|a| a[0].as_str())
        .ok_or_else(|| denied("value-invalid", "automation id"))
}

/// The workflow `id` in a `workflows:list` reply.
pub fn find<'a>(snapshot: &'a Value, id: &str) -> Option<&'a Value> {
    snapshot["workflows"].as_array()?.iter().find(|w| w["id"].as_str() == Some(id))
}

/* ------------------------------ keys and passwords ------------------------------ */

/// The step fields that may be sent as a marker instead of their value (and each of `params`).
const HIDEABLE: &[&str] = &["name", "run", "with", "args", "cwd", "allowedTools", "when"];

/// What a step does and where: fixed from a phone while the step keeps a hidden value.
const DOES: &[&str] =
    &["kind", "run", "with", "args", "params", "cwd", "providerId", "modelId", "tools", "allowedTools", "when"];

/// What stands in a name or a description for one that looks like it holds a key.
const HIDDEN_TEXT: &str = "[hidden]";

/// Output and errors: each line that looks like it holds a key replaced, then cut.
fn clean(s: &str) -> String {
    let mut out = String::new();
    let mut at = 0;
    for span in nekko_privacy::scan(s, &|k| k == nekko_privacy::Kind::Secret, &[], &[]) {
        out.push_str(&s[at..span.start]);
        out.push_str("[hidden]");
        at = span.end;
    }
    out.push_str(&s[at..]);
    let lines: Vec<&str> = out.split('\n').map(|l| if secretish(l) { "[hidden]" } else { l }).collect();
    crate::hello::cut16(&lines.join("\n"), limit("outputChars")).to_string()
}

/// A webhook's address is itself the key to it, so only the host is shown.
fn url_param(step: &Value, key: &str) -> bool {
    key == "url" && step["kind"] == "action" && step["run"] == "webhook.post"
}

fn hidden(hint: Option<&str>) -> Value {
    match hint {
        Some(h) => json!({ "hidden": true, "hint": h }),
        None => json!({ "hidden": true }),
    }
}

fn host_of(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?.rsplit('@').next()?;
    (!host.is_empty() && !secretish(host)).then_some(host)
}

/* ------------------------------ what a phone gets ------------------------------ */

fn step_view(s: &Value) -> Value {
    let mut out = crate::phone_views::pick_keys(s, &policy().step);
    for (k, v) in &mut out {
        if k == "params" {
            for (name, p) in v.as_object_mut().into_iter().flatten() {
                if url_param(s, name) {
                    *p = hidden(p.as_str().and_then(host_of));
                } else if holds_secret(p) {
                    *p = hidden(None);
                }
            }
        } else if HIDEABLE.contains(&k.as_str()) && holds_secret(v) {
            *v = hidden(None);
        }
    }
    Value::Object(out)
}

fn trigger_view(t: &Value) -> Value {
    let mut out = crate::phone_views::pick_keys(t, &policy().trigger);
    for (k, v) in &mut out {
        if v.is_string() && !matches!(k.as_str(), "id" | "kind") && holds_secret(v) {
            *v = hidden(None);
        }
    }
    if nekko_js::truthy(t.get("webhookSecret")) {
        out.insert("hasSecret".into(), json!(true));
    }
    Value::Object(out)
}

/// One automation as a phone draws it: its steps and triggers, without a key,
/// a password or a webhook's secret.
pub fn workflow_view(w: &Value) -> Value {
    shown(w, &policy().flow)
}

/// An automation drafted in a chat (#5804, `toolResult.automation`) as a phone
/// gets it, for its card. Only a new one, with the fields a phone may send, so
/// `workflow:create` takes the draft as it came; one that holds a hidden value
/// is refused there. A change is answered on the computer, so it is not sent.
pub fn draft_view(proposal: &Value) -> Option<Value> {
    if proposal["kind"] != "new" || !proposal["draft"].is_object() {
        return None;
    }
    let mut out =
        json!({ "kind": "new", "at": proposal["at"], "draft": shown(&proposal["draft"], &policy().workflow) });
    if let Some(why) = proposal.get("refused").filter(|v| v.is_string()) {
        out["refused"] = why.clone();
    }
    Some(out)
}

/// A phone's `automationAnswers`: what the person did with drafts, by tool-call
/// id. A phone turns a new one on or sets it aside; it keeps no change.
pub fn answers_ok(v: &Value) -> bool {
    v.as_object().is_some_and(|o| {
        (1..=limit("answers")).contains(&o.len())
            && o.iter().all(|(call, a)| {
                id_ok(&json!(call))
                    && one_of(&a["did"], &["on", "dismissed"])
                    && a.as_object()
                        .is_some_and(|a| a.iter().all(|(k, v)| k == "did" || (k == "workflowId" && id_ok(v))))
            })
    })
}

fn shown(w: &Value, keys: &[String]) -> Value {
    if !w.is_object() {
        return Value::Null;
    }
    let mut out = crate::phone_views::pick_keys(w, keys);
    for k in ["name", "description"] {
        if let Some(Value::String(s)) = out.get(k)
            && secretish(s)
        {
            out.insert(k.into(), json!(HIDDEN_TEXT));
        }
    }
    let each = |k: &str, view: fn(&Value) -> Value| -> Value {
        Value::Array(w[k].as_array().into_iter().flatten().map(view).collect())
    };
    out.insert("steps".into(), each("steps", step_view));
    out.insert("triggers".into(), each("triggers", trigger_view));
    Value::Object(out)
}

fn run_view(r: &Value) -> Value {
    let words = |o: &mut Map<String, Value>, keys: &[&str]| {
        for k in keys {
            if let Some(Value::String(s)) = o.get(*k) {
                let s = clean(s);
                o.insert((*k).into(), json!(s));
            }
        }
    };
    let mut out = crate::phone_views::pick_keys(r, &policy().run);
    words(&mut out, &["message", "triggerLabel"]);
    let steps = r["steps"].as_array().map_or(&[][..], Vec::as_slice);
    let steps = &steps[steps.len().saturating_sub(limit("runSteps"))..];
    let steps = steps.iter().map(|s| {
        let mut o = crate::phone_views::pick_keys(s, &policy().step_run);
        words(&mut o, &["output", "error"]);
        Value::Object(o)
    });
    out.insert("steps".into(), Value::Array(steps.collect()));
    Value::Object(out)
}

/// `automations:flow`: the automation and its newest runs, or null.
pub fn flow_view(snapshot: &Value, id: &str) -> Value {
    let Some(w) = find(snapshot, id) else { return Value::Null };
    let runs = snapshot["runs"].as_array().into_iter().flatten();
    let runs = runs.filter(|r| r["workflowId"].as_str() == Some(id)).take(limit("runs")).map(run_view);
    json!({ "workflow": workflow_view(w), "runs": runs.collect::<Vec<_>>() })
}

/* ------------------------------ what the computer runs ------------------------------ */

/// Whether a new automation from a phone holds something the phone was not shown.
fn has_hidden(fields: &Value) -> bool {
    fn marker(v: &Value) -> bool {
        is_hidden(v)
            || match v {
                Value::Array(a) => a.iter().any(marker),
                Value::Object(o) => o.values().any(marker),
                _ => false,
            }
    }
    ["name", "description"].iter().any(|k| fields[*k] == HIDDEN_TEXT) || marker(fields)
}

fn stored<'a>(was: Option<&'a Value>, list: &str, id: &Value) -> Option<&'a Value> {
    was?[list].as_array()?.iter().find(|x| &x["id"] == id)
}

/// Put back what the phone was not shown. A step that gets a hidden value back
/// must do exactly what the stored one does.
fn restore_step(s: &mut Value, was: Option<&Value>) -> Check {
    let id = s["id"].as_str().unwrap_or_default().to_string();
    let lost = || format!("step {} hidden value", crate::hello::cut16(&id, 60));
    let mut restored = false;
    let Some(o) = s.as_object_mut() else { return Err(lost()) };
    for (k, v) in o.iter_mut() {
        if k == "params" {
            for (name, p) in v.as_object_mut().into_iter().flatten() {
                if is_hidden(p) {
                    *p = was.and_then(|w| w["params"].get(name)).cloned().ok_or_else(lost)?;
                    restored = true;
                }
            }
        } else if is_hidden(v) {
            *v = was.and_then(|w| w.get(k)).cloned().ok_or_else(lost)?;
            restored = true;
        }
    }
    let Some(was) = was else { return Ok(()) };
    if restored && DOES.iter().any(|k| s[*k] != was[*k]) {
        return Err(format!(
            "step {} keeps a hidden value, so only the computer can change it",
            crate::hello::cut16(&id, 60)
        ));
    }
    keep_unknown(s, was, &policy().step);
    Ok(())
}

/// A stored field the phone does not know about stays as it is.
fn keep_unknown(new: &mut Value, was: &Value, known: &[String]) {
    if let (Some(o), Some(w)) = (new.as_object_mut(), was.as_object()) {
        for (k, v) in w {
            if !known.contains(k) && !o.contains_key(k) {
                o.insert(k.clone(), v.clone());
            }
        }
    }
}

fn restore_trigger(t: &mut Value, was: Option<&Value>, secret: &dyn Fn() -> String) -> Check {
    // A trigger that became another kind starts afresh.
    let was = was.filter(|w| w["kind"] == t["kind"]);
    let Some(o) = t.as_object_mut() else { return Err("trigger".into()) };
    o.shift_remove("hasSecret");
    for (k, v) in o.iter_mut() {
        if is_hidden(v) {
            *v = was.and_then(|w| w.get(k)).cloned().ok_or_else(|| format!("trigger {k} hidden value"))?;
        }
    }
    match was {
        Some(was) => keep_unknown(t, was, &policy().trigger),
        // The secret is made here and read here: the phone only learns there is one.
        None if t["kind"] == "webhook" => t["webhookSecret"] = json!(secret()),
        None => {}
    }
    Ok(())
}

/// The fields the computer saves for a phone's `workflow:create` (`was` is
/// `None`) or `workflow:update`: hidden values put back, webhook secrets kept or made.
pub fn prepare(was: Option<&Value>, mut fields: Value, secret: &dyn Fn() -> String) -> Result<Value, Denied> {
    let bad = |what: String| denied("value-invalid", what);
    // Nothing is stored to put back: a draft with a hidden value is turned on where the value is.
    if was.is_none() && has_hidden(&fields) {
        return Err(bad("this holds a hidden value, so only the computer can turn it on".into()));
    }
    for s in fields.get_mut("steps").and_then(Value::as_array_mut).into_iter().flatten() {
        let old = stored(was, "steps", &s["id"]);
        restore_step(s, old).map_err(bad)?;
    }
    for t in fields.get_mut("triggers").and_then(Value::as_array_mut).into_iter().flatten() {
        let old = stored(was, "triggers", &t["id"]);
        restore_trigger(t, old, secret).map_err(bad)?;
    }
    Ok(fields)
}

/// The rank of `read`.
const READS: usize = 1;

/// `WorkflowToolAccess`, from least to most; not set is the whole workspace.
fn access_rank(w: &Value) -> usize {
    ["none", "read", "allowlist"].iter().position(|a| w["toolAccess"] == **a).unwrap_or(3)
}

/// What the steps do, in order: everything but their names, retries and time limits.
fn acts(w: &Value) -> Vec<Map<String, Value>> {
    let steps = w["steps"].as_array().into_iter().flatten().filter_map(Value::as_object);
    let does = |(k, v): &(&String, &Value)| !v.is_null() && !["name", "retries", "timeoutSec"].contains(&k.as_str());
    steps.map(|s| s.iter().filter(does).map(|(k, v)| (k.clone(), v.clone())).collect()).collect()
}

/// The triggers whose words reach the steps (`{{trigger.text}}`), on or off.
fn events(w: &Value) -> Vec<Map<String, Value>> {
    let all = w["triggers"].as_array().into_iter().flatten().filter_map(Value::as_object);
    let says = |t: &&Map<String, Value>| !t.get("kind").is_some_and(|k| k == "schedule" || k == "manual");
    let what = |(k, v): &(&String, &Value)| !v.is_null() && *k != "enabled";
    all.filter(says).map(|t| t.iter().filter(what).map(|(k, v)| (k.clone(), v.clone())).collect()).collect()
}

/// Whether the change lets an automation do more on the computer than it did:
/// more tools, a local-only automation let onto the internet, a pull request
/// run outside its own checkout, or a new address others can start it from.
///
/// One that already runs commands, starts another automation or has more than
/// reading tools does something new whenever its steps or its folder change: a
/// command is filled in from the steps before it (`{{steps.a.output}}`), so an
/// edit to any of them can change what runs. The automation's own name and what
/// triggers it are filled in too, so for a command those count as well.
///
/// A new automation is measured against one that only reads.
pub fn widens(was: Option<&Value>, fields: &Value) -> bool {
    let nothing = json!({ "toolAccess": "read", "steps": [], "triggers": [] });
    let old = was.unwrap_or(&nothing);
    let mut new = if was.is_some() { old.clone() } else { json!({}) };
    if let (Some(n), Some(f)) = (new.as_object_mut(), fields.as_object()) {
        n.extend(f.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    let on = |w: &Value, k: &str| w[k] == Value::Bool(true);
    if access_rank(&new) > access_rank(old)
        || ["localModelOnly", "prCheckout"].iter().any(|k| on(old, k) && !on(&new, k))
    {
        return true;
    }
    let runs = new["steps"].as_array().into_iter().flatten().any(|s| s["kind"] == "shell" || s["kind"] == "workflow");
    if (runs || access_rank(&new) > READS) && (new["workspaceId"] != old["workspaceId"] || acts(&new) != acts(old)) {
        return true;
    }
    if runs {
        let had = events(old);
        if new["name"] != old["name"] || events(&new).iter().any(|t| !had.contains(t)) {
            return true;
        }
    }
    let steps = new["steps"].as_array().into_iter().flatten().any(|s| {
        let was = stored(Some(old), "steps", &s["id"]).unwrap_or(&Value::Null);
        let had = was["allowedTools"].as_array().map_or(&[][..], Vec::as_slice);
        let tools = s["allowedTools"].as_array().into_iter().flatten().any(|t| !had.contains(t));
        tools || (was["tools"] == "none" && s["tools"] != "none")
    });
    let webhooks = new["triggers"].as_array().into_iter().flatten().any(|t| {
        t["kind"] == "webhook" && stored(Some(old), "triggers", &t["id"]).is_none_or(|w| w["kind"] != "webhook")
    });
    steps || webhooks
}

/// A phone's `task:update` of an automation made in a chat (#5803), as the
/// `workflow:update` it amounts to, so [`prepare`] and [`widens`] judge both alike.
pub fn task_fields_of(was: &Value, patch: &Value) -> Value {
    let mut out = Map::new();
    for (from, to) in [("title", "name"), ("workspaceId", "workspaceId")] {
        if let Some(v) = patch.get(from) {
            out.insert(to.into(), v.clone());
        }
    }
    if let Some(prompt) = patch.get("prompt").filter(|p| **p != was["steps"][0]["run"]) {
        let mut steps: Vec<Value> = was["steps"].as_array().into_iter().flatten().map(step_view).collect();
        if let Some(first) = steps.first_mut() {
            first["run"] = prompt.clone();
        }
        out.insert("steps".into(), Value::Array(steps));
    }
    Value::Object(out)
}

/// Whether a `task:update` gives a task something new to do. A task has every
/// tool of its folder, so new words, a new end condition or another folder
/// count; its times, its name and turning it back on do not. `was` is null for
/// a task the computer does not have.
pub fn task_widens(was: &Value, patch: &Value) -> bool {
    ["prompt", "condition", "workspaceId"].iter().any(|k| patch.get(k).is_some_and(|v| *v != was[*k]))
}

/// A new webhook secret: 32 random bytes, hex.
pub fn new_secret() -> String {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).expect("the OS random source is available");
    raw.iter().map(|b| format!("{b:02x}")).collect()
}
