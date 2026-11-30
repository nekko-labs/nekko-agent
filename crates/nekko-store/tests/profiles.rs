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

    // Move to profile is a chat option; a fork keeps it.
    store.set_options(&top_id, &json!({ "profileId": "p_home" })).unwrap();
    assert_eq!(store.get(&top_id).unwrap()["profileId"], "p_home");
    let fork = store.fork(&top_id, &Value::Null).unwrap().expect("a fork");
    assert_eq!(fork["profileId"], "p_home");

    let _ = std::fs::remove_dir_all(&data);
}
