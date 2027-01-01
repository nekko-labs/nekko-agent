//! Where a `bash` command left its shell (#4763): read from the command's
//! own `cd`, `cd /d`, `chdir` and `pushd`, so the chat's next command can
//! start there. Each call is a new shell, so nothing else carries over.
//!
//! The command is read, not instrumented: appending a `cd` probe would change
//! the command's exit status in cmd.exe. Only what is certain counts. Any
//! doubt (a `cd` after a command that may have failed, `||`, `popd`, `cd -`,
//! a command the guardrails' lexer cannot read) leaves the directory as it
//! was.

use crate::allowlist::{Dialect, Segment, split};
use crate::path::{posix, win32};

fn resolve(d: Dialect, parts: &[&str]) -> String {
    if d == Dialect::Posix { posix::resolve(parts) } else { win32::resolve(parts) }
}

/// The drive letter a Windows path starts with, lower-cased.
fn drive(p: &str) -> Option<char> {
    let b = p.as_bytes();
    (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':').then(|| (b[0] as char).to_ascii_lowercase())
}

/// What one directory command does from `cur`.
#[derive(Debug, PartialEq, Eq)]
enum Cd {
    /// It does not move (cmd's bare `cd` prints the directory; `cd D:\x`
    /// from drive C sets D's directory but stays on C).
    Stays,
    To(String),
    /// It moves somewhere this cannot tell (`popd`, `cd -`, a wildcard).
    Unknown,
}

fn command_name(word: &str) -> String {
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word).to_ascii_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}

/// `words` changes directory: `cd`, `chdir`, `pushd`, `popd`, and cmd's `cd..`.
/// (cmd's `cd\x` reads as another command here: never followed, never wrong.)
fn is_dir_command(words: &[String]) -> bool {
    words.first().is_some_and(|w| {
        w.eq_ignore_ascii_case("cd..") || matches!(command_name(w).as_str(), "cd" | "chdir" | "pushd" | "popd")
    })
}

fn target(words: &[String], cur: &str, d: Dialect, home: Option<&str>) -> Cd {
    if words[0].eq_ignore_ascii_case("cd..") {
        return if d == Dialect::Cmd { Cd::To(resolve(d, &[cur, ".."])) } else { Cd::Unknown };
    }
    let name = command_name(&words[0]);
    if name == "popd" {
        return Cd::Unknown;
    }
    let pushd = name == "pushd";
    let args = &words[1..];
    let dest = match d {
        Dialect::Cmd => {
            let switch_drive = pushd || args.iter().any(|a| a.eq_ignore_ascii_case("/d"));
            // cmd's cd takes the rest of the line as one path, spaces and all.
            let rest: Vec<&str> = args.iter().map(String::as_str).filter(|a| !a.eq_ignore_ascii_case("/d")).collect();
            let rest = if pushd { rest.first().copied().unwrap_or_default().to_string() } else { rest.join(" ") };
            let rest = rest.trim();
            if rest.is_empty() {
                return Cd::Stays;
            }
            if rest.starts_with("\\\\") || rest.starts_with("//") || rest.starts_with('/') || rest.contains(['*', '?'])
            {
                return Cd::Unknown;
            }
            if !switch_drive && drive(rest).is_some_and(|d| Some(d) != drive(cur)) {
                return Cd::Stays;
            }
            rest.to_string()
        }
        Dialect::Posix | Dialect::PowerShell => {
            let operands: Vec<&String> =
                args.iter().skip_while(|a| matches!(a.as_str(), "-P" | "-L" | "-e" | "-@" | "--")).collect();
            match operands.first() {
                None if pushd => return Cd::Unknown,
                None => match home {
                    Some(h) => h.to_string(),
                    None => return Cd::Unknown,
                },
                Some(a) if a.as_str() == "-" || a.starts_with('+') || a.contains(['*', '?', '[']) => {
                    return Cd::Unknown;
                }
                Some(a) if a.as_str() == "~" || a.starts_with("~/") => match home {
                    Some(h) => format!("{h}{}", &a[1..]),
                    None => return Cd::Unknown,
                },
                Some(a) if a.starts_with('~') => return Cd::Unknown,
                Some(a) => a.to_string(),
            }
        }
    };
    Cd::To(resolve(d, &[cur, &dest]))
}

/// Where the shell is after `command` ran from `start`, when that differs
/// from `start` and is certain; `None` otherwise. `succeeded` is whether
/// the command exited 0; `is_dir` says whether a `cd` target exists (a `cd`
/// to a missing folder fails and skips the rest of its `&&` chain).
///
/// The command is read as `&&` chains joined by `;`, newlines or cmd's `&`.
/// Each chain's leading directory commands ran when their folder exists. A
/// directory command after another command ran for sure only in the last
/// chain of a command that exited 0. One inside a pipeline runs in a
/// subshell (sh) or a child cmd, so it moves nothing.
pub(crate) fn after(
    command: &str,
    start: &str,
    d: Dialect,
    succeeded: bool,
    home: Option<&str>,
    is_dir: &dyn Fn(&str) -> bool,
) -> Option<String> {
    let segments = split(command, d).ok()?;
    let mut chains: Vec<Vec<(&Segment, bool)>> = vec![Vec::new()];
    let mut piped = false;
    for s in &segments {
        let in_pipe = piped || s.sep == "|";
        chains.last_mut().expect("never empty").push((s, in_pipe));
        piped = s.sep == "|";
        match s.sep {
            "" | "|" | "&&" => {}
            ";" | "\n" => chains.push(Vec::new()),
            "&" if d == Dialect::Cmd => chains.push(Vec::new()),
            // `||` runs on failure; sh's `&` backgrounds: nothing is certain after them.
            _ => return None,
        }
    }
    let last = chains.len() - 1;
    let mut cur = start.to_string();
    for (i, chain) in chains.iter().enumerate() {
        let mut leading = true;
        for (s, in_pipe) in chain {
            if *in_pipe || !is_dir_command(&s.words) {
                leading = false;
                continue;
            }
            // After another command, a cd ran for sure only if the whole command did.
            let certain = leading || (i == last && succeeded);
            if !certain {
                return None;
            }
            match target(&s.words, &cur, d, home) {
                Cd::Stays => {}
                Cd::Unknown => return None,
                Cd::To(t) if is_dir(&t) => cur = t,
                // The cd fails: the rest of this `&&` chain does not run.
                Cd::To(_) => break,
            }
        }
    }
    let same = if d == Dialect::Posix { posix::relative(start, &cur) } else { win32::relative(start, &cur) };
    (!same.is_empty()).then_some(cur)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CMD: Dialect = Dialect::Cmd;
    const SH: Dialect = Dialect::Posix;

    fn cmd(command: &str, ok: bool) -> Option<String> {
        let dirs = [r"C:\code", r"C:\code\repo", r"C:\code\repo\src", r"C:\other", r"D:\data", r"C:\Program Files"];
        after(command, r"C:\code", CMD, ok, None, &|p| dirs.iter().any(|d| d.eq_ignore_ascii_case(p)))
    }

    fn sh(command: &str, ok: bool) -> Option<String> {
        let dirs = ["/code", "/code/repo", "/code/repo/src", "/home/me", "/other"];
        after(command, "/code", SH, ok, Some("/home/me"), &|p| dirs.contains(&p))
    }

    #[test]
    fn a_leading_cd_moves_the_next_command_even_when_the_rest_fails() {
        let to = |p: &str| Some(p.to_string());
        assert_eq!(cmd(r"cd /d C:\code\repo && rg foo", false), to(r"C:\code\repo"));
        assert_eq!(cmd(r"cd repo && cd src && dir", false), to(r"C:\code\repo\src"));
        assert_eq!(cmd(r"cd repo & npm test", false), to(r"C:\code\repo"));
        assert_eq!(cmd("cd repo", true), to(r"C:\code\repo"));
        assert_eq!(cmd("CD /D repo", true), to(r"C:\code\repo"));
        assert_eq!(cmd("chdir repo", true), to(r"C:\code\repo"));
        assert_eq!(cmd("pushd repo", true), to(r"C:\code\repo"));
        assert_eq!(cmd(r"cd C:\Program Files", true), to(r"C:\Program Files"));
        assert_eq!(cmd(r#"cd "C:\Program Files""#, true), to(r"C:\Program Files"));
        assert_eq!(cmd(r"cd /d D:\data", true), to(r"D:\data"));
        assert_eq!(cmd(r"cd /d C:\code\repo\src && cd..", true), to(r"C:\code\repo"));
        assert_eq!(sh("cd repo && make", false), to("/code/repo"));
        assert_eq!(sh("cd repo; cd src", true), to("/code/repo/src"));
        assert_eq!(sh("cd", true), to("/home/me"));
        assert_eq!(sh("cd ~/", true), to("/home/me"));
        assert_eq!(sh("cd -P /other", true), to("/other"));
    }

    #[test]
    fn a_cd_after_another_command_counts_only_when_it_all_succeeded() {
        let to = |p: &str| Some(p.to_string());
        assert_eq!(cmd("npm test && cd repo", true), to(r"C:\code\repo"));
        assert_eq!(cmd("npm test && cd repo", false), None);
        assert_eq!(cmd("npm test & cd repo", true), to(r"C:\code\repo"));
        // In an earlier chain, the cd's fate is unknown.
        assert_eq!(cmd("npm test && cd repo & echo hi", true), None);
        assert_eq!(sh("make && cd repo", true), to("/code/repo"));
    }

    #[test]
    fn anything_uncertain_stays_where_it_was() {
        for c in [
            "dir",
            "cd",
            r"cd D:\data",
            "cd missing && dir",
            "dir | cd repo",
            "cd repo || echo no",
            "popd",
            r"cd \\server\share",
            "cd re*",
            "(cd repo)",
            "cd %USERPROFILE%",
            r"cd C:\code",
        ] {
            assert_eq!(cmd(c, true), None, "{c}");
        }
        for c in ["cd -", "cd repo &", "pushd", "cd ~other", "cd $HOME", "cd missing; ls"] {
            assert_eq!(sh(c, true), None, "{c}");
        }
        // The cd to a missing folder fails; the chain after it is skipped, the next one runs.
        assert_eq!(cmd("cd missing && cd repo & cd other", true), None);
        assert_eq!(cmd(r"cd missing && cd repo & cd C:\other", true), Some(r"C:\other".into()));
    }
}
