//! Phone remote access for the engine daemon (PF14): the relay v2 agent that
//! lets a paired phone drive this machine with no inbound ports, ported from
//! `packages/host/src/relay.ts`, `remote.ts` and `packages/shared/src/remote.ts`
//! / `e2e.ts`.
//!
//! The phone apps (Expo, iOS, Android) and `apps/relay-server` speak this protocol,
//! so it is held to the TS code frame for frame by a frozen golden set
//! (`tests/golden`, a record of the deleted TS code): key derivation, sealed frames,
//! HELLO verdicts, the `remote.json` written across a run of operations, and
//! the agent's exact output for a scripted session.

pub mod agent;
pub mod card;
pub mod chat_links;
pub mod client;
mod dial;
pub mod e2e;
mod finishes;
pub mod fleet;
pub mod hello;
pub mod jsobj;
pub mod phone;
pub mod phone_artifacts;
pub mod phone_automations;
pub mod phone_changes;
pub mod phone_files;
pub mod phone_finder;
pub mod phone_git;
pub mod phone_image;
pub mod phone_media;
pub mod phone_modes;
pub mod phone_profiles;
pub mod phone_providers;
pub mod phone_repos;
pub mod phone_terminal;
pub mod phone_thumbs;
pub mod phone_tone;
pub mod phone_views;
pub mod phone_voice;
pub mod proof;
pub mod route;
pub mod saved_copy;
pub mod service;
pub mod socket;
pub mod step_up;
pub mod step_up_register;

pub use agent::{AgentCore, Out, PUSH_TEST_CHANNEL, RELAYED_EVENTS, RUNNER_ALERT};
pub use phone::{Activity, DeviceAccess, Devices, PhoneDevice};
pub use phone_terminal::PhoneTerminals;
pub use service::{CHANNELS, Clock, Link, LinkHandle, RemoteService, Verifier, system_clock};
pub use socket::{
    ATTENTION_GAP, Access, AccessTicket, Dispatcher, Events, Pending, PhoneCall, PhoneDispatcher, RelayAgent, Spawn,
    Summaries, agent_url,
};

/// Every public IPC channel the host's dispatcher serves (`IpcChannels`,
/// written by the golden test); the daemon's internal callbacks (`turn:*`,
/// `loop:*`, ...) are not among them. A paired phone may call only the subset
/// `phone` allows.
pub fn public_channels() -> &'static [String] {
    static LIST: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    LIST.get_or_init(|| serde_json::from_str(include_str!("channels.json")).unwrap_or_default())
}

/// Whether `channel` is a public host channel (see `phone::channel_allowed` for phones).
pub fn is_public(channel: &str) -> bool {
    public_channels().iter().any(|c| c == channel)
}
