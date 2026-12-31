//! macOS Automation: whether Nekko Agent may control another app, read
//! without macOS asking, and asked for once the person said yes in the chat
//! (spec/desktop/system-permission-card.md). macOS holds the answer per app
//! being controlled, for the whole of Nekko Agent, never per chat.
//!
//! Elsewhere there is no such setting: no app is ever found.

/// An installed app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct App {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Granted,
    /// macOS would show its window.
    Ask,
    /// Refused before; macOS will not ask again by itself.
    Off,
    /// macOS only answers for a running app.
    NotRunning,
}

/// Where macOS keeps the switches.
pub const SETTINGS_URL: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation";

pub fn open_settings() {
    if cfg!(target_os = "macos") {
        let _ = crate::shell::open_external(SETTINGS_URL);
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{App, State};
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    use std::ffi::c_void;

    /// `AEDesc`, which the SDK declares under `#pragma pack(push, 2)`.
    #[repr(C, packed(2))]
    struct AeDesc {
        kind: u32,
        handle: *mut c_void,
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AECreateDesc(kind: u32, data: *const c_void, size: isize, out: *mut AeDesc) -> i16;
        fn AEDisposeDesc(desc: *mut AeDesc) -> i16;
        fn AEDeterminePermissionToAutomateTarget(target: *const AeDesc, class: u32, id: u32, ask: u8) -> i32;
    }

    // `NSWorkspace` is looked up by name, so AppKit has to be loaded.
    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {}

    const BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
    const ANY: u32 = u32::from_be_bytes(*b"****");

    pub fn determine(id: &str, ask: bool) -> State {
        let mut desc = AeDesc { kind: 0, handle: std::ptr::null_mut() };
        // SAFETY: the descriptor is ours, made from `id`'s bytes and disposed of below.
        let status = unsafe {
            if AECreateDesc(BUNDLE_ID, id.as_ptr().cast(), id.len() as isize, &mut desc) != 0 {
                return State::NotRunning;
            }
            let status = AEDeterminePermissionToAutomateTarget(&desc, ANY, ANY, u8::from(ask));
            AEDisposeDesc(&mut desc);
            status
        };
        match status {
            0 => State::Granted,
            -1743 => State::Off,    // errAEEventNotPermitted
            -1744 => State::Ask,    // errAEEventWouldRequireUserConsent
            _ => State::NotRunning, // procNotFound (-600)
        }
    }

    fn text(object: Option<Retained<NSString>>) -> Option<String> {
        object.map(|s| s.to_string()).filter(|s| !s.is_empty())
    }

    /// The app at `path`.
    fn at(path: &str) -> Option<App> {
        // SAFETY: documented selectors with the argument and return types AppKit declares.
        let id = unsafe {
            let bundle: Option<Retained<AnyObject>> =
                msg_send![class!(NSBundle), bundleWithPath: &*NSString::from_str(path)];
            text(msg_send![&*bundle?, bundleIdentifier])?
        };
        let name = std::path::Path::new(path).file_stem()?.to_string_lossy().into_owned();
        Some(App { id, name })
    }

    pub fn find(name: &str) -> Option<App> {
        objc2::rc::autoreleasepool(|_| {
            if name.contains('/') {
                return at(name);
            }
            // SAFETY: as in `at`.
            let path = unsafe {
                let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
                text(msg_send![&*workspace, fullPathForApplication: &*NSString::from_str(name)])?
            };
            at(&path)
        })
    }

    pub fn find_id(id: &str) -> Option<App> {
        objc2::rc::autoreleasepool(|_| {
            // SAFETY: as in `at`.
            let path = unsafe {
                let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
                let url: Option<Retained<AnyObject>> =
                    msg_send![&*workspace, URLForApplicationWithBundleIdentifier: &*NSString::from_str(id)];
                text(msg_send![&*url?, path])?
            };
            at(&path)
        })
    }
}

/// The installed app called `name` (or at that path).
pub fn find(name: &str) -> Option<App> {
    #[cfg(target_os = "macos")]
    return mac::find(name);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = name;
        None
    }
}

/// The installed app with bundle id `id`.
pub fn find_id(id: &str) -> Option<App> {
    #[cfg(target_os = "macos")]
    return mac::find_id(id);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = id;
        None
    }
}

/// What macOS says now. Never shows anything.
pub fn state(app: &App) -> State {
    #[cfg(target_os = "macos")]
    return mac::determine(&app.id, false);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        State::Granted
    }
}

/// Makes macOS ask when it never has. Blocks until its window is answered.
pub fn request(app: &App) -> State {
    #[cfg(target_os = "macos")]
    return mac::determine(&app.id, true);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        State::Granted
    }
}

/// Opens the app hidden and behind everything, and waits until macOS can
/// answer for it (at most ten seconds).
pub fn launch(app: &App) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let _ = std::process::Command::new("/usr/bin/open").args(["-g", "-j", "-b", &app.id]).status();
    for _ in 0..40 {
        if state(app) != State::NotRunning {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn finds_apps_by_name_id_and_path_and_never_a_missing_one() {
        let finder = App { id: "com.apple.finder".into(), name: "Finder".into() };
        assert_eq!(find("Finder"), Some(finder.clone()));
        assert_eq!(find_id("com.apple.finder"), Some(finder.clone()));
        assert_eq!(find("/System/Library/CoreServices/Finder.app"), Some(finder));
        assert_eq!(find("No Such App At All"), None);
        assert_eq!(find_id("com.example.no-such-app"), None);
    }

    #[test]
    fn a_closed_app_has_no_answer() {
        let missing = App { id: "com.example.no-such-app".into(), name: "x".into() };
        assert_eq!(state(&missing), State::NotRunning);
    }
}
