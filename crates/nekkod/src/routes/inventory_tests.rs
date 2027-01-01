//! The canary inventory is complete (routes/inventory.rs): every channel the
//! router serves and every tool an agent can call is classified once, a
//! bound caller is refused exactly the person-level channels, and each tool
//! names the canary that drives it.

use super::inventory::{self, Level, MACHINE, PERSON, PROFILE, TOOLS};
use serde_json::Value;
use std::collections::BTreeSet;

/// Every channel a caller can name: the router's table with every optional
/// service, and those wire.rs answers before it (Settings > Security, the
/// connected computers).
fn served() -> BTreeSet<&'static str> {
    let t = super::Table::new(true, true);
    let mut all: BTreeSet<&'static str> = t.handlers.keys().copied().collect();
    all.extend(crate::security::CHANNELS);
    all.extend(crate::computers::CHANNELS);
    all
}

fn twice<'a>(names: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = BTreeSet::new();
    names.filter(|n| !seen.insert(*n)).collect()
}

#[test]
fn every_channel_is_classified_exactly_once() {
    let listed: BTreeSet<&str> = PERSON.iter().chain(PROFILE).chain(MACHINE).copied().collect();
    let repeated = twice(PERSON.iter().chain(PROFILE).chain(MACHINE).copied());
    assert!(repeated.is_empty(), "listed more than once in routes/inventory.rs: {repeated:?}");
    let served = served();
    let missing: Vec<&&str> = served.difference(&listed).collect();
    assert!(
        missing.is_empty(),
        "new channels: classify each in routes/inventory.rs (person, profile or machine), and if it reads a \
         profile's data make sure tests/daemon/profiles_canary.rs drives it: {missing:?}"
    );
    // The CI runner channels are served on unix only (routes.rs); they stay
    // classified everywhere so the inventory is one list.
    let stale: Vec<&&str> = listed.difference(&served).filter(|c| cfg!(unix) || !c.starts_with("runner:")).collect();
    assert!(stale.is_empty(), "no longer served; remove from routes/inventory.rs: {stale:?}");
}

#[test]
fn a_bound_caller_is_refused_every_person_level_channel_and_no_other() {
    for channel in served() {
        assert_eq!(super::callers::person_only(channel), inventory::level(channel) == Some(Level::Person), "{channel}");
    }
}

/// Every tool a turn can offer: the catalog's (built-in, the chat's own, the
/// picture and clip tools, and every name in its category table), the
/// daemon's memory and secret tools, and Claude Code's bridge, which offers
/// the same names.
fn tool_names() -> BTreeSet<String> {
    let c = nekko_turn::catalog::catalog();
    let name = |v: &Value| v["name"].as_str().unwrap_or_default().to_string();
    let mut names: BTreeSet<String> = c.builtin.iter().chain(&c.media).map(name).collect();
    for t in [
        &c.agent_watch,
        &c.update_plan,
        &c.set_chat_title,
        &c.complete_session,
        &c.report_experiment,
        &c.report_artifact,
        &c.ask_user,
        &c.decide,
        &c.video,
    ] {
        names.insert(name(t));
    }
    names.extend(c.tool_categories.keys().cloned());
    names.insert(nekko_turn::plan::RECALL_MEMORY.to_string());
    names.extend(
        [nekko_turn::plan::SEARCH_CHATS, nekko_turn::plan::READ_CHAT, nekko_turn::plan::TODOS].map(str::to_string),
    );
    names.insert(nekko_turn::secret::REQUEST_SECRET.to_string());
    names.insert(nekko_turn::system_permission::REQUEST_SYSTEM_PERMISSION.to_string());
    names.insert(nekko_turn::automation_tool::PROPOSE_AUTOMATION.to_string());
    names.extend([crate::harness::BRIDGE_WATCH, crate::harness::BRIDGE_TITLE].map(str::to_string));
    names.extend(crate::harness::BRIDGE_MEDIA.map(str::to_string));
    names
}

#[test]
fn every_agent_tool_is_classified_and_names_how_it_is_proved() {
    let listed: BTreeSet<String> = TOOLS.iter().map(|(t, ..)| t.to_string()).collect();
    let repeated = twice(TOOLS.iter().map(|(t, ..)| *t));
    assert!(repeated.is_empty(), "listed more than once in routes/inventory.rs TOOLS: {repeated:?}");
    let names = tool_names();
    let missing: Vec<&String> = names.difference(&listed).collect();
    assert!(
        missing.is_empty(),
        "new agent tools: classify each in routes/inventory.rs TOOLS with the canary that drives it: {missing:?}"
    );
    let stale: Vec<&String> = listed.difference(&names).collect();
    assert!(stale.is_empty(), "no longer offered; remove from routes/inventory.rs TOOLS: {stale:?}");
    // A one-word cover is a canary's name: it has to exist.
    let suite = include_str!("../../tests/daemon/profiles_canary.rs");
    for (tool, _, cover) in TOOLS {
        if !cover.contains(' ') {
            assert!(suite.contains(&format!("async fn {cover}(")), "{tool}: no canary named {cover}");
        }
    }
}
