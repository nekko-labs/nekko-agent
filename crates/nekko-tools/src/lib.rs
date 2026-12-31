//! The agent's built-in tools for the engine daemon, ported from the TS host:
//! `executeTool` (`packages/host/src/tools.ts`), the guardrail classifier
//! (`packages/core/src/guardrails`), the pending-changes store
//! (`packages/host/src/changes.ts`) and the ported tools' `BUILTIN_TOOLS`
//! specs.
//!
//! The daemon's agent loop calls [`execute`] with a [`ToolContext`] per
//! call. It is held to the TS behaviour by frozen golden files
//! (`tests/golden`, edited by hand per docs/runbooks/golden-fixtures.md).
//!
//! Parity is the point, so the TS semantics are ported rather than
//! approximated: JavaScript regular expressions ([`jsre`]), Node's `path`
//! module ([`path`]), Node's fs error messages and directory order, UTF-16
//! lengths and `String()` coercion of tool arguments. The few deliberate
//! differences are listed where they live (the shell runner kills whole
//! process trees and can be cancelled; strings are never cut inside a
//! surrogate pair).

mod allowlist;
pub mod app_control;
mod bash;
mod changes;
mod context;
pub mod delete_guard;
mod deny;
mod edit_batch;
mod edit_miss;
mod exec;
pub mod git_safe;
pub mod gitguard;
mod guardrails;
pub mod hooks;
mod js;
pub mod jsre;
pub mod nodefs;
pub mod os_sandbox;
pub mod owners;
pub mod path;
pub mod procenv;
pub mod process;
mod sandbox;
mod search;
pub mod secrets;
pub mod secure_run;
mod shell_cwd;
mod shell_outcome;
mod spec;

pub use allowlist::Dialect;
pub use bash::{
    BashLimits, CommandRunner, Failure, POSIX_HELPERS, RunOutcome, RunRequest, ShellRunner, host_shell_note,
    platform_env, posix_helpers, shell,
};
pub use changes::{ChangeTracker, FileChange};
pub use context::{
    Approver, BoxFuture, Cancel, ChatMode, CommandLog, LaunchPolicy, ManagedLaunch, OtherProfile, SandboxMode,
    SyntaxCheck, ToolCall, ToolContext, ToolResult, Workspace, agent_terminal_id, approver_fn, plain_env_command,
};
pub use delete_guard::{DeleteScope, UNSAFE_DELETE, delete_roots};
pub use deny::{DenyHit, DenySet, filesystem_file_id};
pub use exec::{approve_new_file, execute, gate_folders, runs_without_asking, sanitize_for_terminal, save_new_file};
pub use guardrails::{
    Action, GuardrailDecision, GuardrailMatch, GuardrailRule, NOT_READ_ONLY, SHELL_SYNTAX, Severity, classify_command,
    classify_command_in, classify_command_scoped, default_guardrails,
};
pub use nodefs::code_name as node_error_code;
pub use process::{Processes, describe_process};
pub use sandbox::os::{
    Confinement, ManagedShell, Support as ConfinementSupport, bwrap_args, seatbelt_profile,
    support as confinement_support,
};
pub use sandbox::{
    Access, Blocked, ChatAccess, SharedChatAccess, assert_command_not_denied, assert_in_jail, assert_not_denied,
    assert_readable, assert_writable, command_paths, command_paths_in, drive_path, grant_folders, real_location,
    resolve_path, strip_doubled_workspace_prefix,
};
pub use search::{
    DEFAULT_HEAD_LIMIT, GLOB_LIMIT, GrepRequest, MAX_FILE_BYTES, SEARCH_BUDGET, SKIP as SEARCH_SKIP, SNIFF_BYTES, Stop,
    TreeFile, glob_tree, grep_tree, parse_grep,
};
pub use secrets::Secrets;
pub use spec::{NOT_PORTED, PORTED_TOOLS, ToolSpec, builtin_tools, is_ported};
