//! `repo:locate` against real repositories in a temp folder: a file only on a
//! remote-tracking ref, only in another worktree, a folder with siblings, a
//! path out of the repo, a blob over the cap, a repo with no remote, and the
//! cache's bounds.

use nekko_workspace::locate::{Locator, MAX_BLOB};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        // Cache copies are read only.
        fn open(p: &Path) {
            if let Ok(rd) = std::fs::read_dir(p) {
                for e in rd.flatten() {
                    let mut perms = e.metadata().unwrap().permissions();
                    #[allow(clippy::permissions_set_readonly_false)]
                    perms.set_readonly(false);
                    let _ = std::fs::set_permissions(e.path(), perms);
                    open(&e.path());
                }
            }
        }
        open(&self.0);
        std::fs::remove_dir_all(&self.0).ok();
    }
}

fn tmp(name: &str) -> Tmp {
    let dir = std::env::temp_dir().join(format!("nekko-locate-{name}-{}", std::process::id()));
    std::fs::remove_dir_all(&dir).ok();
    std::fs::create_dir_all(&dir).unwrap();
    let real = dir.canonicalize().unwrap();
    let text = real.to_string_lossy().to_string();
    Tmp(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text)))
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn init(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    for (k, v) in [
        ("user.name", "Test"),
        ("user.email", "t@example.com"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
    ] {
        git(dir, &["config", k, v]);
    }
    write(dir, "README.md", "hi\n");
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", "init"]);
}

fn write(dir: &Path, rel: &str, text: &str) {
    let p = dir.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

fn commit_all(dir: &Path, msg: &str) {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", msg]);
}

fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

async fn locate(cache: &Path, path: &str, made: bool) -> Result<Value, String> {
    Locator::default().locate(cache, &json!({ "path": path, "made": made })).await
}

/// A repo `code/app` whose `origin/main` has `nekko-designs/` files its checkout lacks.
fn with_remote(root: &Path) -> PathBuf {
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "-q", "--bare", "-b", "main"]);
    let app = root.join("code").join("app");
    init(&app);
    git(&app, &["remote", "add", "origin", &fwd(&remote)]);
    git(&app, &["push", "-q", "origin", "main"]);
    // Another clone adds the design and sibling files, then the first fetches without merging.
    let other = root.join("other");
    git(root, &["clone", "-q", &fwd(&remote), &fwd(&other)]);
    for (k, v) in [("user.name", "Test"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")] {
        git(&other, &["config", k, v]);
    }
    write(&other, "nekko-designs/billing-design.html", "<html>billing</html>");
    write(&other, "nekko-designs/billing.css", "body{}");
    write(&other, "nekko-designs/sub/deep.txt", "deep");
    commit_all(&other, "add design");
    git(&other, &["push", "-q", "origin", "main"]);
    git(&app, &["fetch", "-q", "origin"]);
    app
}

#[tokio::test]
async fn opens_a_file_only_on_the_remote_default_branch_from_a_parent_folder_with_its_siblings() {
    let t = tmp("remote");
    let app = with_remote(&t.0);
    let cache = t.0.join("data").join("linked-files");
    let parent = t.0.join("code");
    // The chat folder is the parent of the repo; the link is relative to it.
    let asked = format!("{}/nekko-designs/billing-design.html", fwd(&parent));
    let found = locate(&cache, &asked, true).await.unwrap();
    assert_eq!(found["found"], json!(true), "{found}");
    assert_eq!(found["source"], json!("git"));
    assert_eq!(found["readOnly"], json!(true));
    assert_eq!(found["ref"], json!("origin/main"));
    assert_eq!(found["label"], json!("From origin/main, not in this folder yet"));
    let path = found["path"].as_str().unwrap();
    assert!(path.starts_with(&fwd(&cache)), "{path}");
    assert_eq!(std::fs::read_to_string(path).unwrap(), "<html>billing</html>");
    // The folder's other files came along (files only, not the subfolder), and the copy is read only.
    let dir = Path::new(path).parent().unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("billing.css")).unwrap(), "body{}");
    assert!(!dir.join("sub").exists());
    assert!(std::fs::metadata(path).unwrap().permissions().readonly());
    assert_eq!(found["folderFiles"], json!(2));
    // The repo itself was not touched.
    assert!(!app.join("nekko-designs").exists());
    assert_eq!(git(&app, &["status", "--porcelain"]), "");
    // A second look reuses the copy.
    let again = locate(&cache, &asked, true).await.unwrap();
    assert_eq!(again["path"], found["path"]);
}

#[tokio::test]
async fn a_made_file_named_by_a_wrong_folder_is_found_by_name_under_nekko_designs() {
    let t = tmp("byname");
    with_remote(&t.0);
    let cache = t.0.join("data");
    let asked = format!("{}/app/billing-design.html", fwd(&t.0.join("code")));
    let found = locate(&cache, &asked, true).await.unwrap();
    assert_eq!(found["source"], json!("git"), "{found}");
    assert!(found["path"].as_str().unwrap().ends_with("nekko-designs/billing-design.html"));
    // Not a made file: the same name is not guessed.
    let no = locate(&cache, &asked, false).await.unwrap();
    assert_eq!(no["found"], json!(false));
}

#[tokio::test]
async fn another_worktree_wins_over_git_and_the_newest_copy_wins() {
    let t = tmp("worktree");
    let app = with_remote(&t.0);
    for (name, body) in [("older", "old"), ("newer", "new")] {
        git(&app, &["worktree", "add", "-q", "-b", name, &format!(".worktrees/{name}"), "main"]);
        write(&app.join(".worktrees").join(name), "nekko-designs/wt-design.html", body);
        std::thread::sleep(std::time::Duration::from_millis(1100));
    }
    let cache = t.0.join("data");
    let asked = format!("{}/nekko-designs/wt-design.html", fwd(&t.0.join("code").join("app")));
    let found = locate(&cache, &asked, true).await.unwrap();
    assert_eq!(found["source"], json!("worktree"), "{found}");
    assert_eq!(found["label"], json!("From the worktree newer"));
    assert_eq!(found["readOnly"], json!(false));
    assert_eq!(std::fs::read_to_string(found["path"].as_str().unwrap()).unwrap(), "new");
    assert!(!cache.exists(), "a worktree hit copies nothing");
}

#[tokio::test]
async fn a_removed_worktree_path_finds_the_same_file_in_git() {
    let t = tmp("removed");
    let app = with_remote(&t.0);
    let cache = t.0.join("data");
    let asked = format!("{}/.worktrees/gone/nekko-designs/billing-design.html", fwd(&app));
    let found = locate(&cache, &asked, true).await.unwrap();
    assert_eq!(found["source"], json!("git"), "{found}");
}

#[tokio::test]
async fn falls_back_to_a_local_branch_then_the_newest_other_ref_in_order() {
    let t = tmp("order");
    let repo = t.0.join("repo");
    init(&repo);
    git(&repo, &["checkout", "-q", "-b", "side"]);
    write(&repo, "docs/a.html", "side");
    commit_all(&repo, "side");
    git(&repo, &["checkout", "-q", "main"]);
    let cache = t.0.join("data");
    let asked = format!("{}/docs/a.html", fwd(&repo));
    // No remote: only an older local branch has it.
    let found = locate(&cache, &asked, false).await.unwrap();
    assert_eq!((found["source"].clone(), found["ref"].clone()), (json!("git"), json!("side")), "{found}");
    // The local default branch wins over another ref once it has the file.
    write(&repo, "docs/a.html", "main");
    commit_all(&repo, "main");
    let found = locate(&cache, &asked, false).await.unwrap();
    // The checkout has the file now, but a link to a missing sibling still resolves by ref order.
    std::fs::remove_file(repo.join("docs/a.html")).unwrap();
    let found2 = locate(&cache, &asked, false).await.unwrap();
    assert_eq!(found2["ref"], json!("main"), "{found} {found2}");
    assert_eq!(std::fs::read_to_string(found2["path"].as_str().unwrap()).unwrap(), "main");
}

#[tokio::test]
async fn refuses_a_path_that_climbs_out_and_finds_nothing_for_a_repo_with_no_such_file() {
    let t = tmp("refuse");
    let repo = t.0.join("repo");
    init(&repo);
    let cache = t.0.join("data");
    let up = format!("{}/../../../etc/passwd", fwd(&repo));
    let r = locate(&cache, &up, false).await;
    assert!(r.is_err() || r.as_ref().unwrap()["found"] == json!(false), "{r:?}");
    assert!(locate(&cache, "", false).await.is_err());
    assert!(locate(&cache, "a\0b", false).await.is_err());
    let none = locate(&cache, &format!("{}/nothing.html", fwd(&repo)), true).await.unwrap();
    assert_eq!(none["found"], json!(false));
    assert_eq!(none["checked"]["repos"], json!(1));
    // A folder with no repo in it checks no repo.
    let bare = t.0.join("plain");
    std::fs::create_dir_all(&bare).unwrap();
    let none = locate(&cache, &format!("{}/x.html", fwd(&bare)), true).await.unwrap();
    assert_eq!(none["checked"]["repos"], json!(0));
    assert!(!cache.exists());
}

#[tokio::test]
async fn a_blob_over_the_cap_is_not_copied_and_a_big_folder_is_capped() {
    let t = tmp("caps");
    let repo = t.0.join("repo");
    init(&repo);
    let big = vec![b'x'; (MAX_BLOB + 1) as usize];
    std::fs::create_dir_all(repo.join("d")).unwrap();
    std::fs::write(repo.join("d/big.html"), &big).unwrap();
    write(&repo, "d/ok.html", "ok");
    for i in 0..230 {
        write(&repo, &format!("d/f{i:03}.txt"), "x");
    }
    commit_all(&repo, "files");
    std::fs::remove_dir_all(repo.join("d")).unwrap();
    let cache = t.0.join("data");
    let r = locate(&cache, &format!("{}/d/big.html", fwd(&repo)), false).await.unwrap();
    assert_eq!(r["found"], json!(false));
    assert_eq!(r["tooLarge"]["limit"], json!(MAX_BLOB));
    let r = locate(&cache, &format!("{}/d/ok.html", fwd(&repo)), false).await.unwrap();
    assert_eq!(r["folderCapped"], json!(true), "{r}");
    assert!(r["folderFiles"].as_u64().unwrap() <= 200);
    // The big sibling was skipped by the folder's byte cap or file cap, never the file asked for.
    assert_eq!(std::fs::read_to_string(r["path"].as_str().unwrap()).unwrap(), "ok");
}

#[tokio::test]
async fn the_cache_drops_commits_no_ref_points_at_and_stays_bounded() {
    let t = tmp("prune");
    let repo = t.0.join("repo");
    init(&repo);
    let cache = t.0.join("data");
    let mut last = String::new();
    for i in 0..3 {
        write(&repo, "d/a.html", &format!("v{i}"));
        commit_all(&repo, "v");
        std::fs::remove_file(repo.join("d/a.html")).unwrap();
        let r = locate(&cache, &format!("{}/d/a.html", fwd(&repo)), false).await.unwrap();
        assert_eq!(std::fs::read_to_string(r["path"].as_str().unwrap()).unwrap(), format!("v{i}"));
        last = r["path"].as_str().unwrap().to_string();
        git(&repo, &["checkout", "-q", "--", "."]);
    }
    // Earlier commits are no longer a ref tip: only the newest copy is kept.
    let key = std::fs::read_dir(&cache).unwrap().next().unwrap().unwrap().path();
    let commits = std::fs::read_dir(&key).unwrap().flatten().filter(|e| e.path().is_dir()).count();
    assert_eq!(commits, 1, "{last}");
}
