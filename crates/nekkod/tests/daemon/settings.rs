//! The real `nekkod` binary end to end: settings, sign-in tokens, providers, folders and connectors, written and read by the daemon.

use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn settings_are_the_daemons_to_write_when_it_knows_the_data_dir() {
    let data = std::env::temp_dir().join(format!("nekkod-settings-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"theme":"dark","maxSteps":3}"#).unwrap();
    let d = start_with(&data);

    let (status, got) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(got["theme"], "dark");
    assert!(got.get("maxSteps").is_none());
    assert!(got["guardrails"].as_array().is_some_and(|g| !g.is_empty()), "merged over the defaults");
    // The UI's update: written by the daemon.
    let patch = json!({ "voice": { "enabled": true }, "workspaces": [{ "id": "a", "path": "/x" }, { "id": "b", "path": "/x/" }] });
    let (_, next) = post(d.port, "settings:update", json!([patch]), Some(TOKEN)).await;
    assert_eq!(next["workspaces"], json!([{ "id": "a", "path": "/x" }]));
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(on_disk, next);
    // A patch merges over what is saved.
    let (_, saved) = post(d.port, "settings:update", json!([{ "theme": "light" }]), Some(TOKEN)).await;
    assert_eq!((saved["theme"].clone(), saved["voice"].clone()), (json!("light"), json!({ "enabled": true })));
    // The TS host's own write channel is gone with the host.
    let (status, _) = post(d.port, "settings:save", json!([{ "theme": "dark" }]), Some(TOKEN)).await;
    assert_ne!(status, 200);
    let (status, err) = post(d.port, "settings:update", json!([null]), Some(TOKEN)).await;
    assert_ne!(status, 200, "a missing patch is refused as saveSettings refuses it: {err}");
    let (_, reset) = post(d.port, "settings:reset", json!([]), Some(TOKEN)).await;
    assert_eq!(reset["theme"], "system");
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn tokens_are_the_daemons_to_read_renew_and_forget() {
    let data = std::env::temp_dir().join(format!("nekkod-tokens-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join("settings.json"),
        r#"{"providers":[{"id":"or","kind":"openrouter","tokenKey":"openrouter:k","auth":"apikey"},{"id":"plain","kind":"openai"}]}"#,
    )
    .unwrap();
    std::fs::write(
        data.join("tokens.json"),
        r#"{"openrouter:k":{"provider":"openrouter","accessToken":"sk-or","obtainedAt":1}}"#,
    )
    .unwrap();
    let d = start_with(&data);

    let (_, status) = post(d.port, "oauth:status", json!(["or"]), Some(TOKEN)).await;
    assert_eq!(
        status,
        json!({ "tokenKey": "openrouter:k", "provider": "openrouter", "connected": true, "state": "success" })
    );
    let (_, plain) = post(d.port, "oauth:status", json!(["plain"]), Some(TOKEN)).await;
    assert_eq!(plain["message"], "Provider has no token key.");
    // A permanent key needs no renewal.
    let (_, fresh) = post(d.port, "oauth:fresh", json!(["openrouter:k", false]), Some(TOKEN)).await;
    assert_eq!(fresh, json!("sk-or"));
    let (status_code, missing) = post(d.port, "oauth:fresh", json!(["claude:none", false]), Some(TOKEN)).await;
    assert_ne!(status_code, 200, "{missing}");
    post(d.port, "oauth:signout", json!(["or"]), Some(TOKEN)).await;
    // Kept in the keystore (here its file stand-in), tokens.json moved there.
    assert!(!data.join("tokens.json").exists());
    let kept: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("tokens-keystore.json")).unwrap()).unwrap();
    assert_eq!(kept, json!({ "tokens": "{}" }));
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn providers_are_listed_saved_tested_and_asked_for_models_by_the_daemon() {
    let data = std::env::temp_dir().join(format!("nekkod-providers-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    // An OpenAI-compatible server that wants a key.
    let app = axum::Router::new().route(
        "/v1/models",
        axum::routing::get(|headers: axum::http::HeaderMap| async move {
            if headers.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer k1") {
                (axum::http::StatusCode::OK, axum::Json(json!({ "data": [{ "id": "m1" }, { "id": "m2" }] })))
            } else {
                (axum::http::StatusCode::UNAUTHORIZED, axum::Json(json!({ "error": { "message": "bad key" } })))
            }
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let d = start_with(&data);
    // The model server's own entry, added at launch.
    boot_settled(&data);
    let read =
        || -> Value { serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap() };
    let engine = read()["providers"][0].clone();
    assert_eq!(engine["kind"], "llamacpp");

    let p = json!({ "id": "p1", "kind": "openai-compat", "label": "Local", "baseUrl": base, "apiKey": "k1", "enabled": true });
    let (_, saved) = post(d.port, "providers:save", json!([p]), Some(TOKEN)).await;
    assert_eq!(saved, json!([engine, p]));
    let (_, listed) = post(d.port, "providers:list", json!([]), Some(TOKEN)).await;
    assert_eq!(listed, json!([engine, p]));
    let (_, ok) = post(d.port, "providers:test", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(ok, json!({ "ok": true, "message": "Connected" }));
    let mut bad = p.clone();
    bad["apiKey"] = json!("nope");
    let (_, refused) = post(d.port, "providers:testConfig", json!([bad]), Some(TOKEN)).await;
    assert_eq!(refused, json!({ "ok": false, "message": "HTTP 401, check your API key: bad key" }));
    let (_, missing) = post(d.port, "providers:test", json!(["nope"]), Some(TOKEN)).await;
    assert_eq!(missing, json!({ "ok": false, "message": "Not found" }));
    let (_, models) = post(d.port, "models:list", json!(["p1"]), Some(TOKEN)).await;
    let ids: Vec<&str> = models.as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["m1", "m2"]);
    let (_, status) = post(d.port, "models:listStatus", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(status["models"], models);
    assert_eq!(status.get("error"), None);
    let (_, missing) = post(d.port, "models:listStatus", json!(["nope"]), Some(TOKEN)).await;
    assert_eq!(missing, json!({ "models": [] }));

    // A key the server refuses: models:list stays [], listStatus says why.
    post(d.port, "providers:save", json!([bad]), Some(TOKEN)).await;
    let (_, empty) = post(d.port, "models:list", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(empty, json!([]));
    let (_, failed) = post(d.port, "models:listStatus", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(failed, json!({ "models": [], "error": "listModels 401: bad key" }));
    let (_, none) = post(d.port, "lms:probe", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(none, json!({ "available": false }));
    let (_, removed) = post(d.port, "providers:remove", json!(["p1"]), Some(TOKEN)).await;
    assert_eq!(removed, json!([engine]));
    assert_eq!(read()["providers"], json!([engine]));
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cloud_catalog_is_reused_until_the_key_changes_or_the_update_check_runs() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    let data = std::env::temp_dir().join(format!("nekkod-catalog-{}", std::process::id()));
    std::fs::create_dir_all(&data).unwrap();
    // An Anthropic Models API that counts its calls and can be taken down.
    let calls = Arc::new(AtomicUsize::new(0));
    let down = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (c, dn) = (calls.clone(), down.clone());
    let app = axum::Router::new().route(
        "/v1/models",
        axum::routing::get(move || {
            let (c, dn) = (c.clone(), dn.clone());
            async move {
                c.fetch_add(1, Ordering::SeqCst);
                if dn.load(Ordering::SeqCst) {
                    return (axum::http::StatusCode::SERVICE_UNAVAILABLE, axum::Json(json!({})));
                }
                (axum::http::StatusCode::OK, axum::Json(json!({ "data": [{ "id": "claude-live-1" }] })))
            }
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let d = start_with(&data);
    boot_settled(&data);
    let ids = |models: &Value| -> Vec<String> {
        models.as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect()
    };

    let p =
        json!({ "id": "c1", "kind": "anthropic", "label": "Claude", "baseUrl": base, "apiKey": "k1", "enabled": true });
    post(d.port, "providers:save", json!([p]), Some(TOKEN)).await;
    // The chat pane, the picker and the Models page: one request between them.
    let (_, first) = post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    assert_eq!(ids(&first), ["claude-live-1"]);
    post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    let (_, status) = post(d.port, "models:listStatus", json!(["c1"]), Some(TOKEN)).await;
    assert_eq!(status["models"], first);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // A new key is a new catalog.
    let mut rekeyed = p.clone();
    rekeyed["apiKey"] = json!("k2");
    post(d.port, "providers:save", json!([rekeyed]), Some(TOKEN)).await;
    post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);

    // The update check always asks the provider.
    post(d.port, "updates:check", json!([]), Some(TOKEN)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 3);

    // An outage seen by the update check drops the entry, and the shipped
    // list it falls back to is never kept: every caller asks again.
    down.store(true, Ordering::SeqCst);
    post(d.port, "updates:check", json!([]), Some(TOKEN)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 4);
    let (_, shipped) = post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    assert!(ids(&shipped).contains(&"claude-opus-5-5".to_string()));
    assert_eq!(calls.load(Ordering::SeqCst), 5);
    down.store(false, Ordering::SeqCst);
    let (_, back) = post(d.port, "models:list", json!(["c1"]), Some(TOKEN)).await;
    assert_eq!(ids(&back), ["claude-live-1"]);
    assert_eq!(calls.load(Ordering::SeqCst), 6);
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn adds_and_revokes_folders_through_the_daemons_settings() {
    let data = std::env::temp_dir().join(format!("nekkod-folders-{}", std::process::id()));
    let project = data.join("My Project");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::write(project.join("src").join("x.rs"), "pub fn x() {}\n").unwrap();
    let path = project.to_string_lossy().into_owned();
    let d = start_with(&data);
    let (_, added) = post(d.port, "workspace:addByPath", json!([path]), Some(TOKEN)).await;
    let folder = added[0].clone();
    assert_eq!((folder["name"].clone(), folder["path"].clone()), (json!("My Project"), json!(path)));
    let id = folder["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("ws_"));
    // The same folder spelled differently is not added twice.
    let respelled = format!("{path}{}", std::path::MAIN_SEPARATOR);
    let (_, again) = post(d.port, "workspace:addByPath", json!([respelled]), Some(TOKEN)).await;
    assert_eq!(again.as_array().unwrap().len(), 1);
    let (_, listed) = post(d.port, "workspace:list", json!([]), Some(TOKEN)).await;
    assert_eq!(listed, added);
    // Indexed shortly after it was added.
    let status = until("the folder's index", Duration::from_secs(10), || async {
        let status = post(d.port, "workspace:indexStatus", json!([id]), Some(TOKEN)).await.1;
        (status["state"] == "ready").then_some(status)
    })
    .await;
    assert_eq!((status["state"].clone(), status["symbolCount"].clone()), (json!("ready"), json!(1)));
    // A chat using it loses it when access is revoked; a running one blocks that.
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let chat = |sid: &str| json!({ "id": sid, "title": sid, "workspaceId": id, "supportingWorkspaceIds": [id], "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(sessions.join("s_busy.json"), chat("s_busy").to_string()).unwrap();
    // A turn that waits on its model keeps s_busy running.
    let model = scripted_model(vec![HANG.into()]).await;
    let provider = json!({ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) });
    let spec = json!({
        "turnId": "turn_busy",
        "opts": { "sessionId": "s_busy", "providerId": "p1", "modelId": "synthetic", "text": "wait" },
        "settings": { "providers": [provider], "defaultChatMode": "yolo" },
        "facts": { "workspaces": [], "provider": provider, "promptCaching": true },
    });
    let (status, _) = post(d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    until_model_asked(&model, 1, "the busy chat's model call", Duration::from_secs(10)).await;
    let (status, refused) = post(d.port, "workspace:remove", json!([id]), Some(TOKEN)).await;
    assert_ne!(status, 200);
    assert!(refused.to_string().contains("Wait for chats"), "{refused}");
    post(d.port, "turn:abort", json!(["turn_busy"]), Some(TOKEN)).await;
    until("the busy turn to stop", Duration::from_secs(10), || async {
        let (_, alive) = post(d.port, "turn:alive", json!(["turn_busy"]), Some(TOKEN)).await;
        (alive == json!(false)).then_some(())
    })
    .await;
    std::fs::remove_file(sessions.join("s_busy.json")).unwrap();
    std::fs::write(sessions.join("s_idle.json"), chat("s_idle").to_string()).unwrap();
    let (status, left) = post(d.port, "workspace:remove", json!([id]), Some(TOKEN)).await;
    assert_eq!((status, left), (200, json!([])));
    let (_, saved) = post(d.port, "session:get", json!(["s_idle"]), Some(TOKEN)).await;
    assert!(saved.get("workspaceId").is_none());
    assert_eq!(saved["supportingWorkspaceIds"], json!([]));
    assert!(project.join("src").join("x.rs").exists(), "the folder itself is never touched");
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_keeps_and_reads_connectors() {
    let data = std::env::temp_dir().join(format!("nekkod-connectors-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let d = start_with(&data);
    let (_, missing) = post(d.port, "connector:fetch", json!(["teams"]), Some(TOKEN)).await;
    assert_eq!(missing["error"], "Connector not connected", "{missing}");
    let hook = json!({ "webhookUrl": "https://acme.webhook.office.com/x" });
    let (_, list) = post(d.port, "connector:connect", json!(["teams", null, hook]), Some(TOKEN)).await;
    assert_eq!(list[0]["kind"], "teams", "{list}");
    assert_eq!(list[0]["connected"], true);
    assert!(list[0]["connectedAt"].is_number());
    // The daemon wrote settings.json itself.
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(saved["connectors"][0]["settings"], hook);
    let (_, found) = post(d.port, "connector:fetch", json!(["teams"]), Some(TOKEN)).await;
    assert_eq!(found[0]["subtitle"], "acme.webhook.office.com", "{found}");
    let (_, list) = post(d.port, "connector:disconnect", json!(["teams"]), Some(TOKEN)).await;
    assert_eq!(list, json!([]));
    let (_, list) = post(d.port, "connectors:list", json!([]), Some(TOKEN)).await;
    assert_eq!(list, json!([]));

    // Removing repositories (#2562) touches only the two lists, never the token.
    let site = json!({ "site": "https://gl.example.com" });
    post(d.port, "connector:connect", json!(["gitlab", "glpat-x", site]), Some(TOKEN)).await;
    let choice = json!({ "excludedRepos": ["Acme/Site", "acme/site"], "excludedOwners": ["old-org"] });
    let (_, list) = post(d.port, "connector:exclude", json!(["gitlab", choice]), Some(TOKEN)).await;
    assert_eq!(list[0]["settings"]["excludedRepos"], json!(["acme/site"]), "{list}");
    assert_eq!(list[0]["settings"]["excludedOwners"], json!(["old-org"]));
    assert_eq!(list[0]["settings"]["site"], "https://gl.example.com");
    let (_, bad) = post(d.port, "connector:exclude", json!(["gitlab", { "excludedRepos": [1] }]), Some(TOKEN)).await;
    assert!(bad["error"].as_str().unwrap().contains("list of names"), "{bad}");
    let (_, other) = post(d.port, "connector:exclude", json!(["slack", choice]), Some(TOKEN)).await;
    assert!(other["error"].is_string(), "{other}");
    let (_, unconnected) = post(d.port, "connector:repos", json!(["github"]), Some(TOKEN)).await;
    assert_eq!(unconnected["error"], "Connector not connected");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// #4197: browsing is explicit, and only the reviewed copy rides on the first user message.
#[tokio::test(flavor = "multi_thread")]
async fn connector_chat_defaults_are_local_and_attached_once() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const REVIEWED: &str = "Review the launch checklist on Tuesday.";
    const LIVE_ONLY: &str = "Unselected details from the service.";
    let hits = Arc::new(AtomicUsize::new(0));
    let counted = hits.clone();
    let service = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let counted = counted.clone();
        async move {
            counted.fetch_add(1, Ordering::SeqCst);
            assert_eq!(req.method(), axum::http::Method::GET);
            assert_eq!(req.uri().path(), "/api/v1/items");
            assert_eq!(req.headers()["authorization"], "Bearer fake-floop-token");
            axum::Json(
                json!([{ "number": 42, "title": "Launch checklist", "body": format!("{REVIEWED} {LIVE_ONLY}") }]),
            )
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let service_url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
    let model =
        scripted_model(vec![say_text("Default reply"), say_text("First reply"), say_text("Follow-up reply")]).await;
    let data = tempfile::tempdir().unwrap();
    let mut d = start_with_env(
        data.path(),
        json!({}),
        &[
            ("HTTP_PROXY", Some("http://127.0.0.1:9")),
            ("HTTPS_PROXY", Some("http://127.0.0.1:9")),
            ("NO_PROXY", Some("127.0.0.1")),
            ("TYPESAFE_API_KEY", None),
        ],
    );
    boot_settled(data.path());
    d.scratch = Some(data.keep());
    let port = d.port;
    let call = |channel, args| async move {
        let (status, result) = post(port, channel, args, Some(TOKEN)).await;
        assert_eq!(status, 200, "{channel}: {result}");
        result
    };
    call(
        "settings:update",
        json!([{ "providers": [{
        "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port)
    }] }]),
    )
    .await;
    let connected = call("connector:connect", json!(["floop", "fake-floop-token", { "url": service_url }])).await;
    assert_eq!(connected[0]["connected"], true, "{connected}");

    let create = || async {
        let chat = call("session:create", json!([{ "title": "Connector defaults" }])).await;
        chat["id"].as_str().unwrap().to_string()
    };
    let send = |id: &str, text: &str| {
        call("chat:send", json!([{ "sessionId": id, "providerId": "p1", "modelId": "synthetic", "text": text }]))
    };
    let preview = |id: &str| call("context:preview", json!([id]));
    let connector_rows = |bundle: Value| -> Vec<Value> {
        bundle["items"].as_array().unwrap().iter().filter(|row| row["source"] == "connector").cloned().collect()
    };

    let default_chat = create().await;
    assert!(connector_rows(preview(&default_chat).await).is_empty());
    send(&default_chat, "hello").await;
    assert_eq!(hits.load(Ordering::SeqCst), 0, "neither preview nor a default hello reads the connected service");
    let default_session = call("session:get", json!([default_chat])).await;
    assert_eq!(default_session["messages"][0]["content"], "hello");
    assert_eq!(default_session["messages"][1]["content"], "Default reply");

    // The positive control proves the connector can reach the mock when asked.
    let browsed = call("connector:fetch", json!(["floop", "launch"])).await;
    assert_eq!(browsed[0]["body"], format!("{REVIEWED} {LIVE_ONLY}"));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    let snapshots =
        json!([{ "origin": "floop", "id": browsed[0]["id"], "label": browsed[0]["title"], "body": REVIEWED }]);
    let updated = call("settings:update", json!([{ "connectorChatDefaults": snapshots }])).await;
    assert_eq!(updated["connectorChatDefaults"], snapshots);
    let settings = call("settings:get", json!([])).await;
    assert_eq!(settings["connectorChatDefaults"], snapshots);

    let chat = create().await;
    let rows = connector_rows(preview(&chat).await);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0]["id"], "conn:floop:id:42");
    assert_eq!(rows[0]["label"], "#42 Launch checklist");
    assert_eq!(rows[0]["included"], true);
    assert_eq!(rows[0]["preview"], REVIEWED);

    send(&chat, "hello").await;
    assert!(connector_rows(preview(&chat).await).is_empty(), "the snapshot is now in history, not a new source");
    send(&chat, "thanks").await;
    assert_eq!(hits.load(Ordering::SeqCst), 1, "only explicit browsing called the service");

    let saved = call("session:get", json!([chat])).await;
    let messages = saved["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4, "{saved}");
    assert_eq!(messages[0]["content"], "hello");
    assert_eq!(messages[0]["turnContext"].as_str().unwrap().matches(REVIEWED).count(), 1);
    assert_eq!(messages[1]["content"], "First reply");
    assert_eq!(messages[2]["content"], "thanks");
    assert!(messages[2].get("turnContext").is_none(), "{saved}");
    assert_eq!(messages[3]["content"], "Follow-up reply");

    // The follow-up still sends the first user message unchanged as history.
    let requests = model.requests.lock().unwrap();
    let turns: Vec<_> = requests
        .iter()
        .map(|r| r["messages"].as_array().unwrap())
        .filter(|ms| {
            ms.last().and_then(|m| m["content"].as_str()).is_some_and(|c| c.ends_with("hello") || c == "thanks")
        })
        .collect();
    assert_eq!(turns.len(), 3, "{requests:?}");
    assert_eq!(turns[0].last().unwrap()["content"], "hello");
    let first = turns[1].last().unwrap();
    assert_eq!(first["role"], "user");
    assert_eq!(first["content"].as_str().unwrap().matches(REVIEWED).count(), 1);
    assert_eq!(turns[2].last().unwrap()["content"], "thanks");
    assert!(turns[2].contains(first));
    assert_eq!(serde_json::to_string(turns[2]).unwrap().matches(REVIEWED).count(), 1);
    assert!(!requests.iter().any(|r| r.to_string().contains(LIVE_ONLY)), "no unreviewed text reaches the model");
    server.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn api_keys_and_sign_ins_move_to_the_keystore_and_a_wipe_deletes_them() {
    let data = std::env::temp_dir().join(format!("nekkod-keystore-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    // An older build's files, keys in plain JSON.
    let provider = json!({ "id": "p1", "kind": "openai", "label": "OpenAI", "apiKey": "sk-old-key", "enabled": true });
    let plan = json!({ "id": "c1", "kind": "chatgpt", "label": "ChatGPT", "auth": "subscription", "tokenKey": "chatgpt:a", "enabled": true });
    std::fs::write(
        data.join("settings.json"),
        json!({ "providers": [provider, plan], "hfToken": "hf_old" }).to_string(),
    )
    .unwrap();
    std::fs::write(
        data.join("tokens.json"),
        r#"{"chatgpt:a":{"provider":"chatgpt","accessToken":"at-old","accountEmail":"me@example.com"}}"#,
    )
    .unwrap();
    // NEKKO_CLOUD_URL: ending a Cloud session goes to a closed port.
    let d = start_with_env(&data, json!({}), &[("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))]);

    let (_, got) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!((got["providers"][0]["apiKey"].clone(), got["hfToken"].clone()), (json!("sk-old-key"), json!("hf_old")));
    let file = std::fs::read_to_string(data.join("settings.json")).unwrap();
    assert!(!file.contains("sk-old-key") && !file.contains("hf_old"), "{file}");
    let keystore = std::fs::read_to_string(data.join("settings-keystore.json")).unwrap();
    assert!(keystore.contains("sk-old-key"), "{keystore}");
    // Read at startup (the Claude sign-in cleanup), so moved already.
    assert!(!data.join("tokens.json").exists());
    assert!(std::fs::read_to_string(data.join("tokens-keystore.json")).unwrap().contains("at-old"));

    let (_, listed) = post(d.port, "providers:list", json!([]), Some(TOKEN)).await;
    let plan = listed.as_array().unwrap().iter().find(|p| p["id"] == "c1").unwrap();
    assert_eq!(plan["account"], json!({ "signedIn": true, "email": "me@example.com" }));

    let (status, _) = post(d.port, "data:wipe", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    for f in ["settings-keystore.json", "tokens-keystore.json"] {
        let left = std::fs::read_to_string(data.join(f)).unwrap_or_default();
        assert!(!left.contains("sk-old-key") && !left.contains("hf_old") && !left.contains("at-old"), "{f}: {left}");
    }
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Saved modes for a paired phone (decision 0187): `savedModes:apply` puts a chat in a mode the way the Mode
/// panel does, and `savedModes:edit` changes the list under the settings lock.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_applies_and_edits_saved_modes_through_the_daemon() {
    let data = std::env::temp_dir().join(format!("nekkod-saved-modes-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(
        data.join("settings.json"),
        r#"{"providers":[{"id":"ol","kind":"ollama","enabled":true}],"defaultChatMode":"guardrails"}"#,
    )
    .unwrap();
    let chat = |id: &str, extra: Value, messages: Value| {
        let mut c = json!({ "id": id, "title": "T", "updatedAt": 5, "executionMode": "worktree", "gitIsolation": true, "mode": "ask", "messages": messages });
        for (k, v) in extra.as_object().unwrap() {
            c[k] = v.clone();
        }
        std::fs::write(sessions.join(format!("{id}.json")), serde_json::to_vec(&c).unwrap()).unwrap();
    };
    chat("s_empty", json!({}), json!([]));
    chat(
        "s_local",
        json!({ "providerId": "ol", "executionMode": "unified", "gitIsolation": false }),
        json!([{ "id": "m", "role": "user", "content": "hi", "createdAt": 1 }]),
    );
    let d = start_with(&data);
    let on_disk =
        || -> Value { serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap() };

    // A dry run says what a proof would be needed for, and writes nothing: Ask to Guardrails raises.
    let (_, dry) =
        post(d.port, "savedModes:apply", json!(["s_empty", "fusion", { "dryRun": true }]), Some(TOKEN)).await;
    assert_eq!(dry, json!({ "needsProof": true, "raisesMode": true }));
    let (_, chat_now) = post(d.port, "session:get", json!(["s_empty"]), Some(TOKEN)).await;
    assert!(chat_now.get("savedModeId").is_none());
    // The gate's own flag: a mode that needs a proof is refused when none was verified, and runs when one was.
    let (status, refused) = post(
        d.port,
        "savedModes:apply",
        json!(["s_empty", "fusion", { "requireProof": true, "proven": false }]),
        Some(TOKEN),
    )
    .await;
    assert_ne!(status, 200, "{refused}");
    let (_, applied) = post(
        d.port,
        "savedModes:apply",
        json!(["s_empty", "fusion", { "requireProof": true, "proven": true }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(applied["savedModeId"], "fusion");
    assert_eq!(
        (applied["mode"].clone(), applied["autoModel"].clone(), applied["autoProviderSwitch"].clone()),
        (json!("guardrails"), json!(true), json!(true))
    );
    // The same mode again changes no guarded option and raises nothing: no proof.
    let (_, dry) =
        post(d.port, "savedModes:apply", json!(["s_empty", "fusion", { "dryRun": true }]), Some(TOKEN)).await;
    assert_eq!(dry, json!({ "needsProof": false, "raisesMode": false }));

    // Sandbox is not entered from here: everything else applies and the reply says so.
    let (_, sandbox) = post(d.port, "savedModes:apply", json!(["s_empty", "risky-business"]), Some(TOKEN)).await;
    assert_eq!(sandbox["needsComputer"], "sandbox");
    assert_eq!((sandbox["executionMode"].clone(), sandbox["mode"].clone()), (json!("worktree"), json!("guardrails")));
    assert_eq!(
        (sandbox["savedModeId"].clone(), sandbox["offline"].clone(), sandbox["incognito"].clone()),
        (json!("risky-business"), json!(false), json!(false))
    );
    // (A chat on a cloud model is never taken offline, as in the Mode panel.)

    // A chat with messages cannot change where it runs: that stays, and the reply names it. A local model
    // chat is left out of Cloud only.
    let (_, kept) = post(d.port, "savedModes:apply", json!(["s_local", "cloud"]), Some(TOKEN)).await;
    assert_eq!((kept["executionMode"].clone(), kept["savedModeId"].clone()), (json!("unified"), json!("cloud")));
    assert_eq!(kept["skipped"], json!(["cloudOnly", "executionMode"]));
    assert!(kept.get("cloudOnly").is_none_or(|v| v != &json!(true)));

    for bad in [json!(["s_nobody", "fusion"]), json!(["s_empty", "no-such-mode"])] {
        let (status, _) = post(d.port, "savedModes:apply", bad, Some(TOKEN)).await;
        assert_ne!(status, 200);
    }

    // An edit's dry run says whether it raises a mode, and writes nothing.
    let star = json!([{ "kind": "star", "modeId": "fusion" }, { "dryRun": true }]);
    let (_, dry) = post(d.port, "savedModes:edit", star, Some(TOKEN)).await;
    assert_eq!(dry, json!({ "raisesMode": false }), "Guardrails is the default already");
    assert!(on_disk().get("defaultSavedModeId").is_none());

    // The first edit while no list is saved stores the starters with the change.
    assert!(on_disk().get("savedModes").is_none());
    let (_, listed) =
        post(d.port, "savedModes:edit", json!([{ "kind": "star", "modeId": "fusion" }]), Some(TOKEN)).await;
    let ids = |v: &Value| {
        v["savedModes"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect::<Vec<_>>()
    };
    assert_eq!(ids(&listed), ["cloud", "fusion", "local", "risky-business"]);
    assert_eq!(listed["defaultSavedModeId"], "fusion");
    assert_eq!(on_disk()["savedModes"].as_array().unwrap().len(), 4);
    assert_eq!(on_disk()["defaultSavedModeId"], "fusion");

    // Save from a chat: at the top, the chat is in it, and it can be starred at once.
    let (_, listed) = post(
        d.port,
        "savedModes:edit",
        json!([{ "kind": "saveFromChat", "chatId": "s_local", "name": " Night shift ", "star": true }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(ids(&listed), ["night-shift", "cloud", "fusion", "local", "risky-business"]);
    assert_eq!(listed["savedModes"][0]["name"], "Night shift");
    assert_eq!(listed["savedModes"][0]["options"]["executionMode"], "unified");
    assert_eq!(listed["savedModes"][0]["icon"], "sparkle");
    assert_eq!(listed["defaultSavedModeId"], "night-shift");
    let (_, saved_from) = post(d.port, "session:get", json!(["s_local"]), Some(TOKEN)).await;
    assert_eq!(saved_from["savedModeId"], "night-shift");

    // Update from the chat, rename and duplicate (next to the original).
    let (_, _) = post(d.port, "session:setOptions", json!(["s_local", { "incognito": true }]), Some(TOKEN)).await;
    let (_, listed) = post(
        d.port,
        "savedModes:edit",
        json!([{ "kind": "updateFromChat", "chatId": "s_local", "modeId": "night-shift" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(listed["savedModes"][0]["options"]["incognito"], true);
    let (_, listed) = post(
        d.port,
        "savedModes:edit",
        json!([{ "kind": "rename", "modeId": "night-shift", "name": "Late" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(
        (listed["savedModes"][0]["id"].clone(), listed["savedModes"][0]["name"].clone()),
        (json!("night-shift"), json!("Late"))
    );
    let (_, listed) =
        post(d.port, "savedModes:edit", json!([{ "kind": "duplicate", "modeId": "night-shift" }]), Some(TOKEN)).await;
    assert_eq!(ids(&listed)[..3], ["night-shift", "late-copy", "cloud"]);
    assert_eq!(listed["savedModes"][1]["name"], "Late copy");

    // Deleting the starred mode clears the star; an unknown one is refused.
    let (_, listed) =
        post(d.port, "savedModes:edit", json!([{ "kind": "delete", "modeId": "night-shift" }]), Some(TOKEN)).await;
    assert!(!ids(&listed).contains(&"night-shift".to_string()));
    assert!(listed["defaultSavedModeId"].is_null());
    assert!(on_disk()["defaultSavedModeId"].is_null());
    let (status, _) =
        post(d.port, "savedModes:edit", json!([{ "kind": "delete", "modeId": "night-shift" }]), Some(TOKEN)).await;
    assert_ne!(status, 200);
    let (_, listed) =
        post(d.port, "savedModes:edit", json!([{ "kind": "star", "modeId": "cloud" }]), Some(TOKEN)).await;
    assert_eq!(listed["defaultSavedModeId"], "cloud");
    let (_, listed) = post(d.port, "savedModes:edit", json!([{ "kind": "star", "modeId": null }]), Some(TOKEN)).await;
    assert!(listed["defaultSavedModeId"].is_null());
    let (status, _) = post(
        d.port,
        "savedModes:edit",
        json!([{ "kind": "rename", "modeId": "cloud", "name": "bad\u{7}" }]),
        Some(TOKEN),
    )
    .await;
    assert_ne!(status, 200);
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

/// Saved Voice, Photo and Video configurations for a paired phone: `mediaConfigurations:apply` writes the chat's
/// settings from the computer's own list, to a chat of the right kind only.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_applies_a_saved_media_configuration_through_the_daemon() {
    let data = std::env::temp_dir().join(format!("nekkod-media-configs-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "mediaConfigurations": [
            { "id": "warm", "name": "Warm", "mode": "voice", "params": { "task": "edit", "denoise": true, "speed": 1.25, "ffmpegPath": "/bin/sh" } },
            { "id": "cinema", "name": "Cinema", "mode": "photo", "params": { "modelId": "image/flux", "width": 1344, "height": 768, "cfgScale": 4.5 } },
            { "id": "clip", "name": "Clip", "mode": "video", "params": { "modelId": "image/wan", "width": 832, "height": 480, "steps": 99 } },
        ] })
        .to_string(),
    )
    .unwrap();
    let chat = |id: &str, kind: &str, extra: Value| {
        let mut c = json!({ "id": id, "title": "T", "updatedAt": 5, "chatType": kind, "messages": [] });
        for (k, v) in extra.as_object().unwrap() {
            c[k] = v.clone();
        }
        std::fs::write(sessions.join(format!("{id}.json")), serde_json::to_vec(&c).unwrap()).unwrap();
    };
    chat("s_voice", "voice", json!({ "voiceParams": { "task": "narrate", "voiceId": "Samantha", "format": "wav" } }));
    chat("s_photo", "image", json!({ "imageParams": { "modelId": "image/sd", "steps": 28, "seed": 7 } }));
    chat("s_video", "video", json!({ "imageParams": { "steps": 12 } }));
    let d = start_with(&data);

    // Voice: the configuration's settings over the chat's, the chat's own voice gone, nothing unknown arrives.
    let (_, voice) = post(d.port, "mediaConfigurations:apply", json!(["s_voice", "warm"]), Some(TOKEN)).await;
    assert_eq!(
        voice["voiceParams"],
        json!({ "task": "edit", "denoise": true, "speed": 1.25, "format": "wav" }),
        "{voice}"
    );
    // Photo keeps what the configuration does not name; a fraction the phone could not sign is applied as it is.
    let (_, photo) = post(d.port, "mediaConfigurations:apply", json!(["s_photo", "cinema"]), Some(TOKEN)).await;
    assert_eq!(
        photo["imageParams"],
        json!({ "modelId": "image/flux", "width": 1344, "height": 768, "cfgScale": 4.5, "steps": 28, "seed": 7 }),
        "{photo}"
    );
    // Video holds a model and a shape only: how the chat samples is left alone.
    let (_, video) = post(d.port, "mediaConfigurations:apply", json!(["s_video", "clip"]), Some(TOKEN)).await;
    assert_eq!(
        video["imageParams"],
        json!({ "modelId": "image/wan", "width": 832, "height": 480, "steps": 12 }),
        "{video}"
    );
    let (_, saved) = post(d.port, "session:get", json!(["s_video"]), Some(TOKEN)).await;
    assert_eq!(saved["imageParams"]["width"], 832);

    // Another kind of chat, an unknown configuration or chat, and a malformed request all change nothing.
    for bad in [
        json!(["s_photo", "warm"]),
        json!(["s_voice", "cinema"]),
        json!(["s_video", "cinema"]),
        json!(["s_voice", "nobody"]),
        json!(["s_nobody", "warm"]),
        json!(["s_voice", "Warm"]),
    ] {
        let (status, body) = post(d.port, "mediaConfigurations:apply", bad.clone(), Some(TOKEN)).await;
        assert_ne!(status, 200, "{bad}: {body}");
    }
    let (_, again) = post(d.port, "session:get", json!(["s_photo"]), Some(TOKEN)).await;
    assert_eq!(again["imageParams"]["width"], 1344);
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Next up reads the token owner's own tasks with due dates, and writes back
/// only once the person turned updates on for that tool.
#[tokio::test(flavor = "multi_thread")]
async fn next_up_reads_my_tasks_and_writes_back_only_when_turned_on() {
    use std::sync::{Arc, Mutex};

    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = seen.clone();
    let service = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let log = log.clone();
        async move {
            assert_eq!(req.headers()["authorization"], "Bearer fake-floop-token");
            let line = format!("{} {}", req.method(), req.uri());
            log.lock().unwrap().push(line.clone());
            match line.as_str() {
                "GET /api/v1/me" => axum::Json(json!({ "actor": { "name": "Sam" } })),
                "GET /api/v1/items?assignee=me&open=true&limit=100" => {
                    axum::Json(json!([{ "number": 7, "title": "Ship it", "status": "todo", "dueOn": "2026-12-24" }]))
                }
                _ => axum::Json(json!({ "ok": true })),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let service_url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
    let data = tempfile::tempdir().unwrap();
    let mut d = start_with_env(
        data.path(),
        json!({}),
        &[
            ("HTTP_PROXY", Some("http://127.0.0.1:9")),
            ("HTTPS_PROXY", Some("http://127.0.0.1:9")),
            ("NO_PROXY", Some("127.0.0.1")),
        ],
    );
    boot_settled(data.path());
    d.scratch = Some(data.keep());
    let port = d.port;
    let call = |channel, args| async move { post(port, channel, args, Some(TOKEN)).await };

    let (status, _) = call("connector:connect", json!(["floop", "fake-floop-token", { "url": service_url }])).await;
    assert_eq!(status, 200);
    let (status, mine) = call("connector:assigned", json!(["floop"])).await;
    assert_eq!(status, 200, "{mine}");
    assert_eq!(mine["me"], json!(["Sam"]));
    assert_eq!(mine["items"][0]["title"], "#7 Ship it");
    assert_eq!(mine["items"][0]["due"], "2026-12-24");

    let (_, refused) = call("connector:act", json!(["floop", "7", "done"])).await;
    assert_eq!(refused["error"], "Turn on updates for this tool in Next up's menu first.");
    assert!(!seen.lock().unwrap().iter().any(|l| l.starts_with("POST")), "nothing was written while off");

    let (status, _) = call(
        "settings:update",
        json!([{ "nextUp": { "show": true, "side": "right", "tab": "next", "writeBack": ["floop"] } }]),
    )
    .await;
    assert_eq!(status, 200);
    let (status, done) = call("connector:act", json!(["floop", "7", "done"])).await;
    assert_eq!(status, 200, "{done}");
    let (status, _) = call("connector:act", json!(["floop", "7", "comment", "Done from Next up"])).await;
    assert_eq!(status, 200);
    let posts: Vec<String> = seen.lock().unwrap().iter().filter(|l| l.starts_with("POST")).cloned().collect();
    assert_eq!(posts, ["POST /api/v1/items/7/done", "POST /api/v1/items/7/comments"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn next_up_keeps_to_dos_and_notes_for_every_window_and_refuses_bad_ones() {
    let data = tempfile::tempdir().unwrap();
    let d = start_with(data.path());
    let call = |channel, args| async move { post(d.port, channel, args, Some(TOKEN)).await };

    let (status, empty) = call("notebook:get", json!([])).await;
    assert_eq!(status, 200, "{empty}");
    assert_eq!(empty, json!({ "todos": [], "notes": [] }));
    let ops = json!([[
        { "op": "put", "item": { "kind": "todo", "id": "t1", "text": "Call Sam", "done": false, "createdAt": 1 } },
        { "op": "put", "item": { "kind": "note", "id": "n1", "text": "Ideas", "createdAt": 1, "updatedAt": 1 } },
    ]]);
    let (status, book) = call("notebook:update", ops).await;
    assert_eq!(status, 200, "{book}");
    assert_eq!(book["todos"][0]["text"], "Call Sam");
    let (_, again) = call("notebook:get", json!([])).await;
    assert_eq!(again, book);
    let (status, _) = call(
        "notebook:update",
        json!([[{ "op": "put", "item": { "kind": "prompt", "id": "p", "name": "x", "body": "y" } }]]),
    )
    .await;
    assert_ne!(status, 200, "only to-dos and notes go in");
    let (_, removed) = call("notebook:update", json!([[{ "op": "remove", "kind": "note", "id": "n1" }]])).await;
    assert_eq!(removed["notes"], json!([]));
    assert_eq!(removed["todos"], book["todos"]);
    drop(d);
}

/// A paired phone saves, stars and deletes saved configurations through the daemon: the chat's own settings under
/// the name typed, one star per mode, and nothing else in the settings changes.
#[tokio::test(flavor = "multi_thread")]
async fn a_phone_saves_stars_and_deletes_media_configurations_through_the_daemon() {
    let data = std::env::temp_dir().join(format!("nekkod-media-config-writes-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "theme": "dark", "mediaConfigurations": [
            { "id": "warm", "name": "Warm", "mode": "voice", "params": { "speed": 1.25 } },
        ], "defaultMediaConfigurations": { "voice": "warm" } })
        .to_string(),
    )
    .unwrap();
    let chat = |id: &str, kind: &str, extra: Value| {
        let mut c = json!({ "id": id, "title": "T", "updatedAt": 5, "chatType": kind, "messages": [] });
        for (k, v) in extra.as_object().unwrap() {
            c[k] = v.clone();
        }
        std::fs::write(sessions.join(format!("{id}.json")), serde_json::to_vec(&c).unwrap()).unwrap();
    };
    chat("s_voice", "voice", json!({ "voiceParams": { "task": "edit", "voiceId": "Samantha", "speed": 1.1 } }));
    chat(
        "s_photo",
        "image",
        json!({ "imageParams": { "modelId": "image/flux", "width": 1344, "height": 768, "steps": 4 } }),
    );
    chat(
        "s_video",
        "video",
        json!({ "imageParams": { "modelId": "image/wan", "width": 832, "height": 480, "steps": 9 } }),
    );
    let d = start_with(&data);

    // Save: the chat's current settings for its mode, under the typed name, newest first, never another chat kind's.
    let (_, saved) =
        post(d.port, "mediaConfigurations:save", json!(["s_photo", "photo", "  Cinema   wide "]), Some(TOKEN)).await;
    assert_eq!(saved["mediaConfigurations"][0]["id"], "cinema-wide", "{saved}");
    assert_eq!(saved["mediaConfigurations"][0]["name"], "Cinema wide");
    assert_eq!(
        saved["mediaConfigurations"][0]["params"],
        json!({ "modelId": "image/flux", "width": 1344, "height": 768, "steps": 4, "cfgScale": 4.5, "seed": -1 })
    );
    assert_eq!(saved["mediaConfigurations"][1]["id"], "warm");
    assert_eq!(saved["defaultMediaConfigurations"], json!({ "voice": "warm" }));
    assert!(saved.get("theme").is_none(), "only the saved list comes back");
    let (_, video) = post(d.port, "mediaConfigurations:save", json!(["s_video", "video", "Clip"]), Some(TOKEN)).await;
    assert_eq!(
        video["mediaConfigurations"][0]["params"],
        json!({ "modelId": "image/wan", "width": 832, "height": 480 }),
        "{video}"
    );
    let (_, twin) = post(d.port, "mediaConfigurations:save", json!(["s_voice", "voice", "Warm"]), Some(TOKEN)).await;
    assert_eq!(twin["mediaConfigurations"][0]["id"], "warm-2", "{twin}");
    assert_eq!(twin["mediaConfigurations"][0]["params"]["voiceId"], "Samantha");
    assert_eq!(twin["mediaConfigurations"][0]["params"]["task"], "edit");

    // Star: one per mode; null clears it; another mode's configuration is not this mode's.
    let (_, star) = post(d.port, "mediaConfigurations:setDefault", json!(["photo", "cinema-wide"]), Some(TOKEN)).await;
    assert_eq!(star["defaultMediaConfigurations"], json!({ "voice": "warm", "photo": "cinema-wide" }), "{star}");
    let (_, moved) = post(d.port, "mediaConfigurations:setDefault", json!(["voice", "warm-2"]), Some(TOKEN)).await;
    assert_eq!(moved["defaultMediaConfigurations"]["voice"], "warm-2");
    let (_, cleared) = post(d.port, "mediaConfigurations:setDefault", json!(["photo", null]), Some(TOKEN)).await;
    assert_eq!(cleared["defaultMediaConfigurations"], json!({ "voice": "warm-2" }), "{cleared}");
    let (status, body) = post(d.port, "mediaConfigurations:setDefault", json!(["photo", "warm"]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{body}");

    // Delete: gone from the list, and its star with it.
    let (_, gone) = post(d.port, "mediaConfigurations:delete", json!(["warm-2"]), Some(TOKEN)).await;
    assert!(gone["mediaConfigurations"].as_array().unwrap().iter().all(|c| c["id"] != "warm-2"), "{gone}");
    assert_eq!(gone["defaultMediaConfigurations"], json!({}), "{gone}");
    let (status, body) = post(d.port, "mediaConfigurations:delete", json!(["warm-2"]), Some(TOKEN)).await;
    assert_ne!(status, 200, "deleting it twice: {body}");

    // Nothing else in the settings moved, and a malformed or mismatched request writes nothing.
    for (channel, bad) in [
        ("mediaConfigurations:save", json!(["s_voice", "photo", "Wrong kind"])),
        ("mediaConfigurations:save", json!(["s_nobody", "voice", "No chat"])),
        ("mediaConfigurations:save", json!(["s_voice", "voice", "   "])),
        ("mediaConfigurations:save", json!(["s_voice", "voice", "a\nb"])),
        ("mediaConfigurations:save", json!(["s_voice", "voice", "x".repeat(41)])),
        ("mediaConfigurations:save", json!(["s_voice", "voice", "A", { "params": { "speed": 2 } }])),
        ("mediaConfigurations:setDefault", json!(["song", "warm"])),
        ("mediaConfigurations:delete", json!(["Warm"])),
    ] {
        let (status, body) = post(d.port, channel, bad.clone(), Some(TOKEN)).await;
        assert_ne!(status, 200, "{channel} {bad}: {body}");
    }
    let (_, settings) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["theme"], "dark");
    let ids: Vec<&str> =
        settings["mediaConfigurations"].as_array().unwrap().iter().filter_map(|c| c["id"].as_str()).collect();
    assert_eq!(ids, ["clip", "cinema-wide", "warm"], "{settings}");

    // At most 24 of a mode.
    for n in 0..30 {
        let (status, _) =
            post(d.port, "mediaConfigurations:save", json!(["s_photo", "photo", format!("P {n}")]), Some(TOKEN)).await;
        assert_eq!(status == 200, n < 23, "{n}");
    }
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn setup_cloud_pin_survives_chat_creation() {
    let dir = std::env::temp_dir().join(format!("nekko-cloud-pin-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let d = start_with(&dir);
    let patch = json!({"providers":[{"id":"one","kind":"openai"},{"id":"two","kind":"anthropic"}],
        "defaultProviderId":"one", "defaultSavedModeId":"cloud",
        "defaultSessionOptions":{"autoModel":true,"autoProviderSwitch":false,"cloudOnly":true,"offline":false}});
    let (status, saved) = post(d.port, "settings:update", json!([patch]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(saved["defaultProviderId"], "one");
    assert_eq!(saved["providers"].as_array().unwrap().len(), 2);
    let (status, chat) = post(d.port, "session:create", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(chat["cloudOnly"], true);
    assert_eq!(chat["autoProviderSwitch"], false);
}
