//! Booted iOS simulators and Android emulators (`simulators:state`), what each
//! one costs in CPU, and the actions on one (shut down, open, a screenshot).
//!
//! A booted simulator is re-parented to CoreSimulatorService, so nothing ties
//! it back to the command that booted it; this reads it from the process
//! table instead. Each iOS device runs one `launchd_sim` whose argument holds
//! the device's folder (`.../CoreSimulator/Devices/<UDID>/data/...`); the
//! device's CPU is the sum over that process and everything under it. An
//! Android emulator is one `qemu-system-*` process carrying `-avd <name>`.
//!
//! One `ps` per sample (about 0.1 s for 2,500 processes). `simctl list` runs
//! only when an unknown device shows up, or once a minute while any is
//! booted, for the device's name and OS. Every probe is best-effort.

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// One process as `ps -Ao pid=,ppid=,%cpu=,etime=,command=` prints it.
#[derive(Debug, Clone, PartialEq)]
pub struct PsRow {
    pub pid: u32,
    pub ppid: u32,
    pub cpu: f64,
    pub elapsed_secs: u64,
    pub command: String,
}

/// What a device is called and runs, from `simctl list devices -j`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct IosMeta {
    pub name: String,
    /// "iPhone 18 Pro", from the device type identifier.
    pub model: Option<String>,
    /// "iOS 27.0", from the runtime identifier.
    pub os: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Ios,
    Android,
}

/// A booted device.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// The UDID on iOS, the AVD name on Android.
    pub id: String,
    pub kind: Kind,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os: Option<String>,
    /// Percent of one core, summed over the device's processes (can pass 100).
    pub cpu_pct: f64,
    /// Seconds since it booted.
    pub up_secs: u64,
    pub processes: u32,
    /// Android: `emulator-<port>`, for adb.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    /// The root process (launchd_sim or qemu).
    #[serde(skip)]
    pub pid: u32,
}

/// `[[dd-]hh:]mm:ss` in seconds.
pub fn parse_etime(s: &str) -> Option<u64> {
    let (days, rest) = match s.split_once('-') {
        Some((d, r)) => (d.parse::<u64>().ok()?, r),
        None => (0, s),
    };
    let parts: Vec<u64> = rest.split(':').map(|p| p.parse::<u64>().ok()).collect::<Option<_>>()?;
    let (h, m, sec) = match parts.as_slice() {
        [m, s] => (0, *m, *s),
        [h, m, s] => (*h, *m, *s),
        _ => return None,
    };
    Some(days * 86_400 + h * 3_600 + m * 60 + sec)
}

pub fn parse_ps(text: &str) -> Vec<PsRow> {
    text.lines()
        .filter_map(|line| {
            let mut it = line.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let ppid = it.next()?.parse().ok()?;
            let cpu = it.next()?.replace(',', ".").parse().ok()?;
            let elapsed_secs = parse_etime(it.next()?)?;
            let command = it.collect::<Vec<_>>().join(" ");
            (!command.is_empty()).then_some(PsRow { pid, ppid, cpu, elapsed_secs, command })
        })
        .collect()
}

fn is_udid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// The device a `launchd_sim` serves, from its bootstrap path.
fn launchd_sim_udid(command: &str) -> Option<String> {
    let first = command.split_whitespace().next()?;
    if !first.ends_with("launchd_sim") {
        return None;
    }
    let (_, after) = command.split_once("/Devices/")?;
    let udid = after.get(..36)?;
    is_udid(udid).then(|| udid.to_ascii_uppercase())
}

fn flag_value<'a>(command: &'a str, flag: &str) -> Option<&'a str> {
    let mut it = command.split_whitespace();
    while let Some(word) = it.next() {
        if word == flag {
            return it.next();
        }
    }
    None
}

/// The AVD and console port of an emulator's qemu process.
fn qemu_avd(command: &str) -> Option<(String, Option<u16>)> {
    let exe = command.split_whitespace().next()?;
    let base = exe.rsplit(['/', '\\']).next().unwrap_or(exe);
    if !base.starts_with("qemu-system-") {
        return None;
    }
    let avd = flag_value(command, "-avd").or_else(|| flag_value(command, "@"))?;
    let port = flag_value(command, "-port").and_then(|p| p.parse().ok());
    Some((avd.to_string(), port))
}

/// Each pid's children.
fn children(rows: &[PsRow]) -> HashMap<u32, Vec<usize>> {
    let mut kids: HashMap<u32, Vec<usize>> = HashMap::new();
    for (i, r) in rows.iter().enumerate() {
        kids.entry(r.ppid).or_default().push(i);
    }
    kids
}

/// CPU and process count of `root` and everything under it.
fn tree(rows: &[PsRow], kids: &HashMap<u32, Vec<usize>>, root: usize) -> (f64, u32) {
    let (mut cpu, mut n) = (0.0, 0);
    let mut seen = HashSet::new();
    let mut stack = vec![root];
    while let Some(i) = stack.pop() {
        if !seen.insert(rows[i].pid) {
            continue;
        }
        cpu += rows[i].cpu;
        n += 1;
        if let Some(k) = kids.get(&rows[i].pid) {
            stack.extend(k);
        }
    }
    (cpu, n)
}

/// The booted devices in a process table, iOS named from `meta` (the UDID
/// until it is known). Busiest first.
pub fn devices_from(rows: &[PsRow], meta: &HashMap<String, IosMeta>) -> Vec<Device> {
    let kids = children(rows);
    let mut out = Vec::new();
    for (i, r) in rows.iter().enumerate() {
        if let Some(udid) = launchd_sim_udid(&r.command) {
            let (cpu, processes) = tree(rows, &kids, i);
            let m = meta.get(&udid).cloned().unwrap_or_default();
            out.push(Device {
                name: if m.name.is_empty() { udid.clone() } else { m.name },
                id: udid,
                kind: Kind::Ios,
                model: m.model,
                os: m.os,
                cpu_pct: round1(cpu),
                up_secs: r.elapsed_secs,
                processes,
                serial: None,
                pid: r.pid,
            });
        } else if let Some((avd, port)) = qemu_avd(&r.command) {
            let (cpu, processes) = tree(rows, &kids, i);
            out.push(Device {
                id: avd.clone(),
                kind: Kind::Android,
                name: avd.replace('_', " "),
                model: None,
                os: Some("Android".into()),
                cpu_pct: round1(cpu),
                up_secs: r.elapsed_secs,
                processes,
                serial: Some(format!("emulator-{}", port.unwrap_or(5554))),
                pid: r.pid,
            });
        }
    }
    out.sort_by(|a, b| b.cpu_pct.total_cmp(&a.cpu_pct).then(a.name.cmp(&b.name)));
    out
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// `com.apple.CoreSimulator.SimRuntime.iOS-27-0` → `iOS 27.0`.
fn runtime_label(id: &str) -> Option<String> {
    let tail = id.rsplit('.').next()?;
    let (os, version) = tail.split_once('-')?;
    Some(format!("{os} {}", version.replace('-', ".")))
}

/// `com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro` → `iPhone 18 Pro`.
fn model_label(id: &str) -> Option<String> {
    let tail = id.rsplit('.').next()?;
    (!tail.is_empty()).then(|| tail.replace('-', " "))
}

/// UDID → name, model and OS from `simctl list devices -j`.
pub fn parse_simctl(json: &str) -> HashMap<String, IosMeta> {
    let mut out = HashMap::new();
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return out };
    let Some(runtimes) = v.get("devices").and_then(|d| d.as_object()) else { return out };
    for (runtime, list) in runtimes {
        for d in list.as_array().into_iter().flatten() {
            let Some(udid) = d.get("udid").and_then(|u| u.as_str()) else { continue };
            out.insert(
                udid.to_ascii_uppercase(),
                IosMeta {
                    name: d.get("name").and_then(|n| n.as_str()).unwrap_or_default().to_string(),
                    model: d.get("deviceTypeIdentifier").and_then(|t| t.as_str()).and_then(model_label),
                    os: runtime_label(runtime),
                },
            );
        }
    }
    out
}

/// Run a command hidden, with its stdout bytes on success.
async fn run(cmd: &Path, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    let mut command = tokio::process::Command::new(cmd);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command.spawn().ok()?;
    let out = tokio::time::timeout(timeout, child.wait_with_output()).await.ok()?.ok()?;
    out.status.success().then_some(out.stdout)
}

/// The process table, or nothing where `ps` does not exist (Windows: no
/// iOS simulators, and the Android emulator there is left to a later change).
pub async fn process_table() -> Vec<PsRow> {
    if cfg!(windows) {
        return Vec::new();
    }
    let out = run(Path::new("ps"), &["-Ao", "pid=,ppid=,%cpu=,etime=,command="], Duration::from_secs(5)).await;
    out.map(|b| parse_ps(&String::from_utf8_lossy(&b))).unwrap_or_default()
}

/// Every iOS device's name and OS, or nothing without Xcode.
pub async fn ios_meta() -> HashMap<String, IosMeta> {
    if !cfg!(target_os = "macos") {
        return HashMap::new();
    }
    let out = run(Path::new("xcrun"), &["simctl", "list", "devices", "-j"], Duration::from_secs(10)).await;
    out.map(|b| parse_simctl(&String::from_utf8_lossy(&b))).unwrap_or_default()
}

/// adb from the Android SDK, else the one on PATH.
fn adb() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let candidates = [
        std::env::var_os("ANDROID_HOME").map(PathBuf::from),
        std::env::var_os("ANDROID_SDK_ROOT").map(PathBuf::from),
        home.as_ref().map(|h| h.join("Library/Android/sdk")),
        home.as_ref().map(|h| h.join("Android/Sdk")),
    ];
    for sdk in candidates.into_iter().flatten() {
        let adb = sdk.join("platform-tools").join(if cfg!(windows) { "adb.exe" } else { "adb" });
        if adb.is_file() {
            return adb;
        }
    }
    PathBuf::from("adb")
}

/// Shut a device down. iOS through simctl; Android asks the emulator to
/// quit and, failing that, ends its process.
pub async fn shutdown(device: &Device) -> Result<(), String> {
    match device.kind {
        Kind::Ios => run(Path::new("xcrun"), &["simctl", "shutdown", &device.id], Duration::from_secs(60))
            .await
            .map(|_| ())
            .ok_or_else(|| format!("Could not shut down {}", device.name)),
        Kind::Android => {
            let serial = device.serial.clone().unwrap_or_default();
            if run(&adb(), &["-s", &serial, "emu", "kill"], Duration::from_secs(15)).await.is_some() {
                return Ok(());
            }
            #[cfg(unix)]
            {
                // SAFETY: kill(2) with a pid we read from the process table.
                if unsafe { libc::kill(device.pid as i32, libc::SIGTERM) } == 0 {
                    return Ok(());
                }
            }
            Err(format!("Could not shut down {}", device.name))
        }
    }
}

/// Boot an iOS device again (the Undo after a shutdown).
pub async fn boot(udid: &str) -> Result<(), String> {
    if !is_udid(udid) {
        return Err("Not a simulator".into());
    }
    run(Path::new("xcrun"), &["simctl", "boot", udid], Duration::from_secs(120))
        .await
        .map(|_| ())
        .ok_or_else(|| "Could not start the simulator again".into())
}

/// Devices Nekko makes to lend to chats are named with this.
pub const POOL: &str = "Nekko-Pool-";

/// The device a chat is about to be lent, before it is booted.
#[derive(Debug, Clone, PartialEq)]
pub struct Loan {
    /// The UDID on iOS, the AVD name on Android.
    pub id: String,
    pub kind: Kind,
    /// "iPhone 18 Pro".
    pub model: String,
    /// "iOS 27.2".
    pub os: String,
    /// The adb serial (Android).
    pub serial: Option<String>,
}

/// Which kinds of device this computer can lend: iOS with Xcode, Android with
/// the SDK's emulator and at least one virtual device.
pub async fn lendable() -> Vec<Kind> {
    let mut out = Vec::new();
    if cfg!(target_os = "macos") && developer_dir().await.is_some_and(|d| d.join("usr/bin/simctl").is_file()) {
        out.push(Kind::Ios);
    }
    if !avds().await.is_empty() {
        out.push(Kind::Android);
    }
    out
}

/// What to boot for a chat that asked for `model`: an unused device Nekko made
/// (its UDID), or the name, type and runtime of one to make. The newest iOS;
/// with no model, the first one Xcode lists for it.
#[derive(Debug, PartialEq)]
enum IosPick {
    Have(Loan),
    Make { name: String, device_type: String, runtime: String, model: String, os: String },
}

fn pick_ios(list: &serde_json::Value, model: Option<&str>, taken: &HashSet<String>) -> Result<IosPick, String> {
    let text = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    let version =
        |v: &serde_json::Value| text(v, "version").split('.').map(|n| n.parse().unwrap_or(0)).collect::<Vec<u32>>();
    let runtime = list["runtimes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| text(r, "platform") == "iOS" && r["isAvailable"] == true)
        .max_by_key(|r| version(r))
        .ok_or("Xcode has no iOS simulator runtime installed (Xcode > Settings > Components).")?;
    let types = runtime["supportedDeviceTypes"].as_array().cloned().unwrap_or_default();
    let wanted = model.map(str::trim).filter(|m| !m.is_empty());
    let kind = match wanted {
        None => types.first(),
        // The whole name, else the first that starts with it ("iPad Pro").
        Some(m) => types.iter().find(|t| text(t, "name").eq_ignore_ascii_case(m)).or_else(|| {
            types.iter().find(|t| text(t, "name").to_ascii_lowercase().starts_with(&m.to_ascii_lowercase()))
        }),
    }
    .ok_or_else(|| {
        let names: Vec<String> = types.iter().take(12).map(|t| text(t, "name")).collect();
        format!("No simulator model called {}. Some that exist: {}.", wanted.unwrap_or("that"), names.join(", "))
    })?;
    let (runtime_id, device_type, model) = (text(runtime, "identifier"), text(kind, "identifier"), text(kind, "name"));
    let os = format!("iOS {}", text(runtime, "version"));
    let base = format!("{POOL}{}-", device_type.rsplit('.').next().unwrap_or("iPhone"));
    let mine: Vec<&serde_json::Value> = list["devices"][&runtime_id]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| text(d, "deviceTypeIdentifier") == device_type && text(d, "name").starts_with(&base))
        .collect();
    let free = mine.iter().find(|d| {
        d["isAvailable"] == true && text(d, "state") == "Shutdown" && !taken.contains(&text(d, "udid").to_uppercase())
    });
    if let Some(d) = free {
        let id = text(d, "udid").to_uppercase();
        return Ok(IosPick::Have(Loan { id, kind: Kind::Ios, model, os, serial: None }));
    }
    let n = (1..).find(|n| !mine.iter().any(|d| text(d, "name") == format!("{base}{n}"))).unwrap_or(1);
    Ok(IosPick::Make { name: format!("{base}{n}"), device_type, runtime: runtime_id, model, os })
}

/// An iOS simulator Nekko made that is not in `taken`, made now when there is none.
pub async fn loan_ios(model: Option<&str>, taken: &HashSet<String>) -> Result<Loan, String> {
    let out = run(Path::new("xcrun"), &["simctl", "list", "-j"], Duration::from_secs(20)).await;
    let list = out.and_then(|b| serde_json::from_slice(&b).ok()).ok_or("Could not read this Mac's simulators.")?;
    match pick_ios(&list, model, taken)? {
        IosPick::Have(loan) => Ok(loan),
        IosPick::Make { name, device_type, runtime, model, os } => {
            let args = ["simctl", "create", &name, &device_type, &runtime];
            let out = run(Path::new("xcrun"), &args, Duration::from_secs(30)).await;
            let id = out.map(|b| String::from_utf8_lossy(&b).trim().to_uppercase()).filter(|id| is_udid(id));
            let id = id.ok_or_else(|| format!("Could not make a {model} simulator."))?;
            Ok(Loan { id, kind: Kind::Ios, model, os, serial: None })
        }
    }
}

/// The SDK's emulator, beside its `platform-tools`.
/// `path` with the Android SDK's `adb` and `emulator` folders last, or `None`
/// when there is no SDK or it has them. The SDK installs neither on PATH, and
/// an agent told "adb: command not found" believes Android is not here (#6018).
pub fn path_with_android(path: &std::ffi::OsStr) -> Option<std::ffi::OsString> {
    path_with_sdk(path, adb().parent()?.parent()?)
}

fn path_with_sdk(path: &std::ffi::OsStr, sdk: &Path) -> Option<std::ffi::OsString> {
    let mut dirs: Vec<PathBuf> = std::env::split_paths(path).collect();
    let had = dirs.len();
    for name in ["platform-tools", "emulator"] {
        let dir = sdk.join(name);
        if dir.is_dir() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    (dirs.len() > had).then(|| std::env::join_paths(dirs).ok()).flatten()
}

fn emulator() -> Option<PathBuf> {
    let path = adb().parent()?.parent()?.join("emulator/emulator");
    path.is_file().then_some(path)
}

/// This computer's Android virtual devices (none on Windows, where a running one is not seen yet).
async fn avds() -> Vec<String> {
    let Some(emulator) = emulator().filter(|_| !cfg!(windows)) else { return Vec::new() };
    let out = run(&emulator, &["-list-avds"], Duration::from_secs(10)).await.unwrap_or_default();
    // The emulator can print a notice first ("INFO    | Storing crashdata in: ...").
    let name = |l: &str| !l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    String::from_utf8_lossy(&out).lines().map(str::trim).filter(|l| name(l)).map(str::to_string).collect()
}

/// An Android virtual device that is not in `taken`, and a free port for it.
pub async fn loan_android(model: Option<&str>, taken: &HashSet<String>) -> Result<Loan, String> {
    let all = avds().await;
    let want = model.map(|m| m.trim().to_ascii_lowercase().replace(' ', "_")).filter(|m| !m.is_empty());
    let fits = |a: &&String| want.as_ref().is_none_or(|w| a.to_ascii_lowercase().contains(w));
    if !all.iter().any(|a| fits(&a)) {
        return Err(format!("No Android virtual device fits. This computer has: {}.", all.join(", ")));
    }
    let avd = all.iter().filter(fits).find(|a| !taken.contains(*a));
    let avd = avd.ok_or("Every Android virtual device that fits is running already.")?;
    let port = (5556..5680)
        .step_by(2)
        .find(|p| [*p, p + 1].iter().all(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok()))
        .ok_or("No free port for another emulator.")?;
    Ok(Loan {
        id: avd.clone(),
        kind: Kind::Android,
        model: avd.replace('_', " "),
        os: "Android".into(),
        serial: Some(format!("emulator-{port}")),
    })
}

/// Boot a lent device and wait until it can be used. `clean` erases an iOS one
/// first. An Android one runs on a throwaway copy of its virtual device
/// (`-read-only`), so it always starts as the person left it and keeps nothing.
pub async fn start(loan: &Loan, clean: bool, within: Duration) -> Result<(), String> {
    let failed = || format!("{} did not start in time.", loan.model);
    if loan.kind == Kind::Ios {
        if clean {
            run(Path::new("xcrun"), &["simctl", "erase", &loan.id], Duration::from_secs(30)).await;
        }
        return run(Path::new("xcrun"), &["simctl", "bootstatus", &loan.id, "-b"], within)
            .await
            .map(|_| ())
            .ok_or_else(failed);
    }
    let serial = loan.serial.clone().unwrap_or_default();
    let mut command = tokio::process::Command::new(emulator().ok_or("The Android emulator is not installed.")?);
    command
        .args(["-avd", &loan.id, "-port", serial.trim_start_matches("emulator-"), "-read-only"])
        .args(["-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot-save"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|e| format!("Could not start the emulator: {e}"))?;
    let until = std::time::Instant::now() + within;
    while std::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if child.try_wait().ok().flatten().is_some() {
            return Err(format!("{} stopped while starting.", loan.model));
        }
        let booted = ["-s", &serial, "shell", "getprop", "sys.boot_completed"];
        if run(&adb(), &booted, Duration::from_secs(5)).await.is_some_and(|b| b.trim_ascii() == b"1") {
            return Ok(());
        }
    }
    let _ = child.start_kill();
    Err(failed())
}

/// Set a started device's dark mode and text size where asked, and say what
/// they are now, read back from the device: "dark mode, largest text".
pub async fn looks(loan: &Loan, dark: Option<bool>, largest: Option<bool>) -> String {
    let ios = loan.kind == Kind::Ios;
    let serial = loan.serial.as_deref().unwrap_or_default();
    let (program, first) =
        if ios { (PathBuf::from("xcrun"), ["simctl", "ui", &loan.id]) } else { (adb(), ["-s", serial, "shell"]) };
    let ask = |rest: &'static [&'static str]| {
        let args: Vec<&str> = first.iter().copied().chain(rest.iter().copied()).collect();
        let program = program.clone();
        async move {
            run(&program, &args, Duration::from_secs(10)).await.map(|o| String::from_utf8_lossy(&o).trim().to_string())
        }
    };
    match (ios, dark) {
        (true, Some(true)) => drop(ask(&["appearance", "dark"]).await),
        (true, Some(false)) => drop(ask(&["appearance", "light"]).await),
        (false, Some(true)) => drop(ask(&["cmd", "uimode", "night", "yes"]).await),
        (false, Some(false)) => drop(ask(&["cmd", "uimode", "night", "no"]).await),
        _ => {}
    }
    match (ios, largest) {
        (true, Some(true)) => drop(ask(&["content_size", "accessibility-extra-extra-extra-large"]).await),
        (true, Some(false)) => drop(ask(&["content_size", "large"]).await),
        (false, Some(true)) => drop(ask(&["settings", "put", "system", "font_scale", "2.0"]).await),
        (false, Some(false)) => drop(ask(&["settings", "put", "system", "font_scale", "1.0"]).await),
        _ => {}
    }
    if dark.is_some() || largest.is_some() {
        // The app redraws itself; an emulator took 3 seconds to begin (2026-12-29).
        tokio::time::sleep(Duration::from_millis(if ios { 1500 } else { 3500 })).await;
    }
    let (mode, size) = if ios {
        (ask(&["appearance"]).await, ask(&["content_size"]).await)
    } else {
        (ask(&["cmd", "uimode", "night"]).await, ask(&["settings", "get", "system", "font_scale"]).await)
    };
    look_words(mode.as_deref(), size.as_deref())
}

/// [`screenshot`] once the screen has stopped changing: the same picture twice
/// in a row, or the last of a few when it never does (a video, a spinner).
pub async fn settled_screenshot(device: &Device) -> Result<(&'static str, Vec<u8>), String> {
    let mut shot = screenshot(device).await?;
    for _ in 0..6 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let next = screenshot(device).await?;
        let still = next.1 == shot.1;
        shot = next;
        if still {
            break;
        }
    }
    Ok(shot)
}

/// What `simctl ui` or `adb shell` answered about dark mode and text size, in words.
fn look_words(mode: Option<&str>, size: Option<&str>) -> String {
    let mode = match mode.map(str::to_ascii_lowercase) {
        Some(m) if m == "dark" || m.ends_with("yes") => "dark mode",
        Some(m) if m == "light" || m.ends_with("no") => "light mode",
        _ => "dark mode unknown",
    };
    let size = match size {
        Some("accessibility-extra-extra-extra-large" | "2.0") => "largest text".to_string(),
        // "null" on an Android device whose text size was never changed.
        Some("large" | "1.0" | "null") => "normal text".to_string(),
        Some(s) if !s.is_empty() => format!("text size {s}"),
        _ => "text size unknown".to_string(),
    };
    format!("{mode}, {size}")
}

/// Take what a chat left off a lent iOS device before the next chat gets it:
/// its apps, keychain, permissions, status bar, dark mode and text size.
/// Best effort. An Android one keeps nothing anyway.
pub async fn reset_ios(udid: &str) {
    let simctl = |args: Vec<String>| async move {
        let args: Vec<&str> = std::iter::once("simctl").chain(args.iter().map(String::as_str)).collect();
        run(Path::new("xcrun"), &args, Duration::from_secs(15)).await
    };
    let arg = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let apps = simctl(arg(&["listapps", udid])).await.unwrap_or_default();
    for app in user_apps(&String::from_utf8_lossy(&apps)) {
        simctl(arg(&["uninstall", udid, &app])).await;
    }
    simctl(arg(&["privacy", udid, "reset", "all"])).await;
    simctl(arg(&["keychain", udid, "reset"])).await;
    simctl(arg(&["status_bar", udid, "clear"])).await;
    simctl(arg(&["ui", udid, "appearance", "light"])).await;
    simctl(arg(&["ui", udid, "content_size", "large"])).await;
}

/// The bundle ids of the apps someone installed, from `simctl listapps`
/// (an old-style property list: `"dev.x.App" =     {` ... `ApplicationType = User;`).
fn user_apps(listapps: &str) -> Vec<String> {
    let (mut out, mut app) = (Vec::new(), None);
    for line in listapps.lines() {
        let indent = line.len() - line.trim_start().len();
        if indent == 4 && line.ends_with('{') {
            app = line.split_once('=').map(|(id, _)| id.trim().trim_matches('"').to_string());
        } else if line.trim() == "ApplicationType = User;" {
            out.extend(app.take());
        }
    }
    out
}

/// The selected Xcode's Developer folder: `DEVELOPER_DIR`, else `xcode-select -p`.
async fn developer_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("DEVELOPER_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    let out = run(Path::new("xcode-select"), &["-p"], Duration::from_secs(5)).await?;
    let dir = String::from_utf8_lossy(&out).trim().to_string();
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

/// The `open` arguments that show one iOS device in its own window.
///
/// Xcode 27 has no Simulator.app: DeviceHub (`Xcode.app/Contents/Applications`)
/// replaced it and takes `devices://device/open?id=<udid>`. Older Xcodes keep
/// Simulator.app in `Developer/Applications`, which takes `-CurrentDeviceUDID`
/// (honoured only when it is not running yet). The app is named by path, so
/// the selected Xcode's viewer opens when several are installed.
fn open_args(developer_dir: Option<&Path>, udid: &str, exists: impl Fn(&Path) -> bool) -> Vec<String> {
    if let Some(dev) = developer_dir {
        if let Some(hub) =
            dev.parent().map(|contents| contents.join("Applications/DeviceHub.app")).filter(|p| exists(p))
        {
            return vec!["-a".into(), hub.to_string_lossy().into_owned(), format!("devices://device/open?id={udid}")];
        }
        let sim = dev.join("Applications/Simulator.app");
        if exists(&sim) {
            return vec![
                "-a".into(),
                sim.to_string_lossy().into_owned(),
                "--args".into(),
                "-CurrentDeviceUDID".into(),
                udid.into(),
            ];
        }
    }
    ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid].map(String::from).to_vec()
}

/// Show this device in Xcode's device viewer (DeviceHub, or Simulator.app
/// before Xcode 27). iOS only: a headless Android emulator has no window.
pub async fn open(device: &Device) -> Result<(), String> {
    if device.kind != Kind::Ios || !is_udid(&device.id) {
        return Err("Only an iOS simulator has a window to open".into());
    }
    let dev = developer_dir().await;
    let args = open_args(dev.as_deref(), &device.id, |p| p.exists());
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    run(Path::new("open"), &args, Duration::from_secs(15))
        .await
        .map(|_| ())
        .ok_or_else(|| "Could not open the simulator's window. Is Xcode installed?".into())
}

/// A screenshot of the device's screen: (mime type, bytes).
pub async fn screenshot(device: &Device) -> Result<(&'static str, Vec<u8>), String> {
    match device.kind {
        Kind::Ios => {
            let file = std::env::temp_dir().join(format!("nekko-sim-{}-{}.jpg", device.id, std::process::id()));
            let path = file.to_string_lossy().into_owned();
            let ok = run(
                Path::new("xcrun"),
                &["simctl", "io", &device.id, "screenshot", "--type=jpeg", &path],
                Duration::from_secs(10),
            )
            .await;
            let bytes = tokio::fs::read(&file).await;
            let _ = tokio::fs::remove_file(&file).await;
            match (ok, bytes) {
                (Some(_), Ok(b)) if !b.is_empty() => Ok(("image/jpeg", b)),
                _ => Err("No screenshot".into()),
            }
        }
        Kind::Android => {
            let serial = device.serial.clone().unwrap_or_default();
            match run(&adb(), &["-s", &serial, "exec-out", "screencap", "-p"], Duration::from_secs(10)).await {
                Some(b) if b.starts_with(b"\x89PNG") => Ok(("image/png", b)),
                _ => Err("No screenshot".into()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_android_tools_go_last_on_path_and_once() {
        let sdk = std::env::temp_dir().join(format!("nekko-sdk-{}", std::process::id()));
        std::fs::create_dir_all(sdk.join("platform-tools")).unwrap();
        let path = std::env::join_paths(["/usr/bin", "/bin"]).unwrap();
        let more = path_with_sdk(&path, &sdk).unwrap();
        let dirs: Vec<PathBuf> = std::env::split_paths(&more).collect();
        assert_eq!(dirs, [PathBuf::from("/usr/bin"), "/bin".into(), sdk.join("platform-tools")]);
        assert_eq!(path_with_sdk(&more, &sdk), None);
        std::fs::remove_dir_all(&sdk).unwrap();
    }

    #[test]
    fn a_devices_look_is_read_back_not_assumed() {
        assert_eq!(look_words(Some("dark"), Some("large")), "dark mode, normal text");
        assert_eq!(look_words(Some("Night mode: no"), Some("2.0")), "light mode, largest text");
        assert_eq!(look_words(None, Some("small")), "dark mode unknown, text size small");
    }

    const PS: &str = "\
    1     0   0.0 11-18:11:22 /sbin/launchd
  500     1   0.3 09-01:45:52 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/937C0078-69EC-4BEF-8C34-710DA0A4F98F/data/var/run/launchd_bootstrap.plist
  501   500  30.0 09-01:45:50 /Library/Developer/CoreSimulator/Volumes/iOS_23F77/.../backboardd
  502   501   4.6       12:01 /Users/me/Library/Developer/CoreSimulator/Devices/937C0078-69EC-4BEF-8C34-710DA0A4F98F/data/Containers/Bundle/Application/X/NekkoNative.app/NekkoNative
  600     1   0.6    23:56:23 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/3c3a81d0-17cb-42d2-af34-1ba60842cb3b/data/var/run/launchd_bootstrap.plist
  700     1   6,2 01-00:37:21 /Users/me/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd agent2649_api36 -no-window -port 5594
  800     1  99.0       00:01 /bin/zsh -c xcrun simctl boot 937C0078-69EC-4BEF-8C34-710DA0A4F98F
";

    #[test]
    fn etime_parses_every_shape() {
        assert_eq!(parse_etime("00:01"), Some(1));
        assert_eq!(parse_etime("12:01"), Some(721));
        assert_eq!(parse_etime("23:56:23"), Some(86_183));
        assert_eq!(parse_etime("09-01:45:52"), Some(9 * 86_400 + 6_352));
        assert_eq!(parse_etime("x"), None);
    }

    fn simulators() -> serde_json::Value {
        let kind = |id: &str, name: &str| serde_json::json!({ "identifier": format!("t.{id}"), "name": name });
        let device = |udid: &str, name: &str, state: &str| serde_json::json!({ "udid": udid, "name": name, "state": state, "isAvailable": true, "deviceTypeIdentifier": "t.iPhone-18-Pro" });
        serde_json::json!({
            "runtimes": [
                { "identifier": "r.27-10", "version": "27.10", "platform": "iOS", "isAvailable": true,
                  "supportedDeviceTypes": [kind("iPhone-18-Pro", "iPhone 18 Pro"), kind("iPad-Air", "iPad Air 11-inch (M4)")] },
                { "identifier": "r.27-2", "version": "27.2", "platform": "iOS", "isAvailable": true, "supportedDeviceTypes": [] },
                { "identifier": "r.w", "version": "99.0", "platform": "watchOS", "isAvailable": true, "supportedDeviceTypes": [] }
            ],
            "devices": { "r.27-10": [
                device("AAAA", "iPhone 18 Pro", "Shutdown"),
                device("BBBB", "Nekko-Pool-iPhone-18-Pro-1", "Booted"),
                device("CCCC", "Nekko-Pool-iPhone-18-Pro-2", "Shutdown")
            ] }
        })
    }

    #[test]
    fn a_chat_is_lent_an_unused_device_nekko_made_and_never_the_persons() {
        let have = pick_ios(&simulators(), None, &HashSet::new()).unwrap();
        let IosPick::Have(loan) = have else { panic!("{have:?}") };
        assert_eq!((loan.id.as_str(), loan.model.as_str(), loan.os.as_str()), ("CCCC", "iPhone 18 Pro", "iOS 27.10"));
        // Lent already: the next one is made, under the first free number.
        let taken = HashSet::from(["CCCC".to_string()]);
        let IosPick::Make { name, .. } = pick_ios(&simulators(), Some("iphone 18 pro"), &taken).unwrap() else {
            panic!()
        };
        assert_eq!(name, "Nekko-Pool-iPhone-18-Pro-3");
        let IosPick::Make { name, model, .. } = pick_ios(&simulators(), Some("iPad Air"), &taken).unwrap() else {
            panic!()
        };
        assert_eq!((name.as_str(), model.as_str()), ("Nekko-Pool-iPad-Air-1", "iPad Air 11-inch (M4)"));
        assert!(pick_ios(&simulators(), Some("Pixel 10"), &taken).unwrap_err().contains("iPhone 18 Pro"));
        assert!(pick_ios(&serde_json::json!({}), None, &taken).unwrap_err().contains("runtime"));
    }

    #[test]
    fn only_installed_apps_are_taken_off_a_device() {
        let list = "{\n    \"com.apple.Maps\" =     {\n        ApplicationType = System;\n    };\n    \"dev.x.App\" =     {\n        ApplicationType = User;\n        GroupContainers =         {\n        };\n    };\n}\n";
        assert_eq!(user_apps(list), ["dev.x.App"]);
    }

    #[test]
    fn devices_sum_their_process_trees() {
        let rows = parse_ps(PS);
        assert_eq!(rows.len(), 7);
        let mut meta = HashMap::new();
        meta.insert(
            "937C0078-69EC-4BEF-8C34-710DA0A4F98F".to_string(),
            IosMeta { name: "Nekko-1882".into(), model: Some("iPhone 18 Pro".into()), os: Some("iOS 26.5".into()) },
        );
        let d = devices_from(&rows, &meta);
        assert_eq!(d.len(), 3);
        assert_eq!(d[0].name, "Nekko-1882");
        assert_eq!(d[0].cpu_pct, 34.9);
        assert_eq!(d[0].processes, 3);
        assert_eq!(d[0].up_secs, 9 * 86_400 + 6_352);
        assert_eq!(d[1].kind, Kind::Android);
        assert_eq!(d[1].id, "agent2649_api36");
        assert_eq!(d[1].serial.as_deref(), Some("emulator-5594"));
        assert_eq!(d[1].cpu_pct, 6.2);
        // An unnamed device reads as its UDID, upper-cased.
        assert_eq!(d[2].name, "3C3A81D0-17CB-42D2-AF34-1BA60842CB3B");
        // A shell that names a UDID is not a device.
        assert!(d.iter().all(|x| x.pid != 800));
    }

    #[test]
    fn simctl_names_models_and_runtimes() {
        let json = r#"{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-0":[{"udid":"3c3a81d0-17cb-42d2-af34-1ba60842cb3b","name":"Nekko-Local-CI","deviceTypeIdentifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro","state":"Booted"}]}}"#;
        let m = parse_simctl(json);
        let d = &m["3C3A81D0-17CB-42D2-AF34-1BA60842CB3B"];
        assert_eq!(d.name, "Nekko-Local-CI");
        assert_eq!(d.model.as_deref(), Some("iPhone 18 Pro"));
        assert_eq!(d.os.as_deref(), Some("iOS 27.0"));
        assert!(parse_simctl("not json").is_empty());
    }

    #[test]
    fn udids_are_checked() {
        assert!(is_udid("937C0078-69EC-4BEF-8C34-710DA0A4F98F"));
        assert!(!is_udid("937C0078-69EC-4BEF-8C34-710DA0A4F98"));
        assert!(!is_udid("937C0078x69EC-4BEF-8C34-710DA0A4F98F"));
    }

    #[test]
    #[cfg_attr(windows, ignore = "builds macOS `open -a` paths; Path::join writes `\\` on Windows")]
    fn open_uses_devicehub_from_xcode_27_and_simulator_before() {
        let udid = "937C0078-69EC-4BEF-8C34-710DA0A4F98F";
        let dev = Path::new("/Applications/Xcode.app/Contents/Developer");
        // Xcode 27: DeviceHub beside Developer, no Simulator.app (2026-11-15, Xcode 27.2).
        let hub = open_args(Some(dev), udid, |p| p.ends_with("Applications/DeviceHub.app"));
        assert_eq!(
            hub,
            [
                "-a",
                "/Applications/Xcode.app/Contents/Applications/DeviceHub.app",
                "devices://device/open?id=937C0078-69EC-4BEF-8C34-710DA0A4F98F"
            ]
        );
        // Older Xcode: Simulator.app inside Developer/Applications.
        let sim = open_args(Some(dev), udid, |p| p.ends_with("Applications/Simulator.app"));
        assert_eq!(
            sim,
            [
                "-a",
                "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app",
                "--args",
                "-CurrentDeviceUDID",
                udid
            ]
        );
        // Neither found: by name, as before.
        assert_eq!(open_args(None, udid, |_| false), ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid]);
    }
}
