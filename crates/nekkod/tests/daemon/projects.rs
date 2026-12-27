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

#[tokio::test(flavor = "multi_thread")]
async fn dependency_pilot_is_off_without_operator_opt_in() {
    let data = tempfile::tempdir().unwrap();
    let d = start_with_env(
        data.path(),
        json!({}),
        &[("NEKKO_INTERNAL_DEPENDENCY_PILOT", None), ("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))],
    );
    let args = json!([{ "action": "pilotStatus", "sessionId": "s_denied", "workspaceId": "w1" }]);
    let (status, result) = post(d.port, "chat:prepareDependencies", args.clone(), Some(TOKEN)).await;
    assert!(
        status >= 400 && result["error"].as_str().unwrap_or_default().contains("not available"),
        "{status} {result}"
    );
    assert_eq!(post(d.port, "chat:prepareDependencies", args, None).await.0, 401);
    assert!(!data.path().join("dependency-pilots-v1").exists());
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn reviewed_setup_is_revoked_on_chat_or_profile_change() {
    use std::fs;
    let fixture = tempfile::tempdir_in("/private/tmp").unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let data = root.join("data");
    let source = root.join("repo");
    fs::create_dir_all(data.join("sessions")).unwrap();
    fs::create_dir(&source).unwrap();
    for args in [
        &["init", "-q"][..],
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "commit",
            "--allow-empty",
            "-qm",
            "Fixture",
        ],
    ] {
        let out = Command::new("/usr/bin/git").args(args).current_dir(&source).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }
    let model = scripted_model(vec![say_text("read-only fixture")]).await;
    let sid = "s_setup_revocation";
    let wid = "w_setup";
    fs::write(data.join("settings.json"), json!({
        "experimental": {"profiles":true},
        "profiles": [{"id":"p_home","name":"Home"}, {"id":"p_work","name":"Work"}],
        "activeProfileId":"p_home",
        "providers": [{"id":"fixture","kind":"openai-compat","enabled":true,"baseUrl":format!("http://127.0.0.1:{}/v1", model.port)}],
        "dependencyProjects": [{"id":"dp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"Setup fixture","boundary":"group","reuse":"private","workspaceIds":[wid]}],
        "workspaces": [{"id":wid,"name":"Fixture","path":source,"worktreeSetup":"touch started; /bin/sleep 20; touch finished"}]
    }).to_string()).unwrap();
    fs::write(
        data.join("sessions").join(format!("{sid}.json")),
        json!({
            "id":sid,"title":"Setup fixture","titleAuto":false,"profileId":"p_home","workspaceId":wid,
            "executionMode":"worktree","gitIsolation":true,"messages":[],"createdAt":1,"updatedAt":1
        })
        .to_string(),
    )
    .unwrap();
    let d = start_with_env(&data, json!({}), &[("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))]);
    let call = |channel, args| post(d.port, channel, args, Some(TOKEN));
    let (code, response) = call(
        "chat:send",
        json!([{"sessionId":sid,"providerId":"fixture","modelId":"fixture-model","text":"Read only."}]),
    )
    .await;
    assert_eq!(code, 200, "{response}");
    let (_, session) = call("session:get", json!([sid])).await;
    let checkout = std::path::PathBuf::from(session["gitWorktrees"][wid]["root"].as_str().expect("managed checkout"));
    let prepare = |action, extra: Value| {
        let mut input = json!({"sessionId":sid,"workspaceId":wid,"action":action});
        input.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        json!([input])
    };
    let channel = "chat:prepareDependencies";
    let storage = call(channel, prepare("storage", json!({}))).await;
    assert_eq!(storage.0, 200, "{}", storage.1);
    assert_eq!(storage.1["logicalBytes"], 0);
    assert!(call(channel, prepare("setBudget", json!({"maxBytes":1024}))).await.0 >= 400);
    let saved = call(channel, prepare("setBudget", json!({"maxBytes":1024,"confirm":true}))).await;
    assert_eq!((saved.0, &saved.1["maxBytes"]), (200, &json!(1024)));
    assert_eq!(call(channel, prepare("clearIdle", json!({"confirm":true}))).await.0, 200);
    let mut old = Value::Null;
    for switch_profiles in [false, true] {
        let (code, status) = call(channel, prepare("status", json!({}))).await;
        assert_eq!(code, 200, "{status}");
        assert_ne!(status["recipeId"], old);
        if !old.is_null() {
            assert!(call(channel, prepare("run", json!({"recipeId":old,"confirm":true}))).await.0 >= 400);
        }
        old = status["recipeId"].clone();
        assert!(!checkout.join("started").exists(), "status/storage never start setup");
        let args = prepare("run", json!({"recipeId":old,"confirm":true}));
        let port = d.port;
        let running = tokio::spawn(async move { post(port, channel, args, Some(TOKEN)).await });
        tokio::time::timeout(Duration::from_secs(8), async {
            while !checkout.join("started").exists() {
                assert!(!running.is_finished(), "setup returned without starting its command");
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("setup starts");
        let (code, refused) = call("sessions:move", json!([[sid], "p_work"])).await;
        assert!(code >= 400 && refused.to_string().contains("dependency setup"), "{code} {refused}");
        if switch_profiles {
            assert_eq!(call("profiles:setActive", json!(["p_work"])).await.0, 200);
            assert!(call(channel, prepare("status", json!({}))).await.0 >= 400);
            assert_eq!(call("profiles:setActive", json!(["p_home"])).await.0, 200);
        } else {
            assert_eq!(call("session:setOptions", json!([sid, {"offline":true}])).await.0, 200);
            assert!(call(channel, prepare("status", json!({}))).await.0 >= 400);
            assert_eq!(call("session:setOptions", json!([sid, {"offline":false}])).await.0, 200);
        }
        let (code, result) = tokio::time::timeout(Duration::from_secs(8), running).await.unwrap().unwrap();
        assert_eq!((code, result["status"].as_str()), (200, Some("canceled")), "{result}");
        assert!(!checkout.join("finished").exists());
        fs::remove_file(checkout.join("started")).unwrap();
    }
    assert!(call(channel, prepare("run", json!({"recipeId":old,"confirm":true}))).await.0 >= 400);
    assert_eq!(call("sessions:move", json!([[sid], "p_work"])).await.0, 200);
}

/// Use only an already installed npm 11 distribution. The env input is the
/// operator's Node tool pin JSON, not a wire field. No registries or downloads.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires an operator-pinned local npm 11 distribution on APFS"]
async fn dependency_pilot_seed_and_restore_through_daemon_wire() {
    use std::fs;
    let node: Value =
        serde_json::from_str(&std::env::var("NEKKO_TEST_DEPENDENCY_NODE").expect("pin Node/npm first")).unwrap();
    let temp = tempfile::tempdir_in("/private/tmp").unwrap();
    let root = temp.path().canonicalize().unwrap();
    let data = root.join("data");
    let source = root.join("repo");
    let sid = "s_dependency_pilot";
    let project = "dp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let folder = "w1";
    fs::create_dir_all(data.join("sessions")).unwrap();
    fs::create_dir_all(source.join("packages/local")).unwrap();
    let git = |path: &std::path::Path, args: &[&str]| {
        let out = Command::new("/usr/bin/git").args(args).current_dir(path).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    let manifest = json!({"name":"pilot-fixture","version":"1.0.0","private":true,"workspaces":["packages/local"],
        "scripts":{"postinstall":"touch lifecycle-ran"}});
    let lock = json!({"name":"pilot-fixture","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{
        "":{"name":"pilot-fixture","version":"1.0.0","workspaces":["packages/local"]},
        "node_modules/pilot-local":{"resolved":"packages/local","link":true},
        "packages/local":{"name":"pilot-local","version":"1.0.0"}
    }});
    fs::write(source.join("package.json"), manifest.to_string()).unwrap();
    fs::write(source.join("package-lock.json"), lock.to_string()).unwrap();
    fs::write(source.join("packages/local/package.json"), r#"{"name":"pilot-local","version":"1.0.0"}"#).unwrap();
    fs::write(source.join("packages/local/index.js"), "module.exports = 79;\n").unwrap();
    git(&source, &["init", "-q"]);
    git(&source, &["add", "."]);
    git(&source, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Fixture"]);
    let revision = git(&source, &["rev-parse", "HEAD"]);
    let model = scripted_model(vec![say_text("read-only fixture")]).await;
    fs::write(data.join("settings.json"), json!({
        "providers": [{"id":"pilot-provider","kind":"openai-compat","enabled":true,"baseUrl":format!("http://127.0.0.1:{}/v1", model.port)}],
        "dependencyProjects": [{"id":project,"name":"Pilot fixture","boundary":"group","reuse":"project","workspaceIds":[folder]}],
        "workspaces": [{"id":folder,"name":"Fixture","path":source,"worktreeSetup":"touch saved-setup-ran"}]
    }).to_string()).unwrap();
    fs::write(
        data.join("sessions").join(format!("{sid}.json")),
        json!({"id":sid,"title":"Pilot fixture","titleAuto":false,
        "profileId":"p_personal","workspaceId":folder,"executionMode":"worktree","gitIsolation":true,
        "messages":[],"createdAt":1,"updatedAt":1})
        .to_string(),
    )
    .unwrap();
    let config =
        json!({"profile":"p_personal","project":project,"source":source,"revision":revision,"node":node}).to_string();
    let d = start_with_env(
        &data,
        json!({}),
        &[("NEKKO_INTERNAL_DEPENDENCY_PILOT", Some(&config)), ("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))],
    );
    let chat = post(
        d.port,
        "chat:send",
        json!([{"sessionId":sid,"providerId":"pilot-provider","modelId":"fixture-model","text":"Read only."}]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(chat.0, 200, "{}", chat.1);
    let get = post(d.port, "session:get", json!([sid]), Some(TOKEN)).await;
    let checkout = std::path::PathBuf::from(get.1["gitWorktrees"][folder]["root"].as_str().expect("managed checkout"));
    let port = d.port;
    let call = |input| async move {
        tokio::time::timeout(
            Duration::from_secs(30),
            post(port, "chat:prepareDependencies", json!([input]), Some(TOKEN)),
        )
        .await
        .expect("pilot request finishes within fixture deadline")
    };
    let status = || call(json!({"sessionId":sid,"workspaceId":folder,"action":"pilotStatus"}));
    let (code, ready) = status().await;
    assert_eq!(code, 200, "{ready}");
    assert_eq!(ready["options"], json!(["restore", "seed"]));
    assert!(!data.join("dependency-pilots-v1").exists());
    let recipe = ready["recipeId"].as_str().unwrap();
    let run = |option, recipe_id, confirm| {
        call(json!({"sessionId":sid,"workspaceId":folder,"action":"pilot",
        "option":option,"recipeId":recipe_id,"confirm":confirm}))
    };
    assert!(run("seed", recipe, false).await.0 >= 400);
    let stale = "0".repeat(64);
    assert!(run("seed", &stale, true).await.0 >= 400);
    assert!(!data.join("dependency-pilots-v1").exists());
    assert!(run("restore", recipe, true).await.0 >= 400);
    assert!(!checkout.join("node_modules").exists());
    let start = Instant::now();
    let (code, seeded) = run("seed", recipe, true).await;
    assert_eq!(code, 200, "{seeded}");
    assert_eq!(seeded["status"], "seeded");
    eprintln!("offline seed fixture: {:?}", start.elapsed());
    assert!(!checkout.join("node_modules").exists());
    let start = Instant::now();
    let (code, restored) = run("restore", recipe, true).await;
    assert_eq!(code, 200, "{restored}");
    assert_eq!(restored["status"], "restored");
    eprintln!("verified restore fixture: {:?}", start.elapsed());
    assert_eq!(
        fs::read_to_string(checkout.join("node_modules/pilot-local/index.js")).unwrap(),
        "module.exports = 79;\n"
    );
    assert!(!checkout.join("lifecycle-ran").exists());
    assert!(!checkout.join("saved-setup-ran").exists());
    let (_, setup) = call(json!({"sessionId":sid,"workspaceId":folder,"action":"status"})).await;
    assert_eq!(setup["status"], "pending");
    assert!(run("restore", recipe, true).await.0 >= 400);
    git(
        &checkout,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
            "commit",
            "--allow-empty",
            "-qm",
            "Changed revision",
        ],
    );
    assert!(status().await.0 >= 400);
    assert!(run("seed", recipe, true).await.0 >= 400);
}
