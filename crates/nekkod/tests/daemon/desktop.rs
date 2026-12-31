//! The desktop-only features with no TS backend (PF14 step 5 prep, part 6):
//! the real `nekkod` binary started the way the desktop app now starts it
//! (`native` in its config, no `backend`), with its home, PATH and CLI link
//! directory kept inside the test's own folder.

use crate::common::*;

const API_TOKEN: &str = "api-token-0123456789abcdef";

struct Desk {
    root: std::path::PathBuf,
    data: std::path::PathBuf,
    /// The CLI's link directory (`NEKKO_DATA_DIR` for the daemon).
    link_dir: std::path::PathBuf,
    home: std::path::PathBuf,
}

impl Desk {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("nekkod-desktop-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (data, link_dir, home) = (root.join("data"), root.join("cli"), root.join("home"));
        for d in [&data.join("sessions"), &link_dir, &home, &root.join("user-data")] {
            std::fs::create_dir_all(d).unwrap();
        }
        Desk { root, data, link_dir, home }
    }

    fn settings(&self, settings: Value) {
        std::fs::write(self.data.join("settings.json"), settings.to_string()).unwrap();
    }

    fn start(&self, env: &[(&str, Option<&str>)]) -> Daemon {
        let native = json!({
            "isPackaged": false,
            "exePath": "",
            "userData": self.root.join("user-data"),
            "appPath": self.root.join("app"),
        });
        let (home, link) = (self.home.to_string_lossy().to_string(), self.link_dir.to_string_lossy().to_string());
        let mut all: Vec<(&str, Option<&str>)> =
            vec![("USERPROFILE", Some(&home)), ("HOME", Some(&home)), ("NEKKO_DATA_DIR", Some(&link))];
        all.extend_from_slice(env);
        start_with_env(&self.data, json!({ "native": native, "edition": "desktop" }), &all)
    }

    fn read_link(&self) -> Result<Value, String> {
        let file = self.link_dir.join("cli-link.json");
        let text = std::fs::read_to_string(&file).map_err(|e| format!("{}: {:?}: {e}", file.display(), e.kind()))?;
        serde_json::from_str(&text).map_err(|e| format!("{}: invalid JSON: {e}", file.display()))
    }

    fn link(&self) -> Value {
        self.read_link().unwrap_or_else(|e| panic!("{e}"))
    }

    // Listening and publishing the CLI link are separate startup tasks. Wait
    // for the promised link, not just the listener or an arbitrary JSON file.
    async fn wait_link(&self, expected: &Value, limit: Duration) -> Result<Value, String> {
        let deadline = Instant::now() + limit;
        loop {
            let read = self.read_link();
            if let Ok(link) = &read
                && expected.as_object().unwrap().iter().all(|(k, v)| link.get(k) == Some(v))
            {
                return Ok(link.clone());
            }
            if Instant::now() >= deadline {
                return Err(format!("timed out after {limit:?} waiting for CLI link publication; last read: {read:?}"));
            }
            tokio::time::sleep(POLL).await;
        }
    }

    fn saved(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.data.join("settings.json")).unwrap()).unwrap()
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

async fn api(
    port: u16,
    method: reqwest::Method,
    path: &str,
    token: Option<&str>,
    body: Option<&str>,
) -> (u16, Value, String) {
    let mut req = reqwest::Client::new().request(method, format!("http://127.0.0.1:{port}{path}"));
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.header("content-type", "application/json").body(b.to_string());
    }
    let res = req.send().await.unwrap();
    let status = res.status().as_u16();
    let cors = res.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    (status, res.json().await.unwrap_or(Value::Null), cors)
}

async fn call(port: u16, channel: &str, args: Value, token: &str) -> (u16, Value) {
    let body = json!({ "args": args }).to_string();
    let (s, v, _) = api(port, reqwest::Method::POST, &format!("/api/{channel}"), Some(token), Some(&body)).await;
    (s, v)
}

/// Close the daemon's stdin, its shutdown signal, and wait for it to exit.
fn quit(mut d: Daemon) {
    drop(d.child.stdin.take());
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(20) {
        if let Ok(Some(_)) = d.child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("nekkod did not exit after its stdin closed");
}

#[tokio::test]
async fn cli_link_wait_distinguishes_missing_and_incomplete_publication() {
    let desk = Desk::new("link-diagnostics");
    let expected = json!({ "url": "http://127.0.0.1:1234", "token": API_TOKEN, "enabled": true, "pid": 42 });
    let missing = desk.wait_link(&expected, Duration::ZERO).await.unwrap_err();
    assert!(missing.contains("NotFound") && missing.contains("cli-link.json"), "{missing}");
    std::fs::write(desk.link_dir.join("cli-link.json"), "{\"url\":").unwrap();
    let partial = desk.wait_link(&expected, Duration::ZERO).await.unwrap_err();
    assert!(partial.contains("invalid JSON"), "{partial}");
    std::fs::write(desk.link_dir.join("cli-link.json"), "{}").unwrap();
    assert!(desk.wait_link(&expected, Duration::ZERO).await.is_err(), "valid JSON alone is not publication");
}

#[tokio::test]
async fn cli_link_wait_accepts_delayed_publication() {
    let desk = Desk::new("link-delayed");
    let expected = json!({ "url": "http://127.0.0.1:1234", "token": API_TOKEN, "enabled": true, "pid": 42 });
    // Deliberately delay this fixture's publisher, not the test's readiness
    // check. The old immediate read fails before the publisher runs.
    let publish = async {
        tokio::time::sleep(POLL * 3).await;
        let mut link = expected.clone();
        link["updatedAt"] = json!(123);
        std::fs::write(desk.link_dir.join("cli-link.json"), link.to_string()).unwrap();
    };
    let (link, ()) = tokio::join!(desk.wait_link(&expected, Duration::from_secs(5)), publish);
    let link = link.unwrap();
    for (key, value) in expected.as_object().unwrap() {
        assert_eq!(link.get(key), Some(value));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_local_api_server_and_its_link_with_no_backend() {
    let desk = Desk::new("api");
    let work = desk.root.join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(
        desk.data.join("sessions/s_cli.json"),
        json!({ "id": "s_cli", "title": "CLI", "workspaceId": "w1", "messages": [], "createdAt": 1, "updatedAt": 1 })
            .to_string(),
    )
    .unwrap();
    let model = scripted_model(vec![say_text("hello from the cli")]).await;
    let port = free_port();
    desk.settings(json!({
        "providers": [{ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true, "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) }],
        "workspaces": [{ "id": "w1", "name": "work", "path": work }],
        "defaultChatMode": "yolo",
        "apiServer": { "port": port, "token": API_TOKEN },
    }));
    let d = desk.start(&[]);

    let (_, status) = until("the API server listening", Duration::from_secs(15), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["running"] == true).then_some(s)
    })
    .await;
    assert_eq!(status["url"], format!("http://127.0.0.1:{port}"), "{status}");
    assert_eq!(status["clientUrl"], format!("http://127.0.0.1:{port}"));
    assert_eq!(status["settings"]["enabled"], true);
    assert_eq!(status["available"], true);
    assert!(status.get("error").is_none(), "{status}");

    // Every request needs the server's own token; the daemon's is not it.
    let (s, body, cors) = api(port, reqwest::Method::GET, "/api/health", None, None).await;
    assert_eq!((s, body["error"].as_str(), cors.as_str()), (401, Some("unauthorized"), "null"));
    let (s, _, _) = api(port, reqwest::Method::GET, "/api/health", Some(TOKEN), None).await;
    assert_eq!(s, 401);
    let (s, health, cors) = api(port, reqwest::Method::GET, "/api/health", Some(API_TOKEN), None).await;
    assert_eq!(s, 200);
    assert_eq!(health, json!({ "ok": true, "app": "nekko-agent", "edition": "desktop" }));
    assert_eq!(cors, "null");
    let (s, body, _) =
        api(port, reqwest::Method::GET, &format!("/api/settings:get?token={API_TOKEN}"), None, None).await;
    assert_eq!((s, body["error"].as_str()), (404, Some("not found")), "a GET is not a call");
    let (s, body, _) = api(port, reqwest::Method::POST, "/api/settings:get", Some(API_TOKEN), Some("{oops")).await;
    assert_eq!((s, body["error"].as_str()), (400, Some("body is not JSON")));
    let (s, settings) = call(port, "settings:get", json!([]), API_TOKEN).await;
    assert_eq!(s, 200);
    // A token opens one profile, and the server's tokens open profiles: never read back here.
    assert!(settings.get("apiServer").is_none(), "{settings}");
    // What only the window answers is not reachable from here, worded as the TS dispatcher worded it.
    let (s, body) = call(port, "apiServer:newToken", json!([]), API_TOKEN).await;
    assert_eq!((s, body["error"].as_str()), (500, Some("Unknown channel: apiServer:newToken")));
    let (s, body) = call(port, "no:such", json!([]), API_TOKEN).await;
    assert_eq!((s, body["error"].as_str()), (500, Some("Unknown channel: no:such")));

    // The listener can be ready before refresh_local_access publishes the link.
    // Keep all four assertions, but synchronize with that publication (#2039).
    let link = desk
        .wait_link(
            &json!({ "url": format!("http://127.0.0.1:{port}"), "token": API_TOKEN, "enabled": true, "pid": d.child.id() }),
            Duration::from_secs(15),
        )
        .await
        .unwrap();
    assert_eq!(link["url"], format!("http://127.0.0.1:{port}"), "{link}");
    assert_eq!(link["token"], API_TOKEN);
    assert_eq!(link["enabled"], true);
    assert_eq!(link["pid"], d.child.id());

    // The events socket: only the server's token, and only agent events.
    assert!(ws(port, &format!("/api/events?token={TOKEN}"), None).await.is_err());
    let mut events = ws(port, &format!("/api/events?token={API_TOKEN}"), None).await.unwrap();
    let (_, status) = until("the socket counted", Duration::from_secs(5), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["clients"] == 1).then_some(s)
    })
    .await;
    // The three calls that reached the router; the probe and the bad body are not counted, as before.
    assert_eq!(status["requests"], 3, "{status}");
    assert!(status["lastRequestAt"].as_u64().unwrap() > 0, "{status}");

    // A CLI's `chat`: a whole turn through this server, its events on the socket.
    let opts = json!({ "sessionId": "s_cli", "providerId": "p1", "modelId": "synthetic", "text": "hi" });
    let (s, body) = call(port, "chat:send", json!([opts]), API_TOKEN).await;
    assert_eq!(s, 200, "{body}");
    let mut channels = std::collections::BTreeSet::new();
    let mut text = String::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        let Some(frame) = next_json(&mut events, Duration::from_secs(5)).await else { break };
        channels.insert(frame["channel"].as_str().unwrap_or("").to_string());
        text.push_str(&frame["payload"].to_string());
        if frame["payload"]["type"] == "done" {
            break;
        }
    }
    assert_eq!(channels.into_iter().collect::<Vec<_>>(), vec!["agent:event".to_string()]);
    assert!(text.contains("hello from the cli"), "{text}");

    // With step-up on, what the app would ask a security key for is refused to
    // a token: nobody is there to confirm. Everything else still answers.
    let provider = json!([{ "id": "p1", "kind": "openai-compat", "label": "Renamed", "enabled": true, "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) }]);
    let (s, body) = call(port, "providers:save", provider.clone(), API_TOKEN).await;
    assert_eq!(s, 200, "{body}");
    let security = desk.data.join("security.json");
    let step_up = json!({ "version": 1, "enabled": true, "credentials": [], "totp": { "secret": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "addedAt": 1 } });
    std::fs::write(&security, step_up.to_string()).unwrap();
    for (channel, args) in [("providers:save", provider), ("providers:remove", json!(["p1"]))] {
        let (s, body) = call(port, channel, args, API_TOKEN).await;
        let error = body["error"].as_str().unwrap_or_default();
        assert!(s == 500 && error.contains("can only be done in the app"), "{channel}: {s} {body}");
    }
    assert_eq!(call(port, "settings:get", json!([]), API_TOKEN).await.0, 200);
    std::fs::remove_file(&security).unwrap();

    // An MCP entry written with no target points at this server (`integrations:target`).
    let (_, target) = post(d.port, "integrations:target", json!([]), Some(TOKEN)).await;
    assert_eq!(target, json!({ "url": format!("http://127.0.0.1:{port}"), "token": API_TOKEN }));
    let (_, snippet) = post(d.port, "integrations:snippet", json!(["claude", null]), Some(TOKEN)).await;
    assert!(snippet.to_string().contains(API_TOKEN), "{snippet}");

    // A new token: the old one stops working, the link follows.
    // The port is never let go: a thread tries to take it for the whole rotation, as another
    // process (or a test's port probe) can. A stop and rebind leaves it a gap and the server
    // comes back `running: false` with `listen EADDRINUSE`.
    let rotating = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
    let thief = {
        let rotating = rotating.clone();
        std::thread::spawn(move || {
            while rotating.load(std::sync::atomic::Ordering::Relaxed) {
                if let Ok(l) = std::net::TcpListener::bind(("127.0.0.1", port)) {
                    std::thread::sleep(Duration::from_millis(2));
                    drop(l);
                }
            }
        })
    };
    let (_, status) = post(d.port, "apiServer:newToken", json!([]), Some(TOKEN)).await;
    rotating.store(false, std::sync::atomic::Ordering::Relaxed);
    thief.join().unwrap();
    let fresh = status["settings"]["token"].as_str().unwrap().to_string();
    assert_eq!(fresh.len(), 32);
    assert_eq!(status["running"], true, "{status}");
    assert_eq!(status["clients"], 0, "the old token's events socket is closed: {status}");
    let (s, _, _) = api(port, reqwest::Method::GET, "/api/health", Some(API_TOKEN), None).await;
    assert_eq!(s, 401);
    let (s, _, _) = api(port, reqwest::Method::GET, "/api/health", Some(&fresh), None).await;
    assert_eq!(s, 200);
    assert_eq!(desk.link()["token"], fresh.as_str());
    assert!(desk.saved()["apiServer"].get("token").is_none(), "the token is in the keystore");
    let (_, settings) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["apiServer"]["token"], fresh.as_str());

    // A port something else holds: said, not claimed to be serving.
    let held = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let busy = held.local_addr().unwrap().port();
    let (_, status) = post(d.port, "apiServer:save", json!([{ "port": busy }]), Some(TOKEN)).await;
    assert_eq!(status["running"], false, "{status}");
    assert!(status["error"].as_str().unwrap().starts_with("listen EADDRINUSE"), "{status}");
    let (_, status) = post(d.port, "apiServer:save", json!([{ "port": 80 }]), Some(TOKEN)).await;
    assert_eq!(status["error"], "Pick a port between 1024 and 65535.");
    drop(held);

    // Switched off: nothing listens, the link says so, and entries fall back to npx.
    let (_, status) = post(d.port, "apiServer:save", json!([{ "port": port, "enabled": false }]), Some(TOKEN)).await;
    assert_eq!(status["running"], false);
    assert!(status.get("error").is_none(), "{status}");
    assert!(reqwest::Client::new().get(format!("http://127.0.0.1:{port}/api/health")).send().await.is_err());
    assert_eq!(desk.link()["enabled"], false);
    let (_, target) = post(d.port, "integrations:target", json!([]), Some(TOKEN)).await;
    assert_eq!(target, json!({}));
    // Back on: the first "on" with no token mints one.
    let (_, status) = post(d.port, "apiServer:save", json!([{ "enabled": true, "token": "" }]), Some(TOKEN)).await;
    assert_eq!(status["running"], true, "{status}");
    assert_eq!(status["settings"]["token"].as_str().unwrap().len(), 32);

    // Quitting tells the CLI the app no longer serves.
    quit(d);
    let link = desk.link();
    assert_eq!(link["enabled"], false, "{link}");
    assert!(link.get("pid").is_none(), "{link}");
}

#[tokio::test(flavor = "multi_thread")]
async fn honours_start_on_launch_and_mints_a_first_token() {
    let desk = Desk::new("launch");
    let port = free_port();
    desk.settings(json!({ "apiServer": { "port": port, "token": API_TOKEN, "startOnLaunch": false } }));
    let d = desk.start(&[]);
    let (_, status) = until("startOnLaunch applied", Duration::from_secs(10), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["settings"]["enabled"] == false).then_some(s)
    })
    .await;
    assert_eq!(status["running"], false, "{status}");
    assert_eq!(desk.saved()["apiServer"]["enabled"], false);
    let link =
        desk.wait_link(&json!({ "enabled": false, "pid": d.child.id() }), Duration::from_secs(10)).await.unwrap();
    assert_eq!(link["enabled"], false);
    drop(d);

    // A fresh install's server is on and gets a token rather than refusing to listen.
    let desk = Desk::new("fresh");
    let port = free_port();
    desk.settings(json!({ "apiServer": { "port": port } }));
    let d = desk.start(&[]);
    let (_, status) = until("the server up", Duration::from_secs(15), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["running"] == true).then_some(s)
    })
    .await;
    let token = status["settings"]["token"].as_str().unwrap().to_string();
    assert_eq!(token.len(), 32);
    let (s, _, _) = api(port, reqwest::Method::GET, "/api/health", Some(&token), None).await;
    assert_eq!(s, 200);
    drop(d);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_webhook_listener_starts_runs_and_refuses_as_the_ts_did() {
    let desk = Desk::new("hooks");
    let work = desk.root.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let hook = free_port();
    desk.settings(json!({
        "workspaces": [{ "id": "w1", "path": work }],
        "apiServer": { "enabled": false },
        "experimental": { "workflowLoopbackListener": true },
    }));
    let d = desk.start(&[("NEKKO_LOOPBACK_PORT", Some(&hook.to_string()))]);
    let input = json!({
        "name": "Hook Flow",
        "steps": [{ "id": "a", "name": "Say", "kind": "shell", "run": "echo hooked" }],
        "triggers": [{ "id": "t", "kind": "webhook", "webhookSecret": "sekret" }],
    });
    let (_, wf) = post(d.port, "workflow:create", json!([input]), Some(TOKEN)).await;
    assert!(wf["id"].is_string(), "{wf}");
    let client = reqwest::Client::new();
    let url = |path: &str| format!("http://127.0.0.1:{hook}{path}");
    let res = until("the listener up", Duration::from_secs(15), || async {
        client.post(url("/api/hooks/hook-flow?key=sekret")).body(r#"{"ref":"main"}"#).send().await.ok()
    })
    .await;
    assert_eq!(res.status().as_u16(), 200);
    assert_eq!(res.json::<Value>().await.unwrap(), json!({ "started": 1 }));
    let (_, runs) = post(d.port, "workflow:runs", json!([wf["id"]]), Some(TOKEN)).await;
    assert_eq!(runs[0]["triggerKind"], "webhook", "{runs}");

    let cases: [(&str, &str, u16, &str); 5] = [
        ("/api/hooks/hook-flow?key=nope", "{}", 403, "unauthorized"),
        ("/api/hooks/hook-flow", "{}", 401, "missing key"),
        ("/api/hooks/hook-flow?key=sekret", "", 413, "body too large"),
        ("/api/hooks/a/b?key=sekret", "{}", 404, "not found"),
        ("/api/other?key=sekret", "{}", 404, "not found"),
    ];
    for (path, body, status, error) in cases {
        let res = client.post(url(path)).body(body).send().await.unwrap();
        assert_eq!(res.status().as_u16(), status, "{path}");
        assert_eq!(res.json::<Value>().await.unwrap()["error"], error, "{path}");
    }

    // Switched off: the port closes within a check.
    post(d.port, "settings:update", json!([{ "experimental": { "workflowLoopbackListener": false } }]), Some(TOKEN))
        .await;
    until("the listener down", Duration::from_secs(15), || async {
        client.post(url("/api/hooks/hook-flow?key=sekret")).body("{}").send().await.is_err().then_some(())
    })
    .await;
    drop(d);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_host_boot_work_runs_here_and_the_relay_and_listing_report_their_state() {
    let desk = Desk::new("boot");
    // A reply the last run left running, and one already marked.
    let running = json!({
        "id": "s_cut", "title": "Cut", "createdAt": 1, "updatedAt": 1, "activeRun": { "startedAt": 5 },
        "messages": [{ "id": "m1", "role": "user", "content": "go" }, { "id": "m2", "role": "assistant", "content": "half" }],
    });
    let user_last = json!({
        "id": "s_asked", "title": "Asked", "createdAt": 1, "updatedAt": 1, "activeRun": { "startedAt": 5 },
        "messages": [{ "id": "m1", "role": "user", "content": "go" }],
    });
    std::fs::write(desk.data.join("sessions/s_cut.json"), running.to_string()).unwrap();
    std::fs::write(desk.data.join("sessions/s_asked.json"), user_last.to_string()).unwrap();
    desk.settings(json!({ "apiServer": { "enabled": false } }));
    let d = desk.start(&[]);

    let (_, cut) = post(d.port, "session:get", json!(["s_cut"]), Some(TOKEN)).await;
    assert!(cut.get("activeRun").is_none(), "{cut}");
    let last = cut["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["role"], "assistant");
    assert_eq!(last["interrupted"], true);
    assert!(last["content"].as_str().unwrap().starts_with("_The app closed while this reply was running._"), "{last}");
    let (_, asked) = post(d.port, "session:get", json!(["s_asked"]), Some(TOKEN)).await;
    assert!(asked.get("activeRun").is_none(), "{asked}");
    assert_eq!(asked["messages"].as_array().unwrap().len(), 1, "a user message last gets no note");
    let failure = json!({ "message": "This reply was interrupted before it finished.", "afterMessageId": "m1" });
    assert_eq!(asked["turnFailure"], failure, "what offers Continue when nothing was written");

    // The model server's provider entry exists from the first launch.
    until("the engine provider", Duration::from_secs(10), || async {
        let providers = desk.saved()["providers"].clone();
        providers
            .as_array()?
            .iter()
            .find(|p| p["kind"] == "llamacpp" && p["baseUrl"] == "http://127.0.0.1:11500/v1")
            .cloned()
    })
    .await;

    // The relay: switched on and off from here, saved beside the data. With no
    // bundled relay in this config it says why it is not running.
    let (_, relay) = post(d.port, "localRelay:status", json!([]), Some(TOKEN)).await;
    assert_eq!(
        (relay["available"].clone(), relay["running"].clone(), relay["enabled"].clone()),
        (json!(true), json!(false), json!(false))
    );
    assert_eq!(relay["port"], 4400);
    // TS-1: on a machine with Tailscale up (and its CLI), the MagicDNS name
    // arrives before the relay ever starts, and the offered address uses it.
    // CI runners have no tailnet; there the status simply has no name.
    if relay.get("tailnetIp").is_some() {
        let mut named = None;
        for _ in 0..50 {
            let (_, r) = post(d.port, "localRelay:status", json!([]), Some(TOKEN)).await;
            if r.get("tailnetName").is_some() {
                named = Some(r);
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if let Some(r) = named {
            let name = r["tailnetName"].as_str().unwrap();
            assert!(name.ends_with(".ts.net"), "{r}");
            assert_eq!(r["url"], json!(format!("ws://{name}:4400")), "{r}");
            assert_eq!(r["running"], false, "{r}");
        }
    }
    let (_, relay) = post(d.port, "localRelay:start", json!([]), Some(TOKEN)).await;
    assert_eq!(relay["enabled"], true, "{relay}");
    assert_eq!(relay["running"], false, "{relay}");
    assert!(relay["error"].is_string(), "{relay}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(desk.data.join("local-relay.json")).unwrap()).unwrap();
    assert_eq!(saved, json!({ "enabled": true, "port": 4400 }));
    let (_, relay) = post(d.port, "localRelay:stop", json!([]), Some(TOKEN)).await;
    assert_eq!(relay["enabled"], false, "{relay}");
    // Visible on this network: off unless switched on (not switched on here, so
    // nothing is announced on this machine's network).
    let (_, vis) = post(d.port, "networkVisibility:status", json!([]), Some(TOKEN)).await;
    assert_eq!(vis, json!({ "available": true, "enabled": false, "advertising": false }));
    // The launcher: this config ships no CLI, and nothing is written.
    let (_, cli) = post(d.port, "cli:installStatus", json!([]), Some(TOKEN)).await;
    assert_eq!(cli["installed"], false, "{cli}");
    assert!(cli["message"].as_str().unwrap().contains("npm install -g nekko-agent"), "{cli}");
    let (_, cli) = post(d.port, "cli:install", json!([]), Some(TOKEN)).await;
    assert_eq!(cli["installed"], false, "{cli}");
    assert!(!desk.root.join("user-data/bin").exists());
    drop(d);
}

/// Start a desktop daemon with no NEKKO_DATA_DIR and wait for its API server.
async fn start_without_link_env(desk: &Desk) -> (Daemon, u16) {
    let port = free_port();
    desk.settings(json!({ "apiServer": { "port": port, "token": API_TOKEN } }));
    let d = desk.start(&[("NEKKO_DATA_DIR", None)]);
    until("the API server listening", Duration::from_secs(15), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["running"] == true).then_some(())
    })
    .await;
    (d, port)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_on_another_data_dir_leaves_the_default_cli_link_alone() {
    // A development app or a test on its own data directory, with the home's
    // default link already published by the real app (#3803).
    let desk = Desk::new("link-other-dir");
    let default_dir = desk.home.join(".nekko/nekko-agent");
    std::fs::create_dir_all(&default_dir).unwrap();
    let apps = json!({ "url": "http://127.0.0.1:1439", "token": "the-apps-token", "enabled": true, "pid": 1 });
    std::fs::write(default_dir.join("cli-link.json"), apps.to_string()).unwrap();

    let (d, _) = start_without_link_env(&desk).await;
    // Publication follows the listener closely (#2039); give it ample time to (wrongly) happen.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let link: Value =
        serde_json::from_str(&std::fs::read_to_string(default_dir.join("cli-link.json")).unwrap()).unwrap();
    assert_eq!(link, apps, "the real app's link was replaced");
    quit(d);
    let link: Value =
        serde_json::from_str(&std::fs::read_to_string(default_dir.join("cli-link.json")).unwrap()).unwrap();
    assert_eq!(link, apps, "shutting down replaced the real app's link");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daemon_on_the_default_data_dir_publishes_the_cli_link_without_nekko_data_dir() {
    let mut desk = Desk::new("link-default-dir");
    desk.data = desk.home.join(".nekko/nekko-agent");
    std::fs::create_dir_all(desk.data.join("sessions")).unwrap();

    let (d, port) = start_without_link_env(&desk).await;
    let at = desk.data.clone();
    let wait = Desk { root: desk.root.join("unused"), data: at.clone(), link_dir: at, home: desk.home.clone() };
    let link = wait
        .wait_link(
            &json!({ "url": format!("http://127.0.0.1:{port}"), "token": API_TOKEN, "enabled": true, "pid": d.child.id() }),
            Duration::from_secs(15),
        )
        .await
        .unwrap();
    assert_eq!(link["pid"], d.child.id());
    quit(d);
}

/// A token opens one profile (spec/platform/profiles.md, "Enforcement" 7): the
/// server's own token (the CLI link's) the first profile, a token minted for a
/// profile that one. It cannot name another profile, reach another profile's
/// chat, or read the tokens that would.
#[tokio::test(flavor = "multi_thread")]
async fn a_token_opens_its_own_profile_only() {
    let desk = Desk::new("api-profiles");
    for (id, profile) in [("s_mk1_home", "p_home"), ("s_mk1_work", "p_work")] {
        let chat =
            json!({ "id": id, "title": id, "profileId": profile, "messages": [], "createdAt": 1, "updatedAt": 1 });
        std::fs::write(desk.data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    let port = free_port();
    desk.settings(json!({
        "experimental": { "profiles": true },
        "profiles": [
            { "id": "p_home", "name": "Home", "color": 0, "icon": { "kind": "cat", "id": "c1" }, "createdAt": 1 },
            { "id": "p_work", "name": "Work", "color": 1, "icon": { "kind": "cat", "id": "c2" }, "createdAt": 2 },
        ],
        "activeProfileId": "p_work",
        "apiServer": { "port": port, "token": API_TOKEN },
    }));
    let d = desk.start(&[]);
    until("the API server listening", Duration::from_secs(15), || async {
        let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
        (s.1["running"] == true).then_some(())
    })
    .await;
    let ids = |list: &Value| -> Vec<String> {
        list.as_array().into_iter().flatten().filter_map(|c| c["id"].as_str().map(str::to_string)).collect()
    };

    // The server's own token: the first profile, whichever is active.
    let (_, home) = call(port, "sessions:summaries", json!([]), API_TOKEN).await;
    assert_eq!(ids(&home), vec!["s_mk1_home"], "{home}");

    // Same channel and default title, different authenticated origins. Neither
    // client can choose its own origin, and the unmarked legacy chat stays.
    let (s, run) = call(port, "session:create", json!([null, {}, false]), API_TOKEN).await;
    assert_eq!(s, 200, "{run}");
    let (s, personal) = post(d.port, "session:create", json!([null, {"profileId": "p_home"}, true]), Some(TOKEN)).await;
    assert_eq!(s, 200, "{personal}");
    for channel in ["sessions:list", "sessions:summaries"] {
        let (_, app) = post(d.port, channel, json!([]), Some(TOKEN)).await;
        let app = ids(&app);
        assert!(app.iter().any(|id| id == &personal["id"]), "{app:?}");
        assert!(app.iter().any(|id| id == "s_mk1_home"));
        assert!(!app.iter().any(|id| id == &run["id"]));
        let (_, api) = call(port, channel, json!([]), API_TOKEN).await;
        assert!(ids(&api).iter().any(|id| id == &run["id"]), "{api}");
    }
    let (_, saved) = call(port, "session:get", json!([run["id"]]), API_TOKEN).await;
    assert_eq!(saved["apiCreated"], true);

    // A token minted for Work opens Work.
    let (_, status) = post(d.port, "apiServer:newToken", json!([{ "profileId": "p_work" }]), Some(TOKEN)).await;
    let minted = status["settings"]["profileTokens"][0].clone();
    assert_eq!(minted["id"], "p_work", "{status}");
    let work = minted["token"].as_str().unwrap().to_string();
    assert_eq!(work.len(), 32);
    assert!(!desk.saved().to_string().contains(&work), "the token is in the keystore");
    let (s, listed) = call(port, "sessions:summaries", json!([]), &work).await;
    assert_eq!(s, 200, "{listed}");
    assert_eq!(ids(&listed), vec!["s_mk1_work"]);
    let (_, theirs) = call(port, "session:get", json!(["s_mk1_home"]), &work).await;
    assert_eq!(theirs["error"], "Session not found");
    let (_, settings) = call(port, "settings:get", json!([]), &work).await;
    assert!(settings.get("apiServer").is_none() && settings.get("apiTokens").is_none(), "{settings}");
    assert_eq!(settings["profiles"].as_array().unwrap().len(), 1, "{settings}");
    let (_, refused) = call(port, "remote:pairing", json!([]), &work).await;
    assert!(refused["error"].as_str().unwrap().contains("only available in the app"), "{refused}");

    // Naming its own profile is fine; another is refused, without saying whose it is.
    let named = |token: String, profile: &'static str| async move {
        let res = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}/api/sessions:summaries"))
            .bearer_auth(token)
            .header("x-nekko-profile", profile)
            .json(&json!({ "args": [] }))
            .send()
            .await
            .unwrap();
        (res.status().as_u16(), res.json::<Value>().await.unwrap_or(Value::Null))
    };
    assert_eq!(named(work.clone(), "Work").await.0, 200);
    let (s, body) = named(work.clone(), "Home").await;
    assert_eq!((s, body["error"].as_str()), (403, Some("This token cannot open that profile.")));

    // Taken back: the token opens nothing.
    post(d.port, "apiServer:revokeToken", json!([{ "profileId": "p_work" }]), Some(TOKEN)).await;
    let (s, _) = call(port, "sessions:summaries", json!([]), &work).await;
    assert_eq!(s, 401);
    let (_, refused) = post(d.port, "apiServer:newToken", json!([{ "profileId": "p_gone" }]), Some(TOKEN)).await;
    assert!(refused["error"].is_string(), "{refused}");
    quit(d);
}
