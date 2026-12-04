//! A YAML config edited in place (Hermes Agent's `config.yaml`, Oh My Pi's
//! `models.yml`). No YAML crate edits a file and keeps its comments, so this
//! is a small line editor for what these configs are made of: block mappings,
//! block sequences and scalars. `yaml-rust2` reads the file for [`Document::value`]
//! (and so for the check `apply` runs on every edit: the result must parse and
//! hold exactly the keys that were asked for and nothing else changed).
//!
//! What it will not edit, it refuses with a sentence: a key on the path that
//! is written in flow style (`key: { a: 1 }`), tabs for indentation, more than
//! one document, or an anchor or alias in the way. Nothing is guessed.

use crate::Document;
use serde_json::{Map, Number, Value};
use yaml_rust2::{Yaml, YamlLoader};

pub struct Doc {
    text: String,
    value: Value,
    lines: Vec<String>,
    eol: &'static str,
    /// The text ended with a line break.
    final_newline: bool,
}

impl Doc {
    pub fn parse(text: &str) -> Result<Doc, String> {
        if text.lines().any(|l| l.starts_with('\t') || l.trim_start_matches(' ').starts_with('\t')) {
            return Err("it is indented with tabs, which YAML does not allow".into());
        }
        let docs = YamlLoader::load_from_str(text).map_err(|e| {
            let m = e.marker();
            format!("line {}, column {}: {}", m.line(), m.col() + 1, e.info())
        })?;
        if docs.len() > 1 {
            return Err("it holds more than one YAML document, which Nekko will not edit".into());
        }
        let value = match docs.first() {
            None | Some(Yaml::Null) => Value::Object(Map::new()),
            Some(y) => to_json(y)?,
        };
        let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
        let final_newline = text.is_empty() || text.ends_with('\n');
        let lines = if text.is_empty() {
            Vec::new()
        } else {
            let body = text.strip_suffix('\n').unwrap_or(text);
            body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).collect()
        };
        Ok(Doc { text: text.to_string(), value, lines, eol, final_newline })
    }

    fn join(&self, lines: &[String]) -> String {
        let mut out = lines.join(self.eol);
        if !lines.is_empty() && self.final_newline {
            out.push_str(self.eol);
        }
        out
    }
}

fn to_json(y: &Yaml) -> Result<Value, String> {
    Ok(match y {
        Yaml::Null => Value::Null,
        Yaml::Boolean(b) => Value::Bool(*b),
        Yaml::Integer(i) => Value::Number((*i).into()),
        Yaml::Real(r) => match r.parse::<f64>() {
            Ok(f) => Number::from_f64(f).map_or_else(|| Value::String(r.clone()), Value::Number),
            Err(_) => Value::String(r.clone()),
        },
        Yaml::String(s) => Value::String(s.clone()),
        Yaml::Array(a) => Value::Array(a.iter().map(to_json).collect::<Result<_, _>>()?),
        Yaml::Hash(h) => {
            let mut m = Map::new();
            for (k, v) in h {
                let key = match k {
                    Yaml::String(s) => s.clone(),
                    Yaml::Integer(i) => i.to_string(),
                    Yaml::Boolean(b) => b.to_string(),
                    Yaml::Real(r) => r.clone(),
                    _ => return Err("a key that is not plain text".into()),
                };
                m.insert(key, to_json(v)?);
            }
            Value::Object(m)
        }
        Yaml::Alias(_) => return Err("it uses an alias (*name), which Nekko will not edit".into()),
        Yaml::BadValue => return Err("a value that is not valid YAML".into()),
    })
}

// ---- lines ----

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

fn is_blank_or_comment(line: &str) -> bool {
    let t = line.trim();
    t.is_empty() || t.starts_with('#')
}

/// A mapping key at the start of `content` (already stripped of indent), and
/// the text after its colon.
fn parse_key(content: &str) -> Option<(String, &str)> {
    let c = content.chars().next()?;
    if matches!(c, '-' | '#' | '{' | '[' | '?' | '&' | '*' | '!' | '|' | '>' | '%' | '@' | '`') {
        // `- item` and friends are not keys. (`-1: x` as a key is not something these configs hold.)
        return None;
    }
    if c == '"' {
        let mut escaped = false;
        for (i, ch) in content.char_indices().skip(1) {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                let key: String = serde_json::from_str(&content[..=i]).ok()?;
                let rest = content[i + 1..].trim_start_matches(' ').strip_prefix(':')?;
                return Some((key, rest));
            }
        }
        return None;
    }
    if c == '\'' {
        let mut i = 1;
        let bytes = content.as_bytes();
        let mut key = String::new();
        while i < bytes.len() {
            if bytes[i] == b'\'' {
                if bytes.get(i + 1) == Some(&b'\'') {
                    key.push('\'');
                    i += 2;
                    continue;
                }
                let rest = content[i + 1..].trim_start_matches(' ').strip_prefix(':')?;
                return Some((key, rest));
            }
            let ch = content[i..].chars().next()?;
            key.push(ch);
            i += ch.len_utf8();
        }
        return None;
    }
    for (i, ch) in content.char_indices() {
        if ch == ':' && content[i + 1..].chars().next().is_none_or(|n| n == ' ') {
            return Some((content[..i].trim_end().to_string(), &content[i + 1..]));
        }
    }
    None
}

/// `value  # comment` as (`value`, `# comment`), outside quotes.
fn split_comment(inline: &str) -> (&str, Option<&str>) {
    let mut quote: Option<char> = None;
    let mut prev = ' ';
    for (i, ch) in inline.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => {}
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch == '#' && (prev == ' ' || i == 0) => return (inline[..i].trim_end(), Some(&inline[i..])),
            None => {}
        }
        prev = ch;
    }
    (inline.trim_end(), None)
}

#[derive(Debug, Clone, Copy)]
struct Block {
    /// First and one-past-last line of the mapping's body.
    start: usize,
    end: usize,
}

/// The first content line of the block fixes its children's indent.
fn child_indent(lines: &[String], b: Block) -> Option<usize> {
    (b.start..b.end).find(|i| !is_blank_or_comment(&lines[*i])).map(|i| indent_of(&lines[i]))
}

fn find_key(lines: &[String], b: Block, key: &str) -> Option<usize> {
    let c = child_indent(lines, b)?;
    (b.start..b.end).find(|i| {
        let l = &lines[*i];
        !is_blank_or_comment(l)
            && indent_of(l) == c
            && parse_key(l.trim_start_matches(' ')).is_some_and(|(k, _)| k == key)
    })
}

/// One past the last content line of the node whose key is on `idx`: its
/// children, and a block sequence written at the key's own indent.
fn node_end(lines: &[String], idx: usize, limit: usize) -> usize {
    let i = indent_of(&lines[idx]);
    let has_inline = parse_key(lines[idx].trim_start_matches(' '))
        .is_some_and(|(_, rest)| !split_comment(rest.trim_start()).0.is_empty());
    let mut last = idx;
    for (j, l) in lines.iter().enumerate().take(limit).skip(idx + 1) {
        if is_blank_or_comment(l) {
            continue;
        }
        let ind = indent_of(l);
        let seq_at_key_indent = ind == i && l.trim_start().starts_with('-') && !has_inline;
        if ind > i || seq_at_key_indent {
            last = j;
        } else {
            break;
        }
    }
    last + 1
}

enum Found {
    /// The whole path exists; the node is `[line, end)`, under a block that starts at `parent_line` (none at top level).
    At { line: usize, end: usize, parent: Option<usize> },
    /// Some leading keys exist. New keys go into `into`, after its last content line, with `indent`.
    Missing { into: Block, indent: usize, rest: usize, parent: Option<usize> },
}

fn locate(lines: &[String], path: &[String]) -> Result<Found, String> {
    let mut block = Block { start: 0, end: lines.len() };
    let mut parent: Option<usize> = None;
    let mut indent = child_indent(lines, block).unwrap_or(0);
    for (n, key) in path.iter().enumerate() {
        match find_key(lines, block, key) {
            None => return Ok(Found::Missing { into: block, indent, rest: n, parent }),
            Some(idx) => {
                let end = node_end(lines, idx, block.end);
                if n == path.len() - 1 {
                    return Ok(Found::At { line: idx, end, parent });
                }
                let (_, rest) = parse_key(lines[idx].trim_start_matches(' ')).expect("found as a key");
                let inline = split_comment(rest.trim_start()).0;
                let key_indent = indent_of(&lines[idx]);
                if !inline.is_empty() && !matches!(inline, "{}" | "~" | "null" | "Null" | "NULL") {
                    return Err(format!(
                        "{key} is written as one line ({inline}), which Nekko will not rewrite in place."
                    ));
                }
                block = Block { start: idx + 1, end };
                parent = Some(idx);
                indent = child_indent(lines, block).unwrap_or(key_indent + 2);
                if end == idx + 1 {
                    // `key:`, `key: {}` or `key: null` with nothing under it: the rest is built under it.
                    return Ok(Found::Missing {
                        into: Block { start: idx + 1, end: idx + 1 },
                        indent: key_indent + 2,
                        rest: n + 1,
                        parent: Some(idx),
                    });
                }
            }
        }
    }
    Ok(Found::Missing { into: block, indent, rest: path.len(), parent })
}

// ---- rendering ----

fn plain_key(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '/'))
        && !matches!(
            s.to_ascii_lowercase().as_str(),
            "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "y" | "n"
        )
}

fn key_text(k: &str) -> String {
    if plain_key(k) { k.to_string() } else { Value::String(k.to_string()).to_string() }
}

fn scalar(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) if plain_key(s) => s.clone(),
        Value::String(s) => Value::String(s.clone()).to_string(),
        Value::Array(_) | Value::Object(_) => unreachable!("not a scalar"),
    }
}

/// `key: value` (or `key:` and an indented block) as lines at `indent`.
fn render(key: &str, value: &Value, indent: usize) -> Vec<String> {
    let pad = " ".repeat(indent);
    let key = key_text(key);
    match value {
        Value::Object(o) if o.is_empty() => vec![format!("{pad}{key}: {{}}")],
        Value::Array(a) if a.is_empty() => vec![format!("{pad}{key}: []")],
        Value::Object(o) => {
            let mut out = vec![format!("{pad}{key}:")];
            for (k, v) in o {
                out.extend(render(k, v, indent + 2));
            }
            out
        }
        Value::Array(items) => {
            let mut out = vec![format!("{pad}{key}:")];
            for item in items {
                out.extend(render_item(item, indent + 2));
            }
            out
        }
        other => vec![format!("{pad}{key}: {}", scalar(other))],
    }
}

fn render_item(item: &Value, indent: usize) -> Vec<String> {
    let pad = " ".repeat(indent);
    match item {
        Value::Object(o) if !o.is_empty() => {
            let mut lines = Vec::new();
            for (k, v) in o {
                lines.extend(render(k, v, indent + 2));
            }
            // The first key shares the dash's line.
            lines[0] = format!("{pad}- {}", &lines[0][indent + 2..]);
            lines
        }
        Value::Object(_) => vec![format!("{pad}- {{}}")],
        Value::Array(a) if a.is_empty() => vec![format!("{pad}- []")],
        Value::Array(a) => {
            let mut lines = Vec::new();
            for sub in a {
                lines.extend(render_item(sub, indent + 2));
            }
            lines[0] = format!("{pad}- {}", &lines[0][indent + 2..]);
            lines
        }
        other => vec![format!("{pad}- {}", scalar(other))],
    }
}

impl Document for Doc {
    fn text(&self) -> &str {
        &self.text
    }

    fn value(&self) -> Value {
        self.value.clone()
    }

    fn get(&self, path: &[String]) -> Option<Value> {
        path.iter().try_fold(self.value.clone(), |v, k| v.as_object()?.get(k).cloned())
    }

    fn set(&self, path: &[String], value: &Value) -> Result<String, String> {
        if path.is_empty() {
            return Err("Say which key to set.".into());
        }
        let mut lines = self.lines.clone();
        match locate(&lines, path)? {
            Found::At { line, end, .. } => {
                let indent = indent_of(&lines[line]);
                let key = path.last().expect("not empty");
                let old_rest =
                    parse_key(lines[line].trim_start_matches(' ')).map(|(_, r)| r.to_string()).unwrap_or_default();
                let mut new = render(key, value, indent);
                // The same scalar's line keeps the key's own text and its trailing comment.
                if new.len() == 1 && end == line + 1 {
                    let (_, comment) = split_comment(old_rest.trim_start());
                    if let Some(c) = comment {
                        new[0] = format!("{}  {c}", new[0]);
                    }
                    let original_key = &lines[line][indent..];
                    if let Some(colon) = original_key.find(':') {
                        let value_text =
                            new[0][indent..].split_once(": ").map(|(_, v)| v.to_string()).unwrap_or_default();
                        new[0] = format!("{}{}: {value_text}", " ".repeat(indent), &original_key[..colon]);
                    }
                }
                lines.splice(line..end, new);
            }
            Found::Missing { into, indent, rest, parent } => {
                let keys = &path[rest..];
                // `parent: {}` or a bare `parent:` becomes a block once it holds something.
                if let Some(p) = parent
                    && into.start == into.end
                    && let Some((_, r)) = parse_key(lines[p].trim_start_matches(' '))
                    && !split_comment(r.trim_start()).0.is_empty()
                {
                    let ind = indent_of(&lines[p]);
                    let name =
                        parse_key(lines[p].trim_start_matches(' ')).map(|(k, _)| key_text(&k)).unwrap_or_default();
                    lines[p] = format!("{}{name}:", " ".repeat(ind));
                }
                // Nest the remaining keys around the value, innermost first.
                let (leaf, outer) = keys.split_last().expect("something is missing");
                let mut block = render(leaf, value, indent + 2 * outer.len());
                for (depth, k) in outer.iter().enumerate().rev() {
                    block.insert(0, format!("{}{}:", " ".repeat(indent + 2 * depth), key_text(k)));
                }
                // After the block's last content line, before the comments and blank lines that trail it.
                // A file of only comments takes its first key after them.
                let none_yet = if parent.is_none() { into.end } else { into.start };
                let at =
                    (into.start..into.end).rev().find(|i| !is_blank_or_comment(&lines[*i])).map_or(none_yet, |i| i + 1);
                let at = at.min(lines.len());
                for (n, l) in block.into_iter().enumerate() {
                    lines.insert(at + n, l);
                }
            }
        }
        Ok(self.join(&lines))
    }

    fn remove(&self, path: &[String]) -> Result<String, String> {
        if path.is_empty() {
            return Err("Say which key to remove.".into());
        }
        let mut lines = self.lines.clone();
        let Found::At { line, end, parent } = locate(&lines, path)? else {
            return Ok(self.text.clone());
        };
        lines.drain(line..end);
        // A mapping left empty reads as `key: {}`, not as a null.
        if let Some(p) = parent {
            let still = node_end(&lines, p, lines.len());
            if still == p + 1
                && let Some((k, rest)) = parse_key(lines[p].trim_start_matches(' '))
                && split_comment(rest.trim_start()).0.is_empty()
            {
                lines[p] = format!("{}{}: {{}}", " ".repeat(indent_of(&lines[p])), key_text(&k));
            }
        }
        Ok(self.join(&lines))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn p(path: &[&str]) -> Vec<String> {
        path.iter().map(|s| s.to_string()).collect()
    }

    const HERMES: &str = "# Hermes config\nmodel:\n  default: claude-sonnet  # my pick\n  provider: anthropic\n\n# tools\ntoolsets:\n  - web\n  - terminal\nagent:\n  max_turns: 60\n";

    #[test]
    fn reads_values_and_paths() {
        let doc = Doc::parse(HERMES).unwrap();
        assert_eq!(doc.get(&p(&["model", "default"])), Some(json!("claude-sonnet")));
        assert_eq!(doc.get(&p(&["toolsets"])), Some(json!(["web", "terminal"])));
        assert_eq!(doc.get(&p(&["agent", "max_turns"])), Some(json!(60)));
        assert_eq!(doc.get(&p(&["nope"])), None);
    }

    #[test]
    fn changes_a_scalar_and_keeps_its_comment_and_everything_else() {
        let doc = Doc::parse(HERMES).unwrap();
        let out = doc.set(&p(&["model", "default"]), &json!("qwen3-8b")).unwrap();
        assert_eq!(out, HERMES.replace("claude-sonnet  # my pick", "qwen3-8b  # my pick"));
    }

    #[test]
    fn adds_a_key_inside_an_existing_block() {
        let doc = Doc::parse(HERMES).unwrap();
        let out = doc.set(&p(&["model", "base_url"]), &json!("http://127.0.0.1:11500/v1")).unwrap();
        assert!(out.contains("  provider: anthropic\n  base_url: \"http://127.0.0.1:11500/v1\"\n\n# tools"), "{out}");
        assert_eq!(Doc::parse(&out).unwrap().get(&p(&["model", "base_url"])), Some(json!("http://127.0.0.1:11500/v1")));
    }

    #[test]
    fn adds_a_nested_block_at_the_end_of_the_file() {
        let doc = Doc::parse(HERMES).unwrap();
        let out = doc
            .set(
                &p(&["providers", "nekko"]),
                &json!({ "baseUrl": "http://x/v1", "models": [{ "id": "a", "name": "A" }, { "id": "b" }] }),
            )
            .unwrap();
        assert!(out.starts_with(HERMES));
        assert!(out.ends_with("providers:\n  nekko:\n    baseUrl: \"http://x/v1\"\n    models:\n      - id: a\n        name: A\n      - id: b\n"), "{out}");
        let back = Doc::parse(&out).unwrap();
        assert_eq!(
            back.get(&p(&["providers", "nekko", "models"])),
            Some(json!([{ "id": "a", "name": "A" }, { "id": "b" }]))
        );
    }

    #[test]
    fn replaces_a_block_and_a_sequence_written_at_the_keys_own_indent() {
        let text = "a: 1\nlist:\n- x\n- y\nb: 2\n";
        let doc = Doc::parse(text).unwrap();
        assert_eq!(doc.get(&p(&["list"])), Some(json!(["x", "y"])));
        let out = doc.set(&p(&["list"]), &json!(["z"])).unwrap();
        assert_eq!(out, "a: 1\nlist:\n  - z\nb: 2\n");
        let out = doc.remove(&p(&["list"])).unwrap();
        assert_eq!(out, "a: 1\nb: 2\n");
    }

    #[test]
    fn builds_a_file_from_nothing_and_from_comments_only() {
        let doc = Doc::parse("").unwrap();
        assert_eq!(doc.set(&p(&["model", "default"]), &json!("m")).unwrap(), "model:\n  default: m\n");
        let doc = Doc::parse("# nothing yet\n").unwrap();
        assert_eq!(doc.set(&p(&["a"]), &json!(true)).unwrap(), "# nothing yet\na: true\n");
    }

    #[test]
    fn a_null_or_empty_parent_becomes_a_block() {
        for text in ["model:\nother: 1\n", "model: {}\nother: 1\n", "model: null\nother: 1\n"] {
            let doc = Doc::parse(text).unwrap();
            let out = doc.set(&p(&["model", "default"]), &json!("m")).unwrap();
            assert_eq!(out, "model:\n  default: m\nother: 1\n", "from {text:?}");
        }
    }

    #[test]
    fn removing_the_last_key_leaves_an_empty_mapping_and_removal_prunes_it() {
        let doc = Doc::parse("providers:\n  nekko:\n    a: 1\nother: 2\n").unwrap();
        let out = doc.remove(&p(&["providers", "nekko"])).unwrap();
        assert_eq!(out, "providers: {}\nother: 2\n");
        assert_eq!(Doc::parse(&out).unwrap().get(&p(&["providers"])), Some(json!({})));
    }

    #[test]
    fn quotes_what_would_be_read_as_something_else() {
        let doc = Doc::parse("").unwrap();
        let out = doc.set(&p(&["a"]), &json!({ "s": "true", "n": "123", "colon": "a: b", "empty": "", "url": "http://x/v1", "yes": 1, "list": [] })).unwrap();
        let back = Doc::parse(&out).unwrap();
        assert_eq!(
            back.get(&p(&["a"])),
            Some(
                json!({ "s": "true", "n": "123", "colon": "a: b", "empty": "", "url": "http://x/v1", "yes": 1, "list": [] })
            ),
            "{out}"
        );
        assert!(out.contains("\"yes\": 1"), "a key that reads as a boolean is quoted:\n{out}");
    }

    #[test]
    fn keeps_windows_line_endings_and_a_missing_final_newline() {
        let doc = Doc::parse("a: 1\r\nb:\r\n  c: 2\r\n").unwrap();
        let out = doc.set(&p(&["b", "d"]), &json!(3)).unwrap();
        assert_eq!(out, "a: 1\r\nb:\r\n  c: 2\r\n  d: 3\r\n");
        let doc = Doc::parse("a: 1").unwrap();
        assert_eq!(doc.set(&p(&["a"]), &json!(2)).unwrap(), "a: 2");
    }

    #[test]
    fn finds_quoted_keys() {
        let doc = Doc::parse("\"my key\": 1\n'other': 2\n").unwrap();
        assert_eq!(doc.get(&p(&["my key"])), Some(json!(1)));
        assert_eq!(doc.set(&p(&["my key"]), &json!(5)).unwrap(), "\"my key\": 5\n'other': 2\n");
        assert_eq!(doc.set(&p(&["other"]), &json!(9)).unwrap(), "\"my key\": 1\n'other': 9\n");
    }

    #[test]
    fn refuses_what_it_cannot_edit_safely() {
        assert!(Doc::parse("a:\n\tb: 1\n").is_err());
        assert!(Doc::parse("a: 1\n---\nb: 2\n").is_err());
        assert!(Doc::parse("a: [1\n").is_err());
        let err = Doc::parse("a: [1\n").err().unwrap();
        assert!(err.contains("line"), "{err}");
        let flow = Doc::parse("model: { default: x }\n").unwrap();
        assert!(flow.set(&p(&["model", "base_url"]), &json!("u")).is_err());
        // A scalar in the way of a nested key.
        let scalar_parent = Doc::parse("model: gpt\n").unwrap();
        assert!(scalar_parent.set(&p(&["model", "default"]), &json!("x")).is_err());
    }

    #[test]
    fn replacing_a_scalar_parent_with_an_object_is_an_explicit_set() {
        let doc = Doc::parse("model: gpt # old style\nx: 1\n").unwrap();
        let out = doc.set(&p(&["model"]), &json!({ "default": "gpt", "provider": "custom" })).unwrap();
        assert_eq!(out, "model:\n  default: gpt\n  provider: custom\nx: 1\n");
    }
}
