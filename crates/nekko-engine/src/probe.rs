//! Vocab-only probe: runs `llama-tokenize` against a model's first shard to
//! check whether the engine in use can actually read it.
//!
//! The check the header supplies (`minEngineBuild`) covers what the author
//! recorded; this covers what the engine reports at runtime, including
//! tokenizer types the header table does not know yet, like `qwen4` on
//! llama.cpp b12658. It is the engine's own verdict, not a lookup.
//!
//! Result is stored on the library row as `engineReads: { version, ok, reason }`.
//! `load_check` reads it and blocks a managed engine when `ok` is false and
//! the recorded version matches the one in use.

use crate::install::InstallIo;
use crate::launch::{explain_load_error, missing_library};
use nekko_tools::path::native as path;
use serde_json::{Value, json};

/// The engine's probe verdict for one model file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineReads {
    /// The engine version (`b12969`) this verdict was taken with.
    pub version: String,
    /// Whether the engine could read the file's vocab.
    pub ok: bool,
    /// A user-friendly explanation when `!ok`, from [`explain_load_error`];
    /// empty string when `ok`.
    pub reason: String,
}

impl EngineReads {
    /// From the stored JSON field, or `None` when the shape does not match.
    pub fn from_value(v: &Value) -> Option<Self> {
        let version = v.get("version")?.as_str()?.to_string();
        let ok = v.get("ok")?.as_bool()?;
        let reason = v.get("reason").and_then(Value::as_str).unwrap_or_default().to_string();
        Some(EngineReads { version, ok, reason })
    }

    /// The `engineReads` JSON value for the library row.
    pub fn to_value(&self) -> Value {
        json!({ "version": self.version, "ok": self.ok, "reason": self.reason })
    }
}

/// The name of the tokenizer binary on this platform.
pub fn tokenizer_binary_name() -> &'static str {
    if cfg!(windows) { "llama-tokenize.exe" } else { "llama-tokenize" }
}

/// Run a vocab-only probe against `first_shard` using the `llama-tokenize`
/// binary next to `engine_bin_path`.
///
/// Returns `None` when the binary is absent (no verdict, never an error), or
/// `Some(EngineReads)` when the probe ran and produced a result.
///
/// The probe runs with a 30-second timeout. Only the first shard is passed;
/// ALL shards must be present on disk before this is called, since
/// llama-tokenize will also try to open the others.
pub async fn probe_tokenizer(
    engine_bin_path: &str,
    first_shard: &str,
    engine_version: &str,
    io: &dyn InstallIo,
) -> Option<EngineReads> {
    let engine_dir = path::dirname(engine_bin_path);
    let tokenize_path = path::join(&[&engine_dir, tokenizer_binary_name()]);

    if !std::path::Path::new(&tokenize_path).is_file() {
        return None;
    }

    // `None` means the process could not be spawned or timed out: no verdict.
    let (code, output) = io
        .run_with_status(
            tokenize_path,
            vec!["-m".into(), first_shard.into(), "-p".into(), "hi".into(), "--ids".into(), "--verbose".into()],
            30_000,
        )
        .await?;

    let ok = code == 0;
    // It never started, so it read nothing. A saved "no" would outlast the missing library.
    if !ok && missing_library(&output).is_some() {
        return None;
    }
    let reason = if ok {
        String::new()
    } else {
        let lines: Vec<String> = output.lines().map(str::to_string).collect();
        explain_load_error(&lines)
    };

    Some(EngineReads { version: engine_version.to_string(), ok, reason })
}
