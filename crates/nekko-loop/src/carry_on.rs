//! Carrying on when a reply only announces its next step (#3864).
//!
//! A small local model often writes what it will do next ("Next, I will
//! update `index.js`.") and means to make the tool call in its following
//! response. The loop treats a response without a tool call as the end of the
//! reply, so the work stopped half done. When the chat's plan still has a step
//! to do and the reply ends by announcing a next move, the loop asks it to
//! carry on, a limited number of times per reply (decision 0137). A separate
//! one-time fallback covers clear requests for action whose reply ends on a
//! promise (#3981), also after the turn has used tools (#5977).

use serde_json::Value;

/// Continue nudges one reply may get.
pub const MAX_CONTINUES: usize = 2;

/// What the model is sent when it stopped after announcing its next step.
pub fn continue_nudge(step: &str) -> String {
    format!(
        "Continue: do the next step now ({step}). Make the tool call in this response instead of describing it. If you are blocked or the work is finished, say so plainly."
    )
}

/// Ask for a real tool call, not execution of any code printed in the reply.
pub(crate) const PROMISE_NUDGE: &str = "Continue the user's requested work now. No tool was called in this turn, so nothing printed in your reply has run and no file has changed. Make an available tool call in this response instead of describing it or printing tool syntax. Stay within the original request and permissions. If you are blocked or the work is finished, say so plainly.";

/// The same, when the turn has already used tools.
pub(crate) const STEP_NUDGE: &str = "Continue the user's requested work now. Your reply announced a step but made no tool call, so that step has not happened. Make the tool call in this response instead of describing it or printing tool syntax. Stay within the original request and permissions. If you are blocked or the work is finished, say so plainly.";

/// A tool list limited to built-in workspace reads cannot do the requested
/// work. Other tools still go through their normal permission checks.
pub(crate) fn has_action_tools(tools: &[Value]) -> bool {
    tools
        .iter()
        .filter_map(|tool| tool["name"].as_str())
        .any(|name| !matches!(name, "read_file" | "glob" | "grep" | "list_dir"))
}

/// The nudge for a reply that stopped on a promise, if it did. Only the last
/// real user message and what followed it count. A denied or blocked call in
/// the turn rules it out: asking again would push against the user's answer.
pub(crate) fn stopped_at_promise(history: &[Value], reply: &str) -> Option<&'static str> {
    let user = history.iter().rposition(|m| m["role"] == "user")?;
    if !history[user]["content"].as_str().is_some_and(requests_action) {
        return None;
    }
    let mut results = history[user + 1..].iter().filter(|m| m["role"] == "tool").peekable();
    if results.peek().is_none() {
        return (promises_action(reply) || printed_the_work(reply)).then_some(PROMISE_NUDGE);
    }
    (!results.any(refused) && promises_action(reply)).then_some(STEP_NUDGE)
}

/// A call the user denied or a rule blocked.
fn refused(m: &Value) -> bool {
    is_refusal(m["toolResult"]["output"].as_str().unwrap_or_default())
}

/// Whether a call's output says that the user denied it or a rule blocked it.
pub fn is_refusal(output: &str) -> bool {
    contains_any(&output.to_lowercase(), &["denied", "blocked", "not approved"])
}

/// Whether a finished reply may be questioned: it asks nothing of the user and
/// nothing in the turn was refused.
pub(crate) fn may_ask_again(history: &[Value], reply: &str) -> bool {
    let start = history.iter().rposition(|m| m["role"] == "user").map_or(0, |i| i + 1);
    !reply.trim_end().ends_with('?') && !hands_back(&prose(reply)) && !history[start..].iter().any(refused)
}

/// Sent once when the request names something that does not hold yet.
pub(crate) fn unfinished_nudge(what: &str) -> String {
    format!(
        "{what} If the request still needs work, do it now with a tool call. Stay within the original request and permissions. If it is finished or you are blocked, say so plainly."
    )
}

// Opt in on a clear imperative rather than inferring permission from a topic
// or a question. Generic verbs such as "write" also need a tool-shaped target
// ("write a poem" is normally an answer, "write it to ANSWER.txt" isn't).
pub fn requests_action(text: &str) -> bool {
    let prose = without_named_file_limits(&prose(text));
    if contains_any(
        &prose,
        &[
            "read-only",
            "read only",
            "no tools",
            "without tools",
            "without using tools",
            "use tools only to read",
            "don't use tools",
            "do not use tools",
            "no changes",
            "without making changes",
            "don't change",
            "do not change",
            "don't edit",
            "do not edit",
            "don't write",
            "do not write",
            "make no changes",
            "leave it unchanged",
            "don't modify",
            "do not modify",
            "don't run",
            "do not run",
            "don't make any",
            "do not make any",
            "don't do anything",
            "do not do anything",
            "don't take action",
            "do not take action",
            "no action",
            "explain only",
            "just explain",
            "just tell me",
            "show me how",
            "without editing",
            "don't proceed",
            "do not proceed",
            "ask me first",
            "ask before",
            "wait for",
            "before you do",
            "my approval",
            "my confirmation",
        ],
    ) {
        return false;
    }
    clauses(&prose).any(|clause| {
        let clause = clause_head(clause);
        let clause = clause.strip_prefix("please ").unwrap_or(clause);
        !clause.ends_with('?') && (actionable(clause, false) || changes_a_named_file(clause))
    })
}

/// "In config/app.json, turn on dark mode": the file first, then the change.
fn changes_a_named_file(clause: &str) -> bool {
    let Some((file, rest)) = clause.strip_prefix("in ").and_then(|c| c.split_once(", ")) else { return false };
    let named = !file.contains(char::is_whitespace)
        && file
            .trim_matches('`')
            .rsplit_once('.')
            .is_some_and(|(stem, ext)| !stem.is_empty() && ext.starts_with(char::is_alphabetic));
    let verb = rest.split_whitespace().next().unwrap_or_default();
    named
        && matches!(
            verb,
            "add"
                | "change"
                | "delete"
                | "fix"
                | "implement"
                | "lower"
                | "make"
                | "move"
                | "raise"
                | "remove"
                | "rename"
                | "replace"
                | "set"
                | "swap"
                | "turn"
                | "update"
                | "write"
        )
}

/// "Fix the bug. Do not change test.js" limits the work to other files; it
/// does not ask for no work. Drops such sentences when they name a file.
fn without_named_file_limits(prose: &str) -> String {
    let limits = ["do not change ", "don't change ", "do not edit ", "don't edit ", "do not modify ", "don't modify "];
    let names_a_file = |target: &str| {
        let target = target.trim_end_matches(['.', '!', ';']);
        let name = target.trim_matches('`');
        !name.contains(char::is_whitespace)
            && name.rsplit_once('.').is_some_and(|(stem, ext)| !stem.is_empty() && !ext.is_empty())
    };
    clauses(prose)
        .filter(|c| !limits.iter().any(|l| clause_head(c).strip_prefix(l).is_some_and(names_a_file)))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The reply shows a script, a command or a call in a code block. With no tool
/// used in the turn none of it ran, even when the reply says the work is done.
fn printed_the_work(text: &str) -> bool {
    let fenced = text.lines().any(|l| l.trim_start().starts_with("```") || l.trim_start().starts_with("~~~"));
    fenced && !text.trim_end().ends_with('?') && !hands_back(&prose(text))
}

/// The reply refuses, is blocked, or leaves the next move to the user.
fn hands_back(prose: &str) -> bool {
    contains_any(prose, HAND_BACK)
        || contains_any(
            prose,
            &[
                "i can't",
                "i cannot",
                "i can not",
                "i couldn't",
                "i won't",
                "i will not",
                "i'm unable",
                "i am unable",
                "i should not",
                "i must not",
                "i need your",
                "before i can",
                "need permission",
                "no permission",
                "without permission",
                "once i have access",
                "with your permission",
                "your approval",
                "your confirmation",
                "you approve",
                "you confirm",
                "once approved",
                "after approval",
                "not allowed",
                "not able",
                "no access",
                "no tools",
                "blocked",
                "should i",
                "shall i",
            ],
        )
}

fn promises_action(text: &str) -> bool {
    let prose = prose(text);
    if hands_back(&prose)
        || contains_any(
            &prose,
            &["all done", "already done", "i've completed", "i have completed", "no changes needed"],
        )
    {
        return false;
    }
    // Look at the last prose, not the inside of a fenced sample tool call.
    // An earlier promise followed by an answer is not an announced next step.
    let Some(last) = clauses(&prose).last().map(clause_head) else { return false };
    if last.ends_with('?') {
        return false;
    }
    // "**Next step**: update the export in `lib/api.js`."
    if let Some(step) = ["next step**: ", "next step:** ", "next step: "].iter().find_map(|p| last.strip_prefix(p)) {
        return actionable(step, true);
    }
    let last = ["next, ", "first, ", "now, ", "next ", "first ", "now "]
        .iter()
        .find_map(|prefix| last.strip_prefix(prefix))
        .unwrap_or(last);
    ["i will ", "i'll ", "i am going to ", "i'm going to ", "let me ", "let's ", "i am ", "i'm "]
        .iter()
        .find_map(|prefix| last.strip_prefix(prefix))
        .is_some_and(|action| {
            let action =
                ["now ", "first ", "start by "].iter().find_map(|prefix| action.strip_prefix(prefix)).unwrap_or(action);
            actionable(action, true)
        })
}

fn actionable(clause: &str, next_step: bool) -> bool {
    let Some((verb, target)) = clause.split_once(char::is_whitespace) else { return false };
    let target = target.trim().trim_end_matches(['.', '!', ';']);
    if target.is_empty() || contains_any(target, &["how to ", "if possible", "if needed", "after you "]) {
        return false;
    }
    let tool_target = target.split(|c: char| !c.is_alphanumeric() && !matches!(c, '.' | '/' | '_')).any(|word| {
        matches!(
            word,
            "file"
                | "files"
                | "folder"
                | "directory"
                | "workspace"
                | "repo"
                | "repository"
                | "test"
                | "tests"
                | "tool"
                | "read_file"
                | "edit_file"
                | "write_file"
        ) || word.contains('/')
            || word.split_once('.').is_some_and(|(stem, ext)| !stem.is_empty() && ext.starts_with(char::is_alphabetic))
    });
    match verb {
        "rename" | "fix" | "implement" | "refactor" | "patch" | "commit" | "revert" => true,
        "run" => !target.starts_with("through "),
        "add" | "create" | "delete" | "edit" | "move" | "remove" | "replace" | "save" | "update" | "write" => {
            tool_target
        }
        "renaming" | "fixing" | "implementing" | "refactoring" | "patching" | "committing" | "running" => next_step,
        "adding" | "creating" | "deleting" | "editing" | "moving" | "removing" | "replacing" | "saving"
        | "updating" | "writing" | "read" | "reading" | "inspect" | "inspecting" | "check" | "checking" | "search"
        | "searching" | "use" | "using" => next_step && tool_target,
        _ => false,
    }
}

fn contains_any(text: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|p| text.contains(p))
}

fn prose(text: &str) -> String {
    let mut fence = None;
    let mut prose = String::new();
    for line in text.lines().map(str::trim) {
        if let Some(marker) = ["```", "~~~"].into_iter().find(|marker| line.starts_with(marker)) {
            if fence.is_none() {
                fence = Some(marker);
            } else if fence == Some(marker) && line.trim_start_matches(marker.chars().next().unwrap()).is_empty() {
                fence = None;
            }
        } else if fence.is_none() && !line.starts_with('>') {
            prose.push_str(line);
            prose.push('\n');
        }
    }
    prose.replace(['\u{2019}', '\u{2018}'], "'").to_lowercase()
}

// Keep the terminal punctuation so a question is never an imperative. A dot
// within a filename doesn't start a new clause.
fn clauses(text: &str) -> impl Iterator<Item = &str> {
    text.lines().flat_map(|line| {
        let mut rest = line;
        std::iter::from_fn(move || {
            rest = rest.trim_start();
            if rest.is_empty() {
                return None;
            }
            let end = rest.match_indices(['.', '?', '!', ';']).find_map(|(i, _)| {
                let end = i + 1;
                (end == rest.len() || rest[end..].starts_with(char::is_whitespace)).then_some(end)
            });
            let (clause, remaining) = rest.split_at(end.unwrap_or(rest.len()));
            rest = remaining;
            Some(clause)
        })
    })
}

fn clause_head(clause: &str) -> &str {
    clause
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '*' | '_'))
        .trim_start_matches(|c: char| matches!(c, '-' | '#' | '.') || c.is_ascii_digit() || c.is_whitespace())
}

/// How a statement of what the model is about to do opens.
const INTENT: &[&str] = &[
    "i will ",
    "i'll ",
    "i am going to ",
    "i'm going to ",
    "i am now going to ",
    "i'm now going to ",
    "let me ",
    "next, ",
    "next i ",
    "next step",
    "now i will ",
    "now i'll ",
    "now, i ",
    "now let me ",
    "now, let me ",
];

/// Words that turn the line into a hand-back to the user rather than a step.
const HAND_BACK: &[&str] = &["let me know", "if you", "would you", "once you", "when you", "wait for", "you can "];

/// Whether `text`, a reply with no tool call, ends by announcing a next step
/// instead of answering: its last sentence states what the model will do.
pub fn announces_next_step(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() || text.ends_with('?') {
        return false;
    }
    let Some(line) = text.lines().map(str::trim).rfind(|l| !l.is_empty()) else { return false };
    let line: String = line
        .replace(['\u{2019}', '\u{2018}'], "'")
        .chars()
        .filter(|c| !matches!(c, '*' | '_' | '`'))
        .collect::<String>()
        .trim_start_matches(|c: char| {
            c == '-' || c == '#' || c == '>' || c == '.' || c.is_ascii_digit() || c.is_whitespace()
        })
        .to_lowercase();
    let last = last_sentence(&line);
    if HAND_BACK.iter().any(|h| last.contains(h)) {
        return false;
    }
    INTENT
        .iter()
        .any(|i| last.starts_with(i) || last.contains(&format!(", {i}")) || last.contains(&format!(" and {i}")))
}

/// The line's last sentence (a file name's dot does not split one).
fn last_sentence(line: &str) -> &str {
    let body = line.trim_end_matches(['.', '!', ' ']);
    let cut = body.rmatch_indices(['.', '!']).find(|(i, _)| body[i + 1..].starts_with(' ')).map(|(i, _)| i + 1);
    cut.map_or(body, |i| &body[i..]).trim()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replies_that_stop_on_an_announced_step_are_caught() {
        for text in [
            "I've reviewed `src/stats.js`. To understand why the tests are failing, I need to see the failing tests in `test.js`. I will read the contents of `test.js` now.",
            "I'll start by renaming `fetchUserData` in `lib/api.js`.\n\nNext, I will update `index.js`.",
            "Done with the helper.\n\n**Next step**: run the tests",
            "- Updated cache.js\n- Next, update index.js",
            "Now let me check the output.",
            "The function is renamed. I’ll now update the callers.",
            "First the import is fixed, and I'll run node index.js next.",
        ] {
            assert!(announces_next_step(text), "{text}");
        }
    }

    #[test]
    fn answers_and_hand_backs_end_the_reply() {
        for text in [
            "",
            "All tests pass: `node test.js` printed 5 passed.",
            "The answer is 42 (in data/answer.txt).",
            "Let me know if you want me to rename anything else.",
            "Should I also update the README?",
            "I will need your API key before I can call the service, so I'll wait for you to add it.",
            "If you'd like, I'll add tests next time.",
            "I will read test.js now.\n\nThe tests pass and the bug was the off-by-one in `mean`.",
        ] {
            assert!(!announces_next_step(text), "{text}");
        }
    }

    #[test]
    fn clear_tool_tasks_with_unfulfilled_promises() {
        for (prompt, reply) in [
            ("Rename the function everywhere.", "I will rename the definition, imports and callers."),
            ("Please fix the login bug.", "I’ll start by reading the file first."),
            ("Run the tests and report the result.", "First, I'll run `cargo test`."),
            (
                "Which function throws the quota error? Write just its name to `ANSWER.txt`.",
                "I will write the function name to `ANSWER.txt`.\n\nThe function is `checkQuota`.\n\nI am writing its name to `ANSWER.txt` now.\n\n```javascript\nawait tools.write_file({ path: 'ANSWER.txt' });\n```",
            ),
            (
                "# Task\n- Update `src/app.js`.",
                "I will read `src/app.js` first.\n\n~~~json\n{\"operation\": \"read_file\"}\n~~~",
            ),
        ] {
            assert!(requests_action(prompt) && promises_action(reply), "{prompt:?} / {reply:?}");
        }
    }

    #[test]
    fn only_a_request_for_tool_work_qualifies() {
        for prompt in [
            "How should I rename this function?",
            "Which function throws the quota error?",
            "Explain how to rename the function.",
            "Read `src/app.js` and summarize it.",
            "Write a poem about testing.",
            "Rename the function. Do not use tools.",
            "Rename the function, but keep this read-only.",
            "Don't change anything. Just tell me the fix.",
            "Update `src/app.js` after my approval.",
            "Show me how to make the edit.\n> Edit `src/app.js`.",
            "What does this mean?\n```\nEdit `src/app.js`.\n```",
        ] {
            assert!(!requests_action(prompt), "{prompt}");
        }
    }

    /// Replies Gemma 4 E4B gave in the benchmark: the work printed, not done.
    #[test]
    fn printed_work_is_not_taken_as_done() {
        for reply in [
            "I will read `data/orders.csv`.\n\n```javascript\nconst fs = require('fs');\n```\n\nI have created `report.json`.",
            "```bash\nnode test.js\n```\n\nThe implementation of `slugify` is complete and verified by `node test.js`.",
            "I will implement it.\n\n```json\n{ \"tool_call\": { \"name\": \"read_file\" } }\n```",
        ] {
            assert!(printed_the_work(reply), "{reply}");
        }
        for reply in [
            "The function is `checkQuota`.",
            "I cannot edit files here. Use this:\n```js\nx();\n```",
            "You can change it yourself:\n```js\nx();\n```",
            "```js\nx();\n```\nShall I apply it?",
        ] {
            assert!(!printed_the_work(reply), "{reply}");
        }
    }

    #[test]
    fn a_limit_on_one_file_is_still_a_request_for_work() {
        for prompt in [
            "The tests in test.js are failing. Fix src/stats.js so that `node test.js` passes. Do not change test.js.",
            "Implement `slugify` in src/slugify.js. Don't edit `test.js`.",
        ] {
            assert!(requests_action(prompt), "{prompt}");
        }
        for prompt in [
            "Explain the bug in src/stats.js. Do not change test.js.",
            "Fix the plan in your head. Do not change any files.",
            "Fix it on paper. Do not change src/stats.js or anything else.",
        ] {
            assert!(!requests_action(prompt), "{prompt}");
        }
    }

    #[test]
    fn answers_refusals_and_hand_backs_use_no_fallback() {
        for reply in [
            "I will update `index.js`.\n\nThe code is updated and the output is unchanged.",
            "I've completed the rename. I'll run the tests next.",
            "I will explain why the rename is needed.",
            "I can show you how to rename the function.",
            "I cannot make live edits. I’ll read the file instead.",
            "I will edit `index.js` after you approve.",
            "I will edit `index.js`. Do you want me to proceed?",
            "I’ll edit `index.js` if you want.",
            "You can change `index.js` yourself.",
            "```\nI will replace the file.\n```",
        ] {
            assert!(!promises_action(reply), "{reply}");
        }
    }

    /// How Gemma 4 E4B's benchmark replies stopped half done after a tool call.
    #[test]
    fn a_named_next_step_is_a_promise() {
        for reply in [
            "I have updated the definition.\n\n**Next step**: Update the module export in `lib/api.js`.",
            "Now I will run `node test.js` to verify the implementation.\n\n```javascript\nawait tools.bash({ command: 'node test.js' });\n```",
            "I will now use `read_file` to inspect `src/stats.js`.\n\nI will read the content of `src/stats.js` to find the bug.",
        ] {
            assert!(promises_action(reply), "{reply}");
        }
        assert!(!promises_action("The rename is done.\n\n**Next step**: review the change."));
    }

    #[test]
    fn a_file_name_does_not_end_the_sentence() {
        assert_eq!(last_sentence("next, i will update index.js."), "next, i will update index.js");
        assert_eq!(last_sentence("done. now i will run node test.js"), "now i will run node test.js");
    }
}
