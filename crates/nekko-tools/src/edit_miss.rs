//! Error-only diagnostics. Never return a candidate replacement or any text
//! from the file or request. The caller has already passed the write gates.

use std::borrow::Cow;

const MAX_SCAN_BYTES: usize = 1024 * 1024;
const MAX_SEARCH_BYTES: usize = 8 * 1024;
const MAX_SEARCH_LINES: usize = 12;
const CONTEXT_LINES: usize = 2;
const MIN_ANCHOR_BYTES: usize = 8;

#[derive(Debug, PartialEq, Eq)]
struct Hint {
    reason: &'static str,
    first: usize,
    last: usize,
}

/// `staged` means the match was checked against an in-memory version, whose
/// locations are not safe to pass to `read_file` on the unchanged disk file.
pub(crate) fn recovery(text: &str, old: &str, staged: bool) -> String {
    let hint = locate(text, old);
    let mut message = String::new();
    if let Some(hint) = &hint {
        if staged {
            message.push_str("After the earlier replacements: ");
        }
        message.push_str(hint.reason);
        message.push(' ');
    }
    if let (Some(hint), false) = (hint, staged) {
        let start = hint.first.saturating_sub(CONTEXT_LINES).max(1);
        let end = (hint.last + CONTEXT_LINES).min(line_number(text));
        message.push_str(&format!("Re-read the same path with read_file (start_line={start}, end_line={end}). "));
    } else {
        message.push_str("Re-read the same path with read_file (use start_line and end_line to narrow the read; use grep with an unchanged fragment to locate it if needed). ");
    }
    if staged {
        message.push_str("Earlier replacements were only staged in memory; build the failing old_string for the text after them, then retry the whole batch. ");
    } else {
        message.push_str("Retry with a non-empty old_string that matches exactly once. ");
    }
    message.push_str("Preserve indentation and line endings; omit any read_file line-number prefixes.");
    message
}

fn locate(text: &str, old: &str) -> Option<Hint> {
    if text.len() > MAX_SCAN_BYTES
        || old.len() > MAX_SEARCH_BYTES
        || old.trim().is_empty()
        || line_number(old.strip_suffix('\n').unwrap_or(old)) > MAX_SEARCH_LINES
        || text.contains('\0')
        || old.contains('\0')
    {
        return None;
    }

    // Look for a CRLF/LF-only difference, including for substring edits. A
    // second occurrence (even an overlapping one) makes the hint ambiguous.
    if old.contains('\n') && (old.contains("\r\n") || text.contains("\r\n")) {
        let text = lf(text);
        let old = lf(old);
        if let Some(at) = text.find(old.as_ref()) {
            if text[at + text[at..].chars().next()?.len_utf8()..].contains(old.as_ref()) {
                return None;
            }
            let first = line_number(&text[..at]);
            let last = first + line_number(old.strip_suffix('\n').unwrap_or(&old)) - 1;
            return Some(Hint { reason: "Possible LF/CRLF line-ending mismatch (use \\r\\n for CRLF).", first, last });
        }
    }

    // Whole-line comparisons only: ignore spaces and tabs at line edges,
    // never join tokens or hide changes to whitespace inside a line.
    let old_lines: Vec<_> = old.split_inclusive('\n').map(line_body).collect();
    let mut remaining = text.split_inclusive('\n');
    let mut candidate = None;
    let mut index = 0;
    loop {
        let mut window = remaining.clone();
        if remaining.next().is_none() {
            break;
        }
        index += 1;
        if old_lines.iter().enumerate().all(|(i, &wanted)| {
            window.next().is_some_and(|line| {
                line_body(line) == wanted && (i + 1 < old_lines.len() || !old.ends_with('\n') || line.ends_with('\n'))
            })
        }) {
            if candidate.is_some() {
                return None;
            }
            candidate = Some(index);
        }
    }
    if let Some(first) = candidate {
        return Some(Hint {
            reason: "Possible indentation or trailing whitespace mismatch (also check LF/CRLF).",
            first,
            last: first + old_lines.len() - 1,
        });
    }

    // A stale multi-line search can still carry unchanged lines. Use only
    // substantial lines from the caller's search and no guess based on file
    // contents alone. Widely separated anchors are not a useful location.
    if old_lines.len() == 1 {
        return None;
    }
    let (mut first, mut last) = (usize::MAX, 0);
    for anchor in old_lines.into_iter().filter(|line| line.len() >= MIN_ANCHOR_BYTES) {
        let mut matches = text.split_inclusive('\n').enumerate().filter(|(_, line)| line_body(line) == anchor);
        if let Some((i, _)) = matches.next()
            && matches.next().is_none()
        {
            first = first.min(i + 1);
            last = last.max(i + 1);
        }
    }
    (last != 0 && last - first < MAX_SEARCH_LINES).then_some(Hint {
        reason: "An unchanged search line may help locate the edit.",
        first,
        last,
    })
}

fn line_body(line: &str) -> &str {
    let body = line.strip_suffix('\n').map_or(line, |s| s.strip_suffix('\r').unwrap_or(s));
    body.trim_matches([' ', '\t'])
}

fn line_number(prefix: &str) -> usize {
    prefix.bytes().filter(|&b| b == b'\n').count() + 1
}

fn lf(text: &str) -> Cow<'_, str> {
    if text.contains("\r\n") { Cow::Owned(text.replace("\r\n", "\n")) } else { Cow::Borrowed(text) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_search_uses_only_unique_anchors_and_never_echoes_their_text() {
        let text = "header\nfunction anchor_canary() {\n    return 3; // file_canary\n}\nfooter";
        let old = "function anchor_canary() {\n    return old_canary;\n}";
        let hint = recovery(text, old, false);
        assert!(hint.contains("unchanged search line"));
        assert!(hint.contains("start_line=1, end_line=4"));
        assert!(!hint.contains("canary"));
        assert!(locate(&format!("{text}\n{text}"), old).is_none());
        assert!(
            locate(&format!("{text}\n{}footer_anchor", "\n".repeat(20)), &format!("{old}\nfooter_anchor")).is_none()
        );
    }

    #[test]
    fn ambiguous_weak_binary_or_oversize_searches_offer_only_generic_recovery() {
        let huge_text = format!("{}\n  return value;\n", "x".repeat(MAX_SCAN_BYTES));
        let huge_old = format!("{}return value;", " ".repeat(MAX_SEARCH_BYTES));
        let (many_lines, many_old_lines) = ("  return value;\n".repeat(13), "return value;\n".repeat(13));
        for (text, old) in [
            ("a\r\nb\r\na\r\nb\r\n", "a\nb\n"),
            ("a\r\na\r\na\r\n", "a\na\n"), // overlapping candidates
            ("  return value;\n\treturn value;\n", "return value;\r\n"),
            ("return value;", "return  value;"),
            ("\treturn value;", "return value;\n"), // missing terminal newline, not just indentation
            ("private\0data\n  return value;\n", "return value;\n"),
            (&huge_text, "return value;\n"),
            ("\treturn value;", &huge_old),
            (&many_lines, &many_old_lines),
            ("private", ""),
        ] {
            let hint = recovery(text, old, false);
            assert!(hint.starts_with("Re-read the same path with read_file"));
            assert!(!hint.contains("start_line="));
        }
    }

    #[test]
    fn crlf_hint_works_in_both_directions_and_bounds_the_last_line() {
        let lf = "function test() {\n    return 1;\n}";
        let hint = recovery(lf, "{\r\n    return 1;\r\n}", false);
        assert!(hint.contains("LF/CRLF line-ending mismatch"));
        assert!(hint.contains("start_line=1, end_line=3"));
    }
}
