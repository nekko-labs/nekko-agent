//! Sanitized operation mix. Measures exposure, not model inference.
use nekko_codemode::{offer, offer_with_core};
use serde_json::json;

#[test]
fn hybrid_replay() {
    let actions = ["read_file", "bash", "bash", "grep", "write_file", "bash", "run_code"];
    let wrapped: Vec<_> = ["read_file", "bash", "grep", "write_file"]
        .iter()
        .map(|name| json!({"name":name,"description":"fixture","parameters":{"type":"object","properties":{}}}))
        .collect();
    for (label, tools, expected) in
        [("code", offer(vec![], &wrapped), 6), ("hybrid", offer_with_core(vec![], &wrapped), 0)]
    {
        let wrappers = actions.iter().filter(|action| !tools.iter().any(|tool| tool["name"] == **action)).count();
        println!("{label}: schema bytes {}, extra wrappers {wrappers}", serde_json::to_vec(&tools).unwrap().len());
        assert_eq!(wrappers, expected);
    }
}
