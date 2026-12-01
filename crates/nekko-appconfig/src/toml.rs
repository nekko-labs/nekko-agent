//! A TOML config edited in place (Codex's `config.toml`), through `toml_edit`,
//! which keeps comments, key order, quoting and spacing of everything it does
//! not touch. The [`Document`] contract is the JSON one: values are
//! `serde_json::Value`s, a path is a list of keys.

use crate::Document;
use serde_json::{Map, Number, Value};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Table, TomlError, Value as TomlValue};

pub struct Doc {
    text: String,
    doc: DocumentMut,
}

impl Doc {
    pub fn parse(text: &str) -> Result<Doc, String> {
        let doc: DocumentMut = text.parse().map_err(|e: TomlError| describe(&e))?;
        Ok(Doc { text: text.to_string(), doc })
    }
}

/// `line 4, column 7: <message>`, without the source excerpt `toml_edit` also prints.
fn describe(e: &TomlError) -> String {
    let first = e.to_string();
    let first = first.lines().next().unwrap_or_default().trim_start_matches("TOML parse error at ").to_string();
    format!("{first}: {}", e.message())
}

fn item_value(item: &Item) -> Value {
    match item {
        Item::None => Value::Null,
        Item::Value(v) => toml_value(v),
        Item::Table(t) => table_value(t),
        Item::ArrayOfTables(a) => Value::Array(a.iter().map(table_value).collect()),
    }
}

fn table_value(t: &Table) -> Value {
    Value::Object(t.iter().map(|(k, v)| (k.to_string(), item_value(v))).collect::<Map<_, _>>())
}

fn toml_value(v: &TomlValue) -> Value {
    match v {
        TomlValue::String(s) => Value::String(s.value().clone()),
        TomlValue::Integer(i) => Value::Number((*i.value()).into()),
        TomlValue::Float(f) => Number::from_f64(*f.value()).map_or(Value::Null, Value::Number),
        TomlValue::Boolean(b) => Value::Bool(*b.value()),
        TomlValue::Datetime(d) => Value::String(d.value().to_string()),
        TomlValue::Array(a) => Value::Array(a.iter().map(toml_value).collect()),
        TomlValue::InlineTable(t) => Value::Object(t.iter().map(|(k, v)| (k.to_string(), toml_value(v))).collect()),
    }
}

/// A JSON value as a TOML value; `null` has no TOML form.
fn to_toml_value(v: &Value) -> Result<TomlValue, String> {
    Ok(match v {
        Value::Null => return Err("TOML has no null value.".into()),
        Value::Bool(b) => TomlValue::from(*b),
        Value::Number(n) => match n.as_i64() {
            Some(i) => TomlValue::from(i),
            None => TomlValue::from(n.as_f64().ok_or("That number does not fit TOML.")?),
        },
        Value::String(s) => TomlValue::from(s.as_str()),
        Value::Array(a) => {
            let mut array = Array::new();
            for item in a {
                array.push(to_toml_value(item)?);
            }
            TomlValue::Array(array)
        }
        Value::Object(o) => {
            let mut t = InlineTable::new();
            for (k, v) in o {
                t.insert(k, to_toml_value(v)?);
            }
            TomlValue::InlineTable(t)
        }
    })
}

/// An object as a real `[table]`, nested objects as sub-tables, so what Nekko adds reads like hand-written TOML.
fn to_table(o: &Map<String, Value>) -> Result<Table, String> {
    let mut t = Table::new();
    for (k, v) in o {
        match v {
            Value::Object(inner) => {
                t.insert(k, Item::Table(to_table(inner)?));
            }
            other => {
                t.insert(k, Item::Value(to_toml_value(other)?));
            }
        }
    }
    Ok(t)
}

/// The table at `path`, made when missing. A parent that exists as something
/// other than a table cannot hold a key.
fn table_at<'a>(root: &'a mut Table, path: &[String]) -> Result<&'a mut Table, String> {
    let mut table = root;
    for key in path {
        if !table.contains_key(key) {
            let mut t = Table::new();
            // Created only to hold what is inside it: no `[parent]` header of its own.
            t.set_implicit(true);
            table.insert(key, Item::Table(t));
        }
        table = match table.get_mut(key) {
            Some(Item::Table(t)) => t,
            Some(Item::Value(TomlValue::InlineTable(_))) => {
                return Err(format!("{key} is an inline table, which Nekko will not rewrite."));
            }
            _ => return Err(format!("{key} is not a table, so Nekko cannot add keys under it.")),
        };
    }
    Ok(table)
}

impl Document for Doc {
    fn text(&self) -> &str {
        &self.text
    }

    fn value(&self) -> Value {
        table_value(self.doc.as_table())
    }

    fn get(&self, path: &[String]) -> Option<Value> {
        path.iter().try_fold(self.value(), |v, k| v.as_object()?.get(k).cloned())
    }

    fn set(&self, path: &[String], value: &Value) -> Result<String, String> {
        let (last, parents) = path.split_last().ok_or("Say which key to set.")?;
        let mut doc = self.doc.clone();
        let table = table_at(doc.as_table_mut(), parents)?;
        let item = match value {
            Value::Object(o) => Item::Table(to_table(o)?),
            other => {
                let mut new = to_toml_value(other)?;
                // The value changes; a comment or spacing around the old one stays.
                if let Some(Item::Value(old)) = table.get(last) {
                    *new.decor_mut() = old.decor().clone();
                }
                Item::Value(new)
            }
        };
        // An existing key keeps its own spacing and the comment above it; only its value is swapped.
        match table.get_mut(last) {
            Some(slot) => *slot = item,
            None => {
                table.insert(last, item);
            }
        }
        Ok(doc.to_string())
    }

    fn remove(&self, path: &[String]) -> Result<String, String> {
        let (last, parents) = path.split_last().ok_or("Say which key to remove.")?;
        let mut doc = self.doc.clone();
        let mut table = doc.as_table_mut();
        for key in parents {
            table = match table.get_mut(key) {
                Some(Item::Table(t)) => t,
                _ => return Ok(doc.to_string()),
            };
        }
        table.remove(last);
        Ok(doc.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn p(path: &[&str]) -> Vec<String> {
        path.iter().map(|s| s.to_string()).collect()
    }

    const FILE: &str = "# my codex\nmodel = \"gpt-5\"  # the default\n\n[model_providers.other]\nname = \"Other\"\nbase_url = \"https://example.test/v1\"\n\n[projects.\"/work\"]\ntrust_level = \"trusted\"\n";

    #[test]
    fn reads_values_and_paths() {
        let doc = Doc::parse(FILE).unwrap();
        assert_eq!(doc.get(&p(&["model"])), Some(json!("gpt-5")));
        assert_eq!(doc.get(&p(&["model_providers", "other", "name"])), Some(json!("Other")));
        assert_eq!(doc.get(&p(&["projects", "/work", "trust_level"])), Some(json!("trusted")));
        assert_eq!(doc.get(&p(&["nope"])), None);
    }

    #[test]
    fn adds_a_table_and_leaves_everything_else_byte_for_byte() {
        let doc = Doc::parse(FILE).unwrap();
        let provider = json!({ "name": "Nekko", "base_url": "http://127.0.0.1:11500/v1", "wire_api": "responses" });
        let out = doc.set(&p(&["model_providers", "nekko"]), &provider).unwrap();
        // The new table sits with its siblings; everything else is byte for byte as it was.
        let new_table = "[model_providers.nekko]\nname = \"Nekko\"\nbase_url = \"http://127.0.0.1:11500/v1\"\nwire_api = \"responses\"\n\n";
        assert_eq!(out.replace(new_table, ""), FILE, "{out}");
        assert!(out.contains("[model_providers.nekko]"));
        assert!(out.contains("base_url = \"http://127.0.0.1:11500/v1\""));
        assert!(out.contains("wire_api = \"responses\""));
        let back = Doc::parse(&out).unwrap();
        assert_eq!(back.get(&p(&["model_providers", "nekko", "name"])), Some(json!("Nekko")));
        assert_eq!(back.get(&p(&["model_providers", "other", "name"])), Some(json!("Other")));
    }

    #[test]
    fn changing_a_value_keeps_its_comment() {
        let doc = Doc::parse(FILE).unwrap();
        let out = doc.set(&p(&["model"]), &json!("qwen3")).unwrap();
        assert!(out.contains("model = \"qwen3\"  # the default"), "{out}");
        assert!(out.contains("# my codex"));
    }

    #[test]
    fn a_new_top_level_key_goes_before_the_tables() {
        let doc = Doc::parse(FILE).unwrap();
        let out = doc.set(&p(&["model_provider"]), &json!("nekko")).unwrap();
        let top = out.find("model_provider = \"nekko\"").unwrap();
        assert!(top < out.find("[model_providers.other]").unwrap(), "{out}");
        assert!(Doc::parse(&out).is_ok());
    }

    #[test]
    fn removes_a_key_and_a_whole_table() {
        let doc = Doc::parse(FILE).unwrap();
        let out = doc.remove(&p(&["model_providers", "other"])).unwrap();
        assert!(!out.contains("other"));
        assert!(out.contains("[projects.\"/work\"]"));
        let out = doc.remove(&p(&["model"])).unwrap();
        assert!(!out.contains("gpt-5"));
        // Removing what is not there changes nothing.
        assert_eq!(doc.remove(&p(&["x", "y"])).unwrap(), FILE);
    }

    #[test]
    fn builds_an_empty_file() {
        let doc = Doc::parse("").unwrap();
        let out = doc.set(&p(&["model_providers", "nekko"]), &json!({ "name": "Nekko" })).unwrap();
        assert_eq!(out, "[model_providers.nekko]\nname = \"Nekko\"\n");
    }

    #[test]
    fn refuses_a_file_that_does_not_parse_with_its_line() {
        let err = Doc::parse("model = \n[x\n").err().unwrap();
        assert!(err.contains("line"), "{err}");
    }

    #[test]
    fn will_not_add_keys_under_a_value() {
        let doc = Doc::parse(FILE).unwrap();
        assert!(doc.set(&p(&["model", "x"]), &json!(1)).is_err());
        let doc = Doc::parse("a = { b = 1 }\n").unwrap();
        assert!(doc.set(&p(&["a", "c"]), &json!(2)).is_err());
    }
}
