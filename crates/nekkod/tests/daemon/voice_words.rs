//! Words picked up for speech, and a chat that translates (spec/phone/voice-words-commands-translate.md).
use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn names_are_picked_up_from_projects_and_chats_and_never_from_a_private_one() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let said = |id: &str, text: &str, incognito: bool| {
        let chat = json!({ "id": id, "title": id, "incognito": incognito, "updatedAt": 1,
            "messages": [{ "id": "u1", "role": "user", "content": text }, { "id": "a1", "role": "assistant", "content": "Ask Botanica." }] });
        std::fs::write(data.join(format!("sessions/{id}.json")), chat.to_string()).unwrap();
    };
    said("s_1", "Deploy Kallarity and then Floop, says Botanica", false);
    said("s_2", "Is Kallarity up? I think Floop is down", false);
    said("s_3", "We told Secretia about it", true);
    said("s_4", "And Secretia again", true);
    std::fs::write(
        data.join("settings.json"),
        json!({ "workspaces": [{ "id": "w1", "name": "findadoc", "path": "/tmp/findadoc" }],
            "voice": { "words": [{ "text": "floop" }] } })
        .to_string(),
    )
    .unwrap();
    let d = start_with(data);
    let (_, words) = post(d.port, "voice:words", json!([]), Some(TOKEN)).await;
    assert_eq!(
        words["learned"],
        json!([{ "text": "findadoc", "from": "project" }, { "text": "Kallarity", "from": "chats", "chats": 2 }])
    );
    // Ignoring one takes effect at once.
    let ignore = json!([{ "voice": { "words": [{ "text": "floop" }], "ignoredWords": ["Kallarity"] } }]);
    post(d.port, "settings:update", ignore, Some(TOKEN)).await;
    let (_, words) = post(d.port, "voice:words", json!([]), Some(TOKEN)).await;
    assert_eq!(words["learned"], json!([{ "text": "findadoc", "from": "project" }]));
    drop(d);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_translates_until_it_is_stopped() {
    let model =
        scripted_model(vec![say_text("Where is the station?"), say_text("二つ先です。"), say_text("Hi!")]).await;
    let data = tempfile::tempdir().unwrap();
    let d = start_with(data.path());
    let port = d.port;
    let call = |channel, args| async move {
        let (status, result) = post(port, channel, args, Some(TOKEN)).await;
        assert_eq!(status, 200, "{channel}: {result}");
        result
    };
    let provider = json!({ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) });
    call("settings:update", json!([{ "providers": [provider] }])).await;
    let chat = call("session:create", json!([{ "title": "Trip" }])).await;
    let id = chat["id"].as_str().unwrap().to_string();
    let send = |text: &str| {
        call("chat:send", json!([{ "sessionId": id, "providerId": "p1", "modelId": "synthetic", "text": text }]))
    };
    let (_, bad) =
        post(port, "session:setOptions", json!([id, { "interpret": { "a": "en", "b": "en" } }]), Some(TOKEN)).await;
    assert_eq!(bad["error"], "Pick two different languages to translate between");
    call("session:setOptions", json!([id, { "interpret": { "a": "en", "b": "ja" } }])).await;
    send("駅はどこですか").await;
    send("Two blocks that way").await;
    call("session:setOptions", json!([id, { "interpret": null }])).await;
    send("hello").await;

    // What each turn sent as the user's messages; the chat-naming call is not a turn.
    let asked: Vec<Vec<String>> = model
        .requests
        .lock()
        .unwrap()
        .iter()
        .map(|r| {
            let users = r["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user");
            users.map(|m| m["content"].as_str().unwrap().to_string()).collect::<Vec<_>>()
        })
        .filter(|users| !users[0].starts_with("Name this chat"))
        .collect();
    let second = &asked[1];
    assert!(second[0].ends_with("<said>\n駅はどこですか\n</said>"), "{second:?}");
    assert!(second[1].contains("write it in Japanese") && second[1].ends_with("<said>\nTwo blocks that way\n</said>"));
    // Stopping changes the next message only: what was already sent stays as it was, so the cache holds.
    let third = &asked[2];
    assert_eq!(third[..2], second[..]);
    assert_eq!(third[2], "hello");
    // The chat keeps the words as they were said.
    let saved = call("session:get", json!([id])).await;
    assert_eq!(saved["messages"][0]["content"], "駅はどこですか");
    assert!(saved["interpret"].is_null() && saved["messages"][4].get("interpret").is_none(), "{saved}");
    drop(d);
}
