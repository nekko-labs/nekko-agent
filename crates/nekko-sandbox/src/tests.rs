//! The TS tests (container-sandbox.test.ts), one for one, on a scripted
//! Docker, plus the real-Docker lifecycle when `NEKKO_SANDBOX_TEST_IMAGE`
//! names a locally installed, digest-pinned image with python3.

use super::*;
use std::sync::Arc;

const IMAGE: &str = "example/sandbox@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const IMAGE_ID: &str = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// Execute the shipped helper itself, rather than the scripted Docker runner.
/// Unix CI supplies python3; Windows native tests do not claim container parity.
#[cfg(unix)]
#[test]
fn real_helper_validates_batches_before_writing() {
    let root = std::env::temp_dir().join(format!("nekko-helper-batch-{}", nekko_js::uuid()));
    std::fs::create_dir_all(&root).unwrap();
    let helper = include_str!("helper.py").replace("root='/workspace'", &format!("root={}", json!(root)));
    let call = |mut args: Value| {
        args["op"] = json!("edit");
        args["path"] = json!("source.txt");
        args["limits"] = json!({"bytes": 16 * 1024 * 1024, "files": 100});
        std::process::Command::new("python3")
            .args(["-I", "-c", &helper, &args.to_string()])
            .output()
            .expect("python3 required for helper parity")
    };
    let file = root.join("source.txt");
    for invalid in [
        json!({"edits":[]}),
        json!({"edits":null}),
        json!({"edits":[{"old_string":"one","new_string":"changed"},{"old_string":"missing","new_string":"x"}]}),
        json!({"old_string":"one","edits":[{"old_string":"one","new_string":"x"}]}),
        json!({"edits":[{"old_string":"", "new_string":"x"}]}),
        json!({"edits":[{"old_string":"one", "new_string":null}]}),
        json!({"edits":vec![json!({"old_string":"one","new_string":"one"}); 101]}),
    ] {
        std::fs::write(&file, "one\r\ntwo").unwrap();
        assert!(!call(invalid).status.success());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "one\r\ntwo");
    }
    let result = call(json!({"edits":[
        {"old_string":"one","new_string":"α"},
        {"old_string":"α","new_string":"$& $$ $` $'"}
    ]}));
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "$& $$ $` $'\r\ntwo");
    std::fs::remove_dir_all(root).unwrap();
}

#[derive(Default)]
struct State {
    calls: Vec<Vec<String>>,
    files: Vec<(String, Value)>,
    token: String,
    container: String,
    volume: String,
    bad_identity: bool,
    stopped: bool,
    fail: Option<(String, String)>,
    partial_volume_from: Option<PathBuf>,
    os: Option<String>,
    offline: bool,
    no_image: bool,
    /// What the helper's `tree` answers, instead of the files.
    tree: Option<Value>,
    /// What the helper's in-container `grep` and `glob` answer.
    scan: Option<Value>,
    /// Run the real helper over this folder, as the container's /workspace.
    helper_root: Option<PathBuf>,
}

#[derive(Default)]
struct Fake(Mutex<State>);

fn file(p: &str, text: &str) -> Value {
    json!({ "path": p, "base64": B64.encode(text), "hash": sha256(text.as_bytes()) })
}

impl Runner for Fake {
    fn run<'a>(
        &'a self,
        _exe: &'a str,
        args: &'a [String],
        _t: Duration,
        _m: u64,
    ) -> BoxFuture<'a, Result<RunResult, String>> {
        Box::pin(async move {
            let mut s = self.0.lock().unwrap();
            s.calls.push(args.to_vec());
            let a0 = args.first().map(String::as_str).unwrap_or_default();
            let a1 = args.get(1).map(String::as_str).unwrap_or_default();
            if let Some((cmd, msg)) = &s.fail
                && cmd == a0
            {
                return Err(msg.clone());
            }
            let mut out: Value = json!("");
            match (a0, a1) {
                ("info", _) => {
                    if s.offline {
                        return Err("engine unavailable".into());
                    }
                    out = json!({ "OSType": s.os.clone().unwrap_or("linux".into()), "ServerVersion": "29.0.0" });
                }
                ("image", _) => {
                    if s.no_image {
                        return Err("image unavailable".into());
                    }
                    out = json!([{ "Os": "linux", "Id": IMAGE_ID }]);
                }
                ("create", _) => {
                    let name = args[args.iter().position(|a| a == "--name").unwrap() + 1].clone();
                    s.token = name[6..].to_string();
                    s.volume = format!("nekko-{}-workspace", s.token);
                    s.container = name;
                }
                ("container", "ls") => out = json!(serde_json::to_string(&s.container).unwrap()),
                ("volume", "ls") => {
                    if let Some(dir) = &s.partial_volume_from {
                        let m: Value =
                            serde_json::from_str(&std::fs::read_to_string(dir.join("session.sandbox.json")).unwrap())
                                .unwrap();
                        s.token = m["token"].as_str().unwrap().into();
                        out = m["volume"].clone();
                    } else {
                        out = json!(s.volume.clone());
                    }
                }
                ("inspect", _) => {
                    let label = if s.bad_identity { "other".to_string() } else { s.token.clone() };
                    out = json!([{
                        "Image": IMAGE_ID, "State": { "Running": !s.stopped },
                        "Config": { "User": "1000:1000", "Labels": { "dev.nekko.sandbox": label } },
                        "HostConfig": { "NetworkMode": "none", "ReadonlyRootfs": true, "CapDrop": ["ALL"], "SecurityOpt": ["no-new-privileges"],
                            "Memory": 536870912, "MemorySwap": 536870912, "Tmpfs": { "/tmp": "rw,noexec,nosuid,nodev,size=64m" }, "PidsLimit": 128, "NanoCpus": 1000000000 },
                        "Mounts": [{ "Type": "volume", "Name": s.volume, "Destination": "/workspace", "RW": true }],
                    }]);
                }
                ("volume", "inspect") => out = json!([{ "Labels": { "dev.nekko.sandbox": s.token } }]),
                ("exec", _) if args.iter().any(|a| a == "-c") && args.last().is_some_and(|l| l.starts_with('{')) => {
                    if let Some(root) = &s.helper_root {
                        let helper = helper().replace("root='/workspace'", &format!("root={}", json!(root)));
                        let o = std::process::Command::new("python3")
                            .args(["-I", "-c", &helper, args.last().unwrap()])
                            .output()
                            .map_err(|e| e.to_string())?;
                        let (stdout, stderr) = (
                            String::from_utf8_lossy(&o.stdout).into_owned(),
                            String::from_utf8_lossy(&o.stderr).into_owned(),
                        );
                        return if o.status.success() { Ok(RunResult { stdout, stderr }) } else { Err(stderr) };
                    }
                    let q: Value = serde_json::from_str(args.last().unwrap()).unwrap();
                    let p = q["path"].as_str().unwrap_or_default().to_string();
                    match q["op"].as_str().unwrap() {
                        "write" => {
                            let b = B64.decode(q["base64"].as_str().unwrap()).unwrap();
                            s.files.retain(|(k, _)| k != &p);
                            s.files.push((p.clone(), json!({ "path": p, "base64": q["base64"], "hash": sha256(&b) })));
                            out = json!({ "written": p });
                        }
                        "snapshot" => out = Value::Array(s.files.iter().map(|(_, v)| v.clone()).collect()),
                        "read" => {
                            out = json!({ "base64": s.files.iter().find(|(k, _)| k == &p).map(|(_, v)| v["base64"].clone()) })
                        }
                        "list" => out = json!(s.files.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>()),
                        "grep" | "glob" => out = s.scan.clone().unwrap_or(json!({ "kind": "missing" })),
                        "tree" => {
                            let entry = |(k, v): &(String, Value)| {
                                let size = B64.decode(v["base64"].as_str().unwrap()).unwrap().len();
                                json!({ "path": k, "size": size, "base64": v["base64"] })
                            };
                            let under: Vec<Value> = s
                                .files
                                .iter()
                                .filter(|(k, _)| p.is_empty() || k.starts_with(&format!("{p}/")))
                                .map(entry)
                                .collect();
                            out = match (&s.tree, s.files.iter().find(|(k, _)| *k == p)) {
                                (Some(t), _) => t.clone(),
                                (None, Some(f)) => json!({ "kind": "file", "files": [entry(f)] }),
                                (None, None) if under.is_empty() && !p.is_empty() => json!({ "kind": "missing" }),
                                (None, None) => json!({ "kind": "dir", "files": under }),
                            };
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
            let stdout = match out {
                Value::String(t) => t,
                v => v.to_string(),
            };
            Ok(RunResult { stdout, stderr: String::new() })
        })
    }
}

struct Fixture {
    dir: PathBuf,
    source: PathBuf,
    fake: Arc<Fake>,
    sandbox: ContainerSandbox,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn config(dir: &Path, source: &Path) -> Config {
    Config {
        session_id: "session".into(),
        state_directory: dir.join("state"),
        source_folders: vec![source.to_string_lossy().into_owned()],
        seed_folders: vec![],
        image: IMAGE.into(),
        docker_path: Some("docker".into()),
        limits: Limits::default(),
    }
}

fn fixture(name: &str) -> Fixture {
    let base = std::env::temp_dir().join(format!("nekko-sandbox-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("source")).unwrap();
    // The temp dir may sit behind a link (macOS /var): work under its real path.
    let dir = PathBuf::from(realpath(&base).unwrap());
    let source = dir.join("source");
    std::fs::write(source.join("a.txt"), "original").unwrap();
    let fake = Arc::new(Fake::default());
    let sandbox = ContainerSandbox::new(config(&dir, &source), fake.clone()).unwrap();
    Fixture { dir, source, fake, sandbox }
}

impl Fixture {
    fn calls(&self) -> Vec<Vec<String>> {
        self.fake.0.lock().unwrap().calls.clone()
    }
    fn called(&self, a: &str, b: Option<&str>) -> bool {
        self.calls().iter().any(|c| c[0] == a && b.is_none_or(|b| c.get(1).map(String::as_str) == Some(b)))
    }
    fn reopen(&self) -> ContainerSandbox {
        ContainerSandbox::new(config(&self.dir, &self.source), self.fake.clone()).unwrap()
    }
    fn with(&self, f: impl FnOnce(&mut State)) {
        f(&mut self.fake.0.lock().unwrap());
    }
}

#[test]
fn requires_explicit_digest_pinning() {
    let f = fixture("pin");
    let mut c = config(&f.dir, &f.source);
    c.image = "python:latest".into();
    assert!(ContainerSandbox::new(c, f.fake.clone()).err().unwrap().contains("digest"));
}

#[tokio::test]
async fn copies_only_selected_plain_files_and_reuses_identity_without_pulling() {
    let f = fixture("copy");
    std::fs::create_dir_all(f.source.join(".git")).unwrap();
    std::fs::write(f.source.join(".git/secret"), "secret").unwrap();
    std::fs::create_dir_all(f.source.join("node_modules")).unwrap();
    std::fs::write(f.source.join(".env.local"), "secret").unwrap();
    f.sandbox.initialize().await.unwrap();
    let keys: Vec<String> = f.fake.0.lock().unwrap().files.iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(keys, ["folder-0/a.txt"]);
    let create = f.calls().into_iter().find(|c| c[0] == "create").unwrap();
    for arg in [
        "--pull=never",
        "--read-only",
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "no-new-privileges",
        "--tmpfs",
        "--memory",
        "--cpus",
        "--pids-limit",
    ] {
        assert!(create.iter().any(|a| a == arg), "{arg}");
    }
    assert!(!create.join(" ").contains(&*f.source.to_string_lossy()));
    let count = f.calls().len();
    let resumed = f.reopen();
    resumed.initialize().await.unwrap();
    assert!(!f.calls()[count..].iter().any(|c| c[0] == "create"));
    assert_eq!(resumed.execute("read_file", &json!({ "path": "folder-0/a.txt" })).await.unwrap(), json!("original"));
    assert!(f.calls().iter().all(|c| c[0] != "pull" && c[0] != "service"));
    resumed.destroy().await.unwrap();
    assert!(f.called("rm", None));
}

#[tokio::test]
async fn seed_folders_are_copied_once_after_the_sources_and_not_needed_to_resume() {
    let f = fixture("seed");
    let seed = f.dir.join("seed");
    std::fs::create_dir_all(seed.join(".git")).unwrap();
    std::fs::write(seed.join(".git/config"), "token").unwrap();
    std::fs::write(seed.join("README.md"), "repo").unwrap();
    let mut c = config(&f.dir, &f.source);
    c.seed_folders = vec![seed.to_string_lossy().into_owned()];
    let sandbox = ContainerSandbox::new(c.clone(), f.fake.clone()).unwrap();
    sandbox.initialize().await.unwrap();
    let keys: Vec<String> = f.fake.0.lock().unwrap().files.iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(keys, ["folder-0/a.txt", "folder-1/README.md"]);
    // The temporary clone is deleted after creation; resuming never reads it.
    std::fs::remove_dir_all(&seed).unwrap();
    let count = f.calls().len();
    let resumed = ContainerSandbox::new(c, f.fake.clone()).unwrap();
    resumed.initialize().await.unwrap();
    assert!(!f.calls()[count..].iter().any(|c| c[0] == "create"));
    // A sandbox of only a repository needs no host folder.
    let g = fixture("seed-only");
    let seed = g.dir.join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    std::fs::write(seed.join("main.rs"), "fn main() {}").unwrap();
    let mut c = config(&g.dir, &g.source);
    c.source_folders = vec![];
    c.seed_folders = vec![seed.to_string_lossy().into_owned()];
    ContainerSandbox::new(c, g.fake.clone()).unwrap().initialize().await.unwrap();
    let keys: Vec<String> = g.fake.0.lock().unwrap().files.iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(keys, ["folder-0/main.rs"]);
}

#[tokio::test]
async fn cleans_up_a_partial_creation_with_only_its_owned_volume() {
    let f = fixture("partial");
    f.with(|s| s.fail = Some(("create".into(), "creation interrupted".into())));
    assert!(f.sandbox.initialize().await.unwrap_err().contains("interrupted"));
    let state = f.dir.join("state");
    f.with(|s| {
        s.fail = None;
        s.container = String::new();
        s.partial_volume_from = Some(state);
    });
    f.reopen().destroy().await.unwrap();
    assert!(f.called("volume", Some("rm")));
    assert!(!f.called("rm", None));
}

#[tokio::test]
async fn cleans_up_stopped_resources_after_restart_without_touching_sources() {
    let f = fixture("stopped");
    f.sandbox.initialize().await.unwrap();
    f.with(|s| s.stopped = true);
    f.reopen().destroy().await.unwrap();
    assert!(f.called("rm", None));
    assert_eq!(std::fs::read_to_string(f.source.join("a.txt")).unwrap(), "original");
}

#[tokio::test]
async fn fails_closed_for_non_linux_unavailable_engine_and_missing_image() {
    for mode in ["windows", "offline", "missing"] {
        let f = fixture(&format!("closed-{mode}"));
        f.with(|s| match mode {
            "windows" => s.os = Some("windows".into()),
            "offline" => s.offline = true,
            _ => s.no_image = true,
        });
        assert!(f.sandbox.initialize().await.is_err(), "{mode}");
        assert!(!f.called("create", None), "{mode}");
    }
}

#[tokio::test]
async fn rejects_hardlinks_and_size_or_count_overflow_before_creating() {
    let f = fixture("links");
    std::fs::hard_link(f.source.join("a.txt"), f.source.join("alias.txt")).unwrap();
    assert!(f.sandbox.initialize().await.unwrap_err().contains("Links"));
    assert!(!f.called("create", None));
    std::fs::remove_file(f.source.join("alias.txt")).unwrap();
    let mut c = config(&f.dir, &f.source);
    c.limits.bytes = 2;
    assert!(ContainerSandbox::new(c, f.fake.clone()).unwrap().initialize().await.unwrap_err().contains("limit"));
    std::fs::write(f.source.join("b.txt"), "b").unwrap();
    let mut c = config(&f.dir, &f.source);
    c.limits.files = 1;
    assert!(ContainerSandbox::new(c, f.fake.clone()).unwrap().initialize().await.unwrap_err().contains("limit"));
}

#[tokio::test]
async fn rejects_unsupported_tools_and_traversal_without_host_execution() {
    let f = fixture("traversal");
    f.sandbox.initialize().await.unwrap();
    let count = f.calls().len();
    assert!(
        f.sandbox
            .execute("start_process", &json!({ "command": "echo host" }))
            .await
            .unwrap_err()
            .contains("Unsupported")
    );
    assert_eq!(f.calls().len(), count);
    for p in ["../outside", "/absolute", "folder-0/../x", "folder-0/.env", "C:\\x", "folder-0/NUL", "folder-0/x."] {
        let e = f.sandbox.execute("write_file", &json!({ "path": p, "content": "bad" })).await.unwrap_err();
        assert!(e.contains("Unsafe"), "{p}: {e}");
    }
    f.sandbox.execute("bash", &json!({ "command": "echo \"a & b\"" })).await.unwrap();
    let last = f.calls().last().unwrap().clone();
    assert_eq!(&last[..5], ["exec", "--user", "1000:1000", "--workdir", "/workspace"]);
    assert_eq!(&last[6..], ["/bin/sh", "-c", "echo \"a & b\""]);
}

#[tokio::test]
async fn rejects_container_identity_mismatch() {
    let f = fixture("identity");
    f.sandbox.initialize().await.unwrap();
    f.with(|s| s.bad_identity = true);
    assert!(f.sandbox.snapshot().await.unwrap_err().contains("isolation"));
    assert!(f.sandbox.destroy().await.unwrap_err().contains("identity"));
    assert!(!f.called("rm", None));
}

#[tokio::test]
async fn validates_hostile_exports_collisions_and_hashes() {
    let f = fixture("hostile");
    f.sandbox.initialize().await.unwrap();
    f.with(|s| s.files.push(("evil".into(), file("../outside", "bad"))));
    assert!(f.sandbox.snapshot().await.unwrap_err().contains("Unsafe"));
    f.with(|s| s.files.retain(|(k, _)| k != "evil"));
    f.with(|s| s.files.push(("collision".into(), file("folder-0/A.TXT", "bad"))));
    assert!(f.sandbox.snapshot().await.unwrap_err().contains("Invalid"));
    f.with(|s| s.files.retain(|(k, _)| k != "collision"));
    f.with(|s| {
        let mut v = file("folder-0/a.txt", "new");
        v["hash"] = json!("fake");
        s.files.retain(|(k, _)| k != "folder-0/a.txt");
        s.files.push(("folder-0/a.txt".into(), v));
    });
    assert!(f.sandbox.snapshot().await.unwrap_err().contains("hash"));
    assert_eq!(std::fs::read_to_string(f.source.join("a.txt")).unwrap(), "original");
}

#[tokio::test]
async fn denies_apply_back_without_touching_external_host_edits() {
    let f = fixture("apply");
    f.sandbox.initialize().await.unwrap();
    f.with(|s| {
        s.files.retain(|(k, _)| k != "folder-0/a.txt");
        s.files.push(("folder-0/a.txt".into(), file("folder-0/a.txt", "sandbox edit")));
        s.files.push(("folder-0/new.txt".into(), file("folder-0/new.txt", "new")));
    });
    let changes = f.sandbox.diff().await.unwrap();
    assert_eq!(changes.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(), ["folder-0/a.txt", "folder-0/new.txt"]);
    std::fs::write(f.source.join("a.txt"), "external edit").unwrap();
    assert!(f.sandbox.apply_back(&changes).unwrap_err().contains("Apply-back is disabled"));
    assert_eq!(std::fs::read_to_string(f.source.join("a.txt")).unwrap(), "external edit");
    assert!(!f.source.join("new.txt").exists());
    f.with(|s| s.files.retain(|(k, _)| k != "folder-0/a.txt"));
    let changes = f.sandbox.diff().await.unwrap();
    assert!(changes.iter().any(|c| c.path == "folder-0/a.txt" && c.after.is_none()));
    assert!(f.sandbox.apply_back(&changes).is_err());
    f.sandbox.apply_back(&[]).unwrap();
}

#[test]
fn checks_paths_like_relative_file() {
    for ok in ["a", "folder-0/a.txt", "x/.envrc", "comx", "com0", "a b"] {
        assert!(relative_file(ok).is_ok(), "{ok}");
    }
    for bad in [
        "",
        "a\\b",
        "c:",
        "/a",
        "a//b",
        "./a",
        "a/..",
        "a/.git/x",
        ".env",
        ".env.prod",
        "a.",
        "a ",
        "CON",
        "lpt1.txt",
        "com9",
        "a\u{1}",
    ] {
        assert!(relative_file(bad).is_err(), "{bad:?}");
    }
    assert!(is_pinned_image(IMAGE));
    assert!(!is_pinned_image("x@sha256:ABCDEF"));
}

/// `grep` and `glob` take the host tools' options and answer in their format
/// (#4783): the copy's files come out through the helper's `tree`, and the
/// host's search runs over them.
#[tokio::test]
async fn grep_and_glob_search_the_copy_with_the_host_tools_options() {
    let f = fixture("search");
    std::fs::create_dir_all(f.source.join("src")).unwrap();
    std::fs::write(f.source.join("b.rs"), "fn needle() {}\nfn other() {}\n").unwrap();
    std::fs::write(f.source.join("src/c.ts"), "const Needle = 1;\n").unwrap();
    std::fs::write(f.source.join(".gitignore"), "skip.txt\n").unwrap();
    std::fs::write(f.source.join("skip.txt"), "needle\n").unwrap();
    f.sandbox.initialize().await.unwrap();
    let run = |tool: &'static str, input: Value| {
        let sandbox = &f.sandbox;
        async move { sandbox.execute(tool, &input).await }
    };
    let grep = |input: Value| run("grep", input);

    // Files with matches by default; the copy's .gitignore counts; case-sensitive.
    assert_eq!(grep(json!({ "pattern": "needle" })).await.unwrap(), json!("folder-0/b.rs"));
    let q: Value = serde_json::from_str(f.calls().last().unwrap().last().unwrap()).unwrap();
    assert_eq!((q["op"].as_str(), q["path"].as_str()), (Some("tree"), Some("")));
    assert!(q["skip"].as_array().unwrap().contains(&json!("node_modules")));
    assert_eq!((q["maxFile"].as_u64(), q["sniff"].as_u64()), (Some(1_000_000), Some(8192)));
    assert_eq!(
        grep(json!({ "pattern": "needle", "-i": true })).await.unwrap(),
        json!("folder-0/b.rs\nfolder-0/src/c.ts")
    );
    assert_eq!(
        grep(json!({ "pattern": "needle", "-i": "true", "output_mode": "count" })).await.unwrap(),
        json!("folder-0/b.rs:1\nfolder-0/src/c.ts:1\n\n[2 matching lines in 2 files]")
    );
    assert_eq!(
        grep(json!({ "pattern": "needle", "output_mode": "content", "path": "folder-0", "-A": 1 })).await.unwrap(),
        json!("b.rs:1:fn needle() {}\nb.rs-2-fn other() {}")
    );
    assert_eq!(
        grep(json!({ "pattern": "other", "output_mode": "content", "-n": false, "-B": 1 })).await.unwrap(),
        json!("folder-0/b.rs-fn needle() {}\nfolder-0/b.rs:fn other() {}")
    );
    assert_eq!(
        grep(json!({ "pattern": "needle", "-i": true, "type": "ts" })).await.unwrap(),
        json!("folder-0/src/c.ts")
    );
    assert_eq!(grep(json!({ "pattern": "needle", "-i": true, "glob": "*.rs" })).await.unwrap(), json!("folder-0/b.rs"));
    assert_eq!(
        grep(json!({ "pattern": "needle", "-i": true, "head_limit": 1, "offset": 1 })).await.unwrap(),
        json!("folder-0/src/c.ts\n\n[Showing files 2-2 of 2.]")
    );
    assert_eq!(
        grep(json!({ "pattern": "needle\\(\\) \\{\\}\\nfn", "multiline": true, "output_mode": "content" }))
            .await
            .unwrap(),
        json!("folder-0/b.rs:1:fn needle() {}\nfolder-0/b.rs:2:fn other() {}")
    );
    assert_eq!(
        grep(json!({ "pattern": "fn", "output_mode": "content", "path": "folder-0/b.rs" })).await.unwrap(),
        json!("b.rs:1:fn needle() {}\nb.rs:2:fn other() {}")
    );
    assert_eq!(grep(json!({ "pattern": "absent" })).await.unwrap(), json!("(no matches)"));
    assert!(grep(json!({ "pattern": "(" })).await.unwrap_err().contains("Invalid regex"));
    assert!(grep(json!({ "pattern": "x", "type": "nope" })).await.unwrap_err().contains("Unknown file type"));
    assert_eq!(
        grep(json!({ "pattern": "x", "path": "folder-0/nope" })).await.unwrap_err(),
        "Path not found: folder-0/nope"
    );
    assert!(grep(json!({ "pattern": "x", "path": "../x" })).await.unwrap_err().contains("Unsafe"));
    for whole in [json!("."), json!("./"), json!(""), Value::Null] {
        assert_eq!(grep(json!({ "pattern": "needle", "path": whole })).await.unwrap(), json!("folder-0/b.rs"));
    }
    assert_eq!(grep(json!({ "pattern": "needle", "path": "./folder-0/" })).await.unwrap(), json!("b.rs"));

    // glob: the host's pattern language, its walk and its sorting.
    assert_eq!(run("glob", json!({ "pattern": "**/*.rs" })).await.unwrap(), json!("folder-0/b.rs"));
    assert_eq!(
        run("glob", json!({ "pattern": "*", "path": "folder-0" })).await.unwrap(),
        json!(".gitignore\na.txt\nb.rs")
    );
    assert_eq!(
        run("glob", json!({ "pattern": "*", "path": "folder-0/gone" })).await.unwrap_err(),
        "Directory not found: folder-0/gone"
    );

    // The helper's own refusal, and a path it should never send.
    f.with(|s| s.tree = Some(json!({ "error": "Too much to search" })));
    assert_eq!(grep(json!({ "pattern": "x" })).await.unwrap_err(), "Too much to search");
    f.with(|s| s.tree = Some(json!({ "kind": "dir", "files": [{ "path": "../x", "size": 1, "base64": "eA==" }] })));
    assert_eq!(grep(json!({ "pattern": "x" })).await.unwrap_err(), "Invalid sandbox search result");
}

/// The turn's Stop ends the search with what it found and a note, as on the host.
#[tokio::test]
async fn a_cancelled_turn_stops_a_sandbox_search() {
    let f = fixture("search-cancel");
    f.sandbox.initialize().await.unwrap();
    let cancel = nekko_tools::Cancel::new();
    let live = f.sandbox.execute_with("grep", &json!({ "pattern": "original" }), &cancel).await.unwrap();
    assert_eq!(live, json!("folder-0/a.txt"));
    cancel.cancel();
    for (tool, pattern) in [("grep", "original"), ("glob", "**")] {
        let out = f.sandbox.execute_with(tool, &json!({ "pattern": pattern }), &cancel).await.unwrap();
        assert!(
            out.as_str().unwrap().ends_with("[Stopped: the turn was cancelled, so these results are incomplete.]"),
            "{out}"
        );
    }
}

/// Past the sandbox's limits the copy is not sent out: the search runs inside
/// the container with pattern and path only, and says what it left out.
#[tokio::test]
async fn past_the_limits_a_search_runs_inside_the_container_and_says_so() {
    let f = fixture("search-full");
    f.sandbox.initialize().await.unwrap();
    f.with(|s| {
        s.tree = Some(json!({ "kind": "full" }));
        s.scan = Some(json!({
            "kind": "scan", "found": [["b.rs", 1, "fn needle() {}"], ["docs/c.md", 3, format!("{} needle", "x".repeat(400))]],
            "more": true, "big": 1, "stopped": false,
        }));
    });
    let out = f
        .sandbox
        .execute("grep", &json!({ "pattern": "needle", "path": "folder-0", "-i": true, "glob": "*.md" }))
        .await
        .unwrap();
    let q: Value = serde_json::from_str(f.calls().last().unwrap().last().unwrap()).unwrap();
    assert_eq!(
        (q["op"].as_str(), q["path"].as_str(), q["pattern"].as_str()),
        (Some("grep"), Some("folder-0"), Some("needle"))
    );
    assert_eq!((q["most"].as_u64(), q["budget"].as_u64()), (Some(100), Some(20)));
    let out = out.as_str().unwrap();
    let (body, notes) = out.split_once("\n\n").unwrap();
    assert_eq!(body.lines().next(), Some("b.rs:1:fn needle() {}"));
    assert!(body.lines().nth(1).unwrap().ends_with('\u{2026}') && body.len() < 360, "{body}");
    let notes: Vec<&str> = notes.lines().collect();
    assert_eq!(notes[0], "[Stopped after 100 lines; there are more.]");
    assert_eq!(notes[1], "[Not searched, over 1 MB: 1 file. Give one as the path to search it.]");
    assert!(
        notes[2].starts_with("[This path holds more than a sandbox search can send out (over 5000 files or 32 MB)"),
        "{}",
        notes[2]
    );
    assert!(notes[2].contains("a Python regular expression over every line"), "{}", notes[2]);
    assert!(
        notes[2].contains("Not applied: -i, glob.")
            && notes[2].ends_with("Give a narrower path to search with every option.]")
    );

    // glob asks only for names, and its fallback lists paths.
    f.with(|s| {
        s.scan = Some(json!({ "kind": "scan", "found": ["docs/c.md"], "more": false, "big": 0, "stopped": true }))
    });
    let out = f.sandbox.execute("glob", &json!({ "pattern": "*.md" })).await.unwrap();
    let calls = f.calls();
    let tree: Value = serde_json::from_str(calls[calls.len() - 2].last().unwrap()).unwrap();
    assert_eq!((tree["op"].as_str(), tree["names"].as_bool()), (Some("tree"), Some(true)));
    let out = out.as_str().unwrap();
    assert!(
        out.starts_with("docs/c.md\n\n[Stopped after 20s, so these results are incomplete.]\n[This path holds"),
        "{out}"
    );
    assert!(out.contains("a shell-style match (fnmatch)") && !out.contains("Not applied"), "{out}");

    // Its errors and a missing path, as the full search gives them.
    f.with(|s| s.scan = Some(json!({ "error": "Invalid regex '(': missing )" })));
    assert_eq!(
        f.sandbox.execute("grep", &json!({ "pattern": "(" })).await.unwrap_err(),
        "Invalid regex '(': missing )"
    );
    f.with(|s| s.scan = Some(json!({ "kind": "missing" })));
    assert_eq!(
        f.sandbox.execute("grep", &json!({ "pattern": "x", "path": "folder-0/gone" })).await.unwrap_err(),
        "Path not found: folder-0/gone"
    );
}

/// The real helper's `tree`, over a folder standing in for /workspace, gives
/// the same answer as the host tools searching that folder directly: every
/// option, the ignore files, and what an agent's shell can leave in the copy
/// (dependencies, another repository, a build cache, a link, a big file).
#[cfg(unix)]
#[tokio::test]
async fn real_helper_search_matches_the_host_tools_on_the_same_folder() {
    use nekko_tools::{ChatMode, SandboxMode, Severity, ToolCall, ToolContext, Workspace, approver_fn};
    let f = fixture("real-search");
    let workspace = f.dir.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    f.with(|s| s.helper_root = Some(workspace.clone()));
    let src = |rel: &str, body: &[u8]| {
        let p = f.source.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    };
    src(".gitignore", b"ignored/\n*.log\n!keep.log\n");
    src("src/.ignore", b"gen/\n");
    src("src/gen/made.rs", b"fn needle() {}\n");
    src("src/lib.rs", b"fn needle() {}\nfn other() {}\n// NEEDLE\n");
    src("src/app.ts", b"const needle = 1;\n");
    src("docs/notes.md", b"one\ntwo needle\nthree\nfour\nfive needle\n");
    src("ignored/x.rs", b"needle\n");
    src("run.log", b"needle\n");
    src("keep.log", b"needle\n");
    src("crlf.txt", b"needle\r\nnext\r\n");
    src("small.bin", b"needle\0");
    f.sandbox.initialize().await.unwrap();
    let copy = workspace.join("folder-0");
    assert_eq!(std::fs::read_to_string(copy.join("src/lib.rs")).unwrap(), "fn needle() {}\nfn other() {}\n// NEEDLE\n");
    let put = |rel: &str, body: &[u8]| {
        let p = copy.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    };
    put("node_modules/pkg/index.js", b"needle\n");
    put("vendor/repo/.git/HEAD", b"ref: refs/heads/main\n");
    put("vendor/repo/a.rs", b"needle\n");
    put("target-x/CACHEDIR.TAG", b"Signature: 8a477f597d28d172789f06886806bc55\n");
    put("target-x/a.rs", b"needle\n");
    let mut big = b"needle\n".to_vec();
    big.resize(1_000_100, b'x');
    put("big.txt", &big);
    std::os::unix::fs::symlink(copy.join("src/lib.rs"), copy.join("alias")).unwrap();

    let mut ctx = ToolContext::new(approver_fn(|_: ToolCall, _: String, _: Severity| async { true }));
    ctx.mode = ChatMode::Guardrails;
    ctx.sandbox_mode = SandboxMode::WorkspaceJail;
    let host_root = copy.to_string_lossy().into_owned();
    ctx.workspaces = vec![Workspace { id: "w".into(), path: host_root.clone() }];
    ctx.default_cwd = Some(host_root);
    let host = |tool: &str, input: &Value| {
        let call = ToolCall { id: "t".into(), name: tool.into(), input: input.clone() };
        let ctx = &ctx;
        async move {
            let r = nekko_tools::execute(&call, ctx).await;
            if r.is_error { Err(r.output) } else { Ok(json!(r.output)) }
        }
    };
    let in_sandbox = |tool: &'static str, input: &Value, path: &str| {
        let mut input = input.clone();
        input["path"] = json!(path);
        let sandbox = &f.sandbox;
        async move { sandbox.execute(tool, &input).await }
    };
    for input in [
        json!({ "pattern": "needle" }),
        json!({ "pattern": "needle", "-i": true, "output_mode": "content" }),
        json!({ "pattern": "needle", "output_mode": "count" }),
        json!({ "pattern": "needle", "output_mode": "content", "-C": 1, "-n": false }),
        json!({ "pattern": "needle", "glob": "!**/*.ts" }),
        json!({ "pattern": "needle", "type": "rust" }),
        json!({ "pattern": "needle\\(\\) \\{\\}\\nfn", "multiline": true, "output_mode": "content" }),
        json!({ "pattern": "needle", "head_limit": 2, "offset": 1 }),
        json!({ "pattern": "(" }),
    ] {
        let expected = host("grep", &input).await;
        assert!(!expected.as_ref().is_ok_and(|v| *v == json!("(no matches)")), "{input}");
        assert_eq!(in_sandbox("grep", &input, "folder-0").await, expected, "{input}");
    }
    let all = in_sandbox("grep", &json!({ "pattern": "needle" }), "folder-0").await.unwrap();
    assert_eq!(
        all,
        json!(
            "crlf.txt\ndocs/notes.md\nkeep.log\nsrc/app.ts\nsrc/lib.rs\n\n[Not searched, over 1 MB: big.txt. Give one as the path to search it.]"
        )
    );
    for pattern in [json!("**"), json!("**/*.rs"), json!("*")] {
        let input = json!({ "pattern": pattern });
        assert_eq!(in_sandbox("glob", &input, "folder-0").await, host("glob", &input).await, "{input}");
    }
    // A file given as the path is searched whatever its size.
    let input = json!({ "pattern": "needle", "output_mode": "content", "path": "big.txt" });
    let mut sandbox_input = input.clone();
    sandbox_input["path"] = json!("folder-0/big.txt");
    assert_eq!(f.sandbox.execute("grep", &sandbox_input).await, host("grep", &input).await);
    assert_eq!(f.sandbox.execute("grep", &sandbox_input).await.unwrap(), json!("big.txt:1:needle"));
    // A subfolder still honors the ignore file above it.
    assert_eq!(
        in_sandbox("grep", &json!({ "pattern": "needle" }), "folder-0/src").await.unwrap(),
        json!("app.ts\nlib.rs")
    );
}

/// The real helper past the limits: the copy is searched inside the
/// container with pattern and path only (no ignore files, Python's regex),
/// still skipping dependencies and files over 1 MB, and the note says so.
#[cfg(unix)]
#[tokio::test]
async fn real_helper_past_the_limits_searches_in_the_container() {
    let f = fixture("real-full");
    let workspace = f.dir.join("workspace");
    std::fs::create_dir_all(&workspace).unwrap();
    f.with(|s| s.helper_root = Some(workspace.clone()));
    std::fs::create_dir_all(f.source.join("docs")).unwrap();
    std::fs::write(f.source.join(".gitignore"), "b.rs\n").unwrap();
    std::fs::write(f.source.join("b.rs"), "fn needle() {}\n").unwrap();
    std::fs::write(f.source.join("docs/c.md"), "needle one\nNeedle two\n").unwrap();
    f.sandbox.initialize().await.unwrap();
    let copy = workspace.join("folder-0");
    std::fs::create_dir_all(copy.join("node_modules/pkg")).unwrap();
    std::fs::write(copy.join("node_modules/pkg/i.js"), "needle\n").unwrap();
    let mut big = b"needle\n".to_vec();
    big.resize(1_000_100, b'x');
    std::fs::write(copy.join("big.txt"), big).unwrap();
    // The same sandbox, resumed with room for only three files.
    let mut c = config(&f.dir, &f.source);
    c.limits.files = 3;
    let small = ContainerSandbox::new(c, f.fake.clone()).unwrap();
    small.initialize().await.unwrap();
    let out = small
        .execute("grep", &json!({ "pattern": "needle", "-i": true, "glob": "*.md", "path": "folder-0" }))
        .await
        .unwrap();
    let out = out.as_str().unwrap();
    assert!(
        out.starts_with(
            "b.rs:1:fn needle() {}\ndocs/c.md:1:needle one\n\n[Not searched, over 1 MB: 1 file. Give one as the path to search it.]\n[This path holds more than a sandbox search can send out (over 3 files or 32 MB)"
        ),
        "{out}"
    );
    assert!(out.contains("Not applied: -i, glob."), "{out}");
    let out = small.execute("glob", &json!({ "pattern": "*.md", "path": "folder-0" })).await.unwrap();
    assert!(out.as_str().unwrap().starts_with("docs/c.md\n\n[This path holds"), "{out}");
    assert!(small.execute("grep", &json!({ "pattern": "(" })).await.unwrap_err().starts_with("Invalid regex '('"));
    assert_eq!(
        small.execute("grep", &json!({ "pattern": "x", "path": "folder-0/gone" })).await.unwrap_err(),
        "Path not found: folder-0/gone"
    );
    // Under the limits the same sandbox searches with every option.
    assert_eq!(
        f.sandbox.execute("grep", &json!({ "pattern": "needle", "-i": true, "glob": "*.md" })).await.unwrap(),
        json!("folder-0/docs/c.md")
    );
}

/// The lifecycle against a real Docker engine and image (opt-in).
#[tokio::test]
async fn real_preinstalled_docker_image_lifecycle() {
    let Ok(image) = std::env::var("NEKKO_SANDBOX_TEST_IMAGE") else { return };
    let f = fixture("real");
    let mut c = config(&f.dir, &f.source);
    c.session_id = "real-test".into();
    c.image = image;
    c.docker_path = None;
    let sandbox = ContainerSandbox::new(c, Arc::new(ProcessRunner)).unwrap();
    sandbox.initialize().await.unwrap();
    let outcome = async {
        assert_eq!(sandbox.execute("read_file", &json!({ "path": "folder-0/a.txt" })).await?, json!("original"));
        let big = "x".repeat(50_000);
        sandbox.execute("write_file", &json!({ "path": "folder-0/large.txt", "content": big })).await?;
        assert_eq!(sandbox.execute("read_file", &json!({ "path": "folder-0/large.txt" })).await?, json!(big));
        sandbox.execute("write_file", &json!({ "path": "folder-0/b.txt", "content": "hello" })).await?;
        sandbox
            .execute("edit_file", &json!({ "path": "folder-0/b.txt", "old_string": "hello", "new_string": "world" }))
            .await?;
        assert_eq!(sandbox.execute("read_file", &json!({ "path": "folder-0/b.txt" })).await?, json!("world"));
        assert!(sandbox.execute("list_dir", &json!({})).await?.as_array().unwrap().contains(&json!("folder-0/a.txt")));
        let globbed = sandbox.execute("glob", &json!({ "pattern": "**/*.txt" })).await?;
        assert!(globbed.as_str().unwrap().lines().any(|l| l == "folder-0/b.txt"), "{globbed}");
        assert_eq!(sandbox.execute("grep", &json!({ "pattern": "world" })).await?, json!("folder-0/b.txt"));
        assert_eq!(
            sandbox.execute("grep", &json!({ "pattern": "WORLD", "-i": true, "output_mode": "content" })).await?,
            json!("folder-0/b.txt:1:world")
        );
        let shell = sandbox.execute("bash", &json!({ "command": "id -u; printf shell > folder-0/a.txt" })).await?;
        assert_eq!(shell["stdout"].as_str().unwrap().trim(), "1000");
        assert!(sandbox.apply_back(&sandbox.diff().await?).is_err());
        assert_eq!(std::fs::read_to_string(f.source.join("a.txt")).unwrap(), "original");
        assert!(!f.source.join("b.txt").exists());
        sandbox.execute("bash", &json!({ "command": "ln -s /etc/passwd folder-0/alias" })).await?;
        assert!(sandbox.snapshot().await.is_err());
        sandbox.execute("bash", &json!({ "command": "rm folder-0/alias" })).await?;
        Ok::<(), String>(())
    }
    .await;
    sandbox.destroy().await.unwrap();
    outcome.unwrap();
}
