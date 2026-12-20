//! Settings → Storage, Developer tools: what Docker and package managers keep on
//! this computer outside Nekko's folders, and the cleanup each tool offers
//! itself (`storage:devTools`, `storage:cleanDevTool`, `storage:dockerPrune`,
//! `storage:compactDocker`). Measuring only reads sizes and asks Docker for its
//! own summary. Every cleanup is one the person confirmed; Docker volumes go only
//! when that kind is picked, and model folders are never listed here.

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] =
    &["storage:devTools", "storage:cleanDevTool", "storage:dockerPrune", "storage:compactDocker"];

/// Docker's disk image is offered for compaction once it holds this much more than Docker's live data.
/// An emptied, compacted image still takes about 3 GB (seen 2026-12-20), so less is not worth a stop.
const COMPACT_SLACK: u64 = 5_000_000_000;
/// With Docker stopped (no live figure), an image this large is still worth offering.
const COMPACT_UNKNOWN_MIN: u64 = 10_000_000_000;
const FRESH: Duration = Duration::from_secs(600);
const CLEAN_TIMEOUT: Duration = Duration::from_secs(600);

static LAST: Mutex<Option<(Instant, Value)>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);

/// A package manager's download cache and the tool's own command that empties it.
#[derive(Debug, PartialEq)]
struct Cache {
    id: &'static str,
    dir: PathBuf,
    program: &'static str,
    args: &'static [&'static str],
}

type Env<'a> = &'a dyn Fn(&str) -> Option<PathBuf>;

fn real_env(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn os() -> &'static str {
    std::env::consts::OS
}

/// Where each cache lives on `os`: the tool's own override variable first, then its default.
fn caches(os: &str, env: Env) -> Vec<Cache> {
    let home = env("HOME").or_else(|| env("USERPROFILE"));
    let local = env("LOCALAPPDATA");
    let under = |base: &Option<PathBuf>, rel: &str| base.as_ref().map(|b| b.join(rel));
    let xdg_cache = env("XDG_CACHE_HOME").or_else(|| under(&home, ".cache"));
    let xdg_data = env("XDG_DATA_HOME").or_else(|| under(&home, ".local/share"));
    let pick = |var: &str, windows: Option<PathBuf>, macos: Option<PathBuf>, linux: Option<PathBuf>| {
        env(var).or(match os {
            "windows" => windows,
            "macos" => macos,
            _ => linux,
        })
    };
    let entries = [
        (
            "npm",
            pick("npm_config_cache", under(&local, "npm-cache"), under(&home, ".npm"), under(&home, ".npm")),
            "npm",
            &["cache", "clean", "--force"][..],
        ),
        (
            "pnpm",
            pick(
                "npm_config_store_dir",
                under(&local, "pnpm/store"),
                under(&home, "Library/pnpm/store"),
                under(&xdg_data, "pnpm/store"),
            ),
            "pnpm",
            &["store", "prune"][..],
        ),
        (
            "uv",
            pick("UV_CACHE_DIR", under(&local, "uv/cache"), under(&xdg_cache, "uv"), under(&xdg_cache, "uv")),
            "uv",
            &["cache", "clean"][..],
        ),
        (
            "pip",
            pick(
                "PIP_CACHE_DIR",
                under(&local, "pip/cache"),
                under(&home, "Library/Caches/pip"),
                under(&xdg_cache, "pip"),
            ),
            "pip",
            &["cache", "purge"][..],
        ),
    ];
    entries.into_iter().filter_map(|(id, dir, program, args)| Some(Cache { id, dir: dir?, program, args })).collect()
}

/// Docker Desktop's disk image: on Windows a VHDX that never shrinks by itself,
/// elsewhere a sparse `Docker.raw`.
fn docker_disk(os: &str, env: Env) -> Option<PathBuf> {
    let home = env("HOME").or_else(|| env("USERPROFILE"));
    let candidates: Vec<PathBuf> = match os {
        "windows" => {
            let mut c = Vec::new();
            if let Some(dir) = custom_wsl_dir(env) {
                c.extend([dir.join("disk").join("docker_data.vhdx"), dir.join("data").join("ext4.vhdx")]);
            }
            if let Some(l) = env("LOCALAPPDATA") {
                let wsl = l.join("Docker").join("wsl");
                c.extend([wsl.join("disk").join("docker_data.vhdx"), wsl.join("data").join("ext4.vhdx")]);
            }
            c
        }
        "macos" => {
            home.iter().map(|h| h.join("Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw")).collect()
        }
        _ => home.iter().map(|h| h.join(".docker/desktop/vms/0/data/Docker.raw")).collect(),
    };
    candidates.into_iter().find(|p| p.is_file())
}

/// The disk image folder chosen in Docker Desktop's settings, when it was moved.
fn custom_wsl_dir(env: Env) -> Option<PathBuf> {
    let docker = env("APPDATA")?.join("Docker");
    ["settings-store.json", "settings.json"].iter().find_map(|f| {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(docker.join(f)).ok()?).ok()?;
        let dir = v["CustomWslDistroDir"].as_str().or(v["customWslDistroDir"].as_str())?;
        (!dir.is_empty()).then(|| PathBuf::from(dir))
    })
}

/// Space a file takes on disk: allocated blocks for a sparse file, its length on Windows.
fn allocated(p: &Path) -> Option<u64> {
    let m = std::fs::metadata(p).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(m.blocks() * 512)
    }
    #[cfg(not(unix))]
    {
        Some(m.len())
    }
}

/// Bytes from Docker's human sizes ("9.416GB", "228.2MB", "0B", "1.2kB"). Docker prints decimal units.
pub(crate) fn parse_size(s: &str) -> Option<u64> {
    let s = s.trim();
    let at = s.find(|c: char| c.is_ascii_alphabetic())?;
    let (n, unit) = s.split_at(at);
    let n: f64 = n.trim().parse().ok()?;
    let scale = match unit.trim() {
        "B" => 1e0,
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        "TB" => 1e12,
        _ => return None,
    };
    Some((n * scale).round() as u64)
}

/// `docker system df --format '{{json .}}'`, one JSON object per line, as `{ images, containers, volumes, buildCache }`.
fn parse_df(out: &str) -> Option<Value> {
    let mut parts = serde_json::Map::new();
    for line in out.lines().map(str::trim).filter(|l| l.starts_with('{')) {
        let v: Value = serde_json::from_str(line).ok()?;
        let key = match v["Type"].as_str()? {
            "Images" => "images",
            "Containers" => "containers",
            "Local Volumes" => "volumes",
            "Build Cache" => "buildCache",
            _ => continue,
        };
        let bytes = parse_size(v["Size"].as_str()?)?;
        let reclaimable = v["Reclaimable"].as_str().and_then(|r| parse_size(r.split_whitespace().next()?)).unwrap_or(0);
        let count = v["TotalCount"].as_u64().or_else(|| v["TotalCount"].as_str()?.trim().parse().ok()).unwrap_or(0);
        parts.insert(key.into(), json!({ "bytes": bytes, "reclaimable": reclaimable.min(bytes), "count": count }));
    }
    (!parts.is_empty()).then_some(Value::Object(parts))
}

/// "Total reclaimed space: 9.416GB" from a `docker … prune`.
fn parse_reclaimed(out: &str) -> Option<u64> {
    out.lines().find_map(|l| parse_size(l.split_once("reclaimed space:")?.1))
}

/// Docker's row: the disk image (when Docker Desktop has one) against the data Docker reports.
fn docker_row(os: &str, image: Option<u64>, live: Option<Value>) -> Value {
    let live_bytes = live.as_ref().map(|l| {
        ["images", "containers", "volumes", "buildCache"]
            .iter()
            .map(|k| l[k]["bytes"].as_u64().unwrap_or(0))
            .sum::<u64>()
    });
    let can_compact = os == "windows"
        && image.is_some_and(|i| match live_bytes {
            Some(l) => i >= l.saturating_add(COMPACT_SLACK),
            None => i >= COMPACT_UNKNOWN_MIN,
        });
    let estimate = match (image, live_bytes) {
        (Some(i), Some(l)) if can_compact => Some(i.saturating_sub(l)),
        _ => None,
    };
    json!({
        "id": "docker",
        "bytes": image.or(live_bytes),
        "detail": {
            "running": live.is_some(),
            "live": live,
            "liveBytes": live_bytes,
            "diskImageBytes": image,
            "canCompact": can_compact,
            "compactEstimate": estimate,
        },
    })
}

fn which(program: &str) -> Option<PathBuf> {
    nekko_acp::proc::which(program)
}

/// Run a program with no console window; its stdout, or its last words on failure.
pub(crate) fn run(program: &Path, args: &[&str], timeout: Duration) -> Result<Vec<u8>, String> {
    let name = program.file_stem().map_or_else(|| program.display().to_string(), |s| s.to_string_lossy().into_owned());
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start {name}: {e}"))?;
    let drain = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            buf
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as _));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as _));
    let started = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            // A grandchild may still hold the pipes; don't wait on the readers.
            return Err(format!("{name} took too long and was stopped."));
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if status.success() {
        return Ok(out);
    }
    let said = String::from_utf8_lossy(if err.is_empty() { &out } else { &err }).into_owned();
    let last = said.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("").to_string();
    Err(if last.is_empty() { format!("{name} stopped with {status}.") } else { format!("{name}: {last}") })
}

fn docker_live(docker: &Path) -> Option<Value> {
    let out = run(docker, &["system", "df", "--format", "{{json .}}"], Duration::from_secs(20)).ok()?;
    parse_df(&String::from_utf8_lossy(&out))
}

fn measure() -> Value {
    let os = os();
    let env: Env = &real_env;
    let mut tools = Vec::new();
    let disk = docker_disk(os, env);
    let docker = which("docker");
    if disk.is_some() || docker.is_some() {
        let live = docker.as_deref().and_then(docker_live);
        tools.push(docker_row(os, disk.as_deref().and_then(allocated), live));
    }
    for c in caches(os, env) {
        if !c.dir.is_dir() {
            continue;
        }
        tools.push(json!({
            "id": c.id,
            "bytes": crate::storage::dir_size(&c.dir),
            "path": c.dir,
            "canClean": which(c.program).is_some(),
        }));
    }
    json!({ "tools": tools, "measuredAt": nekko_js::now_ms_f64() })
}

/// The last measurement when it is under ten minutes old, else a fresh one.
fn tools(refresh: bool) -> Value {
    if !refresh
        && let Some((at, v)) = LAST.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && at.elapsed() < FRESH
    {
        return v.clone();
    }
    let v = measure();
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), v.clone()));
    v
}

fn forget() {
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Empty one cache with its own tool; the bytes it freed.
fn clean(id: &str) -> Result<u64, String> {
    let c = caches(os(), &real_env).into_iter().find(|c| c.id == id).ok_or("Nekko doesn't clean that.")?;
    let program =
        which(c.program).ok_or_else(|| format!("{} isn't installed here, so its cache wasn't cleaned.", c.program))?;
    let before = crate::storage::dir_size(&c.dir);
    run(&program, c.args, CLEAN_TIMEOUT)?;
    Ok(before.saturating_sub(crate::storage::dir_size(&c.dir)))
}

fn prune_args(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "buildCache" => &["builder", "prune", "--all", "--force"],
        "images" => &["image", "prune", "--all", "--force"],
        "containers" => &["container", "prune", "--force"],
        "volumes" => &["volume", "prune", "--all", "--force"],
        _ => return None,
    })
}

/// One kind of unused Docker data; Docker's own figure for what it freed.
fn prune(kind: &str) -> Result<u64, String> {
    let args = prune_args(kind).ok_or("Nekko doesn't clean that.")?;
    let docker = which("docker").ok_or("Docker isn't installed here.")?;
    let out = run(&docker, args, CLEAN_TIMEOUT).map_err(|e| {
        if e.contains("docker API") || e.contains("daemon") { "Start Docker, then try again.".to_string() } else { e }
    })?;
    Ok(parse_reclaimed(&String::from_utf8_lossy(&out)).unwrap_or(0))
}

/// `wsl -l --running -q` prints UTF-16; one name per line.
#[cfg(any(windows, test))]
fn wsl_names(raw: &[u8]) -> Vec<String> {
    let text = if raw.len() >= 2 && raw.iter().skip(1).step_by(2).all(|b| *b == 0) {
        let units: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(raw).into_owned()
    };
    text.lines().map(|l| l.trim().trim_start_matches('\u{feff}').to_string()).filter(|l| !l.is_empty()).collect()
}

/// Running WSL distributions other than Docker's own: stopping WSL would stop them too.
#[cfg(any(windows, test))]
fn other_distros(running: &[String]) -> Vec<String> {
    running.iter().filter(|d| !d.to_ascii_lowercase().starts_with("docker-desktop")).cloned().collect()
}

/// The PowerShell the elevated process runs: Hyper-V's `Optimize-VHD` when
/// present, else diskpart fed on stdin (no script file a non-elevated process could swap).
#[cfg(any(windows, test))]
fn compact_script(disk: &Path) -> String {
    let p = disk.display().to_string().replace('\'', "''");
    format!(
        "$ErrorActionPreference='Stop'; $p='{p}'; \
         if (Get-Command Optimize-VHD -ErrorAction SilentlyContinue) {{ Optimize-VHD -Path $p -Mode Full }} \
         else {{ \"select vdisk file=`\"$p`\"`r`nattach vdisk readonly`r`ncompact vdisk`r`ndetach vdisk`r`nexit`r`n\" | diskpart | Out-Null; if ($LASTEXITCODE) {{ exit $LASTEXITCODE }} }}"
    )
}

#[cfg(windows)]
fn compact(disk: &Path) -> Result<u64, String> {
    use base64::Engine;
    let wsl = which("wsl").ok_or("WSL isn't available, so Docker's disk can't be compacted.")?;
    let running = wsl_names(&run(&wsl, &["-l", "--running", "-q"], Duration::from_secs(30))?);
    let others = other_distros(&running);
    if !others.is_empty() {
        return Err(format!(
            "Compacting stops WSL, and {} {} running. Close {}, then try again.",
            others.join(", "),
            if others.len() == 1 { "is" } else { "are" },
            if others.len() == 1 { "it" } else { "them" },
        ));
    }
    let before = allocated(disk).unwrap_or(0);
    let docker = which("docker");
    let was_running = docker_desktop_running();
    if was_running {
        let stopped = docker.as_deref().is_some_and(|d| run(d, &["desktop", "stop"], Duration::from_secs(120)).is_ok());
        if !stopped {
            for image in ["Docker Desktop.exe", "com.docker.backend.exe", "com.docker.build.exe"] {
                let _ = run(Path::new("taskkill"), &["/F", "/T", "/IM", image], Duration::from_secs(30));
            }
        }
    }
    run(&wsl, &["--shutdown"], Duration::from_secs(120))?;
    let inner = compact_script(disk);
    let encoded = base64::engine::general_purpose::STANDARD
        .encode(inner.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>());
    let outer = format!(
        "$p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden \
         -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','{encoded}'; exit $p.ExitCode"
    );
    let result = run(Path::new("powershell"), &["-NoProfile", "-NonInteractive", "-Command", &outer], CLEAN_TIMEOUT);
    if was_running {
        start_docker_desktop(docker.as_deref());
    }
    result.map_err(|e| {
        if e.contains("canceled by the user") {
            "Windows didn't get permission, so nothing was compacted.".to_string()
        } else {
            format!("Docker's disk wasn't compacted. {e}")
        }
    })?;
    Ok(before.saturating_sub(allocated(disk).unwrap_or(before)))
}

#[cfg(not(windows))]
fn compact(_disk: &Path) -> Result<u64, String> {
    Err("Docker reclaims this space by itself on this system.".into())
}

#[cfg(windows)]
fn docker_desktop_running() -> bool {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    sys.processes().values().any(|p| p.name().eq_ignore_ascii_case("Docker Desktop.exe"))
}

/// Start Docker Desktop again through its own CLI, else through Explorer so it
/// does not live and die with the daemon's process tree.
#[cfg(windows)]
fn start_docker_desktop(docker: Option<&Path>) {
    if docker.is_some_and(|d| run(d, &["desktop", "start", "--detach"], Duration::from_secs(60)).is_ok()) {
        return;
    }
    let exe =
        docker.and_then(|d| d.ancestors().nth(3)).map(|root| root.join("Docker Desktop.exe")).filter(|p| p.is_file());
    if let Some(exe) = exe {
        let _ = Command::new("explorer.exe").arg(exe).spawn();
    }
}

/// One cleanup at a time across the machine.
fn exclusive<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("Another cleanup is running. Try again when it finishes.".into());
    }
    let r = f();
    BUSY.store(false, Ordering::SeqCst);
    forget();
    r
}

pub async fn route(_ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let first = args.first().cloned().unwrap_or(Value::Null);
    let channel = channel.to_string();
    tokio::task::spawn_blocking(move || match channel.as_str() {
        "storage:devTools" => Ok(tools(first == Value::Bool(true) || first["refresh"] == true)),
        "storage:cleanDevTool" => {
            let id = first.as_str().unwrap_or_default();
            exclusive(|| clean(id)).map(|freed| json!({ "freed": freed }))
        }
        "storage:dockerPrune" => {
            let kind = first.as_str().unwrap_or_default();
            exclusive(|| prune(kind)).map(|freed| json!({ "freed": freed }))
        }
        "storage:compactDocker" => {
            let disk = docker_disk(os(), &real_env).ok_or("Docker Desktop's disk image wasn't found.")?;
            exclusive(|| compact(&disk)).map(|freed| json!({ "freed": freed }))
        }
        _ => Err(format!("Unknown channel {channel}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<PathBuf> + use<> {
        let m: HashMap<String, PathBuf> = pairs.iter().map(|(k, v)| (k.to_string(), PathBuf::from(v))).collect();
        move |k| m.get(k).cloned()
    }

    #[test]
    fn docker_sizes_are_decimal() {
        assert_eq!(parse_size("9.416GB"), Some(9_416_000_000));
        assert_eq!(parse_size("228.2MB"), Some(228_200_000));
        assert_eq!(parse_size("1.2kB"), Some(1_200));
        assert_eq!(parse_size("0B"), Some(0));
        assert_eq!(parse_size("lots"), None);
    }

    #[test]
    fn docker_df_is_read_per_kind() {
        let out = r#"{"Active":"0","Reclaimable":"9.299GB (98%)","Size":"9.416GB","TotalCount":"2","Type":"Images"}
{"Active":"0","Reclaimable":"0B","Size":"0B","TotalCount":"0","Type":"Containers"}
{"Active":"0","Reclaimable":"3.403GB (100%)","Size":"3.403GB","TotalCount":"11","Type":"Local Volumes"}
{"Active":"0","Reclaimable":"0B","Size":"0B","TotalCount":"0","Type":"Build Cache"}"#;
        let df = parse_df(out).unwrap();
        assert_eq!(df["images"], json!({ "bytes": 9_416_000_000u64, "reclaimable": 9_299_000_000u64, "count": 2 }));
        assert_eq!(df["volumes"]["count"], 11);
        assert_eq!(df["buildCache"]["bytes"], 0);
        assert!(parse_df("Cannot connect to the Docker daemon").is_none());
    }

    #[test]
    fn reclaimed_space_is_read_from_prune_output() {
        assert_eq!(parse_reclaimed("deleted: sha256:98bb\n\nTotal reclaimed space: 9.416GB\n"), Some(9_416_000_000));
        assert_eq!(parse_reclaimed("nothing"), None);
    }

    #[test]
    fn a_disk_image_far_above_live_data_is_offered_for_compaction_on_windows_only() {
        let live = json!({ "images": { "bytes": 9_416_000_000u64 }, "volumes": { "bytes": 3_403_000_000u64 } });
        let row = docker_row("windows", Some(97_700_000_000), Some(live.clone()));
        assert_eq!(row["bytes"], 97_700_000_000u64);
        assert_eq!(row["detail"]["canCompact"], true);
        assert_eq!(row["detail"]["compactEstimate"], 97_700_000_000u64 - 12_819_000_000);
        assert_eq!(docker_row("macos", Some(97_700_000_000), Some(live.clone()))["detail"]["canCompact"], false);
        // Close to its live data: nothing worth compacting.
        assert_eq!(docker_row("windows", Some(13_000_000_000), Some(live))["detail"]["canCompact"], false);
        // Emptied and already compacted (this machine on 2026-12-20): the image's floor, not reclaimable space.
        let empty = json!({ "images": { "bytes": 0u64 }, "volumes": { "bytes": 0u64 } });
        assert_eq!(docker_row("windows", Some(3_267_362_816), Some(empty))["detail"]["canCompact"], false);
    }

    #[test]
    fn with_docker_stopped_only_a_large_image_is_offered_and_without_an_estimate() {
        let big = docker_row("windows", Some(40_000_000_000), None);
        assert_eq!(
            (big["detail"]["canCompact"].clone(), big["detail"]["compactEstimate"].clone()),
            (json!(true), Value::Null)
        );
        assert_eq!(docker_row("windows", Some(3_000_000_000), None)["detail"]["canCompact"], false);
        // Native Docker with no Desktop image: Docker's own total.
        let native = docker_row("linux", None, Some(json!({ "images": { "bytes": 5u64 } })));
        assert_eq!((native["bytes"].clone(), native["detail"]["canCompact"].clone()), (json!(5), json!(false)));
    }

    #[test]
    fn caches_follow_each_os_default_and_the_tools_own_override() {
        let win = env_of(&[("LOCALAPPDATA", "C:/L"), ("USERPROFILE", "C:/U")]);
        let c = caches("windows", &win);
        let dir = |id: &str| c.iter().find(|c| c.id == id).map(|c| c.dir.clone()).unwrap();
        assert_eq!(dir("npm"), Path::new("C:/L").join("npm-cache"));
        assert_eq!(dir("uv"), Path::new("C:/L").join("uv/cache"));
        let mac = env_of(&[("HOME", "/Users/a"), ("UV_CACHE_DIR", "/fast/uv")]);
        let c = caches("macos", &mac);
        let dir = |id: &str| c.iter().find(|c| c.id == id).map(|c| c.dir.clone()).unwrap();
        assert_eq!(dir("pip"), Path::new("/Users/a").join("Library/Caches/pip"));
        assert_eq!(dir("uv"), PathBuf::from("/fast/uv"));
        let linux = env_of(&[("HOME", "/home/a"), ("XDG_CACHE_HOME", "/xdg")]);
        let c = caches("linux", &linux);
        assert_eq!(c.iter().find(|c| c.id == "pip").unwrap().dir, Path::new("/xdg").join("pip"));
        assert!(caches("windows", &env_of(&[])).is_empty());
    }

    #[test]
    fn only_known_caches_and_docker_kinds_are_cleaned() {
        assert_eq!(clean("models"), Err("Nekko doesn't clean that.".into()));
        assert_eq!(clean("../npm"), Err("Nekko doesn't clean that.".into()));
        assert!(prune_args("system").is_none());
        assert!(prune_args("").is_none());
        assert_eq!(prune_args("volumes"), Some(&["volume", "prune", "--all", "--force"][..]));
    }

    #[test]
    fn docker_desktop_image_is_found_where_docker_keeps_it() {
        let d = tempfile::tempdir().unwrap();
        let local = d.path().join("Local");
        let vhdx = local.join("Docker/wsl/disk/docker_data.vhdx");
        std::fs::create_dir_all(vhdx.parent().unwrap()).unwrap();
        std::fs::write(&vhdx, b"x").unwrap();
        let env = env_of(&[("LOCALAPPDATA", local.to_str().unwrap())]);
        assert_eq!(
            docker_disk("windows", &env),
            Some(local.join("Docker").join("wsl").join("disk").join("docker_data.vhdx"))
        );
        // Moved in Docker's settings: that folder first.
        let roaming = d.path().join("Roaming");
        let moved = d.path().join("D/DockerDisk");
        std::fs::create_dir_all(roaming.join("Docker")).unwrap();
        std::fs::create_dir_all(moved.join("disk")).unwrap();
        std::fs::write(moved.join("disk/docker_data.vhdx"), b"x").unwrap();
        std::fs::write(roaming.join("Docker/settings-store.json"), json!({ "CustomWslDistroDir": moved }).to_string())
            .unwrap();
        let env = env_of(&[("LOCALAPPDATA", local.to_str().unwrap()), ("APPDATA", roaming.to_str().unwrap())]);
        assert_eq!(docker_disk("windows", &env), Some(moved.join("disk").join("docker_data.vhdx")));
        assert_eq!(docker_disk("windows", &env_of(&[])), None);
    }

    #[test]
    fn wsl_lists_utf16_and_other_distros_block_compaction() {
        let raw: Vec<u8> = "docker-desktop\r\nUbuntu\r\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
        let names = wsl_names(&raw);
        assert_eq!(names, vec!["docker-desktop", "Ubuntu"]);
        assert_eq!(other_distros(&names), vec!["Ubuntu"]);
        assert!(wsl_names(&[]).is_empty());
        assert!(other_distros(&["docker-desktop".into(), "docker-desktop-data".into()]).is_empty());
    }

    #[test]
    fn the_compaction_script_quotes_the_path() {
        let s = compact_script(Path::new("C:/Users/o'brien/docker_data.vhdx"));
        assert!(s.contains("$p='C:/Users/o''brien/docker_data.vhdx'"), "{s}");
        assert!(s.contains("Optimize-VHD -Path $p -Mode Full"));
        assert!(s.contains("compact vdisk"));
    }
}
