//! `glob` and `grep`, on ripgrep's own crates (#4762): `ignore` walks the
//! tree in parallel and honors `.gitignore`, `.ignore` and git's excludes;
//! `grep-searcher` and `grep-regex` find the lines.
//!
//! On top of ripgrep's rules the walk never enters a folder named in [`SKIP`],
//! another repository or worktree (a folder below the root holding a `.git`
//! file or folder), a cache folder tagged with `CACHEDIR.TAG` (cargo's
//! `target` folders, whatever they are named), or anything in the deny set.
//! A search stops when the turn is cancelled or its time budget runs out, and
//! says so next to what it found by then.
//!
//! Paths are relative to the search root, with `/`, sorted by path, so the
//! same search gives the same page every time and `offset` pages through it.

use crate::context::Cancel;
use crate::deny::DenySet;
use crate::js;
use crate::jsre::JsRegex;
use crate::nodefs::DirEntry as NodeEntry;
use crate::path::native;
use crate::sandbox::real_location;
use grep_matcher::LineTerminator;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkContext, SinkMatch};
use ignore::{WalkBuilder, WalkState};
use serde_json::Value;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Folders neither walker enters below the search root, whatever the ignore
/// files say: version control, dependencies and the usual build output, for
/// trees with no `.gitignore` to name them. A search rooted inside one works.
pub const SKIP: &[&str] =
    &[".git", ".hg", ".svn", "node_modules", "dist", "out", "build", ".next", "target", ".venv", "coverage"];
/// The most paths `glob` lists.
pub const GLOB_LIMIT: usize = 200;
/// How much of a file over [`MAX_FILE_BYTES`] is read to tell text from binary.
pub const SNIFF_BYTES: usize = 8192;

/// Files larger than this are not searched by a walk (a note names them): such
/// files are mostly generated (lockfiles, logs, dumps). A file given as the
/// path itself is searched whatever its size.
pub const MAX_FILE_BYTES: u64 = 1_000_000;
/// A line longer than this many characters is cut.
const MAX_COLUMNS: usize = 300;
/// Entries per page unless `head_limit` says otherwise, and the most it may ask for.
pub const DEFAULT_HEAD_LIMIT: usize = 100;
const MAX_HEAD_LIMIT: usize = 1000;
/// Context lines per side at most.
const MAX_CONTEXT: usize = 50;
/// A search stops collecting after this many result lines (or glob paths).
const MAX_COLLECT: usize = 20_000;
/// A page never holds more than this many characters.
const OUTPUT_CAP: usize = 40_000;
/// How long a grep or glob may walk before it answers with what it has.
pub const SEARCH_BUDGET: Duration = Duration::from_secs(20);

/// When a walk must give up: the turn's cancel, and a wall-clock budget.
#[derive(Clone)]
pub struct Stop {
    cancel: Cancel,
    started: Instant,
    budget: Duration,
}

/// Why a walk gave up before the end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Halt {
    Cancelled,
    OutOfTime(Duration),
}

impl Stop {
    pub fn new(cancel: Cancel, budget: Duration) -> Self {
        Self { cancel, started: Instant::now(), budget }
    }

    fn halt(&self) -> Option<Halt> {
        if self.cancel.is_cancelled() {
            return Some(Halt::Cancelled);
        }
        (self.started.elapsed() >= self.budget).then_some(Halt::OutOfTime(self.budget))
    }
}

fn halt_note(halt: Halt) -> String {
    match halt {
        Halt::Cancelled => "[Stopped: the turn was cancelled, so these results are incomplete.]".into(),
        Halt::OutOfTime(d) => format!(
            "[Stopped after {}s, so these results are incomplete. Narrow the path, or add a glob or type.]",
            d.as_secs()
        ),
    }
}

/// The walk's worker threads: enough to hide file-open latency, few enough
/// to leave the machine to everything else.
fn threads() -> usize {
    std::thread::available_parallelism().map_or(4, |n| n.get()).min(8)
}

/// The entry as `readdirSync` would describe it, for the deny set: on
/// Windows any reparse point (a link, a junction, a cloud placeholder) is
/// neither a file nor a folder, so the deny set resolves it.
fn node_entry(e: &ignore::DirEntry) -> NodeEntry {
    #[cfg(windows)]
    let (is_dir, is_file) = e.metadata().map_or((false, false), |m| {
        use std::os::windows::fs::MetadataExt;
        const DIRECTORY: u32 = 0x10;
        const REPARSE_POINT: u32 = 0x400;
        let a = m.file_attributes();
        (a & DIRECTORY != 0 && a & REPARSE_POINT == 0, a & (DIRECTORY | REPARSE_POINT) == 0)
    });
    #[cfg(not(windows))]
    let (is_dir, is_file) = e.file_type().map_or((false, false), |t| (t.is_dir(), t.is_file()));
    NodeEntry { name: e.file_name().to_string_lossy().into_owned(), is_dir, is_file }
}

/// Whether the walk may yield (and, for a folder, enter) `e`. The root
/// itself is never asked: the caller has checked it.
fn keep(e: &ignore::DirEntry, deny: Option<&(Arc<DenySet>, String, String)>) -> bool {
    if e.depth() == 0 {
        return true;
    }
    // The deny set first, so nothing inside another profile is even looked at.
    if let Some((deny, root, real_root)) = deny {
        let full = e.path().to_string_lossy();
        let rel = e.path().strip_prefix(root).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
        let real_full = native::join(&[real_root, &rel]);
        if deny.hides_entry(&full, &real_full, &node_entry(e)) {
            return false;
        }
    }
    if !e.file_type().is_some_and(|t| t.is_dir()) {
        return true;
    }
    if SKIP.contains(&e.file_name().to_string_lossy().as_ref()) {
        return false;
    }
    // Another repository or a git worktree (whose `.git` is a file), and a
    // tagged cache folder: a repo's own `.gitignore` may not name them.
    let p = e.path();
    p.join(".git").symlink_metadata().is_err() && p.join("CACHEDIR.TAG").symlink_metadata().is_err()
}

/// The walker both tools use, rooted at `root`.
fn walker(root: &str, deny: &Arc<DenySet>) -> WalkBuilder {
    let mut b = WalkBuilder::new(root);
    b.hidden(false)
        .parents(true)
        .ignore(true)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        // A `.gitignore` counts in a folder that is not (or not yet) a repository too.
        .require_git(false)
        .follow_links(false)
        .threads(threads());
    let deny = (!deny.is_empty()).then(|| (deny.clone(), root.to_string(), real_location(root)));
    b.filter_entry(move |e| keep(e, deny.as_ref()));
    b
}

/// Walk in parallel, giving every entry the walk keeps to `visit` along with
/// that thread's own state from `init`. `visit` returns false to end the walk
/// early. The reason, when the cancel or the budget ended it.
fn walk_parallel<S: Send>(
    builder: &WalkBuilder,
    stop: &Stop,
    init: impl Fn() -> S + Sync,
    visit: impl Fn(&mut S, &ignore::DirEntry) -> bool + Sync,
) -> Option<Halt> {
    let halted: Mutex<Option<Halt>> = Mutex::new(None);
    builder.build_parallel().run(|| {
        let mut state = init();
        let (visit, halted) = (&visit, &halted);
        Box::new(move |entry| {
            if let Some(h) = stop.halt() {
                *halted.lock().unwrap_or_else(|e| e.into_inner()) = Some(h);
                return WalkState::Quit;
            }
            let Ok(entry) = entry else { return WalkState::Continue };
            if visit(&mut state, &entry) { WalkState::Continue } else { WalkState::Quit }
        })
    });
    halted.into_inner().unwrap_or_else(|e| e.into_inner())
}

/// `path` relative to `root`, with `/`.
fn rel(root: &Path, path: &Path) -> String {
    let r = path.strip_prefix(root).unwrap_or(path);
    let mut out = String::new();
    for (i, c) in r.components().enumerate() {
        if i > 0 {
            out.push('/');
        }
        out.push_str(&c.as_os_str().to_string_lossy());
    }
    out
}

/// Sort paths folder by folder, as a depth-first walk in name order meets them.
fn sort_paths<T>(items: &mut [T], key: impl Fn(&T) -> &str) {
    items.sort_by(|a, b| key(a).split('/').cmp(key(b).split('/')));
}

// ---------------------------------------------------------------------------
// glob

const GLOB_SPECIAL: &str = ".+^${}()|[]\\";

fn push_str(re: &mut Vec<u16>, s: &str) {
    re.extend(s.encode_utf16());
}

/// `globToRegExp`: `**` (and a following `/`) is `.*`, `*` is `[^/]*`, `?`
/// is `[^/]`, regex punctuation is escaped and everything else is literal.
/// Built over UTF-16 code units, so `?` matches one unit, as it does in TS.
fn glob_units(glob: &[u16]) -> Vec<u16> {
    let star = u16::from(b'*');
    let mut re: Vec<u16> = vec![u16::from(b'^')];
    let mut i = 0;
    while i < glob.len() {
        let c = glob[i];
        if c == star {
            if glob.get(i + 1) == Some(&star) {
                push_str(&mut re, ".*");
                i += 1;
                if glob.get(i + 1) == Some(&u16::from(b'/')) {
                    i += 1;
                }
            } else {
                push_str(&mut re, "[^/]*");
            }
        } else if c == u16::from(b'?') {
            push_str(&mut re, "[^/]");
        } else if GLOB_SPECIAL.encode_utf16().any(|s| s == c) {
            re.push(u16::from(b'\\'));
            re.push(c);
        } else {
            re.push(c);
        }
        i += 1;
    }
    re.push(u16::from(b'$'));
    re
}

/// The same loop over an array "pattern", whose items are compared with
/// `===` and tested with `includes` (a substring test, so `""` counts).
fn glob_items(items: &[Value]) -> String {
    let is = |v: Option<&Value>, s: &str| v.and_then(Value::as_str) == Some(s);
    let mut re = String::from("^");
    let mut i = 0;
    while i < items.len() {
        let c = &items[i];
        if is(Some(c), "*") {
            if is(items.get(i + 1), "*") {
                re.push_str(".*");
                i += 1;
                if is(items.get(i + 1), "/") {
                    i += 1;
                }
            } else {
                re.push_str("[^/]*");
            }
        } else if is(Some(c), "?") {
            re.push_str("[^/]");
        } else {
            let text = js::to_string(Some(c));
            if GLOB_SPECIAL.contains(text.as_str()) {
                re.push('\\');
            }
            re.push_str(&text);
        }
        i += 1;
    }
    re.push('$');
    re
}

/// `globToRegExp(pattern)`, or the error it throws.
fn glob_regex(pattern: Option<&Value>) -> Result<JsRegex, String> {
    let compile_units = |u: &[u16]| {
        JsRegex::from_units(u, "")
            .map_err(|e| format!("Invalid regular expression: /{}/: {e}", String::from_utf16_lossy(u)))
    };
    match pattern {
        None => Err("Cannot read properties of undefined (reading 'length')".into()),
        Some(Value::Null) => Err("Cannot read properties of null (reading 'length')".into()),
        Some(Value::String(s)) => compile_units(&glob_units(&s.encode_utf16().collect::<Vec<_>>())),
        Some(Value::Array(items)) => {
            let src = glob_items(items);
            JsRegex::new(&src, "").map_err(|e| format!("Invalid regular expression: /{src}/: {e}"))
        }
        // No `length`: the loop never runs and the pattern is `^$`.
        Some(_) => compile_units(&glob_units(&[])),
    }
}

/// The `glob` tool's answer: the files under `root` whose relative path
/// matches `pattern`, sorted, the first `limit` of them, nothing in `deny`.
pub fn glob_files(
    root: &str,
    pattern: Option<&Value>,
    limit: usize,
    deny: &Arc<DenySet>,
    stop: &Stop,
) -> Result<String, String> {
    glob_regex(pattern)?;
    if std::fs::metadata(root).is_ok_and(|m| m.is_file()) {
        // A file root is its own only entry, and its path relative to itself is "".
        let hit = glob_regex(pattern)?.find(&[]).is_some() && limit > 0;
        return Ok(if hit { String::new() } else { "(no matches)".into() });
    }
    let found: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let collected = AtomicUsize::new(0);
    let overflow = AtomicBool::new(false);
    let root_path = Path::new(root);
    let halt = walk_parallel(
        &walker(root, deny),
        stop,
        // Each thread compiles its own copy; the pattern compiled once above.
        || glob_regex(pattern).ok(),
        |re, e| {
            // Files and links to anything, as the TS walker listed them; never folders.
            if e.depth() == 0 || e.file_type().is_some_and(|t| t.is_dir()) {
                return true;
            }
            let r = rel(root_path, e.path());
            let units: Vec<u16> = r.encode_utf16().collect();
            if re.as_ref().is_some_and(|re| re.find(&units).is_some()) {
                found.lock().unwrap_or_else(|e| e.into_inner()).push(r);
                if collected.fetch_add(1, Ordering::Relaxed) + 1 >= MAX_COLLECT {
                    overflow.store(true, Ordering::Relaxed);
                    return false;
                }
            }
            true
        },
    );
    let found = found.into_inner().unwrap_or_else(|e| e.into_inner());
    Ok(glob_answer(found, overflow.load(Ordering::Relaxed), halt, limit))
}

/// The `glob` tool's text for the paths found: sorted, the first `limit`,
/// and notes for what was left out.
fn glob_answer(mut found: Vec<String>, overflow: bool, halt: Option<Halt>, limit: usize) -> String {
    sort_paths(&mut found, |s| s.as_str());
    let total = found.len();
    let mut notes = Vec::new();
    if total > limit {
        notes.push(format!(
            "[Showing the first {limit} of {}{total} files. Narrow the pattern or path to see the rest.]",
            if overflow { "at least " } else { "" }
        ));
    }
    if let Some(h) = halt {
        notes.push(halt_note(h));
    }
    found.truncate(limit);
    let body = if found.is_empty() { "(no matches)".to_string() } else { found.join("\n") };
    with_notes(body, &notes)
}

fn plural(n: usize, noun: &str) -> String {
    if n == 1 { format!("1 {noun}") } else { format!("{n} {noun}s") }
}

fn with_notes(body: String, notes: &[String]) -> String {
    if notes.is_empty() { body } else { format!("{body}\n\n{}", notes.join("\n")) }
}

// ---------------------------------------------------------------------------
// grep

/// What `grep` returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// The paths of the files that match.
    Files,
    /// The matching lines, with context.
    Content,
    /// How many lines match in each file.
    Count,
}

/// A `grep` call's input, read leniently: models send numbers as strings,
/// booleans as "true", and other agents' names for the same options.
#[derive(Clone, Debug)]
pub struct GrepRequest {
    pub pattern: String,
    pub mode: Mode,
    pub ignore_case: bool,
    pub line_numbers: bool,
    pub before: usize,
    pub after: usize,
    pub multiline: bool,
    pub globs: Vec<String>,
    pub types: Vec<String>,
    pub head_limit: usize,
    pub offset: usize,
}

fn first<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| input.get(*k)).filter(|v| !v.is_null())
}

fn flag(input: &Value, keys: &[&str]) -> Result<Option<bool>, String> {
    Ok(match first(input, keys) {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(Value::Number(n)) => Some(n.as_f64().is_some_and(|f| f != 0.0)),
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => Some(true),
            "false" | "0" | "no" | "off" | "" => Some(false),
            _ => return Err(format!("{} must be true or false, not {s:?}.", keys[0])),
        },
        Some(other) => return Err(format!("{} must be true or false, not {other}.", keys[0])),
    })
}

fn count(input: &Value, keys: &[&str]) -> Result<Option<usize>, String> {
    let bad = |v: &dyn std::fmt::Display| format!("{} must be a whole number of 0 or more, not {v}.", keys[0]);
    Ok(match first(input, keys) {
        None => None,
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f >= 0.0 && f.is_finite() => Some(f.min(usize::MAX as f64) as usize),
            _ => return Err(bad(n)),
        },
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s)) => Some(s.trim().parse::<usize>().map_err(|_| bad(&format!("{s:?}")))?),
        Some(other) => return Err(bad(other)),
    })
}

/// Globs or types: an array of strings, or one string holding several
/// separated by spaces or commas (commas inside `{a,b}` belong to the glob).
fn list(input: &Value, keys: &[&str]) -> Vec<String> {
    let split = |s: &str| {
        let mut out = Vec::new();
        let (mut cur, mut depth) = (String::new(), 0usize);
        for c in s.chars() {
            match c {
                '{' => depth += 1,
                '}' => depth = depth.saturating_sub(1),
                _ => {}
            }
            if depth == 0 && (c == ',' || c.is_whitespace()) {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            } else {
                cur.push(c);
            }
        }
        if !cur.is_empty() {
            out.push(cur);
        }
        out
    };
    match first(input, keys) {
        Some(Value::String(s)) => split(s),
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).flat_map(split).collect(),
        _ => Vec::new(),
    }
}

/// Read a `grep` call's input.
pub fn parse_grep(input: &Value) -> Result<GrepRequest, String> {
    let pattern = match first(input, &["pattern", "query", "regex"]) {
        None => return Err("grep needs a pattern: a regular expression to search for.".into()),
        Some(v) => js::to_string(Some(v)),
    };
    let mode = match first(input, &["output_mode", "mode"]).map(|v| js::to_string(Some(v))) {
        None => Mode::Files,
        Some(m) => match m.trim().to_ascii_lowercase().as_str() {
            "" | "files_with_matches" | "files" | "files_only" | "list" | "paths" => Mode::Files,
            "content" | "lines" | "text" | "matches" => Mode::Content,
            "count" | "counts" => Mode::Count,
            _ => {
                return Err(format!(
                    "output_mode must be \"files_with_matches\", \"content\" or \"count\", not {m:?}."
                ));
            }
        },
    };
    let context = count(input, &["-C", "context", "C"])?;
    let before = count(input, &["-B", "before_context", "B"])?.or(context).unwrap_or(0).min(MAX_CONTEXT);
    let after = count(input, &["-A", "after_context", "A"])?.or(context).unwrap_or(0).min(MAX_CONTEXT);
    let head_limit = match count(input, &["head_limit", "limit", "max_results"])? {
        None | Some(0) => DEFAULT_HEAD_LIMIT,
        Some(n) => n.min(MAX_HEAD_LIMIT),
    };
    Ok(GrepRequest {
        pattern,
        mode,
        ignore_case: flag(input, &["-i", "case_insensitive", "ignore_case", "i"])?.unwrap_or(false),
        line_numbers: flag(input, &["-n", "line_numbers", "n"])?.unwrap_or(true),
        before,
        after,
        multiline: flag(input, &["multiline", "-U"])?.unwrap_or(false),
        globs: list(input, &["glob", "include", "globs"]),
        types: list(input, &["type", "types"]),
        head_limit,
        offset: count(input, &["offset", "skip"])?.unwrap_or(0),
    })
}

/// One file's results.
struct FileHits {
    rel: String,
    lines: Vec<String>,
    matches: u64,
}

/// Collects one file's results as `grep` prints them.
struct FileSink<'a> {
    req: &'a GrepRequest,
    rel: &'a str,
    lines: Vec<String>,
    matches: u64,
    binary: bool,
    full: bool,
}

impl FileSink<'_> {
    fn push(&mut self, sep: char, line_number: Option<u64>, bytes: &[u8]) {
        let mut end = bytes.len();
        while end > 0 && (bytes[end - 1] == b'\n' || bytes[end - 1] == b'\r') {
            end -= 1;
        }
        let text = String::from_utf8_lossy(&bytes[..end]);
        let text = match text.char_indices().nth(MAX_COLUMNS) {
            Some((cut, _)) => format!("{}\u{2026}", &text[..cut]),
            None => text.into_owned(),
        };
        self.lines.push(match line_number.filter(|_| self.req.line_numbers) {
            Some(n) => format!("{}{sep}{n}{sep}{text}", self.rel),
            None => format!("{}{sep}{text}", self.rel),
        });
    }

    /// Whether this file has given all it may.
    fn more(&mut self) -> bool {
        if self.lines.len() >= MAX_COLLECT {
            self.full = true;
        }
        !self.full
    }
}

impl Sink for FileSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _: &Searcher, m: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        self.matches += 1;
        match self.req.mode {
            Mode::Files => return Ok(false),
            Mode::Count => {}
            Mode::Content => {
                let mut n = m.line_number();
                for line in m.lines() {
                    self.push(':', n, line);
                    n = n.map(|n| n + 1);
                }
            }
        }
        Ok(self.more())
    }

    fn context(&mut self, _: &Searcher, c: &SinkContext<'_>) -> Result<bool, Self::Error> {
        if self.req.mode == Mode::Content {
            self.push('-', c.line_number(), c.bytes());
        }
        Ok(self.more())
    }

    fn context_break(&mut self, _: &Searcher) -> Result<bool, Self::Error> {
        if self.req.mode == Mode::Content {
            self.lines.push("--".into());
        }
        Ok(true)
    }

    fn binary_data(&mut self, _: &Searcher, _: u64) -> Result<bool, Self::Error> {
        // A NUL byte marks a binary file, as for read_file: not text to show.
        self.binary = true;
        Ok(false)
    }
}

fn searcher(req: &GrepRequest) -> Searcher {
    SearcherBuilder::new()
        .line_terminator(LineTerminator::crlf())
        .binary_detection(BinaryDetection::quit(0))
        .line_number(true)
        .multi_line(req.multiline)
        .before_context(if req.mode == Mode::Content { req.before } else { 0 })
        .after_context(if req.mode == Mode::Content { req.after } else { 0 })
        .build()
}

/// What a regex error means for a model. A syntax error is reported against
/// the pattern as written: grep-regex's own message shows it wrapped in a group.
fn regex_error(pattern: &str, err: &str) -> String {
    let err = match regex_syntax::Parser::new().parse(pattern) {
        Err(syntax) => syntax.to_string(),
        Ok(_) => err.to_string(),
    };
    let mut out = format!("Invalid regex {pattern:?}: {err}\n");
    if err.contains("\\n") || err.contains("line terminator") {
        out.push_str("To match across lines, set multiline: true.");
    } else {
        out.push_str(
            "The pattern is a Rust regular expression (ripgrep syntax): escape the literal characters \
             ( ) [ ] { } . * + ? | ^ $ \\ with a backslash. Look-around and backreferences are not supported.",
        );
    }
    out
}

/// One file's results, `None` when it has none (or is binary or unreadable),
/// `Err` when it is too big to search.
fn search_file(
    searcher: &mut Searcher,
    matcher: &grep_regex::RegexMatcher,
    req: &GrepRequest,
    path: &Path,
    rel: &str,
    max_bytes: u64,
) -> Result<Option<FileHits>, ()> {
    let Ok(file) = std::fs::File::open(path) else { return Ok(None) };
    // A stat of the open file, not a second path lookup: on Windows each
    // costs as much as reading a small file.
    let Ok(meta) = file.metadata() else { return Ok(None) };
    if meta.is_dir() {
        return Ok(None);
    }
    if meta.len() > max_bytes {
        // Named in a note only when it is text: a NUL in its first 8 KB marks
        // a picture, a video or an archive, which grep skips anyway.
        use std::io::Read;
        let mut head = Vec::with_capacity(SNIFF_BYTES);
        let binary = (&file).take(SNIFF_BYTES as u64).read_to_end(&mut head).is_ok() && head.contains(&0);
        return if binary { Ok(None) } else { Err(()) };
    }
    let mut sink = FileSink { req, rel, lines: Vec::new(), matches: 0, binary: false, full: false };
    let failed = searcher.search_file(matcher, &file, &mut sink).is_err();
    Ok(file_hits(sink, failed))
}

/// What a finished search of one file found, `None` for nothing to show.
fn file_hits(sink: FileSink<'_>, failed: bool) -> Option<FileHits> {
    if failed || sink.binary || sink.matches == 0 {
        return None;
    }
    Some(FileHits { rel: sink.rel.to_string(), lines: sink.lines, matches: sink.matches })
}

/// [`search_file`] over a file held in memory. Searching its bytes as a
/// reader is the very path `search_file` takes for a file (no memory map),
/// in line and in multiline mode, so the results are the same.
fn search_bytes(
    searcher: &mut Searcher,
    matcher: &grep_regex::RegexMatcher,
    req: &GrepRequest,
    file: &TreeFile,
    rel: &str,
    max_bytes: u64,
) -> Result<Option<FileHits>, ()> {
    if file.size > max_bytes {
        let head = &file.bytes[..file.bytes.len().min(SNIFF_BYTES)];
        return if head.contains(&0) { Ok(None) } else { Err(()) };
    }
    let mut sink = FileSink { req, rel, lines: Vec::new(), matches: 0, binary: false, full: false };
    let failed = searcher.search_reader(matcher, file.bytes.as_slice(), &mut sink).is_err();
    Ok(file_hits(sink, failed))
}

/// The `grep` tool's answer for `req` under `root` (a folder or a file).
/// `Err` is a call the model must fix: a bad pattern, glob or type.
pub fn grep(root: &str, req: &GrepRequest, deny: &Arc<DenySet>, stop: &Stop) -> Result<String, String> {
    let matcher = grep_matcher(req)?;
    let root_path = Path::new(root);
    let mut hits: Vec<FileHits> = Vec::new();
    let mut too_big: Vec<String> = Vec::new();
    let mut halt = None;
    let overflow = AtomicBool::new(false);
    if std::fs::metadata(root).is_ok_and(|m| m.is_file()) {
        let name = root_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match search_file(&mut searcher(req), &matcher, req, root_path, &name, u64::MAX) {
            Ok(Some(h)) => hits.push(h),
            Ok(None) => {}
            Err(()) => too_big.push(name),
        }
    } else {
        let mut builder = walker(root, deny);
        if let Some(o) = grep_overrides(root_path, req)? {
            builder.overrides(o);
        }
        if let Some(t) = grep_types(req)? {
            builder.types(t);
        }
        let found: Mutex<(Vec<FileHits>, Vec<String>)> = Mutex::new((Vec::new(), Vec::new()));
        let collected = AtomicUsize::new(0);
        halt = walk_parallel(
            &builder,
            stop,
            || searcher(req),
            |searcher, e| {
                // Regular files only: a link is not followed.
                if !e.file_type().is_some_and(|t| t.is_file()) {
                    return true;
                }
                let r = rel(root_path, e.path());
                match search_file(searcher, &matcher, req, e.path(), &r, MAX_FILE_BYTES) {
                    Ok(None) => true,
                    Ok(Some(h)) => {
                        let n = h.lines.len().max(1);
                        found.lock().unwrap_or_else(|e| e.into_inner()).0.push(h);
                        if collected.fetch_add(n, Ordering::Relaxed) + n >= MAX_COLLECT {
                            overflow.store(true, Ordering::Relaxed);
                            return false;
                        }
                        true
                    }
                    Err(()) => {
                        found.lock().unwrap_or_else(|e| e.into_inner()).1.push(r);
                        true
                    }
                }
            },
        );
        (hits, too_big) = found.into_inner().unwrap_or_else(|e| e.into_inner());
    }
    Ok(grep_answer(hits, too_big, overflow.load(Ordering::Relaxed), halt, req))
}

/// The matcher for `req`'s pattern, or what the model must change.
fn grep_matcher(req: &GrepRequest) -> Result<grep_regex::RegexMatcher, String> {
    let mut mb = RegexMatcherBuilder::new();
    // As ripgrep's --crlf: lines end in `\n` or `\r\n`, and `$` matches before
    // either. A NUL can never match: binary detection stops at the first one.
    mb.case_insensitive(req.ignore_case).multi_line(true).crlf(true).ban_byte(Some(0));
    if req.multiline {
        // A match may span lines (`crlf` set a line terminator; this lifts it).
        mb.line_terminator(None).dot_matches_new_line(true);
    }
    mb.build(&req.pattern).map_err(|e| regex_error(&req.pattern, &e.to_string()))
}

/// `req`'s globs, relative to the search root.
fn grep_overrides(root: &Path, req: &GrepRequest) -> Result<Option<ignore::overrides::Override>, String> {
    if req.globs.is_empty() {
        return Ok(None);
    }
    let mut ob = ignore::overrides::OverrideBuilder::new(root);
    for g in &req.globs {
        ob.add(g).map_err(|e| format!("Invalid glob {g:?}: {e}"))?;
    }
    ob.build().map(Some).map_err(|e| e.to_string())
}

/// `req`'s file types, by ripgrep's names.
fn grep_types(req: &GrepRequest) -> Result<Option<ignore::types::Types>, String> {
    if req.types.is_empty() {
        return Ok(None);
    }
    let mut tb = ignore::types::TypesBuilder::new();
    tb.add_defaults();
    for t in &req.types {
        tb.select(t);
    }
    tb.build().map(Some).map_err(|_| {
        format!(
            "Unknown file type in {:?}. Use ripgrep's type names, such as rust, ts, js, py, go, java, c, cpp, cs, kotlin, swift, md, json, yaml, toml, html, css, sh; or use glob instead.",
            req.types.join(",")
        )
    })
}

/// The `grep` tool's text for what a search found.
fn grep_answer(
    mut hits: Vec<FileHits>,
    mut too_big: Vec<String>,
    overflow: bool,
    halt: Option<Halt>,
    req: &GrepRequest,
) -> String {
    sort_paths(&mut hits, |h| h.rel.as_str());
    sort_paths(&mut too_big, |s| s.as_str());

    let (entries, noun): (Vec<String>, &str) = match req.mode {
        Mode::Files => (hits.iter().map(|h| h.rel.clone()).collect(), "files"),
        Mode::Count => (hits.iter().map(|h| format!("{}:{}", h.rel, h.matches)).collect(), "files"),
        Mode::Content => {
            let separate = req.before + req.after > 0;
            let mut lines = Vec::new();
            for h in &hits {
                if separate && !lines.is_empty() {
                    lines.push("--".to_string());
                }
                lines.extend(h.lines.iter().cloned());
            }
            (lines, "lines")
        }
    };
    let mut notes = Vec::new();
    if req.mode == Mode::Count && !hits.is_empty() {
        let total: u64 = hits.iter().map(|h| h.matches).sum();
        notes.push(format!("[{} in {}]", plural(total as usize, "matching line"), plural(hits.len(), "file")));
    }
    if overflow || hits.iter().any(|h| h.lines.len() >= MAX_COLLECT) {
        notes.push(format!(
            "[Stopped after {MAX_COLLECT} matching lines, so these results are incomplete. Narrow the pattern, path, glob or type.]"
        ));
    }
    if let Some(h) = halt {
        notes.push(halt_note(h));
    }
    if !too_big.is_empty() {
        let shown: Vec<&str> = too_big.iter().take(5).map(String::as_str).collect();
        let more = if too_big.len() > 5 { format!(" and {} more", too_big.len() - 5) } else { String::new() };
        notes
            .push(format!("[Not searched, over 1 MB: {}{more}. Give one as the path to search it.]", shown.join(", ")));
    }
    page(entries, req, noun, notes)
}

/// One page of `entries`: `offset` on, at most `head_limit` of them and
/// [`OUTPUT_CAP`] characters, with a note saying how to get the next page.
fn page(entries: Vec<String>, req: &GrepRequest, noun: &str, mut notes: Vec<String>) -> String {
    let total = entries.len();
    if total == 0 {
        return with_notes("(no matches)".into(), &notes);
    }
    let start = req.offset.min(total);
    if start >= total {
        return with_notes(format!("(nothing at offset {}: {total} {noun} in all)", req.offset), &notes);
    }
    let mut end = start;
    let mut chars = 0;
    for e in &entries[start..(start + req.head_limit).min(total)] {
        let len = e.chars().count() + 1;
        if end > start && chars + len > OUTPUT_CAP {
            break;
        }
        chars += len;
        end += 1;
    }
    if end < total || start > 0 {
        let next = if end < total {
            format!(" Next page: offset {end}. Or narrow the search with glob, type or path.")
        } else {
            String::new()
        };
        notes.insert(0, format!("[Showing {noun} {}-{end} of {total}.{next}]", start + 1));
    }
    with_notes(entries[start..end].join("\n"), &notes)
}

// ---------------------------------------------------------------------------
// A tree held in memory: a sandbox chat's copy, sent out of its container
// (#4783). The walk below keeps and skips exactly what [`walker`] does on a
// disk, using the `ignore` crate's own matchers in its order: the globs
// first, then `.ignore` and `.gitignore` from the entry's folder up to the
// top of the tree, then git's global excludes, then the file types; and
// [`keep`]'s skips. The search and the answer are the same functions.

/// One file of a tree held in memory.
#[derive(Clone, Debug, Default)]
pub struct TreeFile {
    /// Relative to the top of the tree, with `/`.
    pub path: String,
    /// Its size where it lives.
    pub size: u64,
    /// All of its bytes, or the first [`SNIFF_BYTES`] when it is over
    /// [`MAX_FILE_BYTES`] and not the search root.
    pub bytes: Vec<u8>,
    /// A symbolic link: listed by `glob`, never searched.
    pub link: bool,
}

/// Where the tree's paths are put for the matchers, which only compare paths.
const TREE_TOP: &str = "/workspace";

fn tree_join(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") }
}

fn tree_parent(path: &str) -> Option<&str> {
    if path.is_empty() { None } else { Some(path.rfind('/').map_or("", |i| &path[..i])) }
}

/// The path the matchers see for `path`, built as the walker builds its own.
fn tree_path(path: &str) -> std::path::PathBuf {
    let mut p = std::path::PathBuf::from(TREE_TOP);
    for part in path.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

/// An ignore file's rules, read as `GitignoreBuilder::add` reads a file: line
/// by line, a BOM off the first, a line that is not UTF-8 left out.
fn tree_ignore_file(dir: &str, file: Option<&TreeFile>) -> ignore::gitignore::Gitignore {
    let Some(file) = file.filter(|f| !f.link) else { return ignore::gitignore::Gitignore::empty() };
    let mut b = ignore::gitignore::GitignoreBuilder::new(tree_path(dir));
    let from = tree_path(&file.path);
    let mut lines: Vec<&[u8]> = file.bytes.split(|&c| c == b'\n').collect();
    if file.bytes.ends_with(b"\n") {
        lines.pop();
    }
    for (i, line) in lines.into_iter().enumerate() {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let Ok(line) = std::str::from_utf8(line) else { continue };
        let line = if i == 0 { line.trim_start_matches('\u{feff}') } else { line };
        let _ = b.add_line(Some(from.clone()), line);
    }
    b.build().unwrap_or_else(|_| ignore::gitignore::Gitignore::empty())
}

type Rules = (ignore::gitignore::Gitignore, ignore::gitignore::Gitignore);

struct MemTree<'a> {
    files: std::collections::HashMap<&'a str, &'a TreeFile>,
    /// Each folder's subfolders (sorted) and files; the top is "".
    dirs: std::collections::HashMap<&'a str, (std::collections::BTreeSet<&'a str>, Vec<&'a TreeFile>)>,
    /// Each folder's `.ignore` and `.gitignore` rules, read when first needed.
    rules: std::collections::HashMap<String, std::rc::Rc<Rules>>,
    global: ignore::gitignore::Gitignore,
}

impl<'a> MemTree<'a> {
    fn new(files: &'a [TreeFile]) -> Self {
        let mut tree = MemTree {
            files: std::collections::HashMap::new(),
            dirs: std::collections::HashMap::new(),
            rules: std::collections::HashMap::new(),
            // As `git_global(true)` builds it.
            global: ignore::gitignore::Gitignore::global().0,
        };
        for f in files {
            let p = f.path.as_str();
            let mut parent = "";
            for (i, _) in p.match_indices('/') {
                let dir = &p[..i];
                let name = if parent.is_empty() { dir } else { &dir[parent.len() + 1..] };
                tree.dirs.entry(parent).or_default().0.insert(name);
                parent = dir;
            }
            tree.dirs.entry(parent).or_default().1.push(f);
            tree.files.insert(p, f);
        }
        tree
    }

    fn exists(&self, path: &str) -> bool {
        self.files.contains_key(path) || self.dirs.contains_key(path)
    }

    /// The search root as a file, as `metadata(root).is_file()` sees it.
    fn file_root(&self, root: &str) -> Option<&'a TreeFile> {
        self.files.get(root).copied().filter(|f| !f.link)
    }

    fn rules(&mut self, dir: &str) -> std::rc::Rc<Rules> {
        if let Some(r) = self.rules.get(dir) {
            return r.clone();
        }
        let read = |name: &str| tree_ignore_file(dir, self.files.get(tree_join(dir, name).as_str()).copied());
        let r = std::rc::Rc::new((read(".ignore"), read(".gitignore")));
        self.rules.insert(dir.to_string(), r.clone());
        r
    }

    /// `Ignore::matched` for the options [`walker`] sets: whether the walk
    /// leaves out `path` (in folder `dir`).
    fn skipped(
        &mut self,
        path: &str,
        dir: &str,
        is_dir: bool,
        globs: Option<&ignore::overrides::Override>,
        types: Option<&ignore::types::Types>,
    ) -> bool {
        let p = tree_path(path);
        if let Some(globs) = globs {
            let m = globs.matched(&p, is_dir);
            if !m.is_none() {
                return m.is_ignore();
            }
        }
        let (mut by_ignore, mut by_git) = (ignore::Match::None, ignore::Match::None);
        let mut at = Some(dir.to_string());
        while let Some(d) = at {
            let rules = self.rules(&d);
            if by_ignore.is_none() {
                by_ignore = rules.0.matched(&p, is_dir).map(|_| ());
            }
            if by_git.is_none() {
                by_git = rules.1.matched(&p, is_dir).map(|_| ());
            }
            at = tree_parent(&d).map(str::to_string);
        }
        if by_ignore.or(by_git).or(self.global.matched(&p, is_dir).map(|_| ())).is_ignore() {
            return true;
        }
        types.is_some_and(|t| t.matched(&p, is_dir).is_ignore())
    }

    /// Walk from `root` (a folder), giving each file the walk keeps to `visit`
    /// with its path relative to `root`. `visit` returns false to end the
    /// walk. The reason, when the cancel or the budget ended it.
    fn walk(
        &mut self,
        root: &str,
        globs: Option<&ignore::overrides::Override>,
        types: Option<&ignore::types::Types>,
        stop: &Stop,
        mut visit: impl FnMut(&str, &'a TreeFile) -> bool,
    ) -> Option<Halt> {
        let rel = |p: &'a str| if root.is_empty() { p } else { &p[root.len() + 1..] };
        let mut stack = vec![root.to_string()];
        while let Some(dir) = stack.pop() {
            let Some((subdirs, files)) = self.dirs.get(dir.as_str()).cloned() else { continue };
            for name in subdirs {
                if let Some(h) = stop.halt() {
                    return Some(h);
                }
                let p = tree_join(&dir, name);
                // `keep`: the skip list, another repository or worktree, a tagged cache.
                let kept = !SKIP.contains(&name)
                    && !self.exists(&tree_join(&p, ".git"))
                    && !self.exists(&tree_join(&p, "CACHEDIR.TAG"));
                if kept && !self.skipped(&p, &dir, true, globs, types) {
                    stack.push(p);
                }
            }
            for f in files {
                if let Some(h) = stop.halt() {
                    return Some(h);
                }
                if !self.skipped(&f.path, &dir, false, globs, types) && !visit(rel(&f.path), f) {
                    return None;
                }
            }
        }
        None
    }
}

/// [`grep`] over a tree held in memory, from `root` (a path in it, "" for
/// its top): the same matches, notes and pages a search of the same tree on
/// a disk gives.
pub fn grep_tree(files: &[TreeFile], root: &str, req: &GrepRequest, stop: &Stop) -> Result<String, String> {
    let matcher = grep_matcher(req)?;
    let mut tree = MemTree::new(files);
    let (mut hits, mut too_big, mut halt, mut overflow) = (Vec::new(), Vec::new(), None, false);
    if let Some(f) = tree.file_root(root) {
        let name = root.rsplit('/').next().unwrap_or(root);
        match search_bytes(&mut searcher(req), &matcher, req, f, name, u64::MAX) {
            Ok(Some(h)) => hits.push(h),
            Ok(None) => {}
            Err(()) => too_big.push(name.to_string()),
        }
    } else {
        let top = tree_path(root);
        let (globs, types) = (grep_overrides(&top, req)?, grep_types(req)?);
        let mut s = searcher(req);
        let mut collected = 0;
        halt = tree.walk(root, globs.as_ref(), types.as_ref(), stop, |rel, f| {
            if f.link {
                return true;
            }
            match search_bytes(&mut s, &matcher, req, f, rel, MAX_FILE_BYTES) {
                Ok(None) => true,
                Ok(Some(h)) => {
                    collected += h.lines.len().max(1);
                    hits.push(h);
                    overflow = collected >= MAX_COLLECT;
                    !overflow
                }
                Err(()) => {
                    too_big.push(rel.to_string());
                    true
                }
            }
        });
    }
    Ok(grep_answer(hits, too_big, overflow, halt, req))
}

/// [`glob_files`] over a tree held in memory, from `root` ("" for its top).
pub fn glob_tree(
    files: &[TreeFile],
    root: &str,
    pattern: Option<&Value>,
    limit: usize,
    stop: &Stop,
) -> Result<String, String> {
    let re = glob_regex(pattern)?;
    let mut tree = MemTree::new(files);
    if tree.file_root(root).is_some() {
        let hit = re.find(&[]).is_some() && limit > 0;
        return Ok(if hit { String::new() } else { "(no matches)".into() });
    }
    let (mut found, mut overflow) = (Vec::new(), false);
    let halt = tree.walk(root, None, None, stop, |rel, _| {
        if re.find(&rel.encode_utf16().collect::<Vec<_>>()).is_some() {
            found.push(rel.to_string());
            overflow = found.len() >= MAX_COLLECT;
        }
        !overflow
    });
    Ok(glob_answer(found, overflow, halt, limit))
}

#[cfg(test)]
mod tree_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn glob_matches(glob: &str, path: &str) -> bool {
        let re = glob_regex(Some(&json!(glob))).unwrap();
        re.find(&path.encode_utf16().collect::<Vec<_>>()).is_some()
    }

    #[test]
    fn globs_like_glob_to_regexp() {
        assert!(glob_matches("**/*.ts", "a/b/c.ts"));
        assert!(glob_matches("**/*.ts", "c.ts"));
        assert!(!glob_matches("*.ts", "a/c.ts"));
        assert!(glob_matches("src/**", "src/a/b"));
        assert!(glob_matches("?.md", "a.md"));
        assert!(glob_matches("file(1).txt", "file(1).txt"));
        assert!(!glob_matches("[ab].txt", "a.txt"));
        assert!(glob_matches("[ab].txt", "[ab].txt"));
        // A `?` is one UTF-16 unit, so an emoji needs two.
        assert!(!glob_matches("?.txt", "😀.txt"));
        assert!(glob_matches("??.txt", "😀.txt"));
        assert!(glob_regex(None).is_err());
        assert!(glob_regex(Some(&json!(5))).is_ok());
    }

    #[test]
    fn reads_input_leniently() {
        let r = parse_grep(&json!({ "pattern": "x" })).unwrap();
        assert_eq!(r.mode, Mode::Files);
        assert!(!r.ignore_case && r.line_numbers && !r.multiline);
        assert_eq!((r.before, r.after, r.head_limit, r.offset), (0, 0, DEFAULT_HEAD_LIMIT, 0));

        let r = parse_grep(&json!({
            "pattern": "x", "output_mode": "content", "-i": "true", "-n": false, "-C": "2", "-A": 5,
            "glob": "*.{ts,tsx} !**/test/**", "type": "rust,py", "head_limit": "20", "offset": 40,
        }))
        .unwrap();
        assert_eq!(r.mode, Mode::Content);
        assert!(r.ignore_case && !r.line_numbers);
        assert_eq!((r.before, r.after, r.head_limit, r.offset), (2, 5, 20, 40));
        assert_eq!(r.globs, ["*.{ts,tsx}", "!**/test/**"]);
        assert_eq!(r.types, ["rust", "py"]);

        // Other agents' names: Qwen Code's `include`, a `limit`.
        let r = parse_grep(&json!({ "pattern": "x", "include": ["*.md"], "limit": 30 })).unwrap();
        assert_eq!((r.globs.as_slice(), r.head_limit), (&["*.md".to_string()][..], 30));
        assert_eq!(parse_grep(&json!({ "pattern": "x", "head_limit": 99_999 })).unwrap().head_limit, MAX_HEAD_LIMIT);

        assert!(parse_grep(&json!({})).unwrap_err().contains("needs a pattern"));
        assert!(parse_grep(&json!({ "pattern": "x", "output_mode": "everything" })).is_err());
        assert!(parse_grep(&json!({ "pattern": "x", "-A": -1 })).is_err());
    }

    #[test]
    fn pages_say_how_to_get_the_next_page() {
        let req =
            |offset, head_limit| GrepRequest { offset, head_limit, ..parse_grep(&json!({ "pattern": "x" })).unwrap() };
        let entries = |n: usize| (0..n).map(|i| format!("f{i}")).collect::<Vec<_>>();
        assert_eq!(page(entries(3), &req(0, 10), "files", vec![]), "f0\nf1\nf2");
        assert_eq!(
            page(entries(5), &req(0, 2), "files", vec![]),
            "f0\nf1\n\n[Showing files 1-2 of 5. Next page: offset 2. Or narrow the search with glob, type or path.]"
        );
        assert_eq!(page(entries(5), &req(4, 2), "files", vec![]), "f4\n\n[Showing files 5-5 of 5.]");
        assert_eq!(page(entries(5), &req(9, 2), "files", vec![]), "(nothing at offset 9: 5 files in all)");
        assert_eq!(page(vec![], &req(0, 2), "files", vec![]), "(no matches)");
        // The character cap cuts a page short, and the note says where to go on.
        let long = vec!["x".repeat(OUTPUT_CAP - 10), "y".repeat(100), "z".into()];
        let out = page(long, &req(0, 10), "lines", vec![]);
        assert!(
            out.ends_with(
                "[Showing lines 1-1 of 3. Next page: offset 1. Or narrow the search with glob, type or path.]"
            )
        );
    }

    #[test]
    fn a_spent_budget_or_a_cancel_stops_the_walk() {
        let stop = Stop::new(Cancel::new(), Duration::ZERO);
        assert_eq!(stop.halt(), Some(Halt::OutOfTime(Duration::ZERO)));
        let cancel = Cancel::new();
        let stop = Stop::new(cancel.clone(), SEARCH_BUDGET);
        assert_eq!(stop.halt(), None);
        cancel.cancel();
        assert_eq!(stop.halt(), Some(Halt::Cancelled));
    }

    #[test]
    fn a_spent_budget_answers_with_a_note() {
        let dir = std::env::temp_dir().join(format!("nekko-grep-budget-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("a")).unwrap();
        std::fs::write(dir.join("a").join("x.txt"), "needle").unwrap();
        let root = dir.to_string_lossy().into_owned();
        let deny = Arc::new(DenySet::new());
        let spent = Stop::new(Cancel::new(), Duration::ZERO);
        let req = parse_grep(&json!({ "pattern": "needle" })).unwrap();
        let out = grep(&root, &req, &deny, &spent).unwrap();
        assert!(out.contains("[Stopped after 0s, so these results are incomplete."), "{out}");
        let out = glob_files(&root, Some(&json!("**")), 10, &deny, &spent).unwrap();
        assert!(out.contains("[Stopped after 0s"), "{out}");
        let fresh = Stop::new(Cancel::new(), SEARCH_BUDGET);
        assert_eq!(grep(&root, &req, &deny, &fresh).unwrap(), "a/x.txt");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sorts_folder_by_folder() {
        let mut v = vec!["b.txt", "a/z.txt", "a.txt", "a/b/c.txt", "A.txt"];
        sort_paths(&mut v, |s| s);
        assert_eq!(v, ["A.txt", "a/b/c.txt", "a/z.txt", "a.txt", "b.txt"]);
    }
}
