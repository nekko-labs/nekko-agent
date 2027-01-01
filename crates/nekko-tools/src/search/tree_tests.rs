//! A tree held in memory searches exactly as the same tree on a disk (#4783):
//! one fixture, searched both ways with every option, every root kind and
//! every skip rule, must give the same text.

use super::*;
use serde_json::json;

/// A temporary folder, removed on drop.
struct Fixture(std::path::PathBuf);

impl Fixture {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("nekko-grep-tree-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        let p = std::fs::canonicalize(p).unwrap();
        Self(std::path::PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\").to_string()))
    }

    fn write(&self, rel: &str, body: impl AsRef<[u8]>) -> &Self {
        let p = self.disk(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
        self
    }

    fn disk(&self, rel: &str) -> std::path::PathBuf {
        rel.split('/').filter(|s| !s.is_empty()).fold(self.0.clone(), |p, part| p.join(part))
    }

    /// The tree as a sandbox's helper sends it: every file, a file over
    /// 1 MB as its head unless it is `whole`. Nothing pruned, so the walk's
    /// own skips are what is tested.
    fn files(&self, whole: &str) -> Vec<TreeFile> {
        fn walk(dir: &std::path::Path, rel: &str, whole: &str, out: &mut Vec<TreeFile>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let e = e.unwrap();
                let name = e.file_name().to_string_lossy().into_owned();
                let p = if rel.is_empty() { name } else { format!("{rel}/{name}") };
                if e.file_type().unwrap().is_dir() {
                    walk(&e.path(), &p, whole, out);
                    continue;
                }
                let mut bytes = std::fs::read(e.path()).unwrap();
                let size = bytes.len() as u64;
                if size > MAX_FILE_BYTES && p != whole {
                    bytes.truncate(SNIFF_BYTES);
                }
                out.push(TreeFile { path: p, size, bytes, link: false });
            }
        }
        let mut out = Vec::new();
        walk(&self.0, "", whole, &mut out);
        out
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn fixture(tag: &str) -> Fixture {
    let f = Fixture::new(tag);
    let long = format!("{} needle {}\n", "a".repeat(320), "b".repeat(20));
    let mut big = "needle in a big text file\n".to_string();
    while big.len() <= MAX_FILE_BYTES as usize {
        big.push_str("filler line without the word\n");
    }
    let mut big_bin = vec![0u8; 16];
    big_bin.extend(std::iter::repeat_n(b'x', MAX_FILE_BYTES as usize + 10));
    f.write(".gitignore", "ignored/\n*.log\n!keep.log\n")
        .write(".ignore", "secret.txt\n")
        .write("src/.gitignore", "\u{feff}gen/\r\n")
        .write("src/gen/made.rs", "fn needle() {}\n")
        .write("src/lib.rs", "fn needle() {}\nfn other() {}\n// NEEDLE shouting\nfn needle_two() {\n    needle\n}\n")
        .write("src/app.ts", "const needle = 1;\n")
        .write("src/view.tsx", "export const Needle = () => null;\n")
        .write("src/deep/test/spec.ts", "needle in a test\n")
        .write("docs/notes.md", "Needle, capitalized\n\nneedle again\n")
        .write("docs/context.txt", "one\ntwo\nthree needle\nfour\nfive\nsix\nseven needle\neight\n")
        .write("ignored/hidden.rs", "fn needle() {}\n")
        .write("run.log", "needle in a log\n")
        .write("keep.log", "needle kept by a negated rule\n")
        .write("secret.txt", "needle in an .ignore'd file\n")
        .write(".github/workflows/ci.yml", "name: needle\n")
        .write(".worktrees/wt/.git", "gitdir: elsewhere\n")
        .write(".worktrees/wt/src/lib.rs", "fn needle() {}\n")
        .write("vendor/repo/.git/HEAD", "ref: refs/heads/main\n")
        .write("vendor/repo/a.rs", "fn needle() {}\n")
        .write("vendor/plain/b.rs", "fn needle() {}\n")
        .write("target-x/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\n")
        .write("target-x/debug/a.rs", "fn needle() {}\n")
        .write("node_modules/pkg/index.js", "needle\n")
        .write("target/a.rs", "needle\n")
        .write("dist/a.js", "needle\n")
        .write("crlf.txt", "needle one\r\nnext\r\nneedle two\r\n")
        .write("long.txt", long)
        .write("big.txt", big)
        .write("big.bin", big_bin)
        .write("small.bin", b"needle\0binary")
        .write("latin1.txt", b"caf\xe9 needle\n");
    f
}

fn on_disk(f: &Fixture, root: &str, input: &Value) -> Result<String, String> {
    let req = parse_grep(input)?;
    let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
    grep(&f.disk(root).to_string_lossy(), &req, &Arc::new(DenySet::new()), &stop)
}

fn in_memory(f: &Fixture, root: &str, input: &Value) -> Result<String, String> {
    let req = parse_grep(input)?;
    let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
    grep_tree(&f.files(root), root, &req, &stop)
}

#[test]
fn grep_in_memory_matches_grep_on_disk_for_every_option() {
    let f = fixture("grep");
    let inputs = [
        json!({ "pattern": "needle" }),
        json!({ "pattern": "needle", "output_mode": "content" }),
        json!({ "pattern": "needle", "output_mode": "count" }),
        json!({ "pattern": "needle", "output_mode": "content", "-i": true }),
        json!({ "pattern": "needle", "output_mode": "content", "-n": false }),
        json!({ "pattern": "needle", "output_mode": "content", "-A": 1 }),
        json!({ "pattern": "needle", "output_mode": "content", "-B": 2, "-n": false }),
        json!({ "pattern": "needle", "output_mode": "content", "-C": 1 }),
        json!({ "pattern": "needle\\(\\) \\{\\}\\nfn", "output_mode": "content", "multiline": true }),
        json!({ "pattern": "needle_two.*needle", "output_mode": "content", "multiline": true }),
        json!({ "pattern": "needle", "glob": "*.rs" }),
        json!({ "pattern": "needle", "glob": "!**/test/**" }),
        json!({ "pattern": "needle", "glob": "*.{ts,tsx} *.md", "-i": true }),
        json!({ "pattern": "needle", "glob": "src/**/*.rs" }),
        json!({ "pattern": "needle", "glob": "*.log" }),
        json!({ "pattern": "needle", "type": "rust" }),
        json!({ "pattern": "needle", "type": "ts,md", "-i": true, "output_mode": "count" }),
        json!({ "pattern": "needle", "head_limit": 2 }),
        json!({ "pattern": "needle", "head_limit": 3, "offset": 2, "output_mode": "content" }),
        json!({ "pattern": "needle", "offset": 500 }),
        json!({ "pattern": "absent-word" }),
        json!({ "pattern": "caf. needle", "output_mode": "content" }),
        json!({ "pattern": "(" }),
        json!({ "pattern": "a\\nb" }),
        json!({ "pattern": "needle", "type": "no-such-type" }),
        json!({ "pattern": "needle", "glob": "{" }),
    ];
    for root in ["", "src", "docs", "src/lib.rs", "big.txt", "small.bin", "vendor/repo", "target-x", "ignored"] {
        for input in &inputs {
            assert_eq!(in_memory(&f, root, input), on_disk(&f, root, input), "root {root:?}, {input}");
        }
    }
    // The skips themselves, so the comparison is not of two empty answers.
    let all = in_memory(&f, "", &json!({ "pattern": "needle" })).unwrap();
    for shown in ["src/lib.rs", "keep.log", ".github/workflows/ci.yml", "crlf.txt", "vendor/plain/b.rs"] {
        assert!(all.lines().any(|l| l == shown), "{shown} missing from {all}");
    }
    for hidden in [
        "src/gen/made.rs",
        "ignored/hidden.rs",
        "run.log",
        "secret.txt",
        ".worktrees/wt/src/lib.rs",
        "vendor/repo/a.rs",
        "target-x/debug/a.rs",
        "node_modules/pkg/index.js",
        "target/a.rs",
        "dist/a.js",
        "small.bin",
        "big.bin",
    ] {
        assert!(!all.contains(hidden), "{hidden} in {all}");
    }
    assert!(all.contains("[Not searched, over 1 MB: big.txt."), "{all}");
}

#[test]
fn glob_in_memory_matches_glob_on_disk() {
    let f = fixture("glob");
    let disk = |root: &str, pattern: &Value, limit: usize| {
        let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
        glob_files(&f.disk(root).to_string_lossy(), Some(pattern), limit, &Arc::new(DenySet::new()), &stop)
    };
    let memory = |root: &str, pattern: &Value, limit: usize| {
        let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
        glob_tree(&f.files(root), root, Some(pattern), limit, &stop)
    };
    for root in ["", "src", "src/lib.rs", "vendor/repo"] {
        for pattern in [json!("**"), json!("**/*.rs"), json!("*.md"), json!("src/**"), json!(""), json!("nothing")] {
            for limit in [GLOB_LIMIT, 3] {
                assert_eq!(memory(root, &pattern, limit), disk(root, &pattern, limit), "{root:?} {pattern} {limit}");
            }
        }
    }
    let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
    let missing = glob_tree(&f.files(""), "", None, GLOB_LIMIT, &stop);
    assert_eq!(missing, glob_files(&f.disk("").to_string_lossy(), None, GLOB_LIMIT, &Arc::new(DenySet::new()), &stop));
    assert!(missing.is_err());
}

#[test]
fn a_spent_budget_or_a_cancel_stops_a_tree_search() {
    let files = vec![TreeFile { path: "a/x.txt".into(), size: 6, bytes: b"needle".to_vec(), link: false }];
    let req = parse_grep(&json!({ "pattern": "needle" })).unwrap();
    let spent = Stop::new(Cancel::new(), Duration::ZERO);
    let out = grep_tree(&files, "", &req, &spent).unwrap();
    assert!(out.contains("[Stopped after 0s, so these results are incomplete."), "{out}");
    let cancel = Cancel::new();
    cancel.cancel();
    let out = glob_tree(&files, "", Some(&json!("**")), 10, &Stop::new(cancel, SEARCH_BUDGET)).unwrap();
    assert!(out.contains("[Stopped: the turn was cancelled"), "{out}");
    let fresh = Stop::new(Cancel::new(), SEARCH_BUDGET);
    assert_eq!(grep_tree(&files, "", &req, &fresh).unwrap(), "a/x.txt");
    assert_eq!(grep_tree(&files, "a", &req, &fresh).unwrap(), "x.txt");
}

#[test]
fn links_are_listed_by_glob_and_never_searched() {
    let files = vec![
        TreeFile { path: "a.txt".into(), size: 6, bytes: b"needle".to_vec(), link: false },
        TreeFile { path: "alias".into(), size: 0, bytes: Vec::new(), link: true },
    ];
    let stop = Stop::new(Cancel::new(), SEARCH_BUDGET);
    assert_eq!(glob_tree(&files, "", Some(&json!("**")), 10, &stop).unwrap(), "a.txt\nalias");
    let req = parse_grep(&json!({ "pattern": "" })).unwrap();
    assert_eq!(grep_tree(&files, "", &req, &stop).unwrap(), "a.txt");
}
