//! Fleet setup asked for from a phone (#5794): `fleet:openSetup` has the
//! desktop app open Fleet's guided setup on this computer. It carries nothing
//! and changes nothing: the person sets Fleet up here, on the screen.
//!
//! The daemon can't see the desktop app, so it asks with an event and waits
//! for the app to say what it showed (`fleet:setupShown`). With nobody at the
//! computer the window opens; with someone there, or when that can't be told,
//! they get a notification and nothing takes over their screen.

use crate::routes::Ctx;
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::oneshot;

pub const CHANNELS: &[&str] = &["fleet:openSetup", "fleet:setupShown"];
/// The desktop app's main process listens for this.
pub const EVENT: &str = "fleet:setupAsked";
/// No key, mouse or touch for this long counts as nobody being there.
const AWAY_SECS: f64 = 60.0;
const ANSWER_WITHIN: Duration = Duration::from_secs(5);
const NO_APP: &str = "Nekko Agent’s window isn’t running on that computer. Open it there, then try again.";
const MUTED: &str = "Someone is using that computer and its notifications are off. Open Fleet there to set it up.";

static NEXT: AtomicU64 = AtomicU64::new(1);
/// The one request waiting for the app. A newer one replaces it.
static WAITING: Mutex<Option<(u64, oneshot::Sender<String>)>> = Mutex::new(None);

fn waiting() -> std::sync::MutexGuard<'static, Option<(u64, oneshot::Sender<String>)>> {
    WAITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the window may open by itself: only when nobody is known to be there.
/// A computer whose input can't be read (`headless`) doesn't say.
fn may_open(activity: &Value) -> bool {
    activity["userActive"] == json!(false) && activity["headless"] == json!(false)
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if channel == "fleet:setupShown" {
        let (id, shown) = (args.first().and_then(Value::as_u64), args.get(1).and_then(Value::as_str));
        let mut slot = waiting();
        if let (Some(id), Some(shown)) = (id, shown)
            && slot.as_ref().is_some_and(|(asked, _)| *asked == id)
            && let Some((_, tx)) = slot.take()
        {
            let _ = tx.send(shown.to_string());
        }
        return Ok(Value::Null);
    }
    let activity = serde_json::to_value(crate::activity::state(ctx, AWAY_SECS).await).unwrap_or(Value::Null);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    *waiting() = Some((id, tx));
    ctx.hub.publish(EVENT, json!({ "id": id, "open": may_open(&activity) }), false);
    match tokio::time::timeout(ANSWER_WITHIN, rx).await {
        Ok(Ok(shown)) if shown == "window" || shown == "notice" => Ok(json!({ "shown": shown })),
        Ok(Ok(_)) => Err(MUTED.into()),
        _ => Err(NO_APP.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_opens_only_when_nobody_is_known_to_be_there() {
        assert!(may_open(&json!({ "userActive": false, "headless": false })));
        assert!(!may_open(&json!({ "userActive": true, "headless": false })));
        assert!(!may_open(&json!({ "userActive": false, "headless": true })), "can't tell: a notification");
        assert!(!may_open(&Value::Null));
    }
}
