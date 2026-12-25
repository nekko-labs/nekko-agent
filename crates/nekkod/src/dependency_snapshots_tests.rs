use super::*;
use serde_json::json;
use std::{
    cell::Cell,
    os::unix::fs::{PermissionsExt, symlink},
    time::Instant,
};

struct Fixture {
    dir: tempfile::TempDir,
    base: PathBuf,
    managed: PathBuf,
    node: PathBuf,
    cli: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let managed = mkdir(&base, "managed");
        let bin = mkdir(&mkdir(&base, "tools"), "bin");
        let node = bin.join("node");
        let cli = bin.join("npm-cli.js");
        fs::write(&node, []).unwrap();
        fs::write(&cli, []).unwrap();
        Self { dir, base, managed, node, cli }
    }

    fn scope() -> Scope<'static> {
        Scope {
            principal: "principal",
            profile: "profile",
            domain: "domain",
            project: "project",
            repository: "repo",
            trust_epoch: "epoch",
            registry_context: "public-only",
        }
    }

    fn toolchain(&self) -> Toolchain<'_> {
        Toolchain {
            node: &self.node,
            npm_cli: &self.cli,
            node_version: "v26.8.1",
            npm_version: "11.19.0",
            node_abi: "147",
            platform_release: "fixture-1",
            node_arch: "arm64",
            distribution: "fixture-1",
        }
    }

    fn setup(&self, scope: &Scope<'_>) -> PathBuf {
        let dir = scope_storage_root(&self.managed, scope).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        mkdir(&dir, "npm-cache")
    }

    fn context<'a>(&'a self, scope: &'a Scope<'a>, toolchain: &'a Toolchain<'a>) -> Context<'a> {
        Context { scope, toolchain, managed_root: &self.managed, reuse_allowed: true }
    }

    fn target(&self, name: &str) -> PathBuf {
        let root = mkdir(&self.base, name);
        input_files(&root, &[("package-a".into(), format!("sha512-{}", STANDARD.encode([5; 64])))], false);
        root
    }

    fn entry(&self) -> PathBuf {
        let scope = scope_storage_root(&self.managed, &Self::scope()).unwrap();
        fs::read_dir(scope.join(FORMAT)).unwrap().next().unwrap().unwrap().path()
    }
}

fn mkdir(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    dir
}

fn input_files(root: &Path, packages: &[(String, String)], native_optional: bool) {
    let mut dependencies = serde_json::Map::new();
    let mut locked = serde_json::Map::new();
    for (name, integrity) in packages {
        dependencies.insert(name.clone(), json!("1.0.0"));
        locked.insert(
            format!("node_modules/{name}"),
            json!({"version":"1.0.0",
            "resolved":format!("{REGISTRY}{name}/-/{name}-1.0.0.tgz"), "integrity":integrity,
            "hasInstallScript":true}),
        );
    }
    let mut manifest = json!({"name":"snapshot-fixture","version":"1.0.0","private":true,
        "workspaces":["packages/local"], "dependencies":dependencies,
        "scripts":{"postinstall":"touch root-script-ran"}});
    if native_optional {
        manifest["optionalDependencies"] = json!({"native-other-os":"1.0.0"});
        locked.insert(
            "node_modules/native-other-os".into(),
            json!({"version":"1.0.0", "optional":true,
            "os":["linux"], "resolved":format!("{REGISTRY}native-other-os/-/native-other-os-1.0.0.tgz"),
            "integrity":format!("sha512-{}", STANDARD.encode([1; 64]))}),
        );
    }
    let mut root_lock = manifest.clone();
    root_lock.as_object_mut().unwrap().remove("scripts");
    locked.insert("".into(), root_lock);
    locked.insert("packages/local".into(), json!({"name":"@snap/local","version":"1.0.0"}));
    locked.insert("node_modules/@snap/local".into(), json!({"resolved":"packages/local", "link":true}));
    fs::write(root.join("package.json"), manifest.to_string()).unwrap();
    fs::write(
        root.join("package-lock.json"),
        json!({"name":"snapshot-fixture", "lockfileVersion":3,"packages":locked}).to_string(),
    )
    .unwrap();
    fs::create_dir_all(root.join("packages/local")).unwrap();
    fs::write(root.join("packages/local/package.json"), r#"{"name":"@snap/local","version":"1.0.0"}"#).unwrap();
    fs::write(root.join("packages/local/index.js"), "module.exports = 'checkout';").unwrap();
}

fn simulate_install(command: Command) -> io::Result<ExitStatus> {
    use std::os::unix::process::ExitStatusExt;
    let tree = command.get_current_dir().unwrap();
    assert!(!tree.join("packages/local/index.js").exists());
    assert!(!tree.join(ROOT).exists());
    let args: Vec<_> = command.get_args().collect();
    assert_eq!(&args[1..], FLAGS);
    assert!(!command.get_envs().any(|(k, _)| k == "NODE_OPTIONS" || k == "NPM_TOKEN"));
    let modules = mkdir(tree, ROOT);
    let package = mkdir(&modules, "package-a");
    fs::write(package.join("index.js"), "module.exports = 123;").unwrap();
    symlink("../../packages/local", mkdir(&modules, "@snap").join("local")).unwrap();
    symlink("../package-a/index.js", mkdir(&modules, ".bin").join("package-a")).unwrap();
    Ok(ExitStatus::from_raw(0))
}

#[test]
fn verified_activation_is_local_and_does_not_touch_seed_or_neighbor() {
    let f = Fixture::new();
    let scope = Fixture::scope();
    f.setup(&scope);
    let toolchain = f.toolchain();
    let ctx = f.context(&scope, &toolchain);
    let clean = f.target("clean-export");
    assert_eq!(publish_offline_seed(&ctx, &clean, true, || true, simulate_install), Ok(()));
    assert!(!clean.join(ROOT).exists());
    let one = f.target("one");
    let two = f.target("two");
    assert_eq!(super::super::restore(&ctx, &one, || true), Ok(()));
    assert_eq!(super::super::restore(&ctx, &two, || true), Ok(()));
    assert_eq!(one.join("node_modules/@snap/local").canonicalize().unwrap(), one.join("packages/local"));
    let relative = "node_modules/package-a/index.js";
    let seed = f.entry().join("tree").join(relative);
    let ino = |p| fs::metadata(p).unwrap().ino();
    assert_ne!(ino(one.join(relative)), ino(seed.clone()));
    assert_ne!(ino(one.join(relative)), ino(two.join(relative)));
    fs::write(one.join(relative), "changed").unwrap();
    assert_eq!(fs::read(&seed).unwrap(), fs::read(two.join(relative)).unwrap());
    assert_eq!(super::super::restore(&ctx, &one, || true), Err(Unavailable::UnsafeInputs));
    assert_eq!(fs::read(one.join(relative)).unwrap(), b"changed");
}

#[test]
fn missing_busy_stale_and_incompatible_are_not_installs() {
    let f = Fixture::new();
    let scope = Fixture::scope();
    f.setup(&scope);
    let tools = f.toolchain();
    let ctx = f.context(&scope, &tools);
    let dest = f.target("dest");
    assert_eq!(super::super::restore(&ctx, &dest, || true), Err(Unavailable::Missing));
    let seed = f.target("seed");
    publish_offline_seed(&ctx, &seed, true, || true, simulate_install).unwrap();
    let store = Store::open(&ctx, &dest, &fs::metadata(&dest).unwrap(), false).unwrap();
    // Model a descriptor inherited by an unrelated fork before exec.
    let _inherited = store.lease.try_clone().unwrap();
    assert_eq!(super::super::restore(&ctx, &dest, || true), Err(Unavailable::Busy));
    assert_eq!(
        publish_offline_seed(&ctx, &seed, true, || true, |_| panic!("busy seed executed")),
        Err(Unavailable::Busy)
    );
    drop(store);
    let wrong_abi = Toolchain { node_abi: "999", ..f.toolchain() };
    assert_eq!(super::super::restore(&f.context(&scope, &wrong_abi), &dest, || true), Err(Unavailable::Missing));
    let other = Scope { registry_context: "different", ..Fixture::scope() };
    f.setup(&other);
    assert_eq!(super::super::restore(&f.context(&other, &tools), &dest, || true), Err(Unavailable::Missing));
    let old = File::open(f.entry()).unwrap();
    old.set_modified(SystemTime::now() - MAX_AGE - Duration::from_secs(1)).unwrap();
    assert_eq!(super::super::restore(&ctx, &dest, || true), Err(Unavailable::Missing));
    assert!(!dest.join(ROOT).exists());
}

#[test]
fn refuses_config_unsafe_sources_and_nested_installs() {
    let f = Fixture::new();
    let scope = Fixture::scope();
    let tools = f.toolchain();
    let ctx = f.context(&scope, &tools);
    let seed = f.target("export");
    let refused = || {
        assert_eq!(
            publish_offline_seed(&ctx, &seed, true, || true, |_| panic!("unsafe seed executed")),
            Err(Unavailable::UnsafeInputs)
        )
    };
    fs::write(seed.join(".git"), "gitdir: elsewhere").unwrap();
    refused();
    fs::remove_file(seed.join(".git")).unwrap();
    fs::write(seed.join("packages/local/.NPMRC"), "ignore-scripts=false").unwrap();
    refused();
    fs::remove_file(seed.join("packages/local/.NPMRC")).unwrap();
    symlink("/tmp", seed.join("escape")).unwrap();
    refused();
    fs::remove_file(seed.join("escape")).unwrap();
    mkdir(&f.base, ROOT);
    refused();
    fs::remove_dir(f.base.join(ROOT)).unwrap();
    let lockfile = seed.join("package-lock.json");
    let original = fs::read(&lockfile).unwrap();
    let mutate = |edit: fn(&mut Value)| {
        let mut lock: Value = serde_json::from_slice(&original).unwrap();
        edit(&mut lock);
        fs::write(&lockfile, lock.to_string()).unwrap();
        refused();
    };
    mutate(|lock| lock["packages"]["node_modules/@snap/local"]["resolved"] = json!("../../other"));
    mutate(|lock| lock["packages"]["node_modules/package-a"]["resolved"] = json!("https://example.test/package.tgz"));
    mutate(|lock| lock["packages"]["node_modules/package-a"]["integrity"] = json!("sha512-a"));
    mutate(|lock| {
        let dep = lock["packages"]["node_modules/package-a"].clone();
        lock["packages"]["packages/local/node_modules/package-a"] = dep;
    });
    fs::write(&lockfile, &original).unwrap();
    fs::write(f.cli.parent().unwrap().parent().unwrap().join("npmrc"), "offline=false").unwrap();
    refused();
}

#[test]
fn rejects_modified_payload_bytes_modes_and_links() {
    let f = Fixture::new();
    let scope = Fixture::scope();
    f.setup(&scope);
    let tools = f.toolchain();
    let ctx = f.context(&scope, &tools);
    publish_offline_seed(&ctx, &f.target("seed"), true, || true, simulate_install).unwrap();
    let entry = f.entry();
    let tree = entry.join("tree");
    let target = f.target("dest");
    let refused = || {
        assert_eq!(super::super::restore(&ctx, &target, || true), Err(Unavailable::Corrupt));
        assert!(!target.join(ROOT).exists());
    };
    let script = tree.join("node_modules/package-a/index.js");
    let original = fs::read(&script).unwrap();
    fs::write(&script, vec![b'x'; original.len()]).unwrap();
    refused();
    fs::write(&script, &original).unwrap();
    let mode = fs::metadata(&script).unwrap().permissions().mode();
    fs::set_permissions(&script, fs::Permissions::from_mode(mode | 0o100)).unwrap();
    refused();
    fs::set_permissions(&script, fs::Permissions::from_mode(mode)).unwrap();
    let hardlink = f.base.join("hard");
    fs::hard_link(&script, &hardlink).unwrap();
    refused();
    fs::remove_file(hardlink).unwrap();
    let bin = tree.join("node_modules/.bin/package-a");
    fs::remove_file(&bin).unwrap();
    symlink("../@snap/local/index.js", &bin).unwrap();
    refused();
    fs::remove_file(&bin).unwrap();
    symlink("../package-a/index.js", &bin).unwrap();
    let workspace = tree.join("node_modules/@snap/local");
    fs::remove_file(&workspace).unwrap();
    symlink("/tmp", &workspace).unwrap();
    refused();
    fs::remove_file(&workspace).unwrap();
    symlink("../../packages/local", &workspace).unwrap();
    fs::remove_file(entry.join("receipt.json")).unwrap();
    refused();
}

#[test]
fn checks_authorization_and_inputs_again_before_activation_or_publication() {
    let f = Fixture::new();
    let scope = Fixture::scope();
    f.setup(&scope);
    let tools = f.toolchain();
    let ctx = f.context(&scope, &tools);
    let disabled = Context { reuse_allowed: false, ..ctx };
    let seed = f.target("seed");
    let no_run = |_| panic!("unauthorized seed executed");
    assert_eq!(publish_offline_seed(&disabled, &seed, true, || true, no_run), Err(Unavailable::NotAuthorized));
    assert_eq!(publish_offline_seed(&ctx, &seed, false, || true, no_run), Err(Unavailable::NotAuthorized));
    assert_eq!(
        publish_offline_seed(
            &ctx,
            &seed,
            true,
            || true,
            |command| {
                let result = simulate_install(command);
                fs::write(seed.join("package.json"), "{}").unwrap();
                result
            }
        ),
        Err(Unavailable::InputsChanged)
    );
    let seed = f.target("seed-again");
    let current = Cell::new(true);
    assert_eq!(
        publish_offline_seed(
            &ctx,
            &seed,
            true,
            || current.get(),
            |command| {
                let status = simulate_install(command);
                current.set(false);
                status
            }
        ),
        Err(Unavailable::NotAuthorized)
    );
    assert_eq!(fs::read_dir(scope_storage_root(&f.managed, &scope).unwrap().join(FORMAT)).unwrap().count(), 0);
    publish_offline_seed(&ctx, &seed, true, || true, simulate_install).unwrap();
    let target = f.target("restore");
    current.set(true);
    assert_eq!(super::super::restore(&ctx, &target, || current.replace(false)), Err(Unavailable::NotAuthorized));
    assert!(!target.join(ROOT).exists());
    assert_eq!(
        super::super::restore(&ctx, &target, || {
            if !current.replace(true) {
                return true;
            }
            mkdir(&target, ROOT);
            fs::write(target.join(ROOT).join("canary"), "cannot replace").unwrap();
            true
        }),
        Err(Unavailable::ActivationFailed)
    );
    assert_eq!(fs::read_to_string(target.join(ROOT).join("canary")).unwrap(), "cannot replace");
    // Simulate a leftover private stage; it is not an entry and is not reused.
    let lease = Store::open(&ctx, &seed, &fs::metadata(&seed).unwrap(), false).unwrap();
    let interrupted = mkdir(&lease.root, "restore-interrupted");
    drop(lease);
    let fresh = f.target("fresh");
    super::super::restore(&ctx, &fresh, || true).unwrap();
    assert!(interrupted.is_dir());
}

// Offline benchmark. All tarballs and metadata are synthesized; no host npm
// cache/credentials or package registry is involved. Release mode is intentional.
#[test]
#[ignore = "manual APFS benchmark; requires NEKKO_BENCH_NODE and NEKKO_BENCH_NPM pointing to trusted programs"]
fn verified_restore_vs_warm_npm() {
    let mut f = Fixture::new();
    let trusted = |var| PathBuf::from(std::env::var_os(var).expect("set benchmark tool path")).canonicalize().unwrap();
    f.node = trusted("NEKKO_BENCH_NODE");
    f.cli = trusted("NEKKO_BENCH_NPM");
    let arch = std::env::consts::ARCH;
    let mut probe = Command::new(&f.node);
    let output = probe
        .env_clear()
        .current_dir(&f.base)
        .args(["-p", "JSON.stringify([process.version,process.versions.modules,process.arch,require('os').release()])"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let runtime: [String; 4] = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(runtime[2], if arch == "aarch64" { "arm64" } else { "x64" });
    let output = Command::new(&f.node).env_clear().current_dir(&f.base).arg(&f.cli).arg("--version").output().unwrap();
    assert!(output.status.success());
    let npm_version = String::from_utf8(output.stdout).unwrap();
    let tools = Toolchain {
        node_version: &runtime[0],
        node_abi: &runtime[1],
        node_arch: &runtime[2],
        platform_release: &runtime[3],
        npm_version: npm_version.trim(),
        ..f.toolchain()
    };
    eprintln!("runtime={runtime:?} npm={}", tools.npm_version);
    let scope = Fixture::scope();
    let cache = f.setup(&scope);
    let ctx = f.context(&scope, &tools);
    let clean = mkdir(&f.base, "clean");
    let source = mkdir(&f.base, "source");
    let package = mkdir(&source, "package");
    let home = mkdir(&f.base, "npm-home");
    let packages_count = 128;
    for file in 0..48 {
        fs::write(package.join(format!("asset-{file}.js")), format!("// {file}\n{}", "// fixture\n".repeat(315)))
            .unwrap();
    }
    fs::write(package.join("index.js"), "module.exports = 123;").unwrap();
    fs::write(package.join("binding.gyp"), "this is deliberately not compilable").unwrap();
    let mut packages = Vec::new();
    for i in 0..packages_count {
        let name = format!("fixture-{i}");
        fs::write(
            package.join("package.json"),
            json!({"name":name,"version":"1.0.0", "main":"index.js",
            "bin": {name.clone():"index.js"}, "scripts":{"install":"touch script-ran; exit 1"}})
            .to_string(),
        )
        .unwrap();
        let tarball = source.join(format!("{name}.tgz"));
        assert!(
            Command::new("/usr/bin/tar")
                .args(["-czf"])
                .arg(&tarball)
                .current_dir(&source)
                .arg("package")
                .status()
                .unwrap()
                .success()
        );
        let integrity = format!("sha512-{}", STANDARD.encode(sha2::Sha512::digest(fs::read(&tarball).unwrap())));
        let npm = npm_command(&tools, &source, &home, &cache);
        assert!(
            Command::new(npm.get_program())
                .arg(&f.cli)
                .args(["cache", "add", "--offline", "--logs-max=0"])
                .arg(&tarball)
                .current_dir(&source)
                .env_clear()
                .envs(npm.get_envs().filter_map(|(k, v)| v.map(|v| (k, v))))
                .status()
                .unwrap()
                .success()
        );
        packages.push((name, integrity));
    }
    input_files(&clean, &packages, true);
    let now = Instant::now();
    publish_offline_seed(&ctx, &clean, true, || true, |mut cmd| cmd.status()).unwrap();
    eprintln!("seed_ms={:.2}", now.elapsed().as_secs_f64() * 1000.0);
    eprintln!(
        "stored_bytes={} (with metadata allowance)",
        serde_json::from_slice::<Receipt>(&fs::read(f.entry().join("receipt.json")).unwrap()).unwrap().inventory.bytes
    );
    let baseline = |target: &Path| assert!(npm_command(&tools, target, &home, &cache).status().unwrap().success());
    let restore = |target: &Path| super::super::restore(&ctx, target, || true).unwrap();
    let probe_install = |target: &Path| {
        assert!(!target.join("root-script-ran").exists());
        assert!(!target.join("node_modules/fixture-0/script-ran").exists());
        assert!(!target.join("node_modules/fixture-0/build").exists());
        assert!(!target.join("node_modules/native-other-os").exists());
        let output = Command::new(&f.node)
            .env_clear()
            .current_dir(target)
            .args(["-e", "if(require('fixture-0') !== 123 || require('@snap/local') !== 'checkout') process.exit(2)"])
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output);
    };
    let mut samples = [Vec::new(), Vec::new()];
    for run in 0..9 {
        for method in [run % 2, (run + 1) % 2] {
            let target = mkdir(&f.base, &format!("run-{run}-{method}"));
            input_files(&target, &packages, true);
            let start = Instant::now();
            if method == 0 {
                baseline(&target);
            } else {
                restore(&target);
            }
            let deps = start.elapsed().as_secs_f64() * 1000.0;
            probe_install(&target);
            let passed = start.elapsed().as_secs_f64() * 1000.0;
            samples[method].push((deps, passed));
        }
    }
    eprintln!("warm npm (deps, first probe) ms = {:?}\nverified restore = {:?}", samples[0], samples[1]);
    assert!(f.dir.path().exists());
}
