//! The Claude Agent provider's engine: Nekko drives the user's own,
//! unmodified `claude` binary headless instead of calling a model itself.
//!
//! Anthropic's terms allow a Claude plan to power work in a third-party app
//! only through Claude Code itself, signed in through Claude Code's own
//! `/login`. So Nekko is the cockpit around Claude Code here: it starts the
//! binary, writes the user's messages to it, renders its stream, answers its
//! permission prompts (which Claude Code sends on its own stream with
//! `--permission-prompt-tool stdio`, as the Agent SDK has it do) and keeps
//! the chat in Nekko's own transcript. Claude Code runs the loop and the tools.
//!
//! What this crate never does, by design (see the design's "Context"):
//!
//! - read, copy or store Claude Code's credentials (the config directory's
//!   credential file, the keychain). Sign-in status comes from
//!   `claude auth status` only. Which folders the user trusts is the one
//!   thing read from `.claude.json` ([`leave_out_folder_settings`]);
//! - set `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_AUTH_TOKEN`: the child
//!   inherits the user's environment, plus `CLAUDE_CONFIG_DIR` only when the
//!   provider names a second Claude Code account ([`account_config_dir`]);
//! - patch or wrap the binary, or pass `--system-prompt`, `--bare`,
//!   `--dangerously-skip-permissions` or the `bypassPermissions` mode. The
//!   permission modes this crate can express ([`PermissionMode`]) leave no way
//!   to ask for them.
//!
//! - [`locate`]: find the installed `claude` and its version.
//! - [`auth_status`]: whether, and how, Claude Code is signed in.
//! - [`Session`]: one long-lived child per chat (`-p` stream-json).
//! - [`Mapper`]: Claude Code's stream-json, line by line, as Nekko's agent
//!   events and transcript messages.
//! - [`plan_call`]: Claude Code's own plan (`TodoWrite`, `TaskCreate`,
//!   `TaskUpdate`) as changes to the chat's plan, for the plan sheet.
//! - [`run_turn`]: one Nekko turn over a session, with Stop (the stream-json
//!   interrupt, a process-tree kill only as the fallback) and Steer
//!   (interrupt, then send).

mod account;
mod apps;
mod auth;
mod folder_settings;
mod host_env;
mod locate;
mod map;
mod plan;
mod session;
mod subagent_log;
mod turn;

pub use account::{MAX_ACCOUNT_LEN, account_config_dir, is_account_name};
pub use apps::{Detected, SearchEnv, detect_app, find_in, valid_bin_name};
pub use auth::{AuthStatus, auth_status, parse_auth_status};
pub use folder_settings::{
    LEFT_OUT as FOLDER_SETTINGS_LEFT_OUT, Trusted as TrustedFolders, Untrusted as UntrustedFolder,
    leave_out as leave_out_folder_settings, review as review_folder_settings,
};
pub use host_env::host_session_vars;
pub use locate::{ClaudeBin, MIN_VERSION, locate, parse_version, pick_windows_candidate};
pub use map::{
    Init, Mapped, Mapper, Outcome, ReportedContext, StopKind, Subagent, TurnEnd, USER_STOPPED, user_content,
};
pub use plan::{PLAN_TOOLS, PlanCall, plan_call};
pub use session::{
    Answer, BackgroundCommand, BackgroundCommands, Controls, LaunchSpec, LineWriter, PendingControl, PermissionMode,
    STDIO_PROMPTS, Session, SessionStart, Watcher, control_error_line, control_success_line, interrupt_line,
    is_passive, launch_args, new_session_id, set_effort_request, set_model_request, set_permission_mode_request,
    user_line,
};
pub use subagent_log::{
    agent_call, claude_config_dir, find_transcript, read_transcript, tool_call_ids, transcript_messages,
};
pub use turn::{Asks, Transport, TurnExit, TurnInput, run_turn};
