//! Saved Voice, Photo and Video configurations for a paired phone
//! (spec/phone/voice-chats.md): `mediaConfigurations:apply(chatId, configId)`, and the writes to the saved list,
//! `:save(chatId, mode, name)`, `:setDefault(mode, configId | null)` and `:delete(configId)`.
//!
//! The writes touch `mediaConfigurations` and `defaultMediaConfigurations` of the active profile's settings (the
//! list a phone reads in `settings:get`) and nothing else, through one `settings:update` patch each. A save never
//! takes settings from the phone: it names the chat's own current settings, as the desktop's Save as configuration
//! does (`configParamsOf`), under the name the person typed. The phone gate has checked the shape and signed it.
//!
//! A phone never assembles a configuration's settings: this reads the computer's own list
//! (`settings.mediaConfigurations`) and writes the chat's settings through the same
//! `session:setOptions` the desktop's Saved list uses, so applying adds no permission. The mirror of
//! `configPatch` in `packages/shared/src/media-configurations.ts`: Voice keeps the chat's own settings
//! except its voice, which the configuration names or leaves at the default; Photo and Video merge
//! their settings over the chat's (Video leaves how the chat samples as it is, because its list holds
//! a model and a shape only). The phone gate (`nekko-remote/src/phone_media.rs`) has checked the shape.
//! A configuration for another kind of chat is refused, as the desktop never lists it there.

use crate::routes::Ctx;
use serde_json::{Map, Value, json};

pub const CHANNELS: &[&str] = &[
    "mediaConfigurations:apply",
    "mediaConfigurations:save",
    "mediaConfigurations:setDefault",
    "mediaConfigurations:delete",
];

/// The most configurations a mode keeps (`MAX_CONFIGURATIONS_PER_MODE`).
const PER_MODE: usize = 24;

/// A chat's settings before it has set any (`DEFAULT_VOICE_CHAT_PARAMS` and `DEFAULT_IMAGE_CHAT_PARAMS` in
/// `packages/shared/src/chat.ts`): what a configuration keeps for a setting the chat never touched.
fn default_params(mode: &str) -> Map<String, Value> {
    let v = if mode == "voice" {
        json!({
            "task": "narrate", "speed": 1, "style": "neutral", "format": "mp3", "skipCode": true, "pauseAtHeadings": true,
            "script": "write", "originalSound": "lower", "subtitles": "soft",
            "denoise": true, "removeFillers": true, "shortenPauses": true, "loudness": "podcast",
            "noiseStrength": "medium", "maxPause": 1, "highPass": false,
            "keepPitch": true, "speakers": true, "timestamps": true,
            "transcribeLanguage": "auto", "speakerCount": 0, "transcriptFiles": "both",
        })
    } else {
        json!({ "width": 1024, "height": 1024, "steps": 28, "cfgScale": 4.5, "seed": -1 })
    };
    v.as_object().cloned().unwrap_or_default()
}

/// `configParamsOf`: a chat's settings for `mode` in the form a configuration keeps (defaults filled in, only the
/// keys the mode holds, plain values only).
pub fn params_of_chat(mode: &str, session: &Value) -> Map<String, Value> {
    let mut all = default_params(mode);
    let own = session.get(if mode == "voice" { "voiceParams" } else { "imageParams" }).and_then(Value::as_object);
    all.extend(own.cloned().unwrap_or_default());
    nekko_remote::phone_media::params_of(mode, &Value::Object(all))
}

/// `cleanConfigurationName`: trimmed, runs of space made one, cut to 40 characters.
pub fn clean_name(name: &str) -> String {
    nekko_js::slice16(&nekko_js::fold_space(nekko_js::trim(name)), 40).to_string()
}

/// `newMediaConfigurationId`: the name as lowercase letters, digits and `-`, made unique among `taken`.
pub fn new_id(name: &str, taken: &[Value]) -> String {
    let mut base = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            base.push(c);
        } else if !base.ends_with('-') {
            base.push('-');
        }
    }
    let base = base.trim_matches('-');
    let base = if base.is_empty() { "configuration" } else { base };
    let used = |id: &str| taken.iter().any(|c| c["id"].as_str() == Some(id));
    let (mut id, mut n) = (base.to_string(), 2);
    while used(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "mediaConfigurations:apply" => apply(ctx, args).await,
        "mediaConfigurations:save" => save(ctx, args).await,
        "mediaConfigurations:setDefault" => set_default(ctx, args).await,
        "mediaConfigurations:delete" => delete(ctx, args).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// The chat type each configuration mode belongs to.
fn chat_type_of(mode: &str) -> &'static str {
    match mode {
        "voice" => "voice",
        "photo" => "image",
        _ => "video",
    }
}

fn mode_name(mode: &str) -> &'static str {
    match mode {
        "voice" => "Voice",
        "photo" => "Photo",
        _ => "Video",
    }
}

/// The session options that apply `config` to `session`: one key, `voiceParams` or `imageParams`.
pub fn patch_for(config: &Value, session: &Value) -> Result<Map<String, Value>, String> {
    let mode = config["mode"].as_str().unwrap_or_default();
    let params = nekko_remote::phone_media::params_of(mode, &config["params"]);
    let mut patch = Map::new();
    if mode == "voice" {
        // No voice in the configuration means the default voice, so the chat's own voice does not linger.
        let mut own = session.get("voiceParams").and_then(Value::as_object).cloned().unwrap_or_default();
        own.remove("voiceId");
        own.extend(params);
        patch.insert("voiceParams".into(), Value::Object(own));
    } else {
        let mut own = session.get("imageParams").and_then(Value::as_object).cloned().unwrap_or_default();
        // A clip configuration with no length means the usual one, so the chat's own does not linger.
        if mode == "video" {
            own.insert("videoFrames".into(), Value::Null);
        }
        own.extend(params);
        patch.insert("imageParams".into(), Value::Object(own));
    }
    Ok(patch)
}

async fn apply(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    if let Some(problem) = nekko_remote::phone_media::apply_problem(args) {
        return Err(format!("Invalid configuration request: {problem}"));
    }
    let (chat_id, config_id) = (args[0].as_str().unwrap_or_default(), args[1].as_str().unwrap_or_default());
    let (store, id) = (ctx.sessions_of(chat_id), chat_id.to_string());
    let session = tokio::task::spawn_blocking(move || store.meta(&id))
        .await
        .map_err(|e| e.to_string())?
        .map(nekko_store::Meta::into_value)
        .ok_or_else(|| "Session not found".to_string())?;
    let settings = crate::settings::of_chat(ctx, chat_id).await;
    let config = settings["mediaConfigurations"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["id"].as_str() == Some(config_id))
        .ok_or("That configuration no longer exists.")?;
    let mode = config["mode"].as_str().unwrap_or_default();
    if !["voice", "photo", "video"].contains(&mode) {
        return Err("That configuration is not one this chat can use.".into());
    }
    let kind = session.get("chatType").and_then(Value::as_str).unwrap_or_default();
    if kind != chat_type_of(mode) {
        return Err(format!("That configuration is for a {} chat.", mode_name(mode)));
    }
    let patch = patch_for(config, &session)?;
    let result = crate::routes::route(ctx, "session:setOptions", vec![json!(chat_id), Value::Object(patch)]).await?;
    if result.is_null() {
        return crate::routes::route(ctx, "session:get", vec![json!(chat_id)]).await;
    }
    Ok(result)
}

/// Two writes at once (two phones, a phone and a save) would each read the list, change it and put it back, and the
/// later would undo the earlier. One at a time.
static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The list and the stars as a phone reads them, after a write.
async fn written(ctx: &Ctx) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    Ok(json!({
        "mediaConfigurations": settings.get("mediaConfigurations").cloned().unwrap_or_else(|| json!([])),
        "defaultMediaConfigurations": settings.get("defaultMediaConfigurations").cloned().unwrap_or_else(|| json!({})),
    }))
}

fn refuse(problem: Option<&'static str>) -> Result<(), String> {
    match problem {
        Some(p) => Err(format!("Invalid configuration request: {p}")),
        None => Ok(()),
    }
}

async fn save(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    refuse(nekko_remote::phone_media::save_problem(args))?;
    let (chat_id, mode) = (args[0].as_str().unwrap_or_default(), args[1].as_str().unwrap_or_default());
    let name = clean_name(args[2].as_str().unwrap_or_default());
    if name.is_empty() {
        return Err("Invalid configuration request: name".into());
    }
    let (store, id) = (ctx.sessions_of(chat_id), chat_id.to_string());
    let session = tokio::task::spawn_blocking(move || store.meta(&id))
        .await
        .map_err(|e| e.to_string())?
        .map(nekko_store::Meta::into_value)
        .ok_or_else(|| "Session not found".to_string())?;
    let kind = session.get("chatType").and_then(Value::as_str).unwrap_or_default();
    if kind != chat_type_of(mode) {
        return Err(format!("That is not a {} chat.", mode_name(mode)));
    }
    let _one = WRITING.lock().await;
    let settings = crate::settings::current(ctx).await;
    let all = settings["mediaConfigurations"].as_array().cloned().unwrap_or_default();
    if all.iter().filter(|c| c["mode"].as_str() == Some(mode)).count() >= PER_MODE {
        return Err(format!("Keep up to {PER_MODE} configurations. Delete one to save another."));
    }
    let config = json!({
        "id": new_id(&name, &all), "name": name, "mode": mode, "params": params_of_chat(mode, &session),
    });
    let list: Vec<Value> = std::iter::once(config).chain(all).collect();
    crate::settings::update(ctx, json!({ "mediaConfigurations": list })).await?;
    written(ctx).await
}

async fn set_default(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    refuse(nekko_remote::phone_media::set_default_problem(args))?;
    let mode = args[0].as_str().unwrap_or_default();
    let _one = WRITING.lock().await;
    let settings = crate::settings::current(ctx).await;
    let mut stars = settings["defaultMediaConfigurations"].as_object().cloned().unwrap_or_default();
    match args[1].as_str() {
        // One default per mode: starring another moves it.
        Some(id) => {
            let known = settings["mediaConfigurations"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|c| c["id"].as_str() == Some(id) && c["mode"].as_str() == Some(mode));
            if !known {
                return Err("That configuration no longer exists.".into());
            }
            stars.insert(mode.to_string(), json!(id));
        }
        None => {
            stars.remove(mode);
        }
    }
    crate::settings::update(ctx, json!({ "defaultMediaConfigurations": stars })).await?;
    written(ctx).await
}

async fn delete(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    refuse(nekko_remote::phone_media::delete_problem(args))?;
    let id = args[0].as_str().unwrap_or_default();
    let _one = WRITING.lock().await;
    let settings = crate::settings::current(ctx).await;
    let all = settings["mediaConfigurations"].as_array().cloned().unwrap_or_default();
    let Some(gone) = all.iter().find(|c| c["id"].as_str() == Some(id)) else {
        return Err("That configuration no longer exists.".into());
    };
    let mode = gone["mode"].as_str().unwrap_or_default().to_string();
    let mut patch =
        json!({ "mediaConfigurations": all.iter().filter(|c| c["id"].as_str() != Some(id)).collect::<Vec<_>>() });
    // Deleting the starred one clears its star, as the desktop does.
    let mut stars = settings["defaultMediaConfigurations"].as_object().cloned().unwrap_or_default();
    if stars.get(&mode).and_then(Value::as_str) == Some(id) {
        stars.remove(&mode);
        patch["defaultMediaConfigurations"] = Value::Object(stars);
    }
    crate::settings::update(ctx, patch).await?;
    written(ctx).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_voice_configuration_keeps_the_chats_settings_but_not_its_voice() {
        let session = json!({ "voiceParams": { "task": "narrate", "voiceId": "kokoro:af_heart", "speed": 1.5, "format": "wav" } });
        let config =
            json!({ "mode": "voice", "params": { "task": "edit", "denoise": true, "path": "/secret", "speed": 1.25 } });
        let patch = patch_for(&config, &session).unwrap();
        assert_eq!(
            patch["voiceParams"],
            json!({ "task": "edit", "speed": 1.25, "format": "wav", "denoise": true }),
            "the voice goes, unknown keys never arrive"
        );
        let named = json!({ "mode": "voice", "params": { "voiceId": "Samantha" } });
        assert_eq!(patch_for(&named, &session).unwrap()["voiceParams"]["voiceId"], "Samantha");
    }

    #[test]
    fn a_save_keeps_the_chats_settings_for_its_mode_and_names_them_like_the_desktop() {
        let voice =
            json!({ "voiceParams": { "speed": 1.25, "voiceId": "Samantha", "path": "/secret", "format": "wav" } });
        let kept = params_of_chat("voice", &voice);
        assert_eq!(kept["speed"], 1.25);
        assert_eq!(kept["voiceId"], "Samantha");
        assert_eq!(kept["task"], "narrate", "a setting the chat never touched keeps its default");
        assert!(!kept.contains_key("path"), "no key a configuration does not hold");
        let photo =
            json!({ "imageParams": { "modelId": "image/flux", "width": 1344, "steps": 4, "outputPath": "/x" } });
        assert_eq!(
            Value::Object(params_of_chat("photo", &photo)),
            json!({ "modelId": "image/flux", "width": 1344, "height": 1024, "steps": 4, "cfgScale": 4.5, "seed": -1 })
        );
        assert_eq!(
            Value::Object(params_of_chat("video", &photo)),
            json!({ "modelId": "image/flux", "width": 1344, "height": 1024 }),
            "a Video configuration holds a model, a shape and a length only"
        );
        assert_eq!(clean_name("  Warm \t  reading  "), "Warm reading");
        assert_eq!(clean_name(&"x".repeat(60)).len(), 40);
        let taken = [json!({ "id": "warm" }), json!({ "id": "warm-2" })];
        assert_eq!(new_id("Warm", &taken), "warm-3");
        assert_eq!(new_id(" Café au lait! ", &taken), "caf-au-lait");
        assert_eq!(new_id("声", &taken), "configuration");
    }

    #[test]
    fn photo_and_video_merge_over_the_chats_image_settings() {
        let session = json!({ "imageParams": { "modelId": "a", "width": 1024, "height": 1024, "steps": 28, "cfgScale": 4.5, "seed": 7 } });
        let video = json!({ "mode": "video", "params": { "modelId": "wan", "width": 832, "height": 480, "steps": 99, "outputPath": "/x" } });
        assert_eq!(
            patch_for(&video, &session).unwrap()["imageParams"],
            json!({ "modelId": "wan", "width": 832, "height": 480, "steps": 28, "cfgScale": 4.5, "seed": 7, "videoFrames": null }),
            "a Video configuration holds a model, a shape and a length only"
        );
        let long = json!({ "mode": "video", "params": { "modelId": "wan", "videoFrames": 81 } });
        assert_eq!(patch_for(&long, &session).unwrap()["imageParams"]["videoFrames"], 81);
        let set = json!({ "imageParams": { "videoFrames": 81 } });
        assert!(
            patch_for(&video, &set).unwrap()["imageParams"]["videoFrames"].is_null(),
            "no length means the usual one"
        );
        let photo = json!({ "mode": "photo", "params": { "steps": 4, "cfgScale": 1.5 } });
        assert_eq!(patch_for(&photo, &json!({})).unwrap()["imageParams"], json!({ "steps": 4, "cfgScale": 1.5 }));
    }
}
