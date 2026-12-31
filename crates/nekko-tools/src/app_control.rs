//! Which Mac apps a shell command controls (spec/desktop/system-permission-card.md).
//!
//! `osascript` sending an Apple event to another app is what makes macOS ask
//! "Nekko Agent wants access to control Pages". This reads the apps out of the
//! command so the chat can ask first. It reads only what the command says: a
//! script kept in a file, or a program that sends Apple events itself, names
//! nothing here.

use std::sync::LazyLock;

use crate::jsre::JsRegex;

/// An app as a script names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AppRef {
    /// `application "Pages"`, or a path to the app.
    Name(String),
    /// `application id "com.apple.iWork.Pages"`.
    Id(String),
}

fn re(source: &str) -> JsRegex {
    JsRegex::new(source, "i").expect("a fixed pattern")
}

/// `osascript` where a command can start: not a mention in an argument.
static RUNS: LazyLock<JsRegex> = LazyLock::new(|| {
    re(
        r#"(?:^|[\n;|&(`{]|\b(?:sudo|env|exec|command|time|nohup|xargs|then|do|else)\s|\btimeout\s+\S+\s|\b(?:ba|z|da)?sh\s+-l?c\s+["'])\s*(?:\w+=\S*\s+)*(?:/usr/bin/)?osascript\b"#,
    )
});
/// `tell application "X"`, `tell app id "x"`, quotes escaped for the shell or not.
static TELL: LazyLock<JsRegex> =
    LazyLock::new(|| re(r#"\btell\s+(?:the\s+)?app(?:lication)?\s+(id\s+)?\\?"([^"\\\n]+)\\?""#));
/// `... of application "X"`, except what Launch Services answers without the app.
static OF: LazyLock<JsRegex> =
    LazyLock::new(|| re(r#"(?<!\b(?:id|name|version)\s)\bof\s+app(?:lication)?\s+(id\s+)?\\?"([^"\\\n]+)\\?""#));
/// JavaScript for Automation: `Application('X')`.
static JXA: LazyLock<JsRegex> = LazyLock::new(|| re(r#"\b()Application\(\s*\\?["']([^"'\\\n]+)\\?["']\s*\)"#));

/// The apps `command` controls, each once, in the order it names them.
pub fn controlled_apps(command: &str) -> Vec<AppRef> {
    if !RUNS.test(command) {
        return Vec::new();
    }
    let text: Vec<u16> = command.encode_utf16().collect();
    let mut found: Vec<(usize, AppRef)> = Vec::new();
    for pattern in [&*TELL, &*OF, &*JXA] {
        let mut from = 0;
        while let Some(groups) = pattern.exec(&text[from..]) {
            let Some(whole) = groups[0].clone() else { break };
            if let Some(name) = groups.get(2).cloned().flatten() {
                let name = String::from_utf16_lossy(&text[from + name.start..from + name.end]).trim().to_string();
                let by_id = groups.get(1).cloned().flatten().is_some_and(|g| !g.is_empty())
                    || (std::ptr::eq(pattern, &*JXA) && is_bundle_id(&name));
                // A shell variable is not a name anyone can look up.
                if !name.is_empty() && !name.contains('$') {
                    found.push((from + whole.start, if by_id { AppRef::Id(name) } else { AppRef::Name(name) }));
                }
            }
            from += whole.end.max(whole.start + 1);
        }
    }
    found.sort_by_key(|(at, _)| *at);
    let mut apps: Vec<AppRef> = Vec::new();
    for (_, app) in found {
        if !apps.contains(&app) {
            apps.push(app);
        }
    }
    apps
}

/// `com.apple.Notes`: at least two dots, no spaces or slashes.
fn is_bundle_id(name: &str) -> bool {
    name.matches('.').count() >= 2 && !name.contains([' ', '/'])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(command: &str) -> Vec<AppRef> {
        controlled_apps(command)
    }
    fn name(n: &str) -> AppRef {
        AppRef::Name(n.into())
    }

    #[test]
    fn reads_the_app_from_the_ways_agents_write_osascript() {
        for command in [
            r#"osascript -e 'tell application "Pages" to export front document to POSIX file "/tmp/a.pdf" as PDF'"#,
            r#"cd /tmp && /usr/bin/osascript -e "tell application \"Pages\"
set d to open POSIX file \"$PWD/a.docx\"
end tell""#,
            "osascript <<E\nwith timeout of 200 seconds\ntell application \"Pages\"\ncount of documents\nend tell\nend timeout\nE",
            r#"timeout 60 osascript -e 'tell app "Pages" to quit'"#,
            r#"bash -c "osascript -e 'tell application \"Pages\" to quit'""#,
            r#"X=1 osascript -e 'get name of front window of application "Pages"'"#,
            r#"osascript -l JavaScript -e "Application('Pages').documents.length""#,
            r#"out=$(osascript -e 'tell application "Pages" to count documents')"#,
        ] {
            assert_eq!(names(command), [name("Pages")], "{command}");
        }
    }

    #[test]
    fn reads_ids_and_every_app_once_in_order() {
        assert_eq!(
            names(r#"osascript -e 'tell application id "com.apple.Notes" to activate'"#),
            [AppRef::Id("com.apple.Notes".into())]
        );
        assert_eq!(
            names(r#"osascript -l JavaScript -e 'Application("com.apple.Notes").notes()'"#),
            [AppRef::Id("com.apple.Notes".into())]
        );
        assert_eq!(
            names(
                r#"osascript -e 'tell application "Finder" to activate' -e 'tell application "System Events" to keystroke "a"' -e 'tell application "Finder" to beep'"#
            ),
            [name("Finder"), name("System Events")]
        );
    }

    #[test]
    fn asks_nothing_for_commands_that_control_no_app() {
        for command in [
            r#"osascript -e 'display dialog "hi"'"#,
            r#"osascript -e 'id of application "Pages"'"#,
            r#"osascript -e 'version of application "Pages"'"#,
            r#"osascript -e 'application "Pages" is running'"#,
            "osascript ./export.scpt",
            r#"grep -rn 'osascript -e tell application "Pages"' src"#,
            r#"git commit -m 'osascript: tell application "Pages" first'"#,
            r#"echo 'tell application "Pages"' > a.applescript"#,
            r#"osascript -e "tell application \"$APP\" to quit""#,
            "ls -la",
        ] {
            assert_eq!(names(command), [], "{command}");
        }
    }
}
