//! The repository-project setup contract over the real daemon wire.
use crate::common::*;

const SETUP: &str = "dependencyProjects:setup";
const CREATE: &str = "dependencyProjects:create";

#[tokio::test(flavor = "multi_thread")]
async fn repository_projects_are_validated_and_profile_local() {
    let data = tempfile::tempdir().unwrap();
    let acme = data.path().join("Acme");
    let studio = data.path().join("Studio");
    let changed = data.path().join("Different");
    let seed = json!({
        "experimental": { "profiles": true },
        "profiles": [
            { "id": "p_home", "name": "Home", "color": 0, "icon": { "kind": "cat", "id": "c1" }, "createdAt": 1 },
            { "id": "p_work", "name": "Work", "color": 1, "icon": { "kind": "cat", "id": "c2" }, "createdAt": 2 },
        ],
        "activeProfileId": "p_home",
        "workspaces": [
            { "id": "acme", "name": "Acme", "path": acme, "addedAt": 1 },
            { "id": "studio", "name": "Studio", "path": studio, "addedAt": 2 },
        ],
    });
    std::fs::write(data.path().join("settings.json"), seed.to_string()).unwrap();
    let start = || start_with_env(data.path(), json!({}), &[("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))]);
    let d = start();
    let call = |channel, args| post(d.port, channel, args, Some(TOKEN));
    let (status, setup) = call(SETUP, json!([])).await;
    assert_eq!(status, 200, "{setup}");
    assert_eq!(setup["profileId"], "p_home");
    assert_eq!(setup["projects"], json!([]));
    assert_eq!(setup["workspaces"][0]["id"], "acme");
    let create = |extra: Value| {
        let mut input = json!({ "profileId": "p_home", "name": "  Acme work  ", "boundary": "group",
            "workspaceIds": ["acme"], "workspacePaths": [acme] });
        input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        call(CREATE, json!([input]))
    };
    for (extra, reason) in [
        (json!({"boundary":"separateDomain"}), "currently enforces"),
        (json!({"boundary":null}), "Choose a project boundary"),
        (json!({"id":"../fake"}), "Choose a project boundary"),
        (json!({"reuse":"project"}), "Confirm that you trust"),
        (json!({"workspaceIds":["missing"]}), "selected folder changed"),
        (json!({"workspacePaths":[changed]}), "selected folder changed"),
        (json!({"workspaceIds":["acme","acme"], "workspacePaths":[acme,acme]}), "different saved folders"),
        (json!({"workspaceIds":[], "workspacePaths":[]}), "different saved folders"),
    ] {
        let (status, error) = create(extra).await;
        assert!(status >= 400 && error.to_string().contains(reason), "{status} {error}");
    }
    let (status, error) =
        call("settings:update", json!([{ "dependencyProjects": [{"id":"fake","reuse":"project"}] }])).await;
    assert!(status >= 400 && error.to_string().contains("managed in Settings"), "{status} {error}");
    assert_eq!(call(SETUP, json!([])).await.1["projects"], json!([]));

    let (status, project) = create(json!({})).await;
    assert_eq!(status, 200, "{project}");
    let id = project["id"].as_str().unwrap().strip_prefix("dp_").unwrap();
    assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(
        project,
        json!({ "id": project["id"], "name":"Acme work", "boundary":"group", "reuse":"private", "workspaceIds":["acme"] })
    );
    let (status, error) = create(json!({})).await;
    assert!(status >= 400 && error.to_string().contains("already belongs"), "{status} {error}");
    let (status, trusted) = create(json!({"name":"Studio", "workspaceIds":["studio"], "workspacePaths":[studio], "reuse":"project", "confirmTrusted":true})).await;
    assert_eq!(status, 200, "trusted repository project creation failed");
    assert_eq!(trusted["reuse"], "project");
    assert_ne!(trusted["id"], project["id"]);

    assert_eq!(call("profiles:setActive", json!(["p_work"])).await.0, 200);
    let (status, setup) = call(SETUP, json!([])).await;
    assert_eq!(status, 200, "{setup}");
    assert_eq!(setup["profileId"], "p_work");
    assert_eq!(setup["projects"], json!([]));
    assert_eq!(setup["workspaces"], json!([]));
    let (status, error) = create(json!({})).await;
    assert!(status >= 400 && error.to_string().contains("active profile changed"), "{status} {error}");
    let (status, error) = create(json!({"profileId":"p_work"})).await;
    assert!(status >= 400 && error.to_string().contains("selected folder changed"), "{status} {error}");
    assert_eq!(call("profiles:setActive", json!(["p_home"])).await.0, 200);
    drop(d);

    let d = start();
    let call = |channel, args| post(d.port, channel, args, Some(TOKEN));
    let (status, settings) = call("settings:get", json!([])).await;
    assert_eq!(status, 200, "{settings}");
    assert_eq!(settings["dependencyProjects"], json!([project, trusted]));
    let (status, error) = call("settings:update", json!([{ "dependencyProjects": null }])).await;
    assert!(status >= 400 && error.to_string().contains("managed in Settings"), "{status} {error}");
    let mut folders = seed["workspaces"].clone();
    // Changing a saved path must not transfer an explicitly trusted membership.
    folders[1]["path"] = json!(changed);
    let (status, settings) = call("settings:update", json!([{ "workspaces": folders }])).await;
    assert_eq!(status, 200, "{settings}");
    assert_eq!(settings["dependencyProjects"][0], project);
    assert_eq!(settings["dependencyProjects"][1]["workspaceIds"], json!([]));
    let (status, saved) = call(SETUP, json!([])).await;
    assert_eq!(status, 200, "{saved}");
    assert_eq!(saved["projects"], settings["dependencyProjects"]);
    let (status, reset) = call("settings:reset", json!([])).await;
    assert_eq!(status, 200, "{reset}");
    assert_eq!(reset["dependencyProjects"][0]["id"], project["id"]);
    assert_eq!(reset["dependencyProjects"][0]["workspaceIds"], json!([]));
}
