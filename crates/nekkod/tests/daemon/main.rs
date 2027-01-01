//! End to end: the real `nekkod` binary, exercised over HTTP and both sockets.
//!
//! One test binary with a module per domain, not a binary per file: `cargo test`
//! runs test binaries one after another, so splitting them would add up each
//! file's slowest test instead of running all of them at once.

#[path = "../common/mod.rs"]
mod common;

mod agent_app;
mod app_config;
mod artifacts;
mod assist;
mod automation;
mod backendless;
mod claude_code;
mod claude_policy;
mod computers;
// Voice and video tests that run only on some systems: their helpers have no use in the others' builds.
#[cfg_attr(windows, allow(dead_code, unused_imports, unused_variables))]
mod convert;
mod desktop;
#[cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports, unused_variables))]
mod edit;
mod engine;
mod fleet_allocation;
mod fleet_setup;
mod git;
mod image_boundary;
mod injection;
mod lifecycle;
#[cfg_attr(windows, allow(dead_code, unused_imports, unused_variables))]
mod narrate;
mod native;
mod orchestrate_fusion;
mod plugins;
mod profiles;
mod profiles_canary;
mod project_icon_publish;
mod projects;
mod remote;
mod runner;
mod sandbox;
mod sessions;
mod settings;
mod storage;
mod tools;
#[cfg_attr(windows, allow(dead_code, unused_imports, unused_variables))]
mod transcribe;
mod turns;
mod voice_e2e;
#[cfg_attr(windows, allow(dead_code, unused_imports, unused_variables))]
mod voice_over;
#[cfg_attr(windows, allow(dead_code, unused_imports, unused_variables))]
mod voice_over_live;
mod voice_phone;
mod voice_words;
mod wire;

/// Not a test of its own: with the env var set, this process is a fake `claude -p`.
#[test]
fn fake_claude() {
    claude_code::fake_claude();
}

/// Not a test of its own: with the env var set, this process is a fake `opencode acp`.
#[test]
fn fake_acp_agent() {
    agent_app::fake_acp_agent();
}
