//! Settings → Storage, "Made by agents outside Nekko" (#5401): folders and
//! Docker data that chats' commands created outside Nekko's own folder, found
//! by reading each chat's command log (`sessions/<id>.commands.log`, which
//! every provider's commands reach) with fixed rules, no model.
//! (`storage:agentItems`, `storage:removeAgentItem`.)
//!
//! A rule fires on a command that makes something (`git worktree add`, `git
//! clone`, `docker volume create`, `docker run -v name:…`, `docker build -t`,
//! `docker pull`), or on a folder in the system temp folder that a command
//! names. What it found is then checked against what exists now. Only Docker
//! data and folders inside the system temp folder can be removed here; any
//! other folder is shown, never removed, since a clone may be the user's own
//! project.

use crate::storage_devtools::run;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const CHANNELS: &[&str] = &["storage:agentItems", "storage:removeAgentItem"];

/// A chat active this recently keeps what it made "in use".
const RECENT_CHAT: Duration = Duration::from_secs(7 * 24 * 3600);
/// A folder written this recently is in use, whatever its chat.
const RECENT_WRITE: Duration = Duration::from_secs(3 * 24 * 3600);
/// Folders in the system temp folder that an agent app keeps for itself (Claude Code's task output), not leftovers.
const TOOL_TEMP: &[&str] = &["claude"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    Folder,
    Volume,
    Image,
    Container,
}

impl Kind {
    fn id(self) -> &'static str {
        match self {
            Kind::Folder => "folder",
            Kind::Volume => "volume",
            Kind::Image => "image",
            Kind::Container => "container",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "folder" => Kind::Folder,
            "volume" => Kind::Volume,
            "image" => Kind::Image,
            "container" => Kind::Container,
            _ => return None,
        })
    }
}

/// One thing a command made or used.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hit {
    pub kind: Kind,
    pub name: String,
    /// `true` when the command made it; `false` when it only named a temp folder or used an image.
    pub created: bool,
}

/// What the rules need to resolve a path: the system temp folder and home.
pub struct Places {
    pub temp: PathBuf,
    pub home: Option<PathBuf>,
}

impl Places {
    pub fn here() -> Self {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        Places { temp: std::env::temp_dir(), home }
    }
}

/// Split a command line into its commands (`&&`, `||`, `;`, `|`, `&`, newlines) outside quotes.
fn segments(line: &str) -> Vec<String> {
    let (mut out, mut cur, mut quote) = (Vec::new(), String::new(), None::<char>);
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => {
                quote = None;
                cur.push(c);
            }
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                cur.push(c);
            }
            (None, '&' | '|' | ';' | '\n') => {
                if matches!(chars.peek(), Some('&' | '|')) {
                    chars.next();
                }
                out.push(std::mem::take(&mut cur));
            }
            (None, c) => cur.push(c),
        }
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Words of one command, quotes removed. Backslashes are kept (Windows paths).
fn words(cmd: &str) -> Vec<String> {
    let (mut out, mut cur, mut quote, mut any) = (Vec::new(), String::new(), None::<char>, false);
    for c in cmd.chars() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                any = true;
            }
            (None, c) if c.is_whitespace() => {
                if !cur.is_empty() || any {
                    out.push(std::mem::take(&mut cur));
                }
                any = false;
            }
            (None, c) => cur.push(c),
        }
    }
    if !cur.is_empty() || any {
        out.push(cur);
    }
    out
}

fn is_absolute(p: &str) -> bool {
    let b = p.as_bytes();
    p.starts_with('/')
        || p.starts_with('\\')
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
}

/// A path word made absolute: `~`, the temp variables, and relative to `cwd`. `None` when it can't be.
fn resolve(word: &str, cwd: Option<&Path>, places: &Places) -> Option<PathBuf> {
    let temp = places.temp.to_string_lossy();
    let mut w = word.to_string();
    for var in ["%TEMP%", "%TMP%", "$env:TEMP", "$env:TMP", "${TMPDIR}", "$TMPDIR", "$TEMP"] {
        if w.get(..var.len()).is_some_and(|head| head.eq_ignore_ascii_case(var)) {
            w = format!("{}{}", temp.trim_end_matches(['\\', '/']), &w[var.len()..]);
            break;
        }
    }
    if let Some(rest) = w.strip_prefix('~') {
        let home = places.home.as_ref()?;
        return Some(home.join(rest.trim_start_matches(['/', '\\'])));
    }
    if is_absolute(&w) {
        return Some(PathBuf::from(w));
    }
    if w.starts_with('$') || w.starts_with('%') || w.contains("://") || w.is_empty() {
        return None;
    }
    cwd.map(|c| c.join(w))
}

fn lexical_clean(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

/// The folder directly inside the system temp folder that `p` is in, when it is.
fn temp_child(p: &Path, temp: &Path) -> Option<PathBuf> {
    let p = lexical_clean(p);
    let (ps, ts) = (p.to_string_lossy().replace('\\', "/"), temp.to_string_lossy().replace('\\', "/"));
    let ts = ts.trim_end_matches('/');
    let same = if cfg!(windows) || ts.contains(':') {
        ps.get(..ts.len()).is_some_and(|head| head.eq_ignore_ascii_case(ts))
    } else {
        ps.starts_with(ts)
    };
    if !same || ps.as_bytes().get(ts.len()) != Some(&b'/') {
        return None;
    }
    let first = ps[ts.len() + 1..].split('/').next().filter(|s| !s.is_empty() && *s != "." && *s != "..")?;
    Some(temp.join(first))
}

fn volume_name(s: &str) -> bool {
    let mut cs = s.chars();
    cs.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && s.len() > 1
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn image_name(s: &str) -> Option<String> {
    let ok = !s.is_empty()
        && !s.starts_with('-')
        && !s.contains("${")
        && !s.starts_with('$')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '/' | ':' | '@'));
    if !ok {
        return None;
    }
    let last = s.rsplit('/').next().unwrap_or(s);
    Some(if last.contains(':') || s.contains('@') { s.to_string() } else { format!("{s}:latest") })
}

/// `docker run`/`create` options that take a value.
const RUN_VALUE_OPTS: &[&str] = &[
    "-v",
    "--volume",
    "--mount",
    "--name",
    "-e",
    "--env",
    "--env-file",
    "-p",
    "--publish",
    "-w",
    "--workdir",
    "-u",
    "--user",
    "--network",
    "--net",
    "--memory",
    "-m",
    "--memory-swap",
    "--cpus",
    "--entrypoint",
    "--label",
    "-l",
    "--platform",
    "-h",
    "--hostname",
    "--add-host",
    "--restart",
    "--shm-size",
    "--ulimit",
    "--gpus",
    "--cap-add",
    "--cap-drop",
    "--device",
    "--dns",
    "--log-driver",
    "--log-opt",
    "--pull",
    "--security-opt",
    "--tmpfs",
    "--cidfile",
    "--stop-signal",
    "--stop-timeout",
    "--health-cmd",
    "--ipc",
    "--pid",
    "--runtime",
    "--cpuset-cpus",
    "--expose",
    "--link",
    "--volumes-from",
    "--group-add",
];

fn docker_hits(args: &[String], out: &mut Vec<Hit>) {
    let mut i = 0;
    let mut sub: Vec<&str> = Vec::new();
    while i < args.len() && sub.len() < 2 {
        let a = args[i].as_str();
        if a.starts_with('-') {
            // Global options with a value (`--context x`, `-H host`).
            if matches!(a, "--context" | "-c" | "-H" | "--host" | "--config" | "--log-level") {
                i += 1;
            }
        } else {
            sub.push(a);
            if !matches!(a, "container" | "image" | "volume" | "buildx") || sub.len() == 2 {
                i += 1;
                break;
            }
        }
        i += 1;
    }
    let rest = &args[i.min(args.len())..];
    let verb = match sub.as_slice() {
        ["container", v] | ["image", v] | ["buildx", v] => *v,
        ["volume", "create"] => "volume-create",
        [v] => *v,
        _ => return,
    };
    match verb {
        "run" | "create" => {
            let mut j = 0;
            while j < rest.len() {
                let a = rest[j].as_str();
                let (opt, inline) = match a.split_once('=') {
                    Some((o, v)) if o.starts_with("--") => (o, Some(v.to_string())),
                    _ => (a, None),
                };
                if RUN_VALUE_OPTS.contains(&opt) {
                    let value = inline.or_else(|| {
                        j += 1;
                        rest.get(j).cloned()
                    });
                    if let Some(v) = value {
                        match opt {
                            "-v" | "--volume" => {
                                if let Some(src) = v.split(':').next().filter(|s| volume_name(s)) {
                                    out.push(Hit { kind: Kind::Volume, name: src.to_string(), created: true });
                                }
                            }
                            "--mount" => {
                                let field = |k: &str| v.split(',').find_map(|f| f.strip_prefix(k)).map(str::to_string);
                                let bind = v.split(',').any(|f| f == "type=bind");
                                if let Some(src) =
                                    field("source=").or_else(|| field("src=")).filter(|s| !bind && volume_name(s))
                                {
                                    out.push(Hit { kind: Kind::Volume, name: src, created: true });
                                }
                            }
                            "--name" if volume_name(&v) => {
                                out.push(Hit { kind: Kind::Container, name: v, created: true })
                            }
                            _ => {}
                        }
                    }
                } else if !a.starts_with('-') {
                    if let Some(img) = image_name(a) {
                        out.push(Hit { kind: Kind::Image, name: img, created: false });
                    }
                    break;
                }
                j += 1;
            }
        }
        "volume-create" => {
            if let Some(n) = rest.iter().find(|a| !a.starts_with('-')).filter(|n| volume_name(n)) {
                out.push(Hit { kind: Kind::Volume, name: n.clone(), created: true });
            }
        }
        "build" => {
            let mut j = 0;
            while j < rest.len() {
                let a = rest[j].as_str();
                let tag = match a {
                    "-t" | "--tag" => {
                        j += 1;
                        rest.get(j).cloned()
                    }
                    _ => a.strip_prefix("--tag=").map(str::to_string),
                };
                if let Some(img) = tag.as_deref().and_then(image_name) {
                    out.push(Hit { kind: Kind::Image, name: img, created: true });
                }
                j += 1;
            }
        }
        "pull" => {
            if let Some(img) = rest.iter().find(|a| !a.starts_with('-')).and_then(|a| image_name(a)) {
                out.push(Hit { kind: Kind::Image, name: img, created: false });
            }
        }
        _ => {}
    }
}

/// Value-taking options of `git clone` and `git worktree add`.
const CLONE_VALUE_OPTS: &[&str] = &[
    "-b",
    "--branch",
    "--depth",
    "-o",
    "--origin",
    "-c",
    "--config",
    "--reference",
    "--separate-git-dir",
    "--filter",
    "-j",
    "--jobs",
    "--template",
    "-u",
    "--upload-pack",
    "--shallow-since",
    "--shallow-exclude",
];
const WORKTREE_VALUE_OPTS: &[&str] = &["-b", "-B", "--reason", "--orphan"];

fn git_hits(args: &[String], cwd: Option<&Path>, places: &Places, out: &mut Vec<Hit>) {
    let mut base = cwd.map(Path::to_path_buf);
    let mut i = 0;
    while i < args.len() && args[i].starts_with('-') {
        if args[i] == "-C" {
            base = args.get(i + 1).and_then(|d| resolve(d, base.as_deref(), places));
            i += 1;
        } else if args[i] == "-c" {
            i += 1;
        }
        i += 1;
    }
    let positional = |rest: &[String], value_opts: &[&str]| -> Vec<String> {
        let mut out = Vec::new();
        let mut j = 0;
        while j < rest.len() {
            let a = &rest[j];
            if a == "--" {
                out.extend(rest[j + 1..].iter().cloned());
                break;
            }
            if a.starts_with('-') {
                if value_opts.contains(&a.as_str()) {
                    j += 1;
                }
            } else {
                out.push(a.clone());
            }
            j += 1;
        }
        out
    };
    let folder = |p: &str, out: &mut Vec<Hit>| {
        if let Some(path) = resolve(p, base.as_deref(), places) {
            out.push(Hit {
                kind: Kind::Folder,
                name: lexical_clean(&path).to_string_lossy().into_owned(),
                created: true,
            });
        }
    };
    match args.get(i).map(String::as_str) {
        Some("clone") => {
            let pos = positional(&args[i + 1..], CLONE_VALUE_OPTS);
            let dir = match pos.as_slice() {
                [_, dir, ..] => Some(dir.clone()),
                [url] => url
                    .trim_end_matches(['/', '\\'])
                    .rsplit(['/', '\\', ':'])
                    .next()
                    .map(|n| n.trim_end_matches(".git").to_string()),
                _ => None,
            };
            if let Some(d) = dir.filter(|d| !d.is_empty()) {
                folder(&d, out);
            }
        }
        Some("worktree") if args.get(i + 1).map(String::as_str) == Some("add") => {
            if let Some(p) = positional(&args[i + 2..], WORKTREE_VALUE_OPTS).first() {
                folder(p, out);
            }
        }
        _ => {}
    }
}

/// What one logged command line made or named, tracking `cd` within the line.
pub fn parse_line(line: &str, places: &Places) -> Vec<Hit> {
    let mut out = Vec::new();
    let mut cwd: Option<PathBuf> = None;
    for seg in segments(line) {
        let mut w = words(&seg);
        while w.first().is_some_and(|a| matches!(a.as_str(), "sudo" | "time" | "nohup" | "exec" | "call")) {
            w.remove(0);
        }
        let Some(first) = w.first().map(|s| s.to_ascii_lowercase()) else { continue };
        let program = first.rsplit(['/', '\\']).next().unwrap_or(&first).trim_end_matches(".exe").to_string();
        match program.as_str() {
            "cd" | "pushd" | "set-location" | "sl" | "chdir" => {
                let target = w[1..].iter().find(|a| !a.starts_with('-') && !a.eq_ignore_ascii_case("/d"));
                if let Some(p) = target.and_then(|t| resolve(t, cwd.as_deref(), places)) {
                    cwd = Some(lexical_clean(&p));
                }
            }
            "git" => git_hits(&w[1..], cwd.as_deref(), places, &mut out),
            "docker" | "podman" => docker_hits(&w[1..], &mut out),
            _ => {}
        }
        // A folder in the system temp folder that this command names.
        for word in &w[1..] {
            let word = word.split_once('=').map_or(word.as_str(), |(_, v)| v);
            if let Some(child) = resolve(word, cwd.as_deref(), places).and_then(|p| temp_child(&p, &places.temp)) {
                out.push(Hit { kind: Kind::Folder, name: child.to_string_lossy().into_owned(), created: false });
            }
        }
    }
    // A folder the line made inside temp counts as made there.
    let made: Vec<String> =
        out.iter().filter(|h| h.kind == Kind::Folder && h.created).map(|h| h.name.clone()).collect();
    out.retain(|h| h.created || h.kind != Kind::Folder || !made.contains(&h.name));
    out.sort();
    out.dedup();
    out
}

/// Every hit in one chat's command log (the `$ ` lines).
fn parse_log(path: &Path, places: &Places) -> Vec<Hit> {
    let Ok(f) = std::fs::File::open(path) else { return Vec::new() };
    let mut hits = Vec::new();
    for line in std::io::BufReader::new(f).split(b'\n').map_while(Result::ok) {
        if let Some(cmd) = line.strip_prefix(b"$ ") {
            hits.extend(parse_line(&String::from_utf8_lossy(cmd), places));
        }
    }
    hits.sort();
    hits.dedup();
    hits
}

type LogKey = (SystemTime, u64);
type ParsedLogs = HashMap<PathBuf, (LogKey, Vec<Hit>)>;
static PARSED: Mutex<Option<ParsedLogs>> = Mutex::new(None);

/// Hits per chat id, from every command log in `sessions`. A log is parsed again only when it changed.
fn scan_logs(sessions: &Path, places: &Places) -> BTreeMap<String, (SystemTime, Vec<Hit>)> {
    let mut cache = PARSED.lock().unwrap_or_else(|e| e.into_inner());
    let cache = cache.get_or_insert_with(HashMap::new);
    let mut out = BTreeMap::new();
    let mut seen = Vec::new();
    for e in std::fs::read_dir(sessions).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".commands.log") else { continue };
        let Ok(meta) = e.metadata() else { continue };
        let key = (meta.modified().unwrap_or(UNIX_EPOCH), meta.len());
        let path = e.path();
        let hits = match cache.get(&path) {
            Some((k, h)) if *k == key => h.clone(),
            _ => {
                let h = parse_log(&path, places);
                cache.insert(path.clone(), (key, h.clone()));
                h
            }
        };
        seen.push(path);
        if !hits.is_empty() {
            out.insert(id.to_string(), (key.0, hits));
        }
    }
    cache.retain(|p, _| seen.contains(p));
    out
}

/// What Docker holds now, by kind and name: `(bytes, in use)`.
#[derive(Default)]
pub struct DockerNow {
    pub items: HashMap<(Kind, String), (u64, bool)>,
}

pub fn parse_docker_df(json_text: &str) -> DockerNow {
    let mut now = DockerNow::default();
    let Some(v) = json_text.lines().find_map(|l| serde_json::from_str::<Value>(l.trim()).ok()) else { return now };
    let size = |v: &Value, k: &str| {
        v[k].as_str()
            .and_then(|s| crate::storage_devtools::parse_size(s.split_whitespace().next().unwrap_or("")))
            .unwrap_or(0)
    };
    let count = |v: &Value, k: &str| v[k].as_u64().or_else(|| v[k].as_str()?.trim().parse().ok()).unwrap_or(0);
    for vol in v["Volumes"].as_array().into_iter().flatten() {
        if let Some(n) = vol["Name"].as_str() {
            now.items.insert((Kind::Volume, n.to_string()), (size(vol, "Size"), count(vol, "Links") > 0));
        }
    }
    for img in v["Images"].as_array().into_iter().flatten() {
        let (repo, tag) = (img["Repository"].as_str().unwrap_or(""), img["Tag"].as_str().unwrap_or(""));
        if repo.is_empty() || repo == "<none>" {
            continue;
        }
        let name = format!("{repo}:{}", if tag.is_empty() || tag == "<none>" { "latest" } else { tag });
        now.items.insert((Kind::Image, name), (size(img, "Size"), count(img, "Containers") > 0));
    }
    for c in v["Containers"].as_array().into_iter().flatten() {
        let running =
            c["State"].as_str() == Some("running") || c["Status"].as_str().is_some_and(|s| s.starts_with("Up"));
        for n in c["Names"].as_str().unwrap_or("").split(',').map(str::trim).filter(|n| !n.is_empty()) {
            now.items.insert((Kind::Container, n.to_string()), (size(c, "Size"), running));
        }
    }
    now
}

fn docker_now() -> Option<DockerNow> {
    let docker = nekko_acp::proc::which("docker")?;
    // `-v` walks every volume; give it longer than the plain figures.
    let out = run(&docker, &["system", "df", "-v", "--format", "{{json .}}"], Duration::from_secs(60)).ok()?;
    Some(parse_docker_df(&String::from_utf8_lossy(&out)))
}

fn ms(t: SystemTime) -> f64 {
    t.duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

/// A chat's title and when it was last active, by id.
pub type Chats = HashMap<String, (String, f64)>;

/// The items found, checked against what exists now. Pure but for the folder reads.
pub fn items(
    found: &BTreeMap<String, (SystemTime, Vec<Hit>)>,
    chats: &Chats,
    docker: Option<&DockerNow>,
    places: &Places,
    skip_folders: &[PathBuf],
    now: SystemTime,
) -> Vec<Value> {
    // One entry per thing, with every chat that made or used it.
    type Users = Vec<(String, f64)>;
    let mut by: BTreeMap<(Kind, String), (bool, Users)> = BTreeMap::new();
    for (chat, (seen, hits)) in found {
        for h in hits {
            let e = by.entry((h.kind, h.name.clone())).or_insert((false, Vec::new()));
            e.0 |= h.created;
            e.1.push((chat.clone(), ms(*seen)));
        }
    }
    let now_ms = ms(now);
    let mut out = Vec::new();
    for ((kind, name), (created, users)) in by {
        let (bytes, mut in_use, mut reason, removable) = match kind {
            Kind::Folder => {
                let p = PathBuf::from(&name);
                let Ok(meta) = std::fs::symlink_metadata(&p) else { continue };
                if !meta.is_dir() || skip_folders.iter().any(|s| p.starts_with(s) || s.starts_with(&p)) {
                    continue;
                }
                let in_temp = temp_child(&p, &places.temp).is_some_and(|c| c == p);
                let leaf = p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
                if in_temp && TOOL_TEMP.contains(&leaf.as_str()) {
                    continue;
                }
                let bytes = crate::storage::dir_size(&p);
                if bytes == 0 {
                    continue;
                }
                let recent = meta.modified().is_ok_and(|m| now.duration_since(m).unwrap_or_default() < RECENT_WRITE);
                (bytes, recent, recent.then_some("written"), in_temp)
            }
            _ => {
                let Some((bytes, used)) = docker.and_then(|d| d.items.get(&(kind, name.clone()))).copied() else {
                    continue;
                };
                (bytes, used, used.then_some(if kind == Kind::Container { "running" } else { "attached" }), true)
            }
        };
        let chats: Vec<Value> = users
            .iter()
            .map(|(id, seen)| {
                let (title, active) = chats.get(id).cloned().unwrap_or_default();
                json!({ "id": id, "title": title, "lastActive": active.max(*seen) })
            })
            .collect();
        if !in_use
            && chats.iter().any(|c| now_ms - c["lastActive"].as_f64().unwrap_or(0.0) < RECENT_CHAT.as_millis() as f64)
        {
            in_use = true;
            reason = Some("recent-chat");
        }
        out.push(json!({
            "kind": kind.id(),
            "name": name,
            "bytes": bytes,
            "created": created,
            "inUse": in_use,
            "reason": reason,
            "removable": removable && !in_use,
            "chats": chats,
        }));
    }
    out.sort_by(|a, b| b["bytes"].as_u64().cmp(&a["bytes"].as_u64()));
    out
}

fn measure(ctx: &crate::routes::Ctx) -> Value {
    let (_, stores) = ctx.profiles.active_stores();
    let places = Places::here();
    let found = scan_logs(stores.sessions.dir(), &places);
    let chats: Chats = stores
        .sessions
        .summaries()
        .into_iter()
        .filter_map(|s| {
            let id = s.get("id")?.as_str()?.to_string();
            let title = s.get("title").and_then(Value::as_str).unwrap_or("").to_string();
            let at = s.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0);
            Some((id, (title, at)))
        })
        .collect();
    let settings = stores.settings.store.shared();
    // Worktrees have their own row; Nekko's own folder is counted already.
    let mut skip: Vec<PathBuf> =
        crate::worktrees::inventory(&settings).into_iter().map(|c| PathBuf::from(c.root)).collect();
    skip.push(ctx.machine_dir.dir().to_path_buf());
    let docker = docker_now();
    let list = items(&found, &chats, docker.as_ref(), &places, &skip, SystemTime::now());
    json!({ "items": list, "dockerChecked": docker.is_some(), "chatsRead": found.len(), "measuredAt": ms(SystemTime::now()) })
}

/// Delete a folder only when it sits directly in the (canonical) temp folder and is not a link.
fn remove_temp_folder(path: &Path, temp: &Path) -> Result<(), String> {
    let refuse = || "Only a folder directly in the system temp folder is removed here.".to_string();
    let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(refuse());
    }
    let temp = std::fs::canonicalize(temp).map_err(|e| e.to_string())?;
    let real = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if real.parent() != Some(temp.as_path()) {
        return Err(refuse());
    }
    std::fs::remove_dir_all(&real).map_err(|e| format!("Could not remove {}: {e}", path.display()))
}

fn remove(ctx: &crate::routes::Ctx, kind: Kind, name: &str) -> Result<u64, String> {
    let fresh = measure(ctx);
    let item = fresh["items"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|i| i["kind"] == kind.id() && i["name"] == name)
        .cloned()
        .ok_or("That isn't on the list any more.")?;
    if item["removable"] != true {
        return Err("That is in use, or Nekko doesn't remove it.".into());
    }
    let bytes = item["bytes"].as_u64().unwrap_or(0);
    match kind {
        Kind::Folder => remove_temp_folder(Path::new(name), &Places::here().temp)?,
        _ => {
            let docker = nekko_acp::proc::which("docker").ok_or("Docker isn't installed here.")?;
            let args: Vec<&str> = match kind {
                Kind::Volume => vec!["volume", "rm", name],
                Kind::Image => vec!["image", "rm", name],
                _ => vec!["container", "rm", name],
            };
            run(&docker, &args, Duration::from_secs(120))?;
        }
    }
    Ok(bytes)
}

pub async fn route(ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let ctx = ctx.clone();
    let first = args.first().cloned().unwrap_or(Value::Null);
    let channel = channel.to_string();
    tokio::task::spawn_blocking(move || match channel.as_str() {
        "storage:agentItems" => Ok(measure(&ctx)),
        "storage:removeAgentItem" => {
            let kind = first["kind"].as_str().and_then(Kind::parse).ok_or("Nekko doesn't remove that.")?;
            let name = first["name"].as_str().filter(|n| !n.is_empty()).ok_or("Nekko doesn't remove that.")?;
            remove(&ctx, kind, name).map(|freed| json!({ "freed": freed }))
        }
        _ => Err(format!("Unknown channel {channel}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn places() -> Places {
        if cfg!(windows) {
            Places { temp: PathBuf::from(r"C:\Users\me\AppData\Local\Temp"), home: Some(PathBuf::from(r"C:\Users\me")) }
        } else {
            Places { temp: PathBuf::from("/tmp"), home: Some(PathBuf::from("/home/me")) }
        }
    }

    /// Needs Docker running: `cargo test -p nekkod --bin nekkod live_docker -- --ignored`.
    #[test]
    #[ignore]
    fn live_docker_volume_is_listed_unused_then_removed() {
        let docker = nekko_acp::proc::which("docker").expect("docker");
        let name = format!("nekko-footprints-probe-{}", std::process::id());
        run(&docker, &["volume", "create", &name], Duration::from_secs(60)).unwrap();
        let now = docker_now().expect("docker answered");
        assert_eq!(now.items.get(&(Kind::Volume, name.clone())), Some(&(0, false)));
        run(&docker, &["volume", "rm", &name], Duration::from_secs(60)).unwrap();
        assert!(!docker_now().unwrap().items.contains_key(&(Kind::Volume, name)));
    }

    fn names(hits: &[Hit], kind: Kind) -> Vec<String> {
        hits.iter().filter(|h| h.kind == kind).map(|h| h.name.clone()).collect()
    }

    #[test]
    fn docker_volumes_containers_and_images_a_command_makes() {
        let p = places();
        let h = parse_line(
            "docker run --rm --name swift-build -v nekko-swift-cache:/root/.cache -v \"$PWD:/repo\" --mount source=nekko-swift-build,target=/b -w /repo swift:6.1-noble swift test",
            &p,
        );
        assert_eq!(names(&h, Kind::Volume), vec!["nekko-swift-build", "nekko-swift-cache"]);
        assert_eq!(names(&h, Kind::Container), vec!["swift-build"]);
        assert_eq!(names(&h, Kind::Image), vec!["swift:6.1-noble"]);
        assert!(h.iter().find(|x| x.kind == Kind::Image).is_some_and(|x| !x.created), "running an image uses it");
        let h = parse_line(
            "docker volume create nekko-swift-usage && docker build -t nekko/ci . && docker pull ubuntu",
            &p,
        );
        assert_eq!(names(&h, Kind::Volume), vec!["nekko-swift-usage"]);
        assert_eq!(names(&h, Kind::Image), vec!["nekko/ci:latest", "ubuntu:latest"]);
        // A bind mount, a path, an anonymous volume and an unexpanded variable are not named volumes.
        let h = parse_line(
            "docker run -v /data:/d -v C:\\x:/x -v /cache --mount type=bind,source=src,target=/s ${IMAGE}",
            &p,
        );
        assert!(names(&h, Kind::Volume).is_empty() && names(&h, Kind::Image).is_empty(), "{h:?}");
    }

    #[test]
    fn folders_from_clones_and_worktrees_follow_cd() {
        let p = places();
        let root = if cfg!(windows) { r"C:\code\app" } else { "/code/app" };
        let h = parse_line(
            &format!(
                "cd \"{root}\" && git worktree add -b feat .worktrees/feat main && git clone https://github.com/a/tool.git"
            ),
            &p,
        );
        let want: Vec<String> = [".worktrees/feat", "tool"]
            .iter()
            .map(|r| lexical_clean(&Path::new(root).join(r)).to_string_lossy().into_owned())
            .collect();
        let mut got = names(&h, Kind::Folder);
        got.sort();
        let mut want = want;
        want.sort();
        assert_eq!(got, want);
        // Without a known folder a relative path is not guessed.
        assert!(names(&parse_line("git clone https://x/y.git", &p), Kind::Folder).is_empty());
    }

    #[test]
    fn a_temp_folder_a_command_names_is_found_once() {
        let p = places();
        let (line, want) = if cfg!(windows) {
            (
                r#"git -C "%TEMP%\ios-next-up" status & dir C:\Users\me\AppData\Local\Temp\ios-next-up\target"#,
                r"C:\Users\me\AppData\Local\Temp\ios-next-up",
            )
        } else {
            ("cd $TMPDIR/ios-next-up && cargo build", "/tmp/ios-next-up")
        };
        let h = parse_line(line, &p);
        assert_eq!(names(&h, Kind::Folder), vec![want.to_string()]);
        assert!(!h[0].created);
        // The temp folder itself, or a path out of it, is not a child.
        assert!(parse_line("ls $TMPDIR", &p).is_empty());
        assert!(names(&parse_line("cd $TMPDIR/../x", &p), Kind::Folder).is_empty());
    }

    #[test]
    fn segments_and_words_respect_quotes() {
        assert_eq!(segments("a && b | c; d & e"), vec!["a", "b", "c", "d", "e"]);
        assert_eq!(segments("echo \"a && b\" && c"), vec!["echo \"a && b\"", "c"]);
        assert_eq!(words("git clone 'x y' \"\""), vec!["git", "clone", "x y", ""]);
        assert_eq!(words(r"cd C:\a\b"), vec!["cd", r"C:\a\b"]);
        // Words with characters wider than a byte, anywhere a variable is checked for.
        assert!(parse_line("echo ✓✓✓ é $TEMPé ✓$TMPDIR", &places()).is_empty());
    }

    #[test]
    fn only_a_real_folder_directly_in_temp_is_removed() {
        let root = std::env::temp_dir().join(format!("nekko-footprints-rm-{}", std::process::id()));
        let temp = root.join("Temp");
        let (leftover, nested, outside) =
            (temp.join("ios-next-up"), temp.join("keep").join("inner"), root.join("code"));
        for d in [&leftover, &nested, &outside] {
            std::fs::create_dir_all(d.join("sub")).unwrap();
            std::fs::write(d.join("sub").join("f"), b"x").unwrap();
        }
        assert!(remove_temp_folder(&nested, &temp).is_err(), "deeper than one level");
        assert!(remove_temp_folder(&outside, &temp).is_err(), "outside temp");
        assert!(remove_temp_folder(&temp.join("..").join("code"), &temp).is_err(), "out of temp through ..");
        assert!(remove_temp_folder(&temp, &temp).is_err(), "temp itself");
        // A link in temp to a folder elsewhere is refused, and what it points at is kept.
        let link = temp.join("link");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside, &link).is_ok();
        #[cfg(windows)]
        let linked = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .is_ok_and(|o| o.status.success());
        if linked {
            assert!(remove_temp_folder(&link, &temp).is_err(), "a link");
            assert!(outside.join("sub").join("f").exists());
        }
        remove_temp_folder(&leftover, &temp).unwrap();
        assert!(!leftover.exists());
        assert!(nested.exists() && outside.join("sub").join("f").exists());
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn docker_df_gives_sizes_and_use() {
        let df = r#"{"Images":[{"Containers":"0","Repository":"swift","Tag":"6.1-noble","Size":"4.48GB"},{"Containers":"1","Repository":"<none>","Tag":"<none>","Size":"1GB"}],"Containers":[{"Names":"swift-build","State":"exited","Size":"12kB (virtual 4.48GB)"}],"Volumes":[{"Name":"nekko-swift-cache","Links":"0","Size":"617.9MB"},{"Name":"db","Links":"1","Size":"50MB"}],"BuildCache":[]}"#;
        let d = parse_docker_df(df);
        assert_eq!(d.items[&(Kind::Image, "swift:6.1-noble".into())], (4_480_000_000, false));
        assert_eq!(d.items[&(Kind::Volume, "nekko-swift-cache".into())], (617_900_000, false));
        assert_eq!(d.items[&(Kind::Volume, "db".into())], (50_000_000, true));
        assert_eq!(d.items[&(Kind::Container, "swift-build".into())], (12_000, false));
        assert_eq!(d.items.len(), 4);
    }

    #[test]
    fn items_say_what_is_in_use_and_only_temp_folders_and_docker_data_are_removable() {
        let root = std::env::temp_dir().join(format!("nekko-footprints-{}", std::process::id()));
        let temp = root.join("Temp");
        let (clone, own) = (temp.join("ios-next-up"), root.join("code").join("tool"));
        for d in [&clone, &own] {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join("f"), vec![0u8; 10]).unwrap();
        }
        let places = Places { temp: temp.clone(), home: None };
        let old = SystemTime::now() - Duration::from_secs(30 * 24 * 3600);
        let hit = |kind, name: &Path, created| Hit { kind, name: name.to_string_lossy().into_owned(), created };
        let mut found = BTreeMap::new();
        found.insert("s_old".to_string(), (old, vec![hit(Kind::Folder, &clone, false), hit(Kind::Folder, &own, true)]));
        found.insert(
            "s_new".to_string(),
            (
                old,
                vec![
                    Hit { kind: Kind::Volume, name: "nekko-swift-cache".into(), created: true },
                    Hit { kind: Kind::Volume, name: "gone".into(), created: true },
                ],
            ),
        );
        let mut chats = Chats::new();
        chats.insert("s_old".into(), ("iOS next up".into(), ms(old)));
        chats.insert("s_new".into(), ("Swift tests".into(), ms(SystemTime::now())));
        let mut docker = DockerNow::default();
        docker.items.insert((Kind::Volume, "nekko-swift-cache".into()), (617, false));
        // Thirty days on, the folders were written long ago.
        let later = SystemTime::now() + Duration::from_secs(30 * 24 * 3600);
        let list = items(&found, &chats, Some(&docker), &places, &[], later);
        let get =
            |name: &str| list.iter().find(|i| i["name"].as_str().is_some_and(|n| n.ends_with(name))).cloned().unwrap();
        assert_eq!(get("ios-next-up")["removable"], true);
        assert_eq!(get("ios-next-up")["chats"][0]["title"], "iOS next up");
        assert_eq!(get("tool")["removable"], false, "a folder outside temp is shown, never removed");
        // The volume's chat was active "today", which from `later` is 30 days ago: not recent any more.
        assert_eq!(get("nekko-swift-cache")["removable"], true);
        assert!(list.iter().all(|i| i["name"] != "gone"), "what no longer exists is left out");
        // Seen from now, the Swift chat is recent: its volume is in use.
        let list = items(&found, &chats, Some(&docker), &places, &[], SystemTime::now());
        let vol = list.iter().find(|i| i["name"] == "nekko-swift-cache").unwrap();
        assert_eq!(
            (vol["inUse"].clone(), vol["reason"].clone(), vol["removable"].clone()),
            (json!(true), json!("recent-chat"), json!(false))
        );
        // A folder a worktree list covers is skipped.
        let list = items(&found, &chats, None, &places, std::slice::from_ref(&own), later);
        assert!(list.iter().all(|i| !i["name"].as_str().unwrap().ends_with("tool")));
        let _ = std::fs::remove_dir_all(root);
    }
}
