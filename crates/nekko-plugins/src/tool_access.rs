//! What a plugin with `tools:run` may reach (decision 0033, #4334).
//!
//! The person picks the folders a plugin's tool runs may use and whether each
//! run asks first. A plugin never picks them itself: these are set from
//! Settings or the CLI, never through the plugin's bridge. Runs start at
//! **Ask** (every run asks), whatever the person's chat default is, and never
//! go past **Guardrails** (only risky runs ask): a plugin has no YOLO.
//!
//! Folders that hold credentials or Nekko's own data can't be picked, and a
//! path that looks like a credential is refused even inside a picked folder.

use crate::checks::is_plugin_id;
use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The agent tools a plugin may run: files and the shell. No MCP tools, no
/// background processes, no browser.
pub const RUNNABLE_TOOLS: &[&str] = &["read_file", "write_file", "edit_file", "list_dir", "glob", "grep", "bash"];

/// How many folders one plugin may be given.
pub const MAX_FOLDERS: usize = 20;

const FILE: &str = "tool-access.json";

/// Folders under the home folder that hold credentials or other apps' secrets.
/// Also where a written file starts itself (LaunchAgents, Startup under
/// AppData, PATH folders like ~/bin and ~/.local/bin) and where other apps keep
/// logins and cookies (#4337).
const SECRET_DIRS: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".config",
    ".kube",
    ".docker",
    ".nekko",
    ".claude",
    ".local",
    ".mozilla",
    "bin",
    "Library/Keychains",
    "Library/LaunchAgents",
    "Library/Application Support",
    "Library/Cookies",
    "Library/Mail",
    "Library/Messages",
    "AppData",
];

/// Whether each run asks first (`ask`, where every plugin starts) or only
/// the runs the guardrails flag (`guardrails`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunPolicy {
    #[default]
    Ask,
    Guardrails,
}

/// One plugin's tool access, as the person set it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolAccess {
    pub folders: Vec<String>,
    pub policy: RunPolicy,
}

/// Whether `path` names a file that commonly holds a credential.
pub fn secret_path(path: &str) -> bool {
    let lower = path.replace('\\', "/").to_ascii_lowercase();
    lower.split('/').any(|part| {
        matches!(
            part,
            ".ssh"
                | ".aws"
                | ".gnupg"
                | ".netrc"
                | ".npmrc"
                | ".pypirc"
                | ".pgpass"
                | ".git-credentials"
                | "credentials.json"
                | "credentials"
        ) || part == ".env"
            || part.starts_with(".env.")
            || part.starts_with("id_rsa")
            || part.starts_with("id_ed25519")
            || part.starts_with("id_ecdsa")
            || part.ends_with(".pem")
            || part.ends_with(".p12")
            || part.ends_with(".key")
    })
}

/// Why `folder` can't be given to a plugin, or None when it can. `folder` must
/// already be resolved (absolute, links followed).
pub fn refused_folder(folder: &Path, home: Option<&Path>, data_dir: &Path) -> Option<String> {
    let shown = folder.display();
    if folder.parent().is_none() {
        return Some(format!("{shown} is the whole disk"));
    }
    let data = std::fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    if folder.starts_with(&data) || data.starts_with(folder) {
        return Some(format!("{shown} holds Nekko's own data"));
    }
    if let Some(home) = home {
        let home = std::fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
        if home.starts_with(folder) {
            return Some(format!("{shown} is your home folder or above it"));
        }
        // Windows keeps the temporary folder under AppData. Like `/tmp`
        // elsewhere it holds no logins and starts nothing, so a folder in it
        // is not one of AppData's secrets; the other secret folders still are.
        let temp = home.join("AppData").join("Local").join("Temp");
        for d in SECRET_DIRS {
            if *d == "AppData" && folder.starts_with(&temp) {
                continue;
            }
            let secret = home.join(d);
            if folder.starts_with(&secret) || secret.starts_with(folder) {
                return Some(format!("{shown} holds credentials or other apps' settings"));
            }
        }
    }
    if secret_path(&folder.to_string_lossy()) {
        return Some(format!("{shown} looks like it holds credentials"));
    }
    None
}

impl Store {
    fn access_file(&self, id: &str) -> PathBuf {
        self.root().join(id).join(FILE)
    }

    /// The folders and policy the person gave a plugin; none until they pick.
    pub fn tool_access(&self, id: &str) -> ToolAccess {
        if !is_plugin_id(id) {
            return ToolAccess::default();
        }
        std::fs::read_to_string(self.access_file(id))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    /// Sets a plugin's tool access. Only for an installed plugin that was
    /// granted `tools:run`; every folder must exist and be one a plugin may
    /// have. Kept with the plugin, so an update keeps it and removal drops it.
    pub fn set_tool_access(&self, id: &str, access: &ToolAccess, home: Option<&Path>) -> Result<ToolAccess, String> {
        let p = self.list()?.into_iter().find(|p| p.id == id).ok_or_else(|| format!("{id} is not installed"))?;
        if !p.permissions.iter().any(|x| x == "tools:run") {
            return Err(format!("{} can't run tools", p.name));
        }
        if access.folders.len() > MAX_FOLDERS {
            return Err(format!("a plugin can have at most {MAX_FOLDERS} folders"));
        }
        let data_dir = self.root().parent().unwrap_or(self.root());
        let mut folders: Vec<String> = Vec::new();
        for f in &access.folders {
            let path = Path::new(f);
            if !path.is_absolute() {
                return Err(format!("{f} is not a full path"));
            }
            let real = std::fs::canonicalize(path).map_err(|_| format!("{f} does not exist"))?;
            if !real.is_dir() {
                return Err(format!("{f} is not a folder"));
            }
            if let Some(why) = refused_folder(&real, home, data_dir) {
                return Err(format!("{why}, so a plugin can't use it"));
            }
            let s = real.to_string_lossy().to_string();
            if !folders.contains(&s) {
                folders.push(s);
            }
        }
        let out = ToolAccess { folders, policy: access.policy };
        std::fs::create_dir_all(self.root().join(id)).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
        std::fs::write(self.access_file(id), text).map_err(|e| format!("could not save: {e}"))?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_looking_paths_are_spotted() {
        for p in [
            "a/.env",
            ".env.local",
            "x/.ssh/config",
            "keys/id_rsa.pub",
            "server.pem",
            "a/credentials.json",
            "/h/.aws/credentials",
        ] {
            assert!(secret_path(p), "{p}");
        }
        for p in ["src/env.rs", "notes/keyboard.md", "README.md", "a/.environment-notes"] {
            assert!(!secret_path(p), "{p}");
        }
    }

    #[test]
    fn home_root_data_and_secret_folders_are_refused() {
        let home = Path::new("/home/someone");
        let data = Path::new("/home/someone/data/nekko");
        assert!(refused_folder(Path::new("/"), Some(home), data).is_some());
        assert!(refused_folder(home, Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home"), Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home/someone/data"), Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home/someone/data/nekko/plugins"), Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home/someone/.ssh"), Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home/someone/.config/app"), Some(home), data).is_some());
        assert!(refused_folder(Path::new("/home/someone/code/project"), Some(home), data).is_none());
    }

    #[test]
    fn folders_where_files_start_themselves_are_refused() {
        let home = Path::new("/home/someone");
        let data = Path::new("/home/someone/data/nekko");
        for p in [
            "/home/someone/Library/LaunchAgents",
            "/home/someone/Library/Application Support/Google/Chrome",
            "/home/someone/Library",
            "/home/someone/bin",
            "/home/someone/.local/bin",
            "/home/someone/.local/share/keyrings",
            "/home/someone/.mozilla/firefox",
            "/home/someone/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup",
        ] {
            assert!(refused_folder(Path::new(p), Some(home), data).is_some(), "{p}");
        }
        for p in ["/home/someone/binder", "/home/someone/Documents/bin", "/home/someone/code/local"] {
            assert!(refused_folder(Path::new(p), Some(home), data).is_none(), "{p}");
        }
    }

    #[test]
    fn the_windows_temporary_folder_is_not_one_of_appdatas_secrets() {
        let home = Path::new("/home/someone");
        let data = Path::new("/home/someone/data/nekko");
        for p in ["/home/someone/AppData/Local/Temp", "/home/someone/AppData/Local/Temp/unzipped/project"] {
            assert!(refused_folder(Path::new(p), Some(home), data).is_none(), "{p}");
        }
        for p in [
            "/home/someone/AppData",
            "/home/someone/AppData/Local",
            "/home/someone/AppData/Local/Google/Chrome",
            "/home/someone/AppData/Local/Temporary",
            "/home/someone/AppData/Local/Temp/x/.ssh",
        ] {
            assert!(refused_folder(Path::new(p), Some(home), data).is_some(), "{p}");
        }
    }
}
