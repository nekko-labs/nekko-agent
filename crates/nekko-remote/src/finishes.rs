//! Which finished runs a phone is told about (spec/phone/one-updating-notification.md).
//!
//! A `done` alone does not say whether anyone should hear of it: a sub-agent
//! ends inside another chat's work, and a chat that watches a PR has not
//! finished yet. Both are only in the chat list, so a finish waits here until
//! that list was read. Once no chat has worked for `QUIET`, one `idle` says the
//! whole batch is done: the only finish that makes a sound.

use crate::card::Cards;
use serde_json::Value;
use std::collections::BTreeMap;

/// Nothing worked or waited for this long (seconds): all done.
pub const QUIET: f64 = 60.0;
/// A list that was not read by now can't be: the push goes out rather than get lost.
const LIST_WAIT: f64 = 5.0;
/// How often a finished chat that still watches something is looked at again.
const RECHECK: f64 = 60.0;

/// What to tell the phones.
#[derive(Debug, Clone, PartialEq)]
pub enum Tell {
    /// This chat's run ended: `kind` is `finished` or `failed`.
    Ended { chat: String, kind: &'static str },
    /// Nothing has been working for a while, after something ended.
    Idle,
}

#[derive(Default)]
pub struct Finishes {
    /// Ended, and waiting for the chat list: chat, kind and when.
    held: Vec<(String, &'static str, f64)>,
    /// Ended, but something may still wake them.
    watching: BTreeMap<String, &'static str>,
    wants: bool,
    listed_at: f64,
    /// Something was told since the last `Idle`.
    told: bool,
    quiet_since: f64,
}

impl Finishes {
    /// An `agent:event`, after `Cards::on_event` has seen it.
    pub fn on_event(&mut self, e: &Value, stopped: bool, now: f64) {
        let (Some(chat), Some(ty)) =
            (e.get("sessionId").and_then(Value::as_str), e.get("type").and_then(Value::as_str))
        else {
            return;
        };
        let kind = match ty {
            "done" => "finished",
            "error" if !stopped => "failed",
            // A chat's background work changed: it may have nothing left to wait for.
            "claude_code_background" => {
                self.wants |= self.watching.contains_key(chat);
                return;
            }
            _ => return,
        };
        self.watching.remove(chat);
        self.held.retain(|(id, ..)| id != chat);
        self.held.push((chat.to_string(), kind, now));
        self.wants = true;
    }

    /// Whether to read the chat list now (true once per need).
    pub fn wants_list(&mut self) -> bool {
        std::mem::take(&mut self.wants)
    }

    /// The chat list was read into `cards`.
    pub fn listed(&mut self, cards: &Cards, now: f64) -> Vec<Tell> {
        self.listed_at = now;
        let mut out = Vec::new();
        for (chat, kind) in std::mem::take(&mut self.watching) {
            // Woken (its new run says how it ends), or gone from the list.
            if cards.is_running(&chat, now) {
                continue;
            }
            match cards.listed(&chat) {
                Some(s) if s.visible && s.watching => {
                    self.watching.insert(chat, kind);
                }
                Some(s) if s.visible => out.push(self.tell(chat, kind, now)),
                _ => {}
            }
        }
        out.extend(self.release(cards, now, false));
        out
    }

    /// Call often: finishes whose list never came, and the end of a batch.
    pub fn tick(&mut self, cards: &Cards, now: f64) -> Vec<Tell> {
        let mut out = self.release(cards, now, true);
        if !self.watching.is_empty() && now - self.listed_at >= RECHECK {
            self.listed_at = now;
            self.wants = true;
        }
        if self.told {
            if !self.held.is_empty() || cards.any_running(now) {
                self.quiet_since = now;
            } else if now - self.quiet_since >= QUIET {
                self.told = false;
                out.push(Tell::Idle);
            }
        }
        out
    }

    fn release(&mut self, cards: &Cards, now: f64, late_only: bool) -> Vec<Tell> {
        let mut out = Vec::new();
        for (chat, kind, at) in std::mem::take(&mut self.held) {
            let late = now - at >= LIST_WAIT;
            if late_only && !late {
                self.held.push((chat, kind, at));
                continue;
            }
            // Already on its next message: that run says how it ends.
            if cards.is_running(&chat, now) {
                continue;
            }
            match cards.listed(&chat) {
                Some(s) if !s.visible => {}
                Some(s) if s.watching => {
                    self.watching.insert(chat, kind);
                }
                Some(_) => out.push(self.tell(chat, kind, now)),
                None if late => out.push(self.tell(chat, kind, now)),
                None => self.held.push((chat, kind, at)),
            }
        }
        out
    }

    fn tell(&mut self, chat: String, kind: &'static str, now: f64) -> Tell {
        self.told = true;
        self.quiet_since = now;
        Tell::Ended { chat, kind }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Computer {
        cards: Cards,
        finishes: Finishes,
        list: Value,
    }

    impl Computer {
        fn new(list: Value) -> Self {
            Self { cards: Cards::default(), finishes: Finishes::default(), list }
        }
        fn event(&mut self, chat: &str, ty: &str, now: f64) {
            let e = json!({ "sessionId": chat, "type": ty, "message": "boom" });
            self.cards.on_event(&e, now);
            self.finishes.on_event(&e, false, now);
        }
        /// The event, then the chat list it asks for.
        fn heard(&mut self, chat: &str, ty: &str, now: f64) -> Vec<Tell> {
            self.event(chat, ty, now);
            self.read(now)
        }
        fn read(&mut self, now: f64) -> Vec<Tell> {
            if !self.finishes.wants_list() {
                return Vec::new();
            }
            self.cards.set_summaries(&self.list, now);
            self.finishes.listed(&self.cards, now)
        }
        fn tick(&mut self, now: f64) -> Vec<Tell> {
            self.finishes.tick(&self.cards, now)
        }
    }

    fn ended(chat: &str, kind: &'static str) -> Vec<Tell> {
        vec![Tell::Ended { chat: chat.into(), kind }]
    }

    #[test]
    fn only_chats_a_phone_lists_are_told() {
        let mut c = Computer::new(json!([
            { "id": "top" }, { "id": "sub", "parentSessionId": "top" },
            { "id": "task", "taskId": "t" }, { "id": "training", "trainingRunId": "r" },
            { "id": "api", "apiCreated": true },
        ]));
        for hidden in ["sub", "task", "training", "api"] {
            assert_eq!(c.heard(hidden, "done", 0.0), [], "{hidden}");
            assert_eq!(c.heard(hidden, "error", 1.0), [], "{hidden}");
        }
        assert_eq!(c.heard("top", "done", 2.0), ended("top", "finished"));
        assert_eq!(c.heard("top", "error", 3.0), ended("top", "failed"));
    }

    #[test]
    fn a_chat_missing_from_the_list_waits_and_then_goes_out() {
        let mut c = Computer::new(json!([]));
        assert_eq!(c.heard("new", "done", 0.0), []);
        assert_eq!(c.tick(4.9), []);
        assert_eq!(c.tick(5.0), ended("new", "finished"));
        assert_eq!(c.tick(6.0), []);
    }

    #[test]
    fn a_list_that_cannot_be_read_loses_nothing_but_a_known_sub_agent() {
        let mut c = Computer::new(json!([{ "id": "top" }, { "id": "sub", "parentSessionId": "top" }]));
        c.heard("top", "done", 0.0);
        c.event("top", "done", 10.0);
        c.event("sub", "done", 10.0);
        assert_eq!(c.tick(15.0), ended("top", "finished"));
    }

    #[test]
    fn a_watching_chat_is_told_once_it_stops_watching() {
        let mut c = Computer::new(json!([{ "id": "pr", "activeWatchCount": 1 }]));
        assert_eq!(c.heard("pr", "done", 0.0), []);
        c.tick(30.0);
        assert_eq!(c.read(30.0), [], "not looked at again yet");
        c.tick(60.0);
        assert_eq!(c.read(60.0), [], "still watching");
        c.list = json!([{ "id": "pr" }]);
        c.tick(120.0);
        assert_eq!(c.read(120.0), ended("pr", "finished"));
    }

    #[test]
    fn a_watch_that_wakes_its_chat_is_told_by_the_run_it_started() {
        let mut c = Computer::new(json!([{ "id": "pr", "backgroundWatchCount": 1 }]));
        c.heard("pr", "done", 0.0);
        c.list = json!([{ "id": "pr" }]);
        c.event("pr", "text", 50.0);
        c.tick(60.0);
        assert_eq!(c.read(60.0), []);
        assert_eq!(c.heard("pr", "error", 70.0), ended("pr", "failed"));
    }

    #[test]
    fn a_chat_already_on_its_next_message_is_not_finished() {
        let mut c = Computer::new(json!([{ "id": "a" }]));
        c.event("a", "done", 0.0);
        c.event("a", "tool_approval_required", 0.1);
        assert_eq!(c.read(0.2), []);
    }

    #[test]
    fn all_done_comes_once_a_minute_after_the_last_chat_stops() {
        let mut c = Computer::new(json!([{ "id": "a" }, { "id": "b" }, { "id": "sub", "parentSessionId": "a" }]));
        c.event("a", "text", 0.0);
        c.event("b", "text", 0.0);
        c.heard("a", "done", 10.0);
        assert_eq!(c.tick(200.0), [], "b still works");
        c.heard("b", "done", 210.0);
        // A hidden run does not hold it back.
        c.event("sub", "text", 220.0);
        assert_eq!(c.tick(269.0), []);
        assert_eq!(c.tick(270.0), [Tell::Idle]);
        assert_eq!(c.tick(900.0), [], "once");
    }

    #[test]
    fn a_waiting_approval_holds_all_done_back_and_nothing_told_means_no_all_done() {
        let mut c = Computer::new(json!([{ "id": "a" }, { "id": "b" }]));
        c.event("b", "tool_approval_required", 0.0);
        assert_eq!(c.tick(500.0), []);
        c.heard("a", "done", 510.0);
        assert_eq!(c.tick(700.0), []);
        c.event("b", "tool_result", 710.0);
        assert_eq!(c.heard("b", "error", 720.0), ended("b", "failed"));
        assert_eq!(c.tick(780.0), [Tell::Idle]);
    }
}
