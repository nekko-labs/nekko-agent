//! The `grep` and `glob` tools on ripgrep's crates (#4762): ignore files,
//! the folders a walk never enters (other worktrees and repositories, tagged
//! caches), the options a coding agent expects, paging, and stopping on a
//! cancel. The deny set's pruning is in `deny_set.rs`; the recorded calls in
//! `golden/files.json`.

use nekko_tools::{
    ChatMode, SandboxMode, Severity, ToolCall, ToolContext, ToolResult, Workspace, approver_fn, execute,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A temporary folder, removed on drop.
struct Tree(PathBuf);

impl Tree {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("nekko-grep-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        let p = std::fs::canonicalize(p).unwrap();
        Self(PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\").to_string()))
    }

    fn write(&self, rel: &str, body: &str) -> &Self {
        let p = rel.split('/').fold(self.0.clone(), |p, part| p.join(part));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
        self
    }

    fn path(&self, rel: &str) -> String {
        rel.split('/').fold(self.0.clone(), |p, part| p.join(part)).to_string_lossy().into_owned()
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn chat(root: &Path) -> ToolContext {
    let mut ctx = ToolContext::new(approver_fn(|_: ToolCall, _: String, _: Severity| async { true }));
    ctx.mode = ChatMode::Guardrails;
    ctx.sandbox_mode = SandboxMode::WorkspaceJail;
    let root = root.to_string_lossy().into_owned();
    ctx.workspaces = vec![Workspace { id: "w".into(), path: root.clone() }];
    ctx.default_cwd = Some(root);
    ctx
}

async fn call(ctx: &ToolContext, name: &str, input: Value) -> ToolResult {
    execute(&ToolCall { id: "t".into(), name: name.into(), input }, ctx).await
}

/// A repository with an ignore file, a git worktree and a cloned repository
/// inside it, and a cargo build folder under a name no ignore file lists.
fn repo(tag: &str) -> Tree {
    let t = Tree::new(tag);
    t.write(".gitignore", "ignored/\n*.log\n")
        .write("src/lib.rs", "fn needle() {}\nfn other() {}\n")
        .write("src/app.ts", "const needle = 1;\n")
        .write("src/deep/test/spec.ts", "needle in a test\n")
        .write("docs/notes.md", "Needle, capitalized\n")
        .write("ignored/hidden.rs", "fn needle() {}\n")
        .write("run.log", "needle in a log\n")
        .write(".github/workflows/ci.yml", "name: needle\n")
        // `.git` as a file: a linked worktree, as `git worktree add` makes it.
        .write(".worktrees/feature/.git", "gitdir: /somewhere/.git/worktrees/feature\n")
        .write(".worktrees/feature/src/lib.rs", "fn needle() {}\n")
        .write(".claude/worktrees/agent-1/.git", "gitdir: /somewhere/.git/worktrees/agent-1\n")
        .write(".claude/worktrees/agent-1/src/lib.rs", "fn needle() {}\n")
        // `.git` as a folder: a repository cloned inside this one.
        .write("vendor/other/.git/HEAD", "ref: refs/heads/main\n")
        .write("vendor/other/lib.rs", "fn needle() {}\n")
        // Cargo tags its build folders, whatever CARGO_TARGET_DIR names them.
        .write("target-speed/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\n")
        .write("target-speed/debug/build.rs", "fn needle() {}\n");
    t
}

#[tokio::test]
async fn ignore_files_worktrees_repositories_and_caches_are_not_searched() {
    let t = repo("skips");
    let ctx = chat(&t.0);
    let files = call(&ctx, "grep", json!({ "pattern": "needle" })).await;
    assert!(!files.is_error, "{}", files.output);
    // Hidden folders are searched (.github), but not ignored files, other
    // worktrees, nested repositories or tagged caches.
    assert_eq!(files.output, ".github/workflows/ci.yml\nsrc/app.ts\nsrc/deep/test/spec.ts\nsrc/lib.rs");
    let globbed = call(&ctx, "glob", json!({ "pattern": "**/*.rs" })).await;
    assert_eq!(globbed.output, "src/lib.rs");

    // Searched as the root, a worktree or an ignored folder is searched like any other.
    let inside = call(&ctx, "grep", json!({ "pattern": "needle", "path": ".worktrees/feature" })).await;
    assert_eq!(inside.output, "src/lib.rs");
    let ignored = call(&ctx, "grep", json!({ "pattern": "needle", "path": "ignored" })).await;
    assert_eq!(ignored.output, "hidden.rs");
}

#[tokio::test]
async fn a_gitignore_counts_without_a_git_folder_and_from_a_subfolder() {
    let t = repo("gitignore");
    let ctx = chat(&t.0);
    // No `.git` here at all: the `.gitignore` is still read, and from a parent too.
    assert!(!t.0.join(".git").exists());
    t.write("src/ignored/x.rs", "fn needle() {}\n");
    let from_src = call(&ctx, "grep", json!({ "pattern": "needle", "path": "src" })).await;
    assert_eq!(from_src.output, "app.ts\ndeep/test/spec.ts\nlib.rs");
}

#[tokio::test]
async fn glob_type_and_output_modes() {
    let t = repo("options");
    let ctx = chat(&t.0);
    let ts = call(&ctx, "grep", json!({ "pattern": "needle", "glob": "*.ts" })).await;
    assert_eq!(ts.output, "src/app.ts\nsrc/deep/test/spec.ts");
    let no_tests = call(&ctx, "grep", json!({ "pattern": "needle", "glob": "*.ts !**/test/**" })).await;
    assert_eq!(no_tests.output, "src/app.ts");
    let braces = call(&ctx, "grep", json!({ "pattern": "needle", "glob": "*.{rs,md}", "-i": true })).await;
    assert_eq!(braces.output, "docs/notes.md\nsrc/lib.rs");
    let rust = call(&ctx, "grep", json!({ "pattern": "needle", "type": "rust" })).await;
    assert_eq!(rust.output, "src/lib.rs");
    let bad_type = call(&ctx, "grep", json!({ "pattern": "needle", "type": "klingon" })).await;
    assert!(bad_type.is_error && bad_type.output.contains("Unknown file type"), "{}", bad_type.output);

    // Case: sensitive unless -i.
    let case = call(&ctx, "grep", json!({ "pattern": "Needle" })).await;
    assert_eq!(case.output, "docs/notes.md");
    let lines = call(&ctx, "grep", json!({ "pattern": "fn \\w+", "output_mode": "content", "glob": "*.rs" })).await;
    assert_eq!(lines.output, "src/lib.rs:1:fn needle() {}\nsrc/lib.rs:2:fn other() {}");
    let counts = call(&ctx, "grep", json!({ "pattern": "fn", "output_mode": "count", "type": "rust" })).await;
    assert_eq!(counts.output, "src/lib.rs:2\n\n[2 matching lines in 1 file]");
    let context =
        call(&ctx, "grep", json!({ "pattern": "other", "output_mode": "content", "-B": 1, "type": "rust" })).await;
    assert_eq!(context.output, "src/lib.rs-1-fn needle() {}\nsrc/lib.rs:2:fn other() {}");
    let none = call(&ctx, "grep", json!({ "pattern": "absent_word_xyz" })).await;
    assert_eq!((none.output.as_str(), none.is_error), ("(no matches)", false));
}

#[tokio::test]
async fn a_bad_pattern_says_what_to_fix() {
    let t = repo("regex");
    let ctx = chat(&t.0);
    let bad = call(&ctx, "grep", json!({ "pattern": "interface{}" })).await;
    assert!(bad.is_error, "{}", bad.output);
    assert!(bad.output.starts_with("Invalid regex \"interface{}\""), "{}", bad.output);
    assert!(bad.output.contains("escape the literal characters"), "{}", bad.output);
    let look = call(&ctx, "grep", json!({ "pattern": "(?<=fn )needle" })).await;
    assert!(look.is_error && look.output.contains("look-around"), "{}", look.output);
    let newline = call(&ctx, "grep", json!({ "pattern": "needle\\(\\) \\{\\}\\nfn" })).await;
    assert!(newline.is_error && newline.output.contains("multiline: true"), "{}", newline.output);
    let spans = call(
        &ctx,
        "grep",
        json!({ "pattern": "needle\\(\\) \\{\\}\\nfn", "multiline": true, "output_mode": "content", "type": "rust" }),
    )
    .await;
    assert_eq!(spans.output, "src/lib.rs:1:fn needle() {}\nsrc/lib.rs:2:fn other() {}");
}

#[tokio::test]
async fn the_doubled_workspace_name_is_taken_off() {
    let t = repo("doubled");
    let ctx = chat(&t.0);
    let name = t.0.file_name().unwrap().to_string_lossy().into_owned();
    let out = call(&ctx, "grep", json!({ "pattern": "needle", "path": format!("{name}/src") })).await;
    assert!(out.output.starts_with("(Note: used "), "{}", out.output);
    assert!(out.output.ends_with("app.ts\ndeep/test/spec.ts\nlib.rs"), "{}", out.output);
}

#[tokio::test]
async fn a_cancelled_turn_stops_the_walk() {
    let t = repo("cancel");
    let ctx = chat(&t.0);
    ctx.cancel.cancel();
    let out = call(&ctx, "grep", json!({ "pattern": "needle" })).await;
    assert!(out.output.contains("[Stopped: the turn was cancelled"), "{}", out.output);
    let globbed = call(&ctx, "glob", json!({ "pattern": "**" })).await;
    assert!(globbed.output.contains("[Stopped: the turn was cancelled"), "{}", globbed.output);
}

/// A tree the size of a real repository plus one copy of it as a worktree:
/// the search finds the one needle, never looks in the copy, and answers
/// well inside its time budget.
#[tokio::test]
async fn a_big_tree_answers_within_its_budget() {
    let t = Tree::new("big");
    let body: String = (0..60).map(|i| format!("export const value{i} = {i}; // plain line\n")).collect();
    for copy in ["", ".worktrees/copy/"] {
        if !copy.is_empty() {
            t.write(&format!("{copy}.git"), "gitdir: /somewhere/.git/worktrees/copy\n");
        }
        for d in 0..40 {
            for f in 0..50 {
                t.write(&format!("{copy}pkg{d}/mod{f}.ts"), &body);
            }
        }
        t.write(&format!("{copy}pkg37/mod11.ts"), &format!("{body}// zanzibar\n"));
    }
    let ctx = chat(&t.0);
    let started = Instant::now();
    let out = call(&ctx, "grep", json!({ "pattern": "zanzibar", "output_mode": "content" })).await;
    let took = started.elapsed();
    assert_eq!(out.output, "pkg37/mod11.ts:61:// zanzibar");
    assert!(took < Duration::from_secs(15), "took {took:?}");
    let paged = call(&ctx, "grep", json!({ "pattern": "value59", "head_limit": 2, "offset": 1998 })).await;
    assert_eq!(paged.output, "pkg9/mod8.ts\npkg9/mod9.ts\n\n[Showing files 1999-2000 of 2000.]");
    eprintln!("2,000 files: grep took {took:?} ({})", t.path(""));
}
