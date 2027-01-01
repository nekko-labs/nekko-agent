//! A stand-in for the NSIS installer, for trying the card without installing
//! anything: writes and deletes 300 MB of scratch data over about eight
//! seconds, then exits 0 (or 2 with NEKKO_FAKE_FAIL set).
//!
//! Named apart from nekkod's `fake_installer` example: examples share one
//! output folder, so two of the same name overwrite each other (#4257).
//!
//! ```text
//! cargo build -p nekko-setup --example fake_setup_payload
//! nekko-setup pack --installer target/debug/examples/fake_setup_payload.exe --version 0.0.0 --installed-bytes 300000000 --out fake-setup.exe
//! ```

use std::io::Write;

fn main() {
    let path = std::env::temp_dir().join(format!("nekko-fake-install-{}.bin", std::process::id()));
    let chunk = vec![0u8; 3_000_000];
    if let Ok(mut f) = std::fs::File::create(&path) {
        for _ in 0..100 {
            let _ = f.write_all(&chunk);
            let _ = f.flush();
            std::thread::sleep(std::time::Duration::from_millis(80));
        }
    }
    let _ = std::fs::remove_file(&path);
    std::thread::sleep(std::time::Duration::from_millis(1500));
    std::process::exit(if std::env::var_os("NEKKO_FAKE_FAIL").is_some() { 2 } else { 0 });
}
