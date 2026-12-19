//! Saved Voice, Photo and Video configurations for a paired phone
//! (spec/phone/voice-chats.md): `mediaConfigurations:apply(chatId, configId)`.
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

pub const CHANNELS: &[&str] = &["mediaConfigurations:apply"];

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "mediaConfigurations:apply" => apply(ctx, args).await,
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
    fn photo_and_video_merge_over_the_chats_image_settings() {
        let session = json!({ "imageParams": { "modelId": "a", "width": 1024, "height": 1024, "steps": 28, "cfgScale": 4.5, "seed": 7 } });
        let video = json!({ "mode": "video", "params": { "modelId": "wan", "width": 832, "height": 480, "steps": 99, "outputPath": "/x" } });
        assert_eq!(
            patch_for(&video, &session).unwrap()["imageParams"],
            json!({ "modelId": "wan", "width": 832, "height": 480, "steps": 28, "cfgScale": 4.5, "seed": 7 }),
            "a Video configuration holds a model and a shape only"
        );
        let photo = json!({ "mode": "photo", "params": { "steps": 4, "cfgScale": 1.5 } });
        assert_eq!(patch_for(&photo, &json!({})).unwrap()["imageParams"], json!({ "steps": 4, "cfgScale": 1.5 }));
    }
}
