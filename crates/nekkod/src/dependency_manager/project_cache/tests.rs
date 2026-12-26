use super::*;
use crate::dependency_manager::{SetupStates, canonical, for_command, launch, resolve};
use nekko_tools::{BashLimits, Cancel, CommandRunner, DenySet, ManagedLaunch, RunRequest, ShellRunner};
use std::fs;
use std::process::Command;

const PROJECT: &str = "dp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER: &str = "dp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const INSTALL: &str = "npm ci --offline --ignore-scripts --no-audit --no-fund";

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf, Value) {
    let temp = tempfile::tempdir_in("/private/tmp").unwrap();
    let source = temp.path().join("source");
    let profile = temp.path().join("profile");
    let package = temp.path().join("package");
    for path in [&source, &profile, &package] {
        fs::create_dir(path).unwrap();
    }
    let manifest = json!({"name":"fixture-dep", "version":"1.0.0", "scripts": {"install":"touch did-run-lifecycle"}});
    fs::write(package.join("package.json"), manifest.to_string()).unwrap();
    fs::write(package.join("index.js"), "module.exports = 'original';\n").unwrap();
    let seed = source.join("seed.tgz");
    assert!(
        Command::new("/usr/bin/tar")
            .env("COPYFILE_DISABLE", "1")
            .args(["-czf", text(&seed).unwrap(), "-C", text(temp.path()).unwrap(), "package"])
            .status()
            .unwrap()
            .success()
    );
    let package = json!({"name":"fixture-app", "version":"1.0.0", "dependencies":{"fixture-dep":"1.0.0"}});
    let integrity = format!("sha512-{}", STANDARD.encode(Sha512::digest(fs::read(&seed).unwrap())));
    let lock = json!({"name":"fixture-app", "version":"1.0.0", "lockfileVersion":3, "requires": true,
        "packages": {"": package, "node_modules/fixture-dep": {"version":"1.0.0", "hasInstallScript": true,
            "resolved": format!("{REGISTRY}fixture-dep/-/fixture-dep-1.0.0.tgz"), "integrity": integrity}}});
    fs::write(source.join(".gitignore"), "node_modules/\n").unwrap();
    fs::write(source.join("package.json"), package.to_string()).unwrap();
    fs::write(source.join("package-lock.json"), lock.to_string()).unwrap();
    git(&source, &["init", "-b", "main"]).unwrap();
    git(&source, &["add", "."]).unwrap();
    git(&source, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "fixture"])
        .unwrap();
    let settings = json!({"dependencyProjects":[{"id":PROJECT,"name":"Fixture","boundary":"group","reuse":"project","workspaceIds":["saved"]}],
        "workspaces":[{"id":"saved", "path":source, "worktreeSetup":format!("npm cache add ./seed.tgz --offline && {INSTALL}")}]});
    (temp, source, profile, settings)
}

fn checkout(settings: &Value, profile: &Path, id: &str) -> (Value, Checkout) {
    let mut session = json!({"id":id, "profileId":"fixture", "gitIsolation":true, "workspaceId":"saved"});
    assert_eq!(crate::worktrees::prepare_turn(&mut session, settings, true).unwrap().len(), 1);
    let checkout = resolve(&session, settings, profile, "saved").unwrap();
    (session, checkout)
}

async fn run(cwd: &Path, command: &str, launch: &ManagedLaunch) -> (bool, String) {
    let result = ShellRunner
        .run(RunRequest {
            command,
            cwd: text(cwd).unwrap(),
            limits: BashLimits::default(),
            cancel: &Cancel::new(),
            on_output: &|_| {},
            env: &launch.env,
            owner: None,
            confine: Some(&launch.confinement),
        })
        .await;
    (result.failure.is_none(), result.stderr)
}

#[tokio::test]
async fn offline_npm_launch_hits_across_same_project_checkouts_only() {
    // npm is an installed pilot prerequisite. Keep the Rust tests usable on
    // builders that do not ship npm, but only claim a hit where this runs.
    if !Command::new("npm").arg("--version").output().is_ok_and(|o| o.status.success()) {
        eprintln!("npm not installed; skipping the real offline npm fixture");
        return;
    }
    let (_temp, _source, profile, settings) = fixture();
    let states = SetupStates::default();
    let deny = DenySet::default();
    let (_, first) = checkout(&settings, &profile, "first");
    let (peer_chat, peer) = checkout(&settings, &profile, "peer");
    let seeded = launch(&first, &first.cwd, &profile, &deny, &states).unwrap();
    let cold = run(&first.cwd, INSTALL, &seeded.managed).await;
    assert!(!cold.0 && cold.1.contains("ENOTCACHED"), "{cold:?}");
    let setup = run(&first.cwd, s(&settings["workspaces"][0], "worktreeSetup"), &seeded.managed).await;
    assert!(setup.0, "{setup:?}");
    let (input, npm) = seeded.project_cache.unwrap();
    assert_eq!(Input::resolve(&first, &first.cwd).as_ref(), Some(&input));
    input.publish(&states.caches, &first, &npm, || true).unwrap();

    let store = states.caches.open(&first).unwrap();
    let hash = input.sha512.first().unwrap();
    let lease = store.lease_existing(input.key()).unwrap();
    let shared = lease.path().unwrap().join(hash);
    assert!(!run(&first.cwd, &format!("cat '{}'", shared.display()), &seeded.managed).await.0);
    let storage = |checkout: &Checkout, action| states.caches.action(checkout, &action).unwrap();
    let held = storage(&first, json!({"action":"clearIdle", "confirm":true}));
    assert!(held["logicalBytes"].as_u64().unwrap() > 0);
    assert!(matches!(store.lease_existing(input.key()), Err(StorageError::Busy)));
    let blocked = launch(&peer, &peer.cwd, &profile, &deny, &states).unwrap();
    assert!(!run(&peer.cwd, INSTALL, &blocked.managed).await.0);
    lease.finish().unwrap();

    let original = fs::read(&shared).unwrap();
    let scratch = npm.join("_cacache/content-v2/sha512").join(&hash[..2]).join(&hash[2..4]).join(&hash[4..]);
    fs::write(scratch, "changed cache bytes").unwrap();
    fs::write(first.cwd.join("node_modules/fixture-dep/index.js"), "changed install").unwrap();
    assert_eq!(fs::read(&shared).unwrap(), original);

    let hit =
        for_command(&peer_chat, &settings, &profile, &states, text(&peer.cwd).unwrap(), false, &deny).unwrap().unwrap();
    let outcome = run(&peer.cwd, INSTALL, &hit).await;
    assert!(outcome.0, "{outcome:?}");
    assert_eq!(
        fs::read_to_string(peer.cwd.join("node_modules/fixture-dep/index.js")).unwrap(),
        "module.exports = 'original';\n"
    );
    assert!(!peer.cwd.join("node_modules/fixture-dep/did-run-lifecycle").exists());

    for (name, project, mode, profile_dir) in [
        ("other-project", OTHER, "project", profile.clone()),
        ("private", PROJECT, "private", profile.clone()),
        ("other-profile", PROJECT, "project", profile.with_file_name("other-profile")),
    ] {
        if !profile_dir.exists() {
            fs::create_dir(&profile_dir).unwrap();
        }
        let mut other = settings.clone();
        other["dependencyProjects"][0]["id"] = json!(project);
        other["dependencyProjects"][0]["reuse"] = json!(mode);
        let (_, scope) = checkout(&other, &profile_dir, name);
        let launch = launch(&scope, &scope.cwd, &profile_dir, &deny, &states).unwrap();
        let miss = run(&scope.cwd, INSTALL, &launch.managed).await;
        assert!(!miss.0 && miss.1.contains("ENOTCACHED"), "{name}: {miss:?}");
        assert_eq!(storage(&scope, json!({"action":"storage"}))["logicalBytes"], 0);
    }

    fs::write(&shared, "corrupted seed").unwrap();
    let (_, corrupt) = checkout(&settings, &profile, "corrupt");
    let launch = launch(&corrupt, &corrupt.cwd, &profile, &deny, &states).unwrap();
    assert!(!run(&corrupt.cwd, INSTALL, &launch.managed).await.0);
    assert_eq!(storage(&first, json!({"action":"clearIdle", "confirm":true}))["logicalBytes"], 0);
    assert!(!shared.exists());
}

#[test]
fn storage_budget_persists_and_ineligible_refs_and_registry_stay_private() {
    let (_tmp, _source, profile, settings) = fixture();
    let (_, first) = checkout(&settings, &profile, "first");
    let profile = canonical(profile).unwrap();
    let stores = Stores::default();
    for input in [
        json!({"action":"setBudget", "maxBytes":0}),
        json!({"action":"clearIdle"}),
        json!({"action":"storage", "path":"/private/tmp"}),
        json!({"action":"setBudget", "maxBytes":-1, "confirm":true}),
    ] {
        assert!(stores.action(&first, &input).is_err());
    }
    let input = Input::resolve(&first, &first.cwd).unwrap();
    assert_eq!(
        stores.action(&first, &json!({"action":"setBudget", "maxBytes":0, "confirm":true})).unwrap(),
        json!({"logicalBytes":0, "maxBytes":0})
    );
    drop(stores);
    let stores = Stores::default();
    let store = stores.open(&first).unwrap();
    assert_eq!(store.status().unwrap().budget.max_bytes, 0);
    assert!(matches!(store.reserve_write(input.key(), 1), Err(StorageError::BudgetExceeded)));

    let lock = first.root.join("package-lock.json");
    git(&first.root, &["update-index", "--assume-unchanged", "package-lock.json"]).unwrap();
    let original = fs::read_to_string(&lock).unwrap();
    fs::write(&lock, original.replace("fixture-app", "changed-app")).unwrap();
    assert!(Input::resolve(&first, &first.cwd).is_none());
    fs::write(&lock, &original).unwrap();
    fs::write(first.root.join("npm-shrinkwrap.json"), &original).unwrap();
    assert!(Input::resolve(&first, &first.cwd).is_none());
    fs::remove_file(first.root.join("npm-shrinkwrap.json")).unwrap();
    git(&first.root, &["checkout", "--detach"]).unwrap();
    assert!(Input::resolve(&first, &first.cwd).is_none());
    let manifest = fs::read(first.root.join("package.json")).unwrap();
    for registry in
        ["http://registry.npmjs.org/", "https://registry.npmjs.org@private.example/", "https://private.example/"]
    {
        assert!(artifacts(&manifest, original.replace(REGISTRY, registry).as_bytes()).is_none());
    }
    assert_eq!(first.profile, profile);
}
