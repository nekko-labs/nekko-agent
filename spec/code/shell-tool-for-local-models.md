---
title: "The shell tool reads right for local models"
area: code
---

# The shell tool reads right for local models

## User intent

Part of the Qwen4 efficiency upgrades. In one Qwen4 chat on Windows the agent
ran 153 `bash` commands and 61 came back marked failed: 35 were `rg` or `dir`
searches that simply found nothing (exit 1), 18 were `| head` in cmd.exe
("'head' is not recognized"), 5 guessed paths and 3 mixed cmd and PowerShell
quoting. The model kept rewording commands that had in fact answered. The
`bash` tool should report what a command's outcome means, and the shell it
runs should have the helpers models reach for.

## Behavior

### A search that finds nothing is an answer (#4760)

`[implemented, unit- and integration-tested]` When a command exits 1 with
nothing on stderr and the command is a search, the result is a normal result,
`(no matches)`, after any stdout the command printed. Searches: `rg`, `grep`
(`egrep`, `fgrep`, `zgrep`), `ag`, `ack`, `findstr`, `git grep`, Windows'
`find` (cmd only) and PowerShell's `Select-String` (PowerShell only). cmd's
`dir` counts when its stderr is exactly `File Not Found`, and `where` when it
is exactly its "Could not find files" line.

Only when the exit status is clearly the search's: the last pipeline must end
in the search (a pipeline's status is its last command's, so
`git branch --contains X | findstr "main"` and
`git ls-tree -r main --name-only docs | findstr /i composer` count), and
everything before that pipeline must be either a directory change (the common
leading `cd /d <repo> &&`) or, joined by `&&`, a command that cannot exit 1
without a word on stderr (#4799). cmd and sh run `a && b | c` as
`a && (b | c)`, so when the whole exits 1 with stderr empty, such an `a`
succeeded and the search returned the 1:
`git log ... && git branch --contains X | findstr "main"` reads as
`(no matches)` after git log's output. Those commands are `echo` and git's
`log`, `show`, `branch`, `tag`, `status`, `ls-tree`, `ls-files`, `rev-parse`,
`rev-list`, `describe`, `remote`, `shortlog` and `blame` (git reports its own
errors as `fatal:`/`error:` with status 128 or 129), unless an option makes
them answer through their exit status (`-q`, `--quiet`, `--exit-code`,
`--check`, `--is-ancestor`) or a global option other than `-C`/`--no-pager`
comes first. Not `git diff` (outside a repository it compares files and exits
1 when they differ) and not `git config --get`.

Still a failure: `npm test && rg x`, `findstr a f && git branch | findstr x`
(the first search could be the 1), `rg x || echo none`, anything after `||`,
a leading command other than `cd` joined by `;` or `&`, a leading pipeline,
`rg x | head`, a `2>nul` or `2>&1` before the last pipeline (it could hide a
leading command's error), something on stderr, a subshell, or a command the
guardrails' lexer cannot read (an expansion, a redirection to a file): these
keep the plain `Command failed (exit code 1)` result. The Agent commands
terminal shows `(no matches)` for it.

### POSIX helpers in cmd.exe, and a hint when cmd does not know a program (#4761)

`[implemented, unit- and integration-tested on Windows]` The shell stays
cmd.exe (the guardrails, allowlist, delete guard and folder checks read
commands as cmd). When Git for Windows is installed, its `usr\bin` is added to
the **end** of every agent command's PATH, found from the `git.exe` on the
daemon's PATH (`<git>\cmd`, `<git>\bin` or `<git>\mingw64\bin`, and only when
`<git>\usr\bin\head.exe` exists). At the end, Windows' own `find`, `sort` and
`timeout` still win; head, tail, wc, sed, awk, grep, cut, tr, uniq, xargs,
diff, ls and cat now exist. MinGit (no `usr\bin`) adds nothing.

The tool description a Nekko chat sends gains one sentence naming the helpers
present on this computer ("Git's head, tail, ... also work in cmd.exe here."),
computed once per daemon so the cached prompt prefix does not change between
turns. Sandbox (container) chats and other platforms keep the description as
it was.

When cmd prints "is not recognized as an internal or external command", the
result ends with one line naming what to use instead: a cmd or PowerShell
equivalent for common POSIX names (`head`, `tail`, `grep`, `ls`, `cat`, `wc`,
`which`, `rm`, `cp`, `mv`, `touch`, `sed`, `awk`), the PowerShell wrapper for
a cmdlet name (`Get-ChildItem`), or a check-the-name line, plus the helpers
available here.

Safety: Git's `rm` and `unlink` are now reachable from cmd, so the delete
guard reads `rm` and `unlink` in cmd commands as it reads them in sh: `rm -rf
C:\`, `rm -rf /` and the rest are refused in every mode, and other deletes
ask as before. `bash -c` and `sh -c` scripts were already read as sh.

### A `cd` carries over to the chat's next command (#4763)

`[implemented, unit- and integration-tested]` Each `bash` call is a new
shell, and every call used to start in the chat project: in the Qwen4 chat,
131 of 153 commands began with `cd /d <repo> &&`. Now, when a command changes
directory (`cd`, `cd /d`, `chdir`, `pushd`, cmd's `cd..`, a leading
`cd X && ...` too), the folder it ended in is remembered for that chat, and
the next `bash` or `start_process` call that names no `cwd` starts there. The
result ends with one line: `(Working directory is now <dir>; the next command
starts there.)`. A failed command in a remembered folder starts with
`(Ran in <dir>.)`, since a relative path in it is relative to that folder.
Going back to the chat project forgets it. A call's own `cwd` argument still
wins and is not remembered.

How the final folder is learned: the command is read, not instrumented
(appending a `cd` probe would change the exit status cmd.exe reports). The
command is read as `&&` chains joined by `;`, newlines or cmd's `&`. A
chain's leading directory commands count when their folder exists (a `cd` to
a missing folder fails and skips the rest of its chain); a directory command
after another command counts only in the last chain of a command that exited
0. Anything uncertain leaves the folder as it was: `||`, sh's `&`, `popd`,
`cd -`, a `cd` inside a pipeline, a wildcard or variable, a UNC path, or a
command the guardrails' lexer cannot read. cmd's `cd D:\x` without `/d` from
drive C does not move.

Boundaries: the remembered folder must pass the same folder check as any
other path (the chat's folders, the app's scratch and attachments, and paths
the user approved; anything in No restrictions with the boundary off). A
`cd` outside them is not followed, and the result says so. A remembered folder
that is deleted or leaves the chat's folders is forgotten before the next
command. The guardrails, the delete guard's scope and the folder checks all
use the folder the command really starts in. The folder is kept in memory per
chat (with the chat's approved paths), so restarting the engine starts the
next command in the chat project again.

### A local model gets a short result and the whole output in a file (#4765)

`[implemented, unit- and integration-tested; not run against a live local model]`
The `bash` result cap was 60,000 UTF-16 units for every model. In the Qwen4
chat two outputs (82 KB and 170 KB) put 32k and 36k tokens into the context,
and every later call paid for them again.

Now, when the turn's model runs on this computer (a local provider kind, or
any provider on a loopback address) or its context window is known and under
65,536 tokens, a `bash` result is capped at 8,000 units. A longer result is
saved whole (after secret redaction, as the result is) to
`<app folder>/scratch/tool-output/<chat>/<call>.txt`, and the result keeps
its first three quarters of the cap and its last quarter (where a build or
test run says how it ended), with one line between them saying how much was
left out, where the whole output is, and to search it with rg or findstr or
read part of it with `read_file`'s line range. The scratch folder is inside
every local chat's folders, so reading it never prompts. Each chat keeps its
newest 20 saved outputs; older ones are removed as new ones are saved. With
no app folder (a context outside the engine), the result is cut with a note
and nothing is saved. Cloud models with larger windows keep the 60,000 cap
and the old head-only cut. Applies to every `bash` outcome (success, failure,
timeout, cancel); `read_file`, `grep` and `start_process` output keep their
own limits.

## Not done

- The hint and the helpers are Windows only; macOS and Linux already have them.
- `Select-String` is recognized only in PowerShell's own dialect; the `bash`
  tool on Windows runs cmd, so a `powershell -Command "... | Select-String"`
  keeps PowerShell's own exit status (0 when nothing matched).
- The remembered folder lives in the engine's memory, not the chat file.
- Saved outputs of a deleted chat stay in `scratch/tool-output` until the
  scratch folder is cleared.
- `read_file` keeps its 60,000-unit cap for every model.
- No before/after measurement on a live Qwen4 chat yet.
