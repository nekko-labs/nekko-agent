//! Bounded, daemon-lifetime history. Never stores messages or commands.
use std::sync::Mutex;
type Key = (String, String);
static HISTORY: Mutex<Vec<(Key, u32)>> = Mutex::new(Vec::new());

pub(super) fn record(key: &Key, failed: bool) {
    let mut history = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    let old = history.iter().position(|(k, _)| k == key).map(|i| history.remove(i).1).unwrap_or(1);
    // Leading sentinel until the first 16 results. Newest result in bit zero.
    let bits = ((old << 1) | u32::from(failed)).min(0x1ffff);
    let bits = if old >= 65536 { 65536 | ((old << 1) & 65535) | u32::from(failed) } else { bits };
    if history.len() >= 128 {
        history.remove(0);
    }
    history.push((key.clone(), bits));
}
pub(super) fn assisted(model: &str, key: Option<&Key>) -> bool {
    if let Some(key) = key
        && let Some((_, bits)) = HISTORY.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| k == key)
        && *bits >= 65536
    {
        return (bits & 65535).count_ones() >= 4;
    }
    let id = model.to_ascii_lowercase();
    id.contains("iq2") || id.contains("q2_k")
}
#[test]
fn replays_failure_window_and_recovers() {
    let k = ("test".to_owned(), "local".to_owned());
    assert!(assisted("35B-A3B-UD-IQ2_XXS", None));
    for i in 0..16 {
        record(&k, i % 4 == 0);
    }
    assert!(assisted("local", Some(&k)));
    for _ in 0..16 {
        record(&k, false);
    }
    assert!(!assisted("local", Some(&k)));
}
