//! The read-only allowlist behind guardrails mode (decision 0010).
//!
//! Guardrails mode auto-runs a shell command only when every command in it is
//! a known read-only one. The command is split into simple commands on `|`,
//! `&&`, `||`, `;`, `&` and newlines, and each is read as words after quote
//! removal. Anything the split cannot read with certainty (command
//! substitution, variables, redirection to a file, subshells, heredocs, escape
//! tricks, comments, an unterminated quote) is refused here, and the caller asks.
//! The commands that have options which write or run something are read
//! against a list of their harmless options: an unknown one asks.
//!
//! This is deliberately a small, strict lexer, not a shell: when it is unsure
//! it says so, and the answer is to ask the user.

/// Which shell grammar a command is read in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dialect {
    /// `/bin/sh`, bash, zsh.
    Posix,
    /// `cmd.exe`.
    Cmd,
    /// Windows PowerShell and `pwsh`.
    PowerShell,
}

impl Dialect {
    /// The shell the `bash` tool runs commands in on this machine: `cmd.exe`
    /// on Windows (as Node's `exec` did), `/bin/sh` elsewhere.
    pub fn host() -> Self {
        if cfg!(windows) { Dialect::Cmd } else { Dialect::Posix }
    }
}

/// Why a command cannot be checked word by word: a label for the approval
/// prompt, and the text that caused it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Unreadable {
    pub label: &'static str,
    pub evidence: String,
}

pub(crate) const EXPANSION: &str = "Command substitution or shell expansion";
pub(crate) const OUTPUT_REDIRECT: &str = "Output redirection to a file";
pub(crate) const INPUT_REDIRECT: &str = "Input redirection, heredoc or process substitution";
pub(crate) const GROUPING: &str = "Subshell or command group";
pub(crate) const UNTERMINATED: &str = "Unterminated quote";
pub(crate) const ESCAPE: &str = "Shell escape character";
pub(crate) const CONTROL: &str = "Control character in the command";
pub(crate) const COMMENT: &str = "Comment in the command";
pub(crate) const CALL_OPERATOR: &str = "PowerShell call operator";

fn unreadable(label: &'static str, evidence: impl Into<String>) -> Unreadable {
    Unreadable { label, evidence: evidence.into() }
}

/// One simple command: its words after quote removal, and the operator that
/// ended it (empty for the last).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Segment {
    pub words: Vec<String>,
    pub sep: &'static str,
    /// Where each word ends in the command, in chars (just past its last
    /// char or closing quote), so a word can be followed by an insertion.
    pub ends: Vec<usize>,
    /// What each word may become after the lexer read it.
    pub marks: Vec<Marks>,
}

/// How a word can reach the command as something other than what was read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Marks {
    /// It has an unquoted `*`, `?` or `[`, so it can become several words.
    pub glob: bool,
    /// The glob comes first or follows a `-`, so a file name can become an option.
    pub option_glob: bool,
    /// It has an unquoted `{a,b}` or `{a..b}`, which the shell writes out as words.
    pub braces: bool,
    /// Windows: the shell and the program may disagree on where it ends.
    pub odd_quotes: bool,
}

impl Segment {
    /// The words joined by single spaces: what user allow rules are matched against.
    pub fn text(&self) -> String {
        self.words.join(" ")
    }
}

/// The command as the shell would see it after quote removal, segments
/// joined by their operators. Rules are matched against this as well as the
/// raw text, so `cat .e''nv` is caught by a rule that looks for `.env`.
pub(crate) fn render(segments: &[Segment]) -> String {
    let mut out = String::new();
    for s in segments {
        out.push_str(&s.text());
        if !s.sep.is_empty() {
            out.push(' ');
            out.push_str(s.sep);
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

struct Lexer {
    chars: Vec<char>,
    i: usize,
    d: Dialect,
    segments: Vec<Segment>,
    words: Vec<String>,
    ends: Vec<usize>,
    word: String,
    /// The current word exists (a quoted empty string is still a word).
    in_word: bool,
    /// Part of the current word was quoted or escaped.
    quoted: bool,
    marks: Vec<Marks>,
    /// The current word's marks, and whether it has an unquoted `{` so far.
    mark: Marks,
    open_brace: bool,
}

impl Lexer {
    fn peek(&self, k: usize) -> Option<char> {
        self.chars.get(self.i + k).copied()
    }

    fn end_word(&mut self) {
        if self.in_word {
            // Windows PowerShell hands a program its arguments as one line, without escaping these.
            if self.d == Dialect::PowerShell && (self.word.contains('"') || (self.quoted && self.word.ends_with('\\')))
            {
                self.mark.odd_quotes = true;
            }
            // Some Windows builds of Unix tools drop `'` and read `@file` for more arguments.
            if self.d != Dialect::Posix
                && (self.word.starts_with('@')
                    || (self.word.contains('\'') && self.word.trim_start_matches('\'').starts_with('-')))
            {
                self.mark.odd_quotes = true;
            }
            self.words.push(std::mem::take(&mut self.word));
            self.ends.push(self.i);
            self.marks.push(self.mark);
        }
        self.in_word = false;
        self.quoted = false;
        self.mark = Marks::default();
        self.open_brace = false;
    }

    fn end_segment(&mut self, sep: &'static str) {
        self.end_word();
        if !self.words.is_empty() {
            let ends = std::mem::take(&mut self.ends);
            let marks = std::mem::take(&mut self.marks);
            self.segments.push(Segment { words: std::mem::take(&mut self.words), sep, ends, marks });
        } else if let Some(last) = self.segments.last_mut() {
            // `a ;; b`, `a |\n b`: keep the first operator.
            if last.sep.is_empty() {
                last.sep = sep;
            }
        }
    }

    fn push(&mut self, c: char) {
        self.word.push(c);
        self.in_word = true;
    }

    /// Note what an unquoted `c` can turn the current word into.
    fn mark_unquoted(&mut self, c: char) {
        match c {
            '*' | '?' | '[' => {
                self.mark.glob = true;
                self.mark.option_glob |= self.word.is_empty() || self.word.starts_with('-');
            }
            '{' if self.d == Dialect::Posix => self.open_brace = true,
            ',' if self.open_brace => self.mark.braces = true,
            '.' if self.open_brace && self.peek(1) == Some('.') => self.mark.braces = true,
            // An array: each part reaches a program as an argument of its own.
            ',' if self.d == Dialect::PowerShell => self.mark.odd_quotes = true,
            _ => {}
        }
    }

    /// Programs on Windows read `\"` (and `""` in a quoted part) as a quote
    /// character, where `cmd` sees the end of the quoted part.
    fn mark_cmd_quote(&mut self, at: usize, closing: bool) {
        if self.d == Dialect::Cmd
            && ((at > 0 && self.chars[at - 1] == '\\') || (closing && self.chars.get(at + 1) == Some(&'"')))
        {
            self.mark.odd_quotes = true;
        }
    }

    /// A `$`, backtick or `%` that would expand to something the lexer cannot see.
    fn check_expansion(&self, c: char) -> Result<(), Unreadable> {
        // PowerShell also takes typographic quotes as quotes.
        if self.d == Dialect::PowerShell && matches!(c, '\u{2018}'..='\u{201E}') {
            return Err(unreadable(ESCAPE, c.to_string()));
        }
        let expands = match self.d {
            Dialect::Posix | Dialect::PowerShell => c == '$' || c == '`',
            Dialect::Cmd => c == '%' || c == '!',
        };
        if expands { Err(unreadable(EXPANSION, c.to_string())) } else { Ok(()) }
    }

    fn single_quoted(&mut self) -> Result<(), Unreadable> {
        let start = self.i;
        self.i += 1;
        self.in_word = true;
        self.quoted = true;
        loop {
            let Some(c) = self.peek(0) else {
                return Err(unreadable(UNTERMINATED, self.chars[start..].iter().collect::<String>()));
            };
            self.i += 1;
            if c == '\'' {
                // PowerShell writes a quote inside single quotes as two.
                if self.d == Dialect::PowerShell && self.peek(0) == Some('\'') {
                    self.i += 1;
                    self.word.push('\'');
                    continue;
                }
                return Ok(());
            }
            if self.d == Dialect::PowerShell && matches!(c, '\u{2018}'..='\u{201E}') {
                return Err(unreadable(ESCAPE, c.to_string()));
            }
            self.word.push(c);
        }
    }

    fn double_quoted(&mut self) -> Result<(), Unreadable> {
        let start = self.i;
        self.mark_cmd_quote(start, false);
        self.i += 1;
        self.in_word = true;
        self.quoted = true;
        loop {
            let Some(c) = self.peek(0) else {
                return Err(unreadable(UNTERMINATED, self.chars[start..].iter().collect::<String>()));
            };
            self.i += 1;
            if c == '"' {
                self.mark_cmd_quote(self.i - 1, true);
                if self.d == Dialect::PowerShell && self.peek(0) == Some('"') {
                    self.i += 1;
                    self.word.push('"');
                    continue;
                }
                return Ok(());
            }
            self.check_expansion(c)?;
            if c.is_control() && c != '\n' && c != '\t' && c != '\r' {
                return Err(unreadable(CONTROL, format!("{c:?}")));
            }
            if c == '\\' && self.d == Dialect::Posix {
                match self.peek(0) {
                    Some('\n') => {
                        self.i += 1;
                        continue;
                    }
                    Some(n @ ('$' | '`' | '"' | '\\')) => {
                        self.i += 1;
                        self.word.push(n);
                        continue;
                    }
                    _ => {}
                }
            }
            self.word.push(c);
        }
    }

    /// `>` and what follows it. Only redirections that cannot write a file
    /// pass: duplicating a descriptor (`2>&1`) or discarding to the null
    /// device (`>/dev/null`, `2>nul`, `> $null`).
    fn redirect(&mut self, both: bool) -> Result<(), Unreadable> {
        let start = self.i;
        // A word of digits right before `>` is its descriptor, not an argument.
        if self.in_word && !self.quoted && !self.word.is_empty() && self.word.chars().all(|c| c.is_ascii_digit()) {
            self.word.clear();
            self.in_word = false;
        } else {
            self.end_word();
        }
        self.i += 1; // `>`
        if self.peek(0) == Some('>') {
            self.i += 1; // `>>`
        }
        let snippet = |l: &Self| l.chars[start..l.i.min(l.chars.len())].iter().collect::<String>();
        if self.peek(0) == Some('|') {
            self.i += 1;
            return Err(unreadable(OUTPUT_REDIRECT, snippet(self)));
        }
        if !both && self.peek(0) == Some('&') {
            self.i += 1;
            let digits = self.i;
            while self.peek(0).is_some_and(|c| c.is_ascii_digit()) {
                self.i += 1;
            }
            if self.i == digits || !self.at_word_end() {
                // `>&file` sends both streams to a file in bash.
                return Err(unreadable(OUTPUT_REDIRECT, snippet(self)));
            }
            return Ok(());
        }
        while matches!(self.peek(0), Some(' ' | '\t')) {
            self.i += 1;
        }
        let target_start = self.i;
        while !self.at_word_end() {
            self.i += 1;
        }
        let target: String = self.chars[target_start..self.i].iter().collect();
        let null = match self.d {
            Dialect::Posix => target == "/dev/null",
            Dialect::Cmd => target.eq_ignore_ascii_case("nul"),
            Dialect::PowerShell => target.eq_ignore_ascii_case("$null"),
        };
        if null { Ok(()) } else { Err(unreadable(OUTPUT_REDIRECT, snippet(self))) }
    }

    /// The next character ends a word: end of input, blank, or an operator.
    fn at_word_end(&self) -> bool {
        match self.peek(0) {
            None => true,
            Some(c) => matches!(c, ' ' | '\t' | '\n' | '\r' | ';' | '|' | '&' | '<' | '>' | '(' | ')'),
        }
    }

    fn run(mut self) -> Result<Vec<Segment>, Unreadable> {
        while let Some(c) = self.peek(0) {
            match c {
                ' ' | '\t' => {
                    self.end_word();
                    self.i += 1;
                }
                // A POSIX shell reads a carriage return as part of a word.
                '\r' if self.d == Dialect::Posix => return Err(unreadable(CONTROL, format!("{c:?}"))),
                '\n' | '\r' => {
                    self.end_segment("\n");
                    self.i += 1;
                }
                ';' => {
                    self.end_segment(";");
                    self.i += 1;
                }
                '|' => {
                    self.i += 1;
                    if self.peek(0) == Some('|') {
                        self.i += 1;
                        self.end_segment("||");
                    } else {
                        if self.d == Dialect::Posix && self.peek(0) == Some('&') {
                            self.i += 1; // `|&`: stderr too
                        }
                        self.end_segment("|");
                    }
                }
                '&' => {
                    if self.peek(1) == Some('&') {
                        self.i += 2;
                        self.end_segment("&&");
                    } else if self.d == Dialect::Posix && self.peek(1) == Some('>') {
                        // `&>file`: both streams.
                        self.end_word();
                        self.i += 1;
                        self.redirect(true)?;
                        // A plain sh ends the command at the `&`: a word after the file starts another.
                        while matches!(self.peek(0), Some(' ' | '\t')) {
                            self.i += 1;
                        }
                        if !matches!(self.peek(0), None | Some('\n' | ';' | '|' | '&')) {
                            return Err(unreadable(OUTPUT_REDIRECT, "&>"));
                        }
                    } else if self.d == Dialect::PowerShell {
                        return Err(unreadable(CALL_OPERATOR, "&"));
                    } else {
                        // Background (sh) or a plain separator (cmd).
                        self.i += 1;
                        self.end_segment("&");
                    }
                }
                '>' => self.redirect(false)?,
                '<' => return Err(unreadable(INPUT_REDIRECT, "<")),
                '(' | ')' => return Err(unreadable(GROUPING, c.to_string())),
                '{' | '}' | '@' if self.d == Dialect::PowerShell => return Err(unreadable(GROUPING, c.to_string())),
                // A quote in a comment is not a quote, so what follows would be misread.
                '#' if self.d != Dialect::Cmd && !self.in_word => return Err(unreadable(COMMENT, "#")),
                '^' if self.d == Dialect::Cmd => return Err(unreadable(ESCAPE, "^")),
                '\'' if self.d != Dialect::Cmd => self.single_quoted()?,
                '"' => self.double_quoted()?,
                '\\' if self.d == Dialect::Posix => match self.peek(1) {
                    None => return Err(unreadable(ESCAPE, "\\")),
                    Some('\n') => self.i += 2,
                    Some(n) => {
                        if n.is_control() && n != '\t' {
                            return Err(unreadable(CONTROL, format!("{n:?}")));
                        }
                        self.i += 2;
                        self.quoted = true;
                        self.push(n);
                    }
                },
                c if c.is_control() => return Err(unreadable(CONTROL, format!("{c:?}"))),
                c => {
                    self.check_expansion(c)?;
                    self.mark_unquoted(c);
                    self.i += 1;
                    self.push(c);
                }
            }
        }
        self.end_segment("");
        Ok(self.segments)
    }
}

/// Split a command into simple commands, or say why it cannot be read.
pub(crate) fn split(command: &str, d: Dialect) -> Result<Vec<Segment>, Unreadable> {
    Lexer {
        chars: command.chars().collect(),
        i: 0,
        d,
        segments: Vec::new(),
        words: Vec::new(),
        ends: Vec::new(),
        word: String::new(),
        in_word: false,
        quoted: false,
        marks: Vec::new(),
        mark: Marks::default(),
        open_brace: false,
    }
    .run()
}

/// A short flag cluster (`-abc`, not `--long`) that contains `flag`.
pub(crate) fn has_short(args: &[String], flag: char) -> bool {
    args.iter().any(|a| a.len() > 1 && a.starts_with('-') && !a.starts_with("--") && a[1..].contains(flag))
}

/// A long option, or an abbreviation of it at least `min` characters long
/// (getopt and git both accept unambiguous abbreviations).
pub(crate) fn has_long(args: &[String], full: &str, min: usize) -> bool {
    args.iter().any(|a| {
        let name = a.split('=').next().unwrap_or_default();
        name.starts_with(full) || (name.len() >= min && full.starts_with(name))
    })
}

/// The index in `args` (the words after `git`) of the subcommand, when only
/// the global options a read-only command may carry come before it. `-c`,
/// `--exec-path`, `--git-dir` and the rest can point git at commands or
/// configuration of the caller's choosing.
pub(crate) fn git_subcommand(args: &[String]) -> Option<usize> {
    let mut i = 0;
    while let Some(a) = args.get(i).filter(|a| a.starts_with('-')) {
        match a.as_str() {
            "--no-pager" | "-P" => i += 1,
            "-C" if args.get(i + 1).is_some() => i += 2,
            _ => return None,
        }
    }
    args.get(i).map(|_| i)
}

/// A long option's name: `--name=value` without the dashes and the value.
fn long_name(a: &str) -> &str {
    a.trim_start_matches("--").split('=').next().unwrap_or_default()
}

/// Whether every option in `args` is a known harmless one: `flags` and
/// `valued` are short options (a valued one takes the rest of its cluster),
/// `long` the long ones, by full name. Every word starting with `-` counts as an
/// option, even after `--`: the command may have read that `--` as a value.
fn only_options(args: &[String], flags: &str, valued: &str, long: &[&str]) -> bool {
    args.iter().filter(|a| a.len() > 1 && a.starts_with('-')).all(|a| {
        if a.starts_with("--") {
            return a == "--" || long.contains(&long_name(a));
        }
        a[1..].chars().take_while(|c| !valued.contains(*c)).all(|c| flags.contains(c))
    })
}

/// The long options of the read-only git subcommands that run unasked.
#[rustfmt::skip]
const GIT_READ_OPTIONS: &[&str] = &[
    "abbrev", "abbrev-commit", "abbrev-ref", "absolute-git-dir", "after", "ahead-behind", "all", "all-match",
    "always", "anchored", "ancestry-path", "author", "author-date-order", "before", "binary", "boundary", "branch",
    "branches", "cached", "candidates", "cc", "check", "cherry", "cherry-mark", "cherry-pick", "children", "color",
    "color-moved", "color-moved-ws", "color-words", "column", "combined-all-paths", "committer", "compact-summary",
    "contains", "count", "date", "date-order", "decorate", "decorate-refs", "decorate-refs-exclude", "deleted",
    "diff-algorithm", "diff-filter", "diff-merges", "directory", "dirstat", "dirty", "dst-prefix", "eol",
    "error-unmatch", "exact-match", "exclude", "exclude-standard", "exit-code", "extended-regexp", "find-copies",
    "find-copies-harder", "find-renames", "first-parent", "fixed-strings", "follow", "format", "full-history",
    "full-index", "full-name", "function-context", "git-common-dir", "git-dir", "glob", "graph", "grep", "histogram",
    "ignore-all-space", "ignore-blank-lines", "ignore-cr-at-eol", "ignore-space-at-eol", "ignore-space-change",
    "ignore-submodules", "ignored", "incremental", "indent-heuristic", "inter-hunk-context", "invert-grep",
    "is-bare-repository", "is-inside-git-dir", "is-inside-work-tree", "is-shallow-repository", "left-only",
    "left-right", "line-porcelain", "long", "match", "max-count", "max-parents", "merge-base", "merges", "min-parents",
    "minimal", "modified", "name-only", "name-status", "no-abbrev", "no-abbrev-commit", "no-ahead-behind", "no-color",
    "no-color-moved", "no-column", "no-decorate", "no-ext-diff", "no-index", "no-merges", "no-notes", "no-patch",
    "no-prefix", "no-relative", "no-renames", "no-textconv", "no-walk", "not", "notes", "null", "numstat", "oneline",
    "others", "parents", "patch", "patch-with-stat", "path-format", "patience", "perl-regexp", "pickaxe-all",
    "pickaxe-regex", "porcelain", "pretty", "quiet", "raw", "regexp-ignore-case", "relative", "relative-date",
    "remotes", "renames", "reverse", "right-only", "root", "short", "shortstat", "show-cdup", "show-current",
    "show-email", "show-name", "show-number", "show-prefix", "show-stash", "show-superproject-working-tree",
    "show-toplevel", "simplify-by-decoration", "simplify-merges", "since", "skip", "source", "src-prefix", "stage",
    "staged", "stat", "stat-count", "stat-name-width", "stat-width", "submodule", "summary", "symbolic",
    "symbolic-full-name", "tags", "text", "topo-order", "unified", "unmerged", "until", "untracked-files", "verbose",
    "verify", "walk-reflogs", "word-diff", "word-diff-regex", "ws-error-highlight",
];

#[rustfmt::skip]
const RG_OPTIONS: &[&str] = &[
    "after-context", "before-context", "binary", "block-buffered", "byte-offset", "case-sensitive", "color", "colors",
    "column", "context", "context-separator", "count", "count-matches", "crlf", "encoding", "engine",
    "field-context-separator", "field-match-separator", "file", "files", "files-with-matches", "files-without-match",
    "fixed-strings", "follow", "glob", "glob-case-insensitive", "heading", "help", "hidden", "iglob", "ignore-case",
    "ignore-file", "include-zero", "invert-match", "json", "line-buffered", "line-number", "line-regexp",
    "max-columns", "max-columns-preview", "max-count", "max-depth", "max-filesize", "multiline", "multiline-dotall",
    "no-column", "no-config", "no-filename", "no-heading", "no-hidden", "no-ignore", "no-ignore-dot",
    "no-ignore-exclude", "no-ignore-files", "no-ignore-global", "no-ignore-parent", "no-ignore-vcs",
    "no-line-number", "no-messages", "no-mmap", "no-require-git", "null", "null-data", "one-file-system",
    "only-matching", "passthru", "path-separator", "pcre2", "pretty", "quiet", "regexp", "replace", "smart-case",
    "sort", "sortr", "stats", "stop-on-nonmatch", "text", "threads", "trim", "type", "type-list", "type-not",
    "unrestricted", "version", "vimgrep", "with-filename", "word-regexp",
];

#[rustfmt::skip]
const SORT_OPTIONS: &[&str] = &[
    "batch-size", "buffer-size", "check", "debug", "dictionary-order", "field-separator", "general-numeric-sort",
    "help", "human-numeric-sort", "ignore-case", "ignore-leading-blanks", "ignore-nonprinting", "key", "merge",
    "month-sort", "numeric-sort", "parallel", "random-sort", "reverse", "sort", "stable", "unique", "version",
    "version-sort", "zero-terminated",
];

#[rustfmt::skip]
const UNIQ_OPTIONS: &[&str] = &[
    "all-repeated", "check-chars", "count", "group", "help", "ignore-case", "repeated", "skip-chars", "skip-fields",
    "unique", "version", "zero-terminated",
];

#[rustfmt::skip]
const TREE_OPTIONS: &[&str] = &[
    "charset", "device", "dirsfirst", "du", "filelimit", "filesfirst", "gitignore", "help", "ignore-case", "inodes",
    "matchdirs", "metafirst", "noreport", "prune", "si", "sort", "timefmt", "version",
];

/// `find`'s tests and actions that only look (no `-exec`, `-delete` or `-fprint`).
#[rustfmt::skip]
const FIND_WORDS: &[&str] = &[
    "-E", "-H", "-L", "-P", "-X", "-a", "-amin", "-and", "-anewer", "-atime", "-cmin", "-cnewer", "-ctime",
    "-daystart", "-depth", "-empty", "-executable", "-false", "-follow", "-fstype", "-gid", "-group", "-iname",
    "-inum", "-ipath", "-iregex", "-iwholename", "-links", "-ls", "-maxdepth", "-mindepth", "-mmin", "-mount",
    "-mtime", "-name", "-newer", "-newerat", "-newerct", "-newermt", "-nogroup", "-not", "-nouser", "-o", "-or",
    "-path", "-perm", "-print", "-print0", "-printf", "-prune", "-quit", "-readable", "-regex", "-regextype",
    "-samefile", "-size", "-true", "-type", "-uid", "-user", "-wholename", "-writable", "-xdev", "-xtype",
];

fn find_read_only(args: &[String]) -> bool {
    args.iter().enumerate().all(|(i, a)| {
        !a.starts_with('-')
            || FIND_WORDS.contains(&a.as_str())
            || a[1..].starts_with(|c: char| c.is_ascii_digit())
            || (i > 0 && args[i - 1] == "-perm" && a.chars().all(|c| "-+=,ugoarwxst".contains(c)))
    })
}

/// `gh api` as a plain GET to the user's own GitHub host: no method, field or
/// body, no other host (a full address can name any), and no filter that reads
/// the environment.
fn gh_read_only(args: &[String]) -> bool {
    let Some(("api", rest)) = args.split_first().map(|(a, r)| (a.as_str(), r)) else { return false };
    let env = |v: &str| {
        v.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '$')))
            .any(|w| w == "env" || w.starts_with("env.") || w.starts_with("$ENV") || w.starts_with("$__"))
    };
    let safe = |option: &str, value: &str| match option {
        "q" | "jq" => !env(value),
        "H" | "header" => value.to_ascii_lowercase().starts_with("accept:"),
        "t" | "template" | "cache" | "p" | "preview" => true,
        _ => false,
    };
    let mut words = rest.iter().map(String::as_str);
    let mut endpoints = 0;
    while let Some(a) = words.next() {
        if let Some(long) = a.strip_prefix("--") {
            if matches!(long, "include" | "paginate" | "slurp" | "silent") {
                continue;
            }
            let (name, value) = match long.split_once('=') {
                Some((n, v)) => (n, Some(v)),
                None => (long, words.next()),
            };
            if !value.is_some_and(|v| safe(name, v)) {
                return false;
            }
        } else if let Some(cluster) = a.strip_prefix('-') {
            let cluster = cluster.trim_start_matches('i');
            let Some(c) = cluster.chars().next() else { continue };
            let attached = &cluster[c.len_utf8()..];
            let value = if attached.is_empty() { words.next() } else { Some(attached.trim_start_matches('=')) };
            if !value.is_some_and(|v| safe(&c.to_string(), v)) {
                return false;
            }
        } else {
            endpoints += 1;
            if a.contains("://") {
                return false;
            }
        }
    }
    endpoints == 1
}

/// `uniq` with at most an input file: a second file is written. The file comes
/// last, since not every `uniq` reads options after it.
fn uniq_read_only(args: &[String]) -> bool {
    let mut i = 0;
    while let Some(a) = args.get(i).filter(|a| a.len() > 1 && a.starts_with('-')) {
        if a == "--" {
            return false;
        }
        // `-f 1`, `-s 1`, `-w 1`: the value is the next word.
        i += if !a.starts_with("--") && a.find(['f', 's', 'w']).is_some_and(|at| at + 1 == a.len()) { 2 } else { 1 };
    }
    args.len() <= i + 1 && only_options(args, "cdDuiz", "fsw", UNIQ_OPTIONS)
}

/// `git` with a read-only subcommand and no option that writes or runs anything.
fn git_read_only(args: &[String]) -> bool {
    let Some(i) = git_subcommand(args) else { return false };
    let sub = &args[i];
    let rest = &args[i + 1..];
    match sub.as_str() {
        "status" | "diff" | "log" | "show" | "rev-parse" | "ls-files" | "blame" | "describe" => {
            // The long options here are the ones known to only read: others write
            // the patch to a file or run configured programs. No short one does.
            rest.iter().all(|a| !a.starts_with("--") || a == "--" || GIT_READ_OPTIONS.contains(&long_name(a)))
        }
        "branch" => {
            const LIST: &[&str] = &[
                "-a",
                "--all",
                "-r",
                "--remotes",
                "-v",
                "-vv",
                "--verbose",
                "--list",
                "-l",
                "--show-current",
                "--no-color",
            ];
            let listing = rest.iter().any(|a| a == "--list" || a == "-l");
            rest.iter().all(|a| LIST.contains(&a.as_str()) || (listing && !a.starts_with('-')))
        }
        "remote" => rest.is_empty() || (rest.len() == 1 && (rest[0] == "-v" || rest[0] == "--verbose")),
        "tag" => {
            rest.is_empty()
                || (matches!(rest[0].as_str(), "-l" | "--list") && rest[1..].iter().all(|a| !a.starts_with('-')))
        }
        _ => false,
    }
}

/// The arguments of a `sed` command, sorted: its scripts (each `-e` or
/// `--expression`, or the first plain argument when no `-e` or `-f` gives one),
/// its script files (`-f`), and its input files (the rest).
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct SedArgs {
    pub scripts: Vec<String>,
    pub script_files: Vec<String>,
    pub inputs: Vec<String>,
}

/// Reads `sed`'s arguments (GNU and BSD spellings of the script and file options).
pub(crate) fn sed_args<S: AsRef<str>>(args: &[S]) -> SedArgs {
    let mut out = SedArgs::default();
    let mut plain: Vec<String> = Vec::new();
    let mut have_script_option = false;
    let mut options_done = false;
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_ref();
        i += 1;
        if options_done || !a.starts_with('-') || a == "-" {
            plain.push(a.to_string());
            continue;
        }
        if a == "--" {
            options_done = true;
        } else if let Some(v) = a.strip_prefix("--expression=") {
            out.scripts.push(v.to_string());
            have_script_option = true;
        } else if let Some(v) = a.strip_prefix("--file=") {
            out.script_files.push(v.to_string());
            have_script_option = true;
        } else if a == "--expression" || a == "--file" {
            if let Some(v) = args.get(i) {
                let v = v.as_ref().to_string();
                i += 1;
                if a == "--expression" { out.scripts.push(v) } else { out.script_files.push(v) }
            }
            have_script_option = true;
        } else if a == "--line-length" {
            i += 1;
        } else if !a.starts_with("--") {
            // A cluster of short options: `-ne 'p'`, `-es/x/y/`, `-i.bak`.
            for (at, c) in a[1..].char_indices() {
                let rest = &a[1 + at + c.len_utf8()..];
                match c {
                    'e' | 'f' | 'l' => {
                        let value = if rest.is_empty() {
                            let next = args.get(i).map(|v| v.as_ref().to_string());
                            if next.is_some() {
                                i += 1;
                            }
                            next
                        } else {
                            Some(rest.to_string())
                        };
                        if let Some(v) = value {
                            match c {
                                'e' => out.scripts.push(v),
                                'f' => out.script_files.push(v),
                                _ => {}
                            }
                        }
                        have_script_option |= c != 'l';
                        break;
                    }
                    // `-i[SUFFIX]` takes the rest of the cluster as a suffix.
                    'i' => break,
                    _ => {}
                }
            }
        }
    }
    if !have_script_option && !plain.is_empty() {
        out.scripts.push(plain.remove(0));
    }
    out.inputs = plain;
    out
}

/// What a sed script does with files and commands.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct SedScript {
    /// The file names of its `r`, `R`, `w`, `W` commands and `s///w` flags, as written.
    pub files: Vec<String>,
    /// It reads a file (`r`, `R`).
    pub reads: bool,
    /// It writes a file (`w`, `W`, or an `s///w` flag).
    pub writes: bool,
    /// It runs a command (`e`, or an `s///e` flag).
    pub runs_command: bool,
}

/// `sed` that only prints: known options, before the script and files, and
/// scripts [`sed_prints`] can read to the end.
fn sed_read_only(args: &[String], marks: &[Marks]) -> bool {
    const LONG: &[&str] =
        &["--quiet", "--silent", "--regexp-extended", "--separate", "--unbuffered", "--null-data", "--posix"];
    let mut scripts: Vec<usize> = Vec::new();
    let mut inline = true;
    let mut i = 0;
    while let Some(a) = args.get(i).filter(|a| a.len() > 1 && a.starts_with('-')) {
        i += 1;
        if LONG.contains(&a.as_str()) {
            continue;
        }
        let flags = a.strip_suffix('e').unwrap_or(a);
        if a != "--expression" && (a.starts_with("--") || !flags[1..].chars().all(|c| "nErsuz".contains(c))) {
            return false;
        }
        // `-e SCRIPT`, `-ne SCRIPT`.
        if a.ends_with('e') || a == "--expression" {
            scripts.push(i);
            i += 1;
            inline = false;
        }
    }
    if inline {
        scripts.push(i);
        i += 1;
    }
    let files = args.get(i..).unwrap_or_default();
    // Not every `sed` reads options after the script, so none may follow.
    files.iter().all(|f| f == "-" || !f.starts_with('-'))
        && scripts.iter().all(|&at| args.get(at).is_some_and(|s| !marks[at].glob && sed_prints(s)))
}

/// Whether a sed script is only addresses, grouping, `s` with plain flags and
/// the commands that print, delete, hold or quit. Anything else (`w`, `e`, `r`,
/// labels, text) is not read here.
fn sed_prints(script: &str) -> bool {
    let c: Vec<char> = script.chars().collect();
    let mut i = 0;
    let blanks = |i: &mut usize| {
        while matches!(c.get(*i), Some(' ' | '\t')) {
            *i += 1;
        }
    };
    let digits = |i: &mut usize| {
        let from = *i;
        while c.get(*i).is_some_and(char::is_ascii_digit) {
            *i += 1;
        }
        *i > from
    };
    loop {
        while matches!(c.get(i), Some(' ' | '\t' | '\n' | ';' | '}')) {
            i += 1;
        }
        if i >= c.len() {
            return true;
        }
        // One or two addresses: `5`, `$`, `/re/`, `2~3`, `/a/,+4`.
        for second in [false, true] {
            if second {
                blanks(&mut i);
                if c.get(i) != Some(&',') {
                    break;
                }
                i += 1;
                blanks(&mut i);
                if matches!(c.get(i), Some('+' | '~')) {
                    i += 1;
                }
            }
            match c.get(i) {
                Some('$') => i += 1,
                Some('/') => {
                    i += 1;
                    if !sed_part(&c, &mut i, '/', true) {
                        return false;
                    }
                    if c.get(i) == Some(&'I') {
                        i += 1;
                    }
                }
                Some(d) if d.is_ascii_digit() => {
                    digits(&mut i);
                    if c.get(i) == Some(&'~') {
                        i += 1;
                        digits(&mut i);
                    }
                }
                _ if second => return false,
                _ => break,
            }
        }
        blanks(&mut i);
        if c.get(i) == Some(&'!') {
            i += 1;
            blanks(&mut i);
        }
        let Some(&f) = c.get(i) else { return false };
        i += 1;
        match f {
            '{' => continue,
            'p' | 'P' | 'd' | 'D' | '=' | 'n' | 'N' | 'g' | 'G' | 'h' | 'H' | 'x' => {}
            'q' | 'Q' | 'l' => {
                blanks(&mut i);
                digits(&mut i);
            }
            's' => {
                let Some(&d) = c.get(i).filter(|d| "/|#,:@!%_~+".contains(**d)) else { return false };
                i += 1;
                if !sed_part(&c, &mut i, d, true) || !sed_part(&c, &mut i, d, false) {
                    return false;
                }
                while c.get(i).is_some_and(|f| matches!(f, 'g' | 'p' | 'i' | 'I') || f.is_ascii_digit()) {
                    i += 1;
                }
            }
            _ => return false,
        }
        blanks(&mut i);
        if !matches!(c.get(i), None | Some('\n' | ';' | '}')) {
            return false;
        }
    }
}

/// Moves past the next `d` of a sed address or `s` part. `false` when there is
/// none, or when it is inside `[...]`, where GNU and BSD sed disagree.
fn sed_part(c: &[char], i: &mut usize, d: char, regex: bool) -> bool {
    while let Some(&ch) = c.get(*i) {
        *i += 1;
        match ch {
            '\n' => return false,
            '\\' => *i += 1,
            _ if ch == d => return true,
            '[' if regex => {
                if c.get(*i) == Some(&'^') {
                    *i += 1;
                }
                if c.get(*i) == Some(&']') {
                    *i += 1;
                }
                loop {
                    let Some(&b) = c.get(*i) else { return false };
                    *i += 1;
                    match b {
                        ']' => break,
                        _ if b == d || b == '\n' => return false,
                        '\\' => *i += 1,
                        // `[:alpha:]` inside the brackets.
                        '[' if matches!(c.get(*i), Some(':' | '.' | '=')) => {
                            let kind = c[*i];
                            *i += 1;
                            while c.get(*i).is_some_and(|x| x.is_ascii_alphanumeric()) {
                                *i += 1;
                            }
                            if c.get(*i) != Some(&kind) || c.get(*i + 1) != Some(&']') {
                                return false;
                            }
                            *i += 2;
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    false
}

/// Reads a sed script's commands. Addresses (`/re/`, `\%re%`), the delimited
/// parts of `s` and `y`, and the text of `#`, labels and `a`/`i`/`c` are skipped,
/// so a letter there is not a command. A file name runs to the end of its line.
pub(crate) fn sed_script(script: &str) -> SedScript {
    let c: Vec<char> = script.chars().collect();
    let mut out = SedScript::default();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        i += 1;
        match ch {
            '/' => skip_delimited(&c, &mut i, '/'),
            '\\' => {
                if let Some(&d) = c.get(i) {
                    i += 1;
                    skip_delimited(&c, &mut i, d);
                }
            }
            'r' | 'R' => {
                out.reads = true;
                out.files.push(line_rest(&c, &mut i));
            }
            'w' | 'W' => {
                out.writes = true;
                out.files.push(line_rest(&c, &mut i));
            }
            'e' => {
                out.runs_command = true;
                line_rest(&c, &mut i);
            }
            's' | 'y' => {
                let Some(&d) = c.get(i) else { break };
                i += 1;
                skip_delimited(&c, &mut i, d);
                skip_delimited(&c, &mut i, d);
                if ch == 's' {
                    // The flags: `w FILE` runs to the end of the line, `e` runs a command.
                    while let Some(&f) = c.get(i) {
                        if f == '\n' || f == ';' || f == '}' {
                            break;
                        }
                        i += 1;
                        match f {
                            'w' | 'W' => {
                                out.writes = true;
                                out.files.push(line_rest(&c, &mut i));
                            }
                            'e' => out.runs_command = true,
                            _ => {}
                        }
                    }
                }
            }
            '#' | 'a' | 'i' | 'c' => {
                line_rest(&c, &mut i);
            }
            ':' | 'b' | 't' | 'T' => {
                while let Some(&f) = c.get(i) {
                    if f == '\n' || f == ';' || f == '}' {
                        break;
                    }
                    i += 1;
                }
            }
            _ => {}
        }
    }
    out
}

/// Skips to just past the next unescaped `d`.
fn skip_delimited(c: &[char], i: &mut usize, d: char) {
    while let Some(&ch) = c.get(*i) {
        *i += 1;
        if ch == '\\' {
            *i += 1;
        } else if ch == d {
            return;
        }
    }
}

/// The text from `i` to the end of the line, trimmed; `i` moves past the newline.
fn line_rest(c: &[char], i: &mut usize) -> String {
    let start = *i;
    while *i < c.len() && c[*i] != '\n' {
        *i += 1;
    }
    let text: String = c[start..*i].iter().collect();
    *i += 1;
    text.trim().to_string()
}

/// Whether guardrails mode runs this command without asking: a known
/// read-only command, with no argument that would make it write or run something.
pub(crate) fn read_only(s: &Segment, d: Dialect) -> bool {
    let Some((name, args)) = s.words.split_first() else { return true };
    let marks = &s.marks[1..];
    if s.marks.iter().any(|m| m.braces) || (d == Dialect::PowerShell && args.iter().any(|a| a == "--%")) {
        return false;
    }
    // cmd and PowerShell match command names case-insensitively.
    let name = if d == Dialect::Posix { name.clone() } else { name.to_ascii_lowercase() };
    // Commands the shell runs itself get the words as it read them.
    let built_in = match d {
        Dialect::Posix => true,
        Dialect::Cmd => matches!(name.as_str(), "dir" | "type" | "cd" | "echo"),
        Dialect::PowerShell => matches!(
            name.as_str(),
            "ls" | "cat"
                | "dir"
                | "type"
                | "cd"
                | "pwd"
                | "echo"
                | "get-childitem"
                | "gci"
                | "get-content"
                | "gc"
                | "select-string"
                | "sls"
                | "get-location"
        ),
    };
    if !built_in && s.marks.iter().any(|m| m.odd_quotes) {
        return false;
    }
    // For a command with an option that writes or runs, a file name must not become one.
    let options_known = !marks.iter().any(|m| m.option_glob);
    match name.as_str() {
        "ls" | "pwd" | "cd" | "cat" | "head" | "tail" | "wc" | "stat" | "du" | "df" | "which" | "echo" | "cut"
        | "diff" | "tr" => true,
        // `ugrep`, installed as `grep` by some, has options that run a program or write its settings.
        "grep" => !["--filter", "--pager", "--save-config"].iter().any(|o| has_long(args, o, 4)),
        // `printf -v` sets a shell variable.
        "printf" => options_known && !args.first().is_some_and(|a| a.starts_with("-v")),
        "sed" => options_known && sed_read_only(args, marks),
        "gh" => options_known && gh_read_only(args),
        "file" => {
            options_known
                && only_options(
                    args,
                    "bhikLnNrsE0",
                    "F",
                    &["brief", "mime", "mime-type", "mime-encoding", "dereference", "no-dereference"],
                )
        }
        // Windows' sort.exe writes with `/o`.
        "sort" => {
            options_known
                && only_options(args, "bcCdfghiMmnRrsuVz", "kStT", SORT_OPTIONS)
                && (d == Dialect::Posix || !args.iter().any(|a| a.to_ascii_lowercase().starts_with("/o")))
        }
        "uniq" => !marks.iter().any(|m| m.glob) && uniq_read_only(args),
        // `-L`, `-P` and `-I` take the next word; the rest of their cluster is still options.
        "tree" => options_known && only_options(args, "aACcdDfFghiIJlLnNpPqQrsStuUvxX0123456789", "", TREE_OPTIONS),
        "rg" => options_known && only_options(args, ".0abcFHhIiLlNnoPpqSsUuVvwx", "ABCdEefgjMmrTt", RG_OPTIONS),
        "find" => options_known && find_read_only(args),
        "git" => {
            // Before the subcommand, any glob could add a word that takes its place.
            let sub = git_subcommand(args).unwrap_or(0);
            options_known && !marks[..(sub + 1).min(marks.len())].iter().any(|m| m.glob) && git_read_only(args)
        }
        // cmd built-ins and Windows tools.
        "dir" | "type" | "where" | "findstr" => true,
        // PowerShell cmdlets and their aliases.
        "get-childitem" | "gci" | "get-content" | "gc" | "select-string" | "sls" | "get-location" => {
            d != Dialect::Posix
        }
        _ => false,
    }
}

/// The options that keep a git subcommand from running diff or textconv
/// drivers named in configuration, for the subcommands that would.
fn git_driver_off(sub: &str) -> Option<&'static str> {
    match sub {
        "diff" | "log" | "show" => Some(" --no-ext-diff --no-textconv"),
        "blame" => Some(" --no-textconv"),
        _ => None,
    }
}

/// The command with `--no-ext-diff` and `--no-textconv` added right after
/// each `git diff`, `log` and `show` in it (`--no-textconv` after `blame`),
/// so an auto-run read-only git never runs an external diff or textconv
/// program named in repository configuration. A command the lexer cannot
/// read is returned unchanged (it is never auto-run).
pub(crate) fn harden_git_command(command: &str, d: Dialect) -> String {
    let Ok(segments) = split(command, d) else { return command.to_string() };
    let mut inserts: Vec<(usize, &'static str)> = Vec::new();
    for s in &segments {
        let Some((name, args)) = s.words.split_first() else { continue };
        if !name.eq_ignore_ascii_case("git") {
            continue;
        }
        let Some(i) = git_subcommand(args) else { continue };
        if let Some(flags) = git_driver_off(&args[i]) {
            inserts.push((s.ends[i + 1], flags));
        }
    }
    if inserts.is_empty() {
        return command.to_string();
    }
    let mut chars: Vec<char> = command.chars().collect();
    inserts.sort_by_key(|i| std::cmp::Reverse(i.0));
    for (at, flags) in inserts {
        chars.splice(at..at, flags.chars());
    }
    chars.into_iter().collect()
}

/// The command runs git in one of its simple commands (an unreadable command
/// counts, to be safe).
pub(crate) fn runs_git(command: &str, d: Dialect) -> bool {
    split(command, d).map_or(true, |segments| {
        segments.iter().any(|s| s.words.first().is_some_and(|w| w.eq_ignore_ascii_case("git")))
    })
}

#[cfg(test)]
mod sed_tests {
    use super::*;

    fn sed_is_read_only(command: &str) -> bool {
        read_only(&split(command, Dialect::Posix).unwrap()[0], Dialect::Posix)
    }

    #[test]
    fn sed_that_reads_writes_or_runs_is_not_read_only() {
        assert!(sed_is_read_only("sed -n 1p notes.txt"));
        assert!(sed_is_read_only("sed 's/\\//x/' notes.txt"));
        assert!(!sed_is_read_only("sed '1r /var/log/x' notes.txt"));
        assert!(!sed_is_read_only("sed 'R /var/log/x' notes.txt"));
        assert!(!sed_is_read_only("sed '1e date' notes.txt"));
        assert!(!sed_is_read_only("sed -i 's/a/b/' notes.txt"));
        assert!(!sed_is_read_only("sed 's/a/b/w out.txt' notes.txt"));
        assert!(!sed_is_read_only("sed -e '1w out' notes.txt"));
        assert!(!sed_is_read_only("sed -f script.sed notes.txt"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(command: &str, d: Dialect) -> Vec<Vec<String>> {
        split(command, d).unwrap().into_iter().map(|s| s.words).collect()
    }

    #[test]
    fn splits_on_every_operator_and_removes_quotes() {
        let p = Dialect::Posix;
        assert_eq!(
            words("ls -la | grep 'a b' && cat \"x y\"; pwd || echo n\nwc", p),
            vec![
                vec!["ls", "-la"],
                vec!["grep", "a b"],
                vec!["cat", "x y"],
                vec!["pwd"],
                vec!["echo", "n"],
                vec!["wc"],
            ]
        );
        assert_eq!(words("cat .e''nv", p), vec![vec!["cat", ".env"]]);
        assert_eq!(words("cat .e\\nv", p), vec![vec!["cat", ".env"]]);
        assert_eq!(words("ls 2>/dev/null", p), vec![vec!["ls"]]);
        assert_eq!(words("ls 2>&1 | head", p), vec![vec!["ls"], vec!["head"]]);
        assert_eq!(render(&split("ca''t  .e\"\"nv|sh", p).unwrap()), "cat .env | sh");
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        let p = Dialect::Posix;
        for (cmd, label) in [
            ("echo $(id)", EXPANSION),
            ("echo `id`", EXPANSION),
            ("echo \"$(id)\"", EXPANSION),
            ("echo $HOME", EXPANSION),
            ("cat <(curl x)", INPUT_REDIRECT),
            ("cat <<EOF", INPUT_REDIRECT),
            ("echo x > f", OUTPUT_REDIRECT),
            ("echo x >> f", OUTPUT_REDIRECT),
            ("echo x 2> f", OUTPUT_REDIRECT),
            ("echo x &> f", OUTPUT_REDIRECT),
            ("echo x >&f", OUTPUT_REDIRECT),
            ("echo x >| f", OUTPUT_REDIRECT),
            ("echo x >/dev/nullx", OUTPUT_REDIRECT),
            ("(ls)", GROUPING),
            ("echo 'x", UNTERMINATED),
            ("echo \"x", UNTERMINATED),
            ("echo x\\", ESCAPE),
            ("rm\u{0b}-rf x", CONTROL),
        ] {
            assert_eq!(split(cmd, p).map_err(|e| e.label), Err(label), "{cmd:?}");
        }
        assert_eq!(split("type x ^& del y", Dialect::Cmd).map_err(|e| e.label), Err(ESCAPE));
        assert_eq!(split("type %USERPROFILE%", Dialect::Cmd).map_err(|e| e.label), Err(EXPANSION));
        assert_eq!(split("& rm x", Dialect::PowerShell).map_err(|e| e.label), Err(CALL_OPERATOR));
        assert_eq!(split("gci | % { rm $_ }", Dialect::PowerShell).map_err(|e| e.label), Err(GROUPING));
        assert_eq!(split("Get-Content $env:X", Dialect::PowerShell).map_err(|e| e.label), Err(EXPANSION));
    }

    #[test]
    fn windows_quoting_differs() {
        // cmd has no single quotes and no backslash escapes.
        assert_eq!(words(r"type C:\x\y.txt & dir", Dialect::Cmd), vec![vec!["type", r"C:\x\y.txt"], vec!["dir"]]);
        assert_eq!(words("echo 'a & dir'", Dialect::Cmd), vec![vec!["echo", "'a"], vec!["dir'"]]);
        assert_eq!(words("dir 2>nul", Dialect::Cmd), vec![vec!["dir"]]);
        assert_eq!(words("Get-ChildItem 2> $null", Dialect::PowerShell), vec![vec!["Get-ChildItem"]]);
    }
}
