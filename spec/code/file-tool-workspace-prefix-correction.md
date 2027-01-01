---
title: "File tool workspace-prefix correction"
area: code
---

# File tool workspace-prefix correction

## User intent

Small models (observed with Gemma 4 E4B in the 2026-12-01 bench run #3772) often
prefix a relative path with the workspace folder's own name. Workspace root
`…/agent-bench`, model calls `read_file { path: "agent-bench/test.js" }`: the
tool resolves this to `…/agent-bench/agent-bench/test.js`, which does not exist,
and returns an error. In one run 8 of 9 tool calls failed this way, leaving tasks
undone.

## Implemented

`read_file`, `write_file`, `edit_file`, and `list_dir` detect and silently
correct the doubled-prefix pattern:

- Only relative paths from the model are candidates; absolute paths are used as-is.
- The doubled path must not exist on disk. A real nested folder with the same name
  as its parent always wins.
- For reads and edits the stripped path must exist. For writes the stripped path's
  parent directory must exist (or the stripped path itself, for overwrites).
- After stripping, the same workspace-jail and read-only-root checks apply to the
  stripped path.
- When the correction fires, the tool result includes one short note naming the
  path actually used, so the model learns for subsequent calls.
- The fix lives in one shared helper (`strip_doubled_workspace_prefix` in
  `crates/nekko-tools/src/sandbox.rs`) called from each handler.

## Acceptance

- `read_file { path: "ws-name/file.js" }` where workspace root ends in `ws-name`
  resolves to `<root>/file.js` when the doubled path is absent and the file exists.
- A real nested `<root>/ws-name/file.js` (literal doubled folder) is read without
  correction.
- `write_file { path: "ws-name/out.txt" }` creates `<root>/out.txt`.
- Absolute paths are unaffected.
- `..` escapes through or alongside the doubled prefix are caught by the existing
  jail check before the correction runs.
- A note appears in the tool result when the path was corrected.
- Cargo tests in `crates/nekko-tools/tests/workspace_prefix.rs` cover all five
  cases.

## The bash tool's cwd (2026-12-01)

`[implemented, unit-tested]` The same rule applies to the `bash` tool's `cwd`
argument: `bash { command: "node test.js", cwd: "ws-name" }` runs in the
workspace root when `<root>/ws-name` does not exist, with the same one-line note
in the result. The correction happens before the guardrail scope is computed,
so approvals see the folder the command really runs in.

A `cwd` that does not exist at all now fails as `Directory not found: <path>`.
It used to surface as `Command failed: spawn <shell> ENOENT`, which models read
as the shell or the program being missing (Gemma concluded `node` was not
installed and stopped). The check runs only after the spawn fails, so a command
in an existing folder pays nothing for it.

## grep and glob (2026-12-12)

`[implemented, integration-tested]` `grep` and `glob` take the same correction
on their `path` (#4762), with the same note in the result and the same folder
checks on the corrected path. See *The grep and glob tools search like ripgrep*.
