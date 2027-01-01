//! Connectors and workflow actions for the engine daemon (PF14), ported from
//! `packages/core/src/connectors`: the reads (`fetch`) that feed chat context
//! and the Connectors page, the polls workflow listeners run, and the action
//! runners workflow steps call. Every request and result matches the TS code
//! (held to it by `tests/golden/connectors.json`, a frozen record of the
//! deleted TS code).

pub mod account_reads;
pub mod accounts;
pub mod actions;
pub mod apple;
pub mod connectors;
pub mod gateway;
pub mod github;
pub mod gmail_compose;
pub mod http;
pub mod js;
pub mod my_tasks;
pub mod repos;

pub use actions::{Outcome, render_template, run_action, template_context};
pub use connectors::{can_poll, fetch, fetch_entry, poll, slack_signed_out, snippets};
pub use http::{Http, Net, Request, Response};
