//! Voice packs: the pinned downloads the voice tasks run on, installed on
//! first use into `<machine>/voice-packs/<pack>`. Each file is a fixed URL
//! with its size and sha256; it streams to disk, is checked, then unpacked
//! with the system `tar` (bsdtar on macOS and Windows reads .tar.bz2, .tar.xz
//! and .zip). A pack is installed when its `pack.json` records the version
//! this build pins, so a new pin installs again.
//!
//! Packs: `kokoro`, the sherpa-onnx offline speech runtime (Apache-2.0) and
//! the Kokoro multi-language int8 model (Apache-2.0); `ffmpeg`, an LGPL-only
//! ffmpeg run as a separate program (BtbN's builds for Windows and Linux, our
//! own CI build for macOS: scripts/ffmpeg/build-macos-lgpl.sh). An ffmpeg the
//! person already has (Settings, or on the PATH) is used first, whatever its
//! licence; the pack is only the fallback; `openvoice`, the OpenVoice V2
//! tone-colour converter on a portable Python (openvoice_pack.rs).

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

pub const CHANNELS: &[&str] = &["voice:packs", "voice:packInstall", "voice:packCancel", "voice:packRemove"];

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// One pinned file: where it comes from, how big it is, its sha256, and
/// whether it is an archive to unpack (else it is kept under `name`).
#[derive(Debug, Clone, PartialEq)]
pub struct PackFile {
    pub url: String,
    pub size: u64,
    pub sha256: &'static str,
    pub unpack: bool,
    pub name: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Pack {
    pub id: &'static str,
    pub label: &'static str,
    pub version: &'static str,
    pub licence: &'static str,
    pub notice: &'static str,
    pub files: Vec<PackFile>,
}

impl Pack {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

pub(crate) const SHERPA: &str = "v2.0.4";
const SHERPA_BASE: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

/// The sherpa-onnx runtime archive for `os`/`arch` (shared build: the
/// binaries with onnxruntime beside them; Windows' MT build needs no MSVC runtime).
pub(crate) fn sherpa_runtime(os: &str, arch: &str) -> Option<(&'static str, u64, &'static str)> {
    Some(match (os, arch) {
        ("macos", "aarch64") => (
            "sherpa-onnx-v2.0.4-osx-arm64-shared.tar.bz2",
            32_212_661,
            "c90764fa60b1a9df34e67e2770a41d1f55e7e412c0f8a38cf43415b5ab8e028e",
        ),
        ("windows", "x86_64") => (
            "sherpa-onnx-v2.0.4-win-x64-shared-MT-Release.tar.bz2",
            33_731_595,
            "111d4a471e049b65137bef589837f4fdcab4d4732cc4e4a7f2412f16063d41bc",
        ),
        ("linux", "x86_64") => (
            "sherpa-onnx-v2.0.4-linux-x64-shared.tar.bz2",
            45_551_496,
            "941e4d2617bd6cc7a57c0b5db13d1066cecaf1972c500e885bbfd754d441f4d0",
        ),
        ("linux", "aarch64") => (
            "sherpa-onnx-v2.0.4-linux-aarch64-shared-cpu.tar.bz2",
            43_867_763,
            "e17a7c8a8871863f7d6ea5521d33b1ac9700dbf5ee131772834fbe17a1eced4e",
        ),
        _ => return None,
    })
}

const BTBN: &str = "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-12-17-12-44";

/// The LGPL ffmpeg archive for `os`/`arch`.
fn ffmpeg_build(os: &str, arch: &str) -> Option<(String, u64, &'static str)> {
    Some(match (os, arch) {
        ("linux", "x86_64") => (
            format!("{BTBN}/ffmpeg-n8.1.4-42-g989534991c-linux64-lgpl-8.1.tar.xz"),
            56_519_780,
            "7f3935cf35695ade9a07b9d41163ee7a15a01f5ef5e5e4394d56d5e3765bc890",
        ),
        ("linux", "aarch64") => (
            format!("{BTBN}/ffmpeg-n8.1.4-42-g989534991c-linuxarm64-lgpl-8.1.tar.xz"),
            48_490_780,
            "3496effd1d0ee67eb0f590472631420aa940c98e99422ce5499e57deeb86c776",
        ),
        ("windows", "x86_64") => (
            format!("{BTBN}/ffmpeg-n8.1.4-42-g989534991c-win64-lgpl-8.1.zip"),
            170_560_294,
            "4ecc1422bf792fa39bd2a5eda523b2856bda207339e3148fc2c13deeab6d6895",
        ),
        _ => return MACOS_FFMPEG.filter(|_| os == "macos" && arch == "aarch64").map(|(u, n, h)| (u.to_string(), n, h)),
    })
}

/// Our own macOS build (scripts/ffmpeg/build-macos-lgpl.sh), published with
/// its sources by the ffmpeg-lgpl-macos workflow. Revision 2 adds libass (burned-in subtitles).
const MACOS_FFMPEG: Option<(&str, u64, &str)> = Some((
    "https://github.com/nekko-labs/nekko-agent/releases/download/ffmpeg-lgpl-macos-8.1.4-2/ffmpeg-8.1.4-2-macos-arm64-lgpl.tar.xz",
    16_446_632,
    "ccdb23ff80d877ce11154f1469b8a71d94486dfca27f27cb088dafb51026b35c",
));

const FFMPEG_NOTICE: &str = "ffmpeg (the FFmpeg developers) is LGPL-2.1-or-later (LGPL-3.0 for the Windows and Linux builds), used as a separate program and replaceable with your own. Sources: ffmpeg.org; the exact build sources are linked from each release (BtbN/FFmpeg-Builds; nekko-labs/nekko-agent ffmpeg-lgpl-macos).";

pub const KOKORO_MODEL_DIR: &str = "kokoro-int8-multi-lang-v1_0";

const KOKORO_NOTICE: &str = "Kokoro voices use sherpa-onnx (k2-fsa, Apache-2.0) and the Kokoro-82M model (hexgrad, Apache-2.0), converted by the sherpa-onnx project.";

/// The packs this build can install on `os`/`arch`.
pub fn catalog(os: &str, arch: &str) -> Vec<Pack> {
    let mut packs = Vec::new();
    if let Some((asset, size, sha256)) = sherpa_runtime(os, arch) {
        packs.push(Pack {
            id: "kokoro",
            label: "Kokoro voices",
            version: "sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0",
            licence: "Apache-2.0",
            notice: KOKORO_NOTICE,
            files: vec![
                PackFile {
                    url: format!("{SHERPA_BASE}/{SHERPA}/{asset}"),
                    size,
                    sha256,
                    unpack: true,
                    name: "runtime",
                },
                PackFile {
                    url: format!("{SHERPA_BASE}/tts-models/{KOKORO_MODEL_DIR}.tar.bz2"),
                    size: 132_353_410,
                    sha256: "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653",
                    unpack: true,
                    name: "model",
                },
            ],
        });
    }
    packs.extend(crate::voice_transcribe::pack(os, arch));
    if let Some((url, size, sha256)) = ffmpeg_build(os, arch) {
        packs.push(Pack {
            id: "ffmpeg",
            label: "ffmpeg (LGPL)",
            // The macOS package has its own revision: 8.1.4-2 added libass, so an older install is replaced.
            version: if os == "macos" { "8.1.4-2" } else { "8.1.4" },
            licence: "LGPL",
            notice: FFMPEG_NOTICE,
            files: vec![PackFile { url, size, sha256, unpack: true, name: "build" }],
        });
    }
    packs.extend(crate::openvoice_pack::pack(os, arch));
    packs
}

/// Where an ffmpeg came from: the person's setting, the computer, or our pack.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FfmpegSource {
    Setting,
    System,
    Pack,
}

impl FfmpegSource {
    pub fn as_str(self) -> &'static str {
        match self {
            FfmpegSource::Setting => "setting",
            FfmpegSource::System => "system",
            FfmpegSource::Pack => "pack",
        }
    }
}

/// An ffmpeg to run, and where it came from.
#[derive(Debug, Clone, PartialEq)]
pub struct Ffmpeg {
    pub bin: PathBuf,
    pub source: FfmpegSource,
}

/// The folders searched for an ffmpeg the computer already has: the PATH, then
/// where Homebrew and package managers put it (an app started from the Dock
/// has a short PATH).
pub fn search_dirs(path: Option<&std::ffi::OsStr>, os: &str) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = path.map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
    let extra: &[&str] = match os {
        "macos" => &["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"],
        "linux" => &["/usr/bin", "/usr/local/bin", "/snap/bin"],
        _ => &[],
    };
    for d in extra {
        let d = PathBuf::from(d);
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs
}

/// The H.264 encoders worth trying, best first.
const H264_ENCODERS: [&str; 7] =
    ["h264_videotoolbox", "h264_mf", "h264_nvenc", "h264_qsv", "h264_amf", "libx264", "libopenh264"];

/// The H.264 encoder to use, from `ffmpeg -encoders`: hardware first, then
/// x264 (a person's own GPL build), then OpenH264 (in the LGPL builds).
pub fn pick_h264(encoders: &str) -> Option<&'static str> {
    let has = |name: &str| encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    H264_ENCODERS.into_iter().find(|e| has(e))
}

/// `encoders` (the `ffmpeg -encoders` listing) without the hardware H.264 encoders
/// that are built in but cannot run on this computer. A build lists `h264_nvenc`,
/// `h264_qsv` and `h264_amf` whether or not a GPU is there, and the encode then fails,
/// so each candidate better than the first one that runs is tried on a tiny clip.
pub async fn runnable_encoders(ffmpeg: &Path, encoders: &str) -> String {
    let listed = |name: &str| encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let mut broken: Vec<&str> = Vec::new();
    for enc in H264_ENCODERS.into_iter().filter(|e| listed(e)) {
        let mut cmd = tokio::process::Command::new(ffmpeg);
        cmd.args([
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x240:r=10:d=0.5",
        ])
        .args(["-c:v", enc, "-pix_fmt", "yuv420p", "-f", "null", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let ran = match cmd.spawn() {
            Ok(mut child) => tokio::time::timeout(Duration::from_secs(20), child.wait())
                .await
                .is_ok_and(|s| s.is_ok_and(|s| s.success())),
            Err(_) => false,
        };
        if ran {
            break;
        }
        broken.push(enc);
    }
    encoders
        .lines()
        .filter(|l| !broken.contains(&l.split_whitespace().nth(1).unwrap_or_default()))
        .collect::<Vec<_>>()
        .join("\n")
}

/// A Kokoro voice: its speaker id in the model, and how it is offered.
#[derive(Debug, Clone, PartialEq)]
pub struct KokoroVoice {
    pub sid: u32,
    pub key: &'static str,
    pub name: &'static str,
    pub locale: &'static str,
    pub feel: &'static str,
}

/// The voices offered: US and UK English, checked on this model. The model
/// carries other languages, but without their lexicons they read poorly, so
/// they wait until each is tested.
pub const KOKORO_VOICES: &[KokoroVoice] = &[
    KokoroVoice { sid: 3, key: "af_heart", name: "Heart", locale: "en-US", feel: "Warm" },
    KokoroVoice { sid: 2, key: "af_bella", name: "Bella", locale: "en-US", feel: "Bright" },
    KokoroVoice { sid: 7, key: "af_nicole", name: "Nicole", locale: "en-US", feel: "Soft" },
    KokoroVoice { sid: 8, key: "af_nova", name: "Nova", locale: "en-US", feel: "Clear" },
    KokoroVoice { sid: 10, key: "af_sarah", name: "Sarah", locale: "en-US", feel: "Calm" },
    KokoroVoice { sid: 9, key: "af_river", name: "River", locale: "en-US", feel: "Easy" },
    KokoroVoice { sid: 0, key: "af_alloy", name: "Alloy", locale: "en-US", feel: "Even" },
    KokoroVoice { sid: 1, key: "af_aoede", name: "Aoede", locale: "en-US", feel: "Light" },
    KokoroVoice { sid: 4, key: "af_jessica", name: "Jessica", locale: "en-US", feel: "Friendly" },
    KokoroVoice { sid: 5, key: "af_kore", name: "Kore", locale: "en-US", feel: "Firm" },
    KokoroVoice { sid: 11, key: "am_adam", name: "Adam", locale: "en-US", feel: "Deep" },
    KokoroVoice { sid: 16, key: "am_michael", name: "Michael", locale: "en-US", feel: "Steady" },
    KokoroVoice { sid: 13, key: "am_eric", name: "Eric", locale: "en-US", feel: "Brisk" },
    KokoroVoice { sid: 14, key: "am_fenrir", name: "Fenrir", locale: "en-US", feel: "Bold" },
    KokoroVoice { sid: 15, key: "am_liam", name: "Liam", locale: "en-US", feel: "Young" },
    KokoroVoice { sid: 17, key: "am_onyx", name: "Onyx", locale: "en-US", feel: "Low" },
    KokoroVoice { sid: 18, key: "am_puck", name: "Puck", locale: "en-US", feel: "Lively" },
    KokoroVoice { sid: 12, key: "am_echo", name: "Echo", locale: "en-US", feel: "Plain" },
    KokoroVoice { sid: 21, key: "bf_emma", name: "Emma", locale: "en-GB", feel: "Bright" },
    KokoroVoice { sid: 20, key: "bf_alice", name: "Alice", locale: "en-GB", feel: "Crisp" },
    KokoroVoice { sid: 22, key: "bf_isabella", name: "Isabella", locale: "en-GB", feel: "Warm" },
    KokoroVoice { sid: 23, key: "bf_lily", name: "Lily", locale: "en-GB", feel: "Gentle" },
    KokoroVoice { sid: 26, key: "bm_george", name: "George", locale: "en-GB", feel: "Steady" },
    KokoroVoice { sid: 24, key: "bm_daniel", name: "Daniel", locale: "en-GB", feel: "Calm" },
    KokoroVoice { sid: 25, key: "bm_fable", name: "Fable", locale: "en-GB", feel: "Storyteller" },
    KokoroVoice { sid: 27, key: "bm_lewis", name: "Lewis", locale: "en-GB", feel: "Deep" },
];

/// The voice for a `kokoro:<key>` id.
pub fn kokoro_voice(id: &str) -> Option<&'static KokoroVoice> {
    let key = id.strip_prefix("kokoro:")?;
    KOKORO_VOICES.iter().find(|v| v.key == key)
}

pub const DEFAULT_KOKORO: &str = "kokoro:af_heart";

/// Run `fut` unless `cancel` fires first.
pub(crate) async fn guarded<T>(
    cancel: &nekko_loop::Cancel,
    fut: impl std::future::Future<Output = T>,
) -> Result<T, String> {
    if cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    tokio::select! {
        v = fut => Ok(v),
        _ = cancel.cancelled() => Err("cancelled".into()),
    }
}

#[derive(Default, Clone)]
struct Progress {
    installing: bool,
    /// Downloaded, now being set up (OpenVoice installs its libraries).
    finishing: bool,
    done: u64,
    error: Option<String>,
    cancel: Option<nekko_loop::Cancel>,
}

pub struct VoicePacks {
    dir: PathBuf,
    settings: Arc<dyn Fn() -> Value + Send + Sync>,
    packs: Vec<Pack>,
    http: reqwest::Client,
    state: Mutex<HashMap<&'static str, Progress>>,
}

impl VoicePacks {
    pub fn new(dir: PathBuf, settings: Arc<dyn Fn() -> Value + Send + Sync>) -> Arc<Self> {
        Self::with_catalog(dir, settings, catalog(std::env::consts::OS, std::env::consts::ARCH))
    }

    pub fn with_catalog(dir: PathBuf, settings: Arc<dyn Fn() -> Value + Send + Sync>, packs: Vec<Pack>) -> Arc<Self> {
        Arc::new(Self { dir, settings, packs, http: reqwest::Client::new(), state: Mutex::default() })
    }

    /// The ffmpeg to run: `settings.voice.ffmpegPath`, else one on the
    /// computer, else the installed pack.
    pub fn ffmpeg(&self) -> Option<Ffmpeg> {
        let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let set = (self.settings)()["voice"]["ffmpegPath"]
            .as_str()
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        if let Some(bin) = set.filter(|p| p.is_file()) {
            return Some(Ffmpeg { bin, source: FfmpegSource::Setting });
        }
        let path = std::env::var_os("PATH");
        if let Some(bin) =
            search_dirs(path.as_deref(), std::env::consts::OS).into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
        {
            return Some(Ffmpeg { bin, source: FfmpegSource::System });
        }
        if self.installed("ffmpeg") {
            return find_file(&self.dir_of("ffmpeg").join("build"), exe, 4)
                .map(|bin| Ffmpeg { bin, source: FfmpegSource::Pack });
        }
        None
    }

    fn pack(&self, id: &str) -> Result<&Pack, String> {
        self.packs.iter().find(|p| p.id == id).ok_or_else(|| format!("{id} cannot be installed on this computer."))
    }

    /// Where the voices a person made are kept (voice_convert.rs), beside the packs.
    pub fn library_dir(&self) -> PathBuf {
        self.dir.with_file_name("voice-library")
    }

    pub fn dir_of(&self, id: &str) -> PathBuf {
        self.dir.join(id)
    }

    /// Installed at the version this build pins.
    pub fn installed(&self, id: &str) -> bool {
        let Ok(pack) = self.pack(id) else { return false };
        std::fs::read(self.dir_of(id).join("pack.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .is_some_and(|v| v.get("version").and_then(Value::as_str) == Some(pack.version))
    }

    fn status_of(&self, pack: &Pack) -> Value {
        let p = lock(&self.state).get(pack.id).cloned().unwrap_or_default();
        let total = pack.bytes();
        json!({
            "id": pack.id,
            "label": pack.label,
            "version": pack.version,
            "licence": pack.licence,
            "notice": pack.notice,
            "bytes": total,
            "installed": self.installed(pack.id),
            "installing": p.installing,
            "finishing": p.installing && p.finishing,
            "progress": if total > 0 { (p.done as f64 / total as f64).min(1.0) } else { 0.0 },
            "error": p.error,
        })
    }

    pub fn status(&self) -> Value {
        let ffmpeg = self.ffmpeg();
        json!({
            "packs": self.packs.iter().map(|p| self.status_of(p)).collect::<Vec<_>>(),
            "ffmpeg": ffmpeg.map(|f| json!({ "path": f.bin.to_string_lossy(), "source": f.source.as_str() })),
        })
    }

    /// Install `id`; returns at once with its status while the download runs.
    pub fn install(self: &Arc<Self>, id: &str) -> Result<Value, String> {
        let pack = self.pack(id)?.clone();
        if self.installed(pack.id) {
            return Ok(self.status_of(&pack));
        }
        let cancel = {
            let mut st = lock(&self.state);
            let entry = st.entry(pack.id).or_default();
            if entry.installing {
                drop(st);
                return Ok(self.status_of(&pack));
            }
            let c = nekko_loop::Cancel::default();
            *entry = Progress { installing: true, finishing: false, done: 0, error: None, cancel: Some(c.clone()) };
            c
        };
        let me = self.clone();
        let p = pack.clone();
        tokio::spawn(async move {
            let result = me.run_install(&p, &cancel).await;
            let mut st = lock(&me.state);
            let entry = st.entry(p.id).or_default();
            entry.installing = false;
            entry.cancel = None;
            entry.error = match result {
                Ok(()) => None,
                Err(_) if cancel.is_cancelled() => None,
                Err(e) => Some(e),
            };
        });
        Ok(self.status_of(&pack))
    }

    async fn run_install(&self, pack: &Pack, cancel: &nekko_loop::Cancel) -> Result<(), String> {
        let root = self.dir_of(pack.id);
        let staging = self.dir.join(format!(".{}-staging", pack.id));
        let _ = tokio::fs::remove_dir_all(&staging).await;
        tokio::fs::create_dir_all(&staging).await.map_err(|e| e.to_string())?;
        let mut done_before = 0;
        for file in &pack.files {
            let dest = staging.join(format!("{}.download", file.name));
            if let Some(parent) = dest.parent() {
                tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
            }
            self.download(pack.id, file, &dest, done_before, cancel).await?;
            done_before += file.size;
            if file.unpack {
                let into = staging.join(file.name);
                tokio::fs::create_dir_all(&into).await.map_err(|e| e.to_string())?;
                untar(&dest, &into, cancel).await?;
                let _ = tokio::fs::remove_file(&dest).await;
            } else {
                tokio::fs::rename(&dest, staging.join(file.name)).await.map_err(|e| e.to_string())?;
            }
        }
        if pack.id == crate::openvoice_pack::ID {
            if let Some(p) = lock(&self.state).get_mut(pack.id) {
                p.finishing = true;
            }
            crate::openvoice_pack::finish(&staging, pack, cancel).await?;
        }
        let record = json!({ "version": pack.version, "licence": pack.licence, "notice": pack.notice,
            "files": pack.files.iter().map(|f| json!({ "url": f.url, "sha256": f.sha256 })).collect::<Vec<_>>() });
        tokio::fs::write(staging.join("pack.json"), serde_json::to_vec_pretty(&record).unwrap_or_default())
            .await
            .map_err(|e| e.to_string())?;
        let _ = tokio::fs::remove_dir_all(&root).await;
        tokio::fs::rename(&staging, &root).await.map_err(|e| e.to_string())
    }

    async fn download(
        &self,
        id: &'static str,
        file: &PackFile,
        dest: &Path,
        before: u64,
        cancel: &nekko_loop::Cancel,
    ) -> Result<(), String> {
        let mut response = guarded(cancel, nekko_net::send("models", self.http.get(&file.url)))
            .await?
            .map_err(|e| format!("Download failed: {e}"))?;
        if !response.status().is_success() {
            return Err(format!("Download failed ({}).", response.status().as_u16()));
        }
        let mut out = tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut got: u64 = 0;
        while let Some(chunk) = guarded(cancel, response.chunk()).await?.map_err(|e| e.to_string())? {
            got += chunk.len() as u64;
            if got > file.size {
                return Err("The download is larger than expected.".into());
            }
            hasher.update(&chunk);
            out.write_all(&chunk).await.map_err(|e| e.to_string())?;
            if let Some(p) = lock(&self.state).get_mut(id) {
                p.done = before + got;
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if digest != file.sha256 {
            let _ = tokio::fs::remove_file(dest).await;
            return Err("The download did not match its checksum.".into());
        }
        Ok(())
    }

    pub fn cancel(&self, id: &str) {
        if let Some(c) = lock(&self.state).get(id).and_then(|p| p.cancel.clone()) {
            c.cancel();
        }
    }

    pub async fn remove(&self, id: &str) -> Result<Value, String> {
        let pack = self.pack(id)?.clone();
        self.cancel(id);
        let _ = tokio::fs::remove_dir_all(self.dir_of(pack.id)).await;
        lock(&self.state).remove(pack.id);
        Ok(self.status_of(&pack))
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        let id = || args.first().and_then(Value::as_str).ok_or_else(|| "Which voice pack?".to_string());
        match channel {
            "voice:packs" => Ok(self.status()),
            "voice:packInstall" => self.install(id()?),
            "voice:packCancel" => {
                self.cancel(id()?);
                Ok(Value::Null)
            }
            "voice:packRemove" => self.remove(id()?).await,
            _ => Err(format!("unknown channel {channel}")),
        }
    }

    /// The OpenVoice runtime (Python, libraries, weights), when installed.
    pub fn openvoice(&self) -> Option<crate::openvoice_pack::OpenVoice> {
        if !self.installed(crate::openvoice_pack::ID) {
            return None;
        }
        crate::openvoice_pack::OpenVoice::at(&self.dir_of(crate::openvoice_pack::ID))
    }

    /// The Kokoro runtime binary and model directory, when installed.
    pub fn kokoro(&self) -> Option<Kokoro> {
        if !self.installed("kokoro") {
            return None;
        }
        let root = self.dir_of("kokoro");
        let exe = if cfg!(windows) { "sherpa-onnx-offline-tts.exe" } else { "sherpa-onnx-offline-tts" };
        let bin = find_file(&root.join("runtime"), exe, 4)?;
        let model = root.join("model").join(KOKORO_MODEL_DIR);
        model.join("model.int8.onnx").is_file().then_some(Kokoro { bin, model })
    }
}

/// An installed Kokoro: the speech binary and the model's directory.
#[derive(Debug, Clone)]
pub struct Kokoro {
    pub bin: PathBuf,
    pub model: PathBuf,
}

impl Kokoro {
    /// The arguments before the text (sherpa-onnx takes the text last).
    pub fn args(&self, voice: &KokoroVoice, speed: f64, out: &Path) -> Vec<String> {
        let m = |f: &str| self.model.join(f).to_string_lossy().into_owned();
        let lexicon = if voice.locale == "en-GB" { "lexicon-gb-en.txt" } else { "lexicon-us-en.txt" };
        let threads = std::thread::available_parallelism().map(|n| n.get().clamp(1, 8)).unwrap_or(4);
        vec![
            format!("--kokoro-model={}", m("model.int8.onnx")),
            format!("--kokoro-voices={}", m("voices.bin")),
            format!("--kokoro-tokens={}", m("tokens.txt")),
            format!("--kokoro-lexicon={}", m(lexicon)),
            format!("--num-threads={threads}"),
            format!("--sid={}", voice.sid),
            // A larger length scale is slower: speed 1.25 reads at 0.8.
            format!("--kokoro-length-scale={:.3}", 1.0 / speed.clamp(0.5, 2.0)),
            format!("--output-filename={}", out.to_string_lossy()),
        ]
    }
}

/// The first file called `name` under `root`, at most `depth` folders down.
pub fn find_file(root: &Path, name: &str, depth: usize) -> Option<PathBuf> {
    let entries = std::fs::read_dir(root).ok()?;
    let mut dirs = Vec::new();
    for e in entries.flatten() {
        let path = e.path();
        if path.is_dir() {
            dirs.push(path);
        } else if e.file_name() == name {
            return Some(path);
        }
    }
    if depth == 0 {
        return None;
    }
    dirs.sort();
    dirs.iter().find_map(|d| find_file(d, name, depth - 1))
}

/// `tar -xf archive -C dir`, ten minutes at most.
async fn untar(archive: &Path, dir: &Path, cancel: &nekko_loop::Cancel) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new("tar");
    cmd.arg("-xf").arg(archive).arg("-C").arg(dir).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("Could not run tar: {e}"))?;
    let out = guarded(cancel, tokio::time::timeout(Duration::from_secs(600), child.wait_with_output()))
        .await?
        .map_err(|_| "Unpacking timed out.".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("Unpacking failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_settings() -> Arc<dyn Fn() -> Value + Send + Sync> {
        Arc::new(|| json!({}))
    }

    #[test]
    fn ffmpeg_is_pinned_for_windows_and_linux_and_found_where_people_keep_it() {
        for (os, arch) in [("windows", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
            let ff = catalog(os, arch).into_iter().find(|p| p.id == "ffmpeg").expect(os);
            assert!(ff.files[0].url.contains("-lgpl-"), "{os}: only LGPL builds");
            assert_eq!(ff.files[0].sha256.len(), 64);
        }
        let mac = search_dirs(Some(std::ffi::OsStr::new("/usr/bin")), "macos");
        assert_eq!(mac[0], PathBuf::from("/usr/bin"));
        assert!(mac.contains(&PathBuf::from("/opt/homebrew/bin")));
    }

    #[test]
    fn h264_prefers_hardware_then_x264_then_openh264() {
        let list =
            |names: &[&str]| names.iter().map(|n| format!(" V....D {n}  something")).collect::<Vec<_>>().join("\n");
        assert_eq!(pick_h264(&list(&["libopenh264", "h264_videotoolbox"])), Some("h264_videotoolbox"));
        assert_eq!(pick_h264(&list(&["libopenh264", "libx264"])), Some("libx264"));
        assert_eq!(pick_h264(&list(&["libopenh264"])), Some("libopenh264"));
        assert_eq!(pick_h264(&list(&["mpeg4"])), None);
    }

    #[tokio::test]
    async fn the_ffmpeg_setting_wins() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("my-ffmpeg");
        std::fs::write(&bin, b"").unwrap();
        let path = bin.to_string_lossy().into_owned();
        let packs = VoicePacks::with_catalog(
            tmp.path().join("p"),
            Arc::new(move || json!({ "voice": { "ffmpegPath": path } })),
            vec![],
        );
        assert_eq!(packs.ffmpeg(), Some(Ffmpeg { bin, source: FfmpegSource::Setting }));
    }

    #[test]
    fn every_supported_platform_pins_the_runtime_and_model() {
        for (os, arch) in [("macos", "aarch64"), ("windows", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
            let packs = catalog(os, arch);
            let kokoro = packs.iter().find(|p| p.id == "kokoro").expect(os);
            assert_eq!(kokoro.files.len(), 2);
            assert!(
                kokoro.files.iter().all(|f| f.sha256.len() == 64 && f.url.starts_with("https://github.com/k2-fsa/"))
            );
            let ffmpeg = packs.iter().find(|p| p.id == "ffmpeg").expect(os);
            assert!(ffmpeg.files.iter().all(|f| f.sha256.len() == 64 && f.url.contains("lgpl")), "{os}");
        }
        assert!(catalog("macos", "x86_64").is_empty(), "no Intel Mac runtime is pinned");
    }

    #[test]
    fn voices_are_unique_english_and_map_ids() {
        let mut keys: Vec<_> = KOKORO_VOICES.iter().map(|v| v.key).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), KOKORO_VOICES.len());
        assert!(KOKORO_VOICES.iter().all(|v| v.locale.starts_with("en-") && v.sid <= 27));
        assert_eq!(kokoro_voice(DEFAULT_KOKORO).map(|v| v.sid), Some(3));
        assert!(kokoro_voice("Samantha").is_none());
    }

    #[test]
    fn kokoro_args_pick_the_lexicon_and_speed() {
        let k = Kokoro { bin: PathBuf::from("/k/bin/tts"), model: PathBuf::from("/k/model") };
        let emma = kokoro_voice("kokoro:bf_emma").unwrap();
        let args = k.args(emma, 1.25, Path::new("/o.wav"));
        assert!(args.iter().any(|a| a.ends_with("lexicon-gb-en.txt")));
        assert!(args.contains(&"--sid=21".to_string()));
        assert!(args.contains(&"--kokoro-length-scale=0.800".to_string()));
        assert!(args.contains(&"--output-filename=/o.wav".to_string()));
    }

    #[tokio::test]
    async fn installs_from_a_pinned_file_and_refuses_a_bad_checksum() {
        use std::io::Write;
        let tmp = tempfile::tempdir().unwrap();
        // A tar holding one file, served over loopback.
        let src = tmp.path().join("src");
        std::fs::create_dir_all(src.join("pkg")).unwrap();
        std::fs::File::create(src.join("pkg/hello.txt")).unwrap().write_all(b"hi").unwrap();
        let tar = tmp.path().join("p.tar");
        assert!(
            std::process::Command::new("tar")
                .arg("-cf")
                .arg(&tar)
                .arg("-C")
                .arg(&src)
                .arg("pkg")
                .status()
                .unwrap()
                .success()
        );
        let bytes = std::fs::read(&tar).unwrap();
        let sha: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        let sha: &'static str = Box::leak(sha.into_boxed_str());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let body = bytes.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else { break };
                let body = body.clone();
                tokio::spawn(async move {
                    use tokio::io::AsyncReadExt;
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf).await;
                    let head =
                        format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                    let _ = s.write_all(head.as_bytes()).await;
                    let _ = s.write_all(&body).await;
                });
            }
        });
        let pack = |sha256: &'static str| Pack {
            id: "test",
            label: "Test",
            version: "1",
            licence: "MIT",
            notice: "",
            files: vec![PackFile {
                url: format!("http://127.0.0.1:{port}/p.tar"),
                size: bytes.len() as u64,
                sha256,
                unpack: true,
                name: "runtime",
            }],
        };
        let bad = VoicePacks::with_catalog(tmp.path().join("bad"), no_settings(), vec![pack("0".repeat(64).leak())]);
        bad.install("test").unwrap();
        for _ in 0..200 {
            if !bad.status()["packs"][0]["installing"].as_bool().unwrap() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(bad.status()["packs"][0]["error"], "The download did not match its checksum.");
        assert!(!bad.installed("test"));

        let good = VoicePacks::with_catalog(tmp.path().join("good"), no_settings(), vec![pack(sha)]);
        good.install("test").unwrap();
        for _ in 0..200 {
            if good.installed("test") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(good.installed("test"), "{}", good.status());
        assert_eq!(
            find_file(&good.dir_of("test").join("runtime"), "hello.txt", 2).map(|p| std::fs::read(p).unwrap()),
            Some(b"hi".to_vec())
        );
        good.remove("test").await.unwrap();
        assert!(!good.installed("test"));
    }
}
