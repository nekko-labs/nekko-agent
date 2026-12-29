//! What an automation still needs before it can run, and why a run stopped.
//!
//! Something nobody has set up yet is not a failure: it is found before a run
//! starts, kept on the automation as `needs`, and no run is made. What goes
//! wrong inside a run gets a `reason` when it is one a person can act on in a
//! known way (connect, sign in, wait for the network). A run without a
//! `reason` stopped for something else, and its raw text is a detail.

use serde_json::{Value, json};

/// `hypergate run`'s exit codes for "not set up or signed out" and "not
/// allowed for this agent", with the line that says for what.
const NEEDS_SETUP: i32 = 78;
const NEEDS_ACCESS: i32 = 77;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

/// One thing to set up: `{ kind, id, label, stepIds, access? }`.
fn need(kind: &str, id: &str, label: &str) -> Value {
    json!({ "kind": kind, "id": id, "label": label, "stepIds": [] })
}

/// The needs of each step in one list, each thing once with every step that waits for it.
pub fn merge(found: Vec<(String, Value)>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for (step, n) in found {
        let at = out.iter().position(|o| o["kind"] == n["kind"] && o["id"] == n["id"]);
        let i = at.unwrap_or_else(|| {
            out.push(n);
            out.len() - 1
        });
        if let Some(Value::Array(ids)) = out[i].get_mut("stepIds")
            && !ids.contains(&json!(step))
        {
            ids.push(json!(step));
        }
    }
    out
}

/// A connector no one connected.
pub fn connector(kind: &str) -> Value {
    need("connector", kind, &crate::templates::connector_label(kind))
}

/// No model to run an agent step with.
pub fn model() -> Value {
    need("model", "model", "a model")
}

/// The `hypergate run --check` of a shell step that starts with `hypergate run
/// … --with <id> … --`, or `None`. Only plain words are taken, so what is
/// checked cannot be more than a check.
pub fn hypergate_check(cmd: &str) -> Option<String> {
    let mut words = cmd.split_whitespace();
    let program = words.next()?;
    let name = program.rsplit(['/', '\\']).next()?;
    if !matches!(name, "hypergate" | "hypergate.exe") || words.next()? != "run" {
        return None;
    }
    let mut opts: Vec<&str> = Vec::new();
    let mut ended = false;
    for w in words {
        if w == "--" {
            ended = true;
            break;
        }
        opts.push(w);
    }
    let plain = |w: &str| w.chars().all(|c| c.is_ascii_alphanumeric() || "_./=:@,-".contains(c));
    let names_one = opts.iter().any(|w| *w == "--with" || w.starts_with("--with="));
    if !ended || !names_one || !plain(program) || !opts.iter().all(|w| plain(w)) {
        return None;
    }
    Some(format!("{program} run --check {}", opts.join(" ")))
}

/// What a `hypergate run` that refused was missing. An older Hypergate has no
/// exit code for it and answers 403 for a key that does not exist as well.
pub fn hypergate_refusal(code: Option<i32>, stderr: &str) -> Option<Value> {
    let lines = || stderr.lines().rev().map(str::trim).filter(|l| l.starts_with("hypergate:"));
    if matches!(code, Some(NEEDS_SETUP | NEEDS_ACCESS)) {
        let access = code == Some(NEEDS_ACCESS);
        let mark = if access { "hypergate: needs-access id=" } else { "hypergate: needs-setup id=" };
        let rest = lines().find_map(|l| l.strip_prefix(mark))?;
        let id: String = rest.chars().take_while(|c| !c.is_whitespace()).take(80).collect();
        let label = rest.split_once("name=\"").and_then(|(_, n)| n.split('"').next()).unwrap_or("");
        let label: String = label.chars().filter(|c| !c.is_control()).take(60).collect();
        let mut n = need("hypergate", &id, if label.trim().is_empty() { &id } else { &label });
        if access {
            n["access"] = json!(true);
        }
        return (!id.is_empty()).then_some(n);
    }
    let (_, id) = lines().find(|l| l.contains("/api/credentials/resolve"))?.split_once("not permitted: ")?;
    let id: String = id.chars().take_while(|c| !c.is_whitespace()).take(80).collect();
    (!id.is_empty()).then(|| need("hypergate", &id, &id))
}

/// What a Gmail step still needs: an account, or its permission to save drafts
/// and send, which is apart from reading.
pub fn gmail_compose(settings: &Value, account: Option<&str>) -> Option<Value> {
    let wanted = account.map(str::trim).filter(|a| !a.is_empty() && !a.contains("{{"));
    let on = |a: &&Value, path: &str| a.pointer(path) == Some(&json!(true));
    let accounts: Vec<&Value> = settings["connectorAccounts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| on(a, "/products/gmail/on"))
        .filter(|a| wanted.is_none_or(|w| text(a, "account").eq_ignore_ascii_case(w) || text(a, "id") == w))
        .collect();
    let mut n = need("connector", "gmail", "Gmail");
    if accounts.iter().any(|a| on(a, "/products/gmail/compose")) {
        return None;
    }
    if !accounts.is_empty() {
        n["access"] = json!(true);
    }
    Some(n)
}

/// Text that says the network, or the service at the other end, was not there.
fn is_network(t: &str) -> bool {
    const SIGNS: &[&str] = &[
        "could not resolve host",
        "name resolution",
        "nodename nor servname",
        "enotfound",
        "getaddrinfo",
        "network is unreachable",
        "network is down",
        "no route to host",
        "connection refused",
        "econnrefused",
        "connection reset",
        "etimedout",
        "error sending request",
        "fetch failed",
        "service unavailable",
        "bad gateway",
    ];
    let t = t.to_lowercase();
    SIGNS.iter().any(|s| t.contains(s))
}

/// Text a service answers with when the saved sign-in no longer works.
fn is_signed_out(t: &str) -> bool {
    const SIGNS: &[&str] = &[
        "401",
        "invalid_auth",
        "not_authed",
        "token_expired",
        "token_revoked",
        "account_inactive",
        "invalid_grant",
        "reconnect it under connectors",
        "sign in again",
    ];
    let t = t.to_lowercase();
    SIGNS.iter().any(|s| t.contains(s))
}

/// Why an action step failed, when that is something known.
pub fn action_reason(kind: Option<&str>, error: &str) -> Option<Value> {
    if let Some(kind) = kind
        && is_signed_out(error)
    {
        return Some(json!({ "kind": "signIn", "need": connector(kind) }));
    }
    network_reason(error)
}

pub fn network_reason(error: &str) -> Option<Value> {
    is_network(error).then(|| json!({ "kind": "network" }))
}

pub fn setup_reason(need: Value) -> Value {
    json!({ "kind": "setup", "need": need })
}

/// The run's one line for a known reason, without the raw text.
pub fn message(reason: &Value, step: &str) -> Option<String> {
    let label = reason.get("need").map(|n| text(n, "label")).unwrap_or("");
    let through = reason.pointer("/need/kind").and_then(Value::as_str) == Some("hypergate");
    let place = if through { " in Hypergate" } else { "" };
    match text(reason, "kind") {
        "setup" if reason.pointer("/need/access") == Some(&json!(true)) => {
            Some(format!("\"{step}\" may not use {label} yet. Allow it{place}."))
        }
        "setup" => Some(format!("\"{step}\" needs {label}. Connect it{place} to finish setup.")),
        "signIn" => Some(format!("\"{step}\" is signed out of {label}. Sign in again to carry on.")),
        "network" => Some(format!("\"{step}\" could not reach the internet or the service it uses.")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gmail_step_needs_an_account_that_may_send() {
        let s = |products: Value| json!({ "connectorAccounts": [{ "id": "a", "account": "Me@x.com", "products": { "gmail": products } }] });
        assert!(gmail_compose(&json!({}), None).unwrap().get("access").is_none());
        assert_eq!(gmail_compose(&s(json!({ "on": true })), None).unwrap()["access"], true);
        let ready = s(json!({ "on": true, "compose": true }));
        assert!(gmail_compose(&ready, Some("me@x.com")).is_none());
        assert!(gmail_compose(&ready, Some("you@x.com")).is_some());
    }

    #[test]
    fn only_a_plain_hypergate_run_is_checked() {
        assert_eq!(
            hypergate_check("/usr/local/bin/hypergate run --agent a --with gmail -- python3 x.py run").as_deref(),
            Some("/usr/local/bin/hypergate run --check --agent a --with gmail")
        );
        for cmd in [
            "python3 x.py",
            "hypergate list",
            "hypergate run -- env",
            "hypergate run --with gmail",
            "hypergate run --with $(whoami) -- x",
            "hypergate run --with a;b -- x",
            "hypergate run --with `id` -- x",
        ] {
            assert_eq!(hypergate_check(cmd), None, "{cmd}");
        }
    }

    #[test]
    fn a_refusal_names_what_is_missing() {
        let err = "injecting\nhypergate: Gmail isn't connected.\nhypergate: needs-setup id=gmail name=\"Gmail\"\n";
        let n = hypergate_refusal(Some(78), err).unwrap();
        assert_eq!((text(&n, "id"), text(&n, "label")), ("gmail", "Gmail"));
        assert!(n.get("access").is_none());
        let n = hypergate_refusal(Some(77), "hypergate: needs-access id=gmail name=\"Gmail\"").unwrap();
        assert_eq!(n["access"], json!(true));
        let old = "hypergate: /api/credentials/resolve failed (403): not permitted: gmail-app-password";
        assert_eq!(text(&hypergate_refusal(Some(1), old).unwrap(), "id"), "gmail-app-password");
        // A script's own failure is not Hypergate's.
        assert_eq!(hypergate_refusal(Some(78), "out of cheese"), None);
        assert_eq!(hypergate_refusal(Some(1), "not permitted: x"), None);
    }

    #[test]
    fn known_reasons_say_one_plain_line() {
        let r = action_reason(Some("slack"), "Slack postMessage failed: invalid_auth").unwrap();
        assert_eq!(message(&r, "Tell me").unwrap(), "\"Tell me\" is signed out of Slack. Sign in again to carry on.");
        assert_eq!(action_reason(Some("slack"), "channel_not_found"), None);
        assert_eq!(network_reason("curl: (6) Could not resolve host: x").unwrap()["kind"], json!("network"));
        assert_eq!(network_reason("assertion failed"), None);
    }

    #[test]
    fn each_need_is_listed_once_with_its_steps() {
        let all =
            merge(vec![("a".into(), connector("slack")), ("b".into(), model()), ("c".into(), connector("slack"))]);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0]["stepIds"], json!(["a", "c"]));
    }
}
