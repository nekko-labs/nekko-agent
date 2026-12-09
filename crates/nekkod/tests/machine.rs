//! The real daemon serves the machine channels itself: with no TS backend at
//! all, `gpu:stats`, `system:stats`, `machine:readiness`, `machine:profile` and
//! `machine:recommendations` still answer, and `resource:queue` reads its gate
//! from the data directory.

use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};

const TOKEN: &str = "machine-test-token-0123456789";

struct Daemon {
    child: Child,
    port: u16,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn start(data_dir: &std::path::Path) -> Daemon {
    let config = json!({ "token": TOKEN, "allowedOrigins": ["null"], "dataDir": data_dir });
    let mut child = Command::new(env!("CARGO_BIN_EXE_nekkod"))
        .env("NEKKO_FILE_VAULT", "1")
        .arg("--config-stdin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("nekkod starts");
    // The config is the first line of stdin; stdin stays open (its end stops the daemon).
    std::io::Write::write_all(child.stdin.as_mut().unwrap(), format!("{config}\n").as_bytes()).unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = lines.next().expect("a ready line").unwrap();
    let ready: Value = serde_json::from_str(line.strip_prefix("NEKKOD_READY ").expect("ready prefix")).unwrap();
    std::thread::spawn(move || for _ in lines {});
    Daemon { child, port: ready["port"].as_u64().unwrap() as u16 }
}

async fn post(port: u16, channel: &str, args: Value) -> (u16, Value) {
    let res = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/api/{channel}"))
        .bearer_auth(TOKEN)
        .json(&json!({ "args": args }))
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    (status, res.json().await.unwrap_or(Value::Null))
}

#[tokio::test(flavor = "multi_thread")]
async fn machine_channels_are_served_without_a_backend() {
    let dir = std::env::temp_dir().join(format!("nekkod-machine-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let d = start(&dir);

    let (status, sys) = post(d.port, "system:stats", json!([])).await;
    assert_eq!(status, 200, "{sys}");
    if !cfg!(target_os = "macos") {
        // macOS answers null when vm_stat is unavailable; elsewhere RAM always reads.
        assert!(sys["cpuCores"].as_u64().unwrap() > 0, "{sys}");
        assert!(sys["memTotalMB"].as_f64().unwrap() > 0.0, "{sys}");
        let pct = sys["cpuPct"].as_f64().unwrap();
        assert!((0.0..=100.0).contains(&pct), "{sys}");
    }

    // A machine may have no GPU at all; the answer is still the daemon's.
    let (status, gpu) = post(d.port, "gpu:stats", json!([])).await;
    assert_eq!(status, 200, "{gpu}");
    assert!(gpu.is_null() || gpu["devices"].is_array(), "{gpu}");

    let (status, report) = post(d.port, "machine:readiness", json!(["ja"])).await;
    assert_eq!(status, 200, "{report}");
    assert_eq!(report["roles"].as_array().unwrap().len(), 4, "{report}");
    assert!(report["catalogVersion"].is_string(), "{report}");
    // The data dir's volume was measured.
    assert!(report["combined"]["diskFreeBytes"].as_f64().unwrap() > 0.0, "{report}");

    // The profile is probed once and saved; the next answer is the saved one.
    let (status, profile) = post(d.port, "machine:profile", json!([])).await;
    assert_eq!(status, 200, "{profile}");
    assert_eq!(profile["format"], json!(2), "{profile}");
    assert!(profile["ramBytes"].as_f64().unwrap() > 0.0, "{profile}");
    assert!(profile["diskFreeBytes"].as_f64().unwrap() > 0.0, "{profile}");
    assert!(dir.join("machine-profile.json").is_file());
    let (_, again) = post(d.port, "machine:profile", json!([])).await;
    assert_eq!(again["probedAt"], profile["probedAt"], "answered from the saved profile");
    let (_, fresh) = post(d.port, "machine:profile", json!([{ "refresh": true }])).await;
    assert!(fresh["probedAt"].as_u64() >= profile["probedAt"].as_u64(), "{fresh}");

    // Whatever this machine is, every task gets a pick from the bundled feed.
    let (status, recs) = post(d.port, "machine:recommendations", json!([])).await;
    assert_eq!(status, 200, "{recs}");
    assert!(recs["feedVersion"].is_string(), "{recs}");
    let tasks = recs["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 5, "{recs}");
    for t in tasks {
        assert!(t["pick"]["modelId"].is_string(), "{t}");
    }
    // The first answer has nothing to compare with: no nudges, and the picks are remembered.
    assert_eq!(recs["nudges"], json!([]), "{recs}");
    assert!(dir.join("recommendations-seen.json").is_file());
    // A model page's builds: the feed's own file and one it has never seen.
    let builds = json!([{ "repo": "unsloth/Qwen3.5-4B-GGUF", "name": "Qwen3.5 4B", "builds": [
        { "file": "Qwen3.5-4B-Q4_K_M.gguf", "quant": "Q4_K_M", "sizeBytes": 2_740_000_000u64 },
        { "file": "Qwen3.5-4B-Q8_0.gguf", "quant": "Q8_0", "sizeBytes": 4_480_000_000u64 },
        { "file": "Qwen3.5-4B-weird.gguf", "quant": "weird", "sizeBytes": 0 } ] }]);
    let (status, est) = post(d.port, "machine:speedEstimates", builds).await;
    assert_eq!(status, 200, "{est}");
    assert_eq!(est["reply"]["replyTokens"], json!(500.0), "{est}");
    assert!(est["estimates"].get("Qwen3.5-4B-weird.gguf").is_none(), "no size, no figure: {est}");
    // A machine whose GPU the table does not list may have no figure; any it has is whole.
    if let Some(e) = est["estimates"].get("Qwen3.5-4B-Q4_K_M.gguf") {
        assert!(e["tokensPerSecond"].as_f64().unwrap() > 0.0, "{e}");
        assert!(e["detail"]["reply"].is_object(), "{e}");
    }
    let (status, bad) = post(d.port, "machine:speedEstimates", json!([{ "nope": 1 }])).await;
    assert_ne!(status, 200, "{bad}");
    let (status, ok) = post(d.port, "machine:dismissNudge", json!(["code"])).await;
    assert_eq!((status, ok), (200, json!({ "ok": true })));

    // Whether someone is using this machine: input, power and heat, judged.
    let (status, act) = post(d.port, "activity:state", json!([])).await;
    assert_eq!(status, 200, "{act}");
    assert!(act["idleAfterSeconds"].as_f64().unwrap() > 0.0, "{act}");
    assert!(act["present"].is_array() && act["strain"].is_array(), "{act}");
    let (_, strict) = post(d.port, "activity:state", json!([{ "idleAfterSeconds": 1e9 }])).await;
    assert_eq!(strict["idleAfterSeconds"], json!(1e9), "the threshold asked for: {strict}");
    // A Mac always has input to read; a Windows runner's service session may not.
    if cfg!(target_os = "macos") {
        assert!(act["idleSeconds"].as_f64().unwrap() >= 0.0, "{act}");
        assert_eq!(act["headless"], json!(false), "{act}");
    }

    // Whether a full-screen app (a game) is in front: a state, never which app.
    let (status, fs) = post(d.port, "activity:fullscreen", json!([])).await;
    assert_eq!(status, 200, "{fs}");
    let state = fs["state"].as_str().unwrap_or_default();
    assert!(["free", "d3dFullscreen", "busy", "presentation"].contains(&state), "{fs}");
    assert_eq!(fs["quiet"], json!(state == "d3dFullscreen"), "{fs}");
    assert_eq!(fs.as_object().map(|o| o.len()), Some(2), "{fs}");
    if !cfg!(windows) {
        assert_eq!(fs, json!({ "quiet": false, "state": "free" }));
    }

    // Booted simulators (#2814): a list, possibly empty, each device with its
    // CPU, and an unknown one refused rather than acted on.
    let (status, sims) = post(d.port, "simulators:state", json!([])).await;
    assert_eq!(status, 200, "{sims}");
    for dev in sims["devices"].as_array().expect("devices") {
        assert!(dev["id"].is_string() && dev["cpuPct"].is_number() && dev["upSecs"].is_number(), "{dev}");
        assert!(["ios", "android"].contains(&dev["kind"].as_str().unwrap_or_default()), "{dev}");
    }
    let (status, gone) = post(d.port, "simulators:shutdown", json!(["no-such-device"])).await;
    assert_ne!(status, 200, "{gone}");

    // What Nekko runs (#4008): the daemon is the service; a terminal the user
    // opened is listed as that terminal, with its shell; Stop ends it; a
    // process Nekko did not start is refused. (A chat's terminal needs a saved
    // chat; build() is unit-tested for chats.)
    let (status, listed) = post(d.port, "processes:list", json!([])).await;
    assert_eq!(status, 200, "{listed}");
    let service = &listed["view"]["service"];
    assert!(service["count"].as_u64().unwrap_or(0) >= 1 && service["bytes"].as_u64().unwrap_or(0) > 0, "{listed}");
    assert!(listed["view"].get("window").is_none(), "no window outside the desktop app: {listed}");
    let (status, term) = post(d.port, "terminal:create", json!([{ "cols": 80, "rows": 24 }])).await;
    assert_eq!(status, 200, "{term}");
    let mut chat = Value::Null;
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let (_, listed) = post(d.port, "processes:list", json!([])).await;
        if let Some(g) = listed["view"]["groups"]
            .as_array()
            .and_then(|g| g.iter().find(|g| g["owner"]["kind"] == "terminal" && g["owner"]["id"] == term["id"]))
        {
            chat = g.clone();
            break;
        }
    }
    let shell = chat["processes"].as_array().and_then(|p| p.iter().find(|r| r["root"] == json!(true))).cloned();
    let shell = shell.unwrap_or_else(|| panic!("the terminal's shell is listed under it: {chat}"));
    let (status, stopped) = post(d.port, "processes:stop", json!([{ "pid": shell["pid"] }])).await;
    assert_eq!(status, 200, "{stopped}");
    assert_eq!(stopped["ok"], json!(true), "{stopped}");
    let (status, refused) = post(d.port, "processes:stop", json!([{ "pid": std::process::id() }])).await;
    assert_ne!(status, 200, "the test itself is not Nekko's to stop: {refused}");

    // Served pages (#2824): a list, each an address on this computer. The app
    // that started the daemon (here, this test) is never one of them, even
    // while it serves a page.
    let page = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let page_port = page.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in page.incoming().flatten() {
            let mut stream = stream;
            let mut buf = [0u8; 1024];
            let _ = std::io::Read::read(&mut stream, &mut buf);
            let _ = std::io::Write::write_all(
                &mut stream,
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<title>Own page</title>",
            );
        }
    });
    let (status, served) = post(d.port, "servers:list", json!([])).await;
    assert_eq!(status, 200, "{served}");
    for site in served["servers"].as_array().expect("servers") {
        let url = site["url"].as_str().unwrap_or_default();
        assert!(url.starts_with("http://localhost:") || url.starts_with("http://[::1]:"), "{site}");
        assert!(site["port"].is_u64(), "{site}");
        assert_ne!(site["port"].as_u64(), Some(page_port as u64), "{site}");
        assert_ne!(site["port"].as_u64(), Some(d.port as u64), "{site}");
    }

    // Low memory: the level, and with detail, the daemon's own share and the
    // biggest app. Closing is refused for Nekko and the system.
    let (status, mem) = post(d.port, "memory:state", json!([{ "detail": true }])).await;
    assert_eq!(status, 200, "{mem}");
    assert!(["ok", "low", "critical"].contains(&mem["level"].as_str().unwrap_or_default()), "{mem}");
    assert!(mem["totalBytes"].as_u64().unwrap() > 0 && mem["nekkoBytes"].as_u64().unwrap() > 0, "{mem}");
    // What shutting the local models down would free: none loaded here.
    let (status, models) = post(d.port, "engine:memory", json!([])).await;
    assert_eq!((status, models), (200, json!({ "models": 0, "busy": 0, "bytes": 0 })));
    for name in ["nekkod", "explorer", ""] {
        let (status, closed) = post(d.port, "memory:closeApp", json!([name])).await;
        assert_eq!((status, closed["ok"].clone()), (200, json!(false)), "{name}: {closed}");
    }

    let (status, body) = post(d.port, "resource:queue", json!(["list", {}])).await;
    assert_eq!((status, body["error"].clone()), (400, json!("Resource queue experiment is disabled")));

    drop(d);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fake Gradle daemon (#4243): a program whose command line names Gradle's
/// daemon class, started from a terminal through `cmd /c start`, so the
/// `cmd` that started it exits at once and it outlives its parent, as a real
/// Gradle daemon outlives its client.
#[cfg(windows)]
const FAKE_GRADLE: &str = "cmd /c start \"\" /b powershell -NoProfile -Command \"Start-Sleep 600; [void]'org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.9 '\"";

/// The fake Gradle daemon's row and the group it is in, once listed.
#[cfg(windows)]
async fn find_gradle(port: u16) -> Option<(Value, Value)> {
    let mut last = Value::Null;
    for _ in 0..60 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let (_, listed) = post(port, "processes:list", json!([])).await;
        last = listed.clone();
        let view = &listed["view"];
        let groups = view["groups"].as_array().cloned().unwrap_or_default();
        let service = json!({ "owner": null, "processes": view["service"]["processes"] });
        for g in groups.iter().chain([&service]) {
            if let Some(row) = g["processes"].as_array().and_then(|p| p.iter().find(|r| r["build"]["tool"] == "gradle"))
            {
                return Some((row.clone(), g.clone()));
            }
        }
    }
    eprintln!("processes:list said: {last}");
    None
}

/// A build daemon whose parent exited is still the terminal's (its environment
/// names it), says what it is and how long it has idled, and stops.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn an_orphaned_build_daemon_is_traced_to_its_terminal_and_stops() {
    let dir = std::env::temp_dir().join(format!("nekkod-builds-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let d = start(&dir);
    let (status, term) = post(d.port, "terminal:create", json!([{ "cols": 80, "rows": 24 }])).await;
    assert_eq!(status, 200, "{term}");
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    let (status, ran) = post(d.port, "terminal:run", json!([term["id"], FAKE_GRADLE])).await;
    assert_eq!(status, 200, "{ran}");
    // Read nothing until the cmd that started it has exited, so no listing ever
    // saw its parent: only its environment can name the terminal.
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    let (row, group) = find_gradle(d.port).await.expect("the fake Gradle daemon is listed");
    assert_eq!(
        row["build"],
        json!({ "family": "android", "tool": "gradle", "label": "Gradle daemon 9.9", "stoppable": true })
    );
    assert!(row["idleSecs"].is_u64(), "{row}");
    assert_eq!(group["owner"]["kind"], "terminal", "its terminal, not the service: {group}");
    assert_eq!(group["owner"]["id"], term["id"], "{group}");
    let (status, stopped) = post(d.port, "processes:stop", json!([{ "pid": row["pid"] }])).await;
    assert_eq!((status, stopped["ok"].clone()), (200, json!(true)), "{stopped}");
    drop(d);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Auto stop ends a build daemon idle for the minutes set. Takes over a minute.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "waits a minute for the daemon to idle: run with --ignored"]
async fn auto_stop_ends_an_idle_build_daemon() {
    let dir = std::env::temp_dir().join(format!("nekkod-autostop-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // SAFETY: set before the daemon (a child process) starts; nothing else reads it here.
    unsafe { std::env::set_var("NEKKO_BUILD_AUTO_STOP_EVERY_MS", "2000") };
    let d = start(&dir);
    let (status, _) = post(d.port, "settings:update", json!([{ "buildAutoStopMinutes": 1 }])).await;
    assert_eq!(status, 200);
    let (_, term) = post(d.port, "terminal:create", json!([{ "cols": 80, "rows": 24 }])).await;
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    post(d.port, "terminal:run", json!([term["id"], FAKE_GRADLE])).await;
    let (row, _) = find_gradle(d.port).await.expect("the fake Gradle daemon is listed");
    let pid = row["pid"].as_u64().unwrap();
    let started = std::time::Instant::now();
    let gone = loop {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let (_, listed) = post(d.port, "processes:list", json!([])).await;
        let here = listed.to_string().contains(&format!("\"pid\":{pid},"));
        if !here || started.elapsed() > std::time::Duration::from_secs(120) {
            break !here;
        }
    };
    assert!(gone, "an idle build daemon stops after the minute set");
    assert!(started.elapsed() >= std::time::Duration::from_secs(50), "not before it has idled that long");
    drop(d);
    let _ = std::fs::remove_dir_all(&dir);
}
