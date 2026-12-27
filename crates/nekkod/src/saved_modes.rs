//! Saved modes for a paired phone (decision 0187, issue #5135):
//! `savedModes:apply(chatId, modeId)` and `savedModes:edit(op)`.
//!
//! A phone never assembles a mode's settings: this builds them from the
//! computer's own list, the way the desktop Mode panel does
//! (`modePanelActions` in apps/desktop), and writes them through the same
//! `session:setOptions` and settings store, so the saved-mode sync
//! (`reusable.rs`) sees every change. The gate (`nekko-remote/src/phone_modes.rs`)
//! has checked the request's shape and whether a signed Change proof came with
//! it; this checks again what it can (`requireProof`).
//!
//! The pure parts mirror `packages/shared/src/saved-modes.ts`:
//! `sessionModeOptions`, `sessionPatchForMode`, `modePatchSkips`, `newSavedModeId`.

use crate::routes::Ctx;
use serde_json::{Map, Value, json};

/// One change to the saved list, made under the settings lock.
type ListEdit = Box<dyn FnOnce(&mut Vec<Value>) -> Result<(), String> + Send>;

pub const CHANNELS: &[&str] = &["savedModes:apply", "savedModes:edit"];

/// Provider kinds that run on this machine (`LOCAL_PROVIDER_KINDS`).
const LOCAL_KINDS: &[&str] = &["llamacpp", "ollama", "lmstudio", "vllm"];
/// Kinds that run the chat's tools themselves, so code mode never applies (`isExternalEngine`).
const EXTERNAL_KINDS: &[&str] = &["claude-code", "acp-agent"];

fn starters() -> Vec<Value> {
    serde_json::from_str(nekko_store::STARTER_MODES).unwrap_or_default()
}

/// The saved modes as the app reads them: stored, else the starters.
fn effective(settings: &Value) -> Vec<Value> {
    match settings.get("savedModes") {
        Some(Value::Array(list)) => list.clone(),
        _ => starters(),
    }
}

fn truthy(v: Option<&Value>) -> bool {
    nekko_js::truthy(v)
}

fn sorted_list(v: Option<&Value>) -> Value {
    let mut list: Vec<String> =
        v.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
    list.sort();
    json!(list)
}

fn model_scope(session: &Value) -> Option<&'static str> {
    if truthy(session.get("offline")) {
        Some("local")
    } else if truthy(session.get("cloudOnly")) {
        Some("cloud")
    } else if truthy(session.get("autoModel")) && truthy(session.get("autoProviderSwitch")) {
        Some("fusion")
    } else {
        None
    }
}

fn exec_mode(session: &Value) -> Value {
    nekko_store::execution_mode(session.as_object())
}

/// `sessionModeOptions(session, settings)`, with a Claude Code or agent-app chat saying nothing of code mode.
fn session_options(session: &Value, settings: &Value, external: bool, kept: Option<&Value>) -> Value {
    let execution = exec_mode(session);
    let sandbox = execution == "sandbox";
    let mode = if sandbox {
        json!("ask")
    } else {
        session
            .get("mode")
            .filter(|v| !v.is_null())
            .or_else(|| settings.get("defaultChatMode").filter(|v| !v.is_null()))
            .cloned()
            .unwrap_or(json!("guardrails"))
    };
    let mut o = Map::new();
    o.insert("executionMode".into(), execution);
    o.insert("mode".into(), mode);
    o.insert("offline".into(), json!(truthy(session.get("offline"))));
    o.insert("incognito".into(), json!(truthy(session.get("incognito"))));
    o.insert("disabledTools".into(), sorted_list(session.get("disabledTools")));
    o.insert(
        "approachSkills".into(),
        session.get("approachSkills").filter(|v| v.is_array()).cloned().unwrap_or(json!([])),
    );
    let effort = session
        .get("effort")
        .filter(|v| !v.is_null())
        .or_else(|| settings.get("effort").filter(|v| !v.is_null()))
        .filter(|v| truthy(Some(v)));
    if let Some(e) = effort {
        o.insert("effort".into(), e.clone());
    }
    o.insert("disabledMcpServers".into(), sorted_list(session.get("disabledMcpServers")));
    o.insert("disabledConnectors".into(), sorted_list(session.get("disabledConnectors")));
    if let Some(m) = model_scope(session) {
        o.insert("models".into(), json!(m));
    }
    o.insert("memory".into(), session.get("memory").filter(|v| !v.is_null()).cloned().unwrap_or(json!("all")));
    o.insert("guidance".into(), session.get("guidance").filter(|v| !v.is_null()).cloned().unwrap_or(json!("rules")));
    if let Some(v) = session.get("orchestrationMode").filter(|v| truthy(Some(v))) {
        o.insert("orchestrationMode".into(), v.clone());
    }
    let approach = if external { kept } else { session.get("toolApproach").filter(|v| truthy(Some(v))) };
    if let Some(v) = approach {
        o.insert("toolApproach".into(), v.clone());
    }
    Value::Object(o)
}

/// `sessionPatchForMode(options, { cloudModel })`.
fn patch_for_mode(options: &Value, cloud_model: bool) -> Map<String, Value> {
    let get = |k: &str| options.get(k).filter(|v| !v.is_null());
    let exec = get("executionMode").cloned().unwrap_or(Value::Null);
    let mut p = Map::new();
    p.insert("gitIsolation".into(), json!(exec == "worktree"));
    p.insert("executionMode".into(), exec);
    if let Some(m) = get("mode") {
        p.insert("mode".into(), m.clone());
    }
    let offline = truthy(get("offline"));
    if !(cloud_model && offline) {
        p.insert("offline".into(), json!(offline));
    }
    p.insert("incognito".into(), json!(truthy(get("incognito"))));
    p.insert("disabledTools".into(), get("disabledTools").filter(|v| v.is_array()).cloned().unwrap_or(json!([])));
    for k in ["effort"] {
        if let Some(v) = get(k).filter(|v| truthy(Some(v))) {
            p.insert(k.into(), v.clone());
        }
    }
    for k in ["disabledMcpServers", "disabledConnectors", "approachSkills"] {
        if let Some(v) = get(k).filter(|v| v.is_array()) {
            p.insert(k.into(), v.clone());
        }
    }
    match get("models").and_then(Value::as_str) {
        Some("cloud") if cloud_model => {
            p.insert("cloudOnly".into(), json!(true));
        }
        Some("fusion") => {
            p.insert("cloudOnly".into(), json!(false));
            p.insert("autoModel".into(), json!(true));
            p.insert("autoProviderSwitch".into(), json!(true));
        }
        Some("local") => {
            p.insert("cloudOnly".into(), json!(false));
        }
        _ => {}
    }
    for k in ["memory", "guidance", "orchestrationMode", "toolApproach"] {
        if let Some(v) = get(k).filter(|v| truthy(Some(v))) {
            p.insert(k.into(), v.clone());
        }
    }
    p
}

/// `modePatchSkips`: what the patch had to leave as it was for this chat's model.
fn patch_skips(options: &Value, cloud_model: bool) -> Option<&'static str> {
    let offline = truthy(options.get("offline"));
    if cloud_model && offline && options.get("executionMode").and_then(Value::as_str) != Some("sandbox") {
        return Some("offline");
    }
    if !cloud_model && options.get("models").and_then(Value::as_str) == Some("cloud") {
        return Some("cloudOnly");
    }
    None
}

/// `newSavedModeId(name, modes)`.
fn new_mode_id(name: &str, modes: &[Value]) -> String {
    let mut base = String::new();
    let mut gap = false;
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if gap && !base.is_empty() {
                base.push('-');
            }
            gap = false;
            base.push(c);
        } else {
            gap = true;
        }
    }
    if base.is_empty() {
        base = "mode".into();
    }
    let taken = |id: &str| modes.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id));
    let (mut id, mut n) = (base.clone(), 2);
    while taken(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// The provider kind that runs the chat: its own pick, else the saved default.
fn provider_kind(session: &Value, settings: &Value) -> Option<String> {
    let id = session
        .get("providerId")
        .filter(|v| truthy(Some(v)))
        .or_else(|| settings.get("defaultProviderId").filter(|v| truthy(Some(v))))?;
    let providers = settings.get("providers")?.as_array()?;
    providers.iter().find(|p| p.get("id") == Some(id))?.get("kind")?.as_str().map(str::to_string)
}

fn is_cloud_model(kind: Option<&str>) -> bool {
    kind.is_none_or(|k| !LOCAL_KINDS.contains(&k))
}

fn is_external(kind: Option<&str>) -> bool {
    kind.is_some_and(|k| EXTERNAL_KINDS.contains(&k))
}

fn current_differs(key: &str, next: &Value, session: &Value) -> bool {
    let flag = |k: &str| truthy(session.get(k));
    match key {
        "executionMode" => *next != exec_mode(session),
        "gitIsolation" => {
            let now = session.get("gitIsolation").and_then(Value::as_bool).unwrap_or(exec_mode(session) == "worktree");
            next.as_bool() != Some(now)
        }
        "offline" | "incognito" | "cloudOnly" => truthy(Some(next)) != flag(key),
        "disabledTools" | "disabledMcpServers" | "disabledConnectors" => {
            sorted_list(Some(next)) != sorted_list(session.get(key))
        }
        "memory" => next != session.get("memory").filter(|v| !v.is_null()).unwrap_or(&json!("all")),
        "guidance" => next != session.get("guidance").filter(|v| !v.is_null()).unwrap_or(&json!("rules")),
        _ => session.get(key) != Some(next),
    }
}

/// Whether applying `patch` raises the chat's approvals or changes a guarded option (what the gate's
/// `mode_raise` asks of `session:setOptions`, judged on what would really change).
fn needs_proof(patch: &Map<String, Value>, session: &Value, settings: &Value) -> bool {
    raises(patch, session, settings)
        || nekko_remote::phone::policy()
            .guarded_option_keys
            .iter()
            .any(|k| patch.get(k).is_some_and(|v| current_differs(k, v, session)))
}

/// Whether applying `patch` raises the chat's mode (its own, else the default): a step-up from a phone.
fn raises(patch: &Map<String, Value>, session: &Value, settings: &Value) -> bool {
    let Some(next) = patch.get("mode").and_then(Value::as_str) else { return false };
    let current = session.get("mode").and_then(Value::as_str).or_else(|| default_mode(settings));
    nekko_remote::phone::raises_mode(Some(next), current)
}

fn default_mode(settings: &Value) -> Option<&str> {
    settings.get("defaultChatMode").and_then(Value::as_str)
}

/// Whether an edit lets a chat do more than before: what a new chat starts with (the starred mode's, else the
/// default) goes up, or the changed mode's own does, for the next person who puts a chat in it.
/// `from` is the chat's settings as a mode, for the two operations that take them.
fn edit_raises(op: &Value, settings: &Value, from: Option<&Value>) -> bool {
    let modes = effective(settings);
    let mode_of = |id: Option<&str>| {
        let m = modes.iter().find(|m| id.is_some() && m.get("id").and_then(Value::as_str) == id)?;
        m["options"].get("mode").and_then(Value::as_str)
    };
    let star = settings.get("defaultSavedModeId").and_then(Value::as_str);
    let new_chat = |id: Option<&str>| mode_of(id).or_else(|| default_mode(settings));
    let id = op.get("modeId").and_then(Value::as_str);
    let taken = from.and_then(|o| o.get("mode")).and_then(Value::as_str);
    let (next, current) = match op.get("kind").and_then(Value::as_str) {
        Some("star") => (new_chat(id), new_chat(star)),
        Some("delete") if id == star => (default_mode(settings), new_chat(star)),
        Some("saveFromChat") if op.get("star") == Some(&Value::Bool(true)) => (taken, new_chat(star)),
        Some("updateFromChat") => (taken, new_chat(id)),
        _ => return false,
    };
    // An unset default is what `raises_mode` reads for no current mode.
    let next = next.unwrap_or(nekko_remote::phone::policy().mode_fallback.as_str());
    nekko_remote::phone::raises_mode(Some(next), current)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

async fn chat(ctx: &Ctx, id: &str) -> Result<Value, String> {
    let (store, id) = (ctx.sessions_of(id), id.to_string());
    blocking(move || store.meta(&id))
        .await?
        .map(nekko_store::Meta::into_value)
        .ok_or_else(|| "Session not found".to_string())
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "savedModes:apply" => apply(ctx, args).await,
        _ => edit(ctx, args).await,
    }
}

fn str_arg(args: &[Value], i: usize) -> Result<&str, String> {
    args.get(i)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Invalid saved mode request.".to_string())
}

/// Put a chat in a saved mode: one `session:setOptions` write, `savedModeId` included.
///
/// The reply is the updated chat. A move into Sandbox is not made (the desktop opens its setup dialog;
/// a phone cannot): everything else applies and the reply says `needsComputer: "sandbox"`. A move the
/// chat cannot take (its execution mode only changes in an empty, idle chat) leaves the execution mode
/// as it is and names it in `skipped`, as do the model-scope settings `modePatchSkips` leaves alone
/// (`offline`, `cloudOnly`). A chat with a reply running takes the change at once; the reply keeps
/// the settings it started with.
async fn apply(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    let (chat_id, mode_id) = (str_arg(args, 0)?, str_arg(args, 1)?);
    let opts = args.get(2).cloned().unwrap_or(Value::Null);
    let settings = crate::settings::current(ctx).await;
    let session = chat(ctx, chat_id).await?;
    let mode = effective(&settings)
        .into_iter()
        .find(|m| m.get("id").and_then(Value::as_str) == Some(mode_id))
        .ok_or("That saved mode no longer exists.")?;
    let options = mode.get("options").filter(|o| o.is_object()).ok_or("That saved mode has no settings.")?;
    let kind = provider_kind(&session, &settings);
    let cloud = is_cloud_model(kind.as_deref());
    let mut patch = patch_for_mode(options, cloud);
    if is_external(kind.as_deref()) {
        patch.remove("toolApproach");
    }
    let mut skipped: Vec<&str> = patch_skips(options, cloud).into_iter().collect();
    let into_sandbox =
        options.get("executionMode").and_then(Value::as_str) == Some("sandbox") && exec_mode(&session) != "sandbox";
    if into_sandbox {
        for k in ["executionMode", "gitIsolation", "mode"] {
            patch.remove(k);
        }
    }
    let needs = needs_proof(&patch, &session, &settings);
    if opts.get("dryRun") == Some(&Value::Bool(true)) {
        return Ok(json!({ "needsProof": needs, "raisesMode": raises(&patch, &session, &settings) }));
    }
    if opts.get("requireProof") == Some(&Value::Bool(true)) && needs && opts.get("proven") != Some(&Value::Bool(true)) {
        return Err("This change needs a signed Change proof.".into());
    }
    let write = |patch: &Map<String, Value>| {
        let mut p = patch.clone();
        p.insert("savedModeId".into(), json!(mode_id));
        crate::routes::route(ctx, "session:setOptions", vec![json!(chat_id), Value::Object(p)])
    };
    let mut result = match write(&patch).await {
        Err(e) if e.contains("Execution mode can only change") || e.contains("Wait for the current reply") => {
            patch.remove("executionMode");
            patch.remove("gitIsolation");
            skipped.push("executionMode");
            write(&patch).await?
        }
        other => other?,
    };
    if result.is_null() {
        result = crate::routes::route(ctx, "session:get", vec![json!(chat_id)]).await?;
    }
    if let Some(o) = result.as_object_mut() {
        if into_sandbox {
            o.insert("needsComputer".into(), json!("sandbox"));
        }
        if !skipped.is_empty() {
            o.insert("skipped".into(), json!(skipped));
        }
    }
    Ok(result)
}

/// A mode name as stored: trimmed, 1 to 32 characters, no control characters.
fn valid_name(v: Option<&Value>) -> Result<String, String> {
    let name = nekko_js::trim(v.and_then(Value::as_str).unwrap_or_default());
    let units = name.encode_utf16().count();
    if units == 0 || units > 32 || name.chars().any(char::is_control) {
        return Err("A mode name is 1 to 32 characters with no control characters.".into());
    }
    Ok(name.to_string())
}

/// What `savedModes:edit` returns: the whole list and the starred id (the gate narrows it for a phone).
fn reply(settings: &Value) -> Value {
    json!({ "savedModes": effective(settings), "defaultSavedModeId": settings.get("defaultSavedModeId").cloned().unwrap_or(Value::Null) })
}

/// Change the saved list under the settings lock. The first change while no list is saved stores the
/// starters with it, as the desktop does.
async fn edit(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    let op = args.first().filter(|o| o.is_object()).ok_or("Invalid saved mode request.")?;
    let kind = op.get("kind").and_then(Value::as_str).unwrap_or_default().to_string();
    let mode_id = op.get("modeId").and_then(Value::as_str).map(str::to_string);
    let settings = crate::settings::current(ctx).await;
    let unknown = || "That saved mode no longer exists.".to_string();
    let store = crate::settings::active(ctx).store.clone();

    // The chat's settings as a mode, for the two operations that take them from a chat.
    let from_chat = match kind.as_str() {
        "saveFromChat" | "updateFromChat" => {
            let session = chat(ctx, str_arg(&[op["chatId"].clone()], 0)?).await?;
            let k = provider_kind(&session, &settings);
            Some((session, is_external(k.as_deref())))
        }
        _ => None,
    };
    if args.get(1).and_then(|o| o.get("dryRun")) == Some(&Value::Bool(true)) {
        let options =
            from_chat.as_ref().map(|(session, external)| session_options(session, &settings, *external, None));
        return Ok(json!({ "raisesMode": edit_raises(op, &settings, options.as_ref()) }));
    }
    let listed = |id: &str| effective(&settings).iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id));

    let error: std::sync::Arc<std::sync::Mutex<Option<String>>> = Default::default();
    let created: std::sync::Arc<std::sync::Mutex<Option<String>>> = Default::default();
    // `Some(star)`: set the starred mode (`Some(None)` clears it) after the list is written.
    let mut star: Option<Option<String>> = None;
    let (fail, made) = (error.clone(), created.clone());
    let edit_list = |f: ListEdit| {
        let store = store.clone();
        let fail = fail.clone();
        async move {
            let ok = blocking(move || {
                store.edit_list("savedModes", starters(), |list| match f(list) {
                    Ok(()) => true,
                    Err(e) => {
                        *fail.lock().unwrap() = Some(e);
                        false
                    }
                })
            })
            .await??;
            match error.lock().unwrap().take() {
                Some(e) => Err(e),
                None if ok => Ok(()),
                None => Err("Saved modes changed. Try again.".to_string()),
            }
        }
    };
    let find = |list: &[Value], id: &str| list.iter().position(|m| m.get("id").and_then(Value::as_str) == Some(id));
    match kind.as_str() {
        "saveFromChat" => {
            let name = valid_name(op.get("name"))?;
            let (session, external) = from_chat.ok_or("Invalid saved mode request.")?;
            let options = session_options(&session, &settings, external, None);
            edit_list(Box::new(move |list| {
                let id = new_mode_id(&name, list);
                list.insert(0, json!({ "id": id, "name": name, "icon": "sparkle", "options": options }));
                *made.lock().unwrap() = Some(id);
                Ok(())
            }))
            .await?;
            let id = created.lock().unwrap().clone().unwrap_or_default();
            // The chat it was saved from is now in it.
            crate::routes::route(ctx, "session:setOptions", vec![op["chatId"].clone(), json!({ "savedModeId": id })])
                .await?;
            if op.get("star") == Some(&Value::Bool(true)) {
                star = Some(Some(id));
            }
        }
        "updateFromChat" => {
            let id = mode_id.ok_or("Invalid saved mode request.")?;
            let (session, external) = from_chat.ok_or("Invalid saved mode request.")?;
            let (settings, id2) = (settings.clone(), id.clone());
            edit_list(Box::new(move |list| {
                let at = find(list, &id2).ok_or_else(|| "That saved mode no longer exists.".to_string())?;
                let options = session_options(&session, &settings, external, list[at]["options"].get("toolApproach"));
                list[at]["options"] = options;
                Ok(())
            }))
            .await?;
        }
        "rename" => {
            let (id, name) = (mode_id.ok_or("Invalid saved mode request.")?, valid_name(op.get("name"))?);
            edit_list(Box::new(move |list| {
                let at = find(list, &id).ok_or_else(|| "That saved mode no longer exists.".to_string())?;
                list[at]["name"] = json!(name);
                Ok(())
            }))
            .await?;
        }
        "duplicate" => {
            let id = mode_id.ok_or("Invalid saved mode request.")?;
            edit_list(Box::new(move |list| {
                let at = find(list, &id).ok_or_else(|| "That saved mode no longer exists.".to_string())?;
                let from = list[at].clone();
                let mut name = format!("{} copy", from["name"].as_str().unwrap_or("Mode"));
                while name.encode_utf16().count() > 32 {
                    name.pop();
                }
                let name = nekko_js::trim(&name).to_string();
                let new_id = new_mode_id(&name, list);
                list.insert(
                    at + 1,
                    json!({ "id": new_id, "name": name, "icon": from["icon"], "options": from["options"] }),
                );
                Ok(())
            }))
            .await?;
        }
        "delete" => {
            let id = mode_id.ok_or("Invalid saved mode request.")?;
            let id2 = id.clone();
            edit_list(Box::new(move |list| {
                let at = find(list, &id2).ok_or_else(|| "That saved mode no longer exists.".to_string())?;
                list.remove(at);
                Ok(())
            }))
            .await?;
            if settings.get("defaultSavedModeId").and_then(Value::as_str) == Some(id.as_str()) {
                star = Some(None);
            }
        }
        "star" => {
            if let Some(id) = &mode_id
                && !listed(id)
            {
                return Err(unknown());
            }
            // The starters are written down once, so a later starter set cannot strand the star.
            if settings.get("savedModes").is_none_or(Value::is_null) {
                edit_list(Box::new(|_| Ok(()))).await?;
            }
            star = Some(mode_id);
        }
        _ => return Err("Invalid saved mode request.".into()),
    }
    if let Some(star) = star {
        let patch = json!({ "defaultSavedModeId": star });
        crate::settings::update(ctx, patch).await?;
    }
    Ok(reply(&crate::settings::current(ctx).await))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(extra: Value) -> Value {
        let mut s = json!({ "id": "s_1_a", "executionMode": "worktree", "mode": "guardrails" });
        for (k, v) in extra.as_object().unwrap() {
            s[k] = v.clone();
        }
        s
    }

    #[test]
    fn a_chat_reads_as_a_mode_the_way_the_app_reads_it() {
        let s =
            session(json!({ "offline": true, "disabledTools": ["b", "a"], "toolApproach": "code", "effort": "high" }));
        let o = session_options(&s, &json!({}), false, None);
        assert_eq!(
            o,
            json!({ "executionMode": "worktree", "mode": "guardrails", "offline": true, "incognito": false,
                "disabledTools": ["a", "b"], "approachSkills": [], "effort": "high", "disabledMcpServers": [],
                "disabledConnectors": [], "models": "local", "memory": "all", "guidance": "rules", "toolApproach": "code" })
        );
        // A Claude Code chat says nothing of code mode but keeps what the mode had.
        let kept = json!("list");
        assert_eq!(session_options(&s, &json!({}), true, Some(&kept))["toolApproach"], "list");
        assert!(session_options(&s, &json!({}), true, None).get("toolApproach").is_none());
        // A sandbox is always Ask; an unset mode is the default, then guardrails.
        let sandbox = session(json!({ "executionMode": "sandbox", "mode": "yolo" }));
        assert_eq!(session_options(&sandbox, &json!({}), false, None)["mode"], "ask");
        let unset = json!({ "id": "x" });
        assert_eq!(session_options(&unset, &json!({ "defaultChatMode": "ask" }), false, None)["mode"], "ask");
        assert_eq!(session_options(&unset, &json!({}), false, None)["executionMode"], "worktree");
    }

    #[test]
    fn a_mode_patch_leaves_a_cloud_chat_online_and_a_local_chat_out_of_cloud_only() {
        let local = &starters()[2]["options"];
        let p = patch_for_mode(local, true);
        assert!(p.get("offline").is_none(), "a cloud model cannot go offline");
        assert_eq!(patch_skips(local, true), Some("offline"));
        assert_eq!(p["cloudOnly"], false);
        let cloud = &starters()[0]["options"];
        assert!(patch_for_mode(cloud, false).get("cloudOnly").is_none());
        assert_eq!(patch_skips(cloud, false), Some("cloudOnly"));
        assert_eq!(patch_for_mode(cloud, true)["cloudOnly"], true);
        let fusion = patch_for_mode(&starters()[1]["options"], true);
        assert_eq!((fusion["autoModel"].clone(), fusion["autoProviderSwitch"].clone()), (json!(true), json!(true)));
        assert_eq!(fusion["gitIsolation"], true);
    }

    #[test]
    fn ids_are_made_from_the_name_and_never_repeat() {
        let list = vec![json!({ "id": "my-mode" }), json!({ "id": "my-mode-2" })];
        assert_eq!(new_mode_id("  My Mode! ", &list), "my-mode-3");
        assert_eq!(new_mode_id("???", &[]), "mode");
        assert_eq!(new_mode_id("Fast & Loose", &[]), "fast-loose");
    }

    #[test]
    fn a_proof_is_needed_for_a_raise_or_a_changed_guarded_option_and_not_for_a_same_value() {
        let chat = session(json!({ "mode": "ask", "offline": false }));
        let settings = json!({});
        let patch = |v: Value| v.as_object().unwrap().clone();
        assert!(needs_proof(&patch(json!({ "mode": "guardrails" })), &chat, &settings), "ask to guardrails raises");
        assert!(!needs_proof(&patch(json!({ "mode": "ask", "effort": "high" })), &chat, &settings));
        assert!(needs_proof(&patch(json!({ "offline": true })), &chat, &settings));
        assert!(!needs_proof(
            &patch(json!({ "offline": false, "incognito": false, "disabledTools": [] })),
            &chat,
            &settings
        ));
        assert!(needs_proof(&patch(json!({ "disabledTools": ["x"] })), &chat, &settings));
        assert!(needs_proof(&patch(json!({ "executionMode": "unified" })), &chat, &settings));
        assert!(!needs_proof(&patch(json!({ "executionMode": "worktree", "gitIsolation": true })), &chat, &settings));
        // An unset chat mode is the computer's default.
        let unset = json!({ "id": "x" });
        assert!(!needs_proof(&patch(json!({ "mode": "guardrails" })), &unset, &json!({ "defaultChatMode": "yolo" })));
    }

    #[test]
    fn only_a_mode_going_up_is_a_raise() {
        let chat = session(json!({ "mode": "ask", "offline": false }));
        let patch = |v: Value| v.as_object().unwrap().clone();
        assert!(raises(&patch(json!({ "mode": "yolo" })), &chat, &json!({})));
        assert!(!raises(&patch(json!({ "mode": "ask", "offline": true })), &chat, &json!({})), "a proof, no step-up");
        assert!(!raises(&patch(json!({ "offline": true })), &chat, &json!({})));

        let modes = json!([
            { "id": "calm", "options": { "mode": "ask" } },
            { "id": "loose", "options": { "mode": "yolo" } },
        ]);
        let with =
            |star: Value| json!({ "savedModes": modes, "defaultSavedModeId": star, "defaultChatMode": "guardrails" });
        let (none, calm, loose) = (with(Value::Null), with(json!("calm")), with(json!("loose")));
        let star = |id: Value| json!({ "kind": "star", "modeId": id });
        assert!(edit_raises(&star(json!("loose")), &none, None));
        assert!(!edit_raises(&star(json!("calm")), &none, None));
        assert!(edit_raises(&star(Value::Null), &calm, None), "back from Ask to the default");
        assert!(!edit_raises(&star(json!("loose")), &loose, None), "no change");
        assert!(edit_raises(&json!({ "kind": "delete", "modeId": "calm" }), &calm, None));
        assert!(!edit_raises(&json!({ "kind": "delete", "modeId": "calm" }), &loose, None));
        let (yolo, ask) = (json!({ "mode": "yolo" }), json!({ "mode": "ask" }));
        let save = |star: bool| json!({ "kind": "saveFromChat", "star": star });
        assert!(edit_raises(&save(true), &none, Some(&yolo)));
        assert!(!edit_raises(&save(false), &none, Some(&yolo)), "nothing uses it yet");
        assert!(!edit_raises(&save(true), &none, Some(&ask)));
        let update = json!({ "kind": "updateFromChat", "modeId": "calm" });
        assert!(edit_raises(&update, &none, Some(&yolo)));
        assert!(!edit_raises(&update, &none, Some(&ask)));
        assert!(!edit_raises(&json!({ "kind": "rename", "modeId": "loose", "name": "B" }), &none, None));
    }

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(valid_name(Some(&json!("  Focus "))).unwrap(), "Focus");
        assert!(valid_name(Some(&json!("   "))).is_err());
        assert!(valid_name(Some(&json!("a".repeat(33)))).is_err());
        assert!(valid_name(Some(&json!("a\nb"))).is_err());
        assert!(valid_name(None).is_err());
    }
}
