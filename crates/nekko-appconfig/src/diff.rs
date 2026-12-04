//! A line diff for the dialog that shows a change before it is written.

use serde_json::{Value, json};

#[derive(Debug, Clone, PartialEq)]
pub enum Row<'a> {
    Same(&'a str),
    Add(&'a str),
    Del(&'a str),
}

/// The rows that turn `old` into `new`: the shared start and end are matched
/// first, and the middle (the part that changed) by longest common subsequence.
pub fn rows<'a>(old: &'a str, new: &'a str) -> Vec<Row<'a>> {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let head = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (ma, mb) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);

    let mut out: Vec<Row> = a[..head].iter().map(|s| Row::Same(s)).collect();
    if ma.len().saturating_mul(mb.len()) > 4_000_000 {
        out.extend(ma.iter().map(|s| Row::Del(s)));
        out.extend(mb.iter().map(|s| Row::Add(s)));
    } else {
        // lcs[i][j]: the common length of ma[i..] and mb[j..].
        let mut lcs = vec![vec![0u32; mb.len() + 1]; ma.len() + 1];
        for i in (0..ma.len()).rev() {
            for j in (0..mb.len()).rev() {
                lcs[i][j] = if ma[i] == mb[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < ma.len() && j < mb.len() {
            if ma[i] == mb[j] {
                out.push(Row::Same(ma[i]));
                i += 1;
                j += 1;
            } else if lcs[i + 1][j] >= lcs[i][j + 1] {
                out.push(Row::Del(ma[i]));
                i += 1;
            } else {
                out.push(Row::Add(mb[j]));
                j += 1;
            }
        }
        out.extend(ma[i..].iter().map(|s| Row::Del(s)));
        out.extend(mb[j..].iter().map(|s| Row::Add(s)));
    }
    out.extend(a[a.len() - tail..].iter().map(|s| Row::Same(s)));
    out
}

/// The diff as hunks with `context` unchanged lines around each change:
/// `{ added, removed, hunks: [{ oldStart, newStart, lines: [{ t, s }] }] }`
/// where `t` is `ctx`, `add` or `del`. Every line passes through `show`, which
/// hides secrets.
pub fn hunks(old: &str, new: &str, context: usize, show: &dyn Fn(&str) -> String) -> Value {
    let all = rows(old, new);
    let changed: Vec<usize> =
        all.iter().enumerate().filter(|(_, r)| !matches!(r, Row::Same(_))).map(|(i, _)| i).collect();
    let (mut added, mut removed) = (0, 0);
    for r in &all {
        match r {
            Row::Add(_) => added += 1,
            Row::Del(_) => removed += 1,
            Row::Same(_) => {}
        }
    }
    // Ranges of rows to show, merged when they touch.
    let mut spans: Vec<(usize, usize)> = Vec::new();
    for i in changed {
        let (lo, hi) = (i.saturating_sub(context), (i + context + 1).min(all.len()));
        match spans.last_mut() {
            Some(last) if lo <= last.1 => last.1 = last.1.max(hi),
            _ => spans.push((lo, hi)),
        }
    }
    let hunks: Vec<Value> = spans
        .into_iter()
        .map(|(lo, hi)| {
            let before = &all[..lo];
            let old_start = before.iter().filter(|r| !matches!(r, Row::Add(_))).count() + 1;
            let new_start = before.iter().filter(|r| !matches!(r, Row::Del(_))).count() + 1;
            let lines: Vec<Value> = all[lo..hi]
                .iter()
                .map(|r| match r {
                    Row::Same(s) => json!({ "t": "ctx", "s": show(s) }),
                    Row::Add(s) => json!({ "t": "add", "s": show(s) }),
                    Row::Del(s) => json!({ "t": "del", "s": show(s) }),
                })
                .collect();
            json!({ "oldStart": old_start, "newStart": new_start, "lines": lines })
        })
        .collect();
    json!({ "added": added, "removed": removed, "hunks": hunks })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_added_and_removed_lines() {
        let r = rows("a\nb\nc\n", "a\nx\nb\nc\n");
        assert_eq!(r, vec![Row::Same("a"), Row::Add("x"), Row::Same("b"), Row::Same("c")]);
        let r = rows("a\nb\nc\n", "a\nc\n");
        assert_eq!(r, vec![Row::Same("a"), Row::Del("b"), Row::Same("c")]);
    }

    #[test]
    fn keeps_the_context_and_hides_secrets() {
        let old = (1..=20).map(|n| format!("line {n}")).collect::<Vec<_>>().join("\n");
        let new = old.replace("line 10", "secret-key");
        let d = hunks(&old, &new, 2, &|s| s.replace("secret-key", "••••"));
        assert_eq!(d["added"], 1);
        assert_eq!(d["removed"], 1);
        let h = &d["hunks"][0];
        assert_eq!(h["oldStart"], 8);
        assert_eq!(h["lines"].as_array().unwrap().len(), 6);
        assert!(!d.to_string().contains("secret-key"));
        assert!(d.to_string().contains("••••"));
    }
}
