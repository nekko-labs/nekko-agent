//! Pointing other apps at Nekko by writing their own config files (#3774; the
//! writer framework is `nekko-appconfig`): `appconfig:status`, `appconfig:plan`
//! and `appconfig:apply`.
//!
//! The renderer never sees the Model Server's key or a config file's text. It
//! names an app and an action (`use-nekko`, `enable-gateway`, `undo:<action>`)
//! and options, gets back a plan with a masked diff, and applies the same plan
//! by its fingerprint. File IO runs here, on a blocking thread.
//!
//! Another app is one `nekko_appconfig::Adapter` added to [`adapter`], plus its
//! request in [`request_for`].

use crate::library::engine_settings;
use crate::routes::Ctx;
use nekko_appconfig::{
    Adapter, Env, codex::Codex, droid::Droid, hermes::Hermes, omp::OhMyPi, openclaw::OpenClaw, opencode::OpenCode,
    pi::Pi, qwen::Qwen,
};
use serde_json::{Value, json};
use std::path::PathBuf;

/// The Model Server's port when settings do not say (`ENGINE_PORT_DEFAULT` in shared/models.ts).
const DEFAULT_PORT: u64 = 11500;

pub const CHANNELS: &[&str] = &["appconfig:status", "appconfig:plan", "appconfig:apply"];

/// The apps Nekko can configure.
pub fn adapter(app: &str) -> Option<&'static dyn Adapter> {
    match app {
        "openclaw" => Some(&OpenClaw),
        "codex" => Some(&Codex),
        "opencode" => Some(&OpenCode),
        "hermes" => Some(&Hermes),
        "droid" => Some(&Droid),
        "pi" => Some(&Pi),
        "oh-my-pi" => Some(&OhMyPi),
        "qwen-code" => Some(&Qwen),
        _ => None,
    }
}

fn text(args: &[Value], i: usize) -> String {
    args.get(i).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// What the Model Server offers an app: its address, key and chat models.
pub(crate) struct ModelServerView {
    pub(crate) request: Value,
    pub(crate) running: bool,
    pub(crate) models: usize,
}

pub(crate) async fn model_server_view(ctx: &Ctx, options: &Value) -> ModelServerView {
    let settings = engine_settings(&crate::settings::current(ctx).await);
    let port = settings.get("port").and_then(Value::as_u64).unwrap_or(DEFAULT_PORT);
    let key = settings.get("apiKey").and_then(Value::as_str).map(str::trim).filter(|k| !k.is_empty());
    let listed = ctx.server.model.router_models().await;
    let models: Vec<Value> = listed
        .get("data")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                // Chat models only: a picture or embedding model is no use as OpenClaw's model.
                .filter(|m| matches!(m.get("modality").and_then(Value::as_str), None | Some("chat") | Some("vision")))
                .map(|m| {
                    json!({
                        "id": m.get("id"),
                        "name": m.get("name"),
                        "contextWindow": m.get("max_context_length"),
                        "vision": m.get("input_modalities").and_then(Value::as_array)
                            .is_some_and(|i| i.iter().any(|x| x == "image")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let mut request = json!({
        // OpenClaw runs on this computer, so loopback is the address even when the server also listens on the network.
        "baseUrl": format!("http://127.0.0.1:{port}/v1"),
        "models": models,
        "makeDefault": options.get("makeDefault").and_then(Value::as_bool).unwrap_or(false),
    });
    if let Some(k) = key {
        request["apiKey"] = json!(k);
    }
    if let Some(m) = options.get("defaultModel").and_then(Value::as_str) {
        request["defaultModel"] = json!(m);
    }
    ModelServerView { request, running: ctx.server.model.is_running(), models: models.len() }
}

/// The request an adapter's action takes, and plain notes for the dialog.
async fn request_for(ctx: &Ctx, app: &str, action: &str, options: &Value) -> Result<(Value, Vec<String>), String> {
    match (app, action) {
        // Every app's `use-nekko` takes the Model Server's address, key and chat models.
        (app, "use-nekko") if adapter(app).is_some() => {
            let label = adapter(app).map_or("the app", |a| a.label());
            let view = model_server_view(ctx, options).await;
            let mut notes = Vec::new();
            if view.models == 0 {
                return Err(format!(
                    "Nekko's Model Server has no models yet, so {label} would have nothing to use. Download or load a model first."
                ));
            }
            if !view.running {
                notes.push(format!(
                    "The Model Server is not running right now. {label} will get connection errors until you start it."
                ));
            }
            Ok((view.request, notes))
        }
        _ => Ok((json!({}), Vec::new())),
    }
}

fn env() -> Env {
    Env::system()
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let app = text(args, 0);
    if adapter(&app).is_none() {
        return Err(format!("Nekko does not set up {app}."));
    }
    let dir: PathBuf = ctx.workspace.data_dir().join("app-config");
    match channel {
        "appconfig:status" => {
            let view = model_server_view(ctx, &json!({})).await;
            let mut status =
                tokio::task::spawn_blocking(move || nekko_appconfig::status(adapter_ref(&app), &env(), &dir))
                    .await
                    .map_err(|e| e.to_string())?;
            status["modelServer"] = json!({ "running": view.running, "models": view.models });
            Ok(status)
        }
        "appconfig:plan" | "appconfig:apply" => {
            let action = text(args, 1);
            let options = args.get(2).cloned().unwrap_or(Value::Null);
            let fingerprint = args.get(3).and_then(Value::as_str).map(str::to_string);
            let (request, notes) = request_for(ctx, &app, &action, &options).await?;
            let apply = channel == "appconfig:apply";
            tokio::task::spawn_blocking(move || {
                let adapter = adapter_ref(&app);
                if apply {
                    nekko_appconfig::apply(adapter, &env(), &dir, &action, &request, fingerprint.as_deref())
                        .map(|done| done.to_json())
                } else {
                    nekko_appconfig::plan(adapter, &env(), &dir, &action, &request).map(|plan| {
                        let mut view = plan.to_json();
                        view["notes"] = json!(notes);
                        view
                    })
                }
            })
            .await
            .map_err(|e| e.to_string())?
        }
        other => Err(format!("{other} is not an app-config channel")),
    }
}

fn adapter_ref(app: &str) -> &'static dyn Adapter {
    adapter(app).expect("checked before the blocking call")
}
