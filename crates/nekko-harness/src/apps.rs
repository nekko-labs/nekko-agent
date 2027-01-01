//! Finding any agent app a person installed, and its version (Agent apps page,
//! #3775). The same idea as [`crate::locate`] for `claude`, for a binary name
//! the catalog gives (`codex`, `opencode`, `omp`...): PATH first, then the
//! folders those apps' installers use when PATH does not lead there (a Dock-
//! launched macOS app gets a short PATH that leaves out `~/.local/bin`).
//!
//! The search is plain file lookups, so tests give it a fake PATH and home.
//! An app alias can start a Windows isolation session even for --version. Never spawn it.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Where to look: injectable so tests never read this machine's PATH or home.
#[derive(Debug, Clone, Default)]
pub struct SearchEnv {
    /// The `PATH` value, `None` for an empty one.
    pub path: Option<OsString>,
    pub home: Option<PathBuf>,
    /// `%APPDATA%` (Windows): npm's global folder is `<it>\npm`.
    pub appdata: Option<PathBuf>,
    /// `%LOCALAPPDATA%` (Windows).
    pub local_appdata: Option<PathBuf>,
    /// `npm_config_prefix`, when set.
    pub npm_prefix: Option<PathBuf>,
    pub windows: bool,
}

impl SearchEnv {
    /// This process's own environment.
    pub fn system() -> SearchEnv {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        SearchEnv {
            path: std::env::var_os("PATH"),
            home: var("HOME").or_else(|| var("USERPROFILE")),
            appdata: var("APPDATA"),
            local_appdata: var("LOCALAPPDATA"),
            npm_prefix: var("npm_config_prefix").or_else(|| var("NPM_CONFIG_PREFIX")),
            windows: cfg!(windows),
        }
    }

    /// PATH's folders in order, then the install folders the apps' own
    /// installers and the common package managers use, without repeats.
    pub fn search_dirs(&self) -> Vec<PathBuf> {
        let mut dirs: Vec<PathBuf> =
            self.path.iter().flat_map(std::env::split_paths).filter(|d| !d.as_os_str().is_empty()).collect();
        let mut known: Vec<PathBuf> = Vec::new();
        if let Some(home) = &self.home {
            // The official installers of Claude Code, Hermes and Droid, and `pip install --user`.
            known.push(home.join(".local").join("bin"));
            // OpenCode's installer, and bun's global bin (`bun i -g`).
            known.push(home.join(".opencode").join("bin"));
            known.push(home.join(".bun").join("bin"));
            known.push(home.join(".npm-global").join("bin"));
            known.push(home.join(".cargo").join("bin"));
        }
        if let Some(prefix) = &self.npm_prefix {
            // npm's global bin is the prefix itself on Windows and `<prefix>/bin` elsewhere.
            known.push(if self.windows { prefix.clone() } else { prefix.join("bin") });
        }
        if self.windows {
            if let Some(appdata) = &self.appdata {
                known.push(appdata.join("npm"));
            }
            if let Some(local) = &self.local_appdata {
                known.push(local.join("Microsoft").join("WinGet").join("Links"));
            }
        } else {
            known.push(PathBuf::from("/opt/homebrew/bin"));
            known.push(PathBuf::from("/usr/local/bin"));
        }
        for dir in known {
            if !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
        dirs
    }
}

/// Whether `name` is a plausible executable name from the catalog (never a path or an option).
pub fn valid_bin_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.len() <= 32
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

#[cfg(not(windows))]
fn is_runnable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
fn is_runnable(path: &Path) -> bool {
    path.is_file()
}

/// The first runnable `bin` in `dirs`. Windows can start `bin.exe` natively and
/// an npm shim `bin.cmd` through `cmd.exe`, `.exe` first; the extensionless
/// script npm also writes is for Git Bash and cannot be spawned.
pub fn find_in(dirs: &[PathBuf], bin: &str, windows: bool) -> Option<PathBuf> {
    for dir in dirs {
        if windows {
            for ext in ["exe", "cmd"] {
                let candidate = dir.join(format!("{bin}.{ext}"));
                if is_runnable(&candidate) {
                    return Some(candidate);
                }
            }
        } else {
            let candidate = dir.join(bin);
            if is_runnable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// What the page needs about one app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detected {
    pub path: PathBuf,
    /// `None` when package metadata is unavailable.
    pub version: Option<String>,
}

/// The app's binary and its version, or `None` when it is not installed.
pub fn detect_app(bin: &str, env: &SearchEnv) -> Option<Detected> {
    if !valid_bin_name(bin) {
        return None;
    }
    let path = find_in(&env.search_dirs(), bin, env.windows)?;
    #[cfg(windows)]
    let version = store_alias::version(&path);
    #[cfg(not(windows))]
    let version = None;
    Some(Detected { path, version })
}

#[cfg(windows)]
mod store_alias;

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, windows: bool) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, if windows { "" } else { "#!/bin/sh\necho 'fake-app 1.2.3'\n" }).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn only_a_plain_name_is_looked_up() {
        for ok in ["codex", "omp", "dsh", "qwen", "opencode", "a.b-c_d"] {
            assert!(valid_bin_name(ok), "{ok}");
        }
        for bad in ["", "../codex", "a b", "-rf", "a/b", "a\\b", ".hidden", &"x".repeat(33), "a;b"] {
            assert!(!valid_bin_name(bad), "{bad}");
        }
    }

    #[test]
    fn path_comes_before_the_known_folders_and_nothing_repeats() {
        let home = PathBuf::from("/home/me");
        let local = home.join(".local/bin");
        let path = std::env::join_paths([PathBuf::from("/one"), local.clone(), PathBuf::from("/two")]).unwrap();
        let env = SearchEnv { path: Some(path), home: Some(home.clone()), windows: false, ..SearchEnv::default() };
        let dirs = env.search_dirs();
        assert_eq!(&dirs[..3], &[PathBuf::from("/one"), local.clone(), PathBuf::from("/two")]);
        assert_eq!(dirs.iter().filter(|d| **d == local).count(), 1, "a folder on PATH is not searched twice");
        assert!(dirs.contains(&home.join(".opencode/bin")));
        assert!(dirs.contains(&home.join(".bun/bin")));
    }

    #[test]
    fn windows_looks_in_npms_folder_and_prefers_an_exe_over_a_shim() {
        let dir = tempfile::tempdir().unwrap();
        let appdata = dir.path().join("AppData/Roaming");
        touch(&appdata.join("npm/codex.cmd"), true);
        touch(&appdata.join("npm/codex"), true);
        let env = SearchEnv { appdata: Some(appdata.clone()), windows: true, ..SearchEnv::default() };
        let dirs = env.search_dirs();
        assert!(dirs.contains(&appdata.join("npm")));
        assert_eq!(
            find_in(&dirs, "codex", true),
            Some(appdata.join("npm/codex.cmd")),
            "the extensionless script is not spawnable"
        );
        touch(&appdata.join("npm/codex.exe"), true);
        assert_eq!(find_in(&dirs, "codex", true), Some(appdata.join("npm/codex.exe")));
        assert_eq!(find_in(&dirs, "missing", true), None);
    }

    #[cfg(unix)]
    #[test]
    fn finds_an_app_in_a_known_folder_when_path_is_short() {
        let home = tempfile::tempdir().unwrap();
        touch(&home.path().join(".opencode/bin/opencode"), false);
        let env = SearchEnv {
            path: Some("/nowhere".into()),
            home: Some(home.path().to_path_buf()),
            windows: false,
            ..SearchEnv::default()
        };
        assert_eq!(find_in(&env.search_dirs(), "opencode", false), Some(home.path().join(".opencode/bin/opencode")));
        assert_eq!(find_in(&env.search_dirs(), "codex", false), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_without_the_execute_bit_is_not_installed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pi");
        std::fs::write(&file, "x").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(find_in(&[dir.path().to_path_buf()], "pi", false), None);
    }

    #[test]
    fn detection_does_not_start_the_app_even_for_a_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(if cfg!(windows) { "fakeapp.cmd" } else { "fakeapp" });
        let marker = dir.path().join("launched");
        touch(&path, cfg!(windows));
        let script =
            if cfg!(windows) { r#"@echo ran > "%~dp0launched""# } else { "#!/bin/sh\necho ran > \"${0%/*}/launched\"" };
        std::fs::write(&path, script).unwrap();
        let env = SearchEnv { path: Some(dir.path().into()), windows: cfg!(windows), ..SearchEnv::default() };
        let found = detect_app("fakeapp", &env).expect("installed");
        assert_eq!(found.path, path);
        assert_eq!(found.version, None);
        assert!(!marker.exists());
        assert_eq!(detect_app("../fakeapp", &env), None);
        std::fs::remove_file(path).unwrap();
        assert_eq!(detect_app("fakeapp", &env), None);
    }
}
