use crate::common::*;
use std::path::Path;

#[tokio::test(flavor = "multi_thread")]
async fn publishes_only_the_current_accounts_confirmed_choice_to_the_nested_checkout() {
    let data = tempfile::tempdir().unwrap();
    let scope = data.path().canonicalize().unwrap().join("code");
    let checkout = scope.join("nested");
    std::fs::create_dir_all(&checkout).unwrap();
    let git = |dir: &Path, args: &[&str]| {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    };
    git(&scope, &["init", "-q"]);
    git(&checkout, &["init", "-q"]);
    git(&checkout, &["remote", "add", "origin", "https://github.com/owner/nested.git"]);
    std::fs::create_dir_all(data.path().join("cloud")).unwrap();
    std::fs::write(
        data.path().join("cloud/state.json"),
        json!({"account":{"id":"u1","email":"test@example.invalid"}}).to_string(),
    )
    .unwrap();
    std::fs::write(data.path().join("cloud/secrets.json"), json!({"token":"nk_test"}).to_string()).unwrap();
    let d = start_with_env(data.path(), json!({}), &[("NEKKO_CLOUD_URL", Some("http://127.0.0.1:9"))]);
    let (_, added) = post(d.port, "workspace:addByPath", json!([scope]), Some(TOKEN)).await;
    let id = &added[0]["id"];
    std::fs::create_dir_all(data.path().join("sessions")).unwrap();
    std::fs::write(
        data.path().join("sessions/s_publish.json"),
        json!({
            "id":"s_publish", "title":"Nested change", "workspaceId": id, "createdAt":1, "updatedAt":2, "messages":[]
        })
        .to_string(),
    )
    .unwrap();
    let req = json!({ "target": { "kind": "chat", "id": "s_publish" }, "projectKey": "repo:github:owner/nested", "accountId": "u1" });
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
    let save = |icon| post(d.port, "cloud:setProjectIcon", json!(["u1", req["projectKey"], icon]), Some(TOKEN));
    let (status, body) = save(json!(png)).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = post(d.port, "workspace:previewProjectIconPublish", json!([req]), None).await;
    assert_ne!(status, 200, "{body}");
    let (status, preview) = post(d.port, "workspace:previewProjectIconPublish", json!([req]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{preview}");
    assert_eq!(preview["checkoutPath"], checkout.to_str().unwrap());
    assert_eq!(preview["pngDataUrl"], png);
    assert!(!checkout.join("icon.png").exists());
    // A root icon appearing after confirmation blocks the old token. Existing
    // icons can still be reviewed, with no change to unrelated staged work.
    std::fs::write(checkout.join("unrelated.txt"), "already staged").unwrap();
    git(&checkout, &["add", "unrelated.txt"]);
    for file in ["icon.png", "icon.svg"] {
        let existing = checkout.join(file);
        std::fs::write(&existing, "existing root icon").unwrap();
        let before = git(&checkout, &["status", "--porcelain"]);
        let (status, blocked) = post(d.port, "workspace:previewProjectIconPublish", json!([req]), Some(TOKEN)).await;
        assert_eq!(status, 200, "{blocked}");
        assert_eq!(blocked["checkoutPath"], checkout.to_str().unwrap());
        assert_eq!(blocked["pngDataUrl"], png);
        assert!(blocked["localWriteBlockedReason"].is_string());
        assert_eq!(blocked["confirmation"], "");
        for token in [&preview["confirmation"], &blocked["confirmation"]] {
            let (status, body) = post(d.port, "workspace:publishProjectIcon", json!([req, token]), Some(TOKEN)).await;
            assert_ne!(status, 200, "{body}");
        }
        assert_eq!(std::fs::read_to_string(&existing).unwrap(), "existing root icon");
        assert_eq!(git(&checkout, &["status", "--porcelain"]), before);
        std::fs::remove_file(existing).unwrap();
    }
    let (status, body) = save(Value::Null).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) =
        post(d.port, "workspace:publishProjectIcon", json!([req, preview["confirmation"]]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{body}");
    assert!(!checkout.join("icon.png").exists());
    let (status, body) = save(json!(png)).await;
    assert_eq!(status, 200, "{body}");
    let (status, preview) = post(d.port, "workspace:previewProjectIconPublish", json!([req]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{preview}");
    let (status, result) =
        post(d.port, "workspace:publishProjectIcon", json!([req, preview["confirmation"]]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["file"], "icon.png");
    assert!(checkout.join("icon.png").exists());
    assert!(!scope.join("icon.png").exists());
    assert_eq!(git(&checkout, &["status", "--porcelain"]).trim(), "A  unrelated.txt\n?? icon.png");
}
