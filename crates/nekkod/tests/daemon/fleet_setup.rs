//! A phone asks this computer to show Fleet setup (#5794).

use crate::common::*;

/// The daemon asks the desktop app, and answers with what the app says it
/// showed. With no app answering, the caller hears that instead of a success.
#[tokio::test(flavor = "multi_thread")]
async fn fleet_setup_answers_with_what_the_app_showed() {
    let data = std::env::temp_dir().join(format!("nekkod-fleet-setup-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let d = start_with(&data);
    let port = d.port;

    let (status, no_app) = post(port, "fleet:openSetup", json!([]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{no_app}");
    assert!(no_app.to_string().contains("window isn"), "{no_app}");

    let mut app = ws(port, &format!("/api/ws?token={TOKEN}"), None).await.unwrap();
    for (says, ok) in [("window", true), ("notice", true), ("muted", false)] {
        let asking = tokio::spawn(async move { post(port, "fleet:openSetup", json!([]), Some(TOKEN)).await });
        let asked = loop {
            let frame = next_json(&mut app, Duration::from_secs(10)).await.expect("the app is asked");
            if frame["channel"] == "fleet:setupAsked" {
                break frame["payload"].clone();
            }
        };
        assert!(asked["open"].is_boolean(), "{asked}");
        // An answer to another request is not this one's.
        post(port, "fleet:setupShown", json!([999_999, "window"]), Some(TOKEN)).await;
        post(port, "fleet:setupShown", json!([asked["id"], says]), Some(TOKEN)).await;
        let (status, answer) = asking.await.unwrap();
        if ok {
            assert_eq!((status, &answer["shown"]), (200, &json!(says)), "{answer}");
        } else {
            assert!(answer.to_string().contains("notifications are off"), "{answer}");
        }
    }
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}
