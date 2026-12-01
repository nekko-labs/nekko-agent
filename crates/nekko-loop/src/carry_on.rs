//! Carrying on when a reply only announces its next step (#3864).
//!
//! A small local model often writes what it will do next ("Next, I will
//! update `index.js`.") and means to make the tool call in its following
//! response. The loop treats a response without a tool call as the end of the
//! reply, so the work stopped half done. When the chat's plan still has a step
//! to do and the reply ends by announcing a next move, the loop asks it to
//! carry on, a limited number of times per reply (decision 0137).

/// Continue nudges one reply may get.
pub const MAX_CONTINUES: usize = 2;

/// What the model is sent when it stopped after announcing its next step.
pub fn continue_nudge(step: &str) -> String {
    format!(
        "Continue: do the next step now ({step}). Make the tool call in this response instead of describing it. If you are blocked or the work is finished, say so plainly."
    )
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
    fn a_file_name_does_not_end_the_sentence() {
        assert_eq!(last_sentence("next, i will update index.js."), "next, i will update index.js");
        assert_eq!(last_sentence("done. now i will run node test.js"), "now i will run node test.js");
    }
}
