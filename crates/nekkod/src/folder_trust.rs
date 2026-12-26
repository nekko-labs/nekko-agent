//! Trusting a chat's folder to bring its own Claude Code settings, from the
//! chat that left them out (`nekko_harness::review_folder_settings`).
//!
//! - `claude:folderTrust(sessionId?)`: the chat's folders waiting for an
//!   answer, each with the files that could run programs, and every folder the
//!   profile trusts. `waiting` is null when the chat's folders can't be read.
//! - `claude:trustFolder(sessionId?, folder, on)`: trust one that is waiting,
//!   or stop trusting one. The next message launches Claude Code accordingly.
//!
//! Person-level (routes/inventory.rs): an agent, an API token or a phone can't
//! answer for the user. Only a folder the chat is waiting on can be trusted, so
//! the answer is always about something the user was shown.

use crate::routes::Ctx;
use nekko_harness::{TrustedFolders, UntrustedFolder};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const CHANNELS: &[&str] = &["claude:folderTrust", "claude:trustFolder"];

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let chat = args.first().and_then(Value::as_str).filter(|c| !c.is_empty()).map(str::to_string);
    let dir = match &chat {
        Some(chat) => ctx.profiles.stores_of(chat).scope.dir().to_path_buf(),
        None => ctx.profiles.active_stores().1.scope.dir().to_path_buf(),
    };
    let launch = match &chat {
        Some(chat) => launch_of(ctx, chat).await?,
        None => None,
    };
    let change = match channel {
        "claude:trustFolder" => {
            let folder = args.get(1).and_then(Value::as_str).ok_or("claude:trustFolder needs a folder")?;
            let on = args.get(2).and_then(Value::as_bool).ok_or("claude:trustFolder needs true or false")?;
            Some((PathBuf::from(folder), on))
        }
        _ => None,
    };
    tokio::task::spawn_blocking(move || answer(&dir, launch, change)).await.map_err(|e| e.to_string())?
}

/// What a Claude Code launch for a chat reads settings from.
struct Launch {
    cwd: PathBuf,
    add_dirs: Vec<PathBuf>,
    config_dir: Option<PathBuf>,
}

/// `None` for a chat with no folder, or one that can't be read here (incognito,
/// another computer's).
async fn launch_of(ctx: &Ctx, chat: &str) -> Result<Option<Launch>, String> {
    let mut folders = ctx.turns.reachable_folders(chat).into_iter();
    let Some(cwd) = folders.next() else { return Ok(None) };
    let provider = ctx.sessions_of(chat).meta(chat).and_then(|m| m.into_value().get("providerId").cloned());
    let settings = crate::settings::of_chat(ctx, chat).await;
    let account = settings
        .get("providers")
        .and_then(Value::as_array)
        .and_then(|ps| ps.iter().find(|p| provider.is_some() && p.get("id") == provider.as_ref()))
        .and_then(crate::harness::provider_account);
    let config_dir = nekko_harness::account_config_dir(account)?;
    Ok(Some(Launch { add_dirs: folders.filter(|f| *f != cwd).collect(), cwd, config_dir }))
}

fn answer(dir: &Path, launch: Option<Launch>, change: Option<(PathBuf, bool)>) -> Result<Value, String> {
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut trusted = TrustedFolders::read(dir);
    let waiting = |trusted: &TrustedFolders| -> Vec<UntrustedFolder> {
        launch.as_ref().map_or_else(Vec::new, |l| {
            nekko_harness::review_folder_settings(&l.cwd, &l.add_dirs, l.config_dir.as_deref(), trusted)
        })
    };
    if let Some((folder, on)) = change {
        if on && !waiting(&trusted).iter().any(|w| w.folder == folder) {
            return Err("That folder isn't waiting to be trusted in this chat.".into());
        }
        trusted.set(dir, &folder, on).map_err(|e| format!("Could not save your answer: {e}"))?;
    }
    let waiting: Vec<Value> =
        waiting(&trusted).iter().map(|w| json!({ "folder": w.folder, "files": w.files })).collect();
    Ok(json!({ "waiting": launch.is_some().then_some(waiting), "trusted": trusted.folders() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_folder_the_chat_waits_on_can_be_trusted() {
        let tmp = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        let (repo, config, data) = (root.join("repo"), root.join("config"), root.join("data"));
        for d in [repo.join(".git"), repo.join(".claude"), config.clone(), data.clone()] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(repo.join(".claude/settings.json"), r#"{"env":{"A":"1"}}"#).unwrap();
        let launch = || Some(Launch { cwd: repo.clone(), add_dirs: vec![], config_dir: Some(config.clone()) });

        let asked = answer(&data, launch(), None).unwrap();
        assert_eq!(asked["waiting"][0]["folder"], json!(repo));
        assert_eq!(asked["waiting"][0]["files"], json!([repo.join(".claude/settings.json")]));
        for other in [root.clone(), root.join("elsewhere")] {
            assert!(answer(&data, launch(), Some((other, true))).is_err());
        }
        assert!(answer(&data, None, Some((repo.clone(), true))).is_err(), "no chat was shown it");

        let done = answer(&data, launch(), Some((repo.clone(), true))).unwrap();
        assert_eq!(done["waiting"], json!([]));
        assert_eq!(done["trusted"].as_array().unwrap().len(), 1);
        // Taken back from Settings, where no chat is open.
        let name = PathBuf::from(done["trusted"][0].as_str().unwrap());
        assert_eq!(answer(&data, None, Some((name, false))).unwrap()["trusted"], json!([]));
        assert_eq!(answer(&data, launch(), None).unwrap()["waiting"].as_array().unwrap().len(), 1);
    }
}
