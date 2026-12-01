//! Repositories from a phone (decision 0136): `repos:list` and `repos:clone`,
//! screened as `phoneRepo` in packages/shared/src/phone-access.ts. Limits and
//! keys come from `phone-access.json` (`repo`), never from a phone's request.
//!
//! This only checks the request's shape. The daemon still refuses a clone
//! address that is not the connected provider's https address for that
//! repository (`crates/nekkod/src/repos.rs`), so the connector's token never
//! goes anywhere else, whoever asks.
use serde_json::Value;
use std::sync::OnceLock;

fn policy() -> &'static Value {
    static POLICY: OnceLock<Value> = OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json")).unwrap_or(Value::Null)["repo"].clone()
    })
}

/// A missing number allows nothing.
fn limit(key: &str) -> usize {
    policy()[key].as_u64().unwrap_or(0) as usize
}

fn listed(key: &str, value: &str) -> bool {
    policy()[key].as_array().is_some_and(|a| a.iter().any(|v| v.as_str() == Some(value)))
}

/// UTF-16 length, as the TS gate's `.length`.
fn chars(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `repos:list`: an optional search, nothing else. `Err((code, detail))` on refusal.
pub fn screen_list(args: &[Value]) -> Result<(), (&'static str, &'static str)> {
    if args.len() > 1 {
        return Err(("option-denied", "extra argument"));
    }
    match args.first() {
        None => Ok(()),
        Some(Value::String(q)) if chars(q) <= limit("queryChars") && !q.contains('\0') => Ok(()),
        Some(_) => Err(("value-invalid", "search")),
    }
}

/// `repos:clone`: a repository as `repos:list` returned it, and optionally `{ sessionId }`.
pub fn screen_clone(args: &[Value]) -> Result<(), (&'static str, String)> {
    if args.is_empty() || args.len() > 2 {
        return Err(("value-invalid", "repository".into()));
    }
    repo(&args[0])?;
    if let Some(opts) = args.get(1) {
        let Some(opts) = opts.as_object() else { return Err(("value-invalid", "repos:clone options".into())) };
        if let Some(key) = opts.keys().find(|k| k.as_str() != "sessionId") {
            return Err(("option-denied", key.clone()));
        }
        if let Some(id) = opts.get("sessionId")
            && !id.as_str().is_some_and(|s| !s.is_empty() && chars(s) <= limit("sessionIdChars"))
        {
            return Err(("value-invalid", "session id".into()));
        }
    }
    Ok(())
}

fn repo(v: &Value) -> Result<(), (&'static str, String)> {
    let Some(o) = v.as_object() else { return Err(("value-invalid", "repository".into())) };
    if let Some(key) = o.keys().find(|k| !listed("keys", k)) {
        return Err(("option-denied", key.clone()));
    }
    if !o.get("provider").and_then(Value::as_str).is_some_and(|p| listed("providers", p)) {
        return Err(("value-invalid", "provider".into()));
    }
    let full = o.get("fullName").and_then(Value::as_str).unwrap_or_default();
    let parts: Vec<&str> = full.split('/').collect();
    let bad_part = |p: &&str| {
        p.is_empty()
            || *p == "."
            || *p == ".."
            || p.chars().any(|c| c.is_whitespace() || c == '\u{feff}' || c == '\\' || c == '\0')
    };
    if full.is_empty() || chars(full) > limit("fullNameChars") || parts.len() < 2 || parts.iter().any(bad_part) {
        return Err(("value-invalid", "fullName".into()));
    }
    if !o
        .get("cloneUrl")
        .and_then(Value::as_str)
        .is_some_and(|u| u.starts_with("https://") && chars(u) <= limit("urlChars"))
    {
        return Err(("value-invalid", "cloneUrl".into()));
    }
    for key in policy()["textKeys"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some(v) = o.get(key)
            && v.as_str().is_none_or(|s| chars(s) > limit("textChars"))
        {
            return Err(("value-invalid", key.to_string()));
        }
    }
    if o.get("private").is_some_and(|p| !p.is_boolean()) {
        return Err(("value-invalid", "private".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn repo() -> Value {
        json!({ "provider": "github", "id": "1", "fullName": "acme/app", "cloneUrl": "https://github.com/acme/app.git",
            "webUrl": "https://github.com/acme/app", "defaultBranch": "main", "private": true, "description": "App",
            "updatedAt": "2026-12-01T00:00:00Z" })
    }

    fn with(key: &str, value: Value) -> Value {
        let mut r = repo();
        r[key] = value;
        r
    }

    #[test]
    fn lists_with_an_optional_bounded_search() {
        assert!(screen_list(&[]).is_ok());
        assert!(screen_list(&[json!("app")]).is_ok());
        assert_eq!(screen_list(&[json!(1)]), Err(("value-invalid", "search")));
        assert_eq!(screen_list(&[json!("x".repeat(201))]), Err(("value-invalid", "search")));
        assert_eq!(screen_list(&[json!("a\0b")]), Err(("value-invalid", "search")));
        assert_eq!(screen_list(&[json!("a"), json!("b")]), Err(("option-denied", "extra argument")));
    }

    #[test]
    fn clones_only_a_repository_shaped_like_the_list_returns_it() {
        assert!(screen_clone(&[repo()]).is_ok());
        assert!(screen_clone(&[repo(), json!({ "sessionId": "s1" })]).is_ok());
        let gitlab = json!({ "provider": "gitlab", "fullName": "group/sub/app", "cloneUrl": "https://gitlab.com/group/sub/app.git" });
        assert!(screen_clone(&[gitlab]).is_ok());
        let code = |args: &[Value]| screen_clone(args).err().map(|(c, _)| c);
        for args in [
            vec![],
            vec![Value::Null],
            vec![with("provider", json!("bitbucket"))],
            vec![with("fullName", json!("app"))],
            vec![with("fullName", json!("acme/../etc"))],
            vec![with("fullName", json!("acme/my app"))],
            vec![with("cloneUrl", json!("ssh://git@github.com/acme/app"))],
            vec![with("private", json!("yes"))],
            vec![with("description", json!(1))],
            vec![repo(), json!({ "sessionId": "" })],
            vec![repo(), json!({}), json!("extra")],
        ] {
            assert_eq!(code(&args), Some("value-invalid"), "{args:?}");
        }
        assert_eq!(code(&[with("token", json!("x"))]), Some("option-denied"));
        assert_eq!(code(&[repo(), json!({ "sessionId": "s1", "path": "/tmp" })]), Some("option-denied"));
    }
}
