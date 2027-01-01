//! Small text checks shared by the manifest reader. Each has a pattern in the
//! published schema; the tests check both agree.

/// The schema pattern for [`is_plugin_id`].
pub const ID_PATTERN: &str = r"^[a-z0-9]+(\.[a-z0-9-]+)+$";
/// The schema pattern for [`is_part_id`].
pub const PART_ID_PATTERN: &str = r"^[a-z0-9][a-z0-9.-]{0,63}$";
/// The schema pattern for [`is_semver`].
pub const SEMVER_PATTERN: &str = r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$";
/// The schema pattern for [`is_host`].
pub const HOST_PATTERN: &str = r"^(?!.*\.(localhost|local|internal|lan|home\.arpa)(:|$))[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z0-9-]*[a-z-][a-z0-9-]*(:\d{1,5})?$";
/// The schema pattern for [`safe_package_path`] (without the length and control-character limits).
pub const PATH_PATTERN: &str = r"^(?!/)(?!.*\\)(?!.*:)(?!(.*/)?\.{1,2}(/|$))(?!.*//)[^/].*[^/]$|^[^/\\:.]$";

fn lower_alnum(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

/// Reverse-DNS, like `com.example.my-plugin`: a first part of lowercase letters
/// and digits, then one or more parts that may also hold `-`.
pub fn is_plugin_id(s: &str) -> bool {
    let mut parts = s.split('.');
    let first = parts.next().unwrap_or("");
    if first.is_empty() || !first.chars().all(lower_alnum) {
        return false;
    }
    let mut rest = 0;
    for p in parts {
        if p.is_empty() || !p.chars().all(|c| lower_alnum(c) || c == '-') {
            return false;
        }
        rest += 1;
    }
    rest > 0
}

/// The id of something inside a plugin (a panel, a command, a hook): 1 to 64
/// characters of lowercase letters, digits, `.` and `-`, starting with a letter or digit.
pub fn is_part_id(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if lower_alnum(c) => {}
        _ => return false,
    }
    s.len() <= 64 && chars.all(|c| lower_alnum(c) || c == '.' || c == '-')
}

fn ident_chars(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Semantic version, like `1.2.0`, `1.2.0-beta.1` or `1.2.0+build.5`.
pub fn is_semver(s: &str) -> bool {
    let (rest, build) = match s.split_once('+') {
        Some((r, b)) => (r, Some(b)),
        None => (s, None),
    };
    if build.is_some_and(|b| !ident_chars(b)) {
        return false;
    }
    let (core, pre) = match rest.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (rest, None),
    };
    if pre.is_some_and(|p| !ident_chars(p)) {
        return false;
    }
    let nums: Vec<&str> = core.split('.').collect();
    nums.len() == 3 && nums.iter().all(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

/// A host name with at least one dot and an optional port, like `api.example.com` or `api.example.com:8443`.
/// A character that changes how text shows without being seen: control
/// characters (other than tab and newline), C1 controls, direction overrides
/// and zero-width marks. In a manifest they could make the consent sheet or
/// the CLI say something other than what the plugin holds (#4337).
pub fn hidden_char(c: char) -> bool {
    let n = c as u32;
    (n < 0x20 && c != '\t' && c != '\n')
        || (0x7f..=0x9f).contains(&n)
        || matches!(n, 0x061c | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x2069 | 0xfeff)
}

/// A host name a plugin may reach: lower-case DNS labels, an optional port.
/// Not an IP address, and not a name for this computer or the local network
/// (`.localhost`, `.local`, `.internal`, `.lan`, `.home.arpa`).
pub fn is_host(s: &str) -> bool {
    let (name, port) = match s.split_once(':') {
        Some((n, p)) => (n, Some(p)),
        None => (s, None),
    };
    if port.is_some_and(|p| p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit())) {
        return false;
    }
    let parts: Vec<&str> = name.split('.').collect();
    if parts.last().is_some_and(|tld| tld.chars().all(|c| c.is_ascii_digit())) {
        return false;
    }
    if [".localhost", ".local", ".internal", ".lan", ".home.arpa"].iter().any(|s| name.ends_with(s)) {
        return false;
    }
    parts.len() >= 2 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| lower_alnum(c) || c == '-'))
}

/// A relative path that stays inside the package: no leading slash, drive,
/// backslash, control character, or `.`, `..` or empty segment.
pub fn safe_package_path(p: &str) -> bool {
    if p.is_empty() || p.chars().count() > 512 || p.starts_with('/') || p.contains('\\') || p.contains(':') {
        return false;
    }
    // Control characters would also break the SIGNATURES listing's one-line-per-file format.
    if p.chars().any(|c| (c as u32) < 0x20 || hidden_char(c)) {
        return false;
    }
    // Combining marks: "é" written as "e" and an accent would name the same
    // file as "é" on macOS. Only the composed form is accepted (#4337).
    if p.chars().any(|c| (0x300..=0x36f).contains(&(c as u32))) {
        return false;
    }
    p.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids() {
        for ok in ["com.example.my-plugin", "io.x", "a1.b-2.c"] {
            assert!(is_plugin_id(ok), "{ok}");
        }
        for bad in ["com", "Com.example", "com..x", ".com.x", "com.x.", "-a.b", "a_b.c"] {
            assert!(!is_plugin_id(bad), "{bad}");
        }
    }

    #[test]
    fn part_ids() {
        assert!(is_part_id("panel.main-2"));
        assert!(!is_part_id("-panel"));
        assert!(!is_part_id("Panel"));
        assert!(!is_part_id(&"a".repeat(65)));
    }

    #[test]
    fn versions() {
        for ok in ["1.2.0", "0.0.1-beta.1", "1.2.0+build.5", "10.20.30-rc-1+x"] {
            assert!(is_semver(ok), "{ok}");
        }
        for bad in ["1.2", "1.2.x", "v1.2.0", "1.2.0-", "1.2.0+", "1.2.0-a_b"] {
            assert!(!is_semver(bad), "{bad}");
        }
    }

    #[test]
    fn hosts() {
        assert!(is_host("api.example.com"));
        assert!(is_host("api.example.com:8443"));
        assert!(!is_host("localhost"));
        assert!(!is_host("API.example.com"));
        assert!(!is_host("api.example.com:"));
        assert!(!is_host("https://api.example.com"));
        for bad in [
            "10.0.0.1",
            "192.168.1.20:8080",
            "127.0.0.1",
            "printer.local",
            "db.internal",
            "nas.home.arpa",
            "app.localhost",
        ] {
            assert!(!is_host(bad), "{bad}");
        }
        assert!(is_host("1password.com") && is_host("api.v2.example.io"));
    }

    #[test]
    fn paths() {
        for ok in ["panel.html", "a/b.js", "x", "skills/review"] {
            assert!(safe_package_path(ok), "{ok}");
        }
        for bad in [
            "",
            "../x",
            "a/../x",
            "/x",
            "C:/x",
            "a\\b",
            "a/./b",
            "a//b",
            "a/",
            "a\nb",
            "a\u{202e}lmth.js",
            "cafe\u{301}.css",
            "a\u{85}b",
        ] {
            assert!(!safe_package_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn hidden_characters() {
        for c in [
            '\u{0}', '\u{1b}', '\u{7f}', '\u{85}', '\u{9b}', '\u{200b}', '\u{200f}', '\u{202e}', '\u{2066}', '\u{feff}',
        ] {
            assert!(hidden_char(c), "{:x}", c as u32);
        }
        for c in ['a', '\t', '\n', 'é', '日', '—'] {
            assert!(!hidden_char(c), "{c}");
        }
    }
}
