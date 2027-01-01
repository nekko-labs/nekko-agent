use super::*;
use serde_json::json;

const PROJECT: &str = "dp_0123456789abcdef0123456789abcdef";

fn settings(reuse: &str) -> Value {
    json!({ "dependencyProjects": [{"id": PROJECT, "name":"Sample", "boundary":"group",
        "reuse": reuse, "workspaceIds":["workspace", "sibling"]}] })
}

fn member() -> Membership<'static> {
    Membership {
        principal: "person",
        profile: "profile",
        managed_project: PROJECT,
        workspace: "workspace",
        repo: "canonical-local-repo",
        trust: "reviewed",
        sources: "sealed-public-fixture",
    }
}

#[test]
fn private_legacy_ambiguous_or_mismatched_membership_cannot_form_a_scope() {
    assert_eq!(Scope::for_group(&settings("private"), member()), Err(Stop::Private));
    assert_eq!(Scope::for_group(&json!({}), member()), Err(Stop::NotManaged));
    assert_eq!(
        Scope::for_group(&settings("project"), Membership { workspace: "missing", ..member() }),
        Err(Stop::NotManaged)
    );
    assert_eq!(
        Scope::for_group(&settings("project"), Membership { managed_project: "forged", ..member() }),
        Err(Stop::NotManaged)
    );
    let mut double = settings("project");
    let row = double["dependencyProjects"][0].clone();
    double["dependencyProjects"].as_array_mut().unwrap().push(row);
    assert_eq!(Scope::for_group(&double, member()), Err(Stop::NotManaged));
}

#[test]
fn reuse_separates_identity_profile_repo_trust_and_sources_not_display_name() {
    let mut settings = settings("project");
    let scope = Scope::for_group(&settings, member()).unwrap();
    settings["dependencyProjects"][0]["name"] = json!("Renamed");
    assert_eq!(Scope::for_group(&settings, Membership { workspace: "sibling", ..member() }).unwrap(), scope);
    for other in [
        Membership { principal: "different", ..member() },
        Membership { profile: "different", ..member() },
        Membership { repo: "different", ..member() },
        Membership { trust: "different", ..member() },
        Membership { sources: "different", ..member() },
    ] {
        assert_ne!(Scope::for_group(&settings, other).unwrap(), scope);
    }
}

struct Gate {
    approval: AtomicBool,
    idle: AtomicBool,
}

impl Policy for Gate {
    fn approved(&self, r: &Request) -> bool {
        r.approval == "user-click" && r.revision == "immutable-fixture" && self.approval.load(Ordering::Acquire)
    }
    fn idle(&self) -> bool {
        self.idle.load(Ordering::Acquire)
    }
}

fn gate() -> Arc<Gate> {
    Arc::new(Gate { approval: true.into(), idle: true.into() })
}

pub(super) fn request(source: PathBuf) -> Request {
    Request {
        scope: Scope::for_group(&settings("project"), member()).unwrap(),
        approval: "user-click".into(),
        checkout: "managed-fixture".into(),
        revision: "immutable-fixture".into(),
        source,
        vendor: None,
        purpose: Purpose::Compile,
        cache: Cache::Off,
    }
}

fn absent_tools() -> Tools {
    Tools {
        build_identity: "test".into(),
        rust_toolchain: "/missing".into(),
        clang: "/missing".into(),
        linker: "/missing".into(),
        sdk: "/missing".into(),
        sccache: None,
    }
}

#[test]
fn no_consent_means_no_store_and_no_process() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("store");
    let service = Service::new(root.clone(), absent_tools(), gate());
    let mut job = request(tmp.path().join("source"));
    job.revision = "moved-ref".into();
    assert!(matches!(service.start(job), Err(Stop::NotApproved)));
    assert!(!root.exists());
}

#[cfg(not(target_os = "macos"))]
#[test]
fn unsupported_hosts_do_not_touch_the_store() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("store");
    let service = Service::new(root.clone(), absent_tools(), gate());
    assert!(matches!(service.start(request(tmp.path().join("source"))), Err(Stop::Unsupported)));
    assert!(!root.exists());
}

#[cfg(target_os = "macos")]
mod real {
    use super::*;
    use std::{
        fs,
        path::Path,
        process::Command,
        time::{Duration, Instant},
    };

    fn tool(program: &str, args: &[&str]) -> Option<PathBuf> {
        let output = Command::new(program).args(args).output().ok()?;
        if !output.status.success() {
            return None;
        }
        fs::canonicalize(std::str::from_utf8(&output.stdout).ok()?.trim()).ok()
    }

    fn tools() -> Option<Tools> {
        Some(Tools {
            build_identity: "test-rustc-and-sdk".into(),
            rust_toolchain: tool("rustc", &["--print", "sysroot"])?,
            clang: tool("/usr/bin/xcrun", &["--find", "clang"])?,
            linker: tool("/usr/bin/xcrun", &["--find", "ld"])?,
            sdk: tool("/usr/bin/xcrun", &["--show-sdk-path"])?,
            sccache: std::env::var_os("NEKKO_RUST_WARM_SCCACHE").map(|p| fs::canonicalize(p).unwrap()),
        })
    }

    fn fixture(source: &Path) {
        fs::create_dir_all(source.join("src")).unwrap();
        fs::create_dir_all(source.join("dep/src")).unwrap();
        fs::write(source.join("Cargo.toml"), "[package]\nname='example-main'\nversion='0.1.0'\nedition='2024'\n[dependencies]\nexample-dep={path='dep'}\n[profile.dev.package.example-dep]\nincremental=false\n").unwrap();
        fs::write(source.join("Cargo.lock"), "version = 4\n[[package]]\nname='example-main'\nversion='0.1.0'\ndependencies=['example-dep']\n[[package]]\nname='example-dep'\nversion='0.1.0'\n").unwrap();
        fs::write(source.join("src/lib.rs"), "#[test] fn check() { assert_eq!(example_dep::answer(), 42); }\n")
            .unwrap();
        fs::write(source.join("dep/Cargo.toml"), "[package]\nname='example-dep'\nversion='0.1.0'\nedition='2024'\n")
            .unwrap();
        fs::write(source.join("dep/src/lib.rs"), "pub fn answer() -> u32 { 42 }\n").unwrap();
    }

    fn paths() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(tmp.path()).unwrap();
        (tmp, path.join("store"), path.join("source"))
    }

    #[tokio::test]
    async fn runs_an_offline_compile_and_never_runs_the_tests() {
        let Some(tools) = tools() else {
            eprintln!("Xcode/Rust not available; skipped native fixture");
            return;
        };
        let (_tmp, root, source) = paths();
        fixture(&source);
        fs::write(source.join("src/lib.rs"), "#[test] fn must_not_run() { panic!(\"not executed\"); }").unwrap();
        let service = Service::new(root.clone(), tools, gate());
        let start = Instant::now();
        let state = service.start(request(source.clone())).unwrap().wait().await;
        eprintln!("unwrapped compile: {:?}", start.elapsed());
        assert_eq!(state, State::Compiled { cache_hits: None });
        assert!(!source.join("target").exists());
        assert!(fs::read_dir(&root).unwrap().all(|e| {
            let e = e.unwrap();
            !e.file_type().unwrap().is_dir() || fs::read_dir(e.path()).unwrap().next().is_none()
        }));
    }

    #[tokio::test]
    async fn build_scripts_proc_macros_and_missing_lock_are_rejected() {
        let Some(tools) = tools() else {
            eprintln!("Xcode/Rust not available; skipped native fixture");
            return;
        };
        let (_tmp, root, source) = paths();
        fixture(&source);
        let service = Service::new(root, tools, gate());
        let r = request(source.clone());
        fs::write(source.join("dep/build.rs"), "compile_error!(\"not allowed\");").unwrap();
        assert_eq!(service.start(r.clone()).unwrap().wait().await, State::Stopped(Stop::ScriptOrMacro));
        fs::remove_file(source.join("dep/build.rs")).unwrap();
        let manifest = source.join("dep/Cargo.toml");
        let content = fs::read_to_string(&manifest).unwrap();
        fs::write(&manifest, format!("{content}\n[lib]\nproc-macro=true\n")).unwrap();
        assert_eq!(service.start(r.clone()).unwrap().wait().await, State::Stopped(Stop::ScriptOrMacro));
        fs::remove_file(source.join("Cargo.lock")).unwrap();
        assert_eq!(service.start(r).unwrap().wait().await, State::Stopped(Stop::InvalidInput));
    }

    #[tokio::test]
    async fn cancellation_and_dedup_do_not_expose_a_different_checkouts_job() {
        let Some(tools) = tools() else {
            eprintln!("Xcode/Rust not available; skipped native fixture");
            return;
        };
        let (_tmp, root, source) = paths();
        fixture(&source);
        let gate = gate();
        let service = Service::new(root, tools, gate.clone());
        let r = request(source);
        let first = service.start(r.clone()).unwrap();
        let second = service.start(r.clone()).unwrap();
        assert!(first.state.same_channel(&second.state));
        let other = Request { checkout: "different".into(), ..r.clone() };
        assert!(matches!(service.start(other), Err(Stop::Busy)));
        while first.state() == State::Starting {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(first.state(), State::Running);
        gate.approval.store(false, Ordering::Release);
        assert_eq!(second.wait().await, State::Stopped(Stop::NotApproved));
        gate.approval.store(true, Ordering::Release);
        let again = service.start(r).unwrap();
        let canceled = Instant::now();
        service.cancel_active().unwrap();
        assert_eq!(again.wait().await, State::Stopped(Stop::Canceled));
        eprintln!("explicit cancel: {:?}", canceled.elapsed());
    }

    #[tokio::test]
    async fn optional_sccache_reuses_only_eligible_artifacts_and_not_another_scope() {
        let Some(tools) = tools().filter(|t| t.sccache.is_some()) else {
            eprintln!("Set NEKKO_RUST_WARM_SCCACHE to test the real optional compiler cache");
            return;
        };
        let (_tmp, root, source) = paths();
        fixture(&source);
        let gate = gate();
        let service = Service::new(root, tools, gate.clone());
        let plain = request(source);
        let before = Instant::now();
        assert_eq!(service.start(plain.clone()).unwrap().wait().await, State::Compiled { cache_hits: None });
        eprintln!("matched no wrapper: {:?}", before.elapsed());
        gate.idle.store(false, Ordering::Release);
        let warm = Request { purpose: Purpose::Warm, cache: Cache::Local, ..plain.clone() };
        assert!(matches!(service.start(warm.clone()), Err(Stop::NotIdle)));
        gate.idle.store(true, Ordering::Release);
        let preempted = service.start(warm.clone()).unwrap();
        let until = Instant::now() + Duration::from_secs(3);
        while preempted.state() == State::Starting && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(preempted.state(), State::Running);
        assert!(matches!(service.start(plain.clone()), Err(Stop::Busy)));
        assert_eq!(preempted.wait().await, State::Stopped(Stop::Canceled));

        let start = Instant::now();
        assert_eq!(service.start(warm).unwrap().wait().await, State::Compiled { cache_hits: Some(0) });
        eprintln!("wrapped cold warm job: {:?}", start.elapsed());
        let r = Request { cache: Cache::Local, ..plain };
        let start = Instant::now();
        let state = service.start(r.clone()).unwrap().wait().await;
        eprintln!("wrapped repeat compile: {:?}; {state:?}", start.elapsed());
        assert!(matches!(state, State::Compiled { cache_hits: Some(n) } if n > 0));
        let other =
            Scope::for_group(&settings("project"), Membership { trust: "different trust", ..member() }).unwrap();
        assert_eq!(
            service.start(Request { scope: other, ..r }).unwrap().wait().await,
            State::Compiled { cache_hits: Some(0) }
        );
    }
}
