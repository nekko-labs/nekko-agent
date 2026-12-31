//! The real `nekkod` binary end to end with two profiles configured, in the
//! flat layout (one store set until the migration) and after it (a folder per
//! profile): what is made for a chat or an automation lands in that one's
//! profile, and what a chat's work reads is its profile's, never whichever is
//! active.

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
    // Home (the implicit first profile) is active: a new top-level chat would
    // go there, the sub-agent must not. Work is made through the registry's
    // channel, and the chat moved into it with its folder (as an Undo would).
    write_settings(&rig, scripted_settings(&rig, &model)).await;
    let (_, made) = post(
        rig.d.port,
        "profiles:create",
        json!([{ "name": "Work", "color": 1, "icon": { "kind": "cat", "id": "tabler" } }]),
        Some(TOKEN),
    )
    .await;
    let work = made["profile"]["id"].as_str().unwrap_or_else(|| panic!("{made}")).to_string();
    let home = made["activeProfileId"].as_str().unwrap().to_string();
    let restore = json!({ "restore": { "s_work_parent": { "workspaceId": "w1" } } });
    let (status, body) =
        post(rig.d.port, "sessions:move", json!([["s_work_parent"], work, restore]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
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
    assert_eq!(child["profileId"], json!(work), "the sub-agent is in its parent's profile");

    // A fork of the Work chat stays in Work.
    let last = parent["messages"].as_array().unwrap().last().unwrap()["id"].clone();
    let (status, fork) = post(rig.d.port, "session:fork", json!(["s_work_parent", last]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{fork}");
    assert_eq!(fork["profileId"], json!(work), "{fork}");

    // A new top-level chat goes to the active profile.
    let (_, made) = post(rig.d.port, "session:create", json!([null]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], json!(home), "{made}");
    // Unless it is made for a named profile (a task's or workflow's run).
    let (_, made) = post(rig.d.port, "session:create", json!([null, { "profileId": work }]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], json!(work), "{made}");
    // A profile that is not listed is not one: the active one.
    let (_, made) = post(rig.d.port, "session:create", json!([null, { "profileId": "p_gone" }]), Some(TOKEN)).await;
    assert_eq!(made["profileId"], json!(home), "{made}");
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
        let list: Value = std::fs::read_to_string(data.join("workflows.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(json!([]));
        let as_task = |w: &Value| nekko_automation::one_list::as_task(w, None, 0.0, |_| w["lastRunAt"].as_f64());
        list.as_array().unwrap().iter().map(as_task).collect()
    };
    // Finished: re-armed for the next hour.
    wait_for("the first run", || tasks()[0]["runCount"] == json!(1) && tasks()[0]["nextRunAt"].is_number()).await;
    wait_for("the first reply", || chat(&first)["messages"].to_string().contains("First run.")).await;

    // The user switches to Home and the task's chat is gone: the next run
    // makes a new chat, in Work, not in Home.
    let (status, body) = post(d.port, "profiles:setActive", json!(["p_home"]), Some(TOKEN)).await;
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
    let (status, made) = post(
        d.port,
        "profiles:create",
        json!([{ "name": "New", "color": 2, "icon": { "kind": "cat", "id": "c3" } }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(status, 200, "{made}");
    let new_id = made["profile"]["id"].as_str().unwrap().to_string();
    let fresh = post(d.port, "settings:get", json!([{ "profileId": new_id }]), Some(TOKEN)).await.1;
    assert_ne!(fresh["theme"], "dark", "{fresh}");
    assert!(data.join("profiles").join(&new_id).is_dir());
    let registry: Value = serde_json::from_str(&std::fs::read_to_string(data.join("profiles.json")).unwrap()).unwrap();
    assert!(registry["profiles"].as_array().unwrap().contains(&json!(new_id)), "{registry}");
    // The list is the profiles channels' only.
    let (_, refused) = post(d.port, "settings:update", json!([{ "profiles": [] }]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("Settings > Profiles"), "{refused}");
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

/// An automation run that waits for a yes when profiles are turned on (#6133):
/// where it carries on from moves with its history, so the yes still counts.
/// Then Delete everything takes both.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_waits_for_a_yes_can_be_answered_after_the_move_and_a_wipe_removes_it() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-waiting-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let work = data.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let settings = json!({ "workspaces": [{ "id": "w1", "name": "work", "path": work, "addedAt": 1 }] });
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let d = start_with(&data);
    let flow = |name: &str| {
        json!([{ "name": name, "workspaceId": "w1", "steps": [
            { "id": "draft", "name": "Draft", "kind": "shell", "run": "echo drafted" },
            { "id": "ask", "name": "Ask", "kind": "approve", "run": "{{steps.draft.output}}" },
            { "id": "send", "name": "Send", "kind": "shell", "run": "echo sent >> log" },
        ] }])
    };
    let mut waiting = Vec::new();
    for name in ["Answered", "Left"] {
        let (_, wf) = post(d.port, "workflow:create", flow(name), Some(TOKEN)).await;
        let (_, run) = post(d.port, "workflow:run", json!([wf["id"]]), Some(TOKEN)).await;
        assert_eq!(run["status"], "waiting", "{run}");
        waiting.push(run);
    }
    assert!(data.join("workflow-paused.json").exists());
    drop(d);

    let mut settings: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    settings["experimental"]["profiles"] = json!(true);
    std::fs::write(data.join("settings.json"), with(settings, two_profiles("p_home")).to_string()).unwrap();
    let d = start_with(&data);
    let paused = data.join("profiles/p_home/workflow-paused.json");
    assert!(paused.exists() && !data.join("workflow-paused.json").exists(), "it moved with the run history");
    let run = &waiting[0];
    let yes = json!([{ "runId": run["id"], "hash": run["approval"]["hash"], "yes": true }]);
    let (_, said) = post(d.port, "workflow:answer", yes, Some(TOKEN)).await;
    assert_eq!(said["ok"], true, "{said}");
    until("the run to go on", Duration::from_secs(15), || async {
        std::fs::read_to_string(work.join("log")).ok().filter(|log| log.trim() == "sent")
    })
    .await;

    // The other one still waits, and holds what its steps returned.
    assert!(std::fs::read_to_string(&paused).unwrap().contains("drafted"));
    let (status, said) = post(d.port, "data:wipe", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{said}");
    assert!(!paused.exists(), "a wipe takes the runs that wait");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Move to profile and Delete profile in layout 2 (profiles/channels.rs): a
/// moved chat's files go to the other profile's folder without its folders
/// and connector choices, an Undo brings it back with them, and a deleted
/// profile's folder goes with its chats.
#[tokio::test(flavor = "multi_thread")]
async fn moving_a_chat_and_deleting_a_profile_act_on_the_profiles_folders() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-move-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::create_dir_all(data.join("audit")).unwrap();
    let folder = json!({ "id": "w1", "name": "repo", "path": data.join("repo").to_string_lossy(), "addedAt": 1 });
    let settings =
        with(json!({ "experimental": { "profiles": true }, "workspaces": [folder] }), two_profiles("p_home"));
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let chats = [
        json!({ "id": "s_top", "title": "Top", "profileId": "p_home", "workspaceId": "w1", "disabledConnectors": ["gmail"], "messages": [], "createdAt": 1, "updatedAt": 1 }),
        json!({ "id": "s_kid", "title": "Kid", "profileId": "p_home", "parentSessionId": "s_top", "workspaceId": "w1", "messages": [], "createdAt": 2, "updatedAt": 2 }),
    ];
    for chat in &chats {
        let id = chat["id"].as_str().unwrap();
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    std::fs::write(data.join("audit/s_top.jsonl"), "{\"kind\":\"x\"}\n").unwrap();
    let d = start_with(&data);
    let home = data.join("profiles/p_home");
    let work = data.join("profiles/p_work");
    assert!(home.join("sessions/s_top.json").exists());

    // A sub-agent moves only with its chat.
    let (_, refused) = post(d.port, "sessions:move", json!([["s_kid"], "p_work"]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("sub-agent"), "{refused}");

    let (status, moved) = post(d.port, "sessions:move", json!([["s_top"], "p_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{moved}");
    let ids: Vec<&str> = moved["moved"].as_array().unwrap().iter().filter_map(|m| m["id"].as_str()).collect();
    assert_eq!(ids, vec!["s_top", "s_kid"], "{moved}");
    let dropped = moved["moved"][0]["dropped"].clone();
    assert_eq!(dropped["workspaceId"], "w1");
    assert_eq!(dropped["disabledConnectors"], json!(["gmail"]));
    assert!(work.join("sessions/s_top.json").exists() && work.join("sessions/s_kid.json").exists());
    assert!(!home.join("sessions/s_top.json").exists());
    assert!(work.join("audit/s_top.jsonl").exists(), "the audit trail goes with the chat");
    let (_, top) = post(d.port, "session:get", json!(["s_top"]), Some(TOKEN)).await;
    assert_eq!(top["profileId"], "p_work", "{top}");
    assert!(top.get("workspaceId").is_none() && top.get("disabledConnectors").is_none(), "{top}");

    // A chat option cannot move it.
    post(d.port, "session:setOptions", json!(["s_top", { "profileId": "p_home" }]), Some(TOKEN)).await;
    let (_, top) = post(d.port, "session:get", json!(["s_top"]), Some(TOKEN)).await;
    assert_eq!(top["profileId"], "p_work", "{top}");

    // Undo: back to Home with its folder and choices.
    let restore = json!({ "s_top": dropped, "s_kid": moved["moved"][1]["dropped"].clone() });
    let (status, back) =
        post(d.port, "sessions:move", json!([["s_top"], "p_home", { "restore": restore }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{back}");
    let (_, top) = post(d.port, "session:get", json!(["s_top"]), Some(TOKEN)).await;
    assert_eq!(top["profileId"], "p_home");
    assert_eq!(top["workspaceId"], "w1");
    assert_eq!(top["disabledConnectors"], json!(["gmail"]));
    assert!(home.join("sessions/s_top.json").exists() && !work.join("sessions/s_top.json").exists());

    // Delete Work, with a chat in it: its folder goes, its id is never used again.
    post(d.port, "sessions:move", json!([["s_top"], "p_work"]), Some(TOKEN)).await;
    let (status, gone) = post(d.port, "profiles:delete", json!(["p_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{gone}");
    assert_eq!(gone["removed"]["chats"], 2, "{gone}");
    assert!(!work.exists(), "Work's folder is gone");
    let ids: Vec<&str> = gone["profiles"].as_array().unwrap().iter().filter_map(|p| p["id"].as_str()).collect();
    assert_eq!(ids, vec!["p_home"]);
    let registry: Value = serde_json::from_str(&std::fs::read_to_string(data.join("profiles.json")).unwrap()).unwrap();
    assert_eq!(registry["profiles"], json!(["p_home"]));
    assert_eq!(registry["deleted"], json!(["p_work"]));
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(!list.to_string().contains("s_top"), "{list}");

    // The last profile stays; the one that holds this computer's Nekko Cloud sign-in too.
    let (_, refused) = post(d.port, "profiles:delete", json!(["p_home"]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("at least one"), "{refused}");
    let (_, made) = post(
        d.port,
        "profiles:create",
        json!([{ "name": "Client", "color": "#336699", "icon": { "kind": "cat", "id": "tabler" } }]),
        Some(TOKEN),
    )
    .await;
    let client = made["profile"]["id"].as_str().unwrap().to_string();
    assert_ne!(client, "p_work");
    let (_, refused) = post(d.port, "profiles:delete", json!(["p_home"]), Some(TOKEN)).await;
    assert!(refused.to_string().contains("cannot be deleted yet"), "{refused}");
    let (status, active) = post(d.port, "profiles:setActive", json!([client]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{active}");
    assert_eq!(active["activeProfileId"], json!(client));
    let (_, renamed) = post(d.port, "profiles:rename", json!([client, "  Acme  "]), Some(TOKEN)).await;
    assert_eq!(renamed["profiles"][1]["name"], "Acme", "{renamed}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Before the migration (the flat layout) a deleted profile's chats are kept,
/// in the first other profile.
#[tokio::test(flavor = "multi_thread")]
async fn in_the_flat_layout_a_deleted_profile_s_chats_move_to_the_first() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-flat-delete-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), two_profiles("p_work").to_string()).unwrap();
    let chat =
        json!({ "id": "s_w", "title": "W", "profileId": "p_work", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_w.json"), chat.to_string()).unwrap();
    let d = start_with(&data);
    let (status, gone) = post(d.port, "profiles:delete", json!(["p_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{gone}");
    assert_eq!(gone["moved"], 1);
    assert_eq!(gone["activeProfileId"], "p_home");
    let (_, w) = post(d.port, "session:get", json!(["s_w"]), Some(TOKEN)).await;
    assert_eq!(w["profileId"], "p_home", "{w}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// A profile's Nekko Cloud sign-in on disk (`NEKKO_FILE_VAULT`: its keys in `cloud/secrets.json`).
fn signed_in(cloud: &std::path::Path, account: &str) {
    std::fs::create_dir_all(cloud).unwrap();
    let state = json!({ "account": { "id": account, "email": format!("{account}@example.com"), "plan": "free" } });
    std::fs::write(cloud.join("state.json"), state.to_string()).unwrap();
    std::fs::write(cloud.join("secrets.json"), json!({ "token": format!("nk_{account}") }).to_string()).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn each_profile_has_its_own_nekko_cloud_sign_in_and_settings_shows_the_active_one_s() {
    let data = std::env::temp_dir().join(format!("nekkod-profile-cloud-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let settings = with(json!({ "experimental": { "profiles": true } }), two_profiles("p_home"));
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    // Signed in before profiles; Work is signed in to another account in its own folder.
    signed_in(&data.join("cloud"), "u_home");
    signed_in(&data.join("profiles/p_work/cloud"), "u_work");
    // Ending or syncing a session goes to a closed port: never the real Nekko Cloud.
    let d = start_with_env(&data, json!({}), &[("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))]);
    assert!(data.join("profiles/p_home/cloud/state.json").exists(), "the legacy profile kept today's sign-in");

    let email = || async { post(d.port, "cloud:status", json!([]), Some(TOKEN)).await.1["account"]["email"].clone() };
    assert_eq!(email().await, "u_home@example.com", "Home is active: Settings > Account shows Home's");

    // Switching profile: the window hears the newly active profile's account.
    let heard = record_channel(d.port, "cloud:status");
    let (status, body) = post(d.port, "profiles:setActive", json!(["p_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    until("Work's status is published", Duration::from_secs(10), || async {
        heard.lock().unwrap().iter().any(|s| s["account"]["email"] == "u_work@example.com").then_some(())
    })
    .await;
    assert_eq!(email().await, "u_work@example.com");
    assert!(
        !heard.lock().unwrap().iter().any(|s| s["account"]["email"] == "u_home@example.com"),
        "a profile that is not active publishes nothing to the window"
    );

    // Signing Work out leaves Home signed in.
    post(d.port, "cloud:signOut", json!([]), Some(TOKEN)).await;
    assert_eq!(post(d.port, "cloud:status", json!([]), Some(TOKEN)).await.1["signedIn"], false);
    post(d.port, "profiles:setActive", json!(["p_home"]), Some(TOKEN)).await;
    let home = post(d.port, "cloud:status", json!([]), Some(TOKEN)).await.1;
    assert_eq!(home["signedIn"], true, "{home}");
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

/// A folder per profile, Home active, for the channels a chat and a screen
/// both call: work done for a Work chat must read Work's providers, keys and
/// sign-ins, never the active profile's. Home's settings are the flat folder's (the migration gives them to Home);
/// `work` is saved into Work afterwards, once the launch's own provider write
/// (the engine entry) has landed there, so it cannot be lost to that write.
struct Split {
    d: Daemon,
    data: std::path::PathBuf,
}

impl Drop for Split {
    fn drop(&mut self) {
        let _ = self.d.child.kill();
        let _ = self.d.child.wait();
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

async fn split(name: &str, home: Value, work: Value, config: Value, env: &[(&str, Option<&str>)]) -> Split {
    let data = std::env::temp_dir().join(format!("nekkod-profile-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let settings = with(with(json!({ "experimental": { "profiles": true } }), home), two_profiles("p_home"));
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    for (id, profile) in [("s_home", "p_home"), ("s_work", "p_work")] {
        let chat = json!({
            "id": id, "title": id, "profileId": profile, "workspaceId": "w1", "providerId": "p1", "modelId": "synthetic",
            "messages": [{ "id": "u", "role": "user", "content": "Make a todo app", "createdAt": 1 }],
            "createdAt": 1, "updatedAt": 1,
        });
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    }
    let d = start_with_env(&data, config, env);
    let port = d.port;
    let get = || async move { post(port, "settings:get", json!([{ "profileId": "p_work" }]), Some(TOKEN)).await.1 };
    let mut providers = until("the engine entry in Work", Duration::from_secs(10), || async {
        let now = get().await;
        now["providers"].to_string().contains("\"llamacpp\"").then(|| now["providers"].as_array().cloned().unwrap())
    })
    .await;
    let mut patch = work;
    providers.extend(patch["providers"].as_array().cloned().unwrap_or_default());
    patch["providers"] = json!(providers);
    let (status, body) =
        post(port, "settings:update", json!([patch, null, { "profileId": "p_work" }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(post(port, "settings:get", json!([]), Some(TOKEN)).await.1["activeProfileId"], "p_home");
    Split { d, data }
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_capability_for_a_work_chat_reads_work_s_provider_while_home_is_active() {
    // One provider id, two profiles: Home's Claude Code on a plan, Work's on an API key.
    let claude = |source: &str| json!({ "id": "cc", "kind": "claude-code", "label": "Claude Agent", "enabled": true, "claudeCode": { "authSource": source } });
    let s = split(
        "capability",
        json!({ "providers": [claude("cli")] }),
        json!({ "providers": [claude("nekko-anthropic-key")] }),
        json!({}),
        &[],
    )
    .await;
    let row = |args: Value| async move { post(s.d.port, "claude:capability", args, Some(TOKEN)).await };
    let (status, home) = row(json!(["cc", "unattended_runs"])).await;
    assert_eq!(status, 200, "{home}");
    assert_eq!(
        (home["state"].clone(), home["reason"].clone()),
        (json!("awaiting_approval"), json!("unattended_needs_api_key"))
    );
    let (status, work) = row(json!(["cc", "unattended_runs", "s_work"])).await;
    assert_eq!(status, 200, "{work}");
    assert_eq!(work["state"], "enabled", "the Work chat's provider is Work's: {work}");
    let (_, again) = row(json!(["cc", "unattended_runs", "s_home"])).await;
    assert_eq!(again["state"], "awaiting_approval", "{again}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cloud_picture_for_a_work_chat_is_paid_with_work_s_openrouter_key_while_home_is_active() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = crate::engine::fake_openrouter(seen.clone()).await;
    let openrouter = |key: &str| {
        json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
            "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": key })
    };
    let s = split(
        "cloud-media",
        json!({ "providers": [openrouter("sk-or-home")] }),
        json!({ "providers": [openrouter("sk-or-work")] }),
        json!({}),
        &[],
    )
    .await;
    let picture = |chat: Option<&str>| {
        let mut req = json!({ "id": "openrouter:p_or:acme/pic", "prompt": "a kite" });
        if let Some(chat) = chat {
            req["sessionId"] = json!(chat);
        }
        async move { post(s.d.port, "media:cloudImage", json!([req]), Some(TOKEN)).await }
    };
    let (status, made) = picture(Some("s_work")).await;
    assert_eq!(status, 200, "{made}");
    assert_eq!(made["b64"], "UElD", "{made}");
    let (status, made) = picture(None).await;
    assert_eq!(status, 200, "{made}");
    let keys: Vec<String> =
        seen.lock().unwrap().iter().map(|r| r["auth"].as_str().unwrap_or_default().to_string()).collect();
    assert_eq!(
        keys,
        vec!["Bearer sk-or-work", "Bearer sk-or-home"],
        "the Work chat pays with Work's key, the screen with Home's"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn watch_pr_info_for_a_work_chat_reads_github_with_work_s_token_while_home_is_active() {
    use axum::http::{HeaderMap, Uri};
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, String)>::new()));
    let log = seen.clone();
    let pr = json!({ "number": 7, "state": "open", "title": "PR 7", "html_url": "https://github.com/o/r/pull/7",
        "head": { "ref": "b", "sha": "a".repeat(40), "repo": { "full_name": "o/r" } },
        "base": { "ref": "main", "repo": { "full_name": "o/r" } } });
    let app = axum::Router::new().fallback(move |uri: Uri, headers: HeaderMap| {
        let (log, pr) = (log.clone(), pr.clone());
        async move {
            let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
            log.lock().unwrap().push((uri.path().to_string(), auth));
            match uri.path() {
                "/repos/o/r/pulls/7" => (axum::http::StatusCode::OK, axum::Json(pr)),
                _ => (axum::http::StatusCode::NOT_FOUND, axum::Json(json!({ "message": "Not Found" }))),
            }
        }
    });
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gh = l.local_addr().unwrap().port();
    let server = tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let github =
        |token: &str| json!({ "connectors": [{ "id": "c_gh", "kind": "github", "connected": true, "token": token }] });
    let s = split(
        "pr-info",
        github("ghp-home"),
        github("ghp-work"),
        json!({ "githubApiUrl": format!("http://127.0.0.1:{gh}") }),
        &[("NEKKO_GH_PATH", Some("nekko-no-such-gh")), ("GH_TOKEN", None), ("GITHUB_TOKEN", None)],
    )
    .await;
    let url = "https://github.com/o/r/pull/7";
    let token_of_read = |args: Value| {
        let seen = seen.clone();
        async move {
            seen.lock().unwrap().clear();
            let (status, info) = post(s.d.port, "watch:prInfo", args, Some(TOKEN)).await;
            assert_eq!(status, 200, "{info}");
            assert_eq!(info["number"], 7, "{info}");
            let seen = seen.lock().unwrap();
            let read = seen.iter().find(|(path, _)| path == "/repos/o/r/pulls/7").expect("the PR is read");
            read.1.clone()
        }
    };
    let work = token_of_read(json!([url, "s_work"])).await;
    assert!(work.contains("ghp-work"), "the Work chat's watch reads with Work's token: {work:?}");
    let home = token_of_read(json!([url])).await;
    assert!(home.contains("ghp-home"), "no chat: the active profile's token: {home:?}");
    server.abort();
}

#[tokio::test(flavor = "multi_thread")]
async fn spec_build_for_a_work_chat_uses_work_s_provider_while_home_is_active() {
    let home_model = scripted_model(vec![say_text("```markdown\n# Home spec\n```")]).await;
    let work_model = scripted_model(vec![say_text("```markdown\n# Work spec\n```")]).await;
    let p1 = |model: &ScriptedModel| json!({ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true, "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) });
    let project = std::env::temp_dir().join(format!("nekkod-profile-spec-project-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&project);
    std::fs::create_dir_all(&project).unwrap();
    let folder = json!([{ "id": "w1", "name": "project", "path": project.to_string_lossy(), "addedAt": 1 }]);
    let s = split(
        "spec",
        json!({ "providers": [p1(&home_model)], "workspaces": folder }),
        json!({ "providers": [p1(&work_model)], "workspaces": folder }),
        json!({}),
        &[],
    )
    .await;
    let (status, built) = post(s.d.port, "spec:build", json!(["s_work"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{built}");
    assert_eq!(built["ok"], json!(true), "{built}");
    assert_eq!(work_model.requests.lock().unwrap().len(), 1, "the Work chat's spec is built on Work's p1");
    assert!(home_model.requests.lock().unwrap().is_empty(), "never on Home's p1");
    assert_eq!(std::fs::read_to_string(project.join("spec.md")).unwrap(), "# Work spec\n");
    drop(s);
    let _ = std::fs::remove_dir_all(&project);
}
