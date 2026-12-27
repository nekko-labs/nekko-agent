//! Listeners that wait for the person's OK, because opening one makes the operating system ask about
//! network access (Windows Firewall, once per program it has no rule for). The daemon decides which
//! ones wait ([`hold`]); each place that opens a port beyond this computer checks [`wait_for_ok`]
//! first, so the app can say what the access is for before the system asks.

use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard, OnceLock};

/// Listeners that can be held. The API server and the Model Server fall back to this computer only.
pub const LISTENERS: &[&str] = &["local-relay", "network-visibility", "api-server-lan", "model-server-lan"];

type Notify = std::sync::Arc<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Asks {
    held: BTreeSet<String>,
    /// Held listeners something wants open now.
    wanted: BTreeSet<String>,
    /// Switched off since [`take_dropped`] last looked.
    dropped: BTreeSet<String>,
    notify: Option<Notify>,
}

fn asks() -> MutexGuard<'static, Asks> {
    static S: OnceLock<Mutex<Asks>> = OnceLock::new();
    S.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Hold these listeners until [`release`].
pub fn hold<'a>(ids: impl IntoIterator<Item = &'a str>) {
    asks().held.extend(ids.into_iter().map(String::from));
}

/// The person said to go on: the listeners `which` picks don't wait any more.
pub fn release(which: impl Fn(&str) -> bool) {
    let mut a = asks();
    a.held.retain(|id| !which(id));
    a.wanted.retain(|id| !which(id));
}

/// Whether `id` is held, without asking for it.
pub fn held(id: &str) -> bool {
    asks().held.contains(id)
}

/// About to open `id`: true when it has to wait, and then the app is told that it is wanted.
pub fn wait_for_ok(id: &str) -> bool {
    let notify = {
        let mut a = asks();
        if !a.held.contains(id) {
            return false;
        }
        if a.wanted.insert(id.into()) { a.notify.clone() } else { None }
    };
    if let Some(f) = notify {
        f();
    }
    true
}

/// `id` was switched off: nobody is waiting for it.
pub fn unwant(id: &str) {
    let notify = {
        let mut a = asks();
        a.dropped.insert(id.into());
        if a.wanted.remove(id) { a.notify.clone() } else { None }
    };
    if let Some(f) = notify {
        f();
    }
}

/// The held listeners something wants open now.
pub fn wanted() -> Vec<String> {
    asks().wanted.iter().cloned().collect()
}

/// The listeners switched off since the last call.
pub fn take_dropped() -> BTreeSet<String> {
    std::mem::take(&mut asks().dropped)
}

/// Called whenever what is wanted changes.
pub fn on_change(f: impl Fn() + Send + Sync + 'static) {
    asks().notify = Some(std::sync::Arc::new(f));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_held_listener_waits_is_told_once_and_opens_after_the_ok() {
        let told = Arc::new(AtomicUsize::new(0));
        let n = told.clone();
        on_change(move || {
            // Reading it back from the callback must not deadlock.
            let _ = wanted();
            n.fetch_add(1, Ordering::SeqCst);
        });
        assert!(!wait_for_ok("local-relay"), "nothing is held to begin with");
        hold(["local-relay", "network-visibility"]);
        assert!(held("local-relay") && wanted().is_empty(), "held, and nobody wants it yet");
        assert!(wait_for_ok("local-relay") && wait_for_ok("local-relay"));
        assert_eq!((wanted(), told.load(Ordering::SeqCst)), (vec!["local-relay".to_string()], 1));
        unwant("local-relay");
        assert_eq!((wanted().len(), told.load(Ordering::SeqCst)), (0, 2));
        assert!(wait_for_ok("network-visibility"));
        release(|id| id == "network-visibility");
        assert!(!wait_for_ok("network-visibility") && wanted().is_empty());
        assert!(held("local-relay"), "the other one still waits");
        release(|_| true);
    }
}
