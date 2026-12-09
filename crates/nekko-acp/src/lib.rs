//! The engine behind "run any ACP agent app in a Nekko chat" (spec
//! `spec/agents/agent-apps.md`, decision 0132): a client for the Agent Client
//! Protocol, JSON-RPC 2.0 over a child's stdio, written against the protocol
//! text (agentclientprotocol.com) in the same style as `nekko-harness`.
//!
//! Nekko drives the user's own copy of the app, with the user's own sign-in,
//! and never bundles, patches or signs in to it. What this crate never does:
//! call `authenticate`, read or set an app's credentials, or run a launch
//! command that did not come from [`catalog`].
//!
//! - [`catalog`]: the apps the daemon may start, by catalog id.
//! - [`Agent`]: one running app and its session (`initialize`, `session/new`,
//!   `session/resume` or `session/load`).
//! - [`Mapper`]: `session/update` as Nekko's agent events and transcript messages.
//! - [`run_turn`]: one Nekko turn: `session/prompt`, what the app asks of
//!   Nekko ([`Host`]), Stop (`session/cancel`, a process-tree kill only as the
//!   fallback) and Steer (cancel, then send).
//! - [`read_text_file`], [`write_text_file`]: `fs/*`, after the caller's check.
//!
//! Why not the `agent-client-protocol` crate (Apache-2.0)? Its connection is
//! a closure-driven runtime on its own executor and process spawner, with
//! protocol v1 and v2 types behind builders. This client needs three things it
//! does not give: Nekko's process handling (Windows `.cmd` shims, `taskkill /T`
//! as the Stop fallback), requests answered from concurrent tasks so a
//! permission waiting on a person never blocks the stream, and tolerant
//! parsing, since each app differs at the edges of the protocol. The wire is
//! newline JSON and a dozen methods, so it is smaller to own than to bend.

pub mod agent;
pub mod catalog;
#[cfg(feature = "fake-agent")]
pub mod fake;
pub mod fs;
pub mod map;
pub mod proc;
pub mod turn;
pub mod wire;

pub use agent::{Agent, AgentInfo, ClientCaps, PROTOCOL_VERSION, SignIn, Started, sign_in_state};
pub use catalog::{APPS, AppDef, Unattended, app, uses_adapter};
pub use fs::{read_text_file, write_text_file};
pub use map::{Mapped, Mapper, Outcome, TurnEnd, USER_STOPPED};
pub use proc::{Launch, which};
pub use turn::{Host, HostFuture, TurnExit, TurnInput, prompt_blocks, run_turn};
pub use wire::{RpcError, code};
