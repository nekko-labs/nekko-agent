//! `fs/read_text_file` and `fs/write_text_file`: the app reading and writing
//! files through Nekko, which decides where it may.
//!
//! The caller passes the check (the chat's folders, plus its own rules); this
//! module only reads and writes after the check says yes, so what the app
//! asks for is never trusted to stay inside the chat's folders on its own.

use crate::wire::{RpcError, code};
use serde_json::{Value, json};
use std::path::Path;

/// The most `fs/read_text_file` returns, so one request cannot fill memory.
const READ_MAX: u64 = 8 * 1024 * 1024;
/// The most `fs/write_text_file` writes in one request.
const WRITE_MAX: usize = 32 * 1024 * 1024;

/// `Ok` when the app may touch `path`, else why not (shown to the app).
pub type Check<'a> = &'a dyn Fn(&str) -> Result<(), String>;

fn path_of(params: &Value) -> Result<&str, RpcError> {
    let path = params.get("path").and_then(Value::as_str).filter(|p| !p.is_empty());
    let path = path.ok_or_else(|| RpcError::invalid_params("`path` is required."))?;
    if !Path::new(path).is_absolute() {
        return Err(RpcError::invalid_params("`path` must be an absolute path."));
    }
    Ok(path)
}

pub fn read_text_file(params: &Value, check: Check<'_>) -> Result<Value, RpcError> {
    let path = path_of(params)?;
    check(path).map_err(RpcError::invalid_params)?;
    let meta = std::fs::metadata(path).map_err(|e| not_found(path, &e))?;
    if !meta.is_file() {
        return Err(RpcError::invalid_params(format!("{path} is not a file.")));
    }
    if meta.len() > READ_MAX {
        return Err(RpcError::invalid_params(format!("{path} is larger than {} MB.", READ_MAX / 1024 / 1024)));
    }
    let bytes = std::fs::read(path).map_err(|e| not_found(path, &e))?;
    let text = String::from_utf8_lossy(&bytes);
    // `line` is 1-based, `limit` a number of lines.
    let line = params.get("line").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
    let limit = params.get("limit").and_then(Value::as_u64).map(|l| l as usize);
    let content = if line == 1 && limit.is_none() {
        text.into_owned()
    } else {
        let lines = text.split_inclusive('\n').skip(line - 1);
        match limit {
            Some(n) => lines.take(n).collect(),
            None => lines.collect(),
        }
    };
    Ok(json!({ "content": content }))
}

pub fn write_text_file(params: &Value, check: Check<'_>) -> Result<Value, RpcError> {
    let path = path_of(params)?;
    let content = params
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| RpcError::invalid_params("`content` is required."))?;
    if content.len() > WRITE_MAX {
        return Err(RpcError::invalid_params("`content` is too large."));
    }
    check(path).map_err(RpcError::invalid_params)?;
    if let Some(dir) = Path::new(path).parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| RpcError::internal(format!("Could not create {}: {e}", dir.display())))?;
    }
    // The check ran on the path as written; run it again now that its folder
    // exists, where a link in the way resolves to where the file really goes.
    check(path).map_err(RpcError::invalid_params)?;
    std::fs::write(path, content).map_err(|e| RpcError::internal(format!("Could not write {path}: {e}")))?;
    Ok(Value::Null)
}

fn not_found(path: &str, e: &std::io::Error) -> RpcError {
    if e.kind() == std::io::ErrorKind::NotFound {
        RpcError::new(code::NOT_FOUND, format!("{path} does not exist."))
    } else {
        RpcError::internal(format!("Could not read {path}: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("nekko-acp-fs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn reads_whole_files_and_line_ranges() {
        let d = dir("read");
        let f = d.join("a.txt");
        std::fs::write(&f, "one\ntwo\nthree\nfour\n").unwrap();
        let ok = |_: &str| Ok(());
        let path = f.to_string_lossy();
        assert_eq!(read_text_file(&json!({ "path": path }), &ok).unwrap()["content"], "one\ntwo\nthree\nfour\n");
        assert_eq!(
            read_text_file(&json!({ "path": path, "line": 2, "limit": 2 }), &ok).unwrap()["content"],
            "two\nthree\n"
        );
        assert_eq!(read_text_file(&json!({ "path": path, "line": 3 }), &ok).unwrap()["content"], "three\nfour\n");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_check_decides_and_relative_paths_are_refused() {
        let d = dir("check");
        let f = d.join("a.txt");
        std::fs::write(&f, "x").unwrap();
        let no = |_: &str| Err("Outside this chat's folders.".to_string());
        let e = read_text_file(&json!({ "path": f.to_string_lossy() }), &no).unwrap_err();
        assert_eq!((e.code, e.message.as_str()), (code::INVALID_PARAMS, "Outside this chat's folders."));
        assert!(write_text_file(&json!({ "path": f.to_string_lossy(), "content": "y" }), &no).is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "x", "a refused write changes nothing");
        let ok = |_: &str| Ok(());
        assert_eq!(read_text_file(&json!({ "path": "a.txt" }), &ok).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(
            read_text_file(&json!({ "path": d.join("missing").to_string_lossy() }), &ok).unwrap_err().code,
            code::NOT_FOUND
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn writes_create_folders() {
        let d = dir("write");
        let f = d.join("sub").join("b.txt");
        let ok = |_: &str| Ok(());
        write_text_file(&json!({ "path": f.to_string_lossy(), "content": "hello" }), &ok).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "hello");
        let _ = std::fs::remove_dir_all(&d);
    }
}
