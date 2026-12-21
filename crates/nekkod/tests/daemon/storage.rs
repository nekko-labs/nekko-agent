//! Settings → Storage end to end: `storage:usage` answers at once and fills in
//! as the walk finishes; `storage:disk` reads the volume.

use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn measures_each_category_in_the_background() {
    let data = std::env::temp_dir().join(format!("nekkod-storage-{}", std::process::id()));
    std::fs::create_dir_all(data.join("desktop/Cache")).unwrap();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("desktop/Cache/data_1"), vec![0u8; 4096]).unwrap();
    std::fs::write(data.join("sessions/s_a.json"), br#"{"id":"s_a","messages":[]}"#).unwrap();
    let d = start_with(&data);

    let (status, first) = post(d.port, "storage:usage", json!([{ "refresh": true }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{first}");
    assert!(first["categories"].as_array().is_some_and(|c| c.len() == 6), "{first}");
    assert!(first["disk"]["total"].as_f64().is_some_and(|t| t > 0.0), "{first}");

    let mut usage = first;
    for _ in 0..100 {
        if usage["measuring"] == false && usage["measuredAt"].is_number() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        usage = post(d.port, "storage:usage", json!([]), Some(TOKEN)).await.1;
    }
    let bytes = |id: &str| {
        usage["categories"].as_array().unwrap().iter().find(|c| c["id"] == id).map(|c| c["bytes"].clone()).unwrap()
    };
    assert_eq!(bytes("caches"), json!(4096), "{usage}");
    assert_eq!(bytes("history"), json!(26), "{usage}");
    assert_eq!(bytes("worktrees"), json!(0), "{usage}");

    let (status, disk) = post(d.port, "storage:disk", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert!(disk["free"].as_f64().is_some_and(|f| f > 0.0), "{disk}");
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_scan_reports_its_inventory_and_can_be_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let d = start_with(dir.path());
    let start_scan = || post(d.port, "storage:idleWorktrees", json!([{ "action": "start" }]), Some(TOKEN));
    let (status, first) = start_scan().await;
    assert_eq!(status, 200, "{first}");
    let id = first["id"].as_u64().unwrap();
    assert!(first["total"].is_null());
    let args = json!([{ "action": "status", "id": id }]);
    let mut finished = false;
    for _ in 0..100 {
        let (status, progress) = post(d.port, "storage:idleWorktrees", args.clone(), Some(TOKEN)).await;
        assert_eq!(status, 200, "{progress}");
        if !progress["preview"].is_null() {
            assert_eq!(progress["preview"], json!({ "idle": [], "kept": {} }));
            assert_eq!(progress["total"], 0);
            assert_eq!(progress["checked"], 0);
            finished = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(finished);
    let (_, second) = start_scan().await;
    let second_id = second["id"].as_u64().unwrap();
    assert_ne!(id, second_id);
    assert_eq!(
        post(d.port, "storage:idleWorktrees", json!([{ "action": "cancel", "id": second_id }]), Some(TOKEN)).await,
        (200, Value::Null)
    );
    let (_, gone) =
        post(d.port, "storage:idleWorktrees", json!([{ "action": "status", "id": second_id }]), Some(TOKEN)).await;
    assert!(gone.to_string().contains("no longer available"), "{gone}");
    let (status, _) = post(d.port, "storage:idleWorktrees", args, Some(TOKEN)).await;
    assert_eq!(status, 200, "cancelling one scan must not cancel another");
}

#[cfg(unix)]
fn git(dir: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

// Ages folders through `File::open` on a directory, which Windows refuses.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn removes_idle_worktrees_and_keeps_their_branches() {
    let base = std::env::temp_dir().join(format!("nekkod-storage-wt-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let (data, repo) = (base.join("data"), base.join("repo"));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        &["init", "-q"][..],
        &["config", "user.email", "t@example.com"],
        &["config", "user.name", "T"],
        &["config", "commit.gpgsign", "false"],
        &["commit", "-q", "--allow-empty", "-m", "init"],
    ] {
        git(&repo, args);
    }
    let (idle, busy) = (repo.join(".worktrees/idle"), repo.join(".worktrees/busy"));
    git(&repo, &["worktree", "add", "-q", "-b", "idle", idle.to_str().unwrap()]);
    git(&repo, &["worktree", "add", "-q", "-b", "busy", busy.to_str().unwrap()]);
    git(&repo, &["update-ref", "refs/remotes/origin/idle", "idle"]);
    git(&repo, &["update-ref", "refs/remotes/origin/busy", "busy"]);
    // Only `idle` has been quiet for 73 hours.
    let age_idle = || {
        let then = std::time::SystemTime::now() - std::time::Duration::from_secs(73 * 3600);
        let gitdir = git(&idle, &["rev-parse", "--absolute-git-dir"]);
        for p in ["HEAD", "index", "logs/HEAD"]
            .map(|f| std::path::Path::new(gitdir.trim()).join(f))
            .into_iter()
            .chain([idle.clone()])
        {
            std::fs::File::open(p).unwrap().set_modified(then).unwrap();
        }
    };
    age_idle();
    let d = start_with(&data);
    let ws = json!({ "workspaces": [{ "id": "w1", "name": "project", "path": repo.to_string_lossy(), "addedAt": 1 }] });
    assert_eq!(post(d.port, "settings:update", json!([ws]), Some(TOKEN)).await.0, 200);

    let (status, preview) = post(d.port, "storage:idleWorktrees", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{preview}");
    let roots: Vec<&str> = preview["idle"].as_array().unwrap().iter().filter_map(|w| w["root"].as_str()).collect();
    assert_eq!(roots.len(), 1, "{preview}");
    assert!(roots[0].ends_with("idle"), "{preview}");
    assert_eq!(preview["idle"][0]["reason"], "pushed");
    assert_eq!(preview["kept"]["recent"], 1, "{preview}");

    let root = roots[0];
    let key = preview["idle"][0]["reviewKey"].as_str().expect("review identity");
    git(&repo, &["worktree", "remove", root]);
    git(&repo, &["worktree", "add", "-q", root, "idle"]);
    age_idle();
    let (_, replacement) = post(d.port, "storage:idleWorktrees", json!([]), Some(TOKEN)).await;
    let current = &replacement["idle"][0];
    assert_eq!(current["head"], preview["idle"][0]["head"]);
    assert_eq!(current["root"], preview["idle"][0]["root"]);
    assert_eq!(current["branch"], preview["idle"][0]["branch"]);
    assert_ne!(current["reviewKey"], key);
    let remove = |key: &str| json!([[{"root": root, "expectedReviewKey": key}]]);
    let (_, stale) = post(d.port, "storage:removeWorktrees", remove(key), Some(TOKEN)).await;
    assert!(stale["failed"][0]["error"].to_string().contains("changed"), "{stale}");
    assert!(idle.exists());

    let current_key = current["reviewKey"].as_str().unwrap();
    std::fs::write(idle.join("untracked"), "work not in Git").unwrap();
    let (_, dirty) = post(d.port, "storage:removeWorktrees", remove(current_key), Some(TOKEN)).await;
    assert_eq!(dirty["failed"][0]["error"], "It has uncommitted changes.");
    assert!(idle.join("untracked").exists());
    std::fs::remove_file(idle.join("untracked")).unwrap();
    age_idle();

    let busy_root = busy.to_string_lossy().into_owned();
    let (status, done) = post(
        d.port,
        "storage:removeWorktrees",
        json!([[{"root": root, "expectedReviewKey": current_key}, busy_root]]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["removed"].as_array().map(Vec::len), Some(1), "{done}");
    assert_eq!(done["failed"][0]["error"], "It was used in the last 3 days.", "{done}");
    assert!(!idle.exists() && busy.exists());
    assert_eq!(git(&repo, &["branch", "--list", "idle"]).trim(), "idle");
    drop(d);
    std::fs::remove_dir_all(base).ok();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn lists_and_removes_a_leftover_runner_image() {
    let data = std::env::temp_dir().join(format!("nekkod-storage-runners-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    for (dir, bytes) in [("runners/images/default", 30usize), ("runners/old-image", 12)] {
        std::fs::create_dir_all(data.join(dir)).unwrap();
        std::fs::write(data.join(dir).join("disk.img"), vec![0u8; bytes]).unwrap();
    }
    let d = start_with(&data);
    let (status, list) = post(d.port, "storage:runnerImages", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{list}");
    let old = list.as_array().unwrap().iter().find(|i| i["name"] == "old-image").cloned().unwrap();
    assert_eq!((old["inUse"].clone(), old["bytes"].clone()), (json!(false), json!(12)));
    let (_, refused) = post(d.port, "storage:removeRunnerImage", json!(["images/default"]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("in use"), "{refused}");
    let (status, done) = post(d.port, "storage:removeRunnerImage", json!(["old-image"]), Some(TOKEN)).await;
    assert_eq!((status, done), (200, json!({ "freed": 12 })));
    assert!(!data.join("runners/old-image").exists() && data.join("runners/images/default/disk.img").exists());
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn cleans_only_confirmed_cargo_incremental_output() {
    use std::{fs, process::Command};
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().canonicalize().unwrap();
    let (data, repo, root) = (base.join("data"), base.join("repo"), base.join("linked"));
    fs::create_dir(&data).unwrap();
    fs::create_dir_all(repo.join("src")).unwrap();
    fs::write(repo.join(".gitignore"), "/target/\n/.shots/\n").unwrap();
    fs::write(repo.join("Cargo.toml"), "[package]\nname='disposable'\nversion='0.0.0'\nedition='2024'\n").unwrap();
    fs::write(repo.join("src/main.rs"), "fn main() { println!(\"disposable\"); }\n").unwrap();
    for args in [
        &["init", "-q"][..],
        &["config", "user.email", "fixture@example.com"],
        &["config", "user.name", "Fixture"],
        &["config", "commit.gpgsign", "false"],
        &["add", "."],
        &["commit", "-qm", "fixture"],
    ] {
        git(&repo, args);
    }
    git(&repo, &["worktree", "add", "-qb", "linked", root.to_str().unwrap()]);
    let head = git(&root, &["rev-parse", "HEAD"]);
    let build = || {
        let result = Command::new("cargo")
            .args(["build", "--offline"])
            .current_dir(&root)
            .env("CARGO_TARGET_DIR", root.join("target"))
            .env("CARGO_INCREMENTAL", "1")
            .output()
            .unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    };
    build();
    fs::create_dir(root.join(".shots")).unwrap();
    fs::write(root.join(".shots/keep.png"), b"fixture evidence").unwrap();
    fs::write(root.join("src/main.rs"), "fn main() { println!(\"uncommitted\"); }\n").unwrap();
    fs::write(root.join("private-notes.txt"), b"untracked work").unwrap();
    let cache = root.join("target/debug/incremental");
    let dep = fs::read_dir(&cache)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_dir())
        .flat_map(|p| fs::read_dir(p).unwrap())
        .map(|e| e.unwrap().path().join("dep-graph.bin"))
        .find(|p| p.is_file())
        .unwrap();
    let folder = dep.parent().unwrap();
    let kept = root.join("target/debug/disposable");
    let object = fs::read_dir(folder)
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().is_some_and(|ext| ext == "o"))
        .unwrap();
    let shared_object = root.join("target/debug/shared-object.o");
    fs::hard_link(&object, &shared_object).unwrap();
    let object_bytes = fs::read(&object).unwrap();
    let d = start_with(&data);
    let ws = json!({ "workspaces": [{ "id": "fixture", "name": "Fixture", "path": repo, "addedAt": 1 }] });
    assert_eq!(post(d.port, "settings:update", json!([ws]), Some(TOKEN)).await.0, 200);
    let call = |request| post(d.port, "storage:worktreeOutputs", json!([request]), Some(TOKEN));
    let preview = || call(json!({"action": "preview"}));
    let clean = |p: Value| call(json!({"action": "clean", "root": root, "token": p["offered"][0]["token"]}));
    let offered = |p: &(u16, Value)| p.1["offered"].as_array().unwrap_or_else(|| panic!("{p:?}")).len();

    assert_eq!(call(json!({"action":"available"})).await, (200, json!(true)));
    let shared_graph = root.join("target/debug/shared-graph.bin");
    fs::hard_link(&dep, &shared_graph).unwrap();
    assert_eq!(offered(&preview().await), 0);
    fs::remove_file(shared_graph).unwrap();
    let first = preview().await;
    assert_eq!(offered(&first), 1, "{first:?}");
    assert_eq!(first.1["offered"][0]["root"], json!(root));
    assert!(dep.exists()); // Preview never deletes anything.
    assert_ne!(clean(json!({"offered":[{"token":"not a preview"}]})).await.0, 200);
    let stale = preview().await;
    fs::write(folder.join("unexpected.png"), b"evidence").unwrap();
    assert_ne!(clean(stale.1).await.0, 200);
    assert!(dep.exists() && folder.join("unexpected.png").exists());
    assert_eq!(offered(&preview().await), 0);
    fs::remove_file(folder.join("unexpected.png")).unwrap();

    std::os::unix::fs::symlink(&kept, folder.join("unknown-link")).unwrap();
    assert_eq!(offered(&preview().await), 0);
    fs::remove_file(folder.join("unknown-link")).unwrap();
    let tracked = cache.join("tracked.txt");
    fs::write(&tracked, "staged").unwrap();
    git(&root, &["add", "-f", tracked.to_str().unwrap()]);
    assert_eq!(offered(&preview().await), 0);
    git(&root, &["rm", "--cached", "-f", tracked.to_str().unwrap()]);
    assert!(tracked.exists());
    fs::remove_file(tracked).unwrap();

    let fresh = preview().await;
    assert_eq!(offered(&fresh), 1);
    let mut process = Command::new("/bin/sleep").arg("60").current_dir(&root).spawn().unwrap();
    let busy = clean(fresh.1).await;
    let _ = process.kill();
    let _ = process.wait();
    assert_ne!(busy.0, 200, "{busy:?}");
    assert!(dep.exists());

    let fresh = preview().await;
    assert_eq!(offered(&fresh), 1);
    let result = clean(fresh.1.clone()).await;
    assert_eq!(result.0, 200, "{result:?}");
    assert_eq!(result.1["complete"], true, "{result:?}");
    assert!(result.1["freed"].as_u64().unwrap() > 0);
    assert!(!dep.exists() && folder.is_dir() && kept.is_file());
    assert_eq!(fs::read(&object).unwrap(), object_bytes);
    assert_eq!(fs::read(&shared_object).unwrap(), object_bytes);
    assert_ne!(clean(fresh.1).await.0, 200);
    assert_eq!(git(&root, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&root, &["branch", "--show-current"]).trim(), "linked");
    assert!(root.join(".shots/keep.png").exists() && root.join("private-notes.txt").exists());
    assert!(fs::read_to_string(root.join("src/main.rs")).unwrap().contains("uncommitted"));
    build();
    assert_eq!(Command::new(kept).output().unwrap().stdout, b"uncommitted\n");
}

/// Developer tools: a list of whatever this machine has (possibly none), and
/// cleanup refused for anything but a known cache or Docker kind, before any
/// command runs.
#[tokio::test(flavor = "multi_thread")]
async fn developer_tools_list_and_refuse_unknown_cleanups() {
    let dir = tempfile::tempdir().unwrap();
    let d = start_with(dir.path());
    let (status, usage) = post(d.port, "storage:devTools", json!([{ "refresh": true }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{usage}");
    let tools = usage["tools"].as_array().expect("tools");
    for t in tools {
        assert!(["docker", "npm", "pnpm", "uv", "pip"].contains(&t["id"].as_str().unwrap_or("")), "{t}");
    }
    for (channel, arg) in
        [("storage:cleanDevTool", "models"), ("storage:cleanDevTool", "../npm"), ("storage:dockerPrune", "system")]
    {
        let (status, refused) = post(d.port, channel, json!([arg]), Some(TOKEN)).await;
        assert_ne!(status, 200, "{channel} {arg}: {refused}");
        assert!(refused.to_string().contains("doesn't clean that"), "{channel} {arg}: {refused}");
    }
}
