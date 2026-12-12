---
title: "The grep and glob tools search like ripgrep"
area: code
---

# The grep and glob tools search like ripgrep

`[implemented 2026-12-12, #4762; Rust unit, integration and golden tests; timed on this repository; not yet re-run in a live Qwen4 chat]`

## User intent

An agent should find code with the built-in `grep` tool instead of shelling out to `rg`. In one Qwen4 chat on this repository the model ran `rg` through the shell 117 times, because `grep` had no file filter, no files-only mode, no context lines and no case control, stopped at 100 lines, ignored `.gitignore`, and walked every `target-*` build folder and every repository copy under `.worktrees` and `.claude/worktrees`. A later code-mode run of `tools.grep` on the repository root sat for more than 6 minutes. Searching must be fast, bounded and shaped the way coding agents already expect.

## What ships

Both tools walk with ripgrep's own crates (`ignore` for a parallel walk, `grep-searcher` and `grep-regex` for matching), in `crates/nekko-tools/src/search.rs`. Code mode's `tools.grep` and `tools.glob` run the same code.

**What a search skips.** Files the tree's `.gitignore`, `.ignore` and git's exclude files ignore (also in a folder that is not a git repository, and from a parent folder's ignore file); `.git`, `.hg`, `.svn`, `node_modules`, `dist`, `out`, `build`, `.next`, `target`, `.venv` and `coverage` folders; any folder below the search root that holds a `.git` file or folder (another repository, a git worktree, a submodule); any folder tagged with `CACHEDIR.TAG` (cargo build folders under any name); symbolic links and junctions; and everything in the deny set (another profile's files). A search rooted in one of these folders searches it. Hidden files are searched (`.github`, `.claude`).

**grep parameters.**

| Parameter | Meaning |
| --- | --- |
| `pattern` | A Rust regular expression (ripgrep syntax). Required. No look-around or backreferences. |
| `path` | A file or folder. Defaults to the chat project. A doubled workspace name is taken off, as for the other file tools. |
| `glob` | Only files matching the glob (`*.ts`, `*.{ts,tsx}`, `src/**/*.rs`); `!` excludes (`!**/test/**`). Several are separated by spaces or commas. |
| `type` | A ripgrep file type (`rust`, `ts`, `py`, ...). |
| `output_mode` | `files_with_matches` (default), `content` or `count`. |
| `-i` | Case-insensitive. Off by default. |
| `-n` | Line numbers in content mode. On by default. |
| `-A`, `-B`, `-C` | Context lines after, before, or both (content mode, at most 50). |
| `multiline` | A match may span lines, and `.` matches a newline. |
| `head_limit` | Entries per page: lines, files or counts. Default 100, at most 1,000. |
| `offset` | Entries to skip, to read the next page. |

Other agents' names for the same options are accepted too (`include` for `glob`, `limit` for `head_limit`, `case_insensitive`, `context`), as are numbers and booleans sent as strings.

**Why files_with_matches is the default.** A broad first search costs one line per file rather than one per match, which matters most for local models with small context windows, and it is the default coding agents are trained on (Claude Code's Grep). The model then narrows with `glob`, `type` or `path` and asks for `content`.

**Output.** Paths are relative to the search root, with `/`, sorted folder by folder, so the same search always gives the same pages. Content lines read `path:line:text`, context lines `path-line-text`, with `--` between groups; a line is cut at 300 characters. Count mode lists `path:count` and a total. Nothing found is `(no matches)`. Notes follow the results after a blank line: which page this is and the `offset` of the next one, files over 1 MB that a walk did not search (a file given as `path` is searched whatever its size), and a stop.

**Stops.** A walk stops when the turn is cancelled, after 20 seconds, or after 20,000 result lines (or glob paths), and answers with what it has and a note saying the results are incomplete and how to narrow the search. The walk runs on a blocking thread, so it never holds up the daemon. A page is at most 40,000 characters.

**glob.** Its pattern language is unchanged (the whole relative path, `**` across folders), its walk is the same as grep's, its results are sorted, and past 200 a note says how many there were.

**Errors.** A bad regex, glob or type is an error result that quotes the pattern and says what to change (escape the punctuation; set `multiline` for `\n`; use a ripgrep type name). Binary files (a NUL byte) are skipped.

## Boundaries

- The folder check (`assert_readable`), the jail and the deny set apply as before: the root is checked before the walk, and every entry of the walk is checked against the deny set before it is read or listed.
- Sandbox (container) chats still run their own `grep` and `glob` inside the container (`crates/nekko-sandbox/src/helper.py`), which reads `pattern` and `path` only.

## Acceptance

- `crates/nekko-tools/tests/grep_tool.rs`: ignore files, worktrees, nested repositories and tagged caches are skipped (and searched when they are the root); a `.gitignore` counts without a `.git` folder; glob, type, case, content, count, context; bad patterns; the doubled workspace name; a cancelled turn; a 2,000-file tree plus a worktree copy of it.
- `crates/nekko-tools/tests/deny_set.rs`: denied folders never appear, in every output mode.
- `crates/nekko-tools/src/search.rs` unit tests: input parsing, paging, the time budget.
- `crates/nekko-tools/tests/golden/files.json`: the recorded calls, now in content mode, plus new steps for each option.
- Timing on this repository: `docs/perf-history.md`, #4762.
