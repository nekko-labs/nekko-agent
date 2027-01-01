//! The tool definitions sent to the model, as `BUILTIN_TOOLS` in
//! `packages/core/src/agent/tools.ts` declares them (the ported subset).

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A tool as the model sees it: `ToolSpec` from `providers/types.ts`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    /// JSON Schema for the input.
    pub parameters: Value,
}

/// The tools this crate executes, in `BUILTIN_TOOLS` order.
pub const PORTED_TOOLS: &[&str] = &["read_file", "write_file", "edit_file", "glob", "grep", "list_dir", "bash"];

/// Built-in tools that still run in the TS host: `browser` and `spawn_agent`
/// from `BUILTIN_TOOLS`, and the session-scoped extras (`ask_user`,
/// `update_plan`, `report_experiment`, `report_artifact`, `decide`).
pub const NOT_PORTED: &[&str] =
    &["browser", "spawn_agent", "ask_user", "update_plan", "report_experiment", "report_artifact", "decide"];

pub fn is_ported(name: &str) -> bool {
    PORTED_TOOLS.contains(&name)
}

fn spec(name: &str, description: &str, parameters: Value) -> ToolSpec {
    ToolSpec { name: name.into(), description: description.into(), parameters }
}

/// The specs for [`PORTED_TOOLS`], word for word.
pub fn builtin_tools() -> Vec<ToolSpec> {
    vec![
        spec(
            "read_file",
            "Read a file at an absolute or chat-project-relative path. Large files are truncated; use start_line and end_line (1-based, inclusive) to read later sections with line numbers.",
            json!({
                "type": "object",
                "properties": { "path": { "type": "string", "description": "Path to the file." },
                    "start_line": { "type": "integer", "minimum": 1, "description": "First line to read (1-based). Omit to read from the beginning." },
                    "end_line": { "type": "integer", "minimum": 1, "description": "Last line to read (inclusive). Defaults to 200 lines from start_line." } },
                "required": ["path"],
            }),
        ),
        spec(
            "write_file",
            "Create or overwrite a file with the given contents.",
            json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "content": { "type": "string" } },
                "required": ["path", "content"],
            }),
        ),
        spec(
            "edit_file",
            "Replace exact text in one file. Pass path and edits: use one array entry for a single replacement or up to 100 for a batch. Put old_string and new_string inside each entry, never at the top level. Each search must be non-empty and unique at its step. Replacements are literal; all validate before writing. Input, replacements and result are each limited to 8 MiB. This is not multi-file rollback or protection from concurrent writers.",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "edits": {
                        "type": "array", "minItems": 1, "maxItems": 100,
                        "description": "Ordered literal replacements; all must succeed before the file is written.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "old_string": { "type": "string", "minLength": 1 },
                                "new_string": { "type": "string" },
                            },
                            "required": ["old_string", "new_string"],
                            "additionalProperties": false,
                        },
                    },
                },
                "required": ["path", "edits"],
                "additionalProperties": false,
            }),
        ),
        spec(
            "glob",
            "Find files by path within the chat project or an explicit directory. The pattern matches the whole path relative to that directory: \"*.ts\" finds top-level files only, \"**/*.ts\" every folder. Sorted by path, at most 200. Skips what .gitignore ignores, .git, node_modules, build output and other repositories or worktrees inside the tree.",
            json!({
                "type": "object",
                "properties": { "pattern": { "type": "string", "description": "e.g. src/**/*.ts" }, "path": { "type": "string", "description": "Optional directory. Defaults to the chat project." } },
                "required": ["pattern"],
            }),
        ),
        spec(
            "grep",
            "Search file contents with ripgrep. Lists the files that match by default; set output_mode to \"content\" for the matching lines (path:line:text, with -A/-B/-C context) or \"count\" for matches per file. Narrow with glob or type. Skips what .gitignore ignores, .git, node_modules, build output, binary files and other repositories or worktrees inside the tree. Paths are relative to the searched folder and sorted; results come in pages of head_limit, and offset gets the next page.",
            json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string", "description": "A Rust regular expression (ripgrep syntax), case-sensitive unless -i is set. Escape literal ( ) [ ] { } . * + ? | ^ $ \\ with a backslash: interface\\{\\} finds interface{}. No look-around or backreferences." },
                    "path": { "type": "string", "description": "Optional file or directory to search. Defaults to the chat project." },
                    "glob": { "type": "string", "description": "Only files matching this glob, e.g. \"*.ts\", \"*.{ts,tsx}\", \"src/**/*.rs\"; start with ! to exclude, e.g. \"!**/test/**\". Separate several with spaces." },
                    "type": { "type": "string", "description": "Only files of this ripgrep type, e.g. rust, ts, js, py, go, java, md, json." },
                    "output_mode": { "type": "string", "enum": ["files_with_matches", "content", "count"], "description": "files_with_matches (default): matching file paths. content: matching lines. count: matching lines per file." },
                    "-i": { "type": "boolean", "description": "Case-insensitive search." },
                    "-n": { "type": "boolean", "description": "Show line numbers (content mode). Default true." },
                    "-A": { "type": "integer", "minimum": 0, "description": "Lines to show after each match (content mode)." },
                    "-B": { "type": "integer", "minimum": 0, "description": "Lines to show before each match (content mode)." },
                    "-C": { "type": "integer", "minimum": 0, "description": "Lines to show before and after each match (content mode)." },
                    "multiline": { "type": "boolean", "description": "Let a match span lines; . also matches a newline." },
                    "head_limit": { "type": "integer", "minimum": 1, "maximum": 1000, "description": "Most entries to return: lines, files or counts. Default 100." },
                    "offset": { "type": "integer", "minimum": 0, "description": "Skip this many entries first, to read the next page. Default 0." },
                },
                "required": ["pattern"],
            }),
        ),
        spec(
            "list_dir",
            "List the entries of a directory.",
            json!({
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"],
            }),
        ),
        spec(
            "bash",
            "Run a command and wait for it. Commands start in the chat project, and a cd carries over to the next command. Windows uses cmd.exe, not Bash or PowerShell; wrap PowerShell commands with powershell -NoProfile -Command. Unix uses /bin/sh. Subject to guardrails, risky commands require user approval. Killed after 120 seconds: for a dev server, a watcher, or anything that keeps running, use start_process instead of backgrounding it yourself.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "cwd": { "type": "string", "description": "Optional working directory." },
                },
                "required": ["command"],
            }),
        ),
    ]
}
