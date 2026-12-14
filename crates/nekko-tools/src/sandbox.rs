//! Path resolution and the workspace jail (`resolvePath`, `assertInJail`,
//! `asksEverything` in `packages/host/src/tools.ts`).
//!
//! The jail checks the resolved strings first: a target is inside a root when
//! `relative(root, target)` is empty, or neither starts with `..` nor is
//! absolute. That rule has a quirk kept on purpose: a child literally named
//! `..foo` reads as outside. A target that passes is then checked again on
//! the filesystem: the deepest existing ancestor of the target and of each
//! root are canonicalized, so a symlink or junction inside a workspace that
//! points outside it is refused (issue #550).
//!
//! Before any of that, in every sandbox mode, the chat's deny set (another
//! profile's content, see `crate::deny`) is checked: a hit is
//! [`Blocked::Denied`], which nothing turns into a prompt.
//!
//! What the shell starts is outside all of this; [`os`] hides the deny set
//! from its process tree where the OS can.

pub mod os;

use crate::allowlist::Dialect;
use crate::context::{ChatMode, SandboxMode, ToolContext};
use crate::deny::DenyHit;
use crate::js;
use crate::nodefs;
use crate::path::{self, native};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Whether a mutating tool needs an up-front confirm in this mode.
pub fn asks_everything(ctx: &ToolContext) -> bool {
    ctx.mode == ChatMode::Ask || ctx.sandbox_mode == SandboxMode::AskEverything
}

/// The first workspace's path, as settings hold it (not resolved).
pub fn first_workspace(ctx: &ToolContext) -> Option<&str> {
    ctx.workspaces.first().map(|w| w.path.as_str())
}

pub fn process_cwd() -> String {
    path::process_cwd()
}

/// A POSIX-style drive path as Git Bash, WSL or Cygwin write it (`/c/Users/x`,
/// `/C/Users/x`, `/mnt/c/Users/x`, `/cygdrive/c/Users/x`), as the Windows path
/// it names (`C:\Users\x`). Without this, `/c/...` resolves on the current
/// drive as `C:\c\...`. Windows only: elsewhere `/c/...` is an ordinary path,
/// so the path is returned as it was given.
#[cfg(windows)]
pub fn drive_path(p: &str) -> String {
    let body = p.strip_prefix("/mnt/").or_else(|| p.strip_prefix("/cygdrive/")).or_else(|| p.strip_prefix('/'));
    let Some(body) = body else { return p.to_string() };
    let mut chars = body.chars();
    let Some(drive) = chars.next().filter(|d| d.is_ascii_alphabetic()) else { return p.to_string() };
    let rest = chars.as_str();
    if !(rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\')) {
        return p.to_string();
    }
    let tail = rest.trim_start_matches(['/', '\\']).replace('/', r"\");
    format!("{}:\\{tail}", drive.to_ascii_uppercase())
}

/// See the Windows version: on other platforms a path is taken as it is.
#[cfg(not(windows))]
pub fn drive_path(p: &str) -> String {
    p.to_string()
}

/// `resolvePath(p)`: absolute paths are normalized, relative ones resolve
/// against the chat's directory, else the first workspace, else the process's.
pub fn resolve_path(p: Option<&Value>, ctx: &ToolContext) -> Result<String, String> {
    let Some(Value::String(p)) = p else { return Err(js::invalid_string_arg("path", p)) };
    let base = ctx.default_cwd.clone().or_else(|| first_workspace(ctx).map(str::to_string)).unwrap_or_else(process_cwd);
    let p = drive_path(p);
    Ok(if native::is_absolute(&p) { native::resolve(&[&p]) } else { native::resolve(&[&base, &p]) })
}

/// The string rule: `relative(root, target)` is empty, or neither starts
/// with `..` nor is absolute.
fn within(root: &str, target: &str) -> bool {
    let rel = native::relative(root, target);
    rel.is_empty() || (!rel.starts_with("..") && !native::is_absolute(&rel))
}

/// `std::fs::canonicalize` without the `\\?\` prefix Windows adds.
fn canonical(p: &Path) -> Option<PathBuf> {
    let c = std::fs::canonicalize(p).ok()?;
    let s = c.to_string_lossy();
    Some(PathBuf::from(
        s.strip_prefix(r"\\?\UNC\")
            .map(|rest| format!(r"\\{rest}"))
            .unwrap_or_else(|| s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()),
    ))
}

/// Where a path really is: its deepest existing ancestor canonicalized (links
/// followed), with the part that does not exist yet appended as given. A path
/// with no existing ancestor at all is returned as is.
pub fn real_location(p: &str) -> String {
    let mut existing = Path::new(p);
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    loop {
        if let Some(c) = canonical(existing) {
            let mut out = c;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return native::resolve(&[&out.to_string_lossy()]);
        }
        match (existing.file_name(), existing.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name);
                existing = parent;
            }
            _ => return native::resolve(&[p]),
        }
    }
}

/// Why a call was stopped before it ran.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Blocked {
    /// A refusal the model reads as the tool's error.
    Message(String),
    /// Paths outside the chat's folders. The user may allow them for this
    /// call; `exec::execute` then runs the call again.
    Outside { paths: Vec<String>, message: String },
    /// A path in the chat's deny set (another profile's content): refused in
    /// every mode, and never put to the user, since an approval here must not
    /// grant it. `message` is what the model reads and names neither the
    /// root nor its owner; `hit` is for the app's own UI only.
    Denied { message: String, hit: DenyHit },
}

impl From<String> for Blocked {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<Blocked> for String {
    fn from(blocked: Blocked) -> Self {
        match blocked {
            Blocked::Message(message) | Blocked::Outside { message, .. } | Blocked::Denied { message, .. } => message,
        }
    }
}

/// `Ok` when the path may be used, else why not.
pub type Access = Result<(), Blocked>;

/// The folders a chat's tools may reach: its folders (every folder in the
/// picker, in no-main-folder mode too), the app folder's `scratch` and
/// `attachments` (the agent's own work files and what the user attached), and
/// any path the user allowed for the call now running. The rest of the app
/// folder and the shared `~/.nekko` (settings, logs, memory, other chats) are
/// outside: reaching them asks, like any other folder.
fn allowed_roots(ctx: &ToolContext) -> Vec<String> {
    let mut roots: Vec<String> = ctx.workspaces.iter().map(|w| native::resolve(&[&w.path])).collect();
    if let Some(app) = ctx.app_data_root.as_deref().filter(|a| !a.is_empty()) {
        for sub in [crate::delete_guard::SCRATCH, "attachments"] {
            roots.push(native::resolve(&[app, sub]));
        }
    }
    roots.extend(ctx.granted_paths());
    roots
}

/// The deny set's refusal for `target`, checked before anything else in every
/// sandbox mode: [`Blocked::Denied`], which no prompt can lift. `verb` says
/// what the call tried ("read", "change", "use"). The message names only the
/// path the call gave, never the denied root, its owner, or that one exists.
pub fn assert_not_denied(target: &str, verb: &str, ctx: &ToolContext) -> Access {
    match ctx.deny.denies(target) {
        None => Ok(()),
        Some(hit) => Err(Blocked::Denied { message: denied_message(verb, target), hit }),
    }
}

fn denied_message(verb: &str, target: &str) -> String {
    format!("Could not {verb} `{target}`: it is outside what this chat may use.")
}

/// The deny set's check on a shell command, in every mode (No restrictions
/// too, which skips the folder check): its working directory, the paths it
/// names (see [`command_paths_in`]) and what its deletes remove. A recursive
/// or wildcard delete of a folder that holds a denied path is refused too.
/// Best effort: it reads the command's text, so a path built at run time
/// (`$VAR`, a script) is not seen; the OS sandbox is what contains the shell.
pub fn assert_command_not_denied(command: &str, cwd: &str, dialect: Dialect, ctx: &ToolContext) -> Access {
    if ctx.deny.is_empty() {
        return Ok(());
    }
    for path in std::iter::once(cwd.to_string()).chain(command_paths_in(command, cwd, dialect)) {
        assert_not_denied(&path, "use", ctx)?;
    }
    for (target, sweeps) in crate::delete_guard::delete_targets(command, dialect, Some(cwd)) {
        assert_not_denied(&target, "delete", ctx)?;
        if sweeps && let Some(hit) = ctx.deny.reaches_into(&target) {
            return Err(Blocked::Denied {
                message: format!("Could not delete `{target}`: part of it is outside what this chat may use."),
                hit,
            });
        }
    }
    Ok(())
}

/// `assertInJail(target)`, for every sandbox mode. A path in the deny set is
/// [`Blocked::Denied`] first; a target outside the chat's folders is
/// [`Blocked::Outside`]: `exec::execute` asks the user about it.
pub fn assert_in_jail(target: &str, ctx: &ToolContext) -> Access {
    assert_not_denied(target, "use", ctx)?;
    jail(target, ctx)
}

/// The folder boundary, after the deny set.
fn jail(target: &str, ctx: &ToolContext) -> Access {
    // No restrictions, or "Allow all this session", has no folder boundary here.
    if ctx.boundary_open() {
        return Ok(());
    }
    // Yolo here means the jail is still on (see `boundary_open`): HEAD's
    // refusal, with no prompt. HEAD let a yolo chat with no folder through.
    let jailed_in_yolo = ctx.mode == ChatMode::Yolo;
    if jailed_in_yolo && ctx.workspaces.is_empty() {
        return Ok(());
    }
    let roots = allowed_roots(ctx);
    // Fast first pass on the strings; anything that fails here is outside.
    if roots.iter().any(|root| within(root, target)) {
        // Then on the filesystem: a link inside a root may point anywhere.
        let real_target = real_location(target);
        if roots.iter().any(|root| within(&real_location(root), &real_target)) {
            return Ok(());
        }
    }
    if jailed_in_yolo {
        return Err(Blocked::Message(format!(
            "Sandbox: {target} is outside the workspace folders. Add the folder or switch sandbox mode in Settings."
        )));
    }
    Err(Blocked::Outside {
        paths: vec![target.to_string()],
        message: format!(
            "Sandbox: {target} is outside this chat's folders, and access was not allowed. The user must add its folder in the folder picker or allow access when asked."
        ),
    })
}

/// Whether `target` is inside one of the read-only roots, on the strings or
/// once links are followed.
fn in_read_only(target: &str, ctx: &ToolContext) -> bool {
    if ctx.read_only_roots.is_empty() {
        return false;
    }
    let real_target = real_location(target);
    ctx.read_only_roots.iter().any(|r| {
        let root = native::resolve(&[r]);
        within(&root, target) || within(&real_location(&root), &real_target)
    })
}

/// A read: never into the deny set, then the jail or one of the read-only roots.
pub fn assert_readable(target: &str, ctx: &ToolContext) -> Access {
    assert_not_denied(target, "read", ctx)?;
    if in_read_only(target, ctx) { Ok(()) } else { jail(target, ctx) }
}

/// A write: never into the deny set, never into a read-only root, then the jail.
pub fn assert_writable(target: &str, ctx: &ToolContext) -> Access {
    assert_not_denied(target, "change", ctx)?;
    if in_read_only(target, ctx) {
        return Err(Blocked::Message(format!("Read-only: {target} is in a folder this chat may read but not change.")));
    }
    jail(target, ctx)
}

/// Stands in for a command substitution's output, which no path can be known from.
const SUBSTITUTED: char = '\u{1}';

/// The characters a Bash backslash escapes. Before any other character the
/// backslash stays, so `C:\Users` keeps its letters and `\r` stays two characters.
const BASH_ESCAPABLE: &str = "\"'\\$`;&|()<>*?[]#~{}!";

/// Commands that run another command: the word after them is the one judged.
const WRAPPERS: &[&str] = &["sudo", "doas", "time", "nohup", "nice", "command", "builtin", "exec", "env", "xargs"];

/// One word of a simple command, with its quotes and escapes removed.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Word {
    text: String,
    /// The target of a redirection (`> file`): always a file.
    redirect: bool,
}

/// How a command's arguments read. `values` flags take a pattern or script
/// (skipped), `files` flags take a file (judged, and they supply the pattern),
/// `discard` flags take data (skipped, with the number of words they take), and
/// the first `positionals` plain words are the pattern, script or endpoint,
/// unless a `values` or `files` flag already gave one.
struct Spec {
    values: &'static [&'static str],
    files: &'static [&'static str],
    discard: &'static [(&'static str, usize)],
    positionals: usize,
}

const GREP_DISCARD: &[(&str, usize)] = &[
    ("-m", 1),
    ("-A", 1),
    ("-B", 1),
    ("-C", 1),
    ("-d", 1),
    ("-D", 1),
    ("--max-count", 1),
    ("--context", 1),
    ("--include", 1),
    ("--exclude", 1),
    ("--exclude-dir", 1),
    ("--label", 1),
    ("--color", 1),
    ("--colour", 1),
    ("--binary-files", 1),
];
const RG_DISCARD: &[(&str, usize)] = &[
    ("-g", 1),
    ("-t", 1),
    ("-T", 1),
    ("-m", 1),
    ("-A", 1),
    ("-B", 1),
    ("-C", 1),
    ("-j", 1),
    ("-M", 1),
    ("-d", 1),
    ("-r", 1),
    ("--glob", 1),
    ("--iglob", 1),
    ("--type", 1),
    ("--type-not", 1),
    ("--replace", 1),
    ("--max-count", 1),
    ("--max-depth", 1),
    ("--max-columns", 1),
    ("--context", 1),
    ("--color", 1),
    ("--sort", 1),
    ("--sortr", 1),
];
const JQ_DISCARD: &[(&str, usize)] =
    &[("--arg", 2), ("--argjson", 2), ("--slurpfile", 2), ("--rawfile", 2), ("--indent", 1), ("-L", 1)];
const CURL_DISCARD: &[(&str, usize)] = &[
    ("-H", 1),
    ("--header", 1),
    ("-d", 1),
    ("--data", 1),
    ("--data-raw", 1),
    ("--data-binary", 1),
    ("-X", 1),
    ("--request", 1),
    ("-u", 1),
    ("--user", 1),
    ("-A", 1),
    ("--user-agent", 1),
    ("-e", 1),
    ("--referer", 1),
    ("-b", 1),
    ("--cookie", 1),
    ("-w", 1),
    ("--write-out", 1),
    ("-m", 1),
    ("--max-time", 1),
    ("-x", 1),
    ("--proxy", 1),
];
const GH_API_DISCARD: &[(&str, usize)] = &[
    ("-X", 1),
    ("--method", 1),
    ("-H", 1),
    ("--header", 1),
    ("-f", 1),
    ("-F", 1),
    ("--raw-field", 1),
    ("--field", 1),
    ("-q", 1),
    ("--jq", 1),
    ("-t", 1),
    ("--template", 1),
    ("-p", 1),
    ("--preview", 1),
    ("--cache", 1),
    ("--hostname", 1),
];
const GIT_DISCARD: &[(&str, usize)] = &[
    ("--grep", 1),
    ("--format", 1),
    ("--pretty", 1),
    ("--author", 1),
    ("--committer", 1),
    ("--since", 1),
    ("--until", 1),
    ("-S", 1),
    ("-G", 1),
    ("--diff-filter", 1),
    ("-L", 1),
    ("--date", 1),
];

/// Paths a Bash command names that the shell could reach outside the chat's
/// folders: absolute paths, `~` paths, and any path with a `..` segment
/// (resolved against `cwd`). See [`command_paths_in`].
pub fn command_paths(command: &str, cwd: &str) -> Vec<String> {
    command_paths_in(command, cwd, Dialect::Posix)
}

/// Paths a shell command names that the shell could reach outside the chat's
/// folders, read in `dialect`. The command is split into its simple commands
/// (`;`, `&&`, `||`, pipes, substitutions) and each is read on its own: quotes
/// and escapes are removed, and the data a command reads (an `sed` script, a
/// `grep` pattern, `tr` sets, `printf` text, a `gh api` endpoint) is not a path.
/// Redirection targets are always paths. A word is a path when it is absolute
/// (`/x`, `C:\x`, `C:/x`, `\\server\share`, `~`), or has a `..` segment; an
/// escape sequence (`\r`) and a rooted word with no drive and one segment
/// (`\foo`) are not. `$VAR` is not expanded.
pub fn command_paths_in(command: &str, cwd: &str, dialect: Dialect) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for words in simple_commands(command, dialect) {
        let judge = judged(&words, dialect);
        for (word, judge) in words.iter().zip(judge) {
            if judge
                && let Some(path) = word_path(&word.text, cwd, dialect)
                && !out.contains(&path)
            {
                out.push(path);
            }
        }
        // A sed script names files too: `r` and `R` read them, `w`, `W` and `s///w` write them.
        let start = command_index(&words);
        if words.get(start).is_some_and(|w| command_name(&w.text) == "sed") {
            for path in sed_script_paths(&words[start + 1..], cwd) {
                if !out.contains(&path) {
                    out.push(path);
                }
            }
        }
    }
    out
}

/// The files a sed command's scripts name (its `r`, `R`, `w`, `W` commands and
/// `s///w` flags), resolved against `cwd`. A `-f` script file is read here, so
/// the names in it are judged too.
fn sed_script_paths(args: &[Word], cwd: &str) -> Vec<String> {
    let args: Vec<&str> = args.iter().filter(|w| !w.redirect).map(|w| w.text.as_str()).collect();
    let parsed = crate::allowlist::sed_args(&args);
    let mut scripts = parsed.scripts;
    for file in &parsed.script_files {
        if let Ok(text) = std::fs::read_to_string(native::resolve(&[cwd, file])) {
            scripts.push(text);
        }
    }
    let names = scripts.iter().flat_map(|s| crate::allowlist::sed_script(s).files);
    names.filter_map(|name| script_file_path(&name, cwd)).collect()
}

/// A file a script names, as a full path. A `/dev` device or `-` is not a file.
fn script_file_path(name: &str, cwd: &str) -> Option<String> {
    if name.is_empty() || name == "-" || name.starts_with("/dev/") || name.eq_ignore_ascii_case("nul") {
        return None;
    }
    let expanded = drive_path(name);
    if native::is_absolute(&expanded) {
        // Against `cwd`: a rooted path with no drive (`\foo`) is on the drive the command runs in.
        return Some(native::resolve(&[cwd, &expanded]));
    }
    Some(native::resolve(&[cwd, name]))
}

/// Splits a command line into its simple commands, each as its words.
fn simple_commands(command: &str, dialect: Dialect) -> Vec<Vec<Word>> {
    let mut lexer = Lexer {
        chars: command.chars().collect(),
        at: 0,
        dialect,
        done: Vec::new(),
        seg: Vec::new(),
        word: None,
        redirect: false,
    };
    lexer.run(None);
    lexer.done
}

/// Reads a command line the way the shell reads its words.
struct Lexer {
    chars: Vec<char>,
    at: usize,
    dialect: Dialect,
    done: Vec<Vec<Word>>,
    seg: Vec<Word>,
    /// The word being read: `Some("")` once a quote has opened it.
    word: Option<String>,
    /// The next word is a redirection's target.
    redirect: bool,
}

impl Lexer {
    fn powershell(&self) -> bool {
        self.dialect == Dialect::PowerShell
    }

    fn cmd(&self) -> bool {
        self.dialect == Dialect::Cmd
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn add(&mut self, c: char) {
        self.word.get_or_insert_with(String::new).push(c);
    }

    fn end_word(&mut self) {
        if let Some(text) = self.word.take() {
            self.seg.push(Word { text, redirect: std::mem::take(&mut self.redirect) });
        }
    }

    fn end_segment(&mut self) {
        self.end_word();
        if !self.seg.is_empty() {
            self.done.push(std::mem::take(&mut self.seg));
        }
    }

    /// Reads unquoted text. Inside a substitution, `close` is its closing `)`
    /// or backquote, which ends the read.
    fn run(&mut self, close: Option<char>) {
        while let Some(c) = self.peek() {
            self.at += 1;
            if Some(c) == close {
                self.end_segment();
                return;
            }
            match c {
                ' ' | '\t' | '\r' => self.end_word(),
                '\n' | ';' | '|' | '(' | ')' => self.end_segment(),
                '<' | '>' => self.redirect_operator(),
                '&' if self.peek() == Some('>') => {
                    // `&>` redirects both output streams.
                    self.at += 1;
                    self.redirect_operator();
                }
                '&' => self.end_segment(),
                '`' if self.powershell() => {
                    // PowerShell's escape character.
                    if let Some(next) = self.peek() {
                        self.add(next);
                        self.at += 1;
                    }
                }
                '^' if self.cmd() => {
                    // cmd.exe's escape character.
                    if let Some(next) = self.peek() {
                        self.add(next);
                        self.at += 1;
                    }
                }
                '`' if self.dialect == Dialect::Posix => self.substitution('`'),
                '$' if self.peek() == Some('(') && !self.cmd() => {
                    self.at += 1;
                    self.substitution(')');
                }
                '\\' if self.dialect == Dialect::Posix => match self.peek() {
                    Some(next) if BASH_ESCAPABLE.contains(next) || next.is_whitespace() => {
                        self.add(next);
                        self.at += 1;
                    }
                    _ => self.add('\\'),
                },
                '\'' if !self.cmd() => self.single_quoted(),
                '"' => self.double_quoted(),
                c => self.add(c),
            }
        }
        self.end_segment();
    }

    /// After `<` or `>`: the rest of a `>>`, `>|` or `>&` operator. A `>&`
    /// names a file descriptor, not a file.
    fn redirect_operator(&mut self) {
        self.end_word();
        if matches!(self.peek(), Some('>') | Some('|')) {
            self.at += 1;
        }
        if self.peek() == Some('&') {
            self.at += 1;
        } else {
            self.redirect = true;
        }
    }

    /// A command substitution: its commands are split out, and it leaves one
    /// unknown word behind.
    fn substitution(&mut self, close: char) {
        self.end_segment();
        self.run(Some(close));
        self.add(SUBSTITUTED);
    }

    fn single_quoted(&mut self) {
        self.word.get_or_insert_with(String::new);
        while let Some(c) = self.peek() {
            self.at += 1;
            if c == '\'' {
                // PowerShell writes a quote inside a single-quoted string as two.
                if self.powershell() && self.peek() == Some('\'') {
                    self.at += 1;
                    self.add('\'');
                    continue;
                }
                return;
            }
            self.add(c);
        }
    }

    /// A double-quoted string is one word; `$(...)`, backquotes and escapes are
    /// read as the shell reads them.
    fn double_quoted(&mut self) {
        self.word.get_or_insert_with(String::new);
        while let Some(c) = self.peek() {
            self.at += 1;
            match c {
                '"' => return,
                '\\' if self.dialect == Dialect::Posix => match self.peek() {
                    Some(next @ ('"' | '\\' | '$' | '`')) => {
                        self.add(next);
                        self.at += 1;
                    }
                    Some('\n') => self.at += 1,
                    _ => self.add('\\'),
                },
                '`' if self.powershell() => {
                    if let Some(next) = self.peek() {
                        self.add(next);
                        self.at += 1;
                    }
                }
                '$' if self.peek() == Some('(') && !self.cmd() => {
                    self.at += 1;
                    self.substitution(')');
                }
                '`' if self.dialect == Dialect::Posix => self.substitution('`'),
                c => self.add(c),
            }
        }
    }
}

/// Which words of a simple command are judged as paths: the command's own name
/// and its arguments, less the data each command reads (see [`skipped_args`]).
/// Redirection targets are always judged.
fn judged(words: &[Word], dialect: Dialect) -> Vec<bool> {
    let mut judge = vec![true; words.len()];
    // Assignments and wrappers (`sudo`, `env`) come before the command itself.
    let start = command_index(words);
    judge[..start].fill(false);
    if let Some(command) = words.get(start) {
        let skip = skipped_args(&command_name(&command.text), &words[start + 1..], dialect);
        for (k, skipped) in skip.into_iter().enumerate() {
            if skipped {
                judge[start + 1 + k] = false;
            }
        }
    }
    for (i, word) in words.iter().enumerate() {
        if word.redirect {
            judge[i] = true;
        }
    }
    judge
}

/// The index of a simple command's own name: the words before it are
/// assignments and wrappers (`sudo`, `env`, and the options after them).
fn command_index(words: &[Word]) -> usize {
    let mut start = 0;
    let mut after_wrapper = false;
    while let Some(word) = words.get(start) {
        let text = word.text.as_str();
        if !(is_assignment(text) || (after_wrapper && text.starts_with('-'))) {
            if !WRAPPERS.contains(&command_name(text).as_str()) {
                break;
            }
            after_wrapper = true;
        }
        start += 1;
    }
    start
}

/// Which arguments of a command are data rather than files (true), for the
/// commands that read a pattern, script, endpoint or set of characters.
fn skipped_args(name: &str, args: &[Word], dialect: Dialect) -> Vec<bool> {
    let spec = match name {
        // `tr` takes sets, `printf` and `echo` take text: none is a path.
        "echo" | "printf" | "tr" => return vec![true; args.len()],
        "sed" => Spec {
            values: &["-e", "--expression"],
            files: &["-f", "--file"],
            discard: &[("-l", 1), ("--line-length", 1)],
            positionals: 1,
        },
        "grep" | "egrep" | "fgrep" => {
            Spec { values: &["-e", "--regexp"], files: &["-f", "--file"], discard: GREP_DISCARD, positionals: 1 }
        }
        "rg" => Spec { values: &["-e", "--regexp"], files: &["-f", "--file"], discard: RG_DISCARD, positionals: 1 },
        "awk" | "gawk" | "mawk" => Spec {
            values: &[],
            files: &["-f", "--file"],
            discard: &[("-F", 1), ("-v", 1), ("--field-separator", 1), ("--assign", 1)],
            positionals: 1,
        },
        "jq" => Spec { values: &[], files: &["-f", "--from-file"], discard: JQ_DISCARD, positionals: 1 },
        "select-string" => Spec { values: &["-pattern"], files: &[], discard: &[], positionals: 1 },
        "curl" => Spec { values: &[], files: &[], discard: CURL_DISCARD, positionals: 0 },
        // `gh api <endpoint>`: the endpoint is an API path, not a file.
        "gh" if first_positional(args) == Some("api") => {
            Spec { values: &[], files: &[], discard: GH_API_DISCARD, positionals: 2 }
        }
        // `git grep <pattern>`; the other subcommands' data flags are discarded.
        "git" if first_positional(args) == Some("grep") => {
            Spec { values: &["-e"], files: &["-f"], discard: &[], positionals: 2 }
        }
        "git" => Spec { values: &[], files: &[], discard: GIT_DISCARD, positionals: 0 },
        _ => return vec![false; args.len()],
    };
    apply(&spec, args, dialect)
}

/// The skipped arguments under `spec` (see [`Spec`]). cmd and PowerShell read
/// their names and options case-insensitively, and cmd options start with `/`.
fn apply(spec: &Spec, args: &[Word], dialect: Dialect) -> Vec<bool> {
    let same = |a: &str, b: &str| if dialect == Dialect::Posix { a == b } else { a.eq_ignore_ascii_case(b) };
    let is_option = |t: &str| t.len() >= 2 && (t.starts_with('-') || (dialect == Dialect::Cmd && t.starts_with('/')));
    let mut skip = vec![false; args.len()];
    let mut supplied = false;
    let mut positionals = spec.positionals;
    let mut options_done = false;
    let mut i = 0;
    while i < args.len() {
        let word = &args[i];
        i += 1;
        if word.redirect {
            continue;
        }
        let text = word.text.as_str();
        if !options_done && text == "--" {
            options_done = true;
            skip[i - 1] = true;
            continue;
        }
        if options_done || !is_option(text) {
            if positionals > 0 && !supplied {
                skip[i - 1] = true;
                positionals -= 1;
            }
            continue;
        }
        let (flag, inline) = match text.split_once('=') {
            Some((flag, _)) => (flag, true),
            None => (text, false),
        };
        if spec.values.iter().any(|f| same(f, flag)) {
            supplied = true;
            skip[i - 1] = true;
            if !inline && i < args.len() {
                skip[i] = true;
                i += 1;
            }
        } else if spec.files.iter().any(|f| same(f, flag)) {
            supplied = true;
            if !inline {
                // Its value is a file, judged as it is.
                i += 1;
            }
        } else if let Some((_, n)) = spec.discard.iter().find(|(f, _)| same(f, flag)) {
            skip[i - 1] = true;
            if !inline {
                for k in 0..*n {
                    if i + k < args.len() {
                        skip[i + k] = true;
                    }
                }
                i += n;
            }
        }
    }
    skip
}

/// The first plain (non-flag, non-redirect) argument.
fn first_positional(args: &[Word]) -> Option<&str> {
    args.iter().find(|w| !w.redirect && !w.text.starts_with('-')).map(|w| w.text.as_str())
}

/// `text` as a command name: its file name, lower case, without `.exe`.
fn command_name(text: &str) -> String {
    let base = text.rsplit(['/', '\\']).next().unwrap_or(text).to_ascii_lowercase();
    base.strip_suffix(".exe").unwrap_or(&base).to_string()
}

/// `NAME=value`, an assignment before a command.
fn is_assignment(text: &str) -> bool {
    text.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty()
            && !name.starts_with(|c: char| c.is_ascii_digit())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

fn has_drive(path: &str) -> bool {
    let b = path.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// The path a judged word names, resolved, if it names one. The caller checks
/// it against the chat's folders.
fn word_path(text: &str, cwd: &str, dialect: Dialect) -> Option<String> {
    // cmd.exe has no POSIX paths, so a `/`-word is one of its options (`dir /b`,
    // `cmd /c`) unless it has a further `/` (`/c/Users`, `/usr/bin`, `//server/share`,
    // `//?/C:/x`): a single-segment `/x` is a switch. Its `\` is a plain character,
    // not an escape, so `\` and `\foo` are roots and count as paths.
    let cmd = dialect == Dialect::Cmd;
    if cmd && text.starts_with('/') && !text[1..].contains('/') {
        return None;
    }
    // `--out=/x` names `/x`; a URL is not a file, and neither is a device.
    let word = match text.split_once('=') {
        Some((_, value)) if !text.starts_with('/') && !text.contains("://") => value,
        _ => text,
    };
    if word.is_empty()
        || word.contains(SUBSTITUTED)
        || word.contains("://")
        || word.starts_with("/dev/")
        || word.eq_ignore_ascii_case("nul")
    {
        return None;
    }
    // An escape sequence (`\r`, `\n`, `\t`, `\0`, `\\`, `\e`), not a path. cmd.exe has no escapes.
    if !cmd && word.starts_with('\\') && word.chars().count() <= 3 {
        return None;
    }
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok();
    let expanded = match (word.strip_prefix('~'), &home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\') => {
            format!("{home}{rest}")
        }
        _ => word.to_string(),
    };
    let expanded = drive_path(&expanded);
    if native::is_absolute(&expanded) {
        // A rooted word with no drive (`\foo`) is a path only with two or more segments,
        // except in cmd.exe, where `\` and `\foo` name the current drive's root.
        let segments = expanded.split(['/', '\\']).filter(|s| !s.is_empty()).count();
        if !cmd && expanded.starts_with('\\') && !has_drive(&expanded) && segments < 2 {
            return None;
        }
        // Against `cwd`, which supplies the drive of a rooted path that has none.
        return Some(native::resolve(&[cwd, &expanded]));
    }
    if expanded.split(['/', '\\']).any(|segment| segment == "..") {
        return Some(native::resolve(&[cwd, &expanded]));
    }
    None
}

/// A shell command's reach: its working directory and the paths it names
/// (see [`command_paths`]) must all be readable from the chat's folders.
pub fn assert_command_paths(command: &str, cwd: &str, ctx: &ToolContext) -> Access {
    assert_command_paths_in(command, cwd, Dialect::host(), ctx)
}

/// [`assert_command_paths`] for a command read in `dialect`.
pub fn assert_command_paths_in(command: &str, cwd: &str, dialect: Dialect, ctx: &ToolContext) -> Access {
    let mut outside: Vec<String> = Vec::new();
    for path in std::iter::once(cwd.to_string()).chain(command_paths_in(command, cwd, dialect)) {
        match assert_readable(&path, ctx) {
            Ok(()) => {}
            // The jail (yolo under WorkspaceJail) refuses without a prompt.
            Err(Blocked::Message(message)) => return Err(Blocked::Message(message)),
            // So does the deny set, in every mode.
            Err(denied @ Blocked::Denied { .. }) => return Err(denied),
            Err(Blocked::Outside { .. }) => {
                if !outside.contains(&path) {
                    outside.push(path);
                }
            }
        }
    }
    if outside.is_empty() {
        return Ok(());
    }
    Err(Blocked::Outside {
        message: format!(
            "Sandbox: this command reaches {} outside this chat's folders, and access was not allowed. The user must add the folder in the folder picker or allow access when asked.",
            outside.join(", ")
        ),
        paths: outside,
    })
}

/// What a chat may reach beyond its own folders. The host keeps one per chat
/// for as long as the daemon runs, shared by every turn of the chat, so a
/// grant or a switched-off boundary never reaches another chat.
#[derive(Debug, Default)]
pub struct ChatAccess {
    /// Outside paths the user approved: a folder and everything under it, or one file.
    pub granted: Vec<String>,
    /// Set by "Allow all this session": outside paths run without asking.
    pub open: bool,
    /// Where the chat's shell commands start when the call names no `cwd`:
    /// the folder an earlier command `cd`-ed to, inside the chat's folders
    /// (#4763). `None` starts them in the chat project.
    pub shell_cwd: Option<String>,
}

impl ChatAccess {
    /// Allow `paths` outside the chat's folders from now on.
    pub fn grant(&mut self, paths: &[String]) {
        for path in paths {
            if !self.granted.contains(path) {
                self.granted.push(path.clone());
            }
        }
    }
}

/// A chat's [`ChatAccess`], shared with its turns.
pub type SharedChatAccess = Arc<Mutex<ChatAccess>>;

/// Allow `paths` outside the chat's folders for the rest of the chat.
pub fn grant_folders(ctx: &ToolContext, paths: &[String]) {
    if let Ok(mut access) = ctx.chat_access.lock() {
        access.grant(paths);
    }
}

/// When a model provides a relative path whose first segment repeats the
/// workspace folder's own name, resolve it to the stripped path instead.
///
/// Small models (issue #3829) often prefix a relative path with the workspace
/// folder name: workspace `…/agent-bench`, model calls
/// `read_file { path: "agent-bench/test.js" }`, which resolves to
/// `…/agent-bench/agent-bench/test.js` and fails. This function detects that
/// pattern and silently corrects it.
///
/// Returns `Some((stripped_path, note_line))` when the correction applies, or
/// `None` when the path is used as-is. The `note_line` is a short
/// human-readable string the tool handler should prepend to its result so the
/// model learns which path was actually used.
///
/// Safety invariants:
/// - `original` being absolute bypasses the correction; only relative inputs
///   from the model are rerouted.
/// - The literal doubled path always wins when it exists on disk: a real
///   nested folder with the same name as its parent is never rerouted.
/// - The stripped path is always a child of the workspace root, so no jail
///   escape is possible. Callers still run `assert_readable` / `assert_writable`
///   on the returned path for defence in depth.
/// - `for_write` = true means creating a new file is acceptable: the stripped
///   path's parent must exist (or the path itself, for overwrites). `false`
///   means the stripped path itself must already exist (reads and edits).
pub fn strip_doubled_workspace_prefix(
    resolved: &str,
    original: &str,
    ctx: &ToolContext,
    for_write: bool,
) -> Option<(String, String)> {
    // Only relative inputs from the model are candidates.
    if native::is_absolute(original) {
        return None;
    }

    // Need a workspace root to compare against.
    let root_raw = ctx.default_cwd.as_deref().or_else(|| first_workspace(ctx))?;
    let root = native::resolve(&[root_raw]);

    // The root's leaf name, e.g. "agent-bench" or "nekko-nekko-fix-bug-r1".
    let root_name = native::basename(&root);
    if root_name.is_empty() {
        return None;
    }

    // Relative path from the workspace root to the resolved path.
    // Must be a non-empty path that stays inside the workspace.
    let rel = native::relative(&root, resolved);
    if rel.is_empty() || rel.starts_with("..") || native::is_absolute(&rel) {
        return None;
    }

    // Extract the first path segment from the relative string.
    let first_seg = Path::new(&rel).components().next().and_then(|c| c.as_os_str().to_str())?.to_owned();

    // Windows paths are case-insensitive.
    #[cfg(windows)]
    let name_matches = first_seg.eq_ignore_ascii_case(&root_name);
    #[cfg(not(windows))]
    let name_matches = first_seg == root_name;

    if !name_matches {
        return None;
    }

    // Build the stripped path: workspace root + everything after the doubled name.
    // When rest is empty the model addressed the workspace root itself via
    // "workspace-name/workspace-name", which strips back to the workspace root.
    let rel_path = Path::new(&rel);
    let mut comps = rel_path.components();
    comps.next(); // consume the doubled first segment
    let rest: PathBuf = comps.collect();

    let stripped = if rest.as_os_str().is_empty() {
        root.clone()
    } else {
        native::resolve(&[&Path::new(&root).join(&rest).to_string_lossy()])
    };

    // If the literal doubled path already exists on disk, leave it alone.
    if nodefs::exists(resolved) {
        return None;
    }

    // The stripped path must be accessible for the intended operation.
    let accessible = if for_write {
        nodefs::exists(&stripped)
            || Path::new(&stripped).parent().is_some_and(|par| nodefs::exists(&par.to_string_lossy()))
    } else {
        nodefs::exists(&stripped)
    };

    if !accessible {
        return None;
    }

    Some((stripped.clone(), format!("(Note: used {stripped} in place of {resolved})\n")))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    const ROOT: &str = r"C:\Users\x\proj";

    #[test]
    fn git_bash_drive_paths_map_to_the_windows_drive() {
        assert_eq!(drive_path("/c/Users/x/proj/sub"), r"C:\Users\x\proj\sub");
        assert_eq!(drive_path("/C/Users/x/proj/sub"), r"C:\Users\x\proj\sub");
        assert_eq!(drive_path("/mnt/c/Users/x/proj/sub"), r"C:\Users\x\proj\sub");
        assert_eq!(drive_path("/cygdrive/c/Users/x/proj/sub"), r"C:\Users\x\proj\sub");
        assert_eq!(drive_path("/d"), r"D:\");
        // Not drive letters: left as they are.
        assert_eq!(drive_path("/usr/bin"), "/usr/bin");
        assert_eq!(drive_path("/mnt/data/x"), "/mnt/data/x");
        assert_eq!(drive_path(r"C:\Users\x"), r"C:\Users\x");
    }

    #[test]
    fn command_paths_reads_git_bash_drive_paths_as_windows_paths() {
        let cmd = r#"ls -la "/c/Users/x/proj/.git/nekko-worktrees/w""#;
        assert_eq!(command_paths(cmd, ROOT), vec![r"C:\Users\x\proj\.git\nekko-worktrees\w".to_string()]);
        for form in ["/C/Users/x/proj/sub", "/mnt/c/Users/x/proj/sub", "/cygdrive/c/Users/x/proj/sub"] {
            assert_eq!(command_paths(&format!("ls {form}"), ROOT), vec![r"C:\Users\x\proj\sub".to_string()], "{form}");
        }
    }

    #[test]
    fn git_bash_drive_paths_inside_the_root_are_inside_the_jail() {
        let approver = crate::approver_fn(|_: crate::ToolCall, _: String, _: crate::Severity| async move { false });
        let mut ctx = ToolContext::new(approver);
        ctx.workspaces = vec![crate::Workspace { id: "f".into(), path: ROOT.into() }];
        for form in ["/c/Users/x/proj/sub/a.txt", "/mnt/c/Users/x/proj/sub/a.txt", "/cygdrive/c/Users/x/proj/sub/a.txt"]
        {
            let target = command_paths(&format!("cat {form}"), ROOT).remove(0);
            assert!(assert_readable(&target, &ctx).is_ok(), "{form} -> {target}");
        }
        let other = command_paths("cat /c/Users/x/other/a.txt", ROOT).remove(0);
        assert!(assert_readable(&other, &ctx).is_err());
    }

    #[test]
    fn cmd_slash_words_are_paths_only_when_they_have_more_segments() {
        // A POSIX-style path in cmd.exe is a path: Git Bash, WSL and Cygwin forms, and /etc.
        let paths = command_paths_in("type /c/Users/x/a.txt", ROOT, Dialect::Cmd);
        assert_eq!(paths, vec![r"C:\Users\x\a.txt".to_string()]);
        assert_eq!(
            command_paths_in("type /mnt/c/Users/x/a.txt", ROOT, Dialect::Cmd),
            vec![r"C:\Users\x\a.txt".to_string()]
        );
        assert_eq!(
            command_paths_in("type /cygdrive/c/Users/x/a.txt", ROOT, Dialect::Cmd),
            vec![r"C:\Users\x\a.txt".to_string()]
        );
        let etc = command_paths_in("type /etc/hosts", ROOT, Dialect::Cmd);
        assert_eq!(etc.len(), 1, "{etc:?}");
        assert!(etc[0].ends_with(r"\etc\hosts"), "{etc:?}");
        // Switches with no further slash stay options.
        for switch in ["dir /b", "cmd /c", "copy /y", "findstr /s /i foo"] {
            let paths = command_paths_in(switch, ROOT, Dialect::Cmd);
            assert!(paths.is_empty(), "{switch} -> {paths:?}");
        }
    }

    #[test]
    fn cmd_backslash_roots_are_paths() {
        // A lone `\` is the current drive's root, and `\foo` a root too: both are paths in cmd.exe.
        assert_eq!(command_paths_in("dir \\", ROOT, Dialect::Cmd), vec![r"C:\".to_string()]);
        assert_eq!(command_paths_in(r"type \foo", ROOT, Dialect::Cmd), vec![r"C:\foo".to_string()]);
        assert_eq!(command_paths_in(r"dir \\server\share", ROOT, Dialect::Cmd), vec![r"\\server\share\".to_string()]);
        // The drive is the command's, not this process's: a command running in D:\ names D:\.
        assert_eq!(command_paths_in(r"type \foo", r"D:\work", Dialect::Cmd), vec![r"D:\foo".to_string()]);
        assert_eq!(command_paths_in(r"type E:\foo", r"D:\work", Dialect::Cmd), vec![r"E:\foo".to_string()]);
    }

    #[test]
    fn cmd_sees_a_drive_root_outside_the_folders() {
        let approver = crate::approver_fn(|_: crate::ToolCall, _: String, _: crate::Severity| async move { false });
        let mut ctx = ToolContext::new(approver);
        ctx.workspaces = vec![crate::Workspace { id: "f".into(), path: ROOT.into() }];
        let root = command_paths_in("dir \\", ROOT, Dialect::Cmd).remove(0);
        assert!(assert_readable(&root, &ctx).is_err());
    }
}

#[cfg(all(test, not(windows)))]
mod posix_tests {
    use super::*;

    #[test]
    fn drive_looking_paths_are_unchanged_off_windows() {
        assert_eq!(drive_path("/c/Users/x/proj/sub"), "/c/Users/x/proj/sub");
        assert_eq!(command_paths("ls /c/Users/x", "/work/repo"), vec!["/c/Users/x".to_string()]);
    }
}
