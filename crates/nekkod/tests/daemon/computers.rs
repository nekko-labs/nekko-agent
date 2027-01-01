//! Two real daemons, the way a MacBook reaches a desktop: one pairs with the
//! other through a relay and calls across it. The relay here only moves frames.

use crate::common::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

type Tx = mpsc::UnboundedSender<Message>;

#[derive(Default)]
struct Room {
    agent: Option<Tx>,
    clients: HashMap<String, Tx>,
}

/// The relay's frame rules (apps/relay-server/src/server.ts), by room.
async fn relay() -> String {
    relay_with(Arc::default()).await
}

/// `relay`, which drops every call to the host while `mute` is set: the link
/// stays online, and the host never answers.
async fn relay_with(mute: Arc<AtomicBool>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let rooms: Arc<Mutex<HashMap<String, Room>>> = Arc::default();
    tokio::spawn(async move {
        let mut next = 0;
        while let Ok((tcp, _)) = listener.accept().await {
            next += 1;
            let (rooms, cid, mute) = (rooms.clone(), format!("c{next}"), mute.clone());
            tokio::spawn(async move {
                let mut agent = false;
                let mut code = String::new();
                #[allow(clippy::result_large_err)] // tungstenite's callback signature
                let ws = tokio_tungstenite::accept_hdr_async(
                    tcp,
                    |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
                     res: tokio_tungstenite::tungstenite::handshake::server::Response| {
                        agent = req.uri().to_string().contains("role=agent");
                        let q = req.uri().query().unwrap_or_default();
                        code = q.split('&').find_map(|kv| kv.strip_prefix("room=")).unwrap_or_default().to_string();
                        Ok(res)
                    },
                )
                .await
                .unwrap();
                let (mut sink, mut stream) = ws.split();
                let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
                tokio::spawn(async move {
                    while let Some(m) = rx.recv().await {
                        let close = matches!(m, Message::Close(_));
                        if sink.send(m).await.is_err() || close {
                            return;
                        }
                    }
                });
                let text = |v: Value| Message::text(v.to_string());
                {
                    let mut all = rooms.lock().unwrap();
                    let r = all.entry(code.clone()).or_default();
                    if agent {
                        r.agent = Some(tx.clone());
                        for (id, c) in &r.clients {
                            let _ = c.send(text(json!({ "type": "agent-online" })));
                            let _ = tx.send(text(json!({ "type": "client-open", "cid": id })));
                        }
                    } else {
                        r.clients.insert(cid.clone(), tx.clone());
                        let online = r.agent.is_some();
                        let _ = tx.send(text(json!({ "type": if online { "agent-online" } else { "agent-offline" } })));
                        if let Some(a) = &r.agent {
                            let _ = a.send(text(json!({ "type": "client-open", "cid": cid })));
                        }
                    }
                }
                while let Some(Ok(m)) = stream.next().await {
                    let Message::Text(t) = m else { continue };
                    let mut all = rooms.lock().unwrap();
                    let r = all.entry(code.clone()).or_default();
                    if !agent {
                        if mute.load(Ordering::SeqCst) {
                            continue;
                        }
                        if let Some(a) = &r.agent {
                            let _ = a.send(text(json!({ "type": "c", "cid": cid, "data": t.as_str() })));
                        }
                        continue;
                    }
                    let f: Value = serde_json::from_str(t.as_str()).unwrap();
                    let Some(c) = f["cid"].as_str().and_then(|id| r.clients.get(id)) else { continue };
                    match f["type"].as_str() {
                        Some("d") => {
                            let _ = c.send(Message::text(f["data"].as_str().unwrap()));
                        }
                        Some("kick") => {
                            let close = tokio_tungstenite::tungstenite::protocol::CloseFrame {
                                code: 4001.into(),
                                reason: "kicked by agent".into(),
                            };
                            let _ = c.send(Message::Close(Some(close)));
                        }
                        _ => {}
                    }
                }
                let mut all = rooms.lock().unwrap();
                let r = all.entry(code.clone()).or_default();
                if agent {
                    r.agent = None;
                    for c in r.clients.values() {
                        let _ = c.send(Message::text(json!({ "type": "agent-offline" }).to_string()));
                    }
                } else {
                    r.clients.remove(&cid);
                    if let Some(a) = &r.agent {
                        let _ = a.send(Message::text(json!({ "type": "client-close", "cid": cid }).to_string()));
                    }
                }
            });
        }
    });
    url
}

/// A call as the desktop window makes it, on its socket.
struct Window {
    socket: Socket,
    next: u64,
}

impl Window {
    async fn open(port: u16) -> Self {
        Self { socket: ws(port, &format!("/api/ws?token={TOKEN}"), None).await.unwrap(), next: 0 }
    }

    async fn call(&mut self, channel: &str, args: Value) -> Result<Value, String> {
        self.next += 1;
        let frame = json!({ "id": self.next, "channel": channel, "args": args });
        self.socket.send(Message::text(frame.to_string())).await.unwrap();
        loop {
            let v = next_json(&mut self.socket, Duration::from_secs(40)).await.expect("a reply");
            if v["id"] != json!(self.next) {
                continue;
            }
            return match v["error"].as_str() {
                Some(e) => Err(e.to_string()),
                None => Ok(v["result"].clone()),
            };
        }
    }

    async fn state_of(&mut self, id: &str) -> String {
        let list = self.call("computers:list", json!([])).await.unwrap();
        let found = list.as_array().unwrap().iter().find(|c| c["id"] == id).cloned();
        found.map_or_else(String::new, |c| c["state"].as_str().unwrap().to_string())
    }

    async fn wait_state(&mut self, id: &str, want: &str) {
        for _ in 0..200 {
            if self.state_of(id).await == want {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("never reached {want}: {}", self.state_of(id).await);
    }
}

fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("nekkod-computers-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

const FILE_VAULT: &[(&str, Option<&str>)] = &[("NEKKO_FILE_VAULT", Some("1"))];

#[tokio::test(flavor = "multi_thread")]
async fn one_daemon_pairs_with_another_and_calls_across() {
    let url = relay().await;
    let (host_dir, laptop_dir) = (scratch("host"), scratch("laptop"));
    let failure = json!({"message":"Usage limit reached", "afterMessageId":"u1"});
    let failed = json!({
        "id":"s_reset", "title":"Reset", "createdAt":1, "updatedAt":1,
        "messages":[{"id":"u1", "role":"user", "content":"go"}], "turnFailure":failure,
    });
    std::fs::create_dir_all(host_dir.join("sessions")).unwrap();
    std::fs::write(host_dir.join("sessions/s_reset.json"), failed.to_string()).unwrap();
    // Longer than one read of a chat sends, with tool output that would not fit in one page.
    let output = "x".repeat(60_000);
    let messages: Vec<Value> = (0..320)
        .map(|i| json!({ "id": format!("m{i}"), "role": "tool", "content": "", "toolResult": { "toolCallId": "c", "output": output } }))
        .collect();
    let long = json!({ "id": "s_long", "title": "Long", "createdAt": 1, "updatedAt": 1, "messages": messages });
    std::fs::write(host_dir.join("sessions/s_long.json"), long.to_string()).unwrap();
    let host = start_with_env(&host_dir, json!({}), FILE_VAULT);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);

    let (_, status) = post(host.port, "remote:enable", json!([url]), Some(TOKEN)).await;
    assert_eq!(status["enabled"], true, "{status}");
    let (_, pairing) = post(host.port, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host.port, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });

    let mut window = Window::open(laptop.port).await;
    let paired = window.call("computers:pair", json!([link])).await.unwrap();
    let id = paired["id"].as_str().unwrap().to_string();
    window.wait_state(&id, "online").await;

    // A long chat is read whole, a page at a time, each page small.
    let chat = format!("@{id}:s_long");
    let (mut before, mut ids) = (Value::Null, Vec::new());
    loop {
        let page = window.call("session:page", json!([chat, before])).await.unwrap();
        assert_eq!(page["id"], json!(chat));
        assert_eq!(page.get("title").is_some(), before.is_null(), "the first page has the chat's own fields");
        assert!(page.to_string().len() < 1_100_000, "{}", page.to_string().len());
        assert_eq!(page["messages"][0]["toolResult"]["output"], json!(output), "tool output comes whole");
        let got: Vec<Value> = page["messages"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect();
        before = got[0].clone();
        ids.splice(0..0, got);
        assert_eq!(page["omittedMessages"], json!(320 - ids.len()));
        if ids.len() == 320 {
            break;
        }
    }
    assert_eq!(ids, (0..320).map(|i| json!(format!("m{i}"))).collect::<Vec<_>>());
    let gone = window.call("session:page", json!([chat, "nope"])).await.unwrap_err();
    assert!(gone.to_string().contains("message-gone"), "{gone}");
    // The first page says earlier ones can be asked for.
    let newest = window.call("session:page", json!([chat])).await.unwrap();
    assert_eq!(newest["earlierPages"], json!(true));
    // One tool's output in full, and a clip added to the chat over there in pieces.
    let part = window.call("session:toolOutput", json!([chat, "m0", 59_990])).await.unwrap();
    assert_eq!(part, json!({ "text": "x".repeat(10), "next": 60_000, "total": 60_000 }));
    let piece = |offset: u32, text: &str| json!([chat, "upload-1234", "clip.mp4", offset, 8, text]);
    let first = window.call("attachment:upload", piece(0, "AAECAw==")).await.unwrap();
    assert_eq!(first, json!({ "received": 4, "done": false }));
    let last = window.call("attachment:upload", piece(4, "BAUGBw==")).await.unwrap();
    assert_eq!(last, json!({ "received": 8, "done": true }));
    let clip = window.call("session:page", json!([chat])).await.unwrap()["attachedPaths"][0].clone();
    assert_eq!(std::fs::read(clip.as_str().unwrap()).unwrap(), [0, 1, 2, 3, 4, 5, 6, 7]);
    // A path of this computer means nothing over there, and is refused.
    let local = laptop_dir.join("clip.mp4");
    assert!(window.call("session:setAttachments", json!([chat, [local]])).await.is_err());
    // Opened at once, it is the newest 300 and says how many it left out.
    let opened = window.call("session:get", json!([chat])).await.unwrap();
    assert_eq!((opened["messages"].as_array().unwrap().len(), &opened["omittedMessages"]), (300, &json!(20)));

    // The agent's paths never reach it: only the window's socket does.
    let (code, body) = post(laptop.port, "computers:list", json!([]), Some(TOKEN)).await;
    assert_ne!(code, 200, "{body}");

    let (code, body) = post(laptop.port, "computers:refresh", json!([]), Some(TOKEN)).await;
    assert_ne!(code, 200, "{body}");

    // A chat made on the host is visible, and readable whole, from here.
    let (_, chat) = post(host.port, "session:create", json!([{ "title": "On gomi" }]), Some(TOKEN)).await;
    let chat_id = chat["id"].as_str().unwrap();
    assert_eq!(window.call("computers:refresh", json!([])).await.unwrap(), json!([]));
    let merged = window.call("sessions:summaries", json!([])).await.unwrap();
    let qualified = format!("@{id}:{chat_id}");
    assert!(merged.as_array().unwrap().iter().any(|s| s["id"] == qualified), "{merged}");
    let list = window.call("computers:call", json!([id, "sessions:summaries", []])).await.unwrap();
    assert!(list.to_string().contains(chat_id), "{list}");
    let read = window.call("computers:call", json!([id, "session:get", [chat_id]])).await.unwrap();
    assert_eq!(read["id"], json!(chat_id));

    // The window can schedule, cancel and dismiss the host's actual failed reply.
    let reset = format!("@{id}:s_reset");
    let options = |f: &Value| json!([reset, {"turnFailure":f}]);
    let mut scheduled = failure.clone();
    scheduled["continueAt"] = json!(nekko_js::now_ms() + 3_600_000);
    let saved = window.call("session:setOptions", options(&scheduled)).await.unwrap();
    assert_eq!(saved["id"], reset);
    assert_eq!(saved["turnFailure"], scheduled);
    assert_eq!(post(host.port, "session:get", json!(["s_reset"]), Some(TOKEN)).await.1["turnFailure"], scheduled);
    let mut stale = scheduled.clone();
    stale["message"] = json!("another error");
    assert!(window.call("session:setOptions", options(&stale)).await.is_err());
    assert_eq!(window.call("session:get", json!([reset])).await.unwrap()["turnFailure"], scheduled);
    let cancelled = window.call("session:setOptions", options(&failure)).await.unwrap();
    assert_eq!(cancelled["turnFailure"], failure);
    window.call("session:setOptions", options(&scheduled)).await.unwrap();
    window.call("session:setOptions", options(&Value::Null)).await.unwrap();
    assert!(window.call("session:setOptions", options(&scheduled)).await.is_err());
    assert_eq!(window.call("session:get", json!([reset])).await.unwrap().get("turnFailure"), Some(&Value::Null));

    // An unsent draft is written to and read from the host, not the laptop.
    let draft = json!({ "text": "unsent @computer:text", "images": [], "videos": ["data:video/webm;base64,AAAA"] });
    let saved = window.call("session:setComposerDraft", json!([qualified, "", draft])).await.unwrap();
    let expected = json!({ "revision": saved["revision"], "draft": draft });
    assert_eq!(window.call("session:getComposerDraft", json!([qualified])).await.unwrap(), expected);
    assert_eq!(post(host.port, "session:getComposerDraft", json!([chat_id]), Some(TOKEN)).await, (200, expected));
    assert_eq!(post(laptop.port, "session:getComposerDraft", json!([chat_id]), Some(TOKEN)).await.0, 400);
    let sweep = window.call("session:delete", json!([qualified, { "onlyIfNoComposerDraft": true }])).await.unwrap_err();
    assert!(sweep.contains("composer-draft-present:"), "{sweep}");

    // A folder there is added by its path and joins the chat, as the window's Add folder does.
    let folder = host_dir.join("their-project");
    std::fs::create_dir_all(&folder).unwrap();
    let added = window.call("computers:call", json!([id, "workspace:addByPath", [folder]])).await.unwrap();
    let folder_id = added[0]["id"].as_str().unwrap();
    let main = json!([qualified, format!("@{id}:{folder_id}")]);
    let set = window.call("session:setWorkspace", main).await.unwrap();
    assert_eq!((&set["id"], &set["workspaceId"]), (&json!(qualified), &json!(format!("@{id}:{folder_id}"))));
    window.call("session:setSupportingWorkspaces", json!([qualified, []])).await.unwrap();
    let there = post(host.port, "session:get", json!([chat_id]), Some(TOKEN)).await.1;
    assert_eq!(there["workspaceId"], folder_id);
    // Its repositories are listed there, and a clone it may not make is its own refusal, not the gate's.
    let repos = window.call("computers:call", json!([id, "repos:list", [""]])).await.unwrap();
    assert_eq!(repos["providers"], json!([]), "{repos}");
    let pick = json!({ "provider": "github", "fullName": "me/app", "cloneUrl": "https://github.com/me/app.git" });
    let refused = window.call("computers:call", json!([id, "repos:clone", [pick]])).await.unwrap_err();
    assert!(!refused.contains("channel-denied"), "{refused}");

    // It has the computer class, and no reach into the host's accounts.
    let replay = window.call("computers:call", json!([id, "agent:replay", [chat_id]])).await.unwrap();
    assert!(replay.is_null(), "{replay}");
    let refused = window.call("computers:call", json!([id, "providers:save", [{}]])).await.unwrap_err();
    assert!(refused.contains("channel-denied"), "{refused}");

    // Neither is signed in to an account, so neither owns the other: its models are used, not managed.
    let listed = window.call("computers:list", json!([])).await.unwrap();
    assert_eq!(listed[0]["owner"], json!(false), "{listed}");
    for (channel, args, why) in [
        ("engine:deleteModel", json!(["m", "/m.gguf"]), "owner-only"),
        ("engine:downloadModel", json!(["acme/tiny-GGUF", "Q4_K_M"]), "owner-only"),
        ("settings:update", json!([{ "favoriteModels": ["nekko-engine::m"] }]), "setting-denied"),
    ] {
        let refused = window.call("computers:call", json!([id, channel, args])).await.unwrap_err();
        assert!(refused.contains(why), "{channel}: {refused}");
    }

    // The list on disk holds no secret.
    let saved = std::fs::read_to_string(laptop_dir.join("computers.json")).unwrap();
    assert!(!saved.contains(pairing["key"].as_str().unwrap()), "{saved}");

    // Still paired after the laptop restarts, and with no code.
    drop(window);
    drop(laptop);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    let mut window = Window::open(laptop.port).await;
    window.wait_state(&id, "online").await;

    // The host removes it: the link stops for good.
    let (_, devices) = post(host.port, "remote:devices", json!([]), Some(TOKEN)).await;
    let device = devices[0]["id"].as_str().unwrap();
    assert_eq!(devices[0]["kind"], "computer", "{devices}");
    post(host.port, "remote:revoke", json!([device]), Some(TOKEN)).await;
    window.wait_state(&id, "denied").await;

    drop(window);
    drop(laptop);
    drop(host);
    let _ = std::fs::remove_dir_all(host_dir);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

/// The Agents refresh button waits on `computers:refresh`. A computer whose
/// link stays online but never answers is named as not refreshed within the
/// refresh limit, instead of holding the button for five 120 s calls.
#[tokio::test(flavor = "multi_thread")]
async fn a_pin_or_archive_made_from_another_computer_shows_on_both_at_once() {
    let url = relay().await;
    let (host_dir, laptop_dir) = (scratch("fresh-host"), scratch("fresh-laptop"));
    let host = start_with_env(&host_dir, json!({}), FILE_VAULT);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    post(host.port, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host.port, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host.port, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });
    let (_, made) = post(host.port, "session:create", json!([]), Some(TOKEN)).await;
    let raw = made["id"].as_str().unwrap().to_string();
    post(host.port, "session:setOptions", json!([raw, { "pinned": true }]), Some(TOKEN)).await;

    let mut window = Window::open(laptop.port).await;
    let id = window.call("computers:pair", json!([link])).await.unwrap()["id"].as_str().unwrap().to_string();
    window.wait_state(&id, "online").await;
    assert_eq!(window.call("computers:refresh", json!([])).await.unwrap(), json!([]));
    let chat = format!("@{id}:{raw}");
    let row = |list: Value| list.as_array().unwrap().iter().find(|c| c["id"] == json!(chat)).cloned();
    let listed = row(window.call("sessions:summaries", json!([])).await.unwrap()).unwrap();
    assert_eq!(listed["pinned"], true, "{listed}");

    // The host's own window hears of each change, and so does every computer connected to it.
    let mut there = ws(host.port, &format!("/api/ws?token={TOKEN}"), None).await.unwrap();
    for (patch, key) in [(json!({ "pinned": false }), "pinned"), (json!({ "archivedAt": 5 }), "archivedAt")] {
        window.call("session:setOptions", json!([chat, patch])).await.unwrap();
        // The list the window reads right after, not after the next minute's refresh.
        let listed = row(window.call("sessions:summaries", json!([])).await.unwrap()).unwrap();
        assert_eq!(listed[key], patch[key], "{listed}");
        loop {
            let frame = next_json(&mut there, Duration::from_secs(10)).await.expect("the host's window is told");
            if frame["payload"]["type"] == "session_meta" && frame["payload"]["sessionId"] == json!(raw) {
                assert_eq!(frame["payload"]["summary"][key], patch[key], "{frame}");
                break;
            }
        }
    }

    // The other way round: restored on the host itself, it is back here well within the minute.
    post(host.port, "session:setOptions", json!([raw, { "archivedAt": null }]), Some(TOKEN)).await;
    let mut restored = false;
    for _ in 0..100 {
        let listed = row(window.call("sessions:summaries", json!([])).await.unwrap()).unwrap();
        restored = listed["archivedAt"].is_null();
        if restored {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(restored, "the restore on the host shows here");

    // A chat deleted from here leaves the list with it.
    window.call("session:delete", json!([chat])).await.unwrap();
    assert!(row(window.call("sessions:summaries", json!([])).await.unwrap()).is_none());

    drop(window);
    drop(laptop);
    drop(host);
    let _ = std::fs::remove_dir_all(host_dir);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_computer_that_stops_answering_does_not_hold_the_refresh() {
    let mute = Arc::new(AtomicBool::new(false));
    let url = relay_with(mute.clone()).await;
    let (host_dir, laptop_dir) = (scratch("mute-host"), scratch("mute-laptop"));
    let host = start_with_env(&host_dir, json!({}), FILE_VAULT);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    post(host.port, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host.port, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host.port, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });

    let mut window = Window::open(laptop.port).await;
    let paired = window.call("computers:pair", json!([link])).await.unwrap();
    let (id, name) = (paired["id"].as_str().unwrap().to_string(), paired["name"].clone());
    window.wait_state(&id, "online").await;
    assert_eq!(window.call("computers:refresh", json!([])).await.unwrap(), json!([]));

    mute.store(true, Ordering::SeqCst);
    let started = std::time::Instant::now();
    let unavailable = window.call("computers:refresh", json!([])).await.unwrap();
    let took = started.elapsed();
    assert_eq!(unavailable, json!([name]), "the silent computer is named");
    assert!(took < Duration::from_secs(30), "refresh waited {took:?}");
    assert_eq!(window.state_of(&id).await, "online", "the link itself never dropped");

    drop(window);
    drop(laptop);
    drop(host);
    let _ = std::fs::remove_dir_all(host_dir);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_computer_on_the_network_pairs_through_the_lobby_once_the_host_says_pair() {
    let url = relay().await;
    let (host_dir, laptop_dir) = (scratch("lobby-host"), scratch("lobby-laptop"));
    let host = start_with_env(&host_dir, json!({}), FILE_VAULT);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    post(host.port, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host.port, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host.port, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });

    // The host opens its lobby with the link it would have shown; only its window can.
    let mut at_host = Window::open(host.port).await;
    let (code, _) = post(host.port, "computers:lobbyOpen", json!([link]), Some(TOKEN)).await;
    assert_ne!(code, 200, "an agent's path never opens a lobby");
    let opened = at_host.call("computers:lobbyOpen", json!([link])).await.unwrap();
    let lobby = opened["lobby"].as_str().unwrap().to_string();

    // The laptop joins as it would from On this network, and gets the code to compare.
    let mut window = Window::open(laptop.port).await;
    let joined =
        window.call("computers:lobbyJoin", json!([{ "lobby": lobby, "relay": url, "name": "gomi" }])).await.unwrap();
    let shown = joined["code"].as_str().unwrap();
    assert_eq!(shown.len(), 7, "{joined}");
    assert!(
        window.call("computers:list", json!([])).await.unwrap().as_array().unwrap().is_empty(),
        "nothing before Pair"
    );

    // The host's owner taps Pair once it asks; the laptop pairs with the sealed link.
    let mut answered = false;
    for _ in 0..100 {
        if at_host.call("computers:lobbyAnswer", json!([true])).await.is_ok() {
            answered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(answered, "the host asked");
    let mut id = String::new();
    for _ in 0..200 {
        let list = window.call("computers:list", json!([])).await.unwrap();
        if let Some(c) = list.as_array().unwrap().first() {
            id = c["id"].as_str().unwrap().to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!id.is_empty(), "paired");
    window.wait_state(&id, "online").await;

    drop(window);
    drop(at_host);
    drop(laptop);
    drop(host);
    let _ = std::fs::remove_dir_all(host_dir);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_link_is_refused_with_what_to_do() {
    let url = relay().await;
    let (host_dir, laptop_dir) = (scratch("host2"), scratch("laptop2"));
    let host = start_with_env(&host_dir, json!({}), FILE_VAULT);
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    post(host.port, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host.port, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host.port, "remote:pair", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });
    let mut window = Window::open(laptop.port).await;
    let refused = window.call("computers:pair", json!([link])).await.unwrap_err();
    assert!(refused.contains("for a phone"), "{refused}");
    assert_eq!(window.call("computers:list", json!([])).await.unwrap(), json!([]));
    drop(host);
    drop(laptop);
    let _ = std::fs::remove_dir_all(host_dir);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_runs_a_chat_on_another_computer_and_sees_it_stream() {
    let url = relay().await;
    let rig = turn_rig(
        "computers-host",
        json!({
            "id": "s_gomi", "title": "On gomi", "messages": [], "createdAt": 1, "updatedAt": 1,
            "providerId": "p1", "modelId": "synthetic",
        }),
    );
    let model = scripted_model(vec![say_text("Hello from gomi")]).await;
    let provider = json!({
        "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port), "customModelId": "synthetic",
    });
    write_settings(&rig, json!({ "providers": [provider], "modelCatalog": { "p1": [{ "id": "synthetic" }] } })).await;

    let laptop_dir = scratch("laptop3");
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    let host = rig.d.port;
    post(host, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });

    let mut window = Window::open(laptop.port).await;
    let id = window.call("computers:pair", json!([link])).await.unwrap()["id"].as_str().unwrap().to_string();
    window.wait_state(&id, "online").await;
    let chat = format!("@{id}:s_gomi");

    // The merged list has it, under its qualified id, without any network call.
    let mut listed = false;
    for _ in 0..100 {
        let list = window.call("sessions:summaries", json!([])).await.unwrap();
        listed = list.as_array().unwrap().iter().any(|c| c["id"] == json!(chat));
        if listed {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(listed, "the host's chat shows here");

    // The other surfaces see this computer only.
    let (_, api) = post(laptop.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(!api.to_string().contains(&chat), "{api}");

    // Read it, then run it, through the same channels a local chat uses.
    let read = window.call("session:get", json!([chat])).await.unwrap();
    assert_eq!(read["id"], json!(chat));

    // The composer uses the owning provider's catalog to match the saved model.
    // This computer has no provider p1. The catalog keeps the provider scoped,
    // but its model ID must match what the host saved and what its API accepts.
    let provider = format!("@{id}:p1");
    assert_eq!(read["providerId"], json!(provider));
    assert_eq!(window.call("models:list", json!(["p1"])).await.unwrap(), json!([]));
    let models = window.call("models:list", json!([read["providerId"]])).await.unwrap();
    assert_eq!(models[0]["id"], read["modelId"], "{models}");
    assert_eq!(models[0]["providerId"], json!(provider));
    let picked = window
        .call("session:setOptions", json!([chat, {"providerId": provider, "modelId": "synthetic"}]))
        .await
        .unwrap();
    assert_eq!(picked["providerId"], json!(provider));
    let read = window.call("session:get", json!([chat])).await.unwrap();
    assert_eq!(read["providerId"], json!(provider));

    let mut stream = ws(laptop.port, &format!("/api/ws?token={TOKEN}"), None).await.unwrap();
    // As the composer sends it with Auto on: how the model was picked goes along.
    let route = json!({ "quality": "normal", "fusion": "balanced", "complex": false, "switched": true, "reason": "quick task" });
    let send = json!({
        "sessionId": chat, "providerId": read["providerId"], "modelId": models[0]["id"], "text": "Say hello",
        "route": route,
    });
    window.call("chat:send", json!([send])).await.unwrap();
    let mut said = String::new();
    let mut done = false;
    while let Some(frame) = next_json(&mut stream, Duration::from_secs(10)).await {
        if frame["channel"] != "agent:event" {
            continue;
        }
        assert_eq!(frame["payload"]["sessionId"], json!(chat), "{frame}");
        said.push_str(frame["payload"]["delta"].as_str().unwrap_or_default());
        if frame["payload"]["type"] == "done" {
            done = true;
            break;
        }
    }
    assert!(done && said.contains("Hello from gomi"), "{said}");

    // The turn ran over there: the model was called on the host, with no credential here.
    {
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0]["model"], "synthetic");
    }
    let after = window.call("session:get", json!([chat])).await.unwrap();
    assert!(after["messages"].to_string().contains("Hello from gomi"), "{after}");
    let kept = after["messages"].as_array().unwrap().iter().find_map(|m| m["turnStrategy"].get("route"));
    assert_eq!(kept, Some(&route), "{after}");

    let stale = json!([id, null, { "expectedProfile": "p_gone" }]);
    assert_eq!(window.call("computers:createSession", stale).await.unwrap_err(), "fleet-profile-changed");
    // A new chat there, from here.
    let made = window.call("computers:createSession", json!([id])).await.unwrap();
    assert!(made["id"].as_str().unwrap().starts_with(&format!("@{id}:")), "{made}");
    let (_, there) = post(host, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(there.as_array().unwrap().len(), 2, "{there}");
    // The window's own list holds it at once, not after the next minute's refresh (#5898).
    let listed = window.call("sessions:summaries", json!([])).await.unwrap();
    assert!(listed.to_string().contains(made["id"].as_str().unwrap()), "{listed}");

    // A foreign id never reaches a channel that isn't routed.
    let refused = window.call("workspace:remove", json!([chat])).await.unwrap_err();
    assert!(refused.contains("Do this on that computer"), "{refused}");

    drop(window);
    drop(laptop);
    let _ = std::fs::remove_dir_all(laptop_dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_here_uses_the_model_server_on_another_computer() {
    let url = relay().await;
    let rig = turn_rig(
        "computers-model",
        json!({ "id": "s_unused", "title": "x", "messages": [], "createdAt": 1, "updatedAt": 1 }),
    );
    // The host's Model Server, as far as its address goes.
    let model = scripted_model(vec![say_text("Answered on gomi"), say_text("Second")]).await;
    write_settings(&rig, json!({ "engine": { "port": model.port } })).await;

    let laptop_dir = scratch("laptop4");
    std::fs::create_dir_all(laptop_dir.join("sessions")).unwrap();
    let chat = json!({ "id": "s_here", "title": "Here", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(laptop_dir.join("sessions/s_here.json"), chat.to_string()).unwrap();
    let laptop = start_with_env(&laptop_dir, json!({}), FILE_VAULT);
    let host = rig.d.port;
    post(host, "remote:enable", json!([url]), Some(TOKEN)).await;
    let (_, pairing) = post(host, "remote:pairing", json!([]), Some(TOKEN)).await;
    let (_, grant) = post(host, "remote:pairComputer", json!([]), Some(TOKEN)).await;
    let link = json!({ "relayUrl": url, "room": pairing["room"], "key": pairing["key"], "hostKey": pairing["hostKey"], "pair": grant["code"], "alts": [] });
    let mut window = Window::open(laptop.port).await;
    let id = window.call("computers:pair", json!([link])).await.unwrap()["id"].as_str().unwrap().to_string();
    window.wait_state(&id, "online").await;

    // It is a provider here like any other.
    let provider = format!("computer:{id}");
    let (_, providers) = post(laptop.port, "providers:list", json!([]), Some(TOKEN)).await;
    assert!(providers.to_string().contains(&provider), "{providers}");

    // A chat on this computer, on the other computer's model.
    let send =
        json!({ "sessionId": "s_here", "providerId": provider, "modelId": "synthetic", "text": "Say something" });
    let (code, body) = post(laptop.port, "chat:send", json!([send]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{body}");
    let mut saved = String::new();
    for _ in 0..200 {
        let (_, chat) = post(laptop.port, "session:get", json!(["s_here"]), Some(TOKEN)).await;
        saved = chat["messages"].to_string();
        if saved.contains("Answered on gomi") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(saved.contains("Answered on gomi"), "{saved}");
    assert_eq!(model.requests.lock().unwrap().len(), 1, "the model ran over there");

    // An Offline chat can't use it: its address is loopback, its requests leave this computer.
    let stored = std::fs::read_to_string(laptop_dir.join("settings.json")).unwrap();
    assert!(stored.contains("computerId"), "what marks it as another machine must survive the save");
    let offline =
        json!({ "id": "s_off", "title": "Off", "offline": true, "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(laptop_dir.join("sessions/s_off.json"), offline.to_string()).unwrap();
    let served = model.requests.lock().unwrap().len();
    let send = json!({ "sessionId": "s_off", "providerId": format!("computer:{id}"), "modelId": "synthetic", "text": "Stay here" });
    post(laptop.port, "chat:send", json!([send]), Some(TOKEN)).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(model.requests.lock().unwrap().len(), served, "an Offline chat never reached the other computer");

    // Only the engine's own paths cross.
    let refused =
        window.call("computers:call", json!([id, "model:open", ["/v1/../settings", null]])).await.unwrap_err();
    assert!(refused.contains("isn't a Model Server path"), "{refused}");

    // The owner can stop sharing, and the provider goes.
    write_settings(&rig, json!({ "engine": { "port": model.port, "shareWithComputers": false } })).await;
    let refused =
        window.call("computers:call", json!([id, "model:open", ["/v1/chat/completions", {}]])).await.unwrap_err();
    assert!(refused.contains("doesn't share its models"), "{refused}");

    drop(window);
    drop(laptop);
    let _ = std::fs::remove_dir_all(laptop_dir);
}
