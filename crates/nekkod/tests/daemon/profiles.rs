//! The real `nekkod` binary end to end with two profiles configured, in the
//! flat layout (one store set until the migration): what is made for a chat or
//! an automation lands in that one's profile, never in whichever is active.

use crate::common::*;

/// Two profiles, Home and Work, with `active` the active one.
fn two_profiles(active: &str) -> Value {
    json!({
        "profiles": [
            { "id": "p_home", "name": "Home", "color": 0, "icon": { "kind": "cat", "id": "c1" }, "createdAt": 1 },
            { "id": "p_work", "name": "Work", "color": 1, "icon": { "kind": "cat", "id": "c2" }, "createdAt": 2 },
        ],
        "activeProfileId": active,
    })
}

fn with(mut settings: Value, extra: Value) -> Value {
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        settings[k] = v;
    }
    settings
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sub_agent_and_a_fork_take_their_parent_s_profile_not_the_active_one() {
    let session = json!({
        "id": "s_work_parent", "title": "Work chat", "workspaceId": "w1", "profileId": "p_work",
        "messages": [], "createdAt": 1, "updatedAt": 1,
    });
    let rig = turn_rig("profile-spawn", session);
    let model = scripted_model(vec![
        call_tool("c_spawn", "spawn_agent", json!({ "task": "look around" })),
        say_text("nothing here"),
        say_text("parent done"),
    ])
    .await;
    // Home is active: a new top-level chat would go there, the sub-agent must not.
    write_settings(&rig, with(scripted_settings(&rig, &model), two_profiles("p_home"))).await;
    let (status, body) = post(
        rig.d.port,
        "chat:send",
        json!([{ "sessionId": "s_work_parent", "providerId": "p1", "modelId": "synthetic", "text": "Delegate" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let parent = saved_session(&rig, "s_work_parent");
    let child = child_of(&rig, "s_work_parent").unwrap_or_else(|| panic!("no child chat: {}", parent["messages"]));
    assert_eq!(child["profileId"], "p_work", "the sub-agent is in its parent's profile");

    // A fork of the Work chat stays in Work.
    let last = parent["messages"].as_array().unwrap().last().unwrap()["id"].clone();
    let (status, fork) = post(rig.d.port, "session:fork", json!(["s_work_parent", last]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{fork}");
    assert_eq!(fork["profileId"], "p_work", "{fork}");

    // A new top-level chat goes to the active profile.
    let (_, made) = post(rig.d.port, "session:create", json!([null]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], "p_home", "{made}");
    // Unless it is made for a named profile (a task's or workflow's run).
    let (_, made) = post(rig.d.port, "session:create", json!([null, { "profileId": "p_work" }]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], "p_work", "{made}");
    // A profile that is not listed is not one: the active one.
    let (_, made) = post(rig.d.port, "session:create", json!([null, { "profileId": "p_gone" }]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], "p_home", "{made}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scheduled_task_runs_in_its_creator_s_profile_whichever_is_active() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-task-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = scripted_model(vec![say_text("First run."), say_text("Second run.")]).await;
    let settings = with(
        json!({
            "providers": [{ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true, "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) }],
            "defaultProviderId": "p1", "defaultModelId": "m1", "defaultChatMode": "yolo", "automationRunPolicy": "always",
        }),
        two_profiles("p_work"),
    );
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let d = start_with(&data);
    boot_settled(&data);

    // Made while Work is active: the task and its chat are Work's.
    let input = json!({ "title": "Report", "kind": "recurring", "prompt": "Report", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1" });
    let (status, list) = post(d.port, "task:create", json!([input]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{list}");
    assert_eq!(list[0]["profileId"], "p_work", "{list}");
    let first = list[0]["lastSessionId"].as_str().unwrap().to_string();
    let chat = |id: &str| -> Value {
        serde_json::from_str(&std::fs::read_to_string(data.join(format!("sessions/{id}.json"))).unwrap_or_default())
            .unwrap_or(Value::Null)
    };
    assert_eq!(chat(&first)["profileId"], "p_work");
    let task_id = list[0]["id"].clone();
    let tasks = || -> Value {
        serde_json::from_str(&std::fs::read_to_string(data.join("tasks.json")).unwrap_or_default()).unwrap_or(json!([]))
    };
    // Finished: re-armed for the next hour.
    wait_for("the first run", || tasks()[0]["runCount"] == json!(1) && tasks()[0]["nextRunAt"].is_number()).await;
    wait_for("the first reply", || chat(&first)["messages"].to_string().contains("First run.")).await;

    // The user switches to Home and the task's chat is gone: the next run
    // makes a new chat, in Work, not in Home.
    let (status, body) = post(d.port, "settings:update", json!([{ "activeProfileId": "p_home" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = post(d.port, "session:delete", json!([first]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = post(d.port, "task:runNow", json!([task_id]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    wait_for("the second run's chat", || {
        tasks()[0]["lastSessionId"].as_str().is_some_and(|id| id != first && chat(id).is_object())
    })
    .await;
    let second = tasks()[0]["lastSessionId"].as_str().unwrap().to_string();
    assert_eq!(chat(&second)["profileId"], "p_work", "{}", chat(&second));
    assert_eq!(chat(&second)["taskId"], task_id);
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn settings_calls_name_a_profile_or_act_on_the_active_one() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-settings-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), with(json!({ "theme": "dark" }), two_profiles("p_work")).to_string())
        .unwrap();
    let d = start_with(&data);
    let (status, active) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{active}");
    assert_eq!(active["theme"], "dark");
    // The flat layout: every profile reads the one settings.json until the migration.
    let (status, home) = post(d.port, "settings:get", json!([{ "profileId": "p_home" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{home}");
    assert_eq!(home["activeProfileId"], "p_work");
    let (status, saved) =
        post(d.port, "settings:update", json!([{ "theme": "light" }, null, { "profileId": "p_home" }]), Some(TOKEN))
            .await;
    assert_eq!(status, 200, "{saved}");
    assert_eq!(saved["theme"], "light");
    // A profile that is not listed is refused, never read as another.
    let (_, refused) = post(d.port, "settings:get", json!([{ "profileId": "p_gone" }]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("no such profile"), "{refused}");
    let (_, refused) =
        post(d.port, "settings:update", json!([{ "theme": "dark" }, null, { "profileId": "p_gone" }]), Some(TOKEN))
            .await;
    assert!(refused.to_string().contains("no such profile"), "{refused}");
    let (_, now) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(now["theme"], "light");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Experimental > Profiles on: the first start moves the flat folder into a
/// folder per profile (profiles/migrate.rs) and opens a store set for each.
#[tokio::test(flavor = "multi_thread")]
async fn a_flat_folder_with_profiles_on_moves_into_profile_folders_and_each_reads_its_own() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-migrate-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let settings = with(
        json!({
            "experimental": { "profiles": true }, "theme": "dark", "machineName": "Desk",
            "workspaces": [{ "id": "w_both", "name": "both", "path": "/both", "addedAt": 1 }],
        }),
        two_profiles("p_home"),
    );
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    for (id, profile) in [("s_home", "p_home"), ("s_work", "p_work")] {
        let chat = json!({
            "id": id, "title": id, "profileId": profile, "workspaceId": "w_both", "messages": [], "createdAt": 1, "updatedAt": 1,
        });
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    let d = start_with(&data);
    let layout: Value = serde_json::from_str(&std::fs::read_to_string(data.join("layout.json")).unwrap()).unwrap();
    assert_eq!(layout["version"], 2);
    assert!(data.join("profiles/p_work/sessions/s_work.json").exists());
    assert!(data.join("profiles/p_home/sessions/s_home.json").exists());
    assert!(!data.join("sessions").exists());

    // Every profile's chats are still on the wall, each from its own folder.
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let listed = list.to_string();
    assert!(listed.contains("s_home") && listed.contains("s_work"), "{list}");
    let (status, work_chat) = post(d.port, "session:get", json!(["s_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{work_chat}");
    assert_eq!(work_chat["profileId"], "p_work");

    // Settings: Home kept everything; Work starts with its own, sharing this computer's.
    let get = |profile: &'static str| async move {
        post(d.port, "settings:get", json!([{ "profileId": profile }]), Some(TOKEN)).await.1
    };
    assert_eq!(get("p_home").await["theme"], "dark");
    assert_ne!(get("p_work").await["theme"], "dark");
    assert_eq!(get("p_work").await["machineName"], "Desk");
    let (status, body) =
        post(d.port, "settings:update", json!([{ "theme": "light" }, null, { "profileId": "p_work" }]), Some(TOKEN))
            .await;
    assert_eq!(status, 200, "{body}");
    let work_file: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("profiles/p_work/settings.json")).unwrap()).unwrap();
    assert_eq!(work_file["theme"], "light");
    assert_eq!(get("p_home").await["theme"], "dark");
    // A machine key saved through Work is Home's too.
    post(d.port, "settings:update", json!([{ "machineName": "Box" }, null, { "profileId": "p_work" }]), Some(TOKEN))
        .await;
    until("Home hears the machine name", Duration::from_secs(10), || async {
        (get("p_home").await["machineName"] == "Box").then_some(())
    })
    .await;

    // A profile made now gets a folder of its own, not another's settings.
    let mut list = get("p_home").await["profiles"].clone();
    list.as_array_mut().unwrap().push(
        json!({ "id": "p_new", "name": "New", "color": 2, "icon": { "kind": "cat", "id": "c3" }, "createdAt": 3 }),
    );
    post(d.port, "settings:update", json!([{ "profiles": list }]), Some(TOKEN)).await;
    let fresh = get("p_new").await;
    assert_ne!(fresh["theme"], "dark", "{fresh}");
    assert!(data.join("profiles/p_new").is_dir());
    // The folder both profiles' chats used is asked about once: shared, Work lists it too.
    let (_, pending) = post(d.port, "profiles:sharedFolders", json!([]), Some(TOKEN)).await;
    assert_eq!(pending[0]["workspaceId"], "w_both", "{pending}");
    let (status, answer) = post(d.port, "profiles:resolveSharedFolder", json!(["w_both", true]), Some(TOKEN)).await;
    assert_eq!((status, answer), (200, json!(true)));
    assert_eq!(get("p_work").await["workspaces"][0]["id"], "w_both");
    let (_, pending) = post(d.port, "profiles:sharedFolders", json!([]), Some(TOKEN)).await;
    assert_eq!(pending, json!([]));
    drop(d);

    // The next start opens the folders as they are.
    let d = start_with(&data);
    let (status, again) = post(d.port, "session:get", json!(["s_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{again}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// A call as `nekko-agent` makes it on the daemon's own wire: it says it is the
/// CLI, and names a profile (`--profile`) or leaves it to the active one.
async fn cli(port: u16, channel: &str, args: Value, profile: Option<&str>) -> (u16, Value) {
    let mut req = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/api/{channel}"))
        .header(reqwest::header::CONNECTION, "close")
        .header("x-nekko-caller", "cli")
        .bearer_auth(TOKEN)
        .json(&json!({ "args": args }));
    if let Some(p) = profile {
        req = req.header("x-nekko-profile", p);
    }
    let res = req.send().await.unwrap();
    (res.status().as_u16(), res.json().await.unwrap_or(Value::Null))
}

/// Two migrated profiles, Home (active) and Work, with a chat each.
fn two_migrated(name: &str) -> (std::path::PathBuf, Daemon) {
    let data = std::env::temp_dir().join(format!("nekkod-profile-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let settings = with(json!({ "experimental": { "profiles": true }, "theme": "dark" }), two_profiles("p_home"));
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    for (id, profile) in [("s_mk1_home", "p_home"), ("s_mk1_work", "p_work")] {
        let chat =
            json!({ "id": id, "title": id, "profileId": profile, "messages": [], "createdAt": 1, "updatedAt": 1 });
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    let d = start_with(&data);
    (data, d)
}

/// The CLI is bound to one profile: what it names, else the active one. It
/// lists, reads and hears only that profile's chats; another profile's chat
/// is "not found", and nothing it reads names another profile.
#[tokio::test(flavor = "multi_thread")]
async fn the_cli_is_bound_to_the_profile_it_names_or_the_active_one() {
    let (data, d) = two_migrated("cli");
    let ids = |list: &Value| -> Vec<String> {
        list.as_array().into_iter().flatten().filter_map(|c| c["id"].as_str().map(str::to_string)).collect()
    };
    // The Local Web UI (no CLI header) sees every profile: the mixed wall.
    let (_, all) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(ids(&all).contains(&"s_mk1_home".into()) && ids(&all).contains(&"s_mk1_work".into()), "{all}");

    // No --profile: the active one, Home.
    let (status, home) = cli(d.port, "sessions:summaries", json!([]), None).await;
    assert_eq!(status, 200, "{home}");
    assert_eq!(ids(&home), vec!["s_mk1_home"]);
    // --profile by name (any case) or id.
    for named in ["work", "Work", "p_work"] {
        let (_, work) = cli(d.port, "sessions:summaries", json!([]), Some(named)).await;
        assert_eq!(ids(&work), vec!["s_mk1_work"], "{named}");
    }
    let (status, body) = cli(d.port, "sessions:summaries", json!([]), Some("Nope")).await;
    assert_eq!(status, 400);
    assert!(body["error"].as_str().unwrap().contains("No profile named"), "{body}");

    // Another profile's chat reads exactly as one that never existed.
    let work = Some("Work");
    let (_, theirs) = cli(d.port, "session:get", json!(["s_mk1_home"]), work).await;
    let (_, never) = cli(d.port, "session:get", json!(["s_mk1_none"]), work).await;
    assert_eq!(theirs, never);
    assert_eq!(theirs["error"], "Session not found");
    let (status, mine) = cli(d.port, "session:get", json!(["s_mk1_work"]), work).await;
    assert_eq!(status, 200, "{mine}");
    assert_eq!(mine["id"], "s_mk1_work");
    let opts = json!({ "sessionId": "s_mk1_home", "providerId": "p1", "modelId": "m", "text": "hi" });
    let (_, sent) = cli(d.port, "chat:send", json!([opts]), work).await;
    assert_eq!(sent["error"], "Session not found", "{sent}");

    // No profileId reaches another profile; profiles are the app's to manage.
    let (_, made) = cli(d.port, "session:create", json!([null, { "profileId": "p_home" }]), work).await;
    assert!(made["error"].as_str().unwrap().contains("no such profile"), "{made}");
    let (_, made) = cli(d.port, "session:create", json!([null]), work).await;
    assert_eq!(made["profileId"], "p_work", "{made}");
    let (_, refused) = cli(d.port, "profiles:sharedFolders", json!([]), work).await;
    assert!(refused["error"].as_str().unwrap().contains("only available in the app"), "{refused}");
    let (_, refused) = cli(d.port, "settings:update", json!([{ "activeProfileId": "p_work" }]), work).await;
    assert!(refused["error"].is_string(), "{refused}");

    // Its settings are Work's, and name Work alone.
    let (_, settings) = cli(d.port, "settings:get", json!([]), work).await;
    assert_ne!(settings["theme"], "dark", "Home's theme: {settings}");
    assert_eq!(settings["profiles"].as_array().unwrap().len(), 1, "{settings}");
    assert_eq!(settings["activeProfileId"], "p_work");
    assert!(!settings.to_string().contains("\"Home\""), "{settings}");
    let (_, home_settings) = cli(d.port, "settings:get", json!([{ "profileId": "p_home" }]), work).await;
    assert!(home_settings["error"].as_str().unwrap().contains("no such profile"), "{home_settings}");

    // Its event socket hears Work's chats only.
    let mut events = ws(d.port, &format!("/api/events?token={TOKEN}&caller=cli&profile=Work"), None).await.unwrap();
    for id in ["s_mk1_home", "s_mk1_work"] {
        let (status, body) =
            post(d.port, "chat:queue", json!([id, { "text": "later", "clientMessageId": id }]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{body}");
    }
    let mut heard = Vec::new();
    while let Some(frame) = next_json(&mut events, Duration::from_secs(3)).await {
        heard.push(frame["payload"]["sessionId"].as_str().unwrap_or("(none)").to_string());
    }
    assert_eq!(heard, vec!["s_mk1_work"], "{heard:?}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}
