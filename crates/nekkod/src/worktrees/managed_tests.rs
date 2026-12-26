use super::*;
use crate::worktrees::{IDLE_AFTER, candidates, owner_in, pending, prepare_turn, remove, remove_idle};
use std::os::unix::fs::symlink;
use std::process::Command;
use std::time::{Duration, SystemTime};

struct Fixture {
    _dir: tempfile::TempDir,
    root: String,
    parent: PathBuf,
    settings: Value,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let parent = fs::canonicalize(dir.path()).unwrap();
        let root = parent.join("source repo");
        fs::create_dir(&root).unwrap();
        let root = text(&root).unwrap().to_string();
        git(&root, &["init", "-q"]).unwrap();
        git(&root, &["config", "user.email", "test@example.invalid"]).unwrap();
        git(&root, &["config", "user.name", "Fixture"]).unwrap();
        git(&root, &["config", "commit.gpgsign", "false"]).unwrap();
        git(&root, &["config", "core.autocrlf", "false"]).unwrap();
        let settings = json!({
            "workspaces": [{"id": "ws", "name": "Source", "path": root}],
            "dependencyProjects": [{"id": "project-1", "name": "Group", "boundary": "group", "reuse": "private", "workspaceIds": ["ws"]}]
        });
        let out = Self { _dir: dir, root, parent, settings };
        out.write("file.txt", "main\n");
        out.write("packages/deep/index.cjs", "module.exports = 1\n");
        out.write(".gitignore", "node_modules/\nignored/\n");
        out.git(&["add", "."]);
        out.git(&["commit", "-qm", "initial"]);
        out
    }

    fn write(&self, path: &str, text: &str) {
        let file = Path::new(&self.root).join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn git(&self, args: &[&str]) -> String {
        git(&self.root, args).unwrap()
    }

    fn run(&self, chat: &mut Value, defer: bool) -> Result<Vec<(String, Value)>, String> {
        prepare_turn(chat, &self.settings, defer)
    }

    fn remove(&self, root: &str) -> Result<Value, String> {
        remove(&self.settings, root, &|_| None)
    }
}

fn chat(id: &str) -> Value {
    json!({"id": id, "title": "Same title", "titleAuto": false, "workspaceId": "ws", "gitIsolation": true})
}

fn checkout(chat: &Value) -> &Value {
    &chat["gitWorktrees"]["ws"]
}

fn node_resolution(root: &str, resolve: bool) {
    let script = r#"
      const {createRequire} = require('node:module');
      const {resolve} = require('node:path');
      for (const file of ['probe.cjs', 'packages/deep/index.cjs']) {
        const lookup = createRequire(resolve(file));
        if (process.argv[1] === 'yes') {
          if (lookup('nekko-ancestor-canary') !== 'primary-only') process.exit(2);
        } else {
          try { lookup.resolve('nekko-ancestor-canary'); process.exit(3); }
          catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
        }
      }
    "#;
    let output = Command::new("node")
        .env_remove("NODE_PATH")
        .env_remove("NODE_OPTIONS")
        .current_dir(root)
        .args(["-e", script, if resolve { "yes" } else { "no" }])
        .output();
    let output = match output {
        Ok(output) => output,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            assert!(std::env::var_os("NEKKO_REQUIRE_NODE_TEST").is_none(), "Node is required for this fixture");
            eprintln!("Skipping real Node resolution assertions: node is not installed");
            return;
        }
        Err(e) => panic!("could not run Node: {e}"),
    };
    assert!(output.status.success(), "node failed at {root}: {output:?}");
}

#[test]
fn node_ancestor_dependency_fails_in_fresh_and_restored_checkout() {
    let f = Fixture::new();
    f.write("node_modules/nekko-ancestor-canary/index.js", "module.exports = 'primary-only';\n");
    let mut legacy = chat("legacy");
    prepare_turn(&mut legacy, &json!({"workspaces": f.settings["workspaces"]}), false).unwrap();
    let legacy_root = s(checkout(&legacy), "root").to_string();
    node_resolution(&legacy_root, true);
    assert!(f.run(&mut legacy, false).unwrap().is_empty());
    assert_eq!(s(checkout(&legacy), "root"), legacy_root);
    let mut chat = chat("managed");
    assert_eq!(f.run(&mut chat, false).unwrap().len(), 1);
    let old = checkout(&chat).clone();
    let root = s(&old, "root");
    assert!(!Path::new(root).starts_with(&f.root));
    assert_eq!(s(&old, "managedProjectId"), "project-1");
    node_resolution(root, false);
    fs::write(Path::new(root).join("file.txt"), "divergent\n").unwrap();
    git(root, &["commit", "-qam", "divergent branch"]).unwrap();
    let tip = git(root, &["rev-parse", "HEAD"]).unwrap();
    f.remove(root).unwrap();
    assert_eq!(f.git(&["rev-parse", s(&old, "branch")]), tip);
    assert!(f.run(&mut chat, true).unwrap().is_empty());
    assert!(pending(&chat));
    let plan = chat.clone();
    assert!(!Path::new(s(checkout(&chat), "root")).exists());
    assert!(f.run(&mut chat, true).unwrap().is_empty());
    assert_eq!(chat, plan);
    // Simulate interruption after the receipt but before the updated chat is saved.
    assert_eq!(f.run(&mut chat, false).unwrap().len(), 1);
    let new = s(checkout(&chat), "root");
    assert_ne!(new, root);
    assert_ne!(s(&old, "branch"), s(checkout(&chat), "branch"));
    assert_eq!(git(new, &["rev-parse", "HEAD"]).unwrap(), tip);
    node_resolution(new, false);
    let mut retry = plan;
    assert_eq!(f.run(&mut retry, false).unwrap().len(), 1);
    assert_eq!(retry, chat);
    assert!(f.run(&mut retry, false).unwrap().is_empty());
}

#[test]
fn refusing_ancestor_entries_does_not_fall_back_or_write_git_registration() {
    let f = Fixture::new();
    let marker = f.parent.join("node_modules");
    symlink(f.parent.join("not here"), &marker).unwrap();
    assert!(f.run(&mut chat("nope"), false).unwrap_err().contains("inherit dependencies"));
    assert_eq!(git_paths(&f.root).unwrap(), [f.root.as_str()]);
    assert!(!Path::new(&f.root).join(".git/nekko-worktrees").exists());
    fs::remove_file(&marker).unwrap();
    let mut chat = chat("restore");
    f.run(&mut chat, false).unwrap();
    let root = s(checkout(&chat), "root").to_string();
    f.remove(&root).unwrap();
    fs::create_dir(&marker).unwrap();
    assert!(f.run(&mut chat, true).unwrap_err().contains("inherit dependencies"));
    assert!(f.run(&mut chat, false).unwrap_err().contains("inherit dependencies"));
    assert!(!Path::new(&root).exists());
    assert_eq!(git_paths(&f.root).unwrap(), [f.root.as_str()]);
}

#[test]
fn aliases_use_saved_ids_and_must_share_placement() {
    let mut f = Fixture::new();
    let alias = f.parent.join("alias");
    symlink(Path::new(&f.root).join("packages/deep"), &alias).unwrap();
    f.settings["workspaces"].as_array_mut().unwrap().push(json!({"id": "alias", "name": "same", "path": alias}));
    let mut mixed = chat("mixed");
    mixed["supportingWorkspaceIds"] = json!(["alias"]);
    assert!(f.run(&mut mixed, false).unwrap_err().contains("same dependency project placement"));
    assert_eq!(git_paths(&f.root).unwrap(), [f.root.as_str()]);
    f.settings["dependencyProjects"][0]["workspaceIds"] = json!(["ws", "alias"]);
    let mut chat = chat("alias");
    chat["supportingWorkspaceIds"] = json!(["alias"]);
    f.run(&mut chat, false).unwrap();
    let root = s(checkout(&chat), "root").to_string();
    assert_eq!(chat["gitWorktrees"]["alias"]["root"], root);
    assert_eq!(chat["gitWorktrees"]["alias"]["path"], format!("{root}/packages/deep"));
    f.settings["dependencyProjects"][0]["workspaceIds"] = json!(["ws", "same"]);
    assert!(f.run(&mut chat, false).unwrap_err().contains("no longer belongs"));
    assert!(Path::new(&root).is_dir());
}

#[test]
fn replaced_home_and_unowned_git_registration_are_left_untouched() {
    let f = Fixture::new();
    let mut chat = chat("owned");
    f.run(&mut chat, false).unwrap();
    let root = Path::new(s(checkout(&chat), "root")).to_path_buf();
    let home = root.parent().unwrap();
    let foreign = home.join("foreign");
    f.git(&["worktree", "add", "--detach", text(&foreign).unwrap()]);
    assert!(f.remove(text(&foreign).unwrap()).is_err());
    assert!(foreign.join(".git").exists());
    let renamed = f.parent.join("old home");
    fs::rename(home, &renamed).unwrap();
    symlink(&renamed, home).unwrap();
    assert!(f.run(&mut chat, false).is_err());
    assert!(f.remove(text(&root).unwrap()).is_err());
    assert!(root.join(".git").exists());
    fs::remove_file(home).unwrap();
    fs::create_dir(home).unwrap();
    assert!(f.run(&mut chat, false).unwrap_err().contains("ownership"));
    assert!(renamed.join(root.file_name().unwrap()).join(".git").exists());
}

#[test]
fn initial_ready_receipt_recovers_and_partial_destination_is_not_adopted() {
    let f = Fixture::new();
    let mut a = chat("ready");
    let mut retry = a.clone();
    f.run(&mut a, false).unwrap();
    f.run(&mut retry, false).unwrap();
    assert_eq!(a, retry);
    let partial = chat("partial");
    let placement = Placement::open(&f.root, "project-1", "", true).unwrap();
    let (plan, ready) = placement.provision(&partial, &f.root, None, false, true, |_, _| unreachable!()).unwrap();
    assert!(!ready);
    let root = s(&plan, "root");
    let branch = s(&plan, "branch");
    f.git(&["worktree", "add", "-b", branch, root, "HEAD"]);
    let keep = Path::new(root).join("keep");
    fs::write(&keep, "unowned; leave untouched").unwrap();
    drop(placement);
    assert!(f.run(&mut partial.clone(), false).unwrap_err().contains("interrupted"));
    assert!(f.remove(root).is_err());
    assert_eq!(fs::read_to_string(keep).unwrap(), "unowned; leave untouched");
}

#[test]
fn concurrent_creation_retries_one_chat_and_does_not_share_between_chats() {
    let f = Fixture::new();
    let roots = std::thread::scope(|scope| {
        let runs: Vec<_> = ["same", "same", "other"]
            .into_iter()
            .map(|id| {
                let f = &f;
                scope.spawn(move || {
                    let mut chat = chat(id);
                    f.run(&mut chat, false).unwrap();
                    s(checkout(&chat), "root").to_string()
                })
            })
            .collect();
        runs.into_iter().map(|run| run.join().unwrap()).collect::<Vec<_>>()
    });
    assert_eq!(roots[0], roots[1]);
    assert_ne!(roots[0], roots[2]);
    assert_eq!(git_paths(&f.root).unwrap().len(), 3);
}

#[test]
fn cleanup_keeps_ignored_inputs_and_branches_and_rechecks_owned_identity() {
    let f = Fixture::new();
    let mut chat = chat("cleanup");
    f.run(&mut chat, false).unwrap();
    let root = s(checkout(&chat), "root");
    let branch = s(checkout(&chat), "branch");
    let path = Path::new(root);
    fs::create_dir(path.join("ignored")).unwrap();
    fs::write(path.join("ignored/keep"), "do not delete").unwrap();
    assert!(f.remove(root).unwrap_err().contains("ignored"));
    fs::remove_dir_all(path.join("ignored")).unwrap();
    f.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    let all = candidates(&f.settings, &|_| None);
    assert_eq!(all.len(), 1);
    assert!(all[0].made_by_chat);
    remove_idle(&all[0], SystemTime::now() + IDLE_AFTER + Duration::from_secs(1), &[], None, None, || false).unwrap();
    assert!(!path.exists());
    assert_eq!(f.git(&["rev-parse", branch]), f.git(&["rev-parse", "HEAD"]));
}

#[test]
fn managed_includes_do_not_copy_links_or_dependency_directories() {
    let f = Fixture::new();
    f.write(".worktreeinclude", "ignored/\n");
    f.write("ignored/plain", "ordinary input");
    let mut normal = chat("normal-include");
    f.run(&mut normal, false).unwrap();
    assert_eq!(
        fs::read_to_string(Path::new(s(checkout(&normal), "root")).join("ignored/plain")).unwrap(),
        "ordinary input"
    );
    symlink(f.parent.join("nowhere"), Path::new(&f.root).join("ignored/link")).unwrap();
    assert!(f.run(&mut chat("include-link"), false).unwrap_err().contains("symbolic links"));
    fs::remove_file(Path::new(&f.root).join("ignored/link")).unwrap();
    f.write("ignored/nested/node_modules/example/index.js", "never copy me");
    assert!(f.run(&mut chat("include-install"), false).unwrap_err().contains("dependency install"));
    assert_eq!(candidates(&f.settings, &|_| None).len(), 1, "interrupted copies are not owned checkouts");
}

#[test]
fn managed_stacked_restore_recovers_only_its_missing_git_registration() {
    let f = Fixture::new();
    let mut chat = chat("stacked");
    chat["gitStackParent"] = json!({"workspaceId": "ws", "branch": "parent", "sha": f.git(&["rev-parse", "HEAD"])});
    f.run(&mut chat, false).unwrap();
    let old = checkout(&chat).clone();
    let unrelated = f.parent.join("unrelated");
    f.git(&["worktree", "add", "--detach", text(&unrelated).unwrap()]);
    fs::remove_dir_all(&unrelated).unwrap();
    fs::remove_dir_all(s(&old, "root")).unwrap();
    assert_eq!(f.run(&mut chat, false).unwrap().len(), 1);
    let current = checkout(&chat);
    assert_eq!(s(current, "branch"), s(&old, "branch"));
    assert_ne!(s(current, "root"), s(&old, "root"));
    assert!(git_paths(&f.root).unwrap().contains(&text(&unrelated).unwrap().to_string()));
}

#[test]
fn profile_scope_does_not_reuse_another_profiles_receipt_and_children_share_live_parent_checkout() {
    let f = Fixture::new();
    let mut parent = chat("parent");
    parent["profileId"] = json!("one");
    let mut other = parent.clone();
    other["profileId"] = json!("two");
    f.run(&mut parent, false).unwrap();
    f.run(&mut other, false).unwrap();
    assert_ne!(s(checkout(&parent), "root"), s(checkout(&other), "root"));
    let mut child = parent.clone();
    child["id"] = json!("child");
    child["parentSessionId"] = json!("parent");
    assert!(f.run(&mut child, false).unwrap().is_empty());
    let root = s(checkout(&parent), "root");
    assert_eq!(s(checkout(&child), "root"), root);
    assert!(owner_in(&[parent.clone(), child.clone()], &["child".into()], root).unwrap().running);
    f.remove(root).unwrap();
    assert!(f.run(&mut child, false).unwrap_err().contains("Resume the parent chat"));
}
