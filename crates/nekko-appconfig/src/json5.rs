//! A JSON5 reader that remembers where everything sits in the text, and an
//! editor that changes one key by splicing the file's own text. Comments,
//! quoting, indentation, trailing commas and line endings stay as the person
//! wrote them; only the bytes of the keys being changed move. It reads JSON,
//! JSONC and JSON5 (comments, single quotes, unquoted keys, trailing commas,
//! hex and signed numbers); what it writes is always plain JSON syntax, which
//! all three accept.

use serde_json::{Map, Number, Value};

#[derive(Debug, Clone)]
struct Member {
    key: String,
    /// Byte offset of the key's first character.
    start: usize,
    node: Node,
    /// Byte offset of the comma after this member, when there is one.
    comma: Option<usize>,
}

#[derive(Debug, Clone)]
enum Kind {
    Object(Vec<Member>),
    Array(Vec<Node>),
    Scalar(Value),
}

#[derive(Debug, Clone)]
struct Node {
    start: usize,
    end: usize,
    kind: Kind,
}

impl Node {
    fn value(&self) -> Value {
        match &self.kind {
            Kind::Scalar(v) => v.clone(),
            Kind::Array(items) => Value::Array(items.iter().map(Node::value).collect()),
            Kind::Object(members) => {
                let mut m = Map::new();
                for member in members {
                    // A repeated key: the last one wins, as in JSON.parse.
                    m.shift_remove(&member.key);
                    m.insert(member.key.clone(), member.node.value());
                }
                Value::Object(m)
            }
        }
    }
}

/// A parsed file: its text and where each value sits in it.
#[derive(Debug, Clone)]
pub struct Doc {
    text: String,
    root: Node,
}

struct Parser<'a> {
    s: &'a str,
    i: usize,
}

type Res<T> = Result<T, String>;

impl<'a> Parser<'a> {
    fn err<T>(&self, msg: &str) -> Res<T> {
        let before = &self.s[..self.i.min(self.s.len())];
        let line = before.matches('\n').count() + 1;
        let col = before.rsplit('\n').next().map_or(0, |l| l.chars().count()) + 1;
        Err(format!("line {line}, column {col}: {msg}"))
    }

    fn peek(&self) -> Option<char> {
        self.s[self.i..].chars().next()
    }

    fn eat(&mut self, c: char) -> bool {
        if self.peek() == Some(c) {
            self.i += c.len_utf8();
            true
        } else {
            false
        }
    }

    /// Whitespace and comments.
    fn ws(&mut self) -> Res<()> {
        loop {
            let rest = &self.s[self.i..];
            let Some(c) = rest.chars().next() else { return Ok(()) };
            if c.is_whitespace() || c == '\u{feff}' {
                self.i += c.len_utf8();
            } else if rest.starts_with("//") {
                self.i += rest.find(['\n', '\r', '\u{2028}', '\u{2029}']).unwrap_or(rest.len());
            } else if rest.starts_with("/*") {
                match rest.get(2..).and_then(|r| r.find("*/")) {
                    Some(n) => self.i += n + 4,
                    None => return self.err("this comment never ends"),
                }
            } else {
                return Ok(());
            }
        }
    }

    fn value(&mut self) -> Res<Node> {
        self.ws()?;
        let start = self.i;
        let Some(c) = self.peek() else { return self.err("the file ends where a value should be") };
        let kind = match c {
            '{' => self.object()?,
            '[' => self.array()?,
            '"' | '\'' => Kind::Scalar(Value::String(self.string()?)),
            _ => Kind::Scalar(self.word()?),
        };
        Ok(Node { start, end: self.i, kind })
    }

    fn object(&mut self) -> Res<Kind> {
        self.i += 1;
        let mut members: Vec<Member> = Vec::new();
        loop {
            self.ws()?;
            if self.eat('}') {
                break;
            }
            let start = self.i;
            let key = match self.peek() {
                Some('"' | '\'') => self.string()?,
                Some(c) if is_ident_start(c) => self.ident(),
                Some(_) => return self.err("expected a key or }"),
                None => return self.err("the file ends inside an object"),
            };
            self.ws()?;
            if !self.eat(':') {
                return self.err("expected : after the key");
            }
            let node = self.value()?;
            self.ws()?;
            let comma = if self.peek() == Some(',') {
                let at = self.i;
                self.i += 1;
                Some(at)
            } else {
                None
            };
            members.push(Member { key, start, node, comma });
            if comma.is_none() {
                self.ws()?;
                if self.eat('}') {
                    break;
                }
                return self.err("expected , or } after the value");
            }
        }
        Ok(Kind::Object(members))
    }

    fn array(&mut self) -> Res<Kind> {
        self.i += 1;
        let mut items = Vec::new();
        loop {
            self.ws()?;
            if self.eat(']') {
                break;
            }
            items.push(self.value()?);
            self.ws()?;
            if self.eat(',') {
                continue;
            }
            if self.eat(']') {
                break;
            }
            return self.err("expected , or ] after the value");
        }
        Ok(Kind::Array(items))
    }

    fn ident(&mut self) -> String {
        let start = self.i;
        while let Some(c) = self.peek() {
            if is_ident_start(c) || c.is_alphanumeric() {
                self.i += c.len_utf8();
            } else {
                break;
            }
        }
        self.s[start..self.i].to_string()
    }

    fn string(&mut self) -> Res<String> {
        let quote = self.peek().unwrap_or('"');
        self.i += 1;
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else { return self.err("this string never ends") };
            self.i += c.len_utf8();
            match c {
                c if c == quote => return Ok(out),
                '\n' | '\r' => return self.err("a string cannot run onto a new line"),
                '\\' => {
                    let Some(e) = self.peek() else { return self.err("this string never ends") };
                    self.i += e.len_utf8();
                    match e {
                        'n' => out.push('\n'),
                        'r' => out.push('\r'),
                        't' => out.push('\t'),
                        'b' => out.push('\u{8}'),
                        'f' => out.push('\u{c}'),
                        'v' => out.push('\u{b}'),
                        '0' => out.push('\0'),
                        'x' => out.push(self.hex(2)?),
                        'u' => {
                            let hi = self.hex_code(4)?;
                            if (0xD800..0xDC00).contains(&hi) && self.s[self.i..].starts_with("\\u") {
                                self.i += 2;
                                let lo = self.hex_code(4)?;
                                match char::from_u32(0x10000 + ((hi - 0xD800) << 10) + lo.wrapping_sub(0xDC00)) {
                                    Some(c) => out.push(c),
                                    None => return self.err("a bad \\u escape"),
                                }
                            } else {
                                out.push(char::from_u32(hi).unwrap_or('\u{fffd}'));
                            }
                        }
                        // A backslash before a line break continues the string.
                        '\r' => {
                            self.eat('\n');
                        }
                        '\n' | '\u{2028}' | '\u{2029}' => {}
                        other => out.push(other),
                    }
                }
                c => out.push(c),
            }
        }
    }

    fn hex_code(&mut self, n: usize) -> Res<u32> {
        let Some(digits) = self.s.get(self.i..self.i + n) else { return self.err("a bad escape") };
        match u32::from_str_radix(digits, 16) {
            Ok(v) => {
                self.i += n;
                Ok(v)
            }
            Err(_) => self.err("a bad escape"),
        }
    }

    fn hex(&mut self, n: usize) -> Res<char> {
        let v = self.hex_code(n)?;
        Ok(char::from_u32(v).unwrap_or('\u{fffd}'))
    }

    /// A number, `true`, `false`, `null`, `Infinity` or `NaN`.
    fn word(&mut self) -> Res<Value> {
        let start = self.i;
        while let Some(c) = self.peek() {
            if c.is_alphanumeric() || matches!(c, '+' | '-' | '.' | '_' | '$') {
                self.i += c.len_utf8();
            } else {
                break;
            }
        }
        let w = &self.s[start..self.i];
        match w {
            "true" => return Ok(Value::Bool(true)),
            "false" => return Ok(Value::Bool(false)),
            "null" => return Ok(Value::Null),
            "" => return self.err("expected a value"),
            _ => {}
        }
        let (neg, digits) = match w.as_bytes()[0] {
            b'-' => (true, &w[1..]),
            b'+' => (false, &w[1..]),
            _ => (false, w),
        };
        if matches!(digits, "Infinity" | "NaN") {
            // JSON has no such number; a reader that must keep going reads it as null.
            return Ok(Value::Null);
        }
        let parsed = if let Some(hex) = digits.strip_prefix("0x").or_else(|| digits.strip_prefix("0X")) {
            i64::from_str_radix(hex, 16).ok().map(|n| Value::from(if neg { -n } else { n }))
        } else if let Ok(n) = digits.parse::<i64>() {
            Some(Value::from(if neg { -n } else { n }))
        } else {
            let fixed = {
                let mut d = digits.to_string();
                if d.starts_with('.') {
                    d.insert(0, '0');
                }
                d.replace(".e", ".0e").replace(".E", ".0E")
            };
            let fixed = fixed.strip_suffix('.').map_or(fixed.clone(), |f| format!("{f}.0"));
            fixed.parse::<f64>().ok().and_then(Number::from_f64).map(|n| {
                let f = n.as_f64().unwrap_or(0.0);
                Number::from_f64(if neg { -f } else { f }).map_or(Value::Null, Value::Number)
            })
        };
        match parsed {
            Some(v) => Ok(v),
            None => {
                self.i = start;
                self.err(&format!("`{w}` is not a value"))
            }
        }
    }
}

fn is_ident_start(c: char) -> bool {
    c == '_' || c == '$' || c.is_alphabetic()
}

impl Doc {
    /// Reads `text`. An error names the line and column.
    pub fn parse(text: &str) -> Result<Doc, String> {
        let mut p = Parser { s: text, i: 0 };
        let root = p.value()?;
        p.ws()?;
        if p.i < text.len() {
            return p.err("there is more after the top-level value");
        }
        Ok(Doc { text: text.to_string(), root })
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    /// The whole file as a value.
    pub fn value(&self) -> Value {
        self.root.value()
    }

    /// The value at `path` (object keys), or None.
    pub fn get(&self, path: &[String]) -> Option<Value> {
        let mut node = &self.root;
        for seg in path {
            let Kind::Object(members) = &node.kind else { return None };
            node = &members.iter().rev().find(|m| &m.key == seg)?.node;
        }
        Some(node.value())
    }

    /// The file's text with `path` set to `value`, creating the objects on the way.
    pub fn set(&self, path: &[String], value: &Value) -> Result<String, String> {
        if path.is_empty() {
            return Err("there is no key to set".into());
        }
        if !matches!(self.root.kind, Kind::Object(_)) {
            return Err("the file's top level is not an object".into());
        }
        let mut node = &self.root;
        for (depth, seg) in path.iter().enumerate() {
            let Kind::Object(members) = &node.kind else {
                return Err(format!(
                    "`{}` is not an object, so `{}` cannot go inside it",
                    path[..depth].join("."),
                    seg
                ));
            };
            match members.iter().rev().find(|m| &m.key == seg) {
                Some(m) if depth + 1 == path.len() => {
                    let indent = self.line_indent(m.start);
                    let text = self.pretty(value, &indent);
                    return Ok(self.splice(&[(m.node.start, m.node.end, text)]));
                }
                Some(m) => node = &m.node,
                None => {
                    let nested = path[depth + 1..].iter().rev().fold(value.clone(), |inner, key| {
                        let mut m = Map::new();
                        m.insert(key.clone(), inner);
                        Value::Object(m)
                    });
                    return Ok(self.insert(node, seg, &nested));
                }
            }
        }
        unreachable!("the loop returns on the last segment")
    }

    /// The file's text with `path` removed (unchanged when it is not there).
    pub fn remove(&self, path: &[String]) -> Result<String, String> {
        let Some((last, parents)) = path.split_last() else { return Err("there is no key to remove".into()) };
        let mut node = &self.root;
        for seg in parents {
            let Kind::Object(members) = &node.kind else { return Ok(self.text.clone()) };
            let Some(m) = members.iter().rev().find(|m| &m.key == seg) else { return Ok(self.text.clone()) };
            node = &m.node;
        }
        let Kind::Object(members) = &node.kind else { return Ok(self.text.clone()) };
        let Some(k) = members.iter().rposition(|m| &m.key == last) else { return Ok(self.text.clone()) };
        let m = &members[k];
        let t = &self.text;

        let mut end = m.comma.map_or(m.node.end, |c| c + 1);
        end = self.after_line_comment(end);
        let mut start = m.start;
        let mut edits: Vec<(usize, usize, String)> = Vec::new();
        if self.starts_line(m.start) {
            start = self.line_start(m.start);
            // The whole line goes, with its break, when nothing else is on it.
            let rest = &t[end..];
            let blank = rest.find('\n').filter(|n| rest[..*n].trim().is_empty());
            if let Some(n) = blank {
                end += n + 1;
            }
            if m.comma.is_none()
                && k > 0
                && let Some(c) = members[k - 1].comma
            {
                edits.push((c, c + 1, String::new()));
            }
        } else if m.comma.is_some() {
            // Inline: `a: 1, b: 2` loses `a: 1, `.
            while t[end..].starts_with([' ', '\t']) {
                end += 1;
            }
        } else if k > 0
            && let Some(c) = members[k - 1].comma
        {
            // Inline and last: `a: 1, b: 2` loses `, b: 2`.
            start = c;
            end = m.node.end;
        }
        edits.push((start, end, String::new()));
        Ok(self.splice(&edits))
    }

    /// Applies edits (byte ranges and their new text) from the back, so the offsets hold.
    fn splice(&self, edits: &[(usize, usize, String)]) -> String {
        let mut sorted: Vec<&(usize, usize, String)> = edits.iter().collect();
        sorted.sort_by_key(|e| std::cmp::Reverse(e.0));
        let mut out = self.text.clone();
        for (start, end, with) in sorted {
            out.replace_range(*start..*end, with);
        }
        out
    }

    /// A new member `key: value` at the end of `object`.
    fn insert(&self, object: &Node, key: &str, value: &Value) -> String {
        let Kind::Object(members) = &object.kind else { return self.text.clone() };
        let key_json = Value::String(key.to_string()).to_string();
        // An empty `{}` is laid out the way the rest of the file is, not squeezed onto one line.
        let multiline = members.is_empty() || self.text[object.start..object.end].contains('\n');
        let closing_indent = self.line_indent(object.start);
        let unit = self.indent_unit();
        let indent = match members.first() {
            Some(first) if self.starts_line(first.start) => self.line_indent(first.start),
            _ => format!("{closing_indent}{unit}"),
        };
        if !multiline {
            let entry = format!("{key_json}: {}", value);
            return match members.last() {
                None => unreachable!("an empty object is laid out on several lines"),
                Some(last) => match last.comma {
                    Some(c) => self.splice(&[(c + 1, c + 1, format!(" {entry},"))]),
                    None => self.splice(&[(last.node.end, last.node.end, format!(", {entry}"))]),
                },
            };
        }
        let entry = format!("{key_json}: {}", self.pretty(value, &indent));
        let eol = self.eol();
        match members.last() {
            None => {
                let inside = &self.text[object.start + 1..object.end - 1];
                let new = format!("{eol}{indent}{entry}{eol}{closing_indent}");
                if inside.trim().is_empty() {
                    self.splice(&[(object.start + 1, object.end - 1, new)])
                } else {
                    // Comments inside an empty object stay where they are.
                    self.splice(&[(object.end - 1, object.end - 1, new)])
                }
            }
            Some(last) => match last.comma {
                Some(c) => {
                    let at = self.after_line_comment(c + 1);
                    self.splice(&[(at, at, format!("{eol}{indent}{entry},"))])
                }
                None => {
                    let at = self.after_line_comment(last.node.end);
                    if at == last.node.end {
                        self.splice(&[(at, at, format!(",{eol}{indent}{entry}"))])
                    } else {
                        // The comma goes right after the value, the member after its line comment.
                        self.splice(&[
                            (last.node.end, last.node.end, ",".to_string()),
                            (at, at, format!("{eol}{indent}{entry}")),
                        ])
                    }
                }
            },
        }
    }

    fn eol(&self) -> &'static str {
        if self.text.contains("\r\n") { "\r\n" } else { "\n" }
    }

    /// The indent of the first top-level key that starts its line, else two spaces.
    fn indent_unit(&self) -> String {
        if let Kind::Object(members) = &self.root.kind
            && let Some(first) = members.first()
            && self.starts_line(first.start)
        {
            let indent = self.line_indent(first.start);
            if !indent.is_empty() {
                return indent;
            }
        }
        "  ".to_string()
    }

    fn line_start(&self, at: usize) -> usize {
        self.text[..at].rfind('\n').map_or(0, |n| n + 1)
    }

    fn line_indent(&self, at: usize) -> String {
        let start = self.line_start(at);
        self.text[start..].chars().take_while(|c| *c == ' ' || *c == '\t').collect()
    }

    fn starts_line(&self, at: usize) -> bool {
        self.text[self.line_start(at)..at].trim().is_empty()
    }

    /// `at`, or past a `// comment` that follows on the same line.
    fn after_line_comment(&self, at: usize) -> usize {
        let rest = &self.text[at..];
        let spaces = rest.len() - rest.trim_start_matches([' ', '\t']).len();
        if rest[spaces..].starts_with("//") { at + rest.find(['\n', '\r']).unwrap_or(rest.len()) } else { at }
    }

    /// `value` as JSON text laid out in the file's own indent, its lines starting at `base`.
    fn pretty(&self, value: &Value, base: &str) -> String {
        let text = pretty(value, base, &self.indent_unit());
        if self.eol() == "\r\n" { text.replace('\n', "\r\n") } else { text }
    }
}

fn pretty(value: &Value, base: &str, unit: &str) -> String {
    match value {
        Value::Object(m) if !m.is_empty() => {
            let inner = format!("{base}{unit}");
            let rows: Vec<String> = m
                .iter()
                .map(|(k, v)| format!("{inner}{}: {}", Value::String(k.clone()), pretty(v, &inner, unit)))
                .collect();
            format!("{{\n{}\n{base}}}", rows.join(",\n"))
        }
        Value::Array(items) if !items.is_empty() => {
            let flat = items.iter().all(|v| !v.is_object() && !v.is_array());
            let short = value.to_string();
            if flat && short.len() <= 72 {
                return format!("[{}]", items.iter().map(Value::to_string).collect::<Vec<_>>().join(", "));
            }
            let inner = format!("{base}{unit}");
            let rows: Vec<String> = items.iter().map(|v| format!("{inner}{}", pretty(v, &inner, unit))).collect();
            format!("[\n{}\n{base}]", rows.join(",\n"))
        }
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn p(path: &str) -> Vec<String> {
        path.split('.').map(str::to_string).collect()
    }

    #[test]
    fn reads_json5() {
        let doc = Doc::parse(
            "// top\n{\n  /* c */ unquoted: 'single', \"n\": +0x10, f: .5, list: [1, 2,], nested: { a: null, }, \n}\n",
        )
        .unwrap();
        assert_eq!(
            doc.value(),
            json!({ "unquoted": "single", "n": 16, "f": 0.5, "list": [1, 2], "nested": { "a": null } })
        );
    }

    #[test]
    fn reads_escapes_and_a_bom() {
        let doc = Doc::parse("\u{feff}{ \"s\": \"a\\u0041\\n\\x42\\ud83d\\ude00\" }").unwrap();
        assert_eq!(doc.get(&p("s")), Some(json!("aA\nB\u{1f600}")));
    }

    #[test]
    fn names_the_line_of_a_mistake() {
        let err = Doc::parse("{\n  a: 1\n  b: 2\n}").unwrap_err();
        assert!(err.starts_with("line 3, column 3"), "{err}");
        assert!(Doc::parse("{ a: [1, 2 }").is_err());
        assert!(Doc::parse("{ a: 1 } trailing").is_err());
        assert!(Doc::parse("{ a: 'open }").is_err());
        assert!(Doc::parse("").is_err());
    }

    #[test]
    fn replaces_a_value_in_place() {
        let text = "{\n  // keep me\n  a: 1, // and me\n  b: { c: 'x' },\n}\n";
        let doc = Doc::parse(text).unwrap();
        let out = doc.set(&p("a"), &json!(2)).unwrap();
        assert_eq!(out, "{\n  // keep me\n  a: 2, // and me\n  b: { c: 'x' },\n}\n");
        let out = doc.set(&p("b.c"), &json!("y")).unwrap();
        assert_eq!(out, "{\n  // keep me\n  a: 1, // and me\n  b: { c: \"y\" },\n}\n");
    }

    #[test]
    fn adds_a_member_after_a_trailing_comma_and_its_comment() {
        let doc = Doc::parse("{\n  a: 1, // note\n}\n").unwrap();
        let out = doc.set(&p("b"), &json!({ "x": [1, 2] })).unwrap();
        assert_eq!(out, "{\n  a: 1, // note\n  \"b\": {\n    \"x\": [1, 2]\n  },\n}\n");
        assert_eq!(Doc::parse(&out).unwrap().value(), json!({ "a": 1, "b": { "x": [1, 2] } }));
    }

    #[test]
    fn adds_a_member_without_a_trailing_comma() {
        let doc = Doc::parse("{\n    \"a\": 1 // note\n}").unwrap();
        let out = doc.set(&p("b"), &json!(true)).unwrap();
        assert_eq!(out, "{\n    \"a\": 1, // note\n    \"b\": true\n}");
    }

    #[test]
    fn creates_the_objects_on_the_way_and_fills_empty_ones() {
        let doc = Doc::parse("{}").unwrap();
        let out = doc.set(&p("models.providers.nekko"), &json!({ "api": "x" })).unwrap();
        assert_eq!(
            out,
            "{\n  \"models\": {\n    \"providers\": {\n      \"nekko\": {\n        \"api\": \"x\"\n      }\n    }\n  }\n}"
        );
        let doc = Doc::parse("{\n  models: {\n    mode: 'merge',\n  },\n}\n").unwrap();
        let out = doc.set(&p("models.providers.nekko.auth"), &json!("none")).unwrap();
        assert!(out.contains("mode: 'merge',"), "{out}");
        assert_eq!(Doc::parse(&out).unwrap().get(&p("models.providers.nekko.auth")), Some(json!("none")));
    }

    #[test]
    fn adds_to_a_one_line_object() {
        let doc = Doc::parse("{ a: 1 }").unwrap();
        assert_eq!(doc.set(&p("b"), &json!(2)).unwrap(), "{ a: 1, \"b\": 2 }");
        let doc = Doc::parse("{ }").unwrap();
        assert_eq!(doc.set(&p("b"), &json!(2)).unwrap(), "{\n  \"b\": 2\n}");
    }

    #[test]
    fn follows_the_files_indent_and_line_endings() {
        let doc = Doc::parse("{\r\n\t\"a\": 1\r\n}").unwrap();
        let out = doc.set(&p("b"), &json!({ "c": 1 })).unwrap();
        assert_eq!(out, "{\r\n\t\"a\": 1,\r\n\t\"b\": {\r\n\t\t\"c\": 1\r\n\t}\r\n}");
    }

    #[test]
    fn refuses_to_write_inside_a_value_that_is_not_an_object() {
        let doc = Doc::parse("{ a: 'text' }").unwrap();
        assert!(doc.set(&p("a.b"), &json!(1)).unwrap_err().contains("not an object"));
        assert!(Doc::parse("[1]").unwrap().set(&p("a"), &json!(1)).is_err());
    }

    #[test]
    fn removes_members_and_keeps_the_rest() {
        let text = "{\n  a: 1,\n  // about b\n  b: 2, // why\n  c: 3\n}\n";
        let doc = Doc::parse(text).unwrap();
        assert_eq!(doc.remove(&p("b")).unwrap(), "{\n  a: 1,\n  // about b\n  c: 3\n}\n");
        // The last member takes the comma before it along.
        assert_eq!(doc.remove(&p("c")).unwrap(), "{\n  a: 1,\n  // about b\n  b: 2 // why\n}\n");
        assert_eq!(doc.remove(&p("zzz")).unwrap(), text);
        assert_eq!(doc.remove(&p("a.b")).unwrap(), text);
    }

    #[test]
    fn removing_the_last_member_leaves_strict_json_strict() {
        let doc = Doc::parse("{\n  \"a\": 1,\n  \"b\": 2\n}").unwrap();
        let out = doc.remove(&p("b")).unwrap();
        assert_eq!(out, "{\n  \"a\": 1\n}");
        assert_eq!(Doc::parse("{ a: 1, b: 2 }").unwrap().remove(&p("b")).unwrap(), "{ a: 1 }");
        assert_eq!(Doc::parse("{ a: 1, b: 2 }").unwrap().remove(&p("a")).unwrap(), "{ b: 2 }");
        assert_eq!(Doc::parse("{\n  \"a\": 1\n}").unwrap().remove(&p("a")).unwrap(), "{\n}");
    }

    #[test]
    fn a_repeated_key_reads_as_the_last_one() {
        let doc = Doc::parse("{ a: 1, a: 2 }").unwrap();
        assert_eq!(doc.get(&p("a")), Some(json!(2)));
        assert_eq!(doc.set(&p("a"), &json!(3)).unwrap(), "{ a: 1, a: 3 }");
    }
}
