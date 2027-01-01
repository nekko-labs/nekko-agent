//! The real `nekkod` binary end to end: chats on disk: reads, writes, forks, purges, clears and wipes, files, memory and comments, and PR stacks.

use crate::common::*;

/// A chat's pictures beside it (decision 0072): `session:get` restores them as ever, the window's
/// `{ pictures: 'refs' }` keeps the references, and `session:blob` serves one by its exact name.
#[tokio::test(flavor = "multi_thread")]
async fn session_get_keeps_picture_references_for_a_client_that_asks_and_blob_serves_them() {
    let data = std::env::temp_dir().join(format!("nekkod-pictures-{}", std::process::id()));
    let blobs = data.join("sessions").join("blobs");
    std::fs::create_dir_all(&blobs).unwrap();
    let name = format!("{}.png", "ab".repeat(32));
    let bytes = vec![7u8; 6000];
    std::fs::write(blobs.join(&name), &bytes).unwrap();
    // Not a picture of the chats': next to them, but never served.
    std::fs::write(data.join("sessions").join("secret.png"), b"no").unwrap();
    let reference = format!("nekko-blob:{name}");
    let chat = json!({ "id": "s_pic", "title": "Pic", "updatedAt": 5, "messages": [
        { "id": "t", "role": "tool", "content": "", "createdAt": 1, "toolResult": { "toolCallId": "c", "output": "ok", "images": [reference] } },
        { "id": "u", "role": "user", "content": "look", "createdAt": 2, "images": [reference, "data:image/png;base64,AAAA"] },
    ] });
    std::fs::write(data.join("sessions").join("s_pic.json"), serde_json::to_vec(&chat).unwrap()).unwrap();
    let d = start_with(&data);

    let inline =
        format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes));
    let (_, full) = post(d.port, "session:get", json!(["s_pic"]), Some(TOKEN)).await;
    assert_eq!(full["messages"][1]["images"], json!([inline, "data:image/png;base64,AAAA"]), "default stays inline");
    assert_eq!(full["messages"][0]["toolResult"]["images"], json!([inline]));
    // A page reads its own photos, and leaves a tool's screenshots, which no reader of a page is sent.
    let (_, page) = post(d.port, "session:page", json!(["s_pic"]), Some(TOKEN)).await;
    assert_eq!(page["messages"][1]["images"], json!([inline, "data:image/png;base64,AAAA"]));
    assert_eq!(page["messages"][0]["toolResult"]["images"], json!([reference]));
    let (_, refs) = post(d.port, "session:get", json!(["s_pic", { "pictures": "refs" }]), Some(TOKEN)).await;
    assert_eq!(refs, chat, "the references stay as the file holds them");
    assert!(refs.to_string().len() < 1000, "{}", refs.to_string().len());
    let (_, other) = post(d.port, "session:get", json!(["s_pic", { "pictures": "nope" }]), Some(TOKEN)).await;
    assert_eq!(other, full, "an option it does not know is the default");

    let (_, got) = post(d.port, "session:blob", json!([reference]), Some(TOKEN)).await;
    assert_eq!(got, json!(inline));
    let (_, bare) = post(d.port, "session:blob", json!([name]), Some(TOKEN)).await;
    assert_eq!(bare, json!(inline));
    for bad in [
        format!("nekko-blob:../{name}"),
        format!("../blobs/{name}"),
        "../secret.png".to_string(),
        format!("{}.png", "cd".repeat(32)),
        format!("{name}.png"),
        format!("{}.exe", "ab".repeat(32)),
        "nekko-blob:".to_string(),
        String::new(),
    ] {
        let (_, none) = post(d.port, "session:blob", json!([bad]), Some(TOKEN)).await;
        assert_eq!(none, Value::Null, "{bad}");
    }
    let (status, _) = post(d.port, "session:blob", json!([reference]), None).await;
    assert_eq!(status, 401, "a picture is never served without the token");
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_session_reads_from_disk_when_it_knows_the_data_dir() {
    let data = std::env::temp_dir().join(format!("nekkod-sessions-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let chat = json!({ "id": "s_one", "title": "One", "updatedAt": 5, "messages": [
        { "id": "u", "role": "user", "content": "hello", "createdAt": 1 },
        { "id": "a", "role": "assistant", "content": "", "images": ["data:image/png;base64,iVBORw0KGgo="], "generated": { "width": 8, "height": 8, "seed": 3 }, "createdAt": 2 },
    ] });
    std::fs::write(sessions.join("s_one.json"), serde_json::to_vec_pretty(&chat).unwrap()).unwrap();
    let d = start_with(&data);

    let (status, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(list[0]["id"], "s_one");
    assert_eq!(list[0]["imageCount"], 1);
    assert!(list[0].get("messages").is_none(), "a summary carries no transcript");
    let (_, got) = post(d.port, "session:get", json!(["s_one"]), Some(TOKEN)).await;
    assert_eq!(got, chat);
    let (_, missing) = post(d.port, "session:get", json!(["../escape"]), Some(TOKEN)).await;
    assert_eq!(missing, Value::Null);
    let (_, images) = post(d.port, "session:images", json!(["s_one", 4]), Some(TOKEN)).await;
    assert_eq!(images, json!([{ "messageId": "a", "src": "data:image/png;base64,iVBORw0KGgo=" }]));
    // One photo as stored, for a phone opening it full size; anything else is null.
    let (_, photo) = post(d.port, "session:photo", json!(["s_one", "a", 0]), Some(TOKEN)).await;
    assert_eq!(photo, json!("data:image/png;base64,iVBORw0KGgo="));
    for args in [json!(["s_one", "a", 1]), json!(["s_one", "u", 0]), json!(["s_one", "nope", 0]), json!(["s_one"])] {
        let (_, none) = post(d.port, "session:photo", args.clone(), Some(TOKEN)).await;
        assert_eq!(none, Value::Null, "{args}");
    }
    // A page: the chat's fields and its newest messages with their photos, then the older ones by message id.
    let (_, page) = post(d.port, "session:page", json!(["s_one", null, 1]), Some(TOKEN)).await;
    assert_eq!((&page["title"], &page["omittedMessages"]), (&json!("One"), &json!(1)));
    assert_eq!(page["messages"], json!([chat["messages"][1]]));
    let (_, older) = post(d.port, "session:page", json!(["s_one", "a"]), Some(TOKEN)).await;
    assert_eq!(older, json!({ "id": "s_one", "messages": [chat["messages"][0]], "omittedMessages": 0 }));
    let (status, gone) = post(d.port, "session:page", json!(["s_one", "nope"]), Some(TOKEN)).await;
    assert_eq!(status, 400);
    assert!(gone.to_string().contains("message-gone"), "{gone}");
    // The UI's own writes are the daemon's too, chat creation included: a
    // folder that is not one of the user's is refused, as the host refused it.
    let (status, refused) = post(d.port, "session:create", json!(["w1"]), Some(TOKEN)).await;
    assert_eq!(status, 400, "{refused}");
    assert!(refused.to_string().contains("Workspace not found"), "{refused}");
    post(
        d.port,
        "settings:update",
        json!([{ "workspaces": [{ "id": "w1", "name": "w1", "path": data.to_string_lossy() }] }]),
        Some(TOKEN),
    )
    .await;
    let (_, created) = post(d.port, "session:create", json!(["w1"]), Some(TOKEN)).await;
    let new_id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created["workspaceId"], "w1");
    let (_, patched) =
        post(d.port, "session:setOptions", json!([new_id, { "title": "Named", "messages": [] }]), Some(TOKEN)).await;
    assert_eq!((patched["title"].clone(), patched["titleAuto"].clone()), (json!("Named"), json!(false)));
    let (_, queued) = post(d.port, "chat:queue", json!([new_id, "  later  "]), Some(TOKEN)).await;
    assert_eq!(queued["queue"], json!(["later"]));
    // A phone's queue editor: an edit lands only on the text it showed.
    let (_, edited) =
        post(d.port, "chat:editQueued", json!([new_id, 0, { "expect": "later", "text": " sooner " }]), Some(TOKEN))
            .await;
    assert_eq!(edited["queue"], json!(["sooner"]));
    let (status, stale) =
        post(d.port, "chat:editQueued", json!([new_id, 0, { "expect": "later", "text": "x" }]), Some(TOKEN)).await;
    assert_eq!(status, 400, "{stale}");
    assert!(stale.to_string().contains("already started or changed"), "{stale}");
    let (_, removed) = post(d.port, "chat:editQueued", json!([new_id, 0, { "expect": "sooner" }]), Some(TOKEN)).await;
    assert_eq!(removed["queue"], json!([]));
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    post(d.port, "session:delete", json!([new_id]), Some(TOKEN)).await;
    let (_, gone) = post(d.port, "session:get", json!([new_id]), Some(TOKEN)).await;
    assert_eq!(gone, Value::Null);
    let (_, fresh) = post(d.port, "session:create", json!([]), Some(TOKEN)).await;
    let (_, cleared) = post(d.port, "sessions:clear", json!(["today"]), Some(TOKEN)).await;
    assert_eq!(cleared, json!(1));
    assert!(!sessions.join(format!("{}.json", fresh["id"].as_str().unwrap())).exists());
    let (_, cleared) = post(d.port, "sessions:clear", json!(["all"]), Some(TOKEN)).await;
    assert_eq!(cleared, json!(1));
    assert!(!sessions.join("s_one.json").exists());
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn forks_chats_and_keeps_completed_history_indefinitely() {
    let data = std::env::temp_dir().join(format!("nekkod-fork-purge-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let chat = json!({ "id": "s_src", "title": "Source", "workspaceId": "w1", "providerId": "p1", "updatedAt": 5, "messages": [
        { "id": "u1", "role": "user", "content": "one", "createdAt": 1 },
        { "id": "u2", "role": "user", "content": "two", "createdAt": 2 },
    ] });
    let src_bytes = serde_json::to_vec_pretty(&chat).unwrap();
    std::fs::write(sessions.join("s_src.json"), &src_bytes).unwrap();
    // Old and recent completed chats both remain until explicitly cleared.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    for (id, archived) in [("s_old", json!(1)), ("s_recent", json!(now)), ("s_live", Value::Null)] {
        let s = json!({ "id": id, "title": id, "updatedAt": 1, "messages": [], "archivedAt": archived });
        std::fs::write(sessions.join(format!("{id}.json")), serde_json::to_vec(&s).unwrap()).unwrap();
    }
    let d = start_with(&data);

    let (status, fork) = post(d.port, "session:fork", json!(["s_src", "u2"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{fork}");
    assert_eq!(fork["title"], "Source (split)");
    assert_eq!((fork["workspaceId"].clone(), fork["providerId"].clone()), (json!("w1"), json!("p1")));
    assert_eq!(fork["messages"].as_array().unwrap().len(), 1);
    let fork_id = fork["id"].as_str().unwrap();
    assert_ne!(fork_id, "s_src");
    let (_, saved) = post(d.port, "session:get", json!([fork_id]), Some(TOKEN)).await;
    assert_eq!(saved, fork);
    assert_eq!(std::fs::read(sessions.join("s_src.json")).unwrap(), src_bytes, "the source is untouched");
    let (_, none) = post(d.port, "session:fork", json!(["s_absent"]), Some(TOKEN)).await;
    assert_eq!(none, Value::Null);

    let (status, purged) = post(d.port, "sessions:purgeArchived", json!([]), Some(TOKEN)).await;
    assert_eq!((status, purged), (200, json!(0)));
    assert!(sessions.join("s_old.json").exists());
    assert!(sessions.join("s_recent.json").exists() && sessions.join("s_live.json").exists());
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

/// #5848: a chat synced from another computer carries on here with this computer's defaults. That computer's
/// folders, model and configuration name nothing here; the transcript and what protects it stay.
#[tokio::test(flavor = "multi_thread")]
async fn continuing_another_computers_chat_starts_from_this_computers_defaults() {
    let data = std::env::temp_dir().join(format!("nekkod-fork-here-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let messages = json!([
        { "id": "u1", "role": "user", "content": "one", "createdAt": 1 },
        { "id": "a1", "role": "assistant", "content": "two", "createdAt": 2 },
    ]);
    let copy = json!({
        "id": "s_there", "title": "Source", "workspaceId": "w_there", "supportingWorkspaceIds": ["w_there2"],
        "providerId": "p_there", "modelId": "m_there", "autoModel": false, "mode": "yolo", "savedModeId": "mode_there",
        "disabledMcpServers": ["mcp_there"], "attachedPaths": ["C:/there/a.txt"], "cloudOnly": true, "readOtherChats": false,
        "home": { "deviceId": "dev-gomi", "device": "gomi" }, "updatedAt": 5, "messages": messages,
    });
    std::fs::write(sessions.join("s_there.json"), serde_json::to_vec(&copy).unwrap()).unwrap();
    let d = start_with(&data);
    let folder = |id: &str| json!({ "id": id, "name": id, "path": data.join(id).to_string_lossy() });
    post(
        d.port,
        "settings:update",
        json!([{ "workspaces": [folder("w1"), folder("w2"), folder("w3")], "defaultWorkspaceIds": ["w_gone", "w2", "w1"], "defaultChatMode": "ask" }]),
        Some(TOKEN),
    )
    .await;

    let (status, here) = post(d.port, "session:fork", json!(["s_there"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{here}");
    assert_eq!((&here["workspaceId"], &here["supportingWorkspaceIds"]), (&json!("w2"), &json!(["w1"])), "{here}");
    assert_eq!((&here["mode"], &here["autoModel"]), (&json!("ask"), &json!(true)), "{here}");
    for gone in ["providerId", "modelId", "savedModeId", "disabledMcpServers", "attachedPaths", "home"] {
        assert!(here.get(gone).is_none(), "{gone} is the other computer's: {here}");
    }
    assert_eq!(
        (&here["messages"], &here["cloudOnly"], &here["readOtherChats"]),
        (&messages, &json!(true), &json!(false))
    );
    let (_, saved) = post(d.port, "session:get", json!([here["id"]]), Some(TOKEN)).await;
    assert_eq!(saved, here);

    // With no default folder the chat still opens, with none.
    post(d.port, "settings:update", json!([{ "defaultWorkspaceIds": [] }]), Some(TOKEN)).await;
    let (status, bare) = post(d.port, "session:fork", json!(["s_there"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{bare}");
    assert!(bare.get("workspaceId").is_none() && bare.get("supportingWorkspaceIds").is_none(), "{bare}");
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_completed_history_usage_and_clears_via_canonical_log_cleanup() {
    let data = std::env::temp_dir().join(format!("nekkod-history-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let old = serde_json::to_vec(&json!({
        "id": "s_old", "updatedAt": now - 20 * 24 * 60 * 60 * 1000_i64, "archivedAt": 1, "messages": []
    }))
    .unwrap();
    let recent = serde_json::to_vec(&json!({
        "id": "s_recent", "updatedAt": now - 24 * 60 * 60 * 1000_i64, "archivedAt": now, "messages": []
    }))
    .unwrap();
    let live = serde_json::to_vec(&json!({ "id": "s_live", "updatedAt": 1, "messages": [] })).unwrap();
    let old_log = b"old commands\n";
    let recent_log = b"recent commands\n";
    let live_log = b"active commands\n";
    std::fs::write(sessions.join("s_old.json"), &old).unwrap();
    std::fs::write(sessions.join("s_recent.json"), &recent).unwrap();
    std::fs::write(sessions.join("s_live.json"), &live).unwrap();
    std::fs::write(sessions.join("s_old.commands.log"), old_log).unwrap();
    std::fs::write(sessions.join("s_recent.commands.log"), recent_log).unwrap();
    std::fs::write(sessions.join("s_live.commands.log"), live_log).unwrap();
    let d = start_with(&data);

    let (status, usage) = post(d.port, "sessions:historyUsage", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{usage}");
    assert_eq!(
        usage,
        json!({ "bytes": old.len() + recent.len() + live.len() + old_log.len() + recent_log.len() + live_log.len(), "count": 2 })
    );

    let (status, cleared) = post(d.port, "sessions:clearHistory", json!(["older-2-weeks"]), Some(TOKEN)).await;
    assert_eq!((status, cleared), (200, json!(1)));
    assert!(!sessions.join("s_old.json").exists());
    assert!(!sessions.join("s_old.commands.log").exists());
    assert!(sessions.join("s_recent.json").exists());
    assert!(sessions.join("s_live.json").exists());
    let (_, usage) = post(d.port, "sessions:historyUsage", json!([]), Some(TOKEN)).await;
    assert_eq!(usage, json!({ "bytes": recent.len() + live.len() + recent_log.len() + live_log.len(), "count": 1 }));

    drop(d);
    std::fs::remove_dir_all(data).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_log_that_cannot_be_removed_retains_json_for_every_delete_path() {
    let data = std::env::temp_dir().join(format!("nekkod-retention-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    // A command log that cannot be removed (a folder in its place): the chat must stay.
    std::fs::create_dir_all(sessions.join("callback_fail.commands.log/stuck")).unwrap();
    let path = sessions.join("callback_fail.json");
    let bytes = serde_json::to_vec_pretty(&json!({
        "id": "callback_fail", "title": "Keep me", "updatedAt": 5, "archivedAt": 1, "messages": []
    }))
    .unwrap();
    std::fs::write(&path, &bytes).unwrap();
    let d = start_with(&data);
    for (channel, args) in [
        ("session:delete", json!(["callback_fail"])),
        ("sessions:clear", json!(["all"])),
        ("sessions:clearHistory", json!(["older-2-weeks"])),
    ] {
        let (status, body) = post(d.port, channel, args, Some(TOKEN)).await;
        assert_eq!(status, 400, "{channel}: {body}");
        assert_eq!(std::fs::read(&path).unwrap(), bytes, "{channel} must retain unchanged JSON");
        let (status, got) = post(d.port, "session:get", json!(["callback_fail"]), Some(TOKEN)).await;
        assert_eq!(status, 200);
        assert_eq!(got["title"], "Keep me");
    }
    drop(d);
    std::fs::remove_dir_all(data).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_files_memory_and_comments_itself() {
    let data = std::env::temp_dir().join(format!("nekkod-workspace-{}", std::process::id()));
    let project = data.join("project");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::write(project.join("src").join("a.ts"), "export function a() {}\n").unwrap();
    let d = start_with(&data);

    let file = project.join("src").join("a.ts").to_string_lossy().into_owned();
    let (status, read) = post(d.port, "file:read", json!([file]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(read, json!({ "content": "export function a() {}\n", "truncated": false, "binary": false }));
    let written = project.join("new").join("b.txt").to_string_lossy().into_owned();
    post(d.port, "file:write", json!([written, "hi"]), Some(TOKEN)).await;
    assert_eq!(std::fs::read_to_string(&written).unwrap(), "hi");
    let (_, listed) = post(d.port, "dir:list", json!([project.to_string_lossy()]), Some(TOKEN)).await;
    assert_eq!(
        listed.as_array().unwrap().iter().map(|e| e["name"].clone()).collect::<Vec<_>>(),
        [json!("new"), json!("src")]
    );

    let (_, saved) = post(
        d.port,
        "memory:save",
        json!([{ "id": "m_1", "scope": "global", "title": "T", "body": "B", "tags": [], "createdAt": 1, "updatedAt": 1 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(saved[0]["id"], "m_1");
    assert!(data.join("memory").join("m_1.md").exists());
    let (status, refused) = post(d.port, "memory:delete", json!(["../x"]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{refused}");
    post(d.port, "memory:delete", json!(["m_1"]), Some(TOKEN)).await;
    assert!(!data.join("memory").join("m_1.md").exists());

    let (_, added) = post(d.port, "comment:add", json!(["/p.ts", 3, "x", "look"]), Some(TOKEN)).await;
    let id = added[0]["id"].clone();
    let (_, listed) = post(d.port, "comments:list", json!(["/p.ts"]), Some(TOKEN)).await;
    assert_eq!(listed, added);
    let (_, resolved) = post(d.port, "comment:resolve", json!(["/p.ts", id]), Some(TOKEN)).await;
    assert_eq!(resolved, json!([]));
    // A folder the settings do not list is not searched.
    let (_, hits) = post(d.port, "workspace:search", json!(["w_missing", "a"]), Some(TOKEN)).await;
    assert_eq!(hits, json!([]));
    // The folder list is the daemon's own settings.
    let folder =
        json!([{ "workspaces": [{ "id": "w1", "name": "project", "path": project.to_string_lossy(), "addedAt": 1 }] }]);
    post(d.port, "settings:update", folder, Some(TOKEN)).await;
    let (_, done) = post(d.port, "workspace:index", json!(["w1"]), Some(TOKEN)).await;
    assert_eq!(
        (done["state"].clone(), done["fileCount"].clone(), done["symbolCount"].clone()),
        (json!("ready"), json!(2), json!(1))
    );
    let (_, hits) = post(d.port, "workspace:search", json!(["w1", "FUNCTION A"]), Some(TOKEN)).await;
    assert_eq!(hits[0]["relPath"], json!("src/a.ts"));
    assert_eq!(hits[0]["line"], json!(1));
    let (_, listed) = post(d.port, "workspace:files", json!(["w1"]), Some(TOKEN)).await;
    assert_eq!(listed.as_array().unwrap().len(), 2);
    let (_, snippets) =
        post(d.port, "workspace:snippets", json!([["w1"], "where is function defined"]), Some(TOKEN)).await;
    assert_eq!(snippets[0]["body"], json!("1: export function a() {}"));
    let (_, status) = post(d.port, "workspace:indexStatus", json!(["w1"]), Some(TOKEN)).await;
    assert_eq!(status["state"], json!("ready"));
    // Skills (the nekko-agent target only: nothing is written outside the data dir).
    // A skill from outside the bundled catalog: the install carries its own snapshot.
    let skill_snapshot = json!({
        "id": "test-council", "name": "test-council", "description": "Review the diff.",
        "author": "Someone", "source": "github", "tier": "community", "category": "Code quality",
        "template": "Review the diff.", "instructions": "Review the diff.",
        "markdown": "---\nname: test-council\ndescription: Review the diff.\n---\n\nReview the diff.\n",
    });
    let (_, installed) =
        post(d.port, "skill:install", json!(["test-council", "nekko-agent", skill_snapshot]), Some(TOKEN)).await;
    assert_eq!(installed["ok"], json!(true));
    assert!(data.join("skills.json").exists());
    let (_, listed) = post(d.port, "skills:installed", json!([]), Some(TOKEN)).await;
    assert_eq!(listed[0]["skillId"], json!("test-council"));
    // The install runs as a skill and as a workflow step, after the built-ins.
    let (_, defs) = post(d.port, "workflow:skillDefs", json!([]), Some(TOKEN)).await;
    assert_eq!(defs[0]["source"], json!("builtin"), "{defs}");
    let name =
        defs.as_array().unwrap().iter().find(|s| s["source"] == "installed").expect("the install")["name"].clone();
    assert!(name.is_string(), "{defs}");
    let (_, runnable) = post(d.port, "skills:runnable", json!([]), Some(TOKEN)).await;
    let runnable = runnable.as_array().unwrap();
    assert_eq!(runnable[0]["source"], json!("builtin"));
    let installed = runnable.iter().find(|r| r["name"] == name).expect("the install is runnable");
    assert_eq!(installed["source"], json!("marketplace"));
    let (_, left) = post(d.port, "skill:uninstall", json!(["test-council", "nekko-agent"]), Some(TOKEN)).await;
    assert_eq!(left, json!([]));
    drop(d);
    std::fs::remove_dir_all(data).ok();
}

fn git_in(dir: &std::path::Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-c",
            "init.defaultBranch=main",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A loopback GitHub REST API with the pull and stack endpoints, recording what it was sent.
pub(crate) async fn fake_github_stacks(pulls: Value) -> (u16, std::sync::Arc<std::sync::Mutex<Vec<Value>>>) {
    use axum::extract::{Path as AxPath, RawQuery};
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let (log_get, log_post) = (seen.clone(), seen.clone());
    let app = axum::Router::new().route(
        "/repos/{owner}/{repo}/{*rest}",
        axum::routing::get(move |AxPath((o, r, rest)): AxPath<(String, String, String)>, RawQuery(q): RawQuery| {
            let (log, pulls) = (log_get.clone(), pulls.clone());
            async move {
                let path = format!("repos/{o}/{r}/{rest}{}", q.map(|q| format!("?{q}")).unwrap_or_default());
                log.lock().unwrap().push(json!(["GET", path]));
                match pulls.get(&path) {
                    Some(v) => (axum::http::StatusCode::OK, axum::Json(v.clone())),
                    None => (axum::http::StatusCode::NOT_FOUND, axum::Json(json!({ "message": "Not Found" }))),
                }
            }
        })
        .post(move |AxPath((o, r, rest)): AxPath<(String, String, String)>, body: axum::Json<Value>| {
            let log = log_post.clone();
            async move {
                log.lock().unwrap().push(json!(["POST", format!("repos/{o}/{r}/{rest}"), body.0]));
                (axum::http::StatusCode::CREATED, axum::Json(json!({ "number": 3 })))
            }
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (port, seen)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_lists_the_prs_its_sub_agents_opened() {
    let data = std::env::temp_dir().join(format!("nekkod-subagent-prs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // A sub-agent's child chat (Claude Code's Agent tool or spawn_agent): its own
    // transcript, linked to the chat that started it by `parentSessionId`.
    let chat = |id: &str, parent: Option<&str>, url: &str, failed: bool| {
        let mut c = json!({ "id": id, "title": id, "createdAt": 1, "updatedAt": 1, "messages": [
            { "id": "u", "role": "user", "content": "open the PR", "createdAt": 1 },
            { "id": "a", "role": "assistant", "content": "", "toolCalls": [{ "id": format!("t_{id}"), "name": "Bash", "input": { "command": "gh pr create --fill" } }] },
            { "id": "r", "role": "tool", "toolResult": { "toolCallId": format!("t_{id}"), "output": url, "isError": failed } },
        ] });
        if let Some(p) = parent {
            c["parentSessionId"] = json!(p);
        }
        std::fs::write(data.join(format!("sessions/{id}.json")), c.to_string()).unwrap();
    };
    let url = |n: u32| format!("https://github.com/owner/repo/pull/{n}");
    chat("s_parent", None, "nothing opened here", false);
    chat("s_child", Some("s_parent"), &url(12), false);
    chat("s_failed", Some("s_parent"), &url(13), true);
    let pr = |n: u32| {
        json!({ "number": n, "state": "open", "title": format!("PR {n}"), "html_url": url(n),
        "head": { "ref": "b", "sha": "a".repeat(40), "repo": { "full_name": "owner/repo" } },
        "base": { "ref": "main", "repo": { "full_name": "owner/repo" } } })
    };
    let (gh, seen) =
        fake_github_stacks(json!({ "repos/owner/repo/pulls/12": pr(12), "repos/owner/repo/pulls/13": pr(13) })).await;
    let d = start_with_env(
        &data,
        json!({ "githubApiUrl": format!("http://127.0.0.1:{gh}") }),
        &[("NEKKO_GH_PATH", Some("nekko-no-such-gh")), ("GH_TOKEN", None), ("GITHUB_TOKEN", None)],
    );

    // The card's summary and the plan sheet's live list agree: the child's PR is the parent's too.
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let urls = |id: &str| list.as_array().unwrap().iter().find(|s| s["id"] == id).unwrap()["prUrls"].clone();
    assert_eq!(urls("s_parent"), json!([url(12)]));
    assert_eq!(urls("s_child"), json!([url(12)]));
    assert_eq!(urls("s_failed"), json!([]), "a failed create attaches nothing");
    let (status, prs) = post(d.port, "pr:sessionList", json!(["s_parent", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{prs}");
    let listed: Vec<&str> = prs.as_array().unwrap().iter().filter_map(|p| p["url"].as_str()).collect();
    assert_eq!(listed, vec![url(12).as_str()], "{prs}");
    assert!(
        !seen.lock().unwrap().iter().any(|c| c[1] == "repos/owner/repo/pulls/13"),
        "the failed create is never read"
    );
    // The batch answers for several chats at once, each as `pr:sessionList` would; an unknown chat has none.
    let (status, many) =
        post(d.port, "pr:sessionListMany", json!([["s_parent", "s_child", "s_failed", "s_none"], true]), Some(TOKEN))
            .await;
    assert_eq!(status, 200, "{many}");
    let urls_of = |id: &str| -> Vec<String> {
        many[id].as_array().unwrap().iter().filter_map(|p| p["url"].as_str().map(str::to_string)).collect()
    };
    assert_eq!(urls_of("s_parent"), vec![url(12)]);
    assert_eq!(urls_of("s_child"), vec![url(12)]);
    assert!(urls_of("s_failed").is_empty() && urls_of("s_none").is_empty(), "{many}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn continues_and_links_pr_stacks_itself() {
    let data = std::env::temp_dir().join(format!("nekkod-stacks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    // The parent PR's repository on GitHub, and the user's clone of it.
    let origin = data.join("origin.git");
    let clone = data.join("clone");
    std::fs::create_dir_all(&clone).unwrap();
    git_in(&data, &["init", "-q", "--bare", origin.to_str().unwrap()]);
    git_in(&clone, &["init", "-q"]);
    std::fs::write(clone.join("a.txt"), "a").unwrap();
    git_in(&clone, &["add", "."]);
    git_in(&clone, &["commit", "-q", "-m", "one"]);
    git_in(&clone, &["checkout", "-q", "-b", "parent"]);
    std::fs::write(clone.join("b.txt"), "b").unwrap();
    git_in(&clone, &["add", "."]);
    git_in(&clone, &["commit", "-q", "-m", "parent work"]);
    let sha = git_in(&clone, &["rev-parse", "HEAD"]);
    git_in(&clone, &["push", "-q", origin.to_str().unwrap(), "parent"]);
    git_in(&clone, &["checkout", "-q", "main"]);
    // A GitHub remote. Its fetch cannot be pointed at the bare repository
    // without changing what `remote get-url` prints (an `insteadOf` rewrite
    // applies to both), so the daemon's git may only use local transports:
    // the fetch fails at once, never touching the network, and the follow-up
    // half runs from a chat set up as continuing would have left it. The
    // successful fetch is covered by the golden replay (tests/stacks.rs).
    git_in(&clone, &["remote", "add", "origin", "https://github.com/owner/repo.git"]);

    let pr = |n: u64, head: &str, base: &str, sha: &str| {
        json!({
            "number": n, "state": "open", "title": format!("PR {n}"),
            "head": { "ref": head, "sha": sha, "repo": { "full_name": "owner/repo" } },
            "base": { "ref": base, "repo": { "full_name": "owner/repo" } },
        })
    };
    let (gh, seen) = fake_github_stacks(json!({
        "repos/owner/repo/pulls/12": pr(12, "parent", "main", &sha),
        "repos/owner/repo/pulls/13": pr(13, "nekko/child", "parent", &"b".repeat(40)),
        "repos/owner/repo/stacks?pull_request=12": [],
    }))
    .await;
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let source = json!({ "id": "s_src", "title": "Source", "workspaceId": "w1", "executionMode": "worktree", "gitIsolation": true,
        "providerId": "p", "modelId": "m", "mode": "ask", "disabledTools": ["browser"], "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_src.json"), source.to_string()).unwrap();
    let d = start_with_env(
        &data,
        json!({ "githubApiUrl": format!("http://127.0.0.1:{gh}") }),
        &[
            ("NEKKO_GH_PATH", Some("nekko-no-such-gh")),
            ("GIT_ALLOW_PROTOCOL", Some("file")),
            ("GIT_TERMINAL_PROMPT", Some("0")),
        ],
    );
    let ws = json!([{ "id": "w1", "name": "clone", "path": clone, "addedAt": 1 }]);
    post(d.port, "settings:update", json!([{ "workspaces": ws }]), Some(TOKEN)).await;

    // Refusals come before any network or git work.
    let (status, bad) =
        post(d.port, "pr:continueStack", json!(["s_src", "https://gitlab.com/o/r/pull/1"]), Some(TOKEN)).await;
    assert_eq!((status, bad), (400, json!({ "error": "Use a GitHub PR URL." })));

    let url = "https://github.com/owner/repo/pull/12";
    // The PR read, the remote matched in the real clone and the branch name
    // checked; then the fetch, refused (local transports only): no chat made.
    let (status, made) = post(d.port, "pr:continueStack", json!(["s_src", url]), Some(TOKEN)).await;
    assert_eq!(
        (status, made),
        (
            400,
            json!({ "error": "Could not fetch the parent PR. Check Git authentication and repository access, then retry." })
        )
    );
    assert!(seen.lock().unwrap().contains(&json!(["GET", "repos/owner/repo/pulls/12"])));
    assert_eq!(std::fs::read_dir(data.join("sessions")).unwrap().count(), 1, "no follow-up chat");
    let _ = (&origin, &sha);

    // The dependent chat as continuing leaves it, once its worktree exists,
    // links its PR as a new stack.
    git_in(&clone, &["checkout", "-q", "-b", "nekko/child"]);
    let id = "s_dep";
    let dependent = json!({ "id": id, "title": "Follow-up to PR #12", "titleAuto": false, "workspaceId": "w1", "executionMode": "worktree",
        "gitIsolation": true, "gitStackParent": { "workspaceId": "w1", "url": url, "branch": "parent", "sha": sha },
        "gitWorktrees": { "w1": { "path": clone, "branch": "nekko/child" } }, "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join(format!("sessions/{id}.json")), dependent.to_string()).unwrap();
    let (status, linked) =
        post(d.port, "pr:linkStack", json!([id, "https://github.com/owner/repo/pull/13"]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(linked["ok"], json!(true), "{linked}");
    assert_eq!(linked["message"], "Linked as a GitHub PR stack.");
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .any(|c| c == &json!(["POST", "repos/owner/repo/stacks", { "pull_requests": [12, 13] }])),
        "{:?}",
        seen.lock().unwrap()
    );
    // A failure is an answer, not an error.
    let (status, refused) =
        post(d.port, "pr:linkStack", json!(["s_src", "https://github.com/owner/repo/pull/13"]), Some(TOKEN)).await;
    assert_eq!(
        (status, refused),
        (200, json!({ "ok": false, "message": "This chat was not started from a parent PR." }))
    );

    // The rest of the small services (updates:check has its own test in
    // settings.rs); the wipe last, as it clears this data directory.
    assert_served(d.port, "app:info", json!([])).await;
    assert_served(d.port, "session:watches", json!(["s_src"])).await;
    assert_served(d.port, "workspace:add", json!([])).await;
    assert_served(d.port, "data:wipe", json!([])).await;
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn wipes_the_data_it_owns_and_answers_the_small_services() {
    let data = std::env::temp_dir().join(format!("nekkod-wipe-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    for (p, text) in [
        ("sessions/s_a.json", json!({ "id": "s_a", "title": "A", "messages": [], "createdAt": 1, "updatedAt": 1 }).to_string()),
        ("memory/m.md", "note".into()),
        ("usage.jsonl", "{}\n".into()),
        ("replies.jsonl", "{}\n".into()),
        ("tokens.json", "{}".into()),
        ("tasks.json", "[]".into()),
        ("remote.json", json!({ "enabled": false, "devices": [{ "id": "phone-1" }] }).to_string()),
        ("computers.json", "[]".into()),
        ("cloud/state.json", json!({ "account": { "id": "u1", "email": "a@example.com" } }).to_string()),
        ("cloud/secrets.json", json!({ "token": "nk_x", "device-key": "k" }).to_string()),
        ("backups/settings.json", "{}".into()),
        ("logs/app.log", "personal\n".into()),
        ("logs/app.log.1", "older\n".into()),
        ("models/m.gguf", "weights".into()),
        ("runners/runners.json", "[]".into()),
        // Not ours: the data folder can be one the user chose (NEKKO_DATA_DIR, a volume).
        ("notes.txt", "mine".into()),
        ("plugins/state.json", json!({ "format": 1, "plugins": [] }).to_string()),
        ("plugins/com.example.notes/data/chats/s_a.json", json!({ "note": "private" }).to_string()),
        ("my-project/a.txt", "mine".into()),
        (
            "agent-watches.json",
            json!([{ "id": "w1", "sessionId": "s_a", "kind": "timer", "prompt": "secret", "nextPollAt": 4102444800000_u64, "intervalMs": 60000,
                     "deadlineAt": 4102444800000_u64, "status": "active", "failures": 0 }])
            .to_string(),
        ),
    ] {
        std::fs::create_dir_all(data.join(p).parent().unwrap()).unwrap();
        std::fs::write(data.join(p), text).unwrap();
    }
    let d = start_with_env(
        &data,
        json!({ "appVersion": "9.8.7", "edition": "desktop" }),
        &[("NEKKO_FILE_VAULT", Some("1")), ("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))],
    );
    // Ending the Cloud session goes to a closed port: the wipe carries on without it.
    post(d.port, "settings:update", json!([{ "theme": "light" }]), Some(TOKEN)).await;

    // session:watches: what the transcript shows, never the prompt.
    let (_, views) = post(d.port, "session:watches", json!(["s_a"]), Some(TOKEN)).await;
    assert_eq!(
        views,
        json!([{ "id": "w1", "kind": "timer", "status": "active", "deadlineAt": 4102444800000_u64, "nextPollAt": 4102444800000_u64, "pending": false, "failures": 0 }])
    );

    let (_, info) = post(d.port, "app:info", json!([]), Some(TOKEN)).await;
    assert_eq!(info["version"], "9.8.7");
    assert_eq!(info["edition"], "desktop");
    // No bridge here: headless, `workspace:add` lists the saved folders.
    let (_, listed) = post(d.port, "workspace:add", json!([]), Some(TOKEN)).await;
    assert_eq!(listed, json!([]));
    let (status, _) = post(d.port, "updates:check", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200);

    let (status, next) = post(d.port, "data:wipe", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{next}");
    assert_eq!(next["theme"], json!("system"), "the defaults come back");
    assert!(!data.join("sessions/s_a.json").exists());
    assert!(!data.join("memory/m.md").exists() && data.join("memory").is_dir());
    assert!(!data.join("usage.jsonl").exists() && !data.join("replies.jsonl").exists());
    for gone in [
        "tokens.json",
        "tasks.json",
        "remote.json",
        "computers.json",
        "agent-watches.json",
        "backups",
        "logs/app.log.1",
        "plugins/com.example.notes",
    ] {
        assert!(!data.join(gone).exists(), "{gone} is deleted");
    }
    assert!(!data.join("cloud/state.json").exists(), "Nekko Cloud is forgotten");
    let secrets: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("cloud/secrets.json")).unwrap_or("{}".into())).unwrap();
    assert_eq!(secrets, json!({}), "the Cloud token and keys are gone");
    assert_eq!(std::fs::read(data.join("logs/app.log")).unwrap().len(), 0, "a live log is emptied in place");
    assert!(data.join("models/m.gguf").exists(), "downloads stay unless asked");
    assert!(data.join("runners/runners.json").exists(), "CI runners stay");
    let (status, _) = post(d.port, "data:wipe", json!([{ "models": true }]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert!(!data.join("models").exists(), "downloads go when asked");
    assert_eq!(std::fs::read_to_string(data.join("notes.txt")).unwrap(), "mine", "a file that is not ours stays");
    assert_eq!(
        std::fs::read_to_string(data.join("my-project/a.txt")).unwrap(),
        "mine",
        "a folder that is not ours stays"
    );
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(saved["theme"], json!("system"));
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn writes_other_agent_tools_mcp_entries_itself() {
    let root = std::env::temp_dir().join(format!("nekkod-integrations-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (data, home) = (root.join("data"), root.join("home"));
    for d in [".claude", ".codex", ".cursor"] {
        std::fs::create_dir_all(home.join(d)).unwrap();
    }
    // Someone else's entry, which a refresh must leave alone.
    let hand = json!({ "mcpServers": { "nekko-agent": { "command": "node", "args": ["dist/index.js", "mcp"] } } });
    std::fs::write(home.join(".cursor/mcp.json"), hand.to_string()).unwrap();
    let h = home.to_string_lossy().to_string();
    let d = start_with_env(&data, json!({}), &[("HOME", Some(&h)), ("USERPROFILE", Some(&h))]);

    let (_, tools) = post(d.port, "integrations:detect", json!([]), Some(TOKEN)).await;
    let ids: Vec<_> = tools
        .as_array()
        .unwrap()
        .iter()
        .map(|t| (t["id"].clone(), t["detected"].clone(), t["installed"].clone()))
        .collect();
    assert_eq!(
        ids,
        vec![
            (json!("claude"), json!(true), json!(false)),
            (json!("codex"), json!(true), json!(false)),
            (json!("cursor"), json!(true), json!(true)),
            (json!("windsurf"), json!(false), json!(false)),
        ]
    );

    // No target from the renderer and no desktop app: the portable `npx` form.
    let (status, res) = post(d.port, "integrations:install", json!(["claude"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{res}");
    assert_eq!(res["ok"], json!(true));
    let written: Value = serde_json::from_str(&std::fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(written["mcpServers"]["nekko-agent"], json!({ "command": "npx", "args": ["-y", "nekko-agent", "mcp"] }));
    // A target given is used as given.
    let (_, res) = post(
        d.port,
        "integrations:install",
        json!(["codex", { "url": "http://127.0.0.1:9", "token": "t9" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(res["ok"], json!(true));
    let toml = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    assert!(toml.contains("NEKKO_TOKEN = \"t9\"") && toml.contains("command = \"npx\""), "{toml}");
    let (_, snip) = post(d.port, "integrations:snippet", json!(["cursor", null]), Some(TOKEN)).await;
    assert!(snip["snippet"].as_str().unwrap().contains("npx"), "{snip}");

    // A rolled token re-points the entries this app wrote, not the hand-written one.
    let target = json!({ "url": "http://127.0.0.1:1440", "token": "tok-new" });
    let (_, done) = post(d.port, "integrations:refresh", json!([target]), Some(TOKEN)).await;
    assert_eq!(done, json!(["claude", "codex"]));
    assert!(std::fs::read_to_string(home.join(".claude.json")).unwrap().contains("tok-new"));
    assert!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().contains("tok-new"));
    let cursor: Value = serde_json::from_str(&std::fs::read_to_string(home.join(".cursor/mcp.json")).unwrap()).unwrap();
    assert_eq!(cursor, hand);
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread")]
async fn scoped_files_and_logs_for_remote_callers() {
    let data = std::env::temp_dir().join(format!("nekkod-scoped-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let project = data.join("project");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::write(project.join("src").join("main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(project.join(".env"), "TOKEN=abc").unwrap();
    std::fs::write(data.join("outside.txt"), "no").unwrap();
    let d = start_with(&data);
    let folder =
        json!([{ "workspaces": [{ "id": "w1", "name": "project", "path": project.to_string_lossy(), "addedAt": 1 }] }]);
    post(d.port, "settings:update", folder, Some(TOKEN)).await;
    let (_, chat) = post(d.port, "session:create", json!(["w1"]), Some(TOKEN)).await;
    let root = json!({ "sessionId": chat["id"] });

    let (status, listed) = post(d.port, "files:list", json!([root, ""]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{listed}");
    let names: Vec<_> = listed["entries"].as_array().unwrap().iter().map(|e| e["path"].clone()).collect();
    assert_eq!(names, [json!("src")]);
    assert_eq!(listed["hiddenSecrets"], 1);
    // The same folder by its id; a raw path or an unknown chat is refused.
    let (_, by_folder) = post(d.port, "files:list", json!([{ "workspaceId": "w1" }, "src"]), Some(TOKEN)).await;
    assert_eq!(by_folder["entries"][0]["path"], "src/main.rs");
    for bad in [json!(project.to_string_lossy()), json!({ "sessionId": "nope" }), json!({})] {
        let (status, body) = post(d.port, "files:list", json!([bad, ""]), Some(TOKEN)).await;
        assert_ne!(status, 200, "{body}");
    }
    let (status, body) = post(d.port, "files:read", json!([root, "../outside.txt"]), Some(TOKEN)).await;
    assert_ne!(status, 200);
    assert!(body.to_string().contains("outside-root"), "{body}");
    let (_, body) = post(d.port, "files:read", json!([root, ".env"]), Some(TOKEN)).await;
    assert!(body.to_string().contains("secret-file"), "{body}");

    let (_, read) = post(d.port, "files:read", json!([root, "src/main.rs", { "maxBytes": 4096 }]), Some(TOKEN)).await;
    assert_eq!((read["content"].clone(), read["language"].clone()), (json!("fn main() {}\n"), json!("rust")));
    let hash = read["hash"].clone();
    std::fs::write(project.join("src").join("main.rs"), "fn main() { desktop() }\n").unwrap();
    let (_, refused) =
        post(d.port, "files:write", json!([root, "src/main.rs", "phone", { "expectHash": hash }]), Some(TOKEN)).await;
    assert_eq!(refused["error"], "conflict");
    assert_eq!(std::fs::read_to_string(project.join("src").join("main.rs")).unwrap(), "fn main() { desktop() }\n");
    let (_, saved) = post(
        d.port,
        "files:write",
        json!([root, "src/main.rs", "phone", { "expectHash": refused["hash"] }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(saved["ok"], true, "{saved}");
    assert_eq!(std::fs::read_to_string(project.join("src").join("main.rs")).unwrap(), "phone");
    let (_, hits) = post(d.port, "files:search", json!([root, "MAIN", 10]), Some(TOKEN)).await;
    assert_eq!(hits["hits"][0]["path"], "src/main.rs");

    // The daemon writes its own log, and a read redacts it.
    let (_, logs) = post(d.port, "logs:list", json!([]), Some(TOKEN)).await;
    let ids: Vec<_> = logs.as_array().unwrap().iter().map(|l| l["id"].clone()).collect();
    assert_eq!(ids[..2], [json!("app"), json!("daemon")]);
    if cfg!(unix) {
        assert!(logs[1]["size"].as_u64().unwrap() > 0, "{logs}");
        let (_, tail) = post(d.port, "logs:read", json!(["daemon", { "tailBytes": 4096 }]), Some(TOKEN)).await;
        assert!(tail["text"].as_str().unwrap().contains("starting"), "{tail}");
    }
    std::fs::write(data.join("logs").join("app.log"), "boot\nAuthorization: Bearer abcdefghijkl\n").unwrap();
    let (_, found) = post(d.port, "logs:read", json!(["app", { "query": "authorization" }]), Some(TOKEN)).await;
    assert_eq!(found["matches"], json!([{ "line": 2, "text": "Authorization: Bearer [redacted]" }]));
    drop(d);
    let _ = std::fs::remove_dir_all(data);
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_chat_finders_text_without_pictures_or_tool_output() {
    let data = std::env::temp_dir().join(format!("nekkod-finder-text-{}", std::process::id()));
    let sessions = data.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let chat = json!({ "id": "s_find", "title": "Find", "updatedAt": 5, "messages": [
        { "id": "u", "role": "user", "content": "where is the cat", "images": ["data:image/png;base64,iVBORw0KGgo="], "createdAt": 1 },
        { "id": "a", "role": "assistant", "content": "on the mat", "reasoning": "thinking hard", "createdAt": 2,
          "toolCalls": [{ "id": "t", "name": "write_file", "input": { "path": "/x/cat.md", "content": "BODY" } }] },
        { "id": "r", "role": "tool", "content": "", "toolResult": { "output": "TOOL OUTPUT" }, "createdAt": 3 },
    ] });
    std::fs::write(sessions.join("s_find.json"), serde_json::to_vec(&chat).unwrap()).unwrap();
    let d = start_with(&data);

    let (status, got) =
        post(d.port, "sessions:finderText", json!([["s_find", "s_missing", "../escape"]]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    assert_eq!(got["s_missing"], Value::Null);
    assert_eq!(got["../escape"], Value::Null);
    let view = &got["s_find"];
    assert_eq!(view["title"], "Find");
    assert_eq!(view["messages"][0]["content"], "where is the cat");
    assert_eq!(view["messages"][1]["toolCalls"], json!([{ "name": "write_file", "input": { "path": "/x/cat.md" } }]));
    assert_eq!(view["messages"].as_array().unwrap().len(), 2);
    let text = view.to_string();
    for gone in ["data:image", "thinking hard", "BODY", "TOOL OUTPUT"] {
        assert!(!text.contains(gone), "{gone}");
    }
    let (_, none) = post(d.port, "sessions:finderText", json!([]), Some(TOKEN)).await;
    assert_eq!(none, json!({}));
    let _ = std::fs::remove_dir_all(&data);
}

/// A synthetic Grok-shaped export: one two-message chat. All content is invented.
fn grok_export(path: &std::path::Path) {
    grok_export_of(path, &["conv-1"]);
}

/// [`grok_export`] with one two-message chat per id given.
fn grok_export_of(path: &std::path::Path, ids: &[&str]) {
    use std::io::Write;
    let stamp =
        |seconds: u64| json!({ "$date": { "$numberLong": (1_790_000_000_000u64 + seconds * 1000).to_string() } });
    let conversations: Vec<Value> = ids
        .iter()
        .map(|id| {
            json!({
                "conversation": { "id": id, "title": format!("Chat {id}"),
                    "create_time": "2026-09-22T10:00:00.000000Z", "modify_time": "2026-09-22T10:05:00.000000Z" },
                "responses": [
                    { "response": { "_id": "r1", "sender": "human", "message": "What hydration?", "create_time": stamp(0) } },
                    { "response": { "_id": "r2", "sender": "ASSISTANT", "message": "About 70 percent.", "parent_response_id": "r1", "create_time": stamp(5) } },
                    { "response": { "_id": "r3", "sender": "ASSISTANT", "message": "A retry.", "parent_response_id": "r1", "create_time": stamp(2) } },
                ]
            })
        })
        .collect();
    let backend = json!({ "conversations": conversations, "projects": [], "tasks": [], "media_posts": [] });
    let mut w = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    w.start_file("ttl/30d/export_data/acct-1/prod-grok-backend.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    w.write_all(backend.to_string().as_bytes()).unwrap();
    w.start_file("../../escape.txt", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(b"x").unwrap();
    w.finish().unwrap();
}

/// #2259: `sessions:import` reads an export file the person picked, writes its chats as read-only
/// history that syncs like any chat, and answers with a receipt. The same file again writes nothing.
#[tokio::test(flavor = "multi_thread")]
async fn importing_a_grok_export_writes_its_chats_once_and_says_what_it_did() {
    let data = std::env::temp_dir().join(format!("nekkod-import-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("grok-export.zip");
    grok_export(&export);
    let d = start_with(&data);
    let call = json!([{ "provider": "grok", "path": export.to_string_lossy() }]);

    let (status, receipt) = post(d.port, "sessions:import", call.clone(), Some(TOKEN)).await;

    assert_eq!(status, 200, "{receipt}");
    assert_eq!(receipt["imported"], 1, "{receipt}");
    assert_eq!(receipt["duplicates"], 0);
    assert_eq!(receipt["rejectedEntries"], 1, "the entry pointing outside the archive");
    let batch = receipt["batchId"].as_str().unwrap().to_string();
    assert!(!batch.is_empty());
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let chats = list.as_array().unwrap();
    assert_eq!(chats.len(), 1, "{list}");
    assert_eq!(chats[0]["title"], "Chat conv-1");
    assert!(chats[0].get("syncOff").is_none(), "synced like any chat (Q7)");
    assert_eq!(chats[0]["updatedAt"], 1_790_071_500_000u64, "the export's time, not now");
    let source = &chats[0]["imported"];
    assert_eq!(
        (&source["provider"], &source["account"], &source["externalId"], &source["format"], &source["batchId"]),
        (&json!("grok"), &json!("acct-1"), &json!("conv-1"), &json!("grok-export-2026-11"), &json!(batch))
    );
    let (_, chat) = post(d.port, "session:get", json!([chats[0]["id"]]), Some(TOKEN)).await;
    assert_eq!(chat["messages"][1]["content"], "About 70 percent.");
    assert_eq!(chat["messages"][1]["role"], "assistant");

    let (_, again) = post(d.port, "sessions:import", call, Some(TOKEN)).await;
    assert_eq!((&again["imported"], &again["duplicates"]), (&json!(0), &json!(1)), "{again}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(list.as_array().unwrap().len(), 1);

    // Undo takes the batch back out; a second undo finds nothing, and the file can be imported again.
    let (status, undone) = post(d.port, "sessions:undoImport", json!([batch]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{undone}");
    assert_eq!((&undone["removed"], &undone["kept"]), (&json!(1), &json!(0)));
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(list.as_array().unwrap().is_empty(), "{list}");
    let (_, undone) = post(d.port, "sessions:undoImport", json!([batch]), Some(TOKEN)).await;
    assert_eq!((&undone["removed"], &undone["kept"]), (&json!(0), &json!(0)));
    let (_, back) =
        post(d.port, "sessions:import", json!([{ "provider": "grok", "path": export.to_string_lossy() }]), Some(TOKEN))
            .await;
    assert_eq!(back["imported"], 1, "{back}");

    let unknown = json!([{ "provider": "nope", "path": export.to_string_lossy() }]);
    let (status, refused) = post(d.port, "sessions:import", unknown, Some(TOKEN)).await;
    assert_eq!(status, 400, "{refused}");
    let missing = json!([{ "provider": "grok", "path": data.join("gone.zip").to_string_lossy() }]);
    let (status, _) = post(d.port, "sessions:import", missing, Some(TOKEN)).await;
    assert_eq!(status, 400);
    let (status, _) =
        post(d.port, "sessions:import", json!([{ "provider": "grok", "path": export.to_string_lossy() }]), None).await;
    assert_eq!(status, 401, "never without the token");
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: `sessions:previewImport` says what an export holds and writes nothing; `sessions:import`
/// with `only` then brings in just the chats the person picked, and counts only those.
#[tokio::test(flavor = "multi_thread")]
async fn an_export_is_previewed_without_writing_and_only_the_picked_chats_come_in() {
    let data = std::env::temp_dir().join(format!("nekkod-import-preview-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("grok-export.zip");
    grok_export_of(&export, &["conv-1", "conv-2", "conv-3"]);
    let d = start_with(&data);
    let file = json!({ "provider": "grok", "path": export.to_string_lossy() });

    let (status, preview) = post(d.port, "sessions:previewImport", json!([file]), Some(TOKEN)).await;

    assert_eq!(status, 200, "{preview}");
    assert_eq!((&preview["provider"], &preview["account"]), (&json!("grok"), &json!("acct-1")));
    assert_eq!(preview["rejectedEntries"], 1);
    let chats = preview["chats"].as_array().unwrap();
    assert_eq!(chats.len(), 3);
    assert_eq!(
        chats[0],
        json!({ "externalId": "conv-1", "title": "Chat conv-1", "createdAt": 1_790_071_200_000u64,
            "updatedAt": 1_790_071_500_000u64, "messages": 2, "alreadyImported": false })
    );
    assert!(preview.to_string().find("About 70 percent").is_none(), "a preview carries no message text");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(list.as_array().unwrap().is_empty(), "a preview writes nothing");

    let picked = json!([{ "provider": "grok", "path": export.to_string_lossy(), "only": ["conv-2"] }]);
    let (status, receipt) = post(d.port, "sessions:import", picked, Some(TOKEN)).await;

    assert_eq!(status, 200, "{receipt}");
    assert_eq!((&receipt["imported"], &receipt["offBranchMessages"]), (&json!(1), &json!(1)), "{receipt}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let titles: Vec<&str> = list.as_array().unwrap().iter().map(|c| c["title"].as_str().unwrap()).collect();
    assert_eq!(titles, ["Chat conv-2"]);
    let (_, again) = post(d.port, "sessions:previewImport", json!([file]), Some(TOKEN)).await;
    let already: Vec<bool> =
        again["chats"].as_array().unwrap().iter().map(|c| c["alreadyImported"].as_bool().unwrap()).collect();
    assert_eq!(already, [false, true, false]);

    let none = json!([{ "provider": "grok", "path": export.to_string_lossy(), "only": [] }]);
    let (_, nothing) = post(d.port, "sessions:import", none, Some(TOKEN)).await;
    assert_eq!((&nothing["imported"], &nothing["duplicates"]), (&json!(0), &json!(0)), "an empty pick imports nothing");
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: the daemon tells a Claude export from a Grok one by what the file holds, so the person
/// only picks a file. Claude's chats come from the `conversations` zip of its export.
#[tokio::test(flavor = "multi_thread")]
async fn a_claude_export_is_recognised_previewed_and_imported_without_naming_the_provider() {
    use std::io::Write;
    let data = std::env::temp_dir().join(format!("nekkod-import-claude-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("conversations-000.zip");
    let message = |id: &str, sender: &str, text: &str, parent: &str, second: u32| {
        json!({ "uuid": id, "sender": sender, "text": text, "parent_message_uuid": parent,
            "created_at": format!("2026-09-22T10:00:{second:02}.000000Z"), "content": [], "attachments": [], "files": [] })
    };
    let mut asked = message("m1", "human", "What hydration?", "00000000-0000-4000-8000-000000000000", 0);
    asked["attachments"] =
        json!([{ "file_name": "recipe.txt", "file_type": "txt", "extracted_content": "500 g flour" }]);
    let chats = json!([{
        "uuid": "conv-c1", "name": "Bread hydration", "account": { "uuid": "acct-c" },
        "created_at": "2026-09-22T10:00:00.000000Z", "updated_at": "2026-09-22T10:05:00.000000Z",
        "chat_messages": [
            asked,
            message("m2", "assistant", "", "m1", 3),
            message("m3", "assistant", "About 70 percent.", "m2", 5),
        ]
    }]);
    let mut w = zip::ZipWriter::new(std::fs::File::create(&export).unwrap());
    w.start_file("conversations.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(chats.to_string().as_bytes()).unwrap();
    w.finish().unwrap();
    let d = start_with(&data);
    let file = json!([{ "path": export.to_string_lossy() }]);

    let (status, preview) = post(d.port, "sessions:previewImport", file.clone(), Some(TOKEN)).await;

    assert_eq!(status, 200, "{preview}");
    assert_eq!((&preview["provider"], &preview["account"]), (&json!("claude"), &json!("acct-c")));
    assert_eq!(preview["chats"][0]["messages"], 2, "{preview}");

    let (status, receipt) = post(d.port, "sessions:import", file, Some(TOKEN)).await;

    assert_eq!(status, 200, "{receipt}");
    assert_eq!(
        (&receipt["provider"], &receipt["imported"], &receipt["noTextMessages"]),
        (&json!("claude"), &json!(1), &json!(1)),
        "{receipt}"
    );
    assert_eq!((&receipt["attachmentTexts"], &receipt["missingAttachments"]), (&json!(1), &json!(0)), "{receipt}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let source = &list[0]["imported"];
    assert_eq!(
        (&source["provider"], &source["account"], &source["externalId"], &source["format"]),
        (&json!("claude"), &json!("acct-c"), &json!("conv-c1"), &json!("claude-export-2026-11"))
    );
    let (_, saved) = post(d.port, "session:get", json!([list[0]["id"]]), Some(TOKEN)).await;
    assert_eq!(
        (&saved["messages"][0]["content"], &saved["messages"][0]["attachments"]),
        (&json!("What hydration?"), &json!([{ "name": "recipe.txt", "text": "500 g flour" }])),
        "{saved}"
    );
    assert!(list[0].get("syncOff").is_none(), "synced like any chat (Q7)");

    // A zip that is neither is refused, and so is a Claude file called a Grok one.
    let other = data.join("other.zip");
    let mut w = zip::ZipWriter::new(std::fs::File::create(&other).unwrap());
    w.start_file("users.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(b"[]").unwrap();
    w.finish().unwrap();
    let (status, refused) =
        post(d.port, "sessions:previewImport", json!([{ "path": other.to_string_lossy() }]), Some(TOKEN)).await;
    assert_eq!(status, 400, "{refused}");
    assert!(refused.to_string().contains("not an export"), "{refused}");
    let wrong = json!([{ "provider": "grok", "path": export.to_string_lossy() }]);
    let (status, _) = post(d.port, "sessions:previewImport", wrong, Some(TOKEN)).await;
    assert_eq!(status, 400);
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: a ChatGPT export is recognised by what it holds, its chats come from every numbered
/// chats file, and they are filed under the account `user.json` names (Q8). The email is shown in
/// the preview to confirm the account, never written into a chat.
#[tokio::test(flavor = "multi_thread")]
async fn a_chatgpt_export_is_recognised_previewed_and_imported_without_naming_the_provider() {
    use std::io::Write;
    let data = std::env::temp_dir().join(format!("nekkod-import-chatgpt-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("chatgpt-export.zip");
    let node = |id: &str, parent: &str, role: &str, kind: &str, text: &str, second: f64| {
        json!({ "id": id, "parent": parent, "message": { "id": id, "author": { "role": role },
            "content": { "content_type": kind, "parts": [text] }, "create_time": 1_790_071_200.0 + second, "metadata": {} } })
    };
    let chat = |id: &str, title: &str| {
        json!({ "id": id, "title": title, "create_time": 1_790_071_200.0, "update_time": 1_790_071_500.0,
            "current_node": "a", "mapping": {
                "root": { "id": "root", "message": null, "parent": null },
                "u": node("u", "root", "user", "text", "What hydration?", 0.0),
                "t": node("t", "u", "assistant", "thoughts", "", 2.0),
                "a": node("a", "t", "assistant", "text", "About 70 percent.", 5.0),
            } })
    };
    let mut w = zip::ZipWriter::new(std::fs::File::create(&export).unwrap());
    for (name, chats) in [
        ("conversations-000.json", json!([chat("conv-g1", "Bread")])),
        ("conversations-001.json", json!([chat("conv-g2", "Rye")])),
    ] {
        w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(chats.to_string().as_bytes()).unwrap();
    }
    w.start_file("user.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(b"{\"id\": \"user-1\", \"email\": \"kai@example.com\", \"birth_date\": \"2001-02-03\"}").unwrap();
    w.finish().unwrap();
    let d = start_with(&data);
    let file = json!([{ "path": export.to_string_lossy() }]);

    let (status, preview) = post(d.port, "sessions:previewImport", file.clone(), Some(TOKEN)).await;

    assert_eq!(status, 200, "{preview}");
    assert_eq!(
        (&preview["provider"], &preview["account"], &preview["accountEmail"], &preview["accountAsk"]),
        (&json!("chatgpt"), &json!("user-1"), &json!("kai@example.com"), &json!(false))
    );
    assert!(!preview.to_string().contains("2001"), "{preview}");
    assert_eq!(preview["chats"].as_array().unwrap().len(), 2, "{preview}");
    assert_eq!(preview["chats"][0]["messages"], 2, "{preview}");

    let (status, receipt) = post(d.port, "sessions:import", file.clone(), Some(TOKEN)).await;

    assert_eq!(status, 200, "{receipt}");
    assert_eq!(
        (&receipt["provider"], &receipt["imported"], &receipt["noTextMessages"]),
        (&json!("chatgpt"), &json!(2), &json!(2)),
        "{receipt}"
    );
    assert!(!receipt.to_string().contains("kai@example.com"), "{receipt}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let source = &list[0]["imported"];
    assert_eq!((&source["provider"], &source["format"]), (&json!("chatgpt"), &json!("chatgpt-export-2026-11")));
    assert_eq!(source["account"], "user-1", "{source}");
    assert!(list[0].get("syncOff").is_none(), "synced like any chat (Q7)");
    let (_, saved) = post(d.port, "session:get", json!([list[0]["id"]]), Some(TOKEN)).await;
    assert!(!saved.to_string().contains("kai@example.com"), "the email is never written into a chat");

    let (_, again) = post(d.port, "sessions:import", file, Some(TOKEN)).await;
    assert_eq!((&again["imported"], &again["duplicates"]), (&json!(0), &json!(2)), "{again}");

    // An export that names no account, with no ChatGPT account connected here: the preview asks,
    // and the import needs the answer.
    let unnamed = data.join("chatgpt-unnamed.zip");
    let mut w = zip::ZipWriter::new(std::fs::File::create(&unnamed).unwrap());
    w.start_file("conversations-000.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(json!([chat("conv-g3", "Spelt")]).to_string().as_bytes()).unwrap();
    w.finish().unwrap();
    let path = unnamed.to_string_lossy().to_string();

    let (_, preview) = post(d.port, "sessions:previewImport", json!([{ "path": path }]), Some(TOKEN)).await;
    let (status, refused) = post(d.port, "sessions:import", json!([{ "path": path }]), Some(TOKEN)).await;
    let (_, named) = post(d.port, "sessions:import", json!([{ "path": path, "account": " Work " }]), Some(TOKEN)).await;

    assert_eq!(
        (&preview["account"], &preview["accountAsk"], &preview["connectedAccounts"]),
        (&Value::Null, &json!(true), &json!([]))
    );
    assert_eq!(status, 400, "{refused}");
    assert!(refused.to_string().contains("Which account is this export from?"), "{refused}");
    assert_eq!(named["imported"], 1, "{named}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let spelt = list.as_array().unwrap().iter().find(|c| c["title"] == "Spelt").unwrap();
    assert_eq!(spelt["imported"]["account"], "Work");
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: saved memory in a Claude export is a proposal. A preview shows each entry so it can be
/// read; nothing becomes a memory note until it is picked, and undo takes the batch back out.
#[tokio::test(flavor = "multi_thread")]
async fn saved_memory_from_a_claude_export_is_only_written_for_the_entries_picked() {
    use std::io::Write;
    let data = std::env::temp_dir().join(format!("nekkod-import-memory-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("memories-000.zip");
    let doc = json!({
        "account_uuid": "acct-c",
        "conversations_memory": "The user bakes sourdough.",
        "memory_files": [
            { "path": "/memories/cooking/bread.md", "content": "Prefers 70 percent hydration.", "updated_at": "2026-09-22T10:00:00.000000+00:00" },
            { "path": "/memories/evil.md", "content": "x" }
        ],
        "project_memories": {}
    });
    let mut w = zip::ZipWriter::new(std::fs::File::create(&export).unwrap());
    w.start_file("memories/acct-c.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(doc.to_string().as_bytes()).unwrap();
    w.finish().unwrap();
    let d = start_with(&data);
    let path = export.to_string_lossy().to_string();
    let notes = |d: &Daemon| post(d.port, "memory:list", json!(["global"]), Some(TOKEN));

    let (status, preview) = post(d.port, "sessions:previewImport", json!([{ "path": path }]), Some(TOKEN)).await;

    assert_eq!(status, 200, "{preview}");
    assert_eq!((&preview["provider"], preview["chats"].as_array().unwrap().len()), (&json!("claude"), 0));
    let entries = preview["memories"].as_array().unwrap();
    assert_eq!(entries.len(), 3);
    assert_eq!(
        entries[1],
        json!({ "externalId": "file:/memories/cooking/bread.md", "title": "cooking/bread",
            "body": "Prefers 70 percent hydration.", "updatedAt": 1_790_071_200_000u64, "alreadyImported": false })
    );
    assert!(notes(&d).await.1.as_array().unwrap().is_empty(), "a preview writes no memory");

    // No pick, no memory: importing the file without naming entries activates nothing.
    let (_, none) = post(d.port, "sessions:import", json!([{ "path": path }]), Some(TOKEN)).await;
    assert_eq!(none["memoriesImported"], 0, "{none}");
    assert!(notes(&d).await.1.as_array().unwrap().is_empty());

    let picked = json!([{ "path": path, "memories": ["file:/memories/cooking/bread.md"] }]);
    let (status, receipt) = post(d.port, "sessions:import", picked.clone(), Some(TOKEN)).await;

    assert_eq!(status, 200, "{receipt}");
    assert_eq!(
        (&receipt["memoriesImported"], &receipt["memoryDuplicates"], &receipt["imported"]),
        (&json!(1), &json!(0), &json!(0))
    );
    let (_, list) = notes(&d).await;
    let list = list.as_array().unwrap().clone();
    assert_eq!(list.len(), 1, "{list:?}");
    assert_eq!(
        (&list[0]["title"], &list[0]["body"]),
        (&json!("cooking/bread"), &json!("Prefers 70 percent hydration."))
    );
    let batch = receipt["batchId"].as_str().unwrap().to_string();
    assert_eq!(list[0]["tags"], json!(["imported", "from-claude", format!("import-{batch}")]));
    let (_, again) = post(d.port, "sessions:import", picked, Some(TOKEN)).await;
    assert_eq!((&again["memoriesImported"], &again["memoryDuplicates"]), (&json!(0), &json!(1)));
    let (_, preview) = post(d.port, "sessions:previewImport", json!([{ "path": path }]), Some(TOKEN)).await;
    assert_eq!(preview["memories"][1]["alreadyImported"], true);

    let (_, undone) = post(d.port, "sessions:undoImport", json!([batch]), Some(TOKEN)).await;
    assert_eq!((&undone["memoriesRemoved"], &undone["memoriesKept"]), (&json!(1), &json!(0)), "{undone}");
    assert!(notes(&d).await.1.as_array().unwrap().is_empty());

    // An import the daemon stopped while moving it in loses its memory notes too at the next start.
    let picked = json!([{ "path": path, "memories": ["file:/memories/cooking/bread.md"] }]);
    let (_, receipt) = post(d.port, "sessions:import", picked, Some(TOKEN)).await;
    assert_eq!(receipt["memoriesImported"], 1, "{receipt}");
    let batch = receipt["batchId"].as_str().unwrap().to_string();
    drop(d);
    let folder = data.join("import-staging").join(&batch);
    std::fs::create_dir_all(folder.join("chats")).unwrap();
    let at = u64::from_str_radix(batch.strip_prefix("b_").unwrap().split('_').next().unwrap(), 16).unwrap();
    let state = json!({ "state": "applying", "provider": "claude", "importedAt": at, "request": { "path": path } });
    std::fs::write(folder.join("state.json"), state.to_string()).unwrap();

    let d = start_with(&data);

    assert!(notes(&d).await.1.as_array().unwrap().is_empty(), "rolled back with its chats");
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259 failure points: the import channels answer every odd request quickly and plainly, never
/// hang on a path that is not a file, never write twice under load, and say so when the disk
/// refuses a write.
#[tokio::test(flavor = "multi_thread")]
async fn the_import_channels_hold_up_under_odd_paths_requests_and_load() {
    let data = std::env::temp_dir().join(format!("nekkod-import-hostile-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("grok-export.zip");
    grok_export_of(&export, &["conv-1", "conv-2", "conv-3", "conv-4", "conv-5", "conv-6"]);
    #[cfg(unix)]
    let fifo = data.join("pipe");
    #[cfg(unix)]
    assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
    let d = start_with(&data);
    let within = |call: std::pin::Pin<Box<dyn std::future::Future<Output = (u16, Value)> + Send>>| async move {
        tokio::time::timeout(std::time::Duration::from_secs(5), call).await.expect("an answer within five seconds")
    };

    // Paths that are not a file to read: refused at once, a pipe with no writer included.
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut odd =
        vec![data.to_string_lossy().to_string(), "/dev/zero".into(), "relative/path.zip".into(), String::new()];
    #[cfg(unix)]
    odd.push(fifo.to_string_lossy().to_string());
    for path in odd {
        for channel in ["sessions:previewImport", "sessions:import"] {
            let (status, body) = within(Box::pin(post(d.port, channel, json!([{ "path": path }]), Some(TOKEN)))).await;
            assert_eq!(status, 400, "{channel} {path}: {body}");
        }
    }
    // Requests that are not the shape asked for.
    for args in [json!([]), json!([null]), json!(["a string"]), json!([{ "path": 7 }]), json!([{ "path": ["x"] }])] {
        let (status, body) = within(Box::pin(post(d.port, "sessions:import", args.clone(), Some(TOKEN)))).await;
        assert_eq!(status, 400, "{args}: {body}");
    }
    let path = export.to_string_lossy().to_string();
    let odd_pick = json!([{ "path": path, "only": "conv-1" }]);
    let (status, body) = post(d.port, "sessions:import", odd_pick, Some(TOKEN)).await;
    assert_eq!(status, 400, "a pick that is not a list is refused, never read as every chat: {body}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(list.as_array().unwrap().is_empty(), "{list}");
    let odd_memories = json!([{ "path": path, "memories": { "a": 1 } }]);
    let (status, body) = post(d.port, "sessions:import", odd_memories, Some(TOKEN)).await;
    assert_eq!(
        (status, &body["imported"], &body["memoriesImported"]),
        (200, &json!(6), &json!(0)),
        "memories not in a list: none: {body}"
    );
    let first_batch = body["batchId"].as_str().unwrap().to_string();

    // Undo ids that are not a batch remove nothing.
    for batch in [
        json!(null),
        json!(""),
        json!("../../x"),
        json!("b_zz"),
        json!("b_ffffffffffffffffffff"),
        json!(12),
        json!("import-b_1"),
    ] {
        let (status, undone) = post(d.port, "sessions:undoImport", json!([batch]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{batch}: {undone}");
        assert_eq!((&undone["removed"], &undone["memoriesRemoved"]), (&json!(0), &json!(0)), "{batch}");
    }
    let (_, undone) = post(d.port, "sessions:undoImport", json!([first_batch]), Some(TOKEN)).await;
    assert_eq!(undone["removed"], 6);

    // Eight imports of one file at the same moment write each chat once between them.
    let calls: Vec<_> = (0..8)
        .map(|_| {
            let (port, path) = (d.port, path.clone());
            tokio::spawn(async move { post(port, "sessions:import", json!([{ "path": path }]), Some(TOKEN)).await.1 })
        })
        .collect();
    let (mut imported, mut duplicates) = (0, 0);
    for call in calls {
        let receipt = call.await.unwrap();
        imported += receipt["imported"].as_u64().unwrap();
        duplicates += receipt["duplicates"].as_u64().unwrap();
    }
    assert_eq!((imported, duplicates), (6, 42));
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(list.as_array().unwrap().len(), 6);

    // A disk that refuses the write: the import fails as one, nothing of it is listed or left staged.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let other = data.join("other.zip");
        grok_export_of(&other, &["conv-7", "conv-8"]);
        let sessions = data.join("sessions");
        std::fs::set_permissions(&sessions, std::fs::Permissions::from_mode(0o555)).unwrap();
        let (status, receipt) =
            post(d.port, "sessions:import", json!([{ "path": other.to_string_lossy() }]), Some(TOKEN)).await;
        std::fs::set_permissions(&sessions, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(status, 400, "{receipt}");
        assert!(receipt.to_string().contains("could not save the chat"), "{receipt}");
        let staged: Vec<_> = std::fs::read_dir(data.join("import-staging")).unwrap().filter_map(|e| e.ok()).collect();
        assert!(staged.is_empty(), "{staged:?}");
        let leftovers: Vec<_> =
            std::fs::read_dir(&sessions).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
        assert_eq!(leftovers.iter().filter(|n| n.to_string_lossy().ends_with(".json")).count(), 6, "{leftovers:?}");
    }
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: what was imported can be listed and undone later, after the receipt is gone and the app
/// has restarted: the list comes from the chats and notes themselves, not from anything remembered.
#[tokio::test(flavor = "multi_thread")]
async fn earlier_imports_are_listed_from_what_is_on_disk_and_can_be_undone_after_a_restart() {
    use std::io::Write;
    let data = std::env::temp_dir().join(format!("nekkod-import-batches-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let grok = data.join("grok.zip");
    grok_export_of(&grok, &["conv-1", "conv-2"]);
    let memories = data.join("memories-000.zip");
    let doc = json!({ "account_uuid": "acct-c", "conversations_memory": "Bakes bread.", "memory_files": [], "project_memories": {} });
    let mut w = zip::ZipWriter::new(std::fs::File::create(&memories).unwrap());
    w.start_file("memories/acct-c.json", zip::write::SimpleFileOptions::default()).unwrap();
    w.write_all(doc.to_string().as_bytes()).unwrap();
    w.finish().unwrap();

    let d = start_with(&data);
    let (_, none) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;
    assert_eq!(none, json!([]));
    let (_, first) = post(d.port, "sessions:import", json!([{ "path": grok.to_string_lossy() }]), Some(TOKEN)).await;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let pick = json!([{ "path": memories.to_string_lossy(), "memories": ["conversations"] }]);
    let (_, second) = post(d.port, "sessions:import", pick, Some(TOKEN)).await;
    drop(d);

    let d = start_with(&data);
    let (status, batches) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;

    assert_eq!(status, 200, "{batches}");
    let batches = batches.as_array().unwrap().clone();
    assert_eq!(batches.len(), 2, "{batches:?}");
    assert_eq!(
        (&batches[0]["batchId"], &batches[0]["provider"], &batches[0]["chats"], &batches[0]["memories"]),
        (&second["batchId"], &json!("claude"), &json!(0), &json!(1)),
        "newest first"
    );
    assert_eq!(
        (&batches[1]["batchId"], &batches[1]["provider"], &batches[1]["chats"], &batches[1]["memories"]),
        (&first["batchId"], &json!("grok"), &json!(2), &json!(0))
    );
    assert!(batches[1]["importedAt"].as_u64().unwrap() > 1_700_000_000_000);

    let (_, undone) = post(d.port, "sessions:undoImport", json!([first["batchId"]]), Some(TOKEN)).await;
    assert_eq!(undone["removed"], 2);
    let (_, left) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;
    assert_eq!(left.as_array().unwrap().len(), 1);
    assert_eq!(left[0]["batchId"], second["batchId"]);
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259 (Q6, staged with rollback and retry): an import is staged beside the chats and moved in
/// once whole. One the daemon stopped in the middle of is rolled back when it starts, listed as
/// interrupted with the request it ran, and can be retried with that request; undoing it clears it.
#[tokio::test(flavor = "multi_thread")]
async fn an_import_cut_short_by_a_stop_is_rolled_back_at_start_and_can_be_retried() {
    let data = std::env::temp_dir().join(format!("nekkod-import-staged-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let export = data.join("grok-export.zip");
    grok_export_of(&export, &["conv-1", "conv-2"]);
    let request = json!({ "provider": "grok", "path": export.to_string_lossy() });

    let d = start_with(&data);
    let (_, receipt) = post(d.port, "sessions:import", json!([request]), Some(TOKEN)).await;
    assert_eq!(receipt["imported"], 2, "{receipt}");
    let batch = receipt["batchId"].as_str().unwrap().to_string();
    let staging = data.join("import-staging");
    assert!(!staging.join(&batch).exists(), "nothing left staged after an import");
    drop(d);

    // A finished import whose folder could not be removed left it behind with no state: the next
    // start removes the folder and keeps the chats.
    std::fs::create_dir_all(staging.join(&batch).join("chats")).unwrap();
    let d = start_with(&data);
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let (_, batches) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;
    assert_eq!(list.as_array().unwrap().len(), 2, "a finished import is never rolled back: {list}");
    assert!(batches.as_array().unwrap().iter().all(|b| b.get("interrupted").is_none()), "{batches}");
    assert!(!staging.join(&batch).exists());
    drop(d);

    // As if the daemon stopped while moving that batch in: its chats are here, its folder says so.
    std::fs::create_dir_all(staging.join(&batch).join("chats")).unwrap();
    let state = |s: &str, at: u64| json!({ "state": s, "provider": "grok", "importedAt": at, "request": request });
    std::fs::write(staging.join(&batch).join("state.json"), state("applying", 1_795_000_000_000).to_string()).unwrap();
    // And one it stopped while still reading: a staged chat that never reached the list.
    std::fs::create_dir_all(staging.join("b_1").join("chats")).unwrap();
    std::fs::write(staging.join("b_1").join("chats").join("s_x.json"), "{}").unwrap();
    std::fs::write(staging.join("b_1").join("state.json"), state("staging", 1).to_string()).unwrap();

    let d = start_with(&data);
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    let (status, batches) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;

    assert!(list.as_array().unwrap().is_empty(), "the cut-short batch is rolled back: {list}");
    assert_eq!(status, 200, "{batches}");
    let interrupted: Vec<_> = batches
        .as_array()
        .unwrap()
        .iter()
        .map(|b| (b["batchId"].clone(), b["interrupted"].clone(), b["chats"].clone()))
        .collect();
    assert_eq!(interrupted, vec![(json!(batch), json!(true), json!(0)), (json!("b_1"), json!(true), json!(0))]);
    assert_eq!(batches[0]["request"], request, "Retry runs the same request");
    assert!(!staging.join("b_1").join("chats").exists(), "staged chats are gone");

    let (_, retried) = post(d.port, "sessions:import", json!([batches[0]["request"]]), Some(TOKEN)).await;
    assert_eq!(retried["imported"], 2, "{retried}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(list.as_array().unwrap().len(), 2);

    for gone in [&batch, "b_1"] {
        let (status, undone) = post(d.port, "sessions:undoImport", json!([gone]), Some(TOKEN)).await;
        assert_eq!((status, &undone["removed"]), (200, &json!(0)), "{undone}");
    }
    let (_, left) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;
    assert_eq!(left.as_array().unwrap().len(), 1, "{left}");
    assert_eq!(left[0]["batchId"], retried["batchId"]);
    let (_, _) = post(d.port, "sessions:undoImport", json!(["../sessions"]), Some(TOKEN)).await;
    assert!(data.join("sessions").exists(), "an undo never reaches outside its staging folder");
    let _ = std::fs::remove_dir_all(&data);
}

/// #2259: an export whose chats file is cut off part-way imports nothing at all, however many
/// whole chats came before the cut: a failed import leaves no partial batch behind.
#[tokio::test(flavor = "multi_thread")]
async fn a_chats_file_cut_off_part_way_leaves_nothing_imported() {
    let data = std::env::temp_dir().join(format!("nekkod-import-cut-{}", std::process::id()));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let whole = data.join("whole.zip");
    grok_export_of(&whole, &["conv-1", "conv-2", "conv-3"]);
    let mut zip = zip::ZipArchive::new(std::fs::File::open(&whole).unwrap()).unwrap();
    let mut backend = String::new();
    std::io::Read::read_to_string(&mut zip.by_index(0).unwrap(), &mut backend).unwrap();
    // Two whole chats, then the file ends in the middle of the third.
    let cut = &backend[..backend.find("conv-3").unwrap() + 3];
    let export = data.join("grok-cut.zip");
    let mut w = zip::ZipWriter::new(std::fs::File::create(&export).unwrap());
    w.start_file("ttl/30d/export_data/acct-1/prod-grok-backend.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    std::io::Write::write_all(&mut w, cut.as_bytes()).unwrap();
    w.finish().unwrap();
    let d = start_with(&data);
    let file = json!([{ "path": export.to_string_lossy() }]);

    let (preview_status, preview) = post(d.port, "sessions:previewImport", file.clone(), Some(TOKEN)).await;
    let (status, refused) = post(d.port, "sessions:import", file, Some(TOKEN)).await;

    assert_eq!(preview_status, 400, "{preview}");
    assert_eq!(status, 400, "{refused}");
    assert!(refused.to_string().contains("could not be read"), "{refused}");
    let (_, list) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert!(list.as_array().unwrap().is_empty(), "nothing from before the cut is kept: {list}");
    let (_, batches) = post(d.port, "sessions:importBatches", json!([]), Some(TOKEN)).await;
    assert_eq!(batches, json!([]));
    let _ = std::fs::remove_dir_all(&data);
}

/// Profiles, slice 4: a paired phone names the profile its list shows when it makes a chat,
/// `session:create [workspaceId, { profileId }]`. One that is not a profile is the active one.
#[tokio::test(flavor = "multi_thread")]
async fn session_create_makes_the_chat_in_the_profile_it_names() {
    let data = std::env::temp_dir().join(format!("nekkod-create-in-profile-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let settings = json!({
        "experimental": { "profiles": true },
        "profiles": [
            { "id": "p_personal", "name": "Personal", "color": 0, "icon": { "kind": "cat", "id": "tabby" }, "createdAt": 0 },
            { "id": "p_work", "name": "Work", "color": "#3366ff", "icon": { "kind": "cat", "id": "tux" }, "createdAt": 1 },
        ],
        "activeProfileId": "p_personal",
    });
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let d = start_with(&data);

    let (_, work) = post(d.port, "session:create", json!([null, { "profileId": "p_work" }]), Some(TOKEN)).await;
    assert_eq!(work["profileId"], "p_work", "{work}");
    let (_, active) = post(d.port, "session:create", json!([]), Some(TOKEN)).await;
    assert_eq!(active["profileId"], "p_personal", "{active}");
    let (_, gone) = post(d.port, "session:create", json!([null, { "profileId": "p_gone" }]), Some(TOKEN)).await;
    assert_eq!(gone["profileId"], "p_personal", "a profile that is not one is the active one: {gone}");
    let (_, stored) = post(d.port, "session:get", json!([work["id"]]), Some(TOKEN)).await;
    assert_eq!(stored["profileId"], "p_work", "written with the chat");
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn composer_draft_http_auth_cas_and_sweep() {
    let d = start();
    let (_, created) = post(d.port, "session:create", json!([]), Some(TOKEN)).await;
    let id = created["id"].as_str().unwrap();
    let get = "session:getComposerDraft";
    let set = "session:setComposerDraft";
    assert_eq!(post(d.port, get, json!([id]), None).await.0, 401);
    assert_eq!(post(d.port, set, json!([id, "", null]), None).await.0, 401);
    assert_eq!(post(d.port, get, json!([id]), Some(TOKEN)).await, (200, json!({ "revision": "", "draft": null })));
    assert_eq!(post(d.port, set, json!([id, ""]), Some(TOKEN)).await.0, 400);
    let draft = json!({ "text": "unsent secret", "images": ["data:image/png;base64,AAAA"], "videos": [] });
    let (status, ack) = post(d.port, set, json!([id, "", draft]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{ack}");
    let revision = ack["revision"].as_str().unwrap();
    assert!(!revision.is_empty());
    assert_eq!(ack, json!({ "revision": revision }));
    let response = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{}/api/{get}", d.port))
        .bearer_auth(TOKEN)
        .json(&json!({ "args": [id] }))
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert_eq!(response.json::<Value>().await.unwrap(), json!({ "revision": revision, "draft": draft }));
    let (status, stale) = post(d.port, set, json!([id, "", null]), Some(TOKEN)).await;
    assert_eq!(status, 400);
    assert!(stale["error"].as_str().unwrap().starts_with("composer-draft-conflict:"));
    let (_, summaries) = post(d.port, "sessions:summaries", json!([]), Some(TOKEN)).await;
    assert_eq!(summaries[0]["hasComposerDraft"], true);
    assert!(!summaries.to_string().contains("unsent secret"));
    let (_, session) = post(d.port, "session:get", json!([id]), Some(TOKEN)).await;
    assert_eq!(session, created);
    let sweep = json!([id, { "onlyIfNoComposerDraft": true }]);
    let (status, protected) = post(d.port, "session:delete", sweep.clone(), Some(TOKEN)).await;
    assert_eq!(status, 400);
    assert!(protected["error"].as_str().unwrap().starts_with("composer-draft-present:"));
    assert_eq!(post(d.port, set, json!([id, revision, null]), Some(TOKEN)).await.0, 200);
    assert_eq!(post(d.port, "session:delete", sweep, Some(TOKEN)).await.0, 200);
    assert_eq!(post(d.port, get, json!([id]), Some(TOKEN)).await.0, 400);
}

/// Delete everything means it (#5624): of what people made or did, nothing is
/// left on disk, nothing comes back from memory, and what does stay is known.
#[tokio::test(flavor = "multi_thread")]
async fn delete_everything_leaves_nothing_personal_and_nothing_comes_back() {
    const SECRET: &str = "the cat's vet is on Tuesday";
    let data = std::env::temp_dir().join(format!("nekkod-wipe-all-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    for p in [
        "customizations.json",
        "agent-pictures/s_a/cat.png",
        "audit/s_a.jsonl",
        "linked-files/a/note.md",
        "import-staging/x/chat.json",
        "scratch/tmp/s_a/out.txt",
        "scratch/notes.md",
        "voice-library/v1/reference.wav",
        "simulators.json",
        "system-permissions.json",
        "catalog/gguf-headers/a.json",
        "remote-hello-keys.json",
        "reply-review.json",
        "skill-shelves.json",
        "audit.jsonl",
        "plugins/com.example.notes/data/chats/s_a.json",
        "desktop/library-thumbs/a.webp",
        "desktop/shared-with-you/x/plan.pdf",
        "desktop/agent-browser/shot.png",
    ] {
        std::fs::create_dir_all(data.join(p).parent().unwrap()).unwrap();
        std::fs::write(data.join(p), SECRET).unwrap();
    }
    let chat = json!({ "id": "s_a", "title": SECRET, "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("sessions/s_a.json"), chat.to_string()).unwrap();
    let todo = json!({ "id": "t1", "text": SECRET });
    std::fs::write(data.join("todos.json"), json!({ "rev": 4, "todos": [todo], "imported": true }).to_string())
        .unwrap();
    let d = start_with_env(
        &data,
        json!({ "edition": "desktop" }),
        &[("NEKKO_FILE_VAULT", Some("1")), ("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))],
    );
    let (_, book) = post(d.port, "todos:get", json!([]), Some(TOKEN)).await;
    assert_eq!(book["todos"][0]["text"], SECRET, "{book}");
    post(d.port, "settings:update", json!([{ "systemInstructions": SECRET, "hfToken": SECRET }]), Some(TOKEN)).await;

    let (status, out) = post(d.port, "data:wipe", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{out}");
    let (_, now) = post(d.port, "todos:get", json!([]), Some(TOKEN)).await;
    assert_eq!(now["todos"], json!([]), "not in memory either");
    // A panel still showing the old list can't save it back.
    let (_, stale) = post(d.port, "todos:save", json!([book]), Some(TOKEN)).await;
    assert_eq!(stale["conflict"], true, "{stale}");
    let mut fresh = now.clone();
    fresh["todos"] = json!([{ "id": "t2", "text": "new" }]);
    let (_, saved) = post(d.port, "todos:save", json!([fresh]), Some(TOKEN)).await;
    assert_eq!(saved["book"]["todos"].as_array().unwrap().len(), 1, "{saved}");

    // Every file still there, read: the words are in none of them.
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if e.path().is_dir() { walk(&e.path(), out) } else { out.push(e.path()) }
        }
    }
    let mut left = Vec::new();
    walk(&data, &mut left);
    let holds: Vec<_> = left
        .iter()
        .filter(|p| std::fs::read(p).is_ok_and(|b| b.windows(SECRET.len()).any(|w| w == SECRET.as_bytes())))
        .collect();
    assert!(holds.is_empty(), "still there: {holds:?}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}
