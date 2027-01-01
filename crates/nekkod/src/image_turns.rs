//! Image-generation turns in the daemon (PF14): `chat:generateImage`, a port
//! of `generateImageTurn` (image-chat.ts) over the daemon's own model server
//! (`engine:generateImage`, model_server.rs).
//!
//! There is no agent loop: the prompt goes to a local image model and the
//! reply is the picture. It still lands in the transcript as a user message
//! and an assistant message (with the image and how it was made), and still
//! sends the turn events every surface listens for: `image_status` while the
//! model loads and generates, then `done` (or `error`), to the UI and through
//! `turn:notify` to the host. The transcript edits, the request and the
//! labels are `nekko_turn::variants`. Stop (`chat:abort`) stops waiting; the
//! model server may finish the image anyway and it is discarded.

use crate::routes::Ctx;
use nekko_js as js;
use nekko_loop::Cancel;
use nekko_turn::variants as v;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

fn validate_image_chat(session: &Value) -> Result<(), String> {
    // The window blocks Send on a copy; its other buttons must not write to one either.
    if nekko_cloud::records::home_of(session).is_some() {
        return Err("This chat is a copy from another computer. Make the picture there.".into());
    }
    if session.get("chatType").and_then(Value::as_str) != Some("image") {
        return Err("Choose an image chat before generating an image.".into());
    }
    // `assertHostExecution(sessionId, 'Image generation')`.
    if crate::worktrees::execution_mode(session) == "sandbox" {
        return Err("Image generation is unsupported in sandbox sessions. Use scoped container file and bash tools. No host fallback.".into());
    }
    Ok(())
}

fn admit(session: &mut Value, opts: &Value) -> Result<Option<v::ImageStart>, String> {
    validate_image_chat(session)?;
    let receipt = nekko_store::client_ids::client_message_id_of(opts.get("clientMessageId"));
    if nekko_store::client_ids::has_client_message_id(session.get("clientMessageIds"), receipt) {
        return Ok(None);
    }
    let started = v::start_image_turn(session, opts, nekko_js::now_ms(), random_seed())?;
    if let Some(id) = receipt {
        session["clientMessageIds"] =
            nekko_store::client_ids::remember_client_message_ids(session.get("clientMessageIds"), &[id.to_owned()]);
    }
    Ok(Some(started))
}

// Model discovery may have yielded to another window. Append to the current chat under its write lock.
fn admit_saved(
    store: &nekko_store::SessionStore,
    id: &str,
    opts: &Value,
) -> Result<(Value, Option<v::ImageStart>), String> {
    let mut started = None;
    let saved = store
        .admit_picture(id, |latest| {
            started = admit(latest, opts)?;
            Ok(started.is_some())
        })?
        .ok_or("That chat no longer exists.")?;
    Ok((saved, started))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// `randomInt(0, 2 ** 31 - 1)`.
fn random_seed() -> u64 {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    (u32::from_le_bytes(b) % 0x7fff_ffff) as u64
}

/// The reply when photos reach a model that can neither edit nor animate them.
const CANNOT_EDIT: &str =
    "This model can't change photos. Choose a model that edits photos, or send the prompt without a photo.";

#[derive(Default)]
pub struct ImageTurns {
    running: Mutex<HashMap<String, Cancel>>,
}

/// Leaves the running list when the turn ends, however it ends.
pub struct Running<'a>(&'a ImageTurns, String);
impl Drop for Running<'_> {
    fn drop(&mut self) {
        lock(&self.0.running).remove(&self.1);
    }
}

impl ImageTurns {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// `abortImageTurn`: stop waiting on this chat's image; true when there was one.
    pub fn abort(&self, session_id: &str) -> bool {
        match lock(&self.running).get(session_id) {
            Some(c) => {
                c.cancel();
                true
            }
            None => false,
        }
    }

    pub fn running_sessions(&self) -> Vec<String> {
        lock(&self.running).keys().cloned().collect()
    }

    /// Hold the chat for another media turn (a narration, voice_turns.rs), so
    /// Stop, the activity counts and Clear history treat it like an image turn.
    /// `None` when the chat is already making something.
    pub fn claim(&self, session_id: &str) -> Option<(Cancel, Running<'_>)> {
        let mut running = lock(&self.running);
        if running.contains_key(session_id) {
            return None;
        }
        let c = Cancel::default();
        running.insert(session_id.to_string(), c.clone());
        Some((c, Running(self, session_id.to_string())))
    }

    /// `generateImageTurn(opts)`.
    pub async fn generate(&self, ctx: &Ctx, opts: &Value) -> Result<Value, String> {
        if let Some(problem) = nekko_remote::phone_image::host_request_problem(opts) {
            return Err(format!("Invalid image request: {problem}"));
        }
        let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
        let say = |event: Value| ctx.hub.publish("agent:event", event, false);
        let fail = |message: &str| say(json!({ "type": "error", "sessionId": session_id, "message": message }));
        let (store, server) = (ctx.sessions_of(&session_id), ctx.server.clone());
        // Claim before loading: an earlier turn may have saved this receipt before releasing the slot.
        let Some((cancel, _running)) = self.claim(&session_id) else {
            return Err("This chat is already generating an image.".into());
        };
        let (st, id) = (store.clone(), session_id.clone());
        let session = tokio::task::spawn_blocking(move || st.meta(&id).map(|meta| Value::Object(meta.fields)))
            .await
            .map_err(|e| e.to_string())?;
        let Some(session) = session else {
            return Err("That chat no longer exists.".into());
        };
        validate_image_chat(&session)?;
        let model_id = opts["params"]["modelId"].as_str().unwrap_or_default();
        let model = ctx.library.find(model_id).await?;
        if !model.as_ref().is_some_and(nekko_remote::phone_image::eligible) {
            return Err("Choose an installed local image-generation model.".into());
        }
        // Another window may have switched Incognito during model lookup.
        let (st, id, request) = (store.clone(), session_id.clone(), opts.clone());
        let (mut session, started) =
            tokio::task::spawn_blocking(move || admit_saved(&st, &id, &request)).await.map_err(|e| e.to_string())??;
        let incognito = js::truthy(session.get("incognito"));
        let Some(started) = started else { return Ok(json!({ "duplicate": true })) };
        // What the reply says it was made at: an edit's own size, else the chat's.
        let mut params = opts.get("params").cloned().unwrap_or(json!({}));
        for k in ["width", "height"] {
            if let (Some(v), Some(p)) = (started.request.get(k), params.as_object_mut()) {
                p.insert(k.into(), v.clone());
            }
        }
        // A video model makes a clip at its own size (the chat's shape at about 832x480).
        let model_id = started.request.get("modelId").map(nekko_js::display).unwrap_or_default();
        let can = server.capabilities(&model_id).await;
        let video = can.iter().any(|c| c == "video");
        // Photos go only to a model that edits them or animates the first (decisions 0067
        // and 0069): the desktop asks first, but a phone reaches this turn directly.
        if started.request.get("refImages").is_some() && !can.iter().any(|c| c == "edit" || c == "video") {
            let message = CANNOT_EDIT;
            if let Some(Value::Array(list)) = session.get_mut("messages") {
                list.push(v::image_failure(false, message, nekko_js::now_ms()));
            }
            if incognito {
                store.hold_incognito(&Arc::new(Mutex::new(session)));
            } else {
                let (st, mut s) = (store.clone(), session);
                if let Ok(Err(e)) = tokio::task::spawn_blocking(move || st.save_turn(&mut s, None)).await {
                    eprintln!("nekkod: could not save an image turn: {e}");
                }
            }
            fail(message);
            return Ok(Value::Null);
        }
        if video {
            let num = |k: &str| params.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            let (w, h) = nekko_engine::launch::clip_size(num("width"), num("height"));
            if let Some(p) = params.as_object_mut() {
                p.insert("width".into(), json!(w));
                p.insert("height".into(), json!(h));
            }
        }
        let size = v::image_size(&params);
        let label =
            |stage: &str| if video { v::clip_stage_label(stage, &size) } else { v::image_stage_label(stage, &size) };
        say(
            json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label("generating") }),
        );
        let clock = std::time::Instant::now();
        let generated = {
            let mut on_stage = |stage: &str| {
                let kind = if stage.starts_with("step:") { "generating" } else { stage };
                say(json!({ "type": "image_status", "sessionId": session_id, "stage": kind, "label": label(stage) }));
            };
            tokio::select! {
                r = server.media_job(&started.request, video, &mut on_stage) => Some(r),
                _ = cancel.cancelled() => None,
            }
        };
        let stopped = generated.is_none() || cancel.is_cancelled();
        let (reply, ending) = match generated {
            Some(Ok(result)) if !stopped => {
                let make = if video { v::video_reply } else { v::image_reply };
                let mut reply =
                    make(&result, &params, &started.seed, clock.elapsed().as_millis() as u64, nekko_js::now_ms());
                if video {
                    reply["generated"]["video"]["requested"] = json!({
                        "width": started.request["width"], "height": started.request["height"]
                    });
                }
                let id = reply["id"].clone();
                (reply, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
            }
            Some(Err(e)) if !stopped => (
                v::image_failure(false, &e, nekko_js::now_ms()),
                json!({ "type": "error", "sessionId": session_id, "message": e }),
            ),
            _ => {
                let reply = v::image_failure(true, "Stopped.", nekko_js::now_ms());
                let id = reply["id"].clone();
                (reply, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
            }
        };
        if let Some(Value::Array(list)) = session.get_mut("messages") {
            list.push(reply);
        }
        // As sendChat does: prompts queued meanwhile (written straight to disk) survive this save.
        if incognito {
            store.hold_incognito(&Arc::new(Mutex::new(session)));
        } else {
            let (st, mut s) = (store.clone(), session);
            let saved = tokio::task::spawn_blocking(move || st.save_turn(&mut s, None)).await;
            if let Ok(Err(e)) = saved {
                eprintln!("nekkod: could not save an image turn: {e}");
            }
        }
        say(ending);
        Ok(Value::Null)
    }
}

#[test]
fn one_off_admission_preserves_intervening_writes_and_deduplicates_retries() {
    let root = tempfile::tempdir().unwrap();
    let store = nekko_store::SessionStore::new(root.path());
    let mut original = json!({"id":"s_img","chatType":"image","messages":[],"imageParams":{"steps":10}});
    store.save_whole(&mut original).unwrap();
    let opts =
        json!({"once":true,"clientMessageId":"a".repeat(32),"prompt":"cat","params":{"modelId":"other","steps":20}});
    store
        .update_if("s_img", |s| {
            s.insert("imageParams".into(), json!({"steps":30}));
            s.insert("messages".into(), json!([{"role":"user","content":"earlier"}]));
            Ok(true)
        })
        .unwrap();
    std::thread::scope(|scope| {
        let send = || admit_saved(&store, "s_img", &opts).unwrap().1.is_some();
        let first = scope.spawn(send);
        let retry = scope.spawn(send);
        assert_ne!(first.join().unwrap(), retry.join().unwrap());
    });
    let saved = store.get("s_img").unwrap();
    assert_eq!(saved["imageParams"]["steps"], 30);
    assert_eq!(saved["messages"].as_array().unwrap().len(), 2);
    assert_eq!(saved["messages"][0]["content"], "earlier");
    assert_eq!(saved["messages"][1]["content"], "cat");
    assert_eq!(saved["clientMessageIds"], json!(["a".repeat(32)]));
}

#[test]
fn incognito_photo_retry_reads_held_receipt_without_persisting_it() {
    let root = tempfile::tempdir().unwrap();
    let store = nekko_store::SessionStore::new(root.path());
    let mut session = json!({"id":"s_img","chatType":"image","messages":[]});
    store.save_whole(&mut session).unwrap();
    let opts =
        json!({"once":true,"clientMessageId":"a".repeat(32),"prompt":"cat","params":{"modelId":"other","steps":20}});
    assert!(!js::truthy(session.get("incognito")));
    store.set_options("s_img", &json!({"incognito":true})).unwrap();
    let (held, first) = admit_saved(&store, "s_img", &opts).unwrap();
    assert!(js::truthy(held.get("incognito")));
    assert!(first.is_some());
    assert!(admit_saved(&store, "s_img", &opts).unwrap().1.is_none());
    let mut retry = store.get("s_img").unwrap();
    assert!(admit(&mut retry, &opts).unwrap().is_none());
    assert_eq!(retry["messages"].as_array().unwrap().len(), 1);
    assert_eq!(store.photo_receipt_ids("s_img").unwrap()[0], opts["clientMessageId"]);
    assert_eq!(store.get_refs("s_img").unwrap()["clientMessageIds"][0], opts["clientMessageId"]);
    store.save_whole(&mut retry).unwrap();
    let reopened = nekko_store::SessionStore::new(root.path()).get("s_img").unwrap();
    assert!(reopened.get("clientMessageIds").is_none());
    assert_eq!(reopened["messages"], json!([]));
    store.set_options("s_img", &json!({"incognito":false})).unwrap();
    let after = nekko_store::SessionStore::new(root.path());
    assert_eq!(after.photo_receipt_ids("s_img").unwrap()[0], opts["clientMessageId"]);
    assert!(admit_saved(&after, "s_img", &opts).unwrap().1.is_none());
    assert_eq!(after.get("s_img").unwrap()["messages"].as_array().unwrap().len(), 1);
}
