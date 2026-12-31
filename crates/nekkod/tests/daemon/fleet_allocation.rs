//! Fleet's Allocation is one setting every window and phone of this computer shares (#6197).

use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn a_change_is_saved_told_to_the_windows_and_answered_as_it_stands() {
    let data = std::env::temp_dir().join(format!("nekkod-fleet-allocation-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let d = start_with(&data);
    let port = d.port;

    let (status, off) = post(port, "fleet:allocation", json!([]), Some(TOKEN)).await;
    assert_eq!((status, &off), (200, &json!(null)), "nothing while Fleet is off");
    post(port, "settings:update", json!([{ "experimental": { "fleet": true } }]), Some(TOKEN)).await;

    let mut window = ws(port, &format!("/api/ws?token={TOKEN}"), None).await.unwrap();
    let change = json!([{ "hosts": { "here": { "model": "small", "tier": "Quick", "when": "idle" } } }]);
    let (status, saved) = post(port, "fleet:setAllocation", change, Some(TOKEN)).await;
    assert_eq!(status, 200, "{saved}");
    let told = loop {
        let frame = next_json(&mut window, Duration::from_secs(10)).await.expect("the window is told");
        if frame["channel"] == "fleet:allocationChanged" {
            break frame["payload"].clone();
        }
    };
    assert_eq!(told, saved);
    let (_, settings) = post(port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["fleetAllocation"], saved);

    let (_, now) = post(port, "fleet:allocation", json!([]), Some(TOKEN)).await;
    let here = &now["computers"][0];
    assert_eq!(
        (&here["id"], &here["model"], &here["tier"]),
        (&json!("here"), &json!("small"), &json!("Quick")),
        "{now}"
    );
    assert_eq!(here["loaded"], json!([]), "its Model Server is off");
    assert_eq!(now["sizes"][0]["state"], "waits", "it takes quick tasks, once the model is loaded: {now}");
    assert_eq!(now["sizes"][2]["state"], "none", "{now}");

    let (status, bad) =
        post(port, "fleet:setAllocation", json!([{ "hosts": { "here": { "tier": "Huge" } } }]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{bad}");
    let (_, settings) = post(port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["fleetAllocation"], saved, "a refused change changes nothing");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}
