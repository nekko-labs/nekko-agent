use nekko_store::SessionStore;
use serde_json::json;

#[test]
fn new_windows_snapshot_latest_defaults_and_old_chats_keep_theirs() {
    let dir = std::env::temp_dir().join(format!("nekko-chat-defaults-{}", std::process::id()));
    let store = SessionStore::new(&dir);
    let first = store
        .create_with_mode_defaults(None, None, None, &json!({ "effort": "low", "defaultChatMode": "ask" }), true)
        .unwrap();
    let settings = json!({ "effort": "normal", "defaultChatMode": "guardrails", "defaultSavedModeId": "fusion",
        "defaultSessionOptions": { "effort": "max", "mode": "yolo", "executionMode": "unified", "gitIsolation": false,
            "autoModel": true, "autoProviderSwitch": true, "workMode": "design",
            "incognito": true, "offline": true, "cloudOnly": false, "memory": "off", "guidance": "root",
            "disabledTools": ["bash"], "disabledMcpServers": ["fs"], "disabledConnectors": ["github"], "toolApproach": "code",
            "title": "must not leak", "workspaceId": "must not leak" } });
    let next = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
    for key in [
        "effort",
        "mode",
        "executionMode",
        "gitIsolation",
        "offline",
        "cloudOnly",
        "memory",
        "guidance",
        "disabledTools",
        "disabledMcpServers",
        "disabledConnectors",
        "toolApproach",
        "autoModel",
        "autoProviderSwitch",
    ] {
        assert_eq!(next[key], settings["defaultSessionOptions"][key], "{key}");
    }
    // A retired work mode in the defaults is ignored, and so are skills: a new chat starts with none.
    assert!(next.get("approachSkills").is_none());
    assert!(next.get("workMode").is_none());
    // Incognito belongs to the chat it was turned on in, never the next one.
    assert_ne!(next["incognito"], true);
    assert_eq!(next["title"], "New chat");
    assert!(next.get("workspaceId").is_none());
    let disk = store.get(first["id"].as_str().unwrap()).unwrap();
    assert_eq!(disk, first, "creating another chat must not rewrite an existing chat");
    assert_eq!(disk["effort"], "low");
    assert_eq!(disk["mode"], "ask");
    let reopened = SessionStore::new(&dir).get(next["id"].as_str().unwrap()).unwrap();
    assert_eq!(reopened["effort"], "max");
    let child = store.create_with_mode_defaults(None, first["id"].as_str(), None, &settings, true).unwrap();
    assert_ne!(child["effort"], "max");
    let sandbox = store
        .create_with_mode_defaults(
            None,
            None,
            None,
            &json!({ "defaultSessionOptions": { "executionMode": "sandbox", "mode": "yolo", "gitIsolation": true } }),
            true,
        )
        .unwrap();
    assert_eq!(sandbox["mode"], "ask");
    assert_eq!(sandbox["gitIsolation"], false);
    assert_eq!(sandbox["effort"], "normal");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn saved_mode_is_the_baseline_and_manual_choices_override_only_their_fields() {
    let dir = std::env::temp_dir().join(format!("nekko-chat-defaults-precedence-{}", std::process::id()));
    let store = SessionStore::new(&dir);
    let mut settings = json!({ "effort": "low", "defaultChatMode": "ask", "defaultSavedModeId": "custom",
        "savedModes": [{ "id": "custom", "options": { "executionMode": "unified", "mode": "yolo",
            "effort": "max", "memory": "project", "offline": false, "incognito": false } }] });
    let starred = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
    assert_eq!(starred["effort"], "max");
    assert_eq!(starred["mode"], "yolo");
    settings["defaultSessionOptions"] = json!({ "effort": "low", "memory": "off" });
    let manual = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
    assert_eq!(manual["effort"], "low");
    assert_eq!(manual["memory"], "off");
    assert_eq!(manual["mode"], "yolo");
    assert_eq!(manual["gitIsolation"], false);
    // Legacy non-UI creation is deliberately unaffected by last-used desktop choices.
    let legacy = store.create_with(None, None, None, &settings).unwrap();
    assert_eq!(legacy["effort"], "max");
    assert_eq!(legacy["memory"], "project");
    settings.as_object_mut().unwrap().remove("defaultSessionOptions");
    settings["defaultSavedModeId"] = json!(null);
    let unstarred = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
    assert_eq!(unstarred["effort"], "low");
    assert_eq!(unstarred["mode"], "ask");
    assert!(unstarred.get("memory").is_none());
    assert_eq!(store.get(starred["id"].as_str().unwrap()).unwrap(), starred);
    // A default saved mode that recorded Incognito still starts a saved chat.
    settings["defaultSavedModeId"] = json!("custom");
    settings["savedModes"][0]["options"]["incognito"] = json!(true);
    let private_mode = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
    assert_eq!(private_mode["incognito"], false);
    assert_eq!(private_mode["mode"], "yolo");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn local_only_starter_leaves_tool_approach_unset_without_rewriting_saved_choices() {
    let dir = std::env::temp_dir().join(format!("nekko-chat-local-only-{}", std::process::id()));
    let store = SessionStore::new(&dir);
    let starter_settings = json!({ "defaultSavedModeId": "local" });
    let local = store.create_with_mode_defaults(None, None, None, &starter_settings, true).unwrap();
    assert_eq!(local["savedModeId"], "local");
    assert_eq!(local["offline"], true);
    assert_eq!(local["cloudOnly"], false);
    assert!(local.get("toolApproach").is_none());

    let mut saved_settings = starter_settings.clone();
    saved_settings["savedModes"] = json!([{ "id": "local", "name": "Local only", "icon": "laptop", "options": {
        "executionMode": "worktree", "mode": "guardrails", "offline": true, "incognito": false,
        "disabledTools": [], "models": "local", "toolApproach": "code"
    } }]);
    let explicit = store.create_with_mode_defaults(None, None, None, &saved_settings, true).unwrap();
    assert_eq!(explicit["toolApproach"], "code");

    for approach in ["list", "code"] {
        let mut settings = starter_settings.clone();
        settings["defaultSessionOptions"] = json!({ "toolApproach": approach });
        let chat = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
        assert_eq!(chat["toolApproach"], approach);
    }
    let reopened = SessionStore::new(&dir);
    assert_eq!(reopened.get(local["id"].as_str().unwrap()).unwrap(), local);
    assert_eq!(reopened.get(explicit["id"].as_str().unwrap()).unwrap(), explicit);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn new_chats_start_on_fusion_unless_the_defaults_say_otherwise() {
    let dir = std::env::temp_dir().join(format!("nekko-chat-fusion-{}", std::process::id()));
    let store = SessionStore::new(&dir);
    let fresh = store.create_with_mode_defaults(None, None, None, &json!({}), true).unwrap();
    assert_eq!(fresh["autoModel"], json!(true));
    assert_eq!(fresh["autoProviderSwitch"], json!(true));
    // Turning Fusion off in a chat records it, and the next chat starts on a model.
    let off = json!({ "defaultSessionOptions": { "autoModel": false, "autoProviderSwitch": false } });
    let picked = store.create_with_mode_defaults(None, None, None, &off, true).unwrap();
    assert_eq!(picked["autoModel"], json!(false));
    // An offline chat stays on its model, and a sub-agent is never made a Fusion chat here.
    let offline = json!({ "defaultSessionOptions": { "offline": true } });
    assert!(store.create_with_mode_defaults(None, None, None, &offline, true).unwrap().get("autoModel").is_none());
    let child = store.create_with_mode_defaults(None, fresh["id"].as_str(), None, &json!({}), true).unwrap();
    assert!(child.get("autoModel").is_none());
    let _ = std::fs::remove_dir_all(dir);
}
