//! A chat belongs to one profile (spec/platform/profiles.md, decision 0131).

use nekko_store::SessionStore;
use serde_json::{Value, json};

#[test]
fn chats_take_the_active_profile_and_children_inherit_it() {
    let data = std::env::temp_dir().join(format!("nekko-profiles-{}", std::process::id()));
    let store = SessionStore::new(&data);

    // No profiles yet: nothing is written, so older files are unchanged.
    let plain = store.create_with(None, None, None, &json!({})).unwrap();
    assert!(plain.get("profileId").is_none());

    let work = json!({ "activeProfileId": "p_work" });
    let top = store.create_with(None, None, None, &work).unwrap();
    assert_eq!(top["profileId"], "p_work");
    let top_id = top["id"].as_str().unwrap().to_string();

    // A sub-agent takes its parent's profile, whatever is active now.
    let child = store.create_with(None, Some(&top_id), None, &json!({ "activeProfileId": "p_home" })).unwrap();
    assert_eq!(child["profileId"], "p_work");

    // `profileId` is written once: a chat option cannot change it.
    store.set_options(&top_id, &json!({ "profileId": "p_home", "title": "Kept" })).unwrap();
    assert_eq!(store.get(&top_id).unwrap()["profileId"], "p_work");
    assert_eq!(store.get(&top_id).unwrap()["title"], "Kept");

    // Move to profile is its own write; a fork keeps the profile.
    store.reassign(&top_id, "p_home", false, None).unwrap().expect("the chat");
    assert_eq!(store.get(&top_id).unwrap()["profileId"], "p_home");
    let fork = store.fork(&top_id, &Value::Null).unwrap().expect("a fork");
    assert_eq!(fork["profileId"], "p_home");

    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn moving_drops_the_folders_and_connector_choices_and_an_undo_puts_them_back() {
    let data = std::env::temp_dir().join(format!("nekko-profiles-move-{}", std::process::id()));
    let store = SessionStore::new(&data);
    let chat = store.create_with(None, None, None, &json!({ "activeProfileId": "p_home" })).unwrap();
    let id = chat["id"].as_str().unwrap().to_string();
    store
        .update_if(&id, |s| {
            s.insert("workspaceId".into(), json!("w_repo"));
            s.insert("supportingWorkspaceIds".into(), json!(["w_docs"]));
            s.insert("disabledConnectors".into(), json!(["gmail"]));
            s.insert("allowedMcpTools".into(), json!({ "srv": ["t"] }));
            Ok(true)
        })
        .unwrap();

    let dropped = store.reassign(&id, "p_work", true, None).unwrap().expect("the chat");
    let moved = store.get(&id).unwrap();
    assert_eq!(moved["profileId"], "p_work");
    for k in ["workspaceId", "supportingWorkspaceIds", "disabledConnectors", "allowedMcpTools"] {
        assert!(moved.get(k).is_none(), "{k} is dropped");
    }
    assert_eq!(dropped["workspaceId"], "w_repo");
    assert_eq!(dropped["disabledConnectors"], json!(["gmail"]));

    // Undo: back to the old profile with what was dropped, and nothing else.
    let mut restore = dropped.clone();
    restore.insert("title".into(), json!("not a dropped field"));
    store.reassign(&id, "p_home", true, Some(&restore)).unwrap();
    let back = store.get(&id).unwrap();
    assert_eq!(back["profileId"], "p_home");
    assert_eq!(back["workspaceId"], "w_repo");
    assert_eq!(back["supportingWorkspaceIds"], json!(["w_docs"]));
    assert_ne!(back["title"], "not a dropped field");
    assert!(store.reassign("s_nope", "p_home", true, None).unwrap().is_none());

    let _ = std::fs::remove_dir_all(&data);
}
