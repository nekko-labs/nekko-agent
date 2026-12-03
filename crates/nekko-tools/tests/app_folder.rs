//! The app folder's `scratch` and `attachments` are extra jail roots, not
//! workspaces or shell defaults. The rest of the app folder and the shared
//! `~/.nekko` are outside the chat's folders: reaching them asks.
use nekko_tools::{ChatMode, ToolCall, ToolContext, Workspace, approver_fn, execute};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

fn fixture(tag: &str) -> (std::path::PathBuf, ToolContext) {
    let root = std::env::temp_dir().join(format!("nekko-app-folder-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("project")).unwrap();
    std::fs::create_dir_all(root.join(".nekko/other-product")).unwrap();
    std::fs::create_dir_all(root.join("custom-agent-profile/scratch")).unwrap();
    std::fs::create_dir_all(root.join("custom-agent-profile/attachments/s1")).unwrap();
    std::fs::create_dir_all(root.join("custom-agent-profile/logs")).unwrap();
    let root = root.canonicalize().unwrap();
    let mut ctx = ToolContext::new(approver_fn(|_, _, _| async { true }));
    ctx.workspaces = vec![Workspace { id: "project".into(), path: root.join("project").to_string_lossy().into() }];
    ctx.app_data_root = Some(root.join("custom-agent-profile").to_string_lossy().into());
    (root, ctx)
}

async fn call(ctx: &ToolContext, name: &str, input: Value) -> nekko_tools::ToolResult {
    execute(&ToolCall { id: "test".into(), name: name.into(), input }, ctx).await
}

#[tokio::test]
async fn scratch_and_attachments_are_open_without_changing_the_project() {
    let (root, ctx) = fixture("access");
    let scratch = root.join("custom-agent-profile/scratch/notes.txt");
    let write = call(&ctx, "write_file", json!({"path": scratch, "content": "scratch note"})).await;
    assert!(!write.is_error, "{}", write.output);
    let attached = root.join("custom-agent-profile/attachments/s1/pasted.txt");
    std::fs::write(&attached, "attached").unwrap();
    let read = call(&ctx, "read_file", json!({"path": attached})).await;
    assert!(!read.is_error && read.output.contains("attached"), "{}", read.output);
    let relative = call(&ctx, "write_file", json!({"path": "relative.txt", "content": "project"})).await;
    assert!(!relative.is_error, "{}", relative.output);
    assert!(root.join("project/relative.txt").exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn shared_nekko_and_the_rest_of_the_app_folder_ask_first() {
    let (root, mut ctx) = fixture("outside");
    let asked = Arc::new(AtomicUsize::new(0));
    let count = asked.clone();
    ctx.approver = approver_fn(move |_, _, _| {
        count.fetch_add(1, Ordering::SeqCst);
        async { false }
    });
    std::fs::write(root.join(".nekko/other-product/fixture.txt"), "shared").unwrap();
    std::fs::write(root.join("custom-agent-profile/logs/app.txt"), "log").unwrap();
    for path in [
        root.join(".nekko"),
        root.join(".nekko/other-product/fixture.txt"),
        root.join("custom-agent-profile"),
        root.join("custom-agent-profile/logs/app.txt"),
        root.join("custom-agent-profile/scratch/../logs/app.txt"),
        root.clone(),
    ] {
        let name = if path.is_dir() { "list_dir" } else { "read_file" };
        let result = call(&ctx, name, json!({"path": path})).await;
        assert!(
            result.is_error && result.output.contains("outside this chat's folders"),
            "{path:?}: {}",
            result.output
        );
    }
    assert_eq!(asked.load(Ordering::SeqCst), 6, "each outside path asks once");
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn scratch_keeps_write_approvals_and_read_only_precedence() {
    let (root, mut ctx) = fixture("approval");
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    ctx.approver = approver_fn(move |_, _, _| {
        calls.fetch_add(1, Ordering::SeqCst);
        async { false }
    });
    ctx.mode = ChatMode::Ask;
    let file = root.join("custom-agent-profile/scratch/new.txt");
    let result = call(&ctx, "write_file", json!({"path": file, "content": "no"})).await;
    assert!(result.is_error);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(!file.exists());
    ctx.mode = ChatMode::Yolo;
    ctx.read_only_roots = vec![root.join("custom-agent-profile/scratch").to_string_lossy().into()];
    let result = call(&ctx, "write_file", json!({"path": file, "content": "no"})).await;
    assert!(result.is_error && result.output.contains("Read-only"), "{}", result.output);
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn scratch_links_cannot_escape_into_unshared_folders() {
    let (root, mut ctx) = fixture("symlink");
    ctx.approver = approver_fn(|_, _, _| async { false });
    std::fs::create_dir_all(root.join("private")).unwrap();
    std::fs::write(root.join("private/secret.txt"), "private").unwrap();
    let link = root.join("custom-agent-profile/scratch/link");
    std::os::unix::fs::symlink(root.join("private"), &link).unwrap();
    for (name, input) in [
        ("read_file", json!({"path": link.join("secret.txt")})),
        ("write_file", json!({"path": link.join("new.txt"), "content": "no"})),
    ] {
        let result = call(&ctx, name, input).await;
        assert!(result.is_error && result.output.contains("outside this chat's folders"), "{}", result.output);
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn shared_root_is_never_a_scratch_delete_root() {
    let (root, ctx) = fixture("no-grant");
    let shared = root.join(".nekko/other-product");
    let roots = nekko_tools::delete_roots(ctx.workspaces.iter().map(|w| w.path.as_str()), ctx.app_data_root.as_deref());
    assert!(!roots.iter().any(|path| shared.starts_with(path)));
    std::fs::remove_dir_all(root).unwrap();
}
