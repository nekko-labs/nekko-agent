//! Reading what a `bash` command's exit means, so a model is not told a
//! command failed when it answered (#4760), and is told what to use when the
//! shell does not know a program (#4761).
//!
//! Both read the command with the guardrails' strict lexer
//! ([`crate::allowlist::split`]): a command it cannot read keeps the plain
//! "Command failed" result.

use crate::allowlist::{Dialect, Segment, git_subcommand, has_long, has_short, split};

/// A command word as the shell finds it: the file name, lower-cased, without `.exe`.
fn command_name(word: &str) -> String {
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word).to_ascii_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// `cd`, `chdir` or `pushd`: a command that only changes directory. A
/// failed one prints to stderr, so a no-match reading never hides it.
pub(crate) fn is_cd(words: &[String]) -> bool {
    words.first().is_some_and(|w| matches!(command_name(w).as_str(), "cd" | "chdir" | "pushd" | "cd.." | "cd\\"))
}

/// What a search's exit status 1 means for the last command of `words`'s kind.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Search {
    /// Exit 1 with nothing on stderr is "found nothing" (rg, grep, findstr...).
    Quiet,
    /// Exit 1 with exactly this message on stderr is "found nothing" (cmd's `dir`).
    Says(&'static str),
}

fn search_kind(words: &[String], d: Dialect) -> Option<Search> {
    let (first, args) = words.split_first()?;
    let name = command_name(first);
    match name.as_str() {
        "rg" | "grep" | "egrep" | "fgrep" | "zgrep" | "ag" | "ack" | "findstr" => Some(Search::Quiet),
        "select-string" | "sls" if d == Dialect::PowerShell => Some(Search::Quiet),
        // Windows' FIND (`find "text" file`); POSIX find's exit 1 is an error.
        "find" if d == Dialect::Cmd => Some(Search::Quiet),
        "git" => {
            // `git grep`, past the global options a search may carry.
            let mut i = 0;
            while let Some(a) = args.get(i) {
                match a.as_str() {
                    "--no-pager" | "-P" => i += 1,
                    "-C" | "-c" => i += 2,
                    _ => break,
                }
            }
            (args.get(i).map(String::as_str) == Some("grep")).then_some(Search::Quiet)
        }
        "dir" if d == Dialect::Cmd => Some(Search::Says("File Not Found")),
        "where" if d == Dialect::Cmd => Some(Search::Says("INFO: Could not find files for the given pattern(s).")),
        _ => None,
    }
}

/// A command that cannot fail without saying so on stderr, nor exit 1
/// quietly: in `a && b | rg x`, a run that exited 1 with nothing on stderr
/// got past it (#4799). `echo`, and git's listing and reading commands
/// without an option that makes them answer through their exit status
/// (`--quiet`, `--exit-code`, `--is-ancestor`...); git reports its own
/// errors as `fatal:` or `error:` with status 128 or 129. Not `git diff`,
/// which outside a repository compares files and exits 1 when they differ.
fn speaks_on_failure(words: &[String]) -> bool {
    let Some((first, args)) = words.split_first() else { return false };
    match command_name(first).as_str() {
        "echo" => true,
        "git" => {
            let Some(i) = git_subcommand(args) else { return false };
            let rest = &args[i + 1..];
            let quiet = has_short(rest, 'q')
                || has_long(rest, "--quiet", 4)
                || has_long(rest, "--exit-code", 3)
                || has_long(rest, "--check", 4)
                || has_long(rest, "--is-ancestor", 4);
            !quiet
                && matches!(
                    args[i].as_str(),
                    "log"
                        | "show"
                        | "branch"
                        | "tag"
                        | "status"
                        | "ls-tree"
                        | "ls-files"
                        | "rev-parse"
                        | "rev-list"
                        | "describe"
                        | "remote"
                        | "shortlog"
                        | "blame"
                )
        }
        _ => false,
    }
}

/// The exit status is the search's own "found nothing": the command exited
/// 1, the last pipeline ends in a search (its status is the pipeline's), and
/// everything before that pipeline is a leading `cd /d <repo> &&` or a
/// command joined by `&&` that cannot have exited 1 quietly
/// ([`speaks_on_failure`]), with no redirection that could hide its stderr.
/// cmd and sh both run `a && b | c` as `a && (b | c)`. Any other chain could
/// have exited 1 somewhere else.
pub fn is_no_match(command: &str, d: Dialect, exit_code: Option<i32>, stderr: &str) -> bool {
    if exit_code != Some(1) {
        return false;
    }
    let Ok(segments) = split(command, d) else { return false };
    let Some(last) = segments.last() else { return false };
    // The last pipeline starts after the last separator that is not a pipe.
    let start = segments[..segments.len() - 1].iter().rposition(|s| s.sep != "|").map_or(0, |i| i + 1);
    let leading_ok = segments[..start].iter().all(|s: &Segment| match s.sep {
        "&&" => is_cd(&s.words) || speaks_on_failure(&s.words),
        ";" | "\n" => is_cd(&s.words),
        "&" => d == Dialect::Cmd && is_cd(&s.words),
        _ => false,
    });
    if !leading_ok {
        return false;
    }
    // `2>nul` or `2>&1` before the last pipeline could hide the message of a
    // command that failed there (the lexer drops these redirections from the
    // words, so look at the text up to the last pipeline's first word).
    if start > 0 && command.chars().take(segments[start].ends[0]).any(|c| c == '>') {
        return false;
    }
    match search_kind(&last.words, d) {
        Some(Search::Quiet) => stderr.trim().is_empty(),
        Some(Search::Says(message)) => stderr.trim() == message,
        None => false,
    }
}

/// cmd's words for a program it cannot find.
const NOT_RECOGNIZED: &str = "is not recognized as an internal or external command";

/// The programs cmd did not know, in the order it said so: lines exactly in
/// cmd's form, `'<name>' is not recognized as ...`, so a search hit that
/// merely contains the words is not read as one.
fn unrecognized(stderr: &str) -> Vec<String> {
    stderr
        .lines()
        .filter_map(|line| {
            let rest = line.strip_prefix('\'')?;
            let (name, after) = rest.split_once("' ")?;
            (after.starts_with(NOT_RECOGNIZED) && !name.trim().is_empty()).then(|| name.trim().to_string())
        })
        .collect()
}

/// One line saying what to use instead of a program cmd did not recognize,
/// or `None` when cmd recognized everything. `stderr` is the command's (cmd
/// writes the message there); `helpers` are the POSIX tools this computer
/// has on the tool's PATH ([`crate::bash::posix_helpers`]).
pub fn not_recognized_hint(stderr: &str, helpers: &[&str]) -> Option<String> {
    let name = unrecognized(stderr).into_iter().next()?;
    let lower = command_name(&name);
    let instead = match lower.as_str() {
        "head" => Some(r#"powershell -NoProfile -Command "Get-Content FILE -TotalCount 20", or findstr /n "^" FILE"#),
        "tail" => Some(r#"powershell -NoProfile -Command "Get-Content FILE -Tail 20""#),
        "grep" | "egrep" | "fgrep" => Some("findstr (or rg if it is installed)"),
        "ls" => Some("dir /b"),
        "cat" => Some("type"),
        "wc" => Some(r#"find /c /v "" FILE to count lines"#),
        "which" => Some("where"),
        "pwd" => Some("cd with no argument"),
        "rm" => Some("del, or rmdir /s /q for a folder"),
        "cp" => Some("copy, or xcopy /e for a folder"),
        "mv" => Some("move"),
        "touch" => Some("type nul > FILE"),
        "sed" | "awk" => Some(r#"powershell -NoProfile -Command "..." (or the edit_file tool)"#),
        _ => None,
    };
    let cmdlet = name.contains('-') && name.chars().next().is_some_and(|c| c.is_ascii_uppercase());
    let available =
        if helpers.is_empty() { String::new() } else { format!(" Available here: {}.", helpers.join(", ")) };
    Some(match instead {
        _ if cmdlet => format!(
            "Hint: {name} is a PowerShell command and this shell is cmd.exe; run it as powershell -NoProfile -Command \"...\"."
        ),
        Some(instead) => format!("Hint: this shell is cmd.exe, which has no {name}; use {instead}.{available}"),
        None => format!(
            "Hint: this shell is cmd.exe and {name} is not on PATH (check the name, or where {name}).{available}"
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CMD: Dialect = Dialect::Cmd;
    const SH: Dialect = Dialect::Posix;

    #[test]
    fn a_search_that_found_nothing_is_an_answer() {
        for command in [
            "rg foo",
            "rg -n \"foo bar\" src",
            "grep -rn foo .",
            "findstr /s /n foo *.rs",
            "git grep foo",
            "git --no-pager grep -n foo",
            "git -C sub grep foo",
            "dir /s /b | findstr foo",
            "cd /d C:\\repo && rg foo",
            "cd C:\\repo & findstr foo x.txt",
            "find \"foo\" x.txt",
            "rg foo 2>nul",
        ] {
            assert!(is_no_match(command, CMD, Some(1), ""), "{command}");
        }
        assert!(is_no_match("cd /repo && grep -rn foo . | grep bar", SH, Some(1), "\n"));
        assert!(is_no_match("dir /s /b *.foo", CMD, Some(1), "File Not Found\r\n"));
        assert!(is_no_match("where foo", CMD, Some(1), "INFO: Could not find files for the given pattern(s).\r\n"));
    }

    #[test]
    fn anything_else_that_exits_1_is_still_a_failure() {
        // Another exit status, or something on stderr.
        assert!(!is_no_match("rg foo", CMD, Some(2), ""));
        assert!(!is_no_match("rg foo", CMD, None, ""));
        assert!(!is_no_match("rg foo nope", CMD, Some(1), "nope: The system cannot find the file specified."));
        assert!(!is_no_match("dir /b nope", CMD, Some(1), "The system cannot find the file specified."));
        // The search is not what ended the command.
        for command in [
            "rg foo | head",
            "npm test && rg foo",
            "rg foo || echo none",
            "rg foo && npm test",
            "cd x || rg foo",
            "exit 1",
            "cargo build",
            // A subshell or an expansion the lexer will not read.
            "(rg foo)",
            "rg %PATTERN%",
        ] {
            assert!(!is_no_match(command, CMD, Some(1), ""), "{command}");
        }
        // POSIX `find` exits 1 on an error, and `&` is a background job in sh.
        assert!(!is_no_match("find . -name x", SH, Some(1), ""));
        assert!(!is_no_match("cd x & rg foo", SH, Some(1), ""));
        assert!(!is_no_match("dir x", SH, Some(1), "File Not Found"));
    }

    /// #4799: a pipeline ending in a search, after commands that would have
    /// said so on stderr had they failed.
    #[test]
    fn a_pipeline_ending_in_a_search_after_a_proven_chain_is_an_answer() {
        for command in [
            "git branch --contains abc123 | findstr \"main\"",
            "git ls-tree -r main --name-only docs | findstr /i composer",
            "git ls-tree -r main --name-only docs | find /i \"composer\"",
            "git log --oneline -5 abc123 && git branch --contains abc123 | findstr \"main\"",
            "cd /d C:\\repo && git log -1 abc123 && git branch -a --contains abc123 | findstr main",
            "git --no-pager log -1 && git -C sub status --short | rg foo",
            "echo checking && git branch -r | grep -i release",
            "git rev-parse HEAD && git tag --contains HEAD | findstr v1",
            "git show --stat HEAD | ag foo | ack bar",
            "git ls-files | findstr \"x.rs\" 2>nul",
        ] {
            assert!(is_no_match(command, CMD, Some(1), ""), "{command}");
        }
        assert!(is_no_match("git log -1 && git branch --contains abc | grep main", SH, Some(1), ""));
        assert!(is_no_match("git ls-files | Select-String foo", Dialect::PowerShell, Some(1), ""));
    }

    #[test]
    fn a_chain_that_could_have_exited_1_itself_is_still_a_failure() {
        for command in [
            // `||` runs the right side only after a failure.
            "git log -1 || git branch | findstr main",
            "git branch | findstr main || echo none",
            // Leading commands that exit 1 quietly, or that nothing is known about.
            "findstr foo a.txt && git branch | findstr main",
            "rg foo && git branch | findstr main",
            "npm test && git branch | findstr main",
            "git diff a.txt b.txt && git branch | findstr main",
            "git diff --exit-code && git branch | findstr main",
            "git rev-parse -q --verify abc && git branch | findstr main",
            "git merge-base --is-ancestor a b && git branch | findstr main",
            "git config --get x.y && git branch | findstr main",
            "git -c core.pager=cat log && git branch | findstr main",
            // A leading pipeline's own search, or a leading command after `&`/`;`.
            "git branch | findstr main && git log | findstr fix",
            "git log -1 & git branch | findstr main",
            "git log -1 ; git branch | findstr main",
            // A redirection that could hide a leading command's error.
            "git log -1 abc 2>nul && git branch | findstr main",
            "git log -1 abc 2>&1 && git branch | findstr main",
            "cd /d C:\\nope 2>nul && rg foo",
            // The last stage is not a search.
            "git log -1 && git branch | sort",
            // Unreadable: a subshell, an expansion.
            "git log -1 && (git branch | findstr main)",
            "git log -1 && git branch | findstr %BR%",
        ] {
            assert!(!is_no_match(command, CMD, Some(1), ""), "{command}");
        }
        // Something on stderr is a failure even when the rest would pass.
        let failed = "error: malformed object name abc123\n";
        assert!(!is_no_match("git log -1 && git branch --contains abc123 | findstr main", CMD, Some(1), failed));
        assert!(!is_no_match("git branch --contains abc123 | findstr main", CMD, Some(1), failed));
        assert!(!is_no_match("git log -1 && git branch | findstr main", CMD, Some(128), ""));
    }

    #[test]
    fn an_unknown_program_gets_a_one_line_hint() {
        let out = "'head' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n";
        let hint = not_recognized_hint(out, &[]).unwrap();
        assert!(hint.starts_with("Hint: this shell is cmd.exe, which has no head; use powershell"), "{hint}");
        assert!(!hint.contains('\n'));
        let less = "'less' is not recognized as an internal or external command,\r\n";
        let with = not_recognized_hint(less, &["head", "tail"]).unwrap();
        assert!(with.ends_with(" Available here: head, tail."), "{with}");
        let cmdlet = not_recognized_hint(
            "'Get-ChildItem' is not recognized as an internal or external command,\r\noperable program or batch file.",
            &[],
        )
        .unwrap();
        assert!(cmdlet.contains("PowerShell command"), "{cmdlet}");
        let other = not_recognized_hint("'frobnicate' is not recognized as an internal or external command,", &[]);
        assert_eq!(
            other.as_deref(),
            Some("Hint: this shell is cmd.exe and frobnicate is not on PATH (check the name, or where frobnicate).")
        );
        assert_eq!(not_recognized_hint("all good\n", &["head"]), None);
        // A line that only quotes the words (a search hit in source code) is not cmd's message.
        let hit = "src/x.rs:9:    // 'head' is not recognized as an internal or external command\n";
        assert_eq!(not_recognized_hint(hit, &[]), None);
    }
}
