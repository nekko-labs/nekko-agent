//! Tool-loop detection: trips when a call keeps returning the same result, a
//! tool keeps failing, or consecutive calls to a tool hit the same failure.

use serde_json::Value;
use std::collections::VecDeque;

/// `LOOP_WINDOW`.
pub const LOOP_WINDOW: usize = 12;
/// `LOOP_REPEATS`.
pub const LOOP_REPEATS: usize = 3;
/// `LOOP_ERROR_STREAK`.
pub const LOOP_ERROR_STREAK: usize = 5;

/// `LOOP_WRAP_UP_PROMPT`.
pub const LOOP_WRAP_UP_PROMPT: &str = "You kept repeating tool calls without making progress, so no further tool calls are possible. Answer now with what you already know: what you did, what you found, what is blocking you, and the concrete next steps. Do not ask to run more tools.";

/// `loopNudge`.
pub fn loop_nudge(reason: &str) -> String {
    format!(
        "You appear to be stuck in a loop: {reason}. Repeating it will not change the result. Try a different approach, or if you are blocked, stop calling tools and explain what is blocking you."
    )
}

/// `loopNote`.
pub fn loop_note(reason: &str) -> String {
    format!(
        "_Stopped early: the agent kept repeating itself ({reason}). Ask me to continue and I'll try a different approach._"
    )
}

#[derive(PartialEq, Eq)]
pub(crate) enum RecoveryKey {
    Loop(String),
    RepeatedFailure { tool: String, signature: String, syntax: bool },
}

/// An unrelated trip must not spend another operation's recovery opportunity.
#[derive(Default)]
pub(crate) struct Recovery(Vec<RecoveryKey>);
impl Recovery {
    pub(crate) fn allow(&mut self, key: RecoveryKey) -> bool {
        if self.0.len() >= 3 || self.0.contains(&key) {
            return false;
        }
        self.0.push(key);
        true
    }
}

#[test]
fn replay_duplicate_plan_then_shell_error() {
    let mut budget = Recovery::default();
    let mut d = LoopDetector::default();
    let mut trips = vec![];
    for (name, count, error) in
        [("update_plan", 3, false), ("read_file", 1, false), ("run_code", 2, true), ("run_code", 2, true)]
    {
        for _ in 0..count {
            let call = serde_json::json!({"name":name,"input":{}});
            let result =
                serde_json::json!({"isError":error,"output":if error {"Error: unexpected EOF"} else {"saved"}});
            if let Some(key) =
                d.push(&call, &result).map(RecoveryKey::Loop).or_else(|| d.failure_strategy().map(|s| s.0))
            {
                trips.push(budget.allow(key));
                d.reset();
            }
        }
    }
    assert_eq!(trips, [true, true, false]);
}

/// `createLoopDetector`.
#[derive(Default)]
pub struct LoopDetector {
    recent: VecDeque<String>,
    streak_tool: String,
    streak: usize,
    last_failure: Option<(String, bool)>,
    repeated_failure: bool,
}

impl LoopDetector {
    /// Record one finished call; `Some(reason)` when an existing safeguard trips.
    /// Check `failure_strategy` after recording the whole batch of results.
    pub fn push(&mut self, call: &Value, result: &Value) -> Option<String> {
        let name = call.get("name").and_then(Value::as_str).unwrap_or("");
        let is_error = result.get("isError") == Some(&Value::Bool(true));
        let input = call.get("input").cloned().unwrap_or(Value::Null);
        let output = result.get("output").and_then(Value::as_str).unwrap_or("");
        let key = format!("{name}\u{0}{input}\u{0}{}\u{0}{output}", if is_error { 1 } else { 0 });
        self.recent.push_back(key.clone());
        while self.recent.len() > LOOP_WINDOW {
            self.recent.pop_front();
        }

        let failure = is_error.then(|| failure_signature(name, result, output)).flatten();
        let same_failure = failure.is_some_and(|(text, syntax)| {
            name == self.streak_tool
                && self.last_failure.as_ref().is_some_and(|(last, was_syntax)| text == last && syntax == *was_syntax)
        });
        if !same_failure {
            self.last_failure = failure.map(|(text, syntax)| (text.to_string(), syntax));
        }
        self.repeated_failure = same_failure;

        if is_error && name == self.streak_tool {
            self.streak += 1;
        } else if is_error {
            self.streak_tool = name.to_string();
            self.streak = 1;
        } else {
            self.streak_tool.clear();
            self.streak = 0;
        }

        if self.streak >= LOOP_ERROR_STREAK {
            return Some(format!("{name} failing {} times in a row", self.streak));
        }
        let same = self.recent.iter().filter(|k| **k == key).count();
        if same >= LOOP_REPEATS {
            return Some(format!("{name} with the same input and the same result {same} times"));
        }
        None
    }

    /// Two adjacent failures are enough to ask for a different strategy. Use
    /// the latest result so a recovery later in the same batch isn't nudged.
    pub(crate) fn failure_strategy(&self) -> Option<(RecoveryKey, String, String)> {
        if !self.repeated_failure {
            return None;
        }
        let reason = format!("{} returned the same error on consecutive calls", self.streak_tool);
        let (text, syntax) = self.last_failure.as_ref()?;
        let next = if text.contains("Buffer is not defined") {
            "QuickJS has no Node Buffer. Request raw text instead of base64."
        } else if text.contains("unexpected EOF") || text.contains("--jq") {
            "Avoid inline expressions. Fetch raw JSON and filter it in JavaScript."
        } else if text.contains("truncated") {
            "Read the saved result in sections instead of parsing a partial response."
        } else if *syntax {
            "Look up the exact tool signature with `search_tools`, then start with one minimal call in a plain JavaScript async body: no Markdown fences, TypeScript types or imports."
        } else {
            "Check the tool's documented inputs against the error, then test one smaller step or use a different enabled tool if it is allowed for the task."
        };
        let prompt = format!(
            "Change strategy: {reason}. Do not retry the same approach with small argument edits. {next} If no permitted approach remains, stop calling tools and explain the blocker."
        );
        let key =
            RecoveryKey::RepeatedFailure { tool: self.streak_tool.clone(), signature: text.clone(), syntax: *syntax };
        Some((key, reason, prompt))
    }

    /// Forget the window, so a nudged model gets a clean slate.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

fn failure_signature<'a>(name: &str, result: &Value, output: &'a str) -> Option<(&'a str, bool)> {
    let output = output.trim();
    let first = output.lines().next()?.trim();
    if name.is_empty() || first.is_empty() || result.get("otherProfile").is_some_and(|v| !v.is_null()) {
        return None;
    }
    // The tool protocol has no general status for these outcomes. Match the
    // host's control messages, including their Err/Code mode wrappers, without
    // treating ordinary errors such as "connection refused" as user refusals.
    let control = first.to_ascii_lowercase();
    let control = control.strip_prefix("error:").unwrap_or(&control).trim_start();
    let control = control.strip_prefix("toolerror:").unwrap_or(control).trim_start();
    if matches!(
        control.trim_end_matches('.'),
        "aborted"
            | "this operation was aborted"
            | "stopped"
            | "cancelled"
            | "canceled"
            | "denied"
            | "refused"
            | "watch registration not approved"
            | "sandbox action not approved"
            | "the turn ended before this call ran"
            | "this tool is disabled or unavailable for this chat"
    ) || [
        "approval required",
        "approval denied",
        "user denied",
        "user declined",
        "user refused",
        "blocked by guardrail",
        "blocked by hook",
        "blocked by a hook",
        "denied: unattended automation run",
        "interrupted: stopped by user",
    ]
    .iter()
    .any(|prefix| control.starts_with(prefix))
        || [
            "not approved by user",
            "was not approved, so nothing was",
            "cancelled by user",
            "canceled by user",
            "outside what this chat may use",
            "outside this chat's folders, and access was not allowed",
            "outside the workspace folders. add the folder or switch sandbox mode",
        ]
        .iter()
        .any(|message| control.contains(message))
    {
        return None;
    }
    // Code Mode keeps the parser message on the first line and reports the
    // source location separately. Never collapse unrelated multiline errors.
    let syntax = name == "run_code" && first.starts_with("Error: JavaScript syntax error: ");
    Some((if syntax { first } else { output }, syntax))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trips_on_repeats_but_not_on_changing_results() {
        let mut d = LoopDetector::default();
        let c = json!({ "name": "bash", "input": { "command": "npm test" } });
        for i in 0..10 {
            assert_eq!(d.push(&c, &json!({ "output": format!("{i} failing") })), None);
        }
        let mut d = LoopDetector::default();
        assert_eq!(d.push(&c, &json!({ "output": "1 failing" })), None);
        assert_eq!(d.push(&c, &json!({ "output": "1 failing" })), None);
        assert!(d.push(&c, &json!({ "output": "1 failing" })).unwrap().contains("same input"));
    }

    #[test]
    fn repeated_failure_ignores_input_but_not_an_intervening_result() {
        let mut d = LoopDetector::default();
        let a = json!({ "name": "bash", "input": { "command": "first" } });
        let b = json!({ "name": "bash", "input": { "command": "second" } });
        let failure = json!({ "isError": true, "output": "connection refused" });
        let different_tool = json!({ "name": "other" });
        for (call, intervening) in [
            (&a, json!({ "output": "connection refused" })),
            (&a, json!({ "isError": true, "output": "connection timed out" })),
            (&different_tool, failure.clone()),
        ] {
            d.reset();
            assert_eq!(d.push(&a, &failure), None);
            assert!(d.failure_strategy().is_none());
            assert_eq!(d.push(call, &intervening), None);
            assert_eq!(d.push(&b, &failure), None);
            assert!(d.failure_strategy().is_none());
            assert_eq!(d.push(&a, &failure), None);
            let (_, reason, prompt) = d.failure_strategy().unwrap();
            assert!(reason.contains("bash returned the same error"));
            assert!(prompt.contains("one smaller step"));
            assert!(!prompt.contains("connection refused"));
        }
        d.reset();
        d.push(&a, &failure);
        assert!(d.failure_strategy().is_none());
    }

    #[test]
    fn only_code_mode_parser_feedback_ignores_later_lines() {
        let mut d = LoopDetector::default();
        let a = json!({ "name": "run_code", "input": { "code": "try 1" } });
        let b = json!({ "name": "run_code", "input": { "code": "try 2" } });
        let failure = |line| json!({ "isError": true, "output": format!("Error: invalid input\n{line}") });
        d.push(&a, &failure("missing a path"));
        d.push(&b, &failure("missing a command"));
        assert!(d.failure_strategy().is_none());
    }

    #[test]
    fn approval_refusal_and_cancellation_do_not_trigger_the_strategy_prompt() {
        for output in [
            "Approval required.",
            "Command not approved by user.",
            "Error: ToolError: Call not approved by user.",
            "Blocked by guardrail (protected path).",
            "Blocked by hook policy: no writes.",
            "Denied: unattended automation run (bash: disabled)",
            "Stopped.",
            "Error: This operation was aborted",
            "Cancelled by user.",
        ] {
            let mut d = LoopDetector::default();
            for i in 0..3 {
                let call = json!({ "name": "run_code", "input": { "code": format!("try {i}") } });
                assert_eq!(d.push(&call, &json!({ "isError": true, "output": output })), None);
                assert!(d.failure_strategy().is_none(), "{output}");
            }
        }
    }

    #[test]
    fn trips_on_an_error_streak() {
        let mut d = LoopDetector::default();
        for i in 1..LOOP_ERROR_STREAK {
            let c = json!({ "name": "bash", "input": { "command": format!("try {i}") } });
            assert_eq!(d.push(&c, &json!({ "output": format!("e{i}"), "isError": true })), None);
        }
        let c = json!({ "name": "bash", "input": { "command": "last" } });
        assert_eq!(
            d.push(&c, &json!({ "output": "e", "isError": true })).as_deref(),
            Some("bash failing 5 times in a row")
        );
    }
}
