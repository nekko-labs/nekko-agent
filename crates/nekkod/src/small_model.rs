//! What a small local model gets beyond the tools (spec/context/small-local-models.md).
//!
//! Such a model spends most of a turn thinking aloud, answers before it has
//! opened the file the request names, and leaves a file broken after an edit
//! that missed. For a request that asks for work, the daemon reads the named
//! files ahead, runs the check the request names after each change, and lets
//! the model think only once something has failed.

use serde_json::Value;
use std::sync::{Mutex, MutexGuard};

/// Failures in a turn before the model thinks.
const THINK_AFTER: usize = 2;
/// How many replies of a turn have to call a tool.
const MUST_CALL_MAX: usize = 8;
/// How much of one file, and of all of them, is read ahead (characters).
const FILE_MAX: usize = 6_000;
const TOTAL_MAX: usize = 16_000;
/// A folder of at most this many files, within [`TOTAL_MAX`], is read whole.
const FOLDER_MAX: usize = 40;

/// Asked once, with the changed files, when no named check vouches for them.
pub const REVIEW: &str = "Check the work before you finish. Write one short line for each point of the request, and of the notes it points to: the point, what the files or results below really have for it, and OK or WRONG. A case you never tried, a point you skipped, something replaced that should have stayed, and a value that looks odd for the data are WRONG. Then, in the same response, fix what is WRONG with a tool call and save the right result. If all is OK, end with one line saying what you did.";

/// Marks a file shown in part.
pub const PART: &str = "[Part of a file";
/// Ends what goes with a request for work.
pub const START: &str = "## How to do this request\nStart with a tool call, not a written plan. Get totals, counts and other results by running a command or script, never by working them out in your reply.";

/// One turn's request, and how it stands.
pub struct Assist {
    text: String,
    pub check: Option<String>,
    /// The person picked how hard the model thinks.
    effort_picked: bool,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    failures: usize,
    acted: bool,
    required: usize,
    changed: Option<String>,
    /// Every file changed in the turn.
    files: Vec<String>,
    asked: bool,
    reviewed: bool,
    /// How the named check last ended.
    passes: Option<bool>,
}

impl Assist {
    /// `None` for a message that does not ask for work: an answer is better
    /// thought through.
    pub fn new(text: &str, effort_picked: bool) -> Option<Self> {
        nekko_loop::carry_on::requests_action(text).then(|| Self {
            text: text.to_string(),
            check: named_check(text),
            effort_picked,
            state: Mutex::default(),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether the next call thinks; `None` leaves it as the chat has it.
    pub fn think(&self) -> Option<bool> {
        (!self.effort_picked).then(|| self.state().failures >= THINK_AFTER)
    }

    /// Whether the next reply has to call a tool: nothing has been done yet, or
    /// the named check fails. Left to choose, the model types the code or a
    /// plan into its reply. At most [`MUST_CALL_MAX`] times, so a request with
    /// nothing to do still ends.
    pub fn must_call(&self) -> bool {
        let mut s = self.state();
        let must = s.required < MUST_CALL_MAX && (!s.acted || s.passes == Some(false));
        s.required += usize::from(must);
        must
    }

    /// Notes a call, and whether it is `settled`: done, or refused by the user
    /// or a rule. Looking something up is not yet doing the request.
    pub fn called(&self, tool: &str, settled: bool) {
        if settled
            && !matches!(
                tool,
                "read_file" | "list_dir" | "glob" | "grep" | "search_tools" | "set_chat_title" | "update_plan"
            )
        {
            self.state().acted = true;
        }
    }

    pub fn failed(&self) {
        self.state().failures += 1;
    }

    pub fn changed(&self, path: &str) {
        let mut s = self.state();
        s.changed = Some(path.to_string());
        if !s.files.iter().any(|f| f == path) {
            s.files.push(path.to_string());
        }
    }

    /// The file last changed since the last call, if any was.
    pub fn take_changed(&self) -> Option<String> {
        self.state().changed.take()
    }

    /// A file as it stands, or its part that matters when it is long.
    pub fn now(&self, text: &str) -> String {
        if nekko_js::len16(text) <= FILE_MAX { text.to_string() } else { excerpt(text, &self.text) }
    }

    /// What goes with the request, of `files` (path and contents).
    pub fn ahead(&self, listing: &[String], files: &[(String, String)]) -> Option<String> {
        read_ahead(&self.text, listing, files)
    }

    pub fn check_passes(&self) -> bool {
        self.state().passes == Some(true)
    }

    /// Notes how the check ended, and says so.
    pub fn checked(&self, command: &str, output: &str, passed: bool) -> String {
        self.state().passes = Some(passed);
        if passed {
            return format!("Checked for you: `{command}` passes. If the whole request is done, say so in one line.");
        }
        format!("Checked for you: `{command}` fails:\n{}", nekko_js::slice16(output, 3_000))
    }

    /// What the request names that does not hold: a failing check, or a file
    /// it asks for that `exists` does not find. Said once.
    pub fn unfinished(&self, exists: impl Fn(&str) -> bool) -> Option<String> {
        let mut s = self.state();
        if s.asked {
            return None;
        }
        let what = if let (Some(command), Some(false)) = (&self.check, s.passes) {
            format!("`{command}` still fails.")
        } else {
            let missing = wanted_files(&self.text).into_iter().find(|f| !exists(f))?;
            format!("The request names {missing}, but that file does not exist.")
        };
        s.asked = true;
        Some(what)
    }

    /// The files to look over before the turn ends, once: the changed ones and
    /// the ones it was asked to make. Not when the named check ran.
    pub fn review(&self) -> Option<Vec<String>> {
        let mut s = self.state();
        if s.reviewed || s.passes.is_some() {
            return None;
        }
        let mut files = s.files.clone();
        files.extend(wanted_files(&self.text).into_iter().filter(|w| !s.files.iter().any(|f| f.ends_with(w.as_str()))));
        s.reviewed = !files.is_empty();
        s.reviewed.then_some(files)
    }

    /// The files of `listing` to read ahead: all of a small folder, else the
    /// ones the request names. `size` gives a file's length.
    pub fn to_read(&self, listing: &[String], size: impl Fn(&str) -> Option<u64>) -> Vec<String> {
        let named = named_files(&self.text);
        let open = |f: &&String| !private(f);
        if listing.len() <= FOLDER_MAX
            && listing.iter().filter(open).filter_map(|f| size(f)).sum::<u64>() <= TOTAL_MAX as u64
        {
            return listing.iter().filter(open).cloned().collect();
        }
        let mut out: Vec<String> = Vec::new();
        for name in named {
            let mut same = listing.iter().filter(|f| **f == name || f.ends_with(&format!("/{name}")));
            let path = match (same.next(), same.next()) {
                (Some(one), None) => one.clone(),
                // Not listed (a big folder's listing is cut), or not the only one.
                _ => name,
            };
            if !out.contains(&path) && size(&path).is_some() {
                out.push(path);
            }
        }
        out
    }
}

/// The read-ahead text of `files` (path and contents), within the limits.
fn read_ahead(request: &str, listing: &[String], files: &[(String, String)]) -> Option<String> {
    let mut parts = Vec::new();
    if !listing.is_empty() && listing.len() <= FOLDER_MAX {
        parts.push(format!("Files in the folder:\n{}", listing.join("\n")));
    }
    let mut left = TOTAL_MAX;
    for (path, text) in files {
        let len = nekko_js::len16(text);
        let shown = if len <= FILE_MAX.min(left) {
            text.clone()
        } else {
            nekko_js::slice16(&excerpt(text, request), left).to_string()
        };
        left = left.saturating_sub(nekko_js::len16(&shown));
        parts.push(format!("--- {path} ---\n{shown}"));
        if left == 0 {
            break;
        }
    }
    (!parts.is_empty()).then(|| parts.join("\n\n"))
}

/// The part of a long file to show: the lines around the names `request` gives
/// (`helper97`, `max_age`), else its start.
fn excerpt(text: &str, request: &str) -> String {
    const AROUND: usize = 12;
    let lines: Vec<&str> = text.lines().collect();
    let words = |s: &str| -> Vec<String> {
        s.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).map(str::to_string).collect()
    };
    let names: Vec<String> = words(request)
        .into_iter()
        .filter(|w| {
            w.len() > 3
                && w.chars().skip(1).any(|c| c.is_ascii_digit() || c.is_uppercase() || c == '_')
                && w.chars().any(char::is_alphabetic)
        })
        .collect();
    let mut out = String::new();
    let mut shown = 0;
    for (i, _) in lines.iter().enumerate().filter(|(_, l)| words(l).iter().any(|w| names.contains(w))) {
        let (from, to) = (i.saturating_sub(AROUND).max(shown), (i + AROUND + 1).min(lines.len()));
        let part = lines.get(from..to).unwrap_or_default().join("\n");
        if nekko_js::len16(&out) + nekko_js::len16(&part) > FILE_MAX / 2 {
            break;
        }
        if from < to {
            if from > shown || out.is_empty() {
                out.push_str(&format!("[lines {}-{to} of {}]\n", from + 1, lines.len()));
            }
            out.push_str(&part);
            out.push('\n');
            shown = to;
        }
    }
    if out.is_empty() {
        out = format!("{}\n", nekko_js::slice16(text, 1_500));
    }
    format!("{out}{PART} of {} lines. Use read_file or grep for the rest.]", lines.len())
}

/// Added when such a command fails.
pub const QUOTED_SCRIPT: &str = "The shell changes $, ` and \\ inside double quotes, so the script that ran may not be the one you wrote. Save it to a file with write_file, run that file, then delete it.";

/// A script passed inline in double quotes, with something in it the shell changes.
pub fn quoted_script(command: &str) -> bool {
    [" -e \"", " -c \""]
        .iter()
        .filter_map(|flag| command.split_once(flag))
        .any(|(_, script)| script.contains(['$', '`', '\\']))
}

/// Never read unasked: dotfiles and what usually holds a key.
fn private(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.split(['/', '\\']).any(|part| part.starts_with('.'))
        || [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"].iter().any(|x| lower.ends_with(x))
        || ["secret", "credential", "password"].iter().any(|w| lower.contains(w))
}

/// The relative file names in `text`, in order.
fn named_files(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in text.split(|c: char| c.is_whitespace() || "`\"'()[]{}<>,;:".contains(c)) {
        let word = word.trim_end_matches(['.', '?', '!']).trim_start_matches("./");
        let file = word.rsplit('/').next().unwrap_or_default();
        let named = file.rsplit_once('.').is_some_and(|(stem, ext)| {
            !stem.is_empty() && ext.len() <= 8 && ext.starts_with(|c: char| c.is_ascii_alphabetic())
        });
        if named
            && word.chars().all(|c| c.is_alphanumeric() || "-_./@+".contains(c))
            && !word.starts_with(['/', '-'])
            && !word.split('/').any(|p| p == "..")
            && !private(word)
            && !out.iter().any(|o| o == word)
        {
            out.push(word.to_string());
        }
    }
    out
}

/// The files `text` asks to have made: named in a sentence after "create",
/// "write" or "save".
fn wanted_files(text: &str) -> Vec<String> {
    text.split_inclusive(['\n', '.', '?', '!', ';'])
        // A dot inside a name does not end the sentence.
        .fold(Vec::<String>::new(), |mut all, piece| {
            match all.last_mut().filter(|l| !l.ends_with('\n') && !piece.starts_with(char::is_whitespace)) {
                Some(last) => last.push_str(piece),
                None => all.push(piece.to_string()),
            }
            all
        })
        .iter()
        .filter_map(|sentence| {
            let lower = sentence.to_lowercase();
            let at = ["create ", "write ", "save "].iter().filter_map(|v| lower.find(v)).min()?;
            if ["don't ", "do not ", "never "].iter().any(|n| lower.contains(n)) {
                return None;
            }
            // The first file after the verb is the one being made.
            named_files(sentence.get(at..)?).into_iter().next()
        })
        .collect()
}

/// A test or check command the request gives in backticks: one program, no
/// shell syntax, and not in a sentence that says not to run it.
fn named_check(text: &str) -> Option<String> {
    let mut parts = text.split('`');
    let mut before = parts.next()?;
    while let (Some(command), Some(after)) = (parts.next(), parts.next()) {
        let command = command.trim();
        let mut words = command.split_whitespace();
        let program = words.next().unwrap_or_default();
        let known = matches!(
            program,
            "node"
                | "npm"
                | "npx"
                | "pnpm"
                | "yarn"
                | "bun"
                | "deno"
                | "python"
                | "python3"
                | "pytest"
                | "cargo"
                | "go"
                | "make"
        );
        let checks = program == "pytest"
            || words.any(|w| {
                w.to_lowercase()
                    .split(|c: char| !c.is_alphanumeric())
                    .any(|w| matches!(w, "test" | "tests" | "check" | "lint" | "typecheck" | "pytest" | "clippy"))
            });
        let sentence = before.rsplit(['\n', '.', ';']).next().unwrap_or_default().to_lowercase();
        let unwanted =
            ["don't", "do not", "never", "without", "avoid", "instead of"].iter().any(|n| sentence.contains(n));
        if known && checks && !unwanted && !command.contains(|c| ";|&<>$\\()\n".contains(c)) {
            return Some(command.to_string());
        }
        before = after;
    }
    None
}

/// Why `after` breaks a file that parsed before (`ToolContext::syntax`).
/// shortcut: JavaScript and JSON only, the parsers already in the daemon; add
/// a language when its parser is here for another reason.
pub fn syntax_problem(path: &str, before: Option<&str>, after: &str) -> Option<String> {
    let json = |text: &str| serde_json::from_str::<serde::de::IgnoredAny>(text).err().map(|e| e.to_string());
    let name = path.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    let check: &dyn Fn(&str) -> Option<String> = match name.rsplit_once('.').map(|(_, ext)| ext) {
        // A new file has to parse too, but for the ones that hold comments.
        Some("json") if before.is_some() || !(name.contains("config") || path.contains(".vscode")) => &json,
        Some("js" | "mjs" | "cjs") if before.is_some() => &nekko_codemode::run::syntax_error,
        _ => return None,
    };
    // An empty file is a new one.
    if before.is_some_and(|b| !b.trim().is_empty() && check(b).is_some()) {
        return None;
    }
    check(after)
}

/// The paths of a `glob` answer.
pub fn listed(output: &Value) -> Vec<String> {
    let text = output["output"].as_str().unwrap_or_default();
    text.lines()
        .map(|l| l.trim().replace('\\', "/"))
        .filter(|l| !l.is_empty() && !l.starts_with(['(', '…']) && !l.starts_with("..."))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_check_a_request_names_and_never_one_it_forbids() {
        let check = |t: &str| named_check(t);
        assert_eq!(check("Fix src/a.js so that `node test.js` passes.").as_deref(), Some("node test.js"));
        assert_eq!(check("Use `foo`. `cargo test -p x` must pass.").as_deref(), Some("cargo test -p x"));
        for t in [
            "Fix it, but don't run `npm test`.",
            "`npm run deploy` must work.",
            "`node test.js; rm -rf x` must pass",
            "`node index.js` must still print this.",
            "`rm test`",
            "Fix `node test.js",
        ] {
            assert_eq!(check(t), None, "{t}");
        }
    }

    #[test]
    fn reads_named_files_only_and_leaves_keys_alone() {
        let a =
            Assist::new("Fix lib/a.js as SPEC.md says, using .env, ../up.txt, /etc/x.conf and id.key.", false).unwrap();
        let mut listing: Vec<String> = (0..60).map(|i| format!("src/f{i}.js")).collect();
        listing.extend(["lib/a.js".into(), "docs/SPEC.md".into()]);
        assert_eq!(a.to_read(&listing, |_| Some(10)), ["lib/a.js", "docs/SPEC.md"]);
        let small: Vec<String> = [".env", "a.js", "server.key", "b.md"].map(String::from).into();
        assert_eq!(a.to_read(&small, |_| Some(10)), ["a.js", "b.md"]);
    }

    #[test]
    fn a_long_file_is_cut_and_says_so() {
        let out =
            read_ahead("", &[], &[("a.txt".into(), "x".repeat(9_000)), ("b.txt".into(), "short".into())]).unwrap();
        assert!(out.contains("Part of a file of 1 lines") && out.ends_with("--- b.txt ---\nshort"));
        assert!(read_ahead("", &[], &[]).is_none());
        // Around what the request names, not the top.
        let long: String = (0..900).map(|i| format!("function helper{i}() {{}}\n")).collect();
        let part = excerpt(&long, "In lib/audit.js, change helper97 so that it returns 1.");
        assert!(part.starts_with("[lines 86-110 of 900]") && part.contains("helper97()"), "{part}");
        assert!(!part.contains("helper9()") && nekko_js::len16(&part) < FILE_MAX);
    }

    #[test]
    fn a_file_the_request_wants_made_is_missed() {
        let a = Assist::new("Create report.json in the project root from data/orders.csv.", false).unwrap();
        assert!(a.unfinished(|_| false).unwrap().contains("report.json"));
        assert!(a.unfinished(|f| f == "report.json").is_none());
        let a = Assist::new("Fix the bug. Node.js is available. Do not create notes.md.", false).unwrap();
        assert!(a.unfinished(|_| false).is_none());
        assert!(Assist::new("What does lib/a.js do?", false).is_none(), "a question is not work");
    }

    #[test]
    fn thinks_after_two_failures_and_reports_a_failing_check() {
        let a = Assist::new("Fix a.js so `node test.js` passes.", false).unwrap();
        a.failed();
        assert_eq!(a.think(), Some(false));
        a.failed();
        assert_eq!(a.think(), Some(true));
        assert_eq!(Assist::new("Fix a.js.", true).unwrap().think(), None);
        assert!(a.checked("node test.js", "boom", false).contains("boom"));
        assert_eq!(a.unfinished(|_| true).as_deref(), Some("`node test.js` still fails."));
        a.checked("node test.js", "", true);
        assert!(a.unfinished(|_| true).is_none());
    }

    #[test]
    fn has_to_call_a_tool_until_something_is_done_and_the_check_passes() {
        let a = Assist::new("Fix a.js so `node test.js` passes.", false).unwrap();
        a.called("read_file", true);
        a.called("edit_file", false);
        assert!(a.must_call());
        a.called("edit_file", true);
        assert!(!a.must_call());
        a.checked("node test.js", "boom", false);
        assert_eq!((0..20).filter(|_| a.must_call()).count(), MUST_CALL_MAX - 1);
        a.checked("node test.js", "", true);
        assert!(!a.must_call());
    }

    #[test]
    fn looks_over_what_no_check_covers_once() {
        let a = Assist::new("Add a --json flag to cli.js.", false).unwrap();
        assert!(a.review().is_none(), "nothing changed");
        a.changed("cli.js");
        a.changed("cli.js");
        assert_eq!(a.review(), Some(vec!["cli.js".into()]));
        assert!(a.review().is_none());
        let a = Assist::new("Fix a.js so `node test.js` passes.", false).unwrap();
        a.changed("a.js");
        a.checked("node test.js", "", true);
        assert!(a.review().is_none());
    }

    #[test]
    fn knows_a_script_the_shell_changes() {
        assert!(quoted_script("node -e \"console.log(`${a}`)\""));
        assert!(!quoted_script("node -e \"console.log(1)\"") && !quoted_script("echo `date`"));
    }

    #[test]
    fn only_a_file_that_parsed_is_guarded() {
        let bad = "function a() {";
        assert!(syntax_problem("a.js", Some("let a = 1;"), bad).is_some());
        assert!(syntax_problem("a.js", Some("export const a = 1;"), "export const a = 2;").is_none());
        assert!(syntax_problem("a.js", Some("const a = <b/>;"), bad).is_none(), "JSX never parsed");
        assert!(syntax_problem("a.js", None, bad).is_none());
        assert!(syntax_problem("a.ts", Some("let a = 1;"), bad).is_none());
        assert!(syntax_problem("r.json", None, "{a: 1}").is_some());
        assert!(syntax_problem("tsconfig.json", None, "{ // x\n}").is_none());
        assert!(syntax_problem("a.json", Some("{ // x\n}"), "{ // y\n}").is_none());
    }
}
