//! Puts a pinned PDFium beside the binaries this build makes, the way `ort`
//! does with ONNX Runtime: downloaded once, checked against its SHA-256.
//! `NEKKO_PDFIUM_PATH` names a library to use instead (an offline build).

use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};

const RELEASE: &str = "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8206";

/// The archive, its SHA-256 and the library inside it, by target.
fn pinned(os: &str, arch: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match (os, arch) {
        ("windows", "x86_64") => {
            ("pdfium-win-x64.tgz", "6b24b1d1247e2471ef90042546ec8500bffc3d6948b03c367bc148e87dd45489", "bin/pdfium.dll")
        }
        ("windows", "aarch64") => (
            "pdfium-win-arm64.tgz",
            "3cc5480ae11832940b54d974b7f1030fb42503361ae8d9ffd235673d3c6cf93d",
            "bin/pdfium.dll",
        ),
        ("macos", "aarch64") => (
            "pdfium-mac-arm64.tgz",
            "ff8b91a67548f723170700a4b6ca68d4facf40c12996b503f33b7a8b440fbc45",
            "lib/libpdfium.dylib",
        ),
        ("macos", "x86_64") => (
            "pdfium-mac-x64.tgz",
            "db2e919b147fb3135ee7a8c4ee6266facf0639c29c15f4b057b13d57a0101122",
            "lib/libpdfium.dylib",
        ),
        ("linux", "x86_64") => (
            "pdfium-linux-x64.tgz",
            "d9a0530e58ba813240eb699ad47c1c699e4dd6f967941b4a76ca1e9e61f38d89",
            "lib/libpdfium.so",
        ),
        ("linux", "aarch64") => (
            "pdfium-linux-arm64.tgz",
            "f45c3e58b3d1a478533ac19fd8a508e19c6bb847a98de6b320c0e51b14628971",
            "lib/libpdfium.so",
        ),
        _ => return None,
    })
}

fn download(name: &str, sha: &str) -> Vec<u8> {
    let url = format!("{RELEASE}/{name}");
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::NativeTls)
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .build();
    let agent = ureq::Agent::new_with_config(ureq::Agent::config_builder().tls_config(tls).build());
    let mut last = String::new();
    for _ in 0..3 {
        let got =
            agent.get(&url).call().and_then(|mut r| r.body_mut().with_config().limit(64 * 1024 * 1024).read_to_vec());
        match got {
            Ok(bytes) => {
                let digest: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
                assert_eq!(digest, sha, "{url} does not match its pinned SHA-256");
                return bytes;
            }
            Err(e) => last = e.to_string(),
        }
    }
    panic!("could not download {url}: {last}. Set NEKKO_PDFIUM_PATH to a PDFium library to build offline.");
}

/// One file of a `.tgz`. Its header is a 512-byte block: name at 0, octal size at 124.
fn entry(tgz: &[u8], want: &str) -> Vec<u8> {
    let mut tar = Vec::new();
    flate2::read::GzDecoder::new(tgz).read_to_end(&mut tar).expect("a gzip archive");
    let mut at = 0;
    while at + 512 <= tar.len() {
        let text = |r: std::ops::Range<usize>| {
            String::from_utf8_lossy(&tar[at + r.start..at + r.end]).trim_matches(['\0', ' ']).to_string()
        };
        let size = usize::from_str_radix(&text(124..136), 8).unwrap_or(0);
        if text(0..100).trim_start_matches("./") == want {
            return tar[at + 512..at + 512 + size].to_vec();
        }
        at += 512 + size.div_ceil(512) * 512;
    }
    panic!("the PDFium archive has no {want}");
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=NEKKO_PDFIUM_PATH");
    let var = |k: &str| std::env::var(k).unwrap_or_default();
    let out = PathBuf::from(var("OUT_DIR"));
    let Some((archive, sha, inside)) = pinned(&var("CARGO_CFG_TARGET_OS"), &var("CARGO_CFG_TARGET_ARCH")) else {
        println!("cargo:warning=no pinned PDFium for this target: PDFs will not be read");
        return;
    };
    let name = Path::new(inside).file_name().unwrap();
    let library = match std::env::var_os("NEKKO_PDFIUM_PATH") {
        Some(p) => std::fs::read(p).expect("NEKKO_PDFIUM_PATH is readable"),
        None => {
            // Kept beside OUT_DIR under its checksum, so a rebuild of this script does not download again.
            let kept = out.join(format!("{sha}.lib"));
            std::fs::read(&kept).unwrap_or_else(|_| {
                let bytes = entry(&download(archive, sha), inside);
                std::fs::write(&kept, &bytes).expect("OUT_DIR is writable");
                bytes
            })
        }
    };
    // OUT_DIR is <profile dir>/build/<crate>/out: the binaries sit in <profile dir>, tests in its deps.
    let profile = out.ancestors().nth(3).expect("cargo's OUT_DIR layout").to_path_buf();
    let dest = profile.join(name);
    if std::fs::read(&dest).ok().as_deref() != Some(&library[..]) {
        std::fs::write(&dest, &library).expect("the profile directory is writable");
    }
}
