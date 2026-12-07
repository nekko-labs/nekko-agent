//! Plugins (`plugins:*`, #4324, decision 0157): the engine owns them, so the
//! desktop, the CLI and later the phones all go through these channels.
//!
//! - `plugins:list()` → every installed plugin.
//! - `plugins:inspect({ path } | { data })` → what installing would do: level and why,
//!   signature, what an update asks for that the installed version did not, and the
//!   fingerprint to approve with. `data` is the package as base64, for clients that
//!   are not on this computer.
//! - `plugins:install({ path } | { data }, approve?)` → `{ status: "installed" | "updated" |
//!   "unchanged" | "needsApproval", … }`. A new plugin, or an update that asks for more,
//!   needs `approve` set to the fingerprint the person was shown.
//! - `plugins:setEnabled(id, on)`, `plugins:remove(id)`.
//!
//! Contributions (skills, hooks, connectors, themes, surfaces) are applied by
//! the issues that follow (#4325 and on); nothing here runs plugin code.

use crate::routes::Ctx;
use base64::Engine as _;
use nekko_plugins::{Package, Store, read_package};
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

pub const CHANNELS: &[&str] =
    &["plugins:list", "plugins:inspect", "plugins:install", "plugins:setEnabled", "plugins:remove"];

/// One store change at a time, from any client.
static LOCK: Mutex<()> = Mutex::new(());

/// Packages are small (20 MB at most); base64 adds a third.
const MAX_DATA_CHARS: usize = 28 * 1024 * 1024;

fn package(arg: Option<&Value>) -> Result<Package, String> {
    let obj = arg.and_then(Value::as_object).ok_or("give the package as { path } or { data }")?;
    let joined = |errors: Vec<String>| errors.join("\n");
    if let Some(path) = obj.get("path").and_then(Value::as_str) {
        let file = std::fs::File::open(Path::new(path)).map_err(|e| format!("{path} could not be opened: {e}"))?;
        return read_package(std::io::BufReader::new(file), &[]).map_err(joined);
    }
    if let Some(data) = obj.get("data").and_then(Value::as_str) {
        if data.len() > MAX_DATA_CHARS {
            return Err("the package is larger than 20 MB".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "the package data is not base64".to_string())?;
        return read_package(std::io::Cursor::new(bytes), &[]).map_err(joined);
    }
    Err("give the package as { path } or { data }".into())
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn route_blocking(data_dir: &Path, channel: &str, args: &[Value]) -> Result<Value, String> {
    let store = Store::new(data_dir);
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let id = || args.first().and_then(Value::as_str).map(str::to_string).ok_or("give the plugin's id");
    match channel {
        "plugins:list" => to_value(store.list()?),
        "plugins:inspect" => to_value(store.inspect(&package(args.first())?)?),
        "plugins:install" => {
            let approve = args.get(1).and_then(Value::as_str);
            to_value(store.install(&package(args.first())?, approve)?)
        }
        "plugins:setEnabled" => {
            let on = args.get(1).and_then(Value::as_bool).ok_or("say whether to turn it on (true) or off (false)")?;
            to_value(store.set_enabled(&id()?, on)?)
        }
        "plugins:remove" => to_value(store.remove(&id()?)?),
        other => Err(format!("{other} is not a plugins channel")),
    }
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let (dir, channel, args) = (ctx.workspace.data_dir().to_path_buf(), channel.to_string(), args.to_vec());
    tokio::task::spawn_blocking(move || route_blocking(&dir, &channel, &args)).await.map_err(|e| e.to_string())?
}
