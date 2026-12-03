//! The image builder (decision 0038): one job that turns Apple's restore image,
//! this Mac's Xcode and `scripts/runner-image` into `runners/images/default`.
//! It works in `images/default.new` and swaps the result in only after a test
//! boot passes, so a build never harms a working image. `build.json` there says
//! where it got to, so a quit or a failure resumes. Failures in the Xcode and
//! Lockdown stages go back to the checkpoint taken after first boot.
//!
//! [`BuildHost`] is every guest and host action, so the state machine is tested
//! with a fake; [`RealBuildHost`] does them with `nekko-vm`, `ssh` and `tar`.

use super::Runners;
use super::signals::MacState;
use super::supervisor::BuildSlot;
use super::updates::{os_major, write_atomic};
use super::vm::{
    BuildSpec, CONSOLE_LOG, GITHUB_SEED, HelperVm, Live, RunHandle, RunSpec, Stopped, Vm, output_within, xcode_source,
};
use nekko_cloud::vault::Vault;
use nekko_engine::download::{Downloads, HttpFetch, Request};
use nekko_runner::{MAX_MACOS_VMS, Pressure, Priority, RunnerSettings, SECURITY_GRACE_DAYS, Thermal};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::ffi::OsString;
use std::fs::File;
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::task::JoinHandle;
use tokio::time::timeout;

pub const CHANNELS: &[&str] =
    &["runner:imageStatus", "runner:imagePlan", "runner:imageBuild", "runner:imageResume", "runner:imageCancel"];
/// Pushed with [`ImageView`] whenever it changes.
pub const EVENT: &str = "runner:imageChanged";

/// The vault item holding the build admin's password: useless after lockdown,
/// and deleted at Finish and Cancel.
const PASSWORD_ITEM: &str = "runner-build";
const GUEST_USER: &str = "nekko-build";
const DISK_GB: &str = "140";
/// The restore image, the 52 GB VM and the 25 GB floor, with a margin.
const NEEDS_GB: f64 = 110.0;
const MEMORY_MB: u32 = 8192;
const IPSW: &str = "restore.ipsw";
/// The last restore image downloaded, kept under its Apple file name for the next build.
const CACHE: &str = "cache";
/// The two files `provision.sh` installs from `runner-image/`, and where they live in the guest.
const SCRIPTS: [(&str, &str); 2] = [
    ("nekko-runner-boot.sh", "usr/local/libexec/nekko-runner-boot.sh"),
    ("dev.nekkolabs.runner-boot.plist", "Library/LaunchDaemons/dev.nekkolabs.runner-boot.plist"),
];
const NO_IMAGE_TO_UPDATE: &str = "There is no image to update. Set up this Mac first.";
const NO_RECORD_TO_UPDATE: &str = "This image has no record of what it holds. Rebuild it instead.";
const PROOF_FILE: &str = "usr/local/share/nekko-runner-image.json";
const PROVISION_LOG: &str = "private/var/log/nekko-provision.log";
const BOOT_LOG: &str = "private/var/log/nekko-runner-boot.log";
/// What [`tools_script`] logs in the guest.
const TOOLS_LOG: &str = "private/var/log/nekko-add-tools.log";
/// The boot script's PATH for jobs (`RUNNER_PATH` in `nekko-runner-boot.sh`).
const RUNNER_PATH: &str = "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/// A command jobs run before any setup step of theirs could install it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JobTool {
    pub command: &'static str,
    /// Homebrew's name for it.
    pub formula: &'static str,
    /// The macOS major that ships it in `/usr/bin`, if any.
    pub system_since: Option<u32>,
}

/// The tools every image gets, and the runner card offers to add to an image without them.
/// `ios-native.yml` runs `node` before `actions/setup-node` (to pick the appearances) and
/// reports a batch with `gh` and `jq`, as GitHub's hosted Macs allow (#1845). `actions/cache`
/// compresses with zstd only when it finds `zstd` and `gtar`, as on hosted Macs; without them it
/// falls back to `/usr/bin/tar` and gzip, and its caches are bigger and slower to save (#2701).
pub const JOB_TOOLS: [JobTool; 5] = [
    JobTool { command: "node", formula: "node", system_since: None },
    JobTool { command: "gh", formula: "gh", system_since: None },
    JobTool { command: "jq", formula: "jq", system_since: Some(15) },
    JobTool { command: "zstd", formula: "zstd", system_since: None },
    JobTool { command: "gtar", formula: "gnu-tar", system_since: None },
];
/// Where a job's PATH finds a tool, relative to a guest volume's root.
const TOOL_DIRS: [&str; 3] = ["opt/homebrew/bin", "usr/local/bin", "usr/bin"];
const TOOLS_LABEL: &str = "Installing node, gh, jq, zstd and gtar";
/// What the boot script logs when the runner hands back.
const RUNNER_RAN: &str = "runner exited with";
const UPDATE_MACOS: &str = "Update this Mac to macOS 27 to set it up here.";
const NO_XCODE: &str = "No Xcode on this Mac. Install Xcode, or choose macOS only.";
const NO_FIRST_BOOT: &str = "This copy of Nekko cannot build a VM on its own. Update Nekko, or bring your own image.";
const NO_PASSWORD: &str = "This build's password is gone, so its VM cannot be reached. Cancel setup and start again.";
// The installer at a fixed commit, as `provision.sh` pins the runner.
const HOMEBREW_COMMIT: &str = "8c82c081753d4263da0cfe615ef8d9433425f22b";
const HOMEBREW_SHA256: &str = "5f333bbe53bc490e51e7ccb1df8779b3dd6ee73a1a7379efda216edb08ccb148";

const fn minutes(n: u64) -> Duration {
    Duration::from_secs(n * 60)
}
const INSTALL_LIMIT: Duration = minutes(30);
const SSH_UP_LIMIT: Duration = minutes(5);
const SHUTDOWN_LIMIT: Duration = minutes(3);
const XCODE_COPY_LIMIT: Duration = minutes(45);
const LOCKDOWN_LIMIT: Duration = minutes(15);
const TEST_BOOT_LIMIT: Duration = minutes(10);
/// Booting a copy of the image, waiting for the network and `brew install`.
const ADD_TOOLS_LIMIT: Duration = minutes(30);
/// No bytes for this long is a stalled download, which keeps its `.part`.
const DOWNLOAD_STALL_LIMIT: Duration = minutes(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Check,
    Download,
    Install,
    Xcode,
    Lockdown,
    /// A refresh: a copy of the image with Nekko's scripts written in.
    Scripts,
    /// Adding [`JOB_TOOLS`] to a copy of the image.
    Tools,
    Test,
    Finish,
}

impl Stage {
    /// Boots a VM, so it needs one of Apple's two macOS places.
    fn boots_vm(self) -> bool {
        matches!(self, Stage::Install | Stage::Xcode | Stage::Lockdown | Stage::Tools | Stage::Test)
    }
}

const STAGES: [Stage; 7] =
    [Stage::Check, Stage::Download, Stage::Install, Stage::Xcode, Stage::Lockdown, Stage::Test, Stage::Finish];
const REFRESH_STAGES: [Stage; 4] = [Stage::Check, Stage::Scripts, Stage::Test, Stage::Finish];
const TOOLS_STAGES: [Stage; 4] = [Stage::Check, Stage::Tools, Stage::Test, Stage::Finish];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Xcode,
    MacosOnly,
    /// The image in use with only Nekko's own scripts replaced: minutes, not half an hour.
    Refresh,
    /// The image in use with the job tools it lacks installed.
    Tools,
}

impl Kind {
    fn stages(self) -> &'static [Stage] {
        match self {
            Kind::Refresh => &REFRESH_STAGES,
            Kind::Tools => &TOOLS_STAGES,
            Kind::Xcode | Kind::MacosOnly => &STAGES,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageState {
    #[default]
    None,
    Ready,
    Building,
    Waiting,
    Failed,
}

/// What the image holds: `provision.sh`'s proof file, kept as `image.json`
/// with the job tools nekkod found on the disk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub macos: String,
    pub xcode: Option<String>,
    pub actions_runner: String,
    pub built: String,
    /// The [`JOB_TOOLS`] found on the disk; `None` for an image built before nekkod looked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    /// The [`JOB_TOOLS`] jobs will not find, worked out from the rest; never stored.
    #[serde(default, skip_deserializing)]
    pub missing_tools: Vec<String>,
}

/// The job tools `info`'s image lacks. An image built before nekkod looked had none
/// installed, so it lacks every one macOS does not ship.
pub fn missing_tools(info: &ImageInfo) -> Vec<String> {
    let major = os_major(&info.macos);
    let has = |t: &JobTool| match &info.tools {
        Some(found) => found.iter().any(|f| f == t.command),
        None => t.system_since.is_some_and(|since| major >= since),
    };
    JOB_TOOLS.iter().filter(|t| !has(t)).map(|t| t.command.to_owned()).collect()
}

/// The proof file with `tools` set, as `image.json` keeps it.
fn with_tools(proof: &str, tools: &[String]) -> Result<String, String> {
    let mut v: Value = serde_json::from_str(proof).map_err(|e| format!("The proof file is not valid: {e}"))?;
    let fields = v.as_object_mut().ok_or("The proof file is not valid: not an object.")?;
    fields.insert("tools".into(), json!(tools));
    Ok(v.to_string())
}

/// Which [`JOB_TOOLS`] a job's PATH would find on whichever of a disk's mounted volumes.
fn tools_on(mounts: &Path) -> Vec<String> {
    let roots: Vec<PathBuf> = std::fs::read_dir(mounts).into_iter().flatten().flatten().map(|e| e.path()).collect();
    // symlink_metadata: Homebrew links into its Cellar, and a link is what the PATH finds.
    let found = |cmd: &str| {
        roots.iter().any(|r| TOOL_DIRS.iter().any(|d| std::fs::symlink_metadata(r.join(d).join(cmd)).is_ok()))
    };
    JOB_TOOLS.iter().map(|t| t.command).filter(|c| found(c)).map(str::to_owned).collect()
}

fn tool_formulas() -> String {
    JOB_TOOLS.iter().map(|t| t.formula).collect::<Vec<_>>().join(" ")
}

/// What a locked image runs at one boot, written over its boot script, to install
/// [`JOB_TOOLS`]: by then SSH and the build admin are gone, but `runner` owns Homebrew
/// (`provision.sh` step 7). It powers the guest off however it ends, and nekkod writes
/// the real boot script back before the test boot.
fn tools_script() -> String {
    let formulas = tool_formulas();
    format!(
        r#"#!/bin/bash
# Written by nekkod for one boot of a copy of the runner image; never a job's boot.
exec >>/{TOOLS_LOG} 2>&1
set -u
trap 'echo "add-tools: shutting down"; shutdown -h now' EXIT
echo "add-tools: $(date -u +%Y-%m-%dT%H:%M:%SZ) installing {formulas}"
if [ ! -x /opt/homebrew/bin/brew ]; then
  echo "add-tools: this image has no Homebrew"
  exit 1
fi
for _ in $(seq 1 60); do
  /usr/bin/curl -fsS -o /dev/null --max-time 5 https://formulae.brew.sh/ && break
  sleep 2
done
/usr/bin/sudo -u runner -H /usr/bin/env PATH={RUNNER_PATH} NONINTERACTIVE=1 HOMEBREW_NO_ANALYTICS=1 /opt/homebrew/bin/brew install {formulas}
echo "add-tools: brew-rc=$?"
"#
    )
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageView {
    pub state: ImageState,
    /// The build under way or stopped, which says which stages it has.
    pub kind: Option<Kind>,
    pub stage: Option<Stage>,
    pub done_stages: Vec<Stage>,
    pub detail: String,
    /// (received, total) during Download, the Xcode copy and the simulator download.
    pub bytes: Option<(u64, u64)>,
    /// 0 to 1 during Install.
    pub fraction: Option<f64>,
    /// Seconds left in the step with a bar, once its rate has settled.
    pub eta_secs: Option<u64>,
    pub error: Option<String>,
    /// The end of the build log, for a failure.
    pub log: Option<String>,
    pub info: Option<ImageInfo>,
    pub can_resume: bool,
}

/// What a build would use, for the setup sheet. It changes nothing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePlan {
    /// The version of the Xcode a build would copy in.
    pub xcode: Option<String>,
    pub free_gb: Option<f64>,
    pub needs_gb: f64,
    /// A restore image kept from an earlier build, reused while it is still Apple's newest.
    pub cached_macos: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildRequest {
    pub kind: Kind,
    /// The runner to turn on at Finish.
    #[serde(default)]
    pub runner_id: Option<String>,
    pub priority: Priority,
}

/// `build.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildFile {
    kind: Kind,
    runner_id: Option<String>,
    priority: Priority,
    done: Vec<Stage>,
}

impl BuildFile {
    /// Lockdown runs once per image, so an unfinished one means the bundle cannot
    /// be reused: the Xcode stage starts over from the checkpoint.
    fn settled(mut self) -> BuildFile {
        if !self.done.contains(&Stage::Lockdown) {
            self.done.retain(|s| *s != Stage::Xcode);
        }
        self
    }

    fn next(&self) -> Option<Stage> {
        self.kind.stages().iter().copied().find(|s| !self.done.contains(s))
    }
}

/// The Mac right now, for the gates between stages.
#[derive(Debug, Clone, Copy, Default)]
pub struct Readings {
    /// macOS VMs on this Mac, any app's.
    pub vms: u8,
    /// The helper could not count them (timeout, bad output, no helper): `vms` means nothing,
    /// and a stage that boots a VM waits, as the supervisor starts nothing then (#2385).
    pub vms_unknown: bool,
    /// Our runner's macOS VMs among them, booting ones included.
    pub runner_vms: u8,
    /// No supervisor tick has begun and finished since the build asked for its place, so a
    /// runner VM may still be starting that neither count shows yet (#2384).
    pub runner_vms_stale: bool,
    pub memory_critical: bool,
    pub hot: bool,
    pub free_gb: f64,
    pub floor_gb: f64,
    pub on_battery: bool,
}

/// Why the next stage cannot start. The idle and priority modes do not apply:
/// the owner started this. Battery matters only from the first VM on, and a
/// macOS place only for a stage that boots one. Idle runner VMs give theirs up
/// at once, so a runner VM still holding one is running a job.
fn waiting_reason(r: &Readings, stage: Stage) -> Option<String> {
    if stage.boots_vm() && r.vms_unknown {
        Some("Cannot count this Mac's VMs".into())
    } else if stage.boots_vm() && r.runner_vms_stale {
        Some("Waiting for a free VM slot".into())
    } else if stage.boots_vm() && r.vms.max(r.runner_vms) >= MAX_MACOS_VMS {
        Some(if r.runner_vms > 0 { "Waiting for a CI job to finish" } else { "Waiting for a free VM slot" }.into())
    } else if r.memory_critical {
        Some("Waiting for memory to free up".into())
    } else if r.hot {
        Some("Waiting for this Mac to cool down".into())
    } else if r.free_gb < r.floor_gb {
        Some(format!("Waiting for disk space: {:.0} GB free, {:.0} GB needed", r.free_gb, r.floor_gb))
    } else if stage >= Stage::Install && r.on_battery {
        Some("Waiting for power: plug this Mac in".into())
    } else {
        None
    }
}

fn no_room(free_gb: f64) -> String {
    format!("This Mac has {free_gb:.0} GB free. Free up {:.0} GB, then try again.", (NEEDS_GB - free_gb).ceil())
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Progress {
    Bytes(u64, u64),
    Fraction(f64),
}

impl Progress {
    /// 0 to 1, or None with no total.
    fn fraction(self) -> Option<f64> {
        match self {
            Progress::Bytes(_, 0) => None,
            Progress::Bytes(got, all) => Some(got as f64 / all as f64),
            Progress::Fraction(f) => Some(f),
        }
    }
}

pub type Report<'a> = dyn Fn(Progress) + Send + Sync + 'a;

/// A step's rate settles after this long, so no time left is shown before it.
const TIME_LEFT_AFTER: Duration = Duration::from_secs(20);
/// The byte pump tells the app at most this often: every update is pushed to it.
const REPORT_EVERY: Duration = Duration::from_millis(500);

/// Seconds left at the step's average rate: `from` is where it stood when timing began,
/// so a resumed download is not counted as fast.
fn time_left(elapsed: Duration, from: f64, now: f64) -> Option<u64> {
    let gained = now - from;
    if elapsed < TIME_LEFT_AFTER || gained < 0.01 || !(0.0..=1.0).contains(&now) {
        return None;
    }
    Some((elapsed.as_secs_f64() * (1.0 - now) / gained).round() as u64)
}

/// The bytes in a `xcodebuild -downloadPlatform` update, from its last
/// `(149.9 MB of 8.39 GB)`. Its sizes are decimal.
fn download_bytes(line: &str) -> Option<(u64, u64)> {
    let inner = line[line.rfind('(')? + 1..].strip_suffix(')')?;
    let (got, all) = inner.split_once(" of ")?;
    let (got, all) = (size_in_bytes(got)?, size_in_bytes(all)?);
    (all > 0).then_some((got.min(all), all))
}

fn size_in_bytes(text: &str) -> Option<u64> {
    let (n, unit) = text.trim().split_once(' ')?;
    let scale = match unit {
        "bytes" | "B" => 1e0,
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        "TB" => 1e12,
        _ => return None,
    };
    // Digits only: no exponent, sign, `inf` or `nan` reaches the percent math.
    if !n.chars().all(|c| c.is_ascii_digit() || c == '.' || c == ',') {
        return None;
    }
    let n: f64 = n.replace(',', "").parse().ok()?;
    Some((n * scale) as u64)
}

/// `xcodebuild -downloadPlatform` output, read as it arrives. Its updates are joined
/// by `\r`, not newlines, and come twice a few seconds apart; the log keeps each line
/// that is not an update and one update per whole percent, so a failure's log tail is
/// not all progress.
#[derive(Default)]
struct DownloadLog {
    buf: Vec<u8>,
    logged_pct: Option<u64>,
    /// The newest update not yet logged, written before the next other line and at the end.
    held: Option<String>,
    /// The last line logged, so a repeated one is not.
    last: Option<String>,
}

impl DownloadLog {
    /// A line with no end this long is logged as it is.
    const MAX_LINE: usize = 64 * 1024;

    /// The lines to log and the newest bytes, from the next chunk of output.
    fn feed(&mut self, chunk: &[u8]) -> (Vec<String>, Option<(u64, u64)>) {
        self.buf.extend_from_slice(chunk);
        let (mut lines, mut bytes) = (Vec::new(), None);
        loop {
            let end = self.buf.iter().position(|b| *b == b'\r' || *b == b'\n');
            let raw: Vec<u8> = match end {
                Some(i) => self.buf.drain(..=i).take(i).collect(),
                None if self.buf.len() > Self::MAX_LINE => std::mem::take(&mut self.buf),
                None => break,
            };
            let text = String::from_utf8_lossy(&raw).trim().to_owned();
            if text.is_empty() {
                continue;
            }
            match download_bytes(&text) {
                Some((got, all)) => {
                    bytes = Some((got, all));
                    let pct = got * 100 / all;
                    if self.logged_pct == Some(pct) {
                        self.held = Some(text);
                    } else {
                        self.logged_pct = Some(pct);
                        self.held = None;
                        self.push(&mut lines, text);
                    }
                }
                None => {
                    if let Some(held) = self.held.take() {
                        self.push(&mut lines, held);
                    }
                    self.push(&mut lines, text);
                }
            }
        }
        (lines, bytes)
    }

    /// The rest: a last line with no end, and any update held back.
    fn finish(&mut self) -> Vec<String> {
        let (mut lines, _) = self.feed(b"\n");
        if let Some(held) = self.held.take() {
            self.push(&mut lines, held);
        }
        lines
    }

    fn push(&mut self, lines: &mut Vec<String>, text: String) {
        if self.last.as_deref() != Some(text.as_str()) {
            self.last = Some(text.clone());
            lines.push(text);
        }
    }
}

/// What `tar -cf` writes for `root`: a 512-byte header per entry and each file padded
/// to 512 bytes. Apparent sizes, since Xcode's files are compressed on disk and tar
/// sends them whole: 3.9 GB on disk is 10.2 GB here. A hard link's data is sent once.
/// Metadata entries are not counted, so the copy may run a little past it.
fn tar_size(root: &Path) -> u64 {
    use std::os::unix::fs::MetadataExt;
    let (mut total, mut stack, mut linked) = (0, vec![root.to_path_buf()], std::collections::HashSet::new());
    while let Some(path) = stack.pop() {
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        total += 512;
        if meta.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&path) {
                stack.extend(entries.flatten().map(|e| e.path()));
            }
        } else if meta.is_file() && (meta.nlink() < 2 || linked.insert((meta.dev(), meta.ino()))) {
            total += meta.len().div_ceil(512) * 512;
        }
    }
    total
}

/// One command in the guest, with its limit: a hidden dialog once stalled a
/// build for four hours, so nothing here waits without one.
#[derive(Debug, Clone)]
pub struct Step {
    pub label: &'static str,
    pub command: String,
    pub root: bool,
    pub limit: Duration,
    /// Prints `xcodebuild -downloadPlatform` progress for the bar.
    pub progress: bool,
}

/// What the Xcode stage runs in the guest, after any Xcode copy.
fn xcode_steps(kind: Kind) -> Vec<Step> {
    let step =
        |label, command: &str, root, limit| Step { label, command: command.to_owned(), root, limit, progress: false };
    let mut steps = Vec::new();
    if kind == Kind::Xcode {
        let as_user = format!("launchctl asuser \"$(id -u {GUEST_USER})\" sudo -u {GUEST_USER} -H");
        steps.extend([
            step(
                "Selecting Xcode",
                "chown -R root:wheel /Applications/Xcode.app && xcode-select -s /Applications/Xcode.app",
                true,
                minutes(10),
            ),
            step("Accepting the Xcode license", "xcodebuild -license accept", true, minutes(3)),
            step("Running Xcode's first launch", "xcodebuild -runFirstLaunch", true, minutes(20)),
            Step {
                progress: true,
                ..step(
                    "Downloading the iOS simulator",
                    &format!("{as_user} xcodebuild -downloadPlatform iOS"),
                    true,
                    minutes(60),
                )
            },
        ]);
    }
    let url = format!("https://raw.githubusercontent.com/Homebrew/install/{HOMEBREW_COMMIT}/install.sh");
    steps.extend([
        step(
            "Allowing the Homebrew installer",
            &format!(
                "printf '{GUEST_USER} ALL=(ALL) NOPASSWD: ALL\\n' > /etc/sudoers.d/build && chmod 440 /etc/sudoers.d/build"
            ),
            true,
            minutes(1),
        ),
        step(
            "Installing Homebrew",
            &format!(
                "curl -fsSL -o /tmp/brew-install.sh {url} && echo '{HOMEBREW_SHA256}  /tmp/brew-install.sh' | shasum -a 256 -c && NONINTERACTIVE=1 /bin/bash /tmp/brew-install.sh"
            ),
            false,
            minutes(20),
        ),
        step(TOOLS_LABEL, &format!("/opt/homebrew/bin/brew install {}", tool_formulas()), false, minutes(20)),
        step("Removing the Homebrew allowance", "rm -f /etc/sudoers.d/build", true, minutes(1)),
    ]);
    steps
}

/// Runs `provision.sh` as a one-off LaunchDaemon, because it turns SSH off
/// partway through. `launchctl submit` silently does nothing; a real daemon works.
fn lockdown_command() -> String {
    r#"cat > /tmp/prov-wrap.sh <<'EOS'
#!/bin/bash
exec > /var/log/nekko-provision.log 2>&1
bash /tmp/runner-image/provision.sh
echo "provision-rc=$?"
shutdown -h now
sleep 600
EOS
cat > /tmp/prov.plist <<'EOS'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>dev.nekkolabs.provision</string><key>ProgramArguments</key><array><string>/bin/bash</string><string>/tmp/prov-wrap.sh</string></array><key>RunAtLoad</key><true/></dict></plist>
EOS
chown root:wheel /tmp/prov.plist && chmod 644 /tmp/prov.plist && launchctl bootstrap system /tmp/prov.plist"#
        .to_owned()
}

/// What the guest left on its disk. No `image` means `provision.sh` did not
/// reach its end, however cleanly the guest stopped.
#[derive(Debug, Default)]
pub struct Proof {
    pub image: Option<String>,
    pub log: String,
    /// The [`JOB_TOOLS`] on the disk.
    pub tools: Vec<String>,
}

/// Every guest and host action of a build.
pub trait BuildHost: Send + Sync + 'static {
    fn preflight(&self, kind: Kind) -> impl Future<Output = Result<(), String>> + Send;
    fn readings(&self) -> impl Future<Output = Readings> + Send;
    /// Apple's URL for the newest restore image this Mac supports.
    fn restore_image(&self) -> impl Future<Output = Result<String, String>> + Send;
    fn download(&self, url: &str, to: &Path, report: &Report<'_>) -> impl Future<Output = Result<(), String>> + Send;
    fn install(
        &self,
        ipsw: &Path,
        bundle: &Path,
        report: &Report<'_>,
    ) -> impl Future<Output = Result<(), String>> + Send;
    /// Boots with first-boot options until SSH answers, then shuts the guest down.
    fn first_boot(&self, bundle: &Path, password: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// Boots until SSH answers.
    fn boot(&self, bundle: &Path, password: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn guest(
        &self,
        password: &str,
        step: &Step,
        report: &Report<'_>,
    ) -> impl Future<Output = Result<(), String>> + Send;
    fn send_xcode(&self, password: &str, report: &Report<'_>) -> impl Future<Output = Result<(), String>> + Send;
    fn shutdown(&self, password: &str) -> impl Future<Output = Result<(), String>> + Send;
    /// Kills any VM still up.
    fn halt(&self) -> impl Future<Output = ()> + Send;
    /// Starts `provision.sh` and waits for the guest to stop.
    fn lockdown(&self, password: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn read_proof(&self, bundle: &Path) -> impl Future<Output = Result<Proof, String>> + Send;
    /// A clone must boot, reject a bad seed and power itself off.
    fn test_boot(&self, bundle: &Path) -> impl Future<Output = Result<(), String>> + Send;
    fn clone_bundle(&self, from: &Path, to: &Path) -> impl Future<Output = Result<(), String>> + Send;
    /// Writes this build of Nekko's `SCRIPTS` over the ones on `bundle`'s disk.
    fn write_scripts(&self, bundle: &Path) -> impl Future<Output = Result<(), String>> + Send;
    /// Boots `bundle` once to install [`JOB_TOOLS`], puts its own boot script back,
    /// and says which of them its disk then has.
    fn add_tools(&self, bundle: &Path) -> impl Future<Output = Result<Vec<String>, String>> + Send;
    fn swap(&self, bundle: &Path, default: &Path) -> impl Future<Output = Result<(), String>> + Send;
    fn enable_runner(&self, id: &str, priority: Priority) -> impl Future<Output = Result<(), String>> + Send;
}

/// Lets `default` be replaced by `bundle`. Safe to run again after a crash at
/// any point. Running job clones are unaffected: they share no file with it.
fn swap_bundle(bundle: &Path, default: &Path) -> std::io::Result<()> {
    let old = default.with_extension("old");
    if bundle.exists() {
        if default.exists() {
            remove_any_sync(&old)?;
            std::fs::rename(default, &old)?;
        }
        std::fs::rename(bundle, default)?;
    }
    remove_any_sync(&old)
}

fn remove_any_sync(path: &Path) -> std::io::Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path),
        Ok(_) => std::fs::remove_file(path),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Off the runtime's threads: a VM bundle holds gigabytes of extents.
async fn remove_any(path: &Path) -> Result<(), String> {
    let p = path.to_path_buf();
    let done = tokio::task::spawn_blocking(move || remove_any_sync(&p)).await;
    done.map_err(|e| e.to_string())?.map_err(|e| format!("Cannot delete {}: {e}", path.display()))
}

/// The restore image's file name in Apple's URL, or a fixed one for an odd URL (never kept then).
fn restore_name(url: &str) -> &str {
    let name = url.rsplit('/').next().unwrap_or_default();
    let plain = name.ends_with(".ipsw")
        && !name.starts_with('.')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    if plain { name } else { IPSW }
}

/// Keeps `ipsw` as `cache/name`, a hard link that outlives the build's copy, and drops older ones.
fn keep_restore_image(cache: &Path, name: &str, ipsw: &Path) -> std::io::Result<()> {
    clear_cache(cache)?;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(cache)?;
    std::fs::hard_link(ipsw, cache.join(name))
}

fn clear_cache(cache: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(cache) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// What the kept restore images take, in GB.
fn cache_gb(cache: &Path) -> f64 {
    let files = std::fs::read_dir(cache).into_iter().flatten().flatten();
    files.filter_map(|e| e.metadata().ok()).map(|m| m.len() as f64 / 1e9).sum()
}

/// The `/dev/diskNsM` of the volume with the Data role among `devices`, from
/// `diskutil apfs list -plist` as JSON.
fn data_volume(json: &[u8], devices: &[&str]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(json).ok()?;
    let volumes = v["Containers"].as_array()?.iter().filter_map(|c| c["Volumes"].as_array()).flatten();
    volumes
        .filter(|vol| vol["Roles"].as_array().is_some_and(|r| r.iter().any(|x| x == "Data")))
        .filter_map(|vol| vol["DeviceIdentifier"].as_str())
        .map(|id| format!("/dev/{id}"))
        .find(|dev| devices.contains(&dev.as_str()))
}

/// Rewrites `path` in its own inode: the guest file keeps its owner and mode,
/// which a host mount that ignores ownership could not set on a new file.
fn overwrite_in_place(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().write(true).truncate(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Clears the keep-awake wish and gives back the macOS place however the job ends, a cancel included.
struct Hold(Arc<AtomicBool>, Arc<BuildSlot>);

impl Drop for Hold {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
        self.1.want(false);
    }
}

pub struct ImageJob<H: BuildHost> {
    images: PathBuf,
    host: H,
    vault: Arc<dyn Vault>,
    /// Read by the supervisor to keep the Mac awake.
    building: Arc<AtomicBool>,
    /// The macOS place the supervisor gives up to this build.
    slot: Arc<BuildSlot>,
    publish: Box<dyn Fn(&ImageView) + Send + Sync>,
    view: Mutex<ImageView>,
    /// When the step with a bar began reporting, and where it stood then.
    clock: Mutex<Option<(Instant, f64)>>,
    task: Mutex<Option<JoinHandle<()>>>,
    /// How often a waiting job looks at the gates again.
    poll: Duration,
}

impl<H: BuildHost> ImageJob<H> {
    pub fn new(
        images: PathBuf,
        host: H,
        vault: Arc<dyn Vault>,
        building: Arc<AtomicBool>,
        slot: Arc<BuildSlot>,
        publish: Box<dyn Fn(&ImageView) + Send + Sync>,
    ) -> Self {
        let job = ImageJob {
            images,
            host,
            vault,
            building,
            slot,
            publish,
            view: Mutex::default(),
            clock: Mutex::default(),
            task: Mutex::default(),
            poll: Duration::from_secs(5),
        };
        if let Ok(mut v) = job.view.lock() {
            *v = job.at_rest();
        }
        job
    }

    fn dir(&self) -> PathBuf {
        self.images.join("default.new")
    }

    fn read_build(&self) -> Option<BuildFile> {
        let raw = std::fs::read(self.dir().join("build.json")).ok()?;
        serde_json::from_slice::<BuildFile>(&raw).ok().map(BuildFile::settled)
    }

    fn save(&self, b: &BuildFile) -> Result<(), String> {
        let raw = serde_json::to_vec(b).map_err(|e| e.to_string())?;
        write_atomic(&self.dir().join("build.json"), &raw).map_err(|e| format!("Cannot save the build's progress: {e}"))
    }

    /// The view with no job running: the image there is, and any build to resume.
    fn at_rest(&self) -> ImageView {
        let default = self.images.join("default");
        let info = std::fs::read(default.join("image.json")).ok().and_then(|r| serde_json::from_slice(&r).ok()).map(
            |mut i: ImageInfo| {
                i.missing_tools = missing_tools(&i);
                i
            },
        );
        let build = self.read_build();
        ImageView {
            state: if default.is_dir() { ImageState::Ready } else { ImageState::None },
            kind: build.as_ref().map(|b| b.kind),
            stage: build.as_ref().and_then(BuildFile::next),
            done_stages: build.as_ref().map(|b| b.done.clone()).unwrap_or_default(),
            info,
            can_resume: build.is_some(),
            ..Default::default()
        }
    }

    pub fn status(&self) -> ImageView {
        self.view.lock().map(|v| v.clone()).unwrap_or_default()
    }

    fn update(&self, f: impl FnOnce(&mut ImageView)) {
        let Ok(mut v) = self.view.lock() else { return };
        f(&mut v);
        (self.publish)(&v);
    }

    pub fn build(self: &Arc<Self>, req: BuildRequest) -> Result<ImageView, String> {
        self.begin(Some(BuildFile { kind: req.kind, runner_id: req.runner_id, priority: req.priority, done: vec![] }))
    }

    pub fn resume(self: &Arc<Self>) -> Result<ImageView, String> {
        self.begin(None)
    }

    fn begin(self: &Arc<Self>, fresh: Option<BuildFile>) -> Result<ImageView, String> {
        let mut task = self.task.lock().map_err(|_| "The image job is unavailable.")?;
        if task.as_ref().is_some_and(|t| !t.is_finished()) {
            return Err("This Mac is already being set up.".into());
        }
        let build = match fresh {
            Some(b) => {
                // A finished restore image from an earlier try stays, and saves the download.
                std::fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(self.dir())
                    .map_err(|e| format!("Cannot make the build folder: {e}"))?;
                self.save(&b)?;
                b
            }
            None => self.read_build().ok_or("There is no setup to resume.")?,
        };
        self.building.store(true, Ordering::SeqCst);
        let hold = Hold(self.building.clone(), self.slot.clone());
        self.update(|v| {
            *v = ImageView {
                state: ImageState::Building,
                kind: Some(build.kind),
                stage: build.next(),
                done_stages: build.done.clone(),
                info: v.info.clone(),
                ..Default::default()
            }
        });
        *task = Some(tokio::spawn(self.clone().run(build, hold)));
        Ok(self.status())
    }

    /// Stops any job and removes what it made. The image in use is not touched.
    pub async fn cancel(&self) -> ImageView {
        let task = self.task.lock().ok().and_then(|mut t| t.take());
        if let Some(t) = task {
            t.abort();
            let _ = t.await;
        }
        self.host.halt().await;
        if let Err(e) = remove_any(&self.dir()).await {
            eprintln!("runner image: {e}");
        }
        self.vault.delete(PASSWORD_ITEM);
        let rest = self.at_rest();
        self.update(|v| *v = rest);
        self.status()
    }

    async fn run(self: Arc<Self>, mut build: BuildFile, _hold: Hold) {
        match self.stages(&mut build).await {
            Ok(()) => {
                let rest = self.at_rest();
                self.update(|v| *v = rest);
            }
            Err((stage, raw)) => {
                self.host.halt().await;
                self.log(&raw);
                let r = self.host.readings().await;
                let error = if r.free_gb < r.floor_gb { no_room(r.free_gb) } else { raw };
                let log = self.log_tail();
                self.update(|v| {
                    *v = ImageView {
                        state: ImageState::Failed,
                        kind: Some(build.kind),
                        stage: Some(stage),
                        done_stages: build.done.clone(),
                        error: Some(error),
                        log,
                        info: v.info.clone(),
                        can_resume: true,
                        ..Default::default()
                    }
                });
            }
        }
    }

    async fn stages(&self, b: &mut BuildFile) -> Result<(), (Stage, String)> {
        *b = b.clone().settled();
        while let Some(stage) = b.next() {
            self.wait_for_host(stage).await;
            self.new_step();
            self.update(|v| {
                v.state = ImageState::Building;
                v.stage = Some(stage);
                v.done_stages = b.done.clone();
                v.detail = String::new();
                clear_progress(v);
            });
            let began = Instant::now();
            self.run_stage(stage, b).await.map_err(|e| (stage, e))?;
            eprintln!("runner image: {stage:?} took {} s", began.elapsed().as_secs());
            if stage == Stage::Finish {
                break;
            }
            b.done.push(stage);
            self.save(b).map_err(|e| (stage, e))?;
        }
        Ok(())
    }

    async fn wait_for_host(&self, stage: Stage) {
        // Held from the first VM stage to the end, so no runner VM takes the place between stages.
        if stage.boots_vm() {
            self.slot.want(true);
        }
        loop {
            let mut r = self.host.readings().await;
            r.runner_vms = self.slot.runner_vms();
            r.runner_vms_stale = !self.slot.settled();
            let Some(why) = waiting_reason(&r, stage) else {
                self.building.store(true, Ordering::SeqCst);
                return;
            };
            // Nothing runs while it waits, and a Mac unplugged mid-build must be free to sleep.
            self.building.store(false, Ordering::SeqCst);
            self.update(|v| {
                v.state = ImageState::Waiting;
                v.stage = Some(stage);
                v.detail = why;
            });
            tokio::time::sleep(self.poll).await;
        }
    }

    /// A new step: its bar, numbers and clock start again.
    fn detail(&self, text: &str) {
        self.log(text);
        self.new_step();
        self.update(|v| {
            v.detail = text.to_owned();
            clear_progress(v);
        });
    }

    fn new_step(&self) {
        if let Ok(mut clock) = self.clock.lock() {
            *clock = None;
        }
    }

    /// Seconds left at `now`, timed from this step's first report.
    fn time_left_at(&self, now: f64) -> Option<u64> {
        let mut clock = self.clock.lock().ok()?;
        let (since, from) = *clock.get_or_insert((Instant::now(), now));
        time_left(since.elapsed(), from, now)
    }

    fn log(&self, text: &str) {
        let file = std::fs::OpenOptions::new().create(true).append(true).open(self.dir().join("build.log"));
        if let Ok(mut f) = file {
            let _ = writeln!(f, "{text}");
        }
    }

    fn log_tail(&self) -> Option<String> {
        const TAIL: u64 = 4000;
        let mut f = File::open(self.dir().join("build.log")).ok()?;
        let len = f.metadata().ok()?.len();
        f.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
        let mut raw = Vec::new();
        f.read_to_end(&mut raw).ok()?;
        Some(String::from_utf8_lossy(&raw).into_owned())
    }

    fn password(&self) -> Result<String, String> {
        self.vault.get(PASSWORD_ITEM).ok_or_else(|| NO_PASSWORD.to_owned())
    }

    async fn run_stage(&self, stage: Stage, b: &BuildFile) -> Result<(), String> {
        let dir = self.dir();
        let (ipsw, bundle, checkpoint) = (dir.join(IPSW), dir.join("bundle"), dir.join("checkpoint"));
        let report = |p: Progress| {
            let eta = p.fraction().and_then(|f| self.time_left_at(f));
            self.update(|v| {
                match p {
                    Progress::Bytes(got, all) => v.bytes = Some((got, all)),
                    Progress::Fraction(f) => v.fraction = Some(f),
                }
                v.eta_secs = eta;
            })
        };
        match stage {
            Stage::Check => self.host.preflight(b.kind).await,
            Stage::Download => {
                if ipsw.is_file() {
                    return Ok(());
                }
                let url = self.host.restore_image().await?;
                // Apple names each restore image by version and build, so a kept one with the
                // newest one's name is that same image.
                let cache = self.images.join(CACHE);
                let name = restore_name(&url);
                if std::fs::hard_link(cache.join(name), &ipsw).is_ok() {
                    self.detail("Using the macOS image downloaded earlier");
                    return Ok(());
                }
                self.host.download(&url, &ipsw, &report).await?;
                if let Err(e) = keep_restore_image(&cache, name, &ipsw) {
                    self.log(&format!("Could not keep the macOS image for next time: {e}"));
                }
                Ok(())
            }
            Stage::Install => {
                // Quit after the restore image went: the checkpoint is already whole.
                if checkpoint.is_dir() && !ipsw.exists() {
                    return Ok(());
                }
                remove_any(&bundle).await?;
                remove_any(&checkpoint).await?;
                let password = new_password()?;
                self.vault.set(PASSWORD_ITEM, &password)?;
                self.detail("Installing macOS");
                self.host.install(&ipsw, &bundle, &report).await?;
                self.detail("First boot");
                self.host.first_boot(&bundle, &password).await?;
                std::fs::rename(&bundle, &checkpoint).map_err(|e| format!("Cannot save the checkpoint: {e}"))?;
                remove_any(&ipsw).await
            }
            Stage::Xcode => {
                let password = self.password()?;
                remove_any(&bundle).await?;
                self.host.clone_bundle(&checkpoint, &bundle).await?;
                self.detail("Starting the VM");
                self.host.boot(&bundle, &password).await?;
                self.add_tools(b.kind, &password, &report).await?;
                self.host.shutdown(&password).await
            }
            Stage::Lockdown => {
                let password = self.password()?;
                self.detail("Starting the VM");
                self.host.boot(&bundle, &password).await?;
                self.detail("Locking the VM down");
                if let Err(e) = self.host.lockdown(&password).await {
                    self.host.halt().await;
                    // The only clue to a hang, and a resume deletes this disk.
                    if let Ok(proof) = self.host.read_proof(&bundle).await {
                        self.log(&proof.log);
                    }
                    return Err(e);
                }
                let proof = self.host.read_proof(&bundle).await?;
                self.log(&proof.log);
                let image = proof.image.ok_or("The lockdown did not finish: the VM has no proof file.")?;
                serde_json::from_str::<ImageInfo>(&image).map_err(|e| format!("The proof file is not valid: {e}"))?;
                let image = with_tools(&image, &proof.tools)?;
                std::fs::write(dir.join("proof.json"), image).map_err(|e| format!("Cannot save the proof: {e}"))
            }
            Stage::Tools => {
                let default = self.images.join("default");
                if !default.is_dir() {
                    return Err(NO_IMAGE_TO_UPDATE.into());
                }
                let info = std::fs::read_to_string(default.join("image.json")).map_err(|_| NO_RECORD_TO_UPDATE)?;
                remove_any(&bundle).await?;
                self.detail("Copying the image");
                self.host.clone_bundle(&default, &bundle).await?;
                self.detail(TOOLS_LABEL);
                let found = self.host.add_tools(&bundle).await?;
                let lacking: Vec<&str> =
                    JOB_TOOLS.iter().map(|t| t.command).filter(|c| !found.iter().any(|f| f == c)).collect();
                if !lacking.is_empty() {
                    return Err(format!(
                        "Still missing after the install: {}. Show the log for why.",
                        lacking.join(", ")
                    ));
                }
                std::fs::write(dir.join("proof.json"), with_tools(&info, &found)?)
                    .map_err(|e| format!("Cannot save the proof: {e}"))
            }
            Stage::Scripts => {
                let default = self.images.join("default");
                if !default.is_dir() {
                    return Err(NO_IMAGE_TO_UPDATE.into());
                }
                remove_any(&bundle).await?;
                self.detail("Copying the image");
                self.host.clone_bundle(&default, &bundle).await?;
                self.detail("Writing the new scripts into the copy");
                self.host.write_scripts(&bundle).await?;
                // Only the scripts changed, so the image's own proof carries over.
                match std::fs::read(default.join("image.json")) {
                    Ok(info) => {
                        std::fs::write(dir.join("proof.json"), info).map_err(|e| format!("Cannot save the proof: {e}"))
                    }
                    Err(_) => Ok(()),
                }
            }
            Stage::Test => {
                self.detail("Booting a test clone");
                self.host.test_boot(&bundle).await
            }
            Stage::Finish => {
                let default = self.images.join("default");
                self.host.swap(&bundle, &default).await?;
                // Gone only if an earlier Finish got as far as deleting the build folder.
                if dir.join("proof.json").exists() {
                    std::fs::copy(dir.join("proof.json"), default.join("image.json"))
                        .map_err(|e| format!("Cannot save image.json: {e}"))?;
                }
                if let Some(id) = &b.runner_id {
                    self.host.enable_runner(id, b.priority).await?;
                }
                self.vault.delete(PASSWORD_ITEM);
                remove_any(&dir).await
            }
        }
    }

    async fn add_tools(&self, kind: Kind, password: &str, report: &Report<'_>) -> Result<(), String> {
        if kind == Kind::Xcode {
            self.detail("Copying Xcode");
            self.host.send_xcode(password, report).await?;
        }
        for step in xcode_steps(kind) {
            self.detail(step.label);
            self.host.guest(password, &step, report).await?;
        }
        Ok(())
    }
}

/// 24 random bytes in hex.
/// Copies `from` into `to` until `from` ends or `to` stops taking bytes. With `count`,
/// reports the bytes sent against its total at most every [`REPORT_EVERY`], held under
/// 99% because the total leaves out metadata: the caller reports the end.
async fn pump(mut from: impl AsyncRead + Unpin, mut to: impl AsyncWrite + Unpin, count: Option<(&Report<'_>, u64)>) {
    let (mut buf, mut sent, mut told) = (vec![0u8; 256 * 1024], 0u64, None::<Instant>);
    loop {
        let n = match from.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        if to.write_all(&buf[..n]).await.is_err() {
            break;
        }
        sent += n as u64;
        if let Some((report, total)) = count
            && told.is_none_or(|t| t.elapsed() >= REPORT_EVERY)
        {
            told = Some(Instant::now());
            report(Progress::Bytes(sent.min(total / 100 * 99), total));
        }
    }
    let _ = to.shutdown().await;
}

/// How a command in the guest ended, within its limit or not.
fn remote_verdict(
    done: Result<std::io::Result<std::process::ExitStatus>, tokio::time::error::Elapsed>,
    limit: Duration,
) -> Result<(), String> {
    match done {
        Err(_) => Err(format!("did not finish within {} min", limit.as_secs().div_ceil(60))),
        Ok(Ok(s)) if s.success() => Ok(()),
        Ok(Ok(s)) => Err(format!("failed ({s})")),
        Ok(Err(e)) => Err(format!("cannot wait for ssh: {e}")),
    }
}

/// A new step has no bar or numbers until it reports.
fn clear_progress(v: &mut ImageView) {
    v.bytes = None;
    v.fraction = None;
    v.eta_secs = None;
}

fn new_password() -> Result<String, String> {
    let mut raw = [0u8; 24];
    getrandom::fill(&mut raw).map_err(|e| format!("Cannot make a password: {e}"))?;
    Ok(raw.iter().map(|b| format!("{b:02x}")).collect())
}

/// `text` as one word for `/bin/sh`.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// The `*.app` behind `xcode-select -p`, with a symlink (as `xcodes` leaves)
/// resolved: `tar` would send the link and not the app. `None` if there is no Xcode.
fn real_app(developer_dir: &str) -> Option<PathBuf> {
    xcode_source(developer_dir)?.canonicalize().ok().filter(|a| a.is_dir())
}

/// `file` from whichever of a disk's mounted volumes holds it.
fn read_on(mounts: &Path, file: &str) -> Option<String> {
    let mut roots = std::fs::read_dir(mounts).into_iter().flatten().flatten().map(|e| e.path());
    let raw = roots.find_map(|root| std::fs::read(root.join(file)).ok())?;
    Some(String::from_utf8_lossy(&raw).into_owned())
}

/// `None` means the guest was still up at the limit. Stopping proves little alone: a guest also
/// powers off on a seed it could not read.
fn test_boot_verdict(stopped: Option<&Stopped>, log: &str) -> Result<(), String> {
    match stopped {
        Some(Stopped::Guest) if log.contains(RUNNER_RAN) => Ok(()),
        Some(Stopped::Guest) => Err("The test boot's log does not show the runner running.".into()),
        Some(other) => Err(format!("The test boot did not end cleanly: {other:?}")),
        None => Err(format!("The test boot did not power off within {} min.", TEST_BOOT_LIMIT.as_secs() / 60)),
    }
}

fn proof_on(mounts: &Path) -> Proof {
    Proof {
        image: read_on(mounts, PROOF_FILE),
        log: read_on(mounts, PROVISION_LOG).unwrap_or_default(),
        tools: tools_on(mounts),
    }
}

/// The VM this build has up, and its forwarded SSH port.
struct Up {
    handle: RunHandle,
    port: u16,
}

pub struct RealBuildHost {
    pub vm: Result<HelperVm, String>,
    pub images: PathBuf,
    /// The Mac as the supervisor last read it.
    pub mac: Arc<Mutex<Option<MacState>>>,
    pub runners: Weak<Runners>,
    up: Mutex<Option<Up>>,
}

impl RealBuildHost {
    pub fn new(
        vm: Result<HelperVm, String>,
        images: PathBuf,
        mac: Arc<Mutex<Option<MacState>>>,
        runners: Weak<Runners>,
    ) -> Self {
        RealBuildHost { vm, images, mac, runners, up: Mutex::default() }
    }

    fn dir(&self) -> PathBuf {
        self.images.join("default.new")
    }

    fn vm(&self) -> Result<&HelperVm, String> {
        self.vm.as_ref().map_err(Clone::clone)
    }

    fn mac(&self) -> Option<MacState> {
        self.mac.lock().ok().and_then(|m| m.clone())
    }

    /// At most 8 GB, and 2 cores left free.
    fn cpus(&self) -> u8 {
        self.mac().map_or(4, |m| m.cores.saturating_sub(2).max(4))
    }

    /// `nekko-vm`'s folder, which holds `runner-image/` (stage-daemon.mjs).
    fn helper_dir(&self) -> Result<PathBuf, String> {
        let dir = self.vm()?.helper.parent().map(Path::to_path_buf);
        dir.ok_or_else(|| "The nekko-vm helper has no folder.".to_owned())
    }

    fn log_file(&self) -> Result<File, String> {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir().join("build.log"))
            .map_err(|e| format!("Cannot open the build log: {e}"))
    }

    fn port(&self) -> Result<u16, String> {
        self.up.lock().ok().and_then(|u| u.as_ref().map(|u| u.port)).ok_or_else(|| "No VM is running.".to_owned())
    }

    /// `ssh` to the build admin. The password reaches it through `SSH_ASKPASS`
    /// and an environment variable set only on this child.
    fn ssh(&self, password: &str) -> Result<Command, String> {
        let port = self.port()?;
        let askpass = self.dir().join("askpass.sh");
        if !askpass.exists() {
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o700)
                .open(&askpass)
                .and_then(|mut f| f.write_all(b"#!/bin/sh\nprintf '%s\\n' \"$NEKKO_BUILD_PASSWORD\"\n"))
                .map_err(|e| format!("Cannot write the askpass script: {e}"))?;
        }
        let mut cmd = Command::new("/usr/bin/ssh");
        // -F: nothing from the owner's ssh config applies to a throwaway VM on loopback.
        cmd.args(["-F", "/dev/null", "-T", "-p", &port.to_string()])
            .args(["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null"])
            .args(["-o", "PubkeyAuthentication=no", "-o", "NumberOfPasswordPrompts=1"])
            .args(["-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=30", "-o", "LogLevel=ERROR"])
            .arg(format!("{GUEST_USER}@127.0.0.1"))
            .env("SSH_ASKPASS", askpass)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("NEKKO_BUILD_PASSWORD", password)
            .kill_on_drop(true);
        Ok(cmd)
    }

    /// `ssh` running `command` in the guest. Root goes through `sudo -S`, which reads
    /// the password from stdin, so it is never on a command line.
    fn remote_command(&self, password: &str, command: &str, root: bool) -> Result<Command, String> {
        let mut cmd = self.ssh(password)?;
        if root {
            cmd.arg(format!("sudo -S -p '' /bin/sh -c {}", quoted(command))).stdin(Stdio::piped());
        } else {
            cmd.arg(command).stdin(Stdio::null());
        }
        Ok(cmd)
    }

    async fn spawn_remote(mut cmd: Command, password: &str) -> Result<Child, String> {
        let mut child = cmd.spawn().map_err(|e| format!("Cannot run ssh: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(format!("{password}\n").as_bytes()).await;
        }
        Ok(child)
    }

    /// `command` in the guest within `limit`, its output going to `output` (the
    /// log file, or nowhere).
    async fn remote(
        &self,
        password: &str,
        command: &str,
        root: bool,
        limit: Duration,
        output: Option<File>,
    ) -> Result<(), String> {
        let mut cmd = self.remote_command(password, command, root)?;
        match output {
            Some(f) => {
                let err = f.try_clone().map_err(|e| e.to_string())?;
                cmd.stdout(f).stderr(err);
            }
            None => {
                cmd.stdout(Stdio::null()).stderr(Stdio::null());
            }
        }
        let mut child = Self::spawn_remote(cmd, password).await?;
        remote_verdict(timeout(limit, child.wait()).await, limit)
    }

    /// [`Self::remote`] for `xcodebuild -downloadPlatform`, whose output is read as it
    /// arrives for the bar and written to `log` sampled by [`DownloadLog`].
    async fn remote_download(
        &self,
        password: &str,
        command: &str,
        root: bool,
        limit: Duration,
        mut log: File,
        report: &Report<'_>,
    ) -> Result<(), String> {
        // Merged in the guest, so the updates reach the parser on whichever stream they use.
        let mut cmd = self.remote_command(password, &format!("{command} 2>&1"), root)?;
        cmd.stdout(Stdio::piped()).stderr(log.try_clone().map_err(|e| e.to_string())?);
        let mut child = Self::spawn_remote(cmd, password).await?;
        let mut out = child.stdout.take().ok_or("ssh has no output")?;
        let read = async {
            let (mut parse, mut buf) = (DownloadLog::default(), vec![0u8; 16 * 1024]);
            loop {
                let n = match out.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let (lines, bytes) = parse.feed(&buf[..n]);
                for line in lines {
                    let _ = writeln!(log, "{line}");
                }
                if let Some((got, all)) = bytes {
                    report(Progress::Bytes(got, all));
                }
            }
            for line in parse.finish() {
                let _ = writeln!(log, "{line}");
            }
            child.wait().await
        };
        remote_verdict(timeout(limit, read).await, limit)
    }

    /// `tar <args>` on this Mac into `command` in the guest. Xcode's symlinks only
    /// survive this way: `virtio-fs` dropped all 11,204 of them. With `count`, the
    /// bytes pass through here and are reported against its total.
    async fn send_tar(
        &self,
        password: &str,
        args: Vec<OsString>,
        command: &str,
        limit: Duration,
        count: Option<(&Report<'_>, u64)>,
    ) -> Result<(), String> {
        let log = self.log_file()?;
        let copy = |f: &File| f.try_clone().map_err(|e| e.to_string());
        let mut tar = Command::new("/usr/bin/tar")
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(copy(&log)?)
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Cannot run tar: {e}"))?;
        let from = tar.stdout.take().ok_or("tar has no output")?;
        let mut ssh = self
            .ssh(password)?
            .arg(command)
            .stdin(Stdio::piped())
            .stdout(copy(&log)?)
            .stderr(log)
            .spawn()
            .map_err(|e| format!("Cannot run ssh: {e}"))?;
        let to = ssh.stdin.take().ok_or("ssh has no input")?;
        // Dropping both ends when it stops stops the other side too.
        let pump = pump(from, to, count);
        match timeout(limit, async { tokio::join!(pump, tar.wait(), ssh.wait()) }).await {
            Err(_) => Err(format!("did not finish within {} min", limit.as_secs() / 60)),
            Ok(((), Ok(t), Ok(s))) if t.success() && s.success() => {
                if let Some((report, total)) = count {
                    report(Progress::Bytes(total, total));
                }
                Ok(())
            }
            Ok(((), t, s)) => Err(format!("failed (tar: {t:?}, ssh: {s:?})")),
        }
    }

    /// Boots `bundle` with a forward to its SSH, then waits for SSH to answer.
    async fn start_vm(&self, bundle: &Path, password: &str, first_boot: bool) -> Result<(), String> {
        let vm = self.vm()?;
        let listener =
            std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Cannot open the SSH port: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let mut boot = None;
        if first_boot {
            let file = self.dir().join("first-boot-password");
            std::fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(&file)
                .and_then(|mut f| f.write_all(password.as_bytes()))
                .map_err(|e| format!("Cannot write the first-boot password: {e}"))?;
            boot = Some((GUEST_USER.to_owned(), file));
        }
        let spec = BuildSpec {
            bundle: bundle.to_path_buf(),
            cpus: self.cpus(),
            memory_mb: MEMORY_MB,
            first_boot: boot,
            ssh_port_listener: listener,
        };
        let handle = vm.start_build(spec).await;
        // The helper deletes it, but a start that failed first never reached the helper.
        let _ = std::fs::remove_file(self.dir().join("first-boot-password"));
        let handle = handle?;
        if let Ok(mut up) = self.up.lock() {
            *up = Some(Up { handle, port });
        }
        let end = Instant::now() + SSH_UP_LIMIT;
        loop {
            if self.remote(password, "true", false, Duration::from_secs(20), None).await.is_ok() {
                return Ok(());
            }
            if Instant::now() > end {
                self.halt().await;
                return Err(format!("The VM did not answer within {} min.", SSH_UP_LIMIT.as_secs() / 60));
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }

    /// A helper built with an older SDK has no first boot. Better said here than
    /// after a 25 GB download.
    async fn check_helper(&self) -> Result<(), String> {
        let v = self.vm()?.call(&["capabilities".as_ref()], Duration::from_secs(10)).await;
        if v.is_ok_and(|v| v["firstBoot"] == true) { Ok(()) } else { Err(NO_FIRST_BOOT.into()) }
    }

    /// Mounts `bundle`'s disk read-only, in a folder of its own so nothing an
    /// earlier attempt left mounted can answer, and runs `read` on the folder.
    /// A disk that will not detach fails the call.
    async fn with_disk<T>(&self, bundle: &Path, read: impl FnOnce(&Path) -> T) -> Result<T, String> {
        self.detach_leftovers().await;
        let mounts = self.dir().join("mnt").join(new_password()?);
        std::fs::create_dir_all(&mounts).map_err(|e| format!("Cannot make the mount folder: {e}"))?;
        let mut attach = Command::new("/usr/bin/hdiutil");
        attach
            .args(["attach", "-readonly", "-nobrowse", "-noverify", "-noautofsck", "-mountrandom"])
            .arg(&mounts)
            .args(["-imagekey", "diskimage-class=CRawDiskImage"])
            .arg(bundle.join("disk.img"));
        let out = output_within(attach, minutes(2), "hdiutil").await?;
        if !out.status.success() {
            return Err(format!("Cannot open the VM's disk: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let device = text.split_whitespace().next().ok_or("hdiutil named no device")?;
        let found = read(&mounts);
        for flags in [&[][..], &["-force"][..]] {
            let mut detach = Command::new("/usr/bin/hdiutil");
            detach.arg("detach").args(flags).arg(device);
            if output_within(detach, minutes(1), "hdiutil").await.is_ok_and(|o| o.status.success()) {
                let _ = std::fs::remove_dir(&mounts);
                return Ok(found);
            }
        }
        Err(format!("Cannot close the VM's disk ({device})."))
    }

    /// Attaches `bundle`'s disk with nothing mounted, mounts only its Data volume
    /// read-write and runs `write` on it. Mounting the whole disk read-write breaks
    /// the system volume's seal, and a guest with a broken seal may not boot.
    async fn with_data_volume<T>(&self, bundle: &Path, write: impl FnOnce(&Path) -> T) -> Result<T, String> {
        self.detach_leftovers().await;
        let mut attach = Command::new("/usr/bin/hdiutil");
        attach
            .args(["attach", "-nomount", "-noverify", "-noautofsck", "-imagekey", "diskimage-class=CRawDiskImage"])
            .arg(bundle.join("disk.img"));
        let out = output_within(attach, minutes(2), "hdiutil").await?;
        if !out.status.success() {
            return Err(format!("Cannot open the VM's disk: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let devices: Vec<&str> = text.lines().filter_map(|l| l.split_whitespace().next()).collect();
        let device = devices.first().copied().ok_or("hdiutil named no device")?.to_owned();
        let found = self.mount_data(&devices, write).await;
        for flags in [&[][..], &["-force"][..]] {
            let mut detach = Command::new("/usr/bin/hdiutil");
            detach.arg("detach").args(flags).arg(&device);
            if output_within(detach, minutes(1), "hdiutil").await.is_ok_and(|o| o.status.success()) {
                return found;
            }
        }
        Err(format!("Cannot close the VM's disk ({device})."))
    }

    async fn mount_data<T>(&self, devices: &[&str], write: impl FnOnce(&Path) -> T) -> Result<T, String> {
        // As JSON: plutil reads diskutil's plist, so nekkod needs no plist parser.
        let mut list = Command::new("/bin/sh");
        list.args(["-c", "/usr/sbin/diskutil apfs list -plist | /usr/bin/plutil -convert json -o - -"]);
        let out = output_within(list, minutes(1), "diskutil").await?;
        let data = data_volume(&out.stdout, devices).ok_or("The VM's disk has no Data volume.")?;
        let at = self.dir().join("mnt").join(new_password()?);
        std::fs::create_dir_all(&at).map_err(|e| format!("Cannot make the mount folder: {e}"))?;
        let mut mount = Command::new("/usr/sbin/diskutil");
        mount.args(["mount", "-mountPoint"]).arg(&at).arg(&data);
        let out = output_within(mount, minutes(2), "diskutil").await?;
        if !out.status.success() {
            return Err(format!("Cannot mount the VM's Data volume: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        let done = write(&at);
        let mut unmount = Command::new("/usr/sbin/diskutil");
        unmount.arg("unmount").arg(&at);
        let unmounted = output_within(unmount, minutes(1), "diskutil").await.is_ok_and(|o| o.status.success());
        let _ = std::fs::remove_dir(&at);
        if unmounted { Ok(done) } else { Err("Cannot unmount the VM's Data volume.".into()) }
    }

    /// An attachment outlives nekkod, so a quit can strand one under `mnt/`,
    /// where it would block deleting the build folder.
    async fn detach_leftovers(&self) {
        let list = |p: PathBuf| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
        for mount in list(self.dir().join("mnt")).flat_map(list).collect::<Vec<_>>() {
            let mut detach = Command::new("/usr/bin/hdiutil");
            detach.args(["detach", "-force"]).arg(mount);
            let _ = output_within(detach, minutes(1), "hdiutil").await;
        }
    }

    async fn wait_stop(&self, limit: Duration) -> Result<Stopped, String> {
        let up = self.up.lock().ok().and_then(|mut u| u.take());
        let Some(mut up) = up else { return Err("No VM is running.".into()) };
        match timeout(limit, &mut up.handle.done).await {
            Ok(r) => r.map_err(|_| "The VM helper went away.".to_owned()),
            Err(_) => {
                up.handle.kill();
                let _ = timeout(Duration::from_secs(10), &mut up.handle.done).await;
                Err(format!("The guest did not stop within {} min.", limit.as_secs() / 60))
            }
        }
    }
}

impl RealBuildHost {
    /// Finds Xcode the way `preflight` does, so the sheet and the check agree.
    async fn plan(&self) -> ImagePlan {
        let dev = super::signals::output("/usr/bin/xcode-select", &["-p"], Duration::from_secs(5)).await;
        let xcode = match dev.as_deref().and_then(real_app) {
            Some(app) => {
                let plist = app.join("Contents/version.plist");
                let plist = plist.to_string_lossy();
                let read = ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", &*plist];
                let version = super::signals::output("/usr/bin/plutil", &read, Duration::from_secs(5)).await;
                // An unreadable version is still an Xcode to copy.
                Some(version.unwrap_or_default().trim().to_owned())
            }
            None => None,
        };
        let cached_macos = cache_gb(&self.images.join(CACHE)) > 0.0;
        ImagePlan { xcode, free_gb: self.mac().map(|m| m.free_disk_gb), needs_gb: NEEDS_GB, cached_macos }
    }
}

impl BuildHost for RealBuildHost {
    async fn preflight(&self, kind: Kind) -> Result<(), String> {
        self.vm()?;
        if matches!(kind, Kind::Refresh | Kind::Tools) {
            // A clone costs no space, and nothing here needs Xcode or a first boot. Tools
            // writes the scripts back after its boot, so it needs them too.
            if !self.images.join("default").is_dir() {
                return Err(NO_IMAGE_TO_UPDATE.into());
            }
            let src = self.helper_dir()?.join("runner-image");
            return match SCRIPTS.iter().all(|(file, _)| src.join(file).is_file()) {
                true => Ok(()),
                false => Err("The VM setup scripts are not installed.".into()),
            };
        }
        let version = super::signals::output("/usr/bin/sw_vers", &["-productVersion"], Duration::from_secs(5)).await;
        if version.as_deref().map_or(0, os_major) < 27 {
            return Err(UPDATE_MACOS.into());
        }
        if let Some(m) = self.mac() {
            // A kept restore image gives its space back before a build is refused for it.
            let cache = self.images.join(CACHE);
            if m.free_disk_gb + cache_gb(&cache) < NEEDS_GB {
                return Err(no_room(m.free_disk_gb));
            }
            if m.free_disk_gb < NEEDS_GB {
                clear_cache(&cache).map_err(|e| format!("Cannot free the kept macOS image: {e}"))?;
            }
            if m.security_update_overdue_days.is_some_and(|d| d > SECURITY_GRACE_DAYS) {
                return Err("Install this Mac's security update, then try again.".into());
            }
        }
        self.check_helper().await?;
        if !self.helper_dir()?.join("runner-image/provision.sh").is_file() {
            return Err("The VM setup scripts are not installed.".into());
        }
        if kind == Kind::Xcode {
            let dev = super::signals::output("/usr/bin/xcode-select", &["-p"], Duration::from_secs(5)).await;
            dev.as_deref().and_then(real_app).ok_or(NO_XCODE)?;
        }
        Ok(())
    }

    async fn readings(&self) -> Readings {
        // A count that fails is not a count of zero: other apps' macOS VMs could hold the places.
        let counted = match &self.vm {
            Ok(v) => v.count_macos_vms().await.ok(),
            Err(_) => None,
        };
        let (vms, vms_unknown) = (counted.unwrap_or(0), counted.is_none());
        let Some(m) = self.mac() else { return Readings { vms, vms_unknown, ..Default::default() } };
        let host = m.host.as_ref();
        Readings {
            vms,
            vms_unknown,
            // The job fills these in from the supervisor's count.
            runner_vms: 0,
            runner_vms_stale: false,
            memory_critical: host.is_some_and(|h| h.memory == Pressure::Critical),
            hot: host.is_some_and(|h| matches!(h.thermal, Thermal::Serious | Thermal::Critical)),
            free_gb: m.free_disk_gb,
            // shortcut: the default floor, not the runner's setting; read the record if anyone lowers it.
            floor_gb: f64::from(RunnerSettings::default().disk_floor_gb),
            on_battery: m.power.is_some_and(|p| p.on_battery),
        }
    }

    async fn restore_image(&self) -> Result<String, String> {
        let v = self.vm()?.call(&["restore-image".as_ref()], Duration::from_secs(60)).await?;
        match (v["url"].as_str(), v["error"].as_str()) {
            (Some(url), _) => Ok(url.to_owned()),
            (_, Some(e)) => Err(format!("Apple's restore image catalog: {e}")),
            _ => Err(format!("nekko-vm restore-image said: {v}")),
        }
    }

    async fn download(&self, url: &str, to: &Path, report: &Report<'_>) -> Result<(), String> {
        const ID: &str = "runner-restore-image";
        struct Dismiss(Downloads);
        impl Drop for Dismiss {
            fn drop(&mut self) {
                self.0.dismiss(ID);
            }
        }
        let (tx, mut rx) = tokio::sync::watch::channel(Value::Null);
        let queue = Downloads::new(
            Arc::new(HttpFetch(reqwest::Client::new())),
            Arc::new(nekko_js::now_ms_f64),
            move |mut jobs| drop(tx.send_replace(jobs.pop().unwrap_or(Value::Null))),
        );
        let _dismiss = Dismiss(queue.clone());
        queue.start(Request {
            id: ID.into(),
            kind: "runner-image".into(),
            label: "macOS restore image".into(),
            url: url.into(),
            dest: to.to_string_lossy().into_owned(),
            ..Default::default()
        });
        loop {
            match timeout(DOWNLOAD_STALL_LIMIT, rx.changed()).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => return Err("The download stopped.".into()),
                Err(_) => return Err("The download stalled. Try again to pick up where it left off.".into()),
            }
            let job = rx.borrow_and_update().clone();
            if let (Some(got), Some(all)) = (job["receivedBytes"].as_f64(), job["totalBytes"].as_f64()) {
                report(Progress::Bytes(got as u64, all as u64));
            }
            match job["state"].as_str() {
                Some("done") => return Ok(()),
                Some("failed" | "cancelled") => {
                    return Err(job["message"].as_str().unwrap_or("The download failed.").to_owned());
                }
                _ => {}
            }
        }
    }

    async fn install(&self, ipsw: &Path, bundle: &Path, report: &Report<'_>) -> Result<(), String> {
        // macOS installs inside a running VM, which takes a place like any other.
        let _live = Live::up(&self.vm()?.live);
        let mut child = Command::new(&self.vm()?.helper)
            .arg("install")
            .arg("--ipsw")
            .arg(ipsw)
            .arg("--bundle")
            .arg(bundle)
            .args(["--disk-gb", DISK_GB])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(self.log_file()?)
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Cannot run nekko-vm: {e}"))?;
        let out = child.stdout.take().ok_or("nekko-vm has no output")?;
        let mut lines = BufReader::new(out).lines();
        let last = timeout(INSTALL_LIMIT, async {
            let mut last = Value::Null;
            while let Ok(Some(line)) = lines.next_line().await {
                let v: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                match v["progress"].as_f64() {
                    Some(f) => report(Progress::Fraction(f)),
                    None => last = v,
                }
            }
            last
        })
        .await
        .map_err(|_| format!("Installing macOS did not finish within {} min.", INSTALL_LIMIT.as_secs() / 60))?;
        match last["error"].as_str() {
            _ if last["ok"] == true => Ok(()),
            Some(e) => Err(format!("Installing macOS failed: {e}")),
            None => Err("Installing macOS stopped with no result.".into()),
        }
    }

    async fn first_boot(&self, bundle: &Path, password: &str) -> Result<(), String> {
        self.start_vm(bundle, password, true).await?;
        self.shutdown(password).await
    }

    async fn boot(&self, bundle: &Path, password: &str) -> Result<(), String> {
        self.start_vm(bundle, password, false).await
    }

    async fn guest(&self, password: &str, step: &Step, report: &Report<'_>) -> Result<(), String> {
        let log = self.log_file()?;
        let done = if step.progress {
            self.remote_download(password, &step.command, step.root, step.limit, log, report).await
        } else {
            self.remote(password, &step.command, step.root, step.limit, Some(log)).await
        };
        done.map_err(|e| format!("{}: {e}", step.label))
    }

    async fn send_xcode(&self, password: &str, report: &Report<'_>) -> Result<(), String> {
        let dev = super::signals::output("/usr/bin/xcode-select", &["-p"], Duration::from_secs(5)).await;
        let app = dev.as_deref().and_then(real_app).ok_or(NO_XCODE)?;
        let (Some(parent), Some(name)) = (app.parent(), app.file_name()) else { return Err(NO_XCODE.into()) };
        let mut args: Vec<OsString> = vec!["-C".into(), parent.into(), "--mac-metadata".into()];
        if let Some(rename) = super::vm::tar_rename_arg(&app) {
            args.extend(["-s".into(), rename.into()]);
        }
        args.extend(["-cf".into(), "-".into(), name.into()]);
        let walk = app.clone();
        let total = tokio::task::spawn_blocking(move || tar_size(&walk)).await.unwrap_or(0);
        let count = (total > 0).then_some((report, total));
        let sent = self.send_tar(password, args, "tar -C /Applications -xpf -", XCODE_COPY_LIMIT, count).await;
        sent.map_err(|e| format!("Copying Xcode: {e}"))
    }

    async fn shutdown(&self, password: &str) -> Result<(), String> {
        // ssh may fail as the guest goes down; what counts is that it stops.
        let _ = self.remote(password, "shutdown -h now", true, Duration::from_secs(30), Some(self.log_file()?)).await;
        match self.wait_stop(SHUTDOWN_LIMIT).await? {
            Stopped::Guest => Ok(()),
            other => Err(format!("The guest did not shut down cleanly: {other:?}")),
        }
    }

    async fn halt(&self) {
        let up = self.up.lock().ok().and_then(|mut u| u.take());
        if let Some(mut up) = up {
            up.handle.kill();
            let _ = timeout(Duration::from_secs(10), &mut up.handle.done).await;
        }
        self.detach_leftovers().await;
    }

    async fn lockdown(&self, password: &str) -> Result<(), String> {
        let args = vec!["-C".into(), self.helper_dir()?.into(), "-cf".into(), "-".into(), "runner-image".into()];
        let upload = "rm -rf /tmp/runner-image && tar -C /tmp -xf -";
        self.send_tar(password, args, upload, minutes(1), None)
            .await
            .map_err(|e| format!("Uploading the scripts: {e}"))?;
        self.remote(password, &lockdown_command(), true, minutes(1), Some(self.log_file()?))
            .await
            .map_err(|e| format!("Starting the lockdown: {e}"))?;
        match self.wait_stop(LOCKDOWN_LIMIT).await? {
            Stopped::Guest => Ok(()),
            other => Err(format!("The guest stopped during the lockdown: {other:?}")),
        }
    }

    async fn read_proof(&self, bundle: &Path) -> Result<Proof, String> {
        self.with_disk(bundle, proof_on).await
    }

    async fn test_boot(&self, bundle: &Path) -> Result<(), String> {
        let vm = self.vm()?;
        let (clone, seed) = (self.dir().join("test"), self.dir().join("seed.iso"));
        remove_any(&clone).await?;
        remove_any(&seed).await?;
        vm.clone_bundle(bundle, &clone).await?;
        // The documented check: the runner rejects this and the guest powers off.
        vm.write_seed(&seed, GITHUB_SEED, "not-a-config").await?;
        // The helper creates the console file anew, and the add-tools boot left one at this same path.
        let _ = std::fs::remove_file(clone.with_file_name(CONSOLE_LOG));
        let spec =
            RunSpec { bundle: clone.clone(), cpus: self.cpus(), memory_mb: MEMORY_MB, seed: seed.clone(), stats: None };
        let mut handle = vm.start(spec).await?;
        let stopped = timeout(TEST_BOOT_LIMIT, &mut handle.done).await;
        if stopped.is_err() {
            handle.kill();
            let _ = timeout(Duration::from_secs(10), &mut handle.done).await;
        }
        let stopped = stopped.ok().map(|r| r.unwrap_or_else(|_| Stopped::Error("the VM helper went away".into())));
        let log = self.with_disk(&clone, |m| read_on(m, BOOT_LOG)).await.unwrap_or_else(Some).unwrap_or_default();
        let verdict = test_boot_verdict(stopped.as_ref(), &log);
        if verdict.is_err()
            && let Ok(mut file) = self.log_file()
        {
            let _ = writeln!(file, "{log}");
        }
        remove_any(&clone).await?;
        remove_any(&seed).await?;
        verdict
    }

    async fn clone_bundle(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.vm()?.clone_bundle(from, to).await
    }

    async fn write_scripts(&self, bundle: &Path) -> Result<(), String> {
        let src = self.helper_dir()?.join("runner-image");
        let mut new = Vec::new();
        for (file, at) in SCRIPTS {
            let bytes = std::fs::read(src.join(file)).map_err(|e| format!("Cannot read {file}: {e}"))?;
            new.push((bytes, at));
        }
        self.with_data_volume(bundle, |root| {
            // Only replaced, never created: an image without them is older than this and needs a rebuild.
            if !SCRIPTS.iter().all(|(_, at)| root.join(at).is_file()) {
                return Err("This image has no Nekko scripts to update. Rebuild it instead.".to_owned());
            }
            for (bytes, at) in &new {
                overwrite_in_place(&root.join(at), bytes).map_err(|e| format!("Cannot write {at}: {e}"))?;
            }
            Ok(())
        })
        .await?
    }

    async fn add_tools(&self, bundle: &Path) -> Result<Vec<String>, String> {
        let vm = self.vm()?;
        // Over the boot script, in place, as write_scripts does: a new LaunchDaemon written
        // from the host would not be root's, and launchd would refuse it.
        let (script, at) = (tools_script(), SCRIPTS[0].1);
        self.with_data_volume(bundle, |root| {
            if !root.join(at).is_file() {
                return Err("This image has no Nekko scripts. Rebuild it instead.".to_owned());
            }
            overwrite_in_place(&root.join(at), script.as_bytes()).map_err(|e| format!("Cannot write {at}: {e}"))
        })
        .await??;
        // The VM takes a seed; the script ignores it.
        let seed = self.dir().join("seed.iso");
        remove_any(&seed).await?;
        vm.write_seed(&seed, GITHUB_SEED, "not-a-config").await?;
        let spec = RunSpec {
            bundle: bundle.to_path_buf(),
            cpus: self.cpus(),
            memory_mb: MEMORY_MB,
            seed: seed.clone(),
            stats: None,
        };
        // A retried Tools stage finds the last attempt's console file, which the helper will not reopen.
        let _ = std::fs::remove_file(bundle.with_file_name(CONSOLE_LOG));
        let mut handle = vm.start(spec).await?;
        let stopped = timeout(ADD_TOOLS_LIMIT, &mut handle.done).await;
        if stopped.is_err() {
            handle.kill();
            let _ = timeout(Duration::from_secs(10), &mut handle.done).await;
        }
        remove_any(&seed).await?;
        // However the boot went, no copy of this disk may run the installer again.
        self.write_scripts(bundle).await?;
        let (tools, log) = self.with_disk(bundle, |m| (tools_on(m), read_on(m, TOOLS_LOG).unwrap_or_default())).await?;
        if let Ok(mut file) = self.log_file() {
            let _ = writeln!(file, "{log}");
        }
        match stopped {
            Ok(_) => Ok(tools),
            Err(_) => {
                Err(format!("Installing the tools did not finish within {} min.", ADD_TOOLS_LIMIT.as_secs() / 60))
            }
        }
    }

    async fn swap(&self, bundle: &Path, default: &Path) -> Result<(), String> {
        let (b, d) = (bundle.to_path_buf(), default.to_path_buf());
        let done = tokio::task::spawn_blocking(move || swap_bundle(&b, &d)).await;
        done.map_err(|e| e.to_string())?.map_err(|e| format!("Cannot swap the image in: {e}"))
    }

    async fn enable_runner(&self, id: &str, priority: Priority) -> Result<(), String> {
        let runners = self.runners.upgrade().ok_or("The runners are gone.")?;
        runners.enable_after_build(id, priority).await
    }
}

impl Runners {
    pub async fn image_route(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        let job = self.image.get().ok_or("Setting up this Mac is not available here.")?;
        let view = match channel {
            "runner:imagePlan" => return Ok(json!(job.host.plan().await)),
            "runner:imageStatus" => job.status(),
            "runner:imageBuild" => {
                let req = args.first().cloned().unwrap_or(Value::Null);
                job.build(serde_json::from_value(req).map_err(|e| format!("That setup request is not valid: {e}"))?)?
            }
            "runner:imageResume" => job.resume()?,
            "runner:imageCancel" => job.cancel().await,
            _ => return Err(format!("unknown channel {channel}")),
        };
        Ok(json!(view))
    }
}

#[cfg(test)]
#[path = "image_tests.rs"]
mod tests;
