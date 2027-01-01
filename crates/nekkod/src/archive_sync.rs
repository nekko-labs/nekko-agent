//! Local archive/restore decisions should not wait for the next periodic cloud pass.

use nekko_store::SessionStore;
use std::future::Future;
use std::time::Duration;

/// Coalesce bulk archive operations into a quick pass. A mutation during a pass
/// leaves one more pass queued. The notifier runs after the store's cascade.
pub fn start<F, Fut>(store: &SessionStore, sync: F)
where
    F: Fn() -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send,
{
    // A profile's Cloud is opened from plain (non-async) code too, such as the
    // registry's tests. The daemon always runs inside its runtime, where this starts.
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    store.set_archive_notifier(move || {
        let _ = tx.try_send(());
    });
    runtime.spawn(async move {
        while rx.recv().await.is_some() {
            tokio::time::sleep(Duration::from_millis(100)).await;
            while rx.try_recv().is_ok() {}
            sync().await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[tokio::test]
    async fn local_archives_and_restores_queue_a_coalesced_pass_not_other_options_or_remote_writes() {
        let dir = std::env::temp_dir().join(format!("nekko-archive-sync-{}", std::process::id()));
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        start(&store, move || {
            let seen = seen.clone();
            async move {
                seen.fetch_add(1, Ordering::SeqCst);
            }
        });
        store.set_options(&id, &json!({"title":"renamed"})).unwrap();
        store
            .update_if(&id, |s| {
                s.insert("archivedAt".into(), json!(1));
                Ok(true)
            })
            .unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(count.load(Ordering::SeqCst), 0);
        store.set_options(&id, &json!({"archivedAt":null})).unwrap();
        store.set_options(&id, &json!({"archivedAt":2})).unwrap();
        tokio::time::timeout(Duration::from_secs(3), async {
            while count.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(count.load(Ordering::SeqCst), 1);
        drop(store);
        std::fs::remove_dir_all(dir).ok();
    }
}
