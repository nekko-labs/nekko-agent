//! A stand-in for llama.cpp's `llama-tokenize`, for the engine-probe tests.
//! Its behaviour is controlled by a marker file placed alongside the model:
//!
//! - `<model_path>.probe_fail` → exits non-zero and prints a failure line
//!   (e.g. `unknown pre-tokenizer type: 'qwen4'`)
//! - absent → exits 0 (success)
//! - a `reads-every-tokenizer` file beside this program → exits 0 whatever the
//!   marker says, like a newer llama.cpp that learned the model's tokenizer
//!
//! Accepts `-m <model>`, `-p <text>`, `--ids`, `--verbose` (and ignores the
//! rest), which matches what the probe issues.

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let model = args.iter().position(|a| a == "-m").and_then(|i| args.get(i + 1)).cloned().unwrap_or_default();

    if model.is_empty() {
        eprintln!("fake_llama_tokenize: missing -m argument");
        std::process::exit(2);
    }

    let fail_marker = format!("{}.probe_fail", model);
    let newer = std::env::current_exe().is_ok_and(|exe| exe.with_file_name("reads-every-tokenizer").is_file());
    if !newer && std::path::Path::new(&fail_marker).is_file() {
        // Read optional custom message from the marker, else use a default.
        let msg = std::fs::read_to_string(&fail_marker)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown pre-tokenizer type: 'qwen4'".to_string());
        eprintln!("{msg}");
        std::process::exit(1);
    }

    // Success: print something that looks like tokenize output.
    println!("Token count: 1");
    println!("   1: 'hi'");
}
