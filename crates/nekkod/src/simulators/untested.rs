//! "Screen changed, not tested on a device" (#6018): the app says it, not the
//! model. While a chat's agent works, the files it edits are remembered until
//! something acts on a simulator or emulator; when the turn ends, any of them
//! that is a phone screen this computer could have tested marks the reply
//! (`turnStats.untested`). A chat and its sub-agents count as one.
//!
//! shortcut: files changed by a shell command (`sed -i`, a code generator) are
//! not seen, compare the turn's git changes if that turns out to matter.

use super::*;
use std::path::Path;

#[derive(Debug, Default)]
pub(super) struct Changed {
    /// Edits and tests asked for, by call id, until their result says they happened.
    asked: HashMap<String, Asked>,
    done: Vec<String>,
}

#[derive(Debug)]
enum Asked {
    Edit(String),
    Test,
}

/// Each file read, up to this much.
const FILE_CAP: u64 = 512 * 1024;
/// Files looked at when a turn ends.
const FILES_MAX: usize = 40;

/// The file an edit call changes, whatever the agent calls its tool
/// (`edit_file`, `Edit`, `Write`, `MultiEdit`).
fn edited(name: &str, input: &Value) -> Option<String> {
    let name = name.to_ascii_lowercase();
    if !["edit", "write", "replace", "patch"].iter().any(|w| name.contains(w)) {
        return None;
    }
    let path = ["path", "file_path", "filePath"].iter().find_map(|k| input.get(k).and_then(Value::as_str))?;
    let end = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    matches!(
        end.as_str(),
        "swift" | "storyboard" | "xib" | "kt" | "java" | "xml" | "dart" | "tsx" | "jsx" | "ts" | "js"
    )
    .then(|| path.to_string())
}

/// Whether a command opens an app on a device, drives it or looks at it.
/// Building for a simulator, booting one or installing on it tests nothing.
fn tests_app(command: &str) -> bool {
    let c = command.to_ascii_lowercase();
    let c = c.split_whitespace().collect::<Vec<_>>().join(" ");
    const TESTS: &[&str] = &[
        "simctl launch",
        "simctl io",
        "simctl openurl",
        "am start",
        "monkey ",
        "screencap",
        "input tap",
        "uiautomator",
        "am instrument",
        "connectedandroidtest",
        "connecteddebugandroidtest",
        "run:ios",
        "run:android",
        "run-ios",
        "run-android",
        "flutter run",
        "flutter drive",
        "flutter test integration",
        "maestro test",
        "detox test",
        "ios-evidence",
    ];
    TESTS.iter().any(|w| c.contains(w))
        || (acts_on_simulator(&c)
            && c.contains("xcodebuild")
            && c.split(' ').any(|w| w == "test" || w == "test-without-building"))
}

/// Whether a tool uses a device other than through a shell command: an MCP
/// server for one (XcodeBuildMCP, mobile-mcp, maestro).
fn device_tool(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("mcp__")
        && !n.starts_with("mcp__nekko_bridge__")
        && ["simulator", "emulator", "xcodebuild", "mobile", "maestro", "appium"].iter().any(|w| n.contains(w))
}

/// Which devices show this file, when it draws a phone screen: iOS, Android,
/// or both for a cross-platform app.
fn screen_of(path: &Path, text: &str) -> &'static [Kind] {
    const NONE: &[Kind] = &[];
    let has = |w: &str| text.contains(w);
    let place = path.to_string_lossy().replace('\\', "/");
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_ascii_lowercase();
    if stem.ends_with("test") || stem.ends_with("tests") || stem.ends_with(".test") || stem.ends_with(".spec") {
        return NONE;
    }
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
        "swift" => {
            let draws = (has("import SwiftUI") && has("some View"))
                || (has("import UIKit") && (has("UIView") || has("UIViewController")));
            if draws && !has("import AppKit") && for_ios(path) { &[Kind::Ios] } else { NONE }
        }
        "storyboard" | "xib" if has("iOS.") => &[Kind::Ios],
        "kt" | "java"
            if has("import android") && (has("@Composable") || has("Activity") || has("Fragment") || has("View")) =>
        {
            &[Kind::Android]
        }
        "xml" if place.contains("/res/layout") => &[Kind::Android],
        "dart" if has("package:flutter/") && has("Widget") => &[Kind::Ios, Kind::Android],
        "tsx" | "jsx" | "ts" | "js"
            if ["'react-native", "\"react-native"].iter().any(|w| has(w)) && (has("/>") || has("</")) =>
        {
            &[Kind::Ios, Kind::Android]
        }
        _ => NONE,
    }
}

/// Whether the nearest Xcode project or package above a Swift file builds for
/// iOS, so a Mac app's window is not called a phone screen. With none, no.
fn for_ios(path: &Path) -> bool {
    for dir in path.ancestors().skip(1).take(10) {
        let mut found = Vec::new();
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            match p.file_name().and_then(|n| n.to_str()).unwrap_or_default() {
                "Package.swift" | "project.yml" | "Project.swift" => found.push(p),
                n if n.ends_with(".xcodeproj") => found.push(p.join("project.pbxproj")),
                _ => {}
            }
        }
        if !found.is_empty() {
            return found.iter().filter_map(|p| std::fs::read_to_string(p).ok()).any(|t| {
                let t = t.to_ascii_lowercase();
                t.contains("iphoneos") || t.contains(".ios") || t.contains("ios:") || t.contains("platform: ios")
            });
        }
    }
    false
}

impl Simulators {
    /// A tool call or its result, for the files it changes and whether it tests.
    pub(super) fn note_screens(&self, session_id: &str, event: &Value) {
        let call = event.get("call").unwrap_or(&Value::Null);
        let name = call.get("name").and_then(Value::as_str).unwrap_or_default();
        let input = call.get("input").unwrap_or(&Value::Null);
        if event.get("type").and_then(Value::as_str) == Some("tool_result") {
            let id = event.get("toolCallId").or_else(|| event.pointer("/result/toolCallId")).and_then(Value::as_str);
            let failed = event.get("isError").or_else(|| event.pointer("/result/isError")) == Some(&json!(true));
            let Some(id) = id else { return };
            for c in lock(&self.state).changed.values_mut() {
                match c.asked.remove(id).filter(|_| !failed) {
                    Some(Asked::Edit(path)) => c.done.push(path),
                    Some(Asked::Test) => c.done.clear(),
                    None => {}
                }
            }
            return;
        }
        let path = edited(name, input).map(Asked::Edit);
        let command = input.get("command").and_then(Value::as_str).unwrap_or_default();
        let looked = name.ends_with("simulator") && input.get("action") == Some(&json!("screenshot"));
        let tests = looked || device_tool(name) || tests_app(&without_heredoc_text(command));
        let Some(asked) = path.or(tests.then_some(Asked::Test)) else { return };
        let root = self.root(session_id);
        let id = call.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        lock(&self.state).changed.entry(root).or_default().asked.insert(id, asked);
    }
}

/// The turn of `session` ended: the kind of device a phone screen it changed
/// was not tested on, when this computer has one. Asks once per change.
pub async fn untested(session: &Value) -> Option<&'static str> {
    let reg = registry()?;
    // A sub-agent's change is its parent's to test.
    if session.get("parentSessionId").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
        return None;
    }
    let changed = lock(&reg.state).changed.remove(session.get("id")?.as_str()?)?;
    if changed.done.is_empty() {
        return None;
    }
    let can = lendable().await;
    let settings = reg.settings.as_ref().map(|s| s.get()).unwrap_or(Value::Null);
    let folders: Vec<PathBuf> = crate::worktrees::chat_access_workspaces(Some(session), &settings)
        .iter()
        .filter_map(|w| w.get("path").and_then(Value::as_str).map(PathBuf::from))
        .collect();
    let screen = move || {
        changed.done.iter().rev().take(FILES_MAX).find_map(|p| {
            let p = Path::new(p);
            let full = if p.is_absolute() { p.to_path_buf() } else { folders.first()?.join(p) };
            if std::fs::metadata(&full).ok()?.len() > FILE_CAP {
                return None;
            }
            let text = std::fs::read_to_string(&full).ok()?;
            screen_of(&full, &text).iter().find(|k| can.contains(k)).copied()
        })
    };
    match tokio::task::spawn_blocking(screen).await.ok()?? {
        Kind::Ios => Some("ios"),
        Kind::Android => Some("android"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, name: &str, input: Value) -> Value {
        json!({ "type": "tool_call", "call": { "id": id, "name": name, "input": input } })
    }
    fn result(id: &str, failed: bool) -> Value {
        json!({ "type": "tool_result", "toolCallId": id, "isError": failed })
    }

    #[test]
    fn an_edit_counts_until_a_device_is_used() {
        let sim = Simulators::bare();
        let left = |s: &Simulators| lock(&s.state).changed.get("a").map_or(0, |c| c.done.len());
        sim.note_screens("a", &call("1", "edit_file", json!({ "path": "App/Home.swift" })));
        assert_eq!(left(&sim), 0, "not until it happened");
        sim.note_screens("a", &result("1", false));
        sim.note_screens("a", &call("2", "Edit", json!({ "file_path": "/x/B.kt" })));
        sim.note_screens("a", &result("2", true));
        sim.note_screens("a", &call("3", "Write", json!({ "file_path": "/x/notes.md" })));
        assert_eq!(left(&sim), 1);
        // Building for a device or booting one is not enough; opening the app is.
        for (id, command, tested) in [
            ("4a", "xcrun simctl list devices", false),
            ("4b", "xcodebuild -scheme A -destination 'platform=iOS Simulator,name=iPhone 18 Pro' build", false),
            ("4c", "xcrun simctl boot 1 && xcrun simctl install 1 build/A.app", false),
            ("5", "xcrun simctl launch 1 dev.x", true),
        ] {
            sim.note_screens("a", &call(id, "bash", json!({ "command": command })));
            // One that was refused or failed tested nothing.
            sim.note_screens("a", &result(id, true));
            assert_eq!(left(&sim), 1, "{command}");
            sim.note_screens("a", &call(id, "bash", json!({ "command": command })));
            sim.note_screens("a", &result(id, false));
            assert_eq!(left(&sim), usize::from(!tested), "{command}");
        }
        // A picture of the reserved device counts, reserving one does not.
        for (action, tested) in [("reserve", false), ("screenshot", true)] {
            sim.note_screens("b", &call("8", "Edit", json!({ "file_path": "/x/C.kt" })));
            sim.note_screens("b", &result("8", false));
            sim.note_screens("b", &call("9", "simulator", json!({ "action": action })));
            sim.note_screens("b", &result("9", false));
            assert_eq!(lock(&sim.state).changed["b"].done.is_empty(), tested, "{action}");
        }
        // Changed again after the test.
        sim.note_screens("a", &call("6", "edit_file", json!({ "path": "App/Home.swift" })));
        sim.note_screens("a", &result("6", false));
        assert_eq!(left(&sim), 1);
        sim.note_screens("a", &call("7", "mcp__XcodeBuildMCP__build_run_simulator", json!({})));
        sim.note_screens("a", &result("7", false));
        assert_eq!(left(&sim), 0);
    }

    #[test]
    fn a_phone_screen_is_told_from_other_code() {
        let dir = tempfile::tempdir().unwrap();
        let file = |p: &str| dir.path().join(p);
        for (project, platform) in [("phone", "platform: iOS"), ("mac", "platform: macOS")] {
            std::fs::create_dir_all(file(project).join("App")).unwrap();
            std::fs::write(file(project).join("project.yml"), platform).unwrap();
        }
        let swift = "import SwiftUI\nstruct Home: View { var body: some View { Text(\"hi\") } }";
        assert_eq!(screen_of(&file("phone/App/Home.swift"), swift), [Kind::Ios]);
        assert!(screen_of(&file("mac/App/Home.swift"), swift).is_empty());
        assert!(screen_of(&file("phone/App/HomeTests.swift"), swift).is_empty());
        assert!(screen_of(&file("phone/App/Store.swift"), "import Foundation\nstruct Store {}").is_empty());
        let compose = "import androidx.compose.runtime.Composable\n@Composable fun Home() {}";
        assert_eq!(screen_of(&file("Home.kt"), compose), [Kind::Android]);
        assert!(screen_of(&file("Api.kt"), "import okhttp3.OkHttpClient\nclass Api").is_empty());
        assert_eq!(screen_of(&file("app/src/main/res/layout/home.xml"), "<LinearLayout/>"), [Kind::Android]);
        assert!(screen_of(&file("pom.xml"), "<project/>").is_empty());
        let native = "import { View } from 'react-native';\nexport const Home = () => <View />;";
        assert_eq!(screen_of(&file("Home.tsx"), native), [Kind::Ios, Kind::Android]);
        assert!(screen_of(&file("Home.tsx"), "export const Home = () => <div />;").is_empty());
        assert!(screen_of(&file("Api.ts"), "import { Platform } from 'react-native';").is_empty());
    }
}
