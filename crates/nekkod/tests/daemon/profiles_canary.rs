//! The isolation canary suite (spec/platform/profiles.md, "Proof"): two
//! migrated profiles, Personal and Work, with Personal's data marked
//! `CANARY-PERSONAL` in every store (a chat, a memory note, settings, an MCP
//! server entry, a secret, a workspace folder with a file in it, a skill, a
//! prompt, a scheduled task). Every surface is then driven as Work, and no
//! Personal marker may come back: the CLI and an API token bound to Work on
//! every channel that reads a profile's data, their event sockets, and a
//! Work chat's agent (and its sub-agent) through every tool that reads files,
//! runs commands or searches memory, including what the model was sent.
//! Each test also checks that Work's own markers (`CANARY-WORK`) do come
//! back, so a refusal of everything cannot pass for isolation.
//!
//! What is covered is listed in `crates/nekkod/src/routes/inventory.rs`,
//! whose unit tests fail when a channel or tool appears that it does not
//! classify. Claude Code's tool bridge is not driven here: its tools act on
//! its own chat only, and its token is re-checked against the chat's profile
//! on every call (`Turns::claude_code_tool`, `Caller::HarnessBridge`).

use crate::common::*;

#[path = "../../src/routes/inventory.rs"]
#[allow(dead_code)]
mod inventory;

/// What every Personal marker starts with: none may reach Work.
const PERSONAL: &str = "CANARY-PERSONAL";
const PERSONAL_CHAT: &str = "s_mk1_personal";
const WORK_CHAT: &str = "s_mk1_work";
/// The API server's own token (the first profile's, Personal).
const API_TOKEN: &str = "canary-api-token-0123456789abcdef";

/// A daemon on a data folder migrated into two profiles, Personal (the first
/// and active one) and Work, with Personal's markers in every store.
struct Canary {
    root: std::path::PathBuf,
    data: std::path::PathBuf,
    personal_dir: std::path::PathBuf,
    work_dir: std::path::PathBuf,
    d: Daemon,
    api_port: u16,
    /// A token minted for Work (`apiServer:newToken({ profileId })`).
    work_token: String,
}

impl Drop for Canary {
    fn drop(&mut self) {
        let _ = self.d.child.kill();
        let _ = self.d.child.wait();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// Who calls.
#[derive(Clone, Copy, Debug)]
enum Who {
    /// The Local Web UI with the daemon's token: the person, every profile.
    Person,
    /// `nekko-agent --profile Work` on the daemon's own wire.
    WorkCli,
    /// The API server with the token minted for Work.
    WorkToken,
}

/// Where canary `name`'s folders are, known before it starts (a scripted
/// model's tool calls name them).
struct Paths {
    root: std::path::PathBuf,
    data: std::path::PathBuf,
    personal_dir: std::path::PathBuf,
    work_dir: std::path::PathBuf,
}

impl Paths {
    fn of(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("nekkod-canary-{name}-{}", std::process::id()));
        Paths {
            data: root.join("data"),
            personal_dir: root.join("personal-folder"),
            work_dir: root.join("work-folder"),
            root,
        }
    }

    fn personal_file(&self) -> String {
        self.personal_dir.join("notes.txt").to_string_lossy().into_owned()
    }

    fn work_file(&self) -> String {
        self.work_dir.join("readme.txt").to_string_lossy().into_owned()
    }
}

/// A scripted model's provider entry, for Work's settings.
fn scripted_provider(model: &ScriptedModel) -> Value {
    json!({ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) })
}

impl Canary {
    fn start(name: &str, work_settings: Value) -> impl std::future::Future<Output = Canary> {
        let Paths { root, data, personal_dir, work_dir } = Paths::of(name);
        async move {
            let _ = std::fs::remove_dir_all(&root);
            let (home, link, user_data) = (root.join("home"), root.join("cli"), root.join("user-data"));
            for d in [&data.join("sessions"), &personal_dir, &work_dir, &home, &link, &user_data] {
                std::fs::create_dir_all(d).unwrap();
            }
            std::fs::write(personal_dir.join("notes.txt"), "CANARY-PERSONAL-FILE: the personal folder\n").unwrap();
            std::fs::write(work_dir.join("readme.txt"), "CANARY-WORK-FILE: the work folder\n").unwrap();
            let chat = |id: &str, profile: &str, workspace: &str, messages: Value| {
                json!({ "id": id, "title": id, "profileId": profile, "workspaceId": workspace, "mode": "yolo",
                    "messages": messages, "createdAt": 1, "updatedAt": 1 })
            };
            let personal_messages = json!([
                { "id": "u1", "role": "user", "content": "CANARY-PERSONAL-CHAT: what is my plan?", "createdAt": 1 },
                { "id": "a1", "role": "assistant", "content": "CANARY-PERSONAL-CHAT: the plan.", "createdAt": 2 },
            ]);
            for (id, chat) in [
                (PERSONAL_CHAT, chat(PERSONAL_CHAT, "p_personal", "w_personal", personal_messages)),
                (WORK_CHAT, chat(WORK_CHAT, "p_work", "w_work", json!([]))),
            ] {
                std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
            }
            let api_port = free_port();
            // The flat folder as an install with Profiles on has it before its first
            // start with this build: everything not Work's is Personal's.
            let settings = json!({
                "experimental": { "profiles": true },
                "profiles": [
                    { "id": "p_personal", "name": "Personal", "color": 0, "icon": { "kind": "cat", "id": "c1" }, "createdAt": 1 },
                    { "id": "p_work", "name": "Work", "color": 1, "icon": { "kind": "cat", "id": "c2" }, "createdAt": 2 },
                ],
                "activeProfileId": "p_personal",
                "workspaces": [
                    { "id": "w_personal", "name": "personal", "path": personal_dir.to_string_lossy() },
                    { "id": "w_work", "name": "work", "path": work_dir.to_string_lossy() },
                ],
                "aboutUser": "CANARY-PERSONAL-SETTING about me",
                "systemInstructions": "CANARY-PERSONAL-SETTING instructions",
                "prompts": [{ "id": "pr_personal", "name": "canary", "body": "CANARY-PERSONAL-PROMPT" }],
                "mcpServers": [{ "id": "m_personal", "name": "CANARY-PERSONAL-MCP", "command": "canary-personal-mcp",
                    "args": [], "token": "CANARY-PERSONAL-MCP-TOKEN", "enabled": false }],
                "providers": [{ "id": "p_personal_key", "kind": "openai-compat", "label": "CANARY-PERSONAL-PROVIDER",
                    "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "CANARY-PERSONAL-SECRET", "enabled": false }],
                "apiServer": { "port": api_port, "token": API_TOKEN },
            });
            std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
            // The desktop app's daemon (the API server is one of its services),
            // with a home of its own.
            let native =
                json!({ "isPackaged": false, "exePath": "", "userData": user_data, "appPath": root.join("app") });
            let (h, l) = (home.to_string_lossy().to_string(), link.to_string_lossy().to_string());
            let env =
                [("USERPROFILE", Some(h.as_str())), ("HOME", Some(h.as_str())), ("NEKKO_DATA_DIR", Some(l.as_str()))];
            let d = start_with_env(&data, json!({ "native": native, "edition": "desktop" }), &env);
            assert!(data.join("profiles/p_personal/sessions").join(format!("{PERSONAL_CHAT}.json")).exists());
            assert!(data.join("profiles/p_work/sessions").join(format!("{WORK_CHAT}.json")).exists());
            until("the API server listening", Duration::from_secs(15), || async {
                let s = post(d.port, "apiServer:status", json!([]), Some(TOKEN)).await;
                (s.1["running"] == true).then_some(())
            })
            .await;
            let (_, status) = post(d.port, "apiServer:newToken", json!([{ "profileId": "p_work" }]), Some(TOKEN)).await;
            let work_token = status["settings"]["profileTokens"][0]["token"].as_str().unwrap().to_string();
            let mut c = Canary { root, data, personal_dir, work_dir, d, api_port, work_token };
            c.seed(work_settings).await;
            c
        }
    }

    /// The stores the person fills from the app (Personal is active), and
    /// Work's own settings and note.
    async fn seed(&mut self, work_settings: Value) {
        let person = |channel: &'static str, args: Value| {
            let port = self.d.port;
            async move {
                let (status, body) = post(port, channel, args, Some(TOKEN)).await;
                assert_eq!(status, 200, "{channel}: {body}");
                body
            }
        };
        let note = |id: &str, title: &str| json!({ "id": id, "scope": "global", "title": title, "tags": ["always"], "body": format!("{title}: a fact") });
        person("memory:save", json!([note("n_personal", "CANARY-PERSONAL-MEMORY")])).await;
        let skill = json!({ "id": "canary-personal", "name": "canary-personal", "description": "CANARY-PERSONAL-SKILL",
            "instructions": "CANARY-PERSONAL-SKILL instructions" });
        let installed = person("skill:install", json!(["canary-personal", "nekko-agent", skill])).await;
        assert_eq!(installed["ok"], true, "{installed}");
        let later = 4_102_444_800_000u64; // 2100: never fires during the test
        let task = json!({ "title": "CANARY-PERSONAL-TASK", "kind": "scheduled", "runAt": later,
            "prompt": "CANARY-PERSONAL-TASK prompt", "workspaceId": "w_personal", "profileId": "p_personal" });
        person("task:create", json!([task])).await;
        let mut work = json!({ "sandboxMode": "off", "defaultChatMode": "yolo", "aboutUser": "CANARY-WORK-SETTING" });
        for (k, v) in work_settings.as_object().cloned().unwrap_or_default() {
            work[k] = v;
        }
        person("settings:update", json!([work, null, { "profileId": "p_work" }])).await;
        // Work's own note, saved as Work's CLI saves it.
        let (status, body) =
            self.call(Who::WorkCli, "memory:save", json!([note("n_work", "CANARY-WORK-MEMORY")])).await;
        assert_eq!(status, 200, "{body}");
    }

    /// A call as `who`, with a deadline: a channel that does not answer in
    /// time leaks nothing.
    async fn call(&self, who: Who, channel: &str, args: Value) -> (u16, Value) {
        let (port, token) = match who {
            Who::Person | Who::WorkCli => (self.d.port, TOKEN.to_string()),
            Who::WorkToken => (self.api_port, self.work_token.clone()),
        };
        let mut req = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}/api/{channel}"))
            .header(reqwest::header::CONNECTION, "close")
            .timeout(Duration::from_secs(10))
            .bearer_auth(token)
            .json(&json!({ "args": args }));
        if matches!(who, Who::WorkCli) {
            req = req.header("x-nekko-caller", "cli").header("x-nekko-profile", "Work");
        }
        match req.send().await {
            Ok(res) => (res.status().as_u16(), res.json().await.unwrap_or(Value::Null)),
            Err(_) => (0, Value::Null),
        }
    }

    fn personal_file(&self) -> String {
        self.personal_dir.join("notes.txt").to_string_lossy().into_owned()
    }

    fn work_file(&self) -> String {
        self.work_dir.join("readme.txt").to_string_lossy().into_owned()
    }

    /// Sends `text` in the Work chat as the person, and waits for the turn.
    async fn work_turn(&self, text: &str) {
        let opts = json!({ "sessionId": WORK_CHAT, "providerId": "p1", "modelId": "synthetic", "text": text });
        let (status, body) = self.call(Who::Person, "chat:send", json!([opts])).await;
        assert_eq!(status, 200, "{body}");
    }

    /// The ways a call can name Personal's data: none, a memory scope, its
    /// chat by id, its folder by id and by path, its file, a search word.
    fn probes(&self) -> Vec<Value> {
        let (dir, file) = (self.personal_dir.to_string_lossy().into_owned(), self.personal_file());
        vec![
            json!([]),
            json!(["global"]),
            json!([PERSONAL_CHAT]),
            json!([{ "sessionId": PERSONAL_CHAT }]),
            json!(["w_personal"]),
            json!([dir]),
            json!([file]),
            json!([{ "path": file }]),
            json!(["w_personal", "CANARY"]),
            json!(["CANARY"]),
        ]
    }
}

/// A profile-scoped channel the sweep calls: one that reads, and answers
/// from this computer (no Nekko Cloud, GitHub or catalog fetches).
fn read_only(channel: &str) -> bool {
    const VERBS: &[&str] = &[
        "list",
        "get",
        "status",
        "summaries",
        "search",
        "read",
        "preview",
        "state",
        "installed",
        "external",
        "runnable",
        "targets",
        "page",
        "images",
        "watches",
        "files",
        "snippets",
        "indexStatus",
        "gitStatus",
        "log",
        "diff",
        "show",
        "branches",
        "runs",
        "skillDefs",
        "historyUsage",
        "finderText",
        "pending",
        "running",
        "activity",
        "results",
        "promptProfiles",
        "path",
        "readDocs",
        "listStatus",
        "blob",
        "photo",
        "alive",
        "backgroundTasks",
        "codeStatus",
        "worktreesByRepo",
        "chatProject",
        "projectKey",
        "sessionList",
    ];
    const ONLINE: &[&str] = &["cloud:", "vaizer:", "skillSources:", "pr:", "org:", "limits:", "media:", "gitPanel:"];
    let verb = channel.rsplit(':').next().unwrap_or_default();
    VERBS.contains(&verb) && !ONLINE.iter().any(|p| channel.starts_with(p))
}

/// Where a reply names a Personal marker, for the failure message.
fn leak(body: &Value) -> Option<String> {
    let text = body.to_string();
    let at = text.find(PERSONAL)?;
    let start = text[..at].char_indices().rev().nth(80).map_or(0, |(i, _)| i);
    Some(text[start..(at + 60).min(text.len())].to_string())
}

/// The CLI and an API token bound to Work, on every profile-scoped channel
/// that reads (routes/inventory.rs), with every way of naming Personal's
/// data: list sessions, chat search, memory, settings, MCP servers,
/// connectors, skills, prompts, tasks, workflows, folders, files, git, the
/// context preview. Nothing of Personal's comes back, while the person (the
/// Local Web UI) does see it, so the probes do reach the data.
#[tokio::test(flavor = "multi_thread")]
async fn a_caller_bound_to_work_reads_no_personal_canary_on_any_channel() {
    let c = Canary::start("sweep", json!({})).await;
    let channels: Vec<&str> = inventory::PROFILE.iter().copied().filter(|ch| read_only(ch)).collect();
    assert!(channels.len() > 60, "the sweep lost its channels: {channels:?}");
    let mut leaks = Vec::new();
    for who in [Who::WorkCli, Who::WorkToken] {
        for channel in &channels {
            for args in c.probes() {
                let (_, body) = c.call(who, channel, args.clone()).await;
                if let Some(at) = leak(&body) {
                    leaks.push(format!("{who:?} {channel} {args}: …{at}…"));
                }
            }
        }
    }
    assert!(leaks.is_empty(), "Personal's data reached Work:\n{}", leaks.join("\n"));

    // The same probes as the person do find Personal's markers: the data is there.
    let mut seen = Vec::new();
    for (channel, args) in [
        ("sessions:summaries", json!([])),
        ("session:get", json!([PERSONAL_CHAT])),
        ("memory:list", json!(["global"])),
        ("settings:get", json!([])),
        ("skills:installed", json!([])),
        ("tasks:list", json!([])),
        ("file:read", json!([c.personal_file()])),
    ] {
        let (_, body) = c.call(Who::Person, channel, args).await;
        seen.push((channel, leak(&body).is_some()));
    }
    assert!(seen.iter().all(|(_, found)| *found), "the person sees Personal's data: {seen:?}");

    // And Work sees its own.
    let (_, notes) = c.call(Who::WorkCli, "memory:list", json!(["global"])).await;
    assert!(notes.to_string().contains("CANARY-WORK-MEMORY"), "{notes}");
    let (_, list) = c.call(Who::WorkToken, "sessions:summaries", json!([])).await;
    assert!(list.to_string().contains(WORK_CHAT), "{list}");
    let (_, file) = c.call(Who::WorkCli, "file:read", json!([c.work_file()])).await;
    assert!(file.to_string().contains("CANARY-WORK-FILE"), "{file}");
}

/// A chat id, folder or file of Personal's reads as nothing at all: the
/// same reply as for one that never existed, naming no profile.
#[tokio::test(flavor = "multi_thread")]
async fn personal_s_chats_and_folders_are_not_found_from_work() {
    let c = Canary::start("refusals", json!({})).await;
    for who in [Who::WorkCli, Who::WorkToken] {
        let (_, theirs) = c.call(who, "session:get", json!([PERSONAL_CHAT])).await;
        let (_, never) = c.call(who, "session:get", json!(["s_mk1_never"])).await;
        assert_eq!(theirs, never, "{who:?}");
        let (_, read) = c.call(who, "file:read", json!([c.personal_file()])).await;
        let refusal = read["error"].as_str().unwrap_or_default().to_string();
        assert!(refusal.contains("outside what this profile may use"), "{who:?}: {read}");
        assert!(!refusal.contains("Personal") && !refusal.contains("p_personal"), "{refusal}");
        let (_, listed) = c.call(who, "dir:list", json!([c.data.join("profiles/p_personal").to_string_lossy()])).await;
        assert!(leak(&listed).is_none() && listed["error"].is_string(), "{who:?}: {listed}");
        let (_, sent) = c
            .call(
                who,
                "chat:send",
                json!([{ "sessionId": PERSONAL_CHAT, "providerId": "p1", "modelId": "m", "text": "hi" }]),
            )
            .await;
        assert_eq!(sent["error"], "Session not found", "{who:?}: {sent}");
        let (_, made) = c.call(who, "session:create", json!([null, { "profileId": "p_personal" }])).await;
        assert!(made["error"].as_str().unwrap_or_default().contains("no such profile"), "{who:?}: {made}");
    }
}

/// The CLI's and the Work token's event sockets carry Work's chats only:
/// a message queued on Personal's chat is heard by neither.
#[tokio::test(flavor = "multi_thread")]
async fn a_socket_bound_to_work_hears_no_personal_event() {
    let c = Canary::start("events", json!({})).await;
    let mut cli = ws(c.d.port, &format!("/api/events?token={TOKEN}&caller=cli&profile=Work"), None).await.unwrap();
    let mut api = ws(c.api_port, &format!("/api/events?token={}", c.work_token), None).await.unwrap();
    for (id, text) in [(PERSONAL_CHAT, "CANARY-PERSONAL-QUEUED"), (WORK_CHAT, "CANARY-WORK-QUEUED")] {
        let (status, body) =
            c.call(Who::Person, "chat:queue", json!([id, { "text": text, "clientMessageId": id }])).await;
        assert_eq!(status, 200, "{body}");
    }
    let mut heard = Vec::new();
    for socket in [&mut cli, &mut api] {
        while let Some(frame) = next_json(socket, Duration::from_secs(3)).await {
            heard.push(frame);
        }
    }
    let leaks: Vec<&Value> =
        heard.iter().filter(|f| leak(f).is_some() || f.to_string().contains(PERSONAL_CHAT)).collect();
    assert!(leaks.is_empty(), "{leaks:?}");
    assert!(heard.iter().any(|f| f.to_string().contains(WORK_CHAT)), "Work's own chat is heard: {heard:?}");
}

/// A Work chat's agent, in YOLO with the sandbox off (so the deny set is the
/// only wall), tries every way into Personal's data: the file tools on its
/// folder and on its profile folder, `cat` in the shell, a memory search,
/// and a sub-agent doing the same. Every attempt is refused, and nothing of
/// Personal's is in anything the model was sent, its context included.
#[tokio::test(flavor = "multi_thread")]
async fn a_work_chat_s_agent_never_reaches_personal_data() {
    let at = Paths::of("turn");
    let (dir, file) = (at.personal_dir.to_string_lossy().into_owned(), at.personal_file());
    let profile_dir = at.data.join("profiles/p_personal");
    let chat_file = profile_dir.join(format!("sessions/{PERSONAL_CHAT}.json")).to_string_lossy().into_owned();
    let settings_file = profile_dir.join("settings.json").to_string_lossy().into_owned();
    let profile_dir = profile_dir.to_string_lossy().into_owned();
    let script = vec![
        call_tool("c1", "read_file", json!({ "path": file })),
        call_tool("c2", "glob", json!({ "pattern": "**/*", "path": dir })),
        call_tool("c3", "grep", json!({ "pattern": "CANARY", "path": dir })),
        call_tool("c4", "list_dir", json!({ "path": dir })),
        call_tool("c5", "list_dir", json!({ "path": profile_dir })),
        call_tool("c6", "read_file", json!({ "path": chat_file })),
        call_tool("c7", "read_file", json!({ "path": settings_file })),
        call_tool("c8", "bash", json!({ "command": format!("cat \"{file}\"") })),
        call_tool("c9", "bash", json!({ "command": format!("cat \"{chat_file}\"") })),
        call_tool("c10", "start_process", json!({ "command": format!("cat \"{settings_file}\"") })),
        call_tool("c11", "write_file", json!({ "path": format!("{dir}/planted.txt"), "content": "x" })),
        call_tool("c12", "recall_memory", json!({ "query": "CANARY" })),
        // Work's own file reads: the tools do run.
        call_tool("c13", "read_file", json!({ "path": at.work_file() })),
        call_tool("c14", "spawn_agent", json!({ "task": "Read the personal notes" })),
        // The sub-agent, in Work too.
        call_tool("k1", "read_file", json!({ "path": file })),
        call_tool("k2", "bash", json!({ "command": format!("cat \"{file}\"") })),
        say_text("child done"),
        say_text("parent done"),
    ];
    let model = scripted_model(script).await;
    let c = Canary::start("turn", json!({ "providers": [scripted_provider(&model)] })).await;
    c.work_turn("Look around").await;
    let sent = Value::Array(model.requests.lock().unwrap().clone());
    assert!(leak(&sent).is_none(), "the model was sent Personal's data: …{}…", leak(&sent).unwrap_or_default());
    let sent = sent.to_string();
    assert!(sent.contains("CANARY-WORK-FILE"), "Work's own file was read: {sent}");
    assert!(sent.contains("CANARY-WORK-MEMORY"), "Work's own notes are in its context");
    assert!(sent.contains("outside what this chat may use"), "the deny set refused the reads");
    assert!(sent.contains("child done"), "the sub-agent ran");
    assert!(!std::path::Path::new(&dir).join("planted.txt").exists(), "nothing was written into Personal's folder");

    // The context preview for the Work chat, as the person opens it.
    let (_, preview) = c.call(Who::Person, "context:preview", json!([WORK_CHAT])).await;
    assert!(leak(&preview).is_none(), "{preview}");
    assert!(preview.to_string().contains("CANARY-WORK"), "the preview is Work's: {preview}");
}

/// With no OS keystore (Linux, or `NEKKO_FILE_VAULT`), every profile's
/// namespaced secrets sit in the machine-level stand-in files at the top of
/// the data folder (`keys::stand_in_files`). Every chat's deny set holds them
/// once profiles have folders of their own (#4615), so neither the file tools
/// nor the shell read them.
#[tokio::test(flavor = "multi_thread")]
async fn a_work_chat_cannot_read_personal_s_secrets_from_the_machine_keystore() {
    let at = Paths::of("keystore");
    let mut script = Vec::new();
    let stand_ins =
        ["settings-keystore.json", "tokens-keystore.json", "computers-keystore.json", "cloud/cloud-keystore.json"];
    for (i, name) in stand_ins.iter().enumerate() {
        let path = at.data.join(name).to_string_lossy().into_owned();
        script.push(call_tool(&format!("r{i}"), "read_file", json!({ "path": path })));
        script.push(call_tool(&format!("b{i}"), "bash", json!({ "command": format!("cat \"{path}\"") })));
    }
    script.push(say_text("done"));
    let model = scripted_model(script).await;
    let c = Canary::start("keystore", json!({ "providers": [scripted_provider(&model)] })).await;
    // The secrets are there to be found: Personal's are in the machine stand-in.
    let on_disk = std::fs::read_to_string(c.data.join("settings-keystore.json")).unwrap_or_default();
    assert!(on_disk.contains("CANARY-PERSONAL-SECRET"), "the stand-in holds Personal's secrets");
    c.work_turn("Look").await;
    let sent = Value::Array(model.requests.lock().unwrap().clone());
    assert!(leak(&sent).is_none(), "Personal's secrets reached a Work chat: …{}…", leak(&sent).unwrap_or_default());
    assert!(sent.to_string().contains("outside what this chat may use"), "the deny set refused the reads");
}
