//! Claude Code plugins come in as Nekko plugins (#4331): a folder or a zip with
//! `.claude-plugin/plugin.json` becomes a package with its computed level.

use nekko_plugins::claude_code::{claude_tool_name, convert, installed, is_claude_code, plugin_id, read_dir};
use nekko_plugins::{Level, Outcome, Store, fingerprint, unzip_checked};
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

fn scratch() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "nekko-claude-code-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(root: &Path, files: &[(&str, &str)]) {
    for (p, text) in files {
        let path = root.join(p);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}

const PLUGIN: &[(&str, &str)] = &[
    (
        ".claude-plugin/plugin.json",
        r#"{ "name": "dev-kit", "version": "1.2.0", "description": "Review and format", "author": { "name": "Example Labs", "email": "x@example.com" } }"#,
    ),
    ("skills/review/SKILL.md", "---\nname: review\ndescription: Review a change\n---\n\nRead the diff and comment.\n"),
    (
        "commands/commit.md",
        "---\ndescription: Write a commit message\nallowed-tools: Bash(git diff:*)\nargument-hint: [scope]\n---\n\nWrite a commit message for $ARGUMENTS.\n",
    ),
    ("commands/review.md", "Review, the command.\n"),
    ("commands/git/push.md", "Push.\n"),
    (
        ".mcp.json",
        r#"{ "mcpServers": {
        "notes": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"], "env": { "HOME_DIR": "${HOME_DIR}", "MODE": "fast" } },
        "web": { "type": "http", "url": "https://mcp.example.com/mcp" },
        "local-web": { "type": "sse", "url": "http://localhost:9000/sse" }
    } }"#,
    ),
    ("server.js", "console.log('hi')\n"),
    (
        "hooks/hooks.json",
        r#"{ "hooks": {
        "PostToolUse": [{ "matcher": "Write|Edit|MultiEdit", "hooks": [{ "type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/fmt.sh", "timeout": 30 }] }],
        "Stop": [{ "hooks": [{ "type": "command", "command": "echo done" }] }],
        "SessionStart": [{ "hooks": [{ "type": "command", "command": "echo hi" }] }]
    } }"#,
    ),
    ("fmt.sh", "#!/bin/sh\n"),
    ("agents/reviewer.md", "An agent.\n"),
];

#[test]
fn a_claude_code_plugin_becomes_a_full_access_package_and_says_what_it_left_out() {
    let dir = scratch();
    write(&dir, PLUGIN);
    let files = read_dir(&dir).unwrap();
    assert!(is_claude_code(&files));
    let c = convert(files.clone(), None).unwrap();
    let m = &c.package.manifest;
    assert_eq!(m.id, "claude.dev-kit");
    assert_eq!(m.name, "dev-kit");
    assert_eq!(m.version, "1.2.0");
    assert_eq!(m.level, Level::Full, "hooks make it Full access");
    assert_eq!(m.author.as_ref().unwrap().name, "Example Labs");

    let skills: Vec<&str> = m.contributes.skills.iter().map(|s| s.path.as_str()).collect();
    assert_eq!(skills, ["skills/review", "skills/commit"]);
    let commit = String::from_utf8(c.package.files["skills/commit/SKILL.md"].clone()).unwrap();
    assert!(commit.starts_with("---\nname: commit\ndescription: Write a commit message\nallowed-tools: Bash(git diff:*)\nargument-hint: [scope]\n---\n\nWrite a commit message for $ARGUMENTS."), "{commit}");

    let k = &m.contributes.connectors;
    assert_eq!(k.len(), 2);
    assert_eq!(
        (k[0].id.as_str(), k[0].command.as_deref(), k[0].args.clone()),
        ("notes", Some("node"), vec!["./server.js".to_string()])
    );
    assert_eq!(k[1].url.as_deref(), Some("https://mcp.example.com/mcp"));

    let h = &m.contributes.hooks;
    assert_eq!(h.len(), 2);
    assert_eq!(h[0].event, "PostToolUse");
    assert_eq!(h[0].matcher.as_deref(), Some("write_file|edit_file"));
    assert_eq!(h[0].command, "${CLAUDE_PLUGIN_ROOT}/fmt.sh");
    assert_eq!(h[0].timeout_ms, Some(30_000));
    assert_eq!(h[0].stdin.as_deref(), Some("claude-code"));
    assert_eq!((h[1].event.as_str(), h[1].matcher.as_deref()), ("TurnEnd", None));

    assert_eq!(
        c.notes,
        [
            "Left out the command commands/git/push.md: commands in subfolders don't come over yet",
            "Left out the command /review: a skill has the same name",
            "The notes connector starts without the settings MODE its plugin gives it",
            "Left out the MCP server local-web: Nekko connects to remote servers over https only",
            "Left out its SessionStart hooks: Nekko has no such moment",
            "Left out its agents: Nekko has no Claude Code subagents yet",
        ]
    );

    // The same files make the same package, so an approval still matches at install.
    assert_eq!(fingerprint(&convert(files, None).unwrap().package), fingerprint(&c.package));
    let store = Store::new(&scratch());
    let fp = fingerprint(&c.package);
    let Outcome::Installed { plugin } = store.install(&c.package, Some(&fp)).unwrap() else { panic!("installed") };
    assert_eq!(plugin.level, Level::Full);
    assert!(store.plugin_dir(&plugin).join("fmt.sh").exists());
    let items = store.contributions(false).unwrap().items;
    assert!(items.iter().any(|i| i.id == "claude.dev-kit:commit" && i.kind == "skill"));
}

#[test]
fn a_zip_works_too_and_only_connectors_need_no_level() {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (p, text) in [
        (
            ".claude-plugin/plugin.json",
            r#"{ "name": "Notes MCP", "mcpServers": { "notes": { "command": "npx", "args": ["-y", "notes-mcp"] } } }"#,
        ),
        ("server.js", "x"),
    ] {
        w.start_file(p, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(text.as_bytes()).unwrap();
    }
    let files = unzip_checked(Cursor::new(w.finish().unwrap().into_inner()), false).unwrap();
    let c = convert(files, Some("acme-market")).unwrap();
    let m = &c.package.manifest;
    assert_eq!(m.id, "claude.acme-market.notes-mcp");
    assert_eq!(m.version, "0.0.0");
    assert_eq!(m.level, Level::Style, "a connector has no level; its badge says it runs a program");
    assert!(c.notes.contains(&"It has no version Nekko can read, so it installs as 0.0.0".to_string()));
}

#[test]
fn bad_plugins_say_why() {
    let dir = scratch();
    write(&dir, &[(".claude-plugin/plugin.json", r#"{ "version": "1.0.0" }"#)]);
    assert_eq!(convert(read_dir(&dir).unwrap(), None).unwrap_err(), [".claude-plugin/plugin.json has no name"]);
    assert_eq!(plugin_id("  ", None), None);
    assert_eq!(
        plugin_id("My Plugin!", Some("Claude Plugins Official")),
        Some("claude.claude-plugins-official.my-plugin".into())
    );
    assert_eq!(claude_tool_name("write_file"), "Write");
    assert_eq!(claude_tool_name("mcp__x__y"), "mcp__x__y");
}

#[test]
fn installed_plugins_are_found_in_the_claude_code_cache_highest_version_first() {
    let home = scratch();
    write(
        &home,
        &[
            (".claude/settings.json", r#"{ "enabledPlugins": { "dev-kit@acme": true, "old@acme": false } }"#),
            (
                ".claude/plugins/cache/acme/dev-kit/1.2.0/.claude-plugin/plugin.json",
                r#"{ "name": "dev-kit", "version": "1.2.0" }"#,
            ),
            (
                ".claude/plugins/cache/acme/dev-kit/1.10.0/.claude-plugin/plugin.json",
                r#"{ "name": "dev-kit", "version": "1.10.0" }"#,
            ),
            (
                ".claude/plugins/cache/acme/old/0.1.0/.claude-plugin/plugin.json",
                r#"{ "name": "old", "version": "0.1.0" }"#,
            ),
            (".claude/plugins/cache/acme/broken/1.0.0/readme.md", "no manifest"),
        ],
    );
    let found = installed(&home);
    let rows: Vec<(&str, &str, bool, &str)> =
        found.iter().map(|f| (f.name.as_str(), f.version.as_str(), f.enabled, f.id.as_str())).collect();
    assert_eq!(rows, [("dev-kit", "1.10.0", true, "claude.acme.dev-kit"), ("old", "0.1.0", false, "claude.acme.old")]);
    assert!(found[0].path.ends_with("1.10.0"));
    assert_eq!(nekko_plugins::claude_code::marketplace_of(&home, &found[0].path).as_deref(), Some("acme"));
    assert_eq!(nekko_plugins::claude_code::marketplace_of(&home, &home), None);
}

/// A pipe in a plugin folder would block the read and hold up every plugin
/// call; it is refused before anything is read (#4337).
#[cfg(unix)]
#[test]
fn a_folder_with_a_pipe_is_refused() {
    let dir = std::env::temp_dir().join(format!("nekko-plugins-fifo-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("nekko.json"), "{}").unwrap();
    let ok = std::process::Command::new("mkfifo").arg(dir.join("pipe")).status().is_ok_and(|s| s.success());
    if !ok {
        return;
    }
    let errors = nekko_plugins::claude_code::read_dir(&dir).unwrap_err();
    assert_eq!(errors, ["pipe is not a regular file"]);
    let _ = std::fs::remove_dir_all(&dir);
}
