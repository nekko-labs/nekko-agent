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
in the search (a pipeline's status is its last command's), and everything
before that pipeline must only change directory (the common leading
`cd /d <repo> &&`). `npm test && rg x`, `rg x || echo none`, `rg x | head`,
a subshell, or a command the guardrails' lexer cannot read (an expansion, a
redirection to a file) keep the plain `Command failed (exit code 1)` result.
The Agent commands terminal shows `(no matches)` for it.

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

## Not done

- The hint and the helpers are Windows only; macOS and Linux already have them.
- `Select-String` is recognized only in PowerShell's own dialect; the `bash`
  tool on Windows runs cmd, so a `powershell -Command "... | Select-String"`
  keeps PowerShell's own exit status (0 when nothing matched).
