//! A person's customizations as one document (#4335, `nekko_plugins::style`).
//!
//! `customizations:get` answers the whole document: the pieces, placements and
//! arrangement from `customizations.json`, and the theme and rail from
//! `settings.json`. `customizations:update` takes any of those fields and
//! writes each where it lives. `plugins:exportStyle` writes the pieces and a
//! theme as a Style plugin, and `plugins:exportPrompt` one saved prompt. Every change is announced as
//! `customizations:changed`, so every window and app follows.

use crate::routes::Ctx;
use nekko_plugins::style;
use serde_json::{Value, json};
use std::sync::Mutex;

pub const CHANNELS: &[&str] =
    &["customizations:get", "customizations:update", "plugins:exportStyle", "plugins:exportPrompt"];

/// The event every client follows the document by.
pub const CHANGED: &str = "customizations:changed";

/// One write to `customizations.json` at a time.
pub(crate) static LOCK: Mutex<()> = Mutex::new(());

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

async fn document(stores: &crate::profiles::ProfileStores) -> Result<Value, String> {
    let dir = stores.scope.dir().to_path_buf();
    let local = blocking(move || style::load(&dir)).await?;
    let settings = crate::settings::route(&stores.settings, "settings:get", &[]).await?;
    Ok(style::document(&local, &settings))
}

fn version_now() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    style::export_version(now)
}

/// An exported package as the client saves it.
fn exported((id, bytes): (String, Vec<u8>)) -> Result<Value, String> {
    use base64::Engine as _;
    let file = format!("{}.nekko", id.trim_start_matches("local."));
    Ok(json!({ "id": id, "fileName": file, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let (_, stores) = ctx.profiles.active_stores();
    let dir = stores.scope.dir().to_path_buf();
    match channel {
        "customizations:get" => document(&stores).await,
        // [patch]: any of pieces, theme, nav, placements, layout, composerStyle, agentsView.
        "customizations:update" => {
            let patch = args.first().cloned().unwrap_or(Value::Null);
            if !patch.is_object() {
                return Err("give the fields to change".into());
            }
            if let Some(s) = style::settings_patch(&patch) {
                crate::settings::route(&stores.settings, "settings:update", &[s]).await?;
            }
            if ["pieces", "placements", "layout", "composerStyle", "agentsView", "fleetCanvas"]
                .iter()
                .any(|k| patch.get(*k).is_some())
            {
                let p = patch.clone();
                blocking(move || {
                    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
                    style::update(&dir, &p)
                })
                .await??;
            }
            let doc = document(&stores).await?;
            ctx.hub.publish(CHANGED, doc.clone(), false);
            // The profile's other devices follow now, not at the next timer pass.
            let cloud = stores.cloud.clone();
            tokio::spawn(async move { cloud.profile_changed().await });
            Ok(doc)
        }
        // [{ name, theme?, author? }] -> { id, fileName, data (base64) }
        "plugins:exportStyle" => {
            let opts: style::ExportOptions = serde_json::from_value(args.first().cloned().unwrap_or_default())
                .map_err(|_| "give the export a name")?;
            let local = blocking(move || style::load(&dir)).await?;
            exported(style::export(&local.pieces.unwrap_or_default(), &opts, &version_now())?)
        }
        // [{ name, text }] -> { id, fileName, data (base64) }
        "plugins:exportPrompt" => {
            let prompt: style::PromptExport = serde_json::from_value(args.first().cloned().unwrap_or_default())
                .map_err(|_| "give the prompt's name and text")?;
            exported(style::export_prompt(&prompt, &version_now())?)
        }
        other => Err(format!("{other} is not a customizations channel")),
    }
}
