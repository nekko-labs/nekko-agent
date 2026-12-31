//! Tests for the vocab-only engine probe (`nekko_engine::probe`).

use nekko_engine::BoxFuture;
use nekko_engine::install::InstallIo;
use nekko_engine::probe::{EngineReads, probe_tokenizer};
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

/* ------------------------------------------------------------------ fake IO */

/// Simulates a tokenize binary that ran and exited.
struct FakeIo {
    /// `Some((code, output))` = ran and exited; `None` = spawn/timeout failure.
    result: Option<(i32, String)>,
}

impl FakeIo {
    fn ok() -> Arc<Self> {
        Arc::new(FakeIo { result: Some((0, "Token count: 1\n   1: 'hi'\n".into())) })
    }
    fn fail(msg: &str) -> Arc<Self> {
        Arc::new(FakeIo { result: Some((1, msg.to_string())) })
    }
    /// Simulates spawn failure or timeout: the process never ran.
    fn spawn_error() -> Arc<Self> {
        Arc::new(FakeIo { result: None })
    }
}

impl InstallIo for FakeIo {
    fn get(
        &self,
        _url: String,
        _headers: Vec<(String, String)>,
        _timeout: Option<Duration>,
    ) -> BoxFuture<Result<(u16, Vec<u8>), String>> {
        Box::pin(async { Ok((200, Vec::new())) })
    }

    fn run(&self, _cmd: String, _args: Vec<String>, _timeout_ms: u64) -> BoxFuture<Option<String>> {
        let result = self.result.clone();
        Box::pin(async move { result.and_then(|(code, out)| (code == 0).then_some(out)) })
    }

    fn run_with_status(&self, _cmd: String, _args: Vec<String>, _timeout_ms: u64) -> BoxFuture<Option<(i32, String)>> {
        let result = self.result.clone();
        Box::pin(async move { result })
    }
}

/* --------------------------------------- probe skips when binary is absent */

#[tokio::test]
async fn probe_returns_none_when_tokenize_binary_is_absent() {
    let dir = tempfile::tempdir().unwrap();
    // Create a fake server binary but NOT a tokenize binary.
    let server = dir.path().join("llama-server");
    std::fs::write(&server, b"fake").unwrap();
    let shard = dir.path().join("model.gguf");
    std::fs::write(&shard, b"fake").unwrap();

    let result =
        probe_tokenizer(&server.to_string_lossy(), &shard.to_string_lossy(), "b13002", FakeIo::ok().as_ref()).await;

    assert!(result.is_none(), "should return None when llama-tokenize is absent");
}

/* --------------------------------------- probe succeeds */

#[tokio::test]
async fn probe_ok_when_exit_code_zero() {
    let dir = tempfile::tempdir().unwrap();
    // Both server and tokenize binary present.
    let server = dir.path().join("llama-server");
    let tokenize_name = nekko_engine::probe::tokenizer_binary_name();
    let tokenize = dir.path().join(tokenize_name);
    std::fs::write(&server, b"fake").unwrap();
    std::fs::write(&tokenize, b"fake").unwrap();
    let shard = dir.path().join("model.gguf");
    std::fs::write(&shard, b"fake").unwrap();

    let result =
        probe_tokenizer(&server.to_string_lossy(), &shard.to_string_lossy(), "b13002", FakeIo::ok().as_ref()).await;

    let v = result.expect("should return Some when binary is present");
    assert!(v.ok);
    assert_eq!(v.version, "b13002");
    assert!(v.reason.is_empty());
}

/* --------------------------------------- probe fails */

#[tokio::test]
async fn probe_not_ok_when_exit_code_nonzero() {
    let dir = tempfile::tempdir().unwrap();
    let server = dir.path().join("llama-server");
    let tokenize_name = nekko_engine::probe::tokenizer_binary_name();
    let tokenize = dir.path().join(tokenize_name);
    std::fs::write(&server, b"fake").unwrap();
    std::fs::write(&tokenize, b"fake").unwrap();
    let shard = dir.path().join("model.gguf");
    std::fs::write(&shard, b"fake").unwrap();

    let fail_msg = "unknown pre-tokenizer type: 'qwen4'";
    let result =
        probe_tokenizer(&server.to_string_lossy(), &shard.to_string_lossy(), "b12658", FakeIo::fail(fail_msg).as_ref())
            .await;

    let v = result.expect("should return Some when binary is present");
    assert!(!v.ok);
    assert_eq!(v.version, "b12658");
    // reason should be the friendly explanation from explain_load_error.
    assert!(
        v.reason.contains("tokenizer") || v.reason.contains("engine"),
        "expected a friendly tokenizer/engine message, got: {}",
        v.reason
    );
}

/* ------------------------------------------ EngineReads round-trips JSON */

#[test]
fn engine_reads_round_trips_json() {
    let reads = EngineReads { version: "b13002".into(), ok: true, reason: String::new() };
    let v = reads.to_value();
    let back = EngineReads::from_value(&v).unwrap();
    assert_eq!(reads, back);

    let fail = EngineReads {
        version: "b12658".into(),
        ok: false,
        reason: "This engine build doesn't know this model's tokenizer.".into(),
    };
    let v2 = fail.to_value();
    let back2 = EngineReads::from_value(&v2).unwrap();
    assert_eq!(fail, back2);
}

#[test]
fn engine_reads_from_value_rejects_incomplete() {
    assert!(EngineReads::from_value(&json!({})).is_none());
    assert!(EngineReads::from_value(&json!({ "version": "b13002" })).is_none());
    assert!(EngineReads::from_value(&json!({ "ok": true })).is_none());
}

/* ------------------------------------------ load_check sees the verdict */

#[test]
fn load_check_blocks_on_failing_verdict_for_current_engine() {
    use nekko_engine::load_check::{Cause, EngineInUse, Level, Source, load_check};

    let model = json!({
        "name": "Qwen4 35B",
        "engineReads": { "version": "b12658", "ok": false, "reason": "This engine build doesn't know this model's tokenizer, so the model is newer than the engine. Update the engine under Models → Server, then try again." }
    });
    let engine = EngineInUse { source: Source::Managed, version: Some("b12658".into()), backend: None };
    let check = load_check(&model, &engine).unwrap();
    assert_eq!(check.level, Level::Blocked);
    assert_eq!(check.cause, Cause::EngineAge);
    assert!(check.reason.contains("tokenizer") || check.reason.contains("engine"), "{}", check.reason);
}

#[test]
fn load_check_ignores_verdict_for_different_engine_version() {
    use nekko_engine::load_check::{EngineInUse, Source, load_check};

    let model = json!({
        "name": "Qwen4 35B",
        "engineReads": { "version": "b12658", "ok": false, "reason": "some reason" }
    });
    // Now running b13002 — verdict is stale.
    let engine = EngineInUse { source: Source::Managed, version: Some("b13002".into()), backend: None };
    // No other rule fires on a plain model, so None.
    assert!(load_check(&model, &engine).is_none());
}

#[test]
fn load_check_passes_on_ok_verdict() {
    use nekko_engine::load_check::{EngineInUse, Source, load_check};

    let model = json!({
        "name": "Qwen4 35B",
        "engineReads": { "version": "b13002", "ok": true, "reason": "" }
    });
    let engine = EngineInUse { source: Source::Managed, version: Some("b13002".into()), backend: None };
    assert!(load_check(&model, &engine).is_none());
}

#[test]
fn load_check_ignores_verdict_for_external_engine() {
    use nekko_engine::load_check::{EngineInUse, Source, load_check};

    let model = json!({
        "name": "Qwen4 35B",
        "engineReads": { "version": "b12658", "ok": false, "reason": "some reason" }
    });
    // External engine: verdict does not block it.
    let engine = EngineInUse { source: Source::External, version: Some("b12658".into()), backend: None };
    assert!(load_check(&model, &engine).is_none());
}

/* ------- probe returns None on spawn error / timeout (fix #1 regression guard) */

#[tokio::test]
async fn probe_returns_none_on_spawn_or_timeout_error() {
    let dir = tempfile::tempdir().unwrap();
    // Both binaries present so the absence check passes.
    let server = dir.path().join("llama-server");
    let tokenize_name = nekko_engine::probe::tokenizer_binary_name();
    let tokenize = dir.path().join(tokenize_name);
    std::fs::write(&server, b"fake").unwrap();
    std::fs::write(&tokenize, b"fake").unwrap();
    let shard = dir.path().join("model.gguf");
    std::fs::write(&shard, b"fake").unwrap();

    // FakeIo::spawn_error simulates "process could not be started" (None from run_with_status).
    let result =
        probe_tokenizer(&server.to_string_lossy(), &shard.to_string_lossy(), "b13002", FakeIo::spawn_error().as_ref())
            .await;

    assert!(result.is_none(), "a spawn/timeout failure must give no verdict, got: {result:?}");
}

/* ---- load_check reason names the fix depending on engine vs pin (fix #2) --- */

#[test]
fn load_check_blocked_reason_names_update_when_behind_pin() {
    use nekko_engine::load_check::{Cause, EngineInUse, Level, Source, load_check};

    // b12658 is older than the pin (b13002).
    let model = json!({
        "name": "Qwen4 35B",
        "engineReads": { "version": "b12658", "ok": false, "reason": "This engine build doesn't know this model's tokenizer." }
    });
    let engine = EngineInUse { source: Source::Managed, version: Some("b12658".into()), backend: None };
    let check = load_check(&model, &engine).unwrap();
    assert_eq!(check.level, Level::Blocked);
    assert_eq!(check.cause, Cause::EngineAge);
    // Must say "Update" (not just re-state the problem), and must not be empty.
    assert!(
        check.reason.to_lowercase().contains("update"),
        "expected 'Update' in reason for behind-pin engine: {}",
        check.reason
    );
    assert!(!check.reason.is_empty(), "reason must not be empty");
}

#[test]
fn load_check_blocked_reason_names_newest_release_when_at_pin() {
    use nekko_engine::load_check::{Cause, EngineInUse, Level, Source, load_check};

    // At the pin: no update available through the normal path.
    let pin = nekko_engine::builds::release_pin("llama").1;
    let model = json!({
        "name": "Qwen5 35B",
        "engineReads": { "version": pin, "ok": false, "reason": "unknown pre-tokenizer type: 'qwen5'" }
    });
    let engine = EngineInUse { source: Source::Managed, version: Some(pin.into()), backend: None };
    let check = load_check(&model, &engine).unwrap();
    assert_eq!(check.level, Level::Blocked);
    assert_eq!(check.cause, Cause::EngineAge);
    // Must reference the pin and the newest-release offer; must NOT say "Update the engine" alone.
    assert!(
        check.reason.contains(pin) || check.reason.contains("newer"),
        "expected pin tag or 'newer' in at-pin reason: {}",
        check.reason
    );
    assert!(!check.reason.is_empty(), "reason must not be empty");
}

/* --------------------------------------- real hardware probe (ignored by default) */

/// Real probe against b12658 (expected to fail on Qwen4) and b13002 (expected
/// to succeed). Requires the specific paths on Philip's machine.
///
/// Run with: `cargo test -p nekko-engine --test probe -- real_hardware --ignored`
#[tokio::test]
#[ignore]
async fn real_hardware_probe() {
    let b12658_dir = r"C:\Users\phili\.nekko\nekko-agent-engine-backup-b12658";
    let b13002_dir = r"C:\Users\phili\.nekko\nekko-agent\engine\win-x64-cuda";
    let first_shard = r"C:\Users\phili\.nekko\nekko-agent\models\vision\unsloth_Qwen4-35B-A3B-GGUF\Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf";
    let second_shard = r"C:\Users\phili\.nekko\nekko-agent\models\vision\unsloth_Qwen4-35B-A3B-GGUF\Qwen4-35B-A3B-UD-IQ2_XXS-00002-of-00002.gguf";

    // Confirm model shards are present (read-only check).
    assert!(std::path::Path::new(first_shard).is_file(), "first shard missing");
    assert!(std::path::Path::new(second_shard).is_file(), "second shard missing");

    let io = nekko_engine::install::SystemIo { client: reqwest::Client::new(), github_api: None };

    let server_name = nekko_engine::probe::tokenizer_binary_name().replace("tokenize", "server");

    // --- b12658: should fail ---
    let b12658_server = format!(r"{b12658_dir}\{server_name}");
    eprintln!("b12658 server: {b12658_server}");
    let result_fail = probe_tokenizer(&b12658_server, first_shard, "b12658", &io).await;
    match result_fail {
        None => eprintln!("b12658: llama-tokenize binary not found — no verdict"),
        Some(r) => {
            eprintln!("b12658: ok={}, reason={}", r.ok, r.reason);
            assert!(!r.ok, "b12658 should fail on Qwen4: {:?}", r.reason);
        }
    }

    // --- b13002: should pass ---
    let b13002_server = format!(r"{b13002_dir}\{server_name}");
    eprintln!("b13002 server: {b13002_server}");
    let result_ok = probe_tokenizer(&b13002_server, first_shard, "b13002", &io).await;
    match result_ok {
        None => eprintln!("b13002: llama-tokenize binary not found — no verdict"),
        Some(r) => {
            eprintln!("b13002: ok={}, reason={}", r.ok, r.reason);
            assert!(r.ok, "b13002 should pass on Qwen4: {:?}", r.reason);
        }
    }
}

/* ---------------- an engine that could not start says nothing about a model */

const NO_LIBGOMP: &str = "/e/llama-tokenize: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory";

#[tokio::test]
async fn a_missing_system_library_is_not_a_verdict() {
    let dir = tempfile::tempdir().unwrap();
    let server = dir.path().join("llama-server");
    std::fs::write(&server, b"fake").unwrap();
    std::fs::write(dir.path().join(nekko_engine::probe::tokenizer_binary_name()), b"fake").unwrap();
    let shard = dir.path().join("model.gguf");
    std::fs::write(&shard, b"fake").unwrap();
    let io = FakeIo::fail(NO_LIBGOMP);
    let result = probe_tokenizer(&server.to_string_lossy(), &shard.to_string_lossy(), "b13097", io.as_ref()).await;
    assert!(result.is_none(), "{result:?}");
}

#[test]
fn a_verdict_saved_from_a_missing_library_blocks_nothing() {
    use nekko_engine::load_check::{EngineInUse, Source, load_check};
    let engine = EngineInUse { source: Source::Managed, version: Some("b13097".into()), backend: None };
    let model = json!({ "name": "M", "engineReads": { "version": "b13097", "ok": false, "reason": NO_LIBGOMP } });
    assert!(load_check(&model, &engine).is_none());
}

#[test]
fn the_load_error_names_the_missing_library() {
    let explained = nekko_engine::launch::explain_load_error(&[NO_LIBGOMP.to_string()]);
    assert!(explained.contains("no libgomp.so.1") && explained.contains("libgomp1"), "{explained}");
    assert_eq!(nekko_engine::launch::missing_library("error loading model"), None);
}
