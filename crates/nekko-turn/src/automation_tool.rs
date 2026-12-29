//! `propose_automation` (#5804): the agent drafts something that runs by
//! itself, or a change to one, and the chat shows it as a card. The tool only
//! ever returns a proposal (`nekko_automation::draft` reads the call): saving
//! it and turning it on are the person's, on the card.
//!
//! The schema is small and flat on purpose: a model on this computer has to
//! fill it in, and it is part of every prompt that offers it.

use serde_json::{Value, json};

pub const PROPOSE_AUTOMATION: &str = "propose_automation";

/// Whether a chat's agent may draft automations: a chat a person reads, never
/// incognito, a sub-agent, an automation's own chat, a workflow run or a goal run.
pub fn offers_automations(session: &Value) -> bool {
    let set = |k: &str| nekko_js::truthy(session.get(k));
    crate::plan::turn_can_ask(session) && !set("incognito") && !set("unattended")
}

pub fn propose_automation_tool() -> Value {
    json!({
        "name": PROPOSE_AUTOMATION,
        "description": "Draft an automation: work an agent does later by itself, at a time, again and again, or when something happens on GitHub (\"every morning\u{2026}\", \"when a PR opens\u{2026}\", \"tomorrow at 9 check\u{2026}\"). Also drafts a change to one the user has. It only shows the user a card. Nothing is saved, turned on or run until they press the button on it, so never say it is on. Fill in what the user said and leave out what they did not say: the result lists what to ask. Not for reminders to the user, and not for work to do now.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "Short name, 2 to 5 words." },
                "change": { "type": "string", "description": "Only to change an existing automation: its name. Alone, it returns that automation as it is now. With other fields, only those change." },
                "start": { "type": "string", "enum": ["once", "minutes", "hours", "daily", "weekdays", "weekly", "monthly", "pr_opened", "pr_updated", "checks_failed"], "description": "What starts it. minutes and hours need every; pr_opened, pr_updated and checks_failed need repo." },
                "every": { "type": "integer", "description": "With minutes or hours: every this many." },
                "in_minutes": { "type": "integer", "description": "With once: this many minutes from now." },
                "date": { "type": "string", "description": "With once: the day, YYYY-MM-DD." },
                "time": { "type": "string", "description": "Local time, HH:MM. Several: 08:00,18:00." },
                "days": { "type": "array", "items": { "type": "string", "enum": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }, "description": "With weekly." },
                "day_of_month": { "type": "integer", "description": "With monthly." },
                "repo": { "type": "string", "description": "GitHub repository, owner/name." },
                "steps": {
                    "type": "array",
                    "description": "The work in order, all of it. One step is usually enough. The agent that runs it has not read this chat, so say everything it needs.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": { "type": "string" },
                            "do": { "type": "string", "description": "The full instruction." },
                            "if_fails": { "type": "string", "description": "stop (default), continue, or the name of the step to go back to." }
                        },
                        "required": ["name", "do"]
                    }
                },
                "can": { "type": "string", "enum": ["read", "change"], "description": "read: files, web pages, git and GitHub, changing nothing. change: also edit, run commands, send. Use read unless the work needs more." },
                "tell_me": { "type": "string", "enum": ["always", "problems"], "description": "Notify after every run, or only when one fails." },
                "ask": { "type": "array", "items": { "type": "string" }, "description": "What else must be known before this can work, as questions." }
            },
            "additionalProperties": false
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_chat_a_person_reads_may_draft() {
        assert!(offers_automations(&json!({ "id": "s" })));
        for k in ["incognito", "taskId", "workflowRunId", "trainingRunId", "parentSessionId", "unattended"] {
            assert!(!offers_automations(&json!({ "id": "s", k: "x" })), "{k}");
        }
    }

    /// It rides in every prompt that offers it, and a small model has to fill it in.
    #[test]
    fn the_schema_stays_small_and_has_no_way_to_turn_one_on() {
        let tool = propose_automation_tool();
        assert!(tool.to_string().len() < 4_000, "{}", tool.to_string().len());
        let props = tool["parameters"]["properties"].as_object().unwrap();
        for word in ["enabled", "enable", "save", "run", "run_now", "confirm", "turn_on"] {
            assert!(!props.contains_key(word), "{word}");
        }
    }
}
