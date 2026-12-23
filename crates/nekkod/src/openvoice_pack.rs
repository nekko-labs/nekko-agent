//! The `openvoice` voice pack: a portable Python (python-build-standalone,
//! PSF-2.0), PyTorch (BSD-3-Clause), Silero VAD (MIT) and the OpenVoice V2
//! tone-colour converter's weights (MIT). Convert runs it as a separate
//! program (`nekko_openvoice.py`, shipped in this crate) and reads JSON lines.
//!
//! Every file is pinned by URL, size and sha256 and downloaded by the daemon
//! like the other packs. The wheels are then installed offline by pip
//! (`--no-index --require-hashes --no-deps --only-binary=:all:`), so only the
//! exact hash-pinned wheels can land; any failure is a failed install.
//!
//! Left out on purpose: OpenVoice's `se_extractor` (whisper-timestamped is
//! GPL-3.0, plus faster-whisper and wavmark). Speech is found with Silero VAD
//! and `enable_watermark` is never used; only the converter code is vendored
//! (`crates/nekkod/openvoice/`, MIT, with its licence and notice).

use crate::voice_packs::{Pack, PackFile, find_file};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const ID: &str = "openvoice";

/// OpenVoice V2 converter weights on Hugging Face, at a fixed revision.
const WEIGHTS_REV: &str = "f36e7edfe1684461a8343844af60babc2efbb727";
const PBS: &str = "https://github.com/astral-sh/python-build-standalone/releases/download/20261215";
/// Bump when the vendored code or the driver script changes, so a pack installed
/// with older files installs again.
const REVISION: &str = "r1";
pub const VERSION: &str = "openvoice-v2 f36e7ed + python 3.11.18 + torch 2.9.1 + silero-vad 6.3 r1";

const NOTICE: &str = "OpenVoice V2 tone-colour converter and weights (MyShell.ai, MIT), run as a separate program on a portable Python 3.11 (python-build-standalone, PSF-2.0) with PyTorch 2.9.1 (BSD-3-Clause), filelock (MIT), typing-extensions (PSF-2.0) and Silero VAD 6.3 (MIT). Wheels are hash-pinned and installed offline. Not included: OpenVoice's Whisper-based speaker extractor (GPL-3.0) and watermarking.";

pub const LICENCE: &str = "MIT, BSD-3-Clause, PSF-2.0";

const CODE: &[(&str, &str)] = &[
    ("openvoice/__init__.py", include_str!("../openvoice/openvoice/__init__.py")),
    ("openvoice/attentions.py", include_str!("../openvoice/openvoice/attentions.py")),
    ("openvoice/commons.py", include_str!("../openvoice/openvoice/commons.py")),
    ("openvoice/mel_processing.py", include_str!("../openvoice/openvoice/mel_processing.py")),
    ("openvoice/models.py", include_str!("../openvoice/openvoice/models.py")),
    ("openvoice/modules.py", include_str!("../openvoice/openvoice/modules.py")),
    ("openvoice/transforms.py", include_str!("../openvoice/openvoice/transforms.py")),
    ("openvoice/utils.py", include_str!("../openvoice/openvoice/utils.py")),
    ("LICENSE-OpenVoice.txt", include_str!("../openvoice/LICENSE")),
    ("NOTICE-OpenVoice.txt", include_str!("../openvoice/NOTICE.txt")),
];
const RUNNER: &str = include_str!("../openvoice/nekko_openvoice.py");

struct Wheel {
    file: &'static str,
    url: &'static str,
    size: u64,
    sha256: &'static str,
}

const FILELOCK: Wheel = Wheel {
    file: "filelock-4.6.2-py3-none-any.whl",
    url: "https://files.pythonhosted.org/packages/61/fe/ff61ca3deea39427f160258a1ab5219db9058893e3eca33f62c881d43614/filelock-4.6.2-py3-none-any.whl",
    size: 250_162,
    sha256: "115d34506566898db8d5ff1e2a09a7a5714442ba3e85c9865bd8fa77d7ce3a05",
};
const TYPING: Wheel = Wheel {
    file: "typing_extensions-4.16.0-py3-none-any.whl",
    url: "https://files.pythonhosted.org/packages/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl",
    size: 45_571,
    sha256: "481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8",
};
const SILERO: Wheel = Wheel {
    file: "silero_vad-6.3-py3-none-any.whl",
    url: "https://files.pythonhosted.org/packages/45/e4/5b8e7edbd7dd64c56a5f2b6794cef3479a9cf6953cd369386a94e5a45f21/silero_vad-6.3-py3-none-any.whl",
    size: 7_169_709,
    sha256: "4ac390372ab796e13051684f3f61bb87e2ee49ed947626285f4d55a19e6a3b90",
};

/// The portable Python archive and the PyTorch wheel for `os`/`arch`. PyTorch's
/// wheels from PyPI are CPU builds on macOS (with MPS), Windows and Linux arm64;
/// on Linux x64 PyPI's wheel carries CUDA, so the CPU build comes from
/// download.pytorch.org.
fn platform(os: &str, arch: &str) -> Option<(Wheel, (&'static str, u64, &'static str))> {
    Some(match (os, arch) {
        ("macos", "aarch64") => (
            Wheel {
                file: "torch-2.9.1-cp311-none-macosx_11_0_arm64.whl",
                url: "https://files.pythonhosted.org/packages/1e/ce/7d251155a783fb2c1bb6837b2b7023c622a2070a0a72726ca1df47e7ea34/torch-2.9.1-cp311-none-macosx_11_0_arm64.whl",
                size: 74_463_887,
                sha256: "52347912d868653e1528b47cafaf79b285b98be3f4f35d5955389b1b95224475",
            },
            (
                "cpython-3.11.18%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz",
                24_527_281,
                "4532afc17efb9c01267f8ff8e691b5cbd7479e5dfa77c8987043c8d6124af2c8",
            ),
        ),
        ("windows", "x86_64") => (
            Wheel {
                file: "torch-2.9.1-cp311-cp311-win_amd64.whl",
                url: "https://files.pythonhosted.org/packages/47/cc/7a2949e38dfe3244c4df21f0e1c27bce8aedd6c604a587dd44fc21017cb4/torch-2.9.1-cp311-cp311-win_amd64.whl",
                size: 110_973_074,
                sha256: "0d06b30a9207b7c3516a9e0102114024755a07045f0c1d2f2a56b1819ac06bcb",
            },
            (
                "cpython-3.11.18%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
                25_522_169,
                "6d08094757f2f7a0dc7bd6f64bdbd4cab2210c4ba203344cd496b1d506c0379e",
            ),
        ),
        ("linux", "x86_64") => (
            Wheel {
                file: "torch-2.9.1+cpu-cp311-cp311-manylinux_2_28_x86_64.whl",
                url: "https://download-r2.pytorch.org/whl/cpu/torch-2.9.1%2Bcpu-cp311-cp311-manylinux_2_28_x86_64.whl",
                size: 184_452_625,
                sha256: "3de2adb9b4443dc9210ef1f1b16da3647ace53553166d6360bbbd7edd6f16e4d",
            },
            (
                "cpython-3.11.18%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
                28_534_998,
                "5f30d27b1b62ad31d6a229d8da25a8d331fecde5ee64f8aef0ed53be0dadd0a3",
            ),
        ),
        ("linux", "aarch64") => (
            Wheel {
                file: "torch-2.9.1-cp311-cp311-manylinux_2_28_aarch64.whl",
                url: "https://files.pythonhosted.org/packages/15/db/c064112ac0089af3d2f7a2b5bfbabf4aa407a78b74f87889e524b91c5402/torch-2.9.1-cp311-cp311-manylinux_2_28_aarch64.whl",
                size: 104_220_430,
                sha256: "62b3fd888277946918cba4478cf849303da5359f0fb4e3bfb86b0533ba2eaf8d",
            },
            (
                "cpython-3.11.18%2B20261215-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
                28_926_096,
                "d7724ebe89a9e37ebd1e973f618c691dc434dd588994b41847215689a2e3bba0",
            ),
        ),
        _ => return None,
    })
}

/// A wheel's file name as a `PackFile` (kept under `wheels/`).
fn wheel_file(w: &Wheel) -> PackFile {
    PackFile { url: w.url.to_string(), size: w.size, sha256: w.sha256, unpack: false, name: wheel_name(w.file) }
}

/// `wheels/<file>` with a `'static` name (the catalog is built once per process).
fn wheel_name(file: &'static str) -> &'static str {
    Box::leak(format!("wheels/{file}").into_boxed_str())
}

pub fn pack(os: &str, arch: &str) -> Option<Pack> {
    let (torch, (python, python_size, python_sha)) = platform(os, arch)?;
    let hf = |f: &str| format!("https://huggingface.co/myshell-ai/OpenVoiceV2/resolve/{WEIGHTS_REV}/converter/{f}");
    let mut files = vec![
        PackFile {
            url: format!("{PBS}/{python}"),
            size: python_size,
            sha256: python_sha,
            unpack: true,
            name: "python",
        },
        PackFile {
            url: hf("checkpoint.pth"),
            size: 131_320_490,
            sha256: "9652c27e92b6b2a91632590ac9962ef7ae2b712e5c5b7f4c34ec55ee2b37ab9e",
            unpack: false,
            name: "weights/checkpoint.pth",
        },
        PackFile {
            url: hf("config.json"),
            size: 838,
            sha256: "9dfff60350b8c63f2c664efd92a61b2516efb22671466960f0e5dfebd881fa47",
            unpack: false,
            name: "weights/config.json",
        },
    ];
    files.extend([&FILELOCK, &TYPING, &SILERO, &torch].map(wheel_file));
    Some(Pack {
        id: ID,
        label: "OpenVoice (voice conversion)",
        version: VERSION,
        licence: LICENCE,
        notice: NOTICE,
        files,
    })
}

/// A requirements file with one hash-pinned line per wheel in `files`.
pub fn requirements(files: &[PackFile]) -> String {
    files
        .iter()
        .filter_map(|f| {
            let file = f.name.strip_prefix("wheels/")?;
            let mut parts = file.split('-');
            let name = parts.next()?.replace('_', "-").to_lowercase();
            Some(format!("{name}=={} --hash=sha256:{}\n", parts.next()?, f.sha256))
        })
        .collect()
}

/// The pip arguments that install the wheels offline and nothing else.
pub fn pip_args(wheels: &Path, target: &Path, requirements: &Path) -> Vec<String> {
    let p = |x: &Path| x.to_string_lossy().into_owned();
    [
        "-I",
        "-m",
        "pip",
        "--isolated",
        "--disable-pip-version-check",
        "install",
        "--no-index",
        "--no-deps",
        "--only-binary=:all:",
        "--require-hashes",
        "--no-compile",
        "--find-links",
    ]
    .iter()
    .map(|s| s.to_string())
    .chain([p(wheels), "--target".into(), p(target), "-r".into(), p(requirements)])
    .collect()
}

/// A Python's executable name in the unpacked archive.
pub fn python_exe() -> &'static str {
    if cfg!(windows) { "python.exe" } else { "python3" }
}

/// An installed OpenVoice: its Python and the pack folder (site, code, weights).
#[derive(Debug, Clone)]
pub struct OpenVoice {
    pub python: PathBuf,
    pub root: PathBuf,
}

impl OpenVoice {
    pub fn at(root: &Path) -> Option<OpenVoice> {
        let python = find_file(&root.join("python"), python_exe(), 3)?;
        (root.join("weights/checkpoint.pth").is_file() && root.join("nekko_openvoice.py").is_file())
            .then(|| OpenVoice { python, root: root.to_path_buf() })
    }

    /// The program and arguments for a driver command (`embed`, `convert`, `check`).
    pub fn command(&self, args: &[String]) -> (PathBuf, Vec<String>) {
        let mut all = vec![
            "-I".to_string(),
            self.root.join("nekko_openvoice.py").to_string_lossy().into_owned(),
            self.root.to_string_lossy().into_owned(),
        ];
        // The driver takes the root first, then the command: `nekko_openvoice.py <root> <command> ...`.
        all.extend(args.iter().cloned());
        (self.python.clone(), all)
    }
}

async fn run_python(
    python: &Path,
    args: &[String],
    cwd: &Path,
    secs: u64,
    cancel: &nekko_loop::Cancel,
) -> Result<std::process::Output, String> {
    let mut cmd = tokio::process::Command::new(python);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().to_ascii_uppercase().starts_with("PYTHON")) {
        cmd.env_remove(k);
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("Could not run Python: {e}"))?;
    crate::voice_packs::guarded(cancel, tokio::time::timeout(Duration::from_secs(secs), child.wait_with_output()))
        .await?
        .map_err(|_| "Setting up OpenVoice timed out.".to_string())?
        .map_err(|e| e.to_string())
}

fn last_line(out: &std::process::Output) -> String {
    let err = String::from_utf8_lossy(&out.stderr);
    let text = if err.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { err };
    text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no reason given").trim().to_string()
}

/// After the files are unpacked into `staging`: write the vendored code, install
/// the pinned wheels offline, then load the model once as a check. The wheels
/// are deleted afterwards (they are installed).
pub async fn finish(staging: &Path, pack: &Pack, cancel: &nekko_loop::Cancel) -> Result<(), String> {
    let write = |rel: &str, body: &str| -> Result<(), String> {
        let path = staging
            .join(if rel.starts_with("NOTICE") || rel.starts_with("LICENSE") { "licenses" } else { "code" })
            .join(rel);
        std::fs::create_dir_all(path.parent().unwrap_or(staging)).map_err(|e| e.to_string())?;
        std::fs::write(path, body).map_err(|e| e.to_string())
    };
    for (rel, body) in CODE {
        write(rel, body)?;
    }
    std::fs::write(staging.join("nekko_openvoice.py"), RUNNER).map_err(|e| e.to_string())?;
    let python = find_file(&staging.join("python"), python_exe(), 3)
        .ok_or("The downloaded Python is missing its program.".to_string())?;
    let req = staging.join("requirements.txt");
    std::fs::write(&req, requirements(&pack.files)).map_err(|e| e.to_string())?;
    let args = pip_args(&staging.join("wheels"), &staging.join("site"), &req);
    let done = run_python(&python, &args, staging, 900, cancel).await?;
    if !done.status.success() {
        return Err(format!("Installing OpenVoice's libraries failed: {}", last_line(&done)));
    }
    let ov = OpenVoice { python: python.clone(), root: staging.to_path_buf() };
    let (_, check) = ov.command(&["check".to_string()]);
    let checked = run_python(&python, &check, staging, 600, cancel).await?;
    let said = String::from_utf8_lossy(&checked.stdout);
    if !checked.status.success() || !said.lines().any(|l| l.contains("\"done\"")) {
        let why = said
            .lines()
            .rev()
            .find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .and_then(|v| v["message"].as_str().map(str::to_string));
        return Err(format!(
            "OpenVoice did not start after it was installed: {}",
            why.unwrap_or_else(|| last_line(&checked))
        ));
    }
    let _ = std::fs::remove_dir_all(staging.join("wheels"));
    let _ = REVISION;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_platform_pins_python_weights_and_hashed_wheels() {
        for (os, arch) in [("macos", "aarch64"), ("windows", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
            let p = pack(os, arch).expect(os);
            assert_eq!(p.id, "openvoice");
            assert!(
                p.files
                    .iter()
                    .all(|f| f.sha256.len() == 64 && f.sha256.chars().all(|c| c.is_ascii_hexdigit()) && f.size > 0),
                "{os}"
            );
            assert!(p.files.iter().all(|f| f.url.starts_with("https://")), "{os}");
            let hosts: Vec<&str> = p.files.iter().map(|f| f.url.split('/').nth(2).unwrap()).collect();
            assert!(
                hosts.iter().all(|h| [
                    "github.com",
                    "huggingface.co",
                    "files.pythonhosted.org",
                    "download-r2.pytorch.org"
                ]
                .contains(h)),
                "{os}: {hosts:?}"
            );
            // Weights come from the pinned revision, byte for byte.
            let ckpt = p.files.iter().find(|f| f.name == "weights/checkpoint.pth").unwrap();
            assert_eq!(ckpt.size, 131_320_490);
            assert_eq!(ckpt.sha256, "9652c27e92b6b2a91632590ac9962ef7ae2b712e5c5b7f4c34ec55ee2b37ab9e");
            assert!(ckpt.url.contains(WEIGHTS_REV));
            let cfg = p.files.iter().find(|f| f.name == "weights/config.json").unwrap();
            assert_eq!(cfg.sha256, "9dfff60350b8c63f2c664efd92a61b2516efb22671466960f0e5dfebd881fa47");
            assert!(
                p.files
                    .iter()
                    .any(|f| f.unpack && f.url.contains("cpython-3.11.18") && f.url.contains("install_only_stripped"))
            );
        }
        assert!(pack("macos", "x86_64").is_none(), "no Intel Mac runtime is pinned");
    }

    #[test]
    fn nothing_gpl_is_pinned() {
        let p = pack("macos", "aarch64").unwrap();
        let names: String = p.files.iter().map(|f| f.name).collect::<Vec<_>>().join(" ").to_lowercase();
        for banned in
            ["whisper", "wavmark", "librosa", "numba", "pydub", "eng-to-ipa", "pypinyin", "jieba", "openvoice"]
        {
            assert!(!names.contains(banned), "{banned}");
        }
        assert!(p.notice.contains("GPL-3.0"), "the notice says what was left out");
        assert!(!CODE.iter().any(|(_, body)| body.contains("import librosa")
            || body.contains("import wavmark")
            || body.contains("whisper_timestamped")));
        assert!(!RUNNER.contains("import wavmark") && !RUNNER.contains("whisper"));
    }

    #[test]
    fn requirements_pin_every_wheel_by_hash_and_pip_runs_offline() {
        let p = pack("linux", "x86_64").unwrap();
        let req = requirements(&p.files);
        assert!(req.contains("torch==2.9.1+cpu --hash=sha256:3de2adb9"));
        assert!(req.contains("typing-extensions==4.16.0 --hash=sha256:481caa48"));
        assert!(req.contains("silero-vad==6.3 --hash=sha256:4ac39037"));
        assert_eq!(req.lines().count(), 4);
        assert!(req.lines().all(|l| l.contains("==") && l.contains("--hash=sha256:")));
        let args = pip_args(Path::new("/w"), Path::new("/s"), Path::new("/r.txt"));
        for must in ["--no-index", "--no-deps", "--require-hashes", "--only-binary=:all:", "--isolated", "-I"] {
            assert!(args.contains(&must.to_string()), "{must}");
        }
        assert!(!args.iter().any(|a| a.contains("index-url") || a.starts_with("http")));
    }

    #[test]
    fn download_size_is_what_the_card_says() {
        let mac = pack("macos", "aarch64").unwrap();
        let mb = mac.bytes() / 1_000_000;
        assert!((230..250).contains(&mb), "{mb} MB");
    }

    #[test]
    fn the_driver_command_runs_isolated_with_the_root_first() {
        let ov = OpenVoice { python: PathBuf::from("/p/python3"), root: PathBuf::from("/r") };
        let (prog, args) = ov.command(&["embed".into(), "a.wav".into(), "o.se".into()]);
        assert_eq!(prog, PathBuf::from("/p/python3"));
        let driver = PathBuf::from("/r").join("nekko_openvoice.py").to_string_lossy().into_owned();
        assert_eq!(args, vec!["-I", &driver, "/r", "embed", "a.wav", "o.se"]);
    }

    /// The real install, from the pinned downloads, into the folder `NEKKO_OPENVOICE_INSTALL_DIR`
    /// names (about 240 MB of downloads). Skipped without it, so CI downloads nothing.
    #[tokio::test(flavor = "multi_thread")]
    async fn installs_the_real_pack_when_asked() {
        let Some(dir) = std::env::var_os("NEKKO_OPENVOICE_INSTALL_DIR").map(PathBuf::from) else {
            eprintln!("skipped: NEKKO_OPENVOICE_INSTALL_DIR is not set");
            return;
        };
        let packs = crate::voice_packs::VoicePacks::new(dir, std::sync::Arc::new(|| serde_json::json!({})));
        packs.install(ID).expect("this platform has the pack");
        for _ in 0..3600 {
            let status = packs.status();
            let p = status["packs"].as_array().unwrap().iter().find(|p| p["id"] == ID).unwrap().clone();
            if let Some(e) = p["error"].as_str() {
                panic!("install failed: {e}");
            }
            if !p["installing"].as_bool().unwrap() && packs.installed(ID) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        assert!(packs.installed(ID));
        let ov = packs.openvoice().expect("python, weights and driver are in place");
        assert!(ov.root.join("site/torch").is_dir() && ov.root.join("site/silero_vad/data/silero_vad.jit").is_file());
        assert!(!ov.root.join("wheels").exists(), "wheels are deleted once installed");
        assert!(ov.root.join("licenses/LICENSE-OpenVoice.txt").is_file());
    }
}
