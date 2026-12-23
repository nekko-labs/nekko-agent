//! The phone gate's voice lists and language pairs, as packages/shared/src/voice.golden.test.ts reads them.

use nekko_remote::phone;
use serde_json::{Value, json};

#[test]
fn the_shared_cases_pass_and_fail_as_the_ts_says() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../packages/shared/fixtures/voice-lists.json")).unwrap();
    for case in fixture["settings"].as_array().unwrap() {
        let ok = phone::screen("settings:update", &[json!({ "voice": case["voice"] })]).is_ok();
        assert_eq!(json!(ok), case["ok"], "{}", case["name"]);
    }
    for case in fixture["interpret"].as_array().unwrap() {
        let ok = phone::screen("session:setOptions", &[json!("s_1"), json!({ "interpret": case["value"] })]).is_ok();
        assert_eq!(json!(ok), case["ok"], "{}", case["value"]);
    }
}
