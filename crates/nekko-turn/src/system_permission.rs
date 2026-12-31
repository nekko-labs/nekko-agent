//! `request_system_permission`: the agent asks to control another Mac app
//! before it writes a command that does (spec/desktop/system-permission-card.md).
//! The words the model reads are here; the daemon shows the card.

use nekko_js as js;
use serde_json::{Value, json};

pub const REQUEST_SYSTEM_PERMISSION: &str = "request_system_permission";

/// The tool, offered on a Mac where `ask_user` is (a person reads the chat).
/// The Claude Agent bridge offers the same one (apps/cli/src/bridge.ts).
pub fn tool() -> Value {
    json!({
        "name": REQUEST_SYSTEM_PERMISSION,
        "description": "Ask the user to let Nekko Agent control another Mac app (Pages, Finder, Mail, System Events), before you run a command that does, such as osascript with `tell application`. The chat shows your reason first, and macOS asks only if the user agrees. Answers at once when it is already allowed. Prefer a way that needs no other app when there is one. If the user says no, do not ask again: use another way.",
        "parameters": {
            "type": "object",
            "properties": {
                "app": {
                    "type": "string",
                    "description": "The app's name as macOS shows it, e.g. \"Pages\", or its bundle id."
                },
                "reason": {
                    "type": "string",
                    "description": "One short line the user reads: what you will do with the app, e.g. \"To export the contract as a PDF.\""
                }
            },
            "required": ["app", "reason"],
            "additionalProperties": false
        }
    })
}

/// The app and the reason, or why the call cannot be read.
pub fn parse(input: &Value) -> Result<(String, String), String> {
    let field = |key: &str, max: usize| {
        let text = input.get(key).and_then(Value::as_str).map(js::fold_space).unwrap_or_default();
        js::slice16(js::trim(&text), max).to_string()
    };
    let (app, reason) = (field("app", 200), field("reason", 200));
    if app.is_empty() || reason.is_empty() {
        return Err("request_system_permission needs `app` (e.g. \"Pages\") and `reason` (one short line).".into());
    }
    Ok((app, reason))
}

pub fn allowed(app: &str) -> String {
    format!("Nekko Agent may control {app}. macOS will not ask about it again.")
}

pub fn not_installed(app: &str) -> String {
    format!("No app called {app} is installed on this Mac.")
}

/// What the model reads after a no. `held`: a command was waiting on it.
pub fn refused(app: &str, held: bool, by_macos: bool) -> String {
    let ran = if held { " The command was not run." } else { "" };
    let who = if by_macos { "in the macOS window" } else { "in the chat" };
    format!(
        "The user did not allow Nekko Agent to control {app} ({who}).{ran} Do not try again or ask again unless they bring it up: use a way that does not need {app}, or say what needs it."
    )
}

/// What the model reads where nobody can answer, or nobody did in time.
pub fn nobody(app: &str, held: bool) -> String {
    let ran = if held { " The command was not run." } else { "" };
    format!(
        "Nekko Agent is not allowed to control {app} yet, and nobody answered.{ran} Carry on without {app}, or stop and say what needs it."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_needs_an_app_and_a_reason() {
        assert_eq!(
            parse(&json!({ "app": " Pages ", "reason": "To export\n the PDF." })),
            Ok(("Pages".into(), "To export the PDF.".into()))
        );
        assert!(parse(&json!({ "app": "Pages" })).is_err());
        assert!(parse(&json!({ "reason": "x" })).is_err());
    }
}
