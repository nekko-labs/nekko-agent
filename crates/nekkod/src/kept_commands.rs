//! Background commands a chat's Claude Code started, kept running while the
//! daemon restarts (#6391).
//!
//! Claude Code runs a background command as the leader of a session of its own
//! that writes straight to a file, so the command outlives a Claude Code that is
//! killed (one asked to exit ends its commands first). When the daemon stops
//! ([`keep`]) it notes each one as a `background` watch in `agent-watches.json`,
//! then kills Claude Code. The next daemon follows the same process
//! (watches.rs): nothing is run again, and nothing is sent to a model until the
//! command has ended.
//!
//! A Monitor writes to Claude Code itself and cannot outlive it. Nor can any
//! command on Windows, where the daemon's job object ends everything. Those are
//! noted too, so the chat hears that they stopped.
//!
//! A kept command never runs past its own time limit: [`guard`] ends it then,
//! whether or not Nekko was opened again.

use crate::procgroup::Proc;
use nekko_harness::BackgroundCommand;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Claude Code's limits for a background command: what one gets that names
/// none, and the most one can ask for.
const DEFAULT_LIMIT_MS: u64 = 30 * 60_000;
const LONGEST_LIMIT_MS: u64 = 2 * 60 * 60_000;
/// How much of the end of a command's output the chat is told.
const TAIL: u64 = 4_000;
/// How often a kept command is looked at.
pub const LOOK_EVERY_MS: u64 = 15_000;

/// One chat's Claude Code and what it runs.
pub struct Running {
    pub session_id: String,
    pub pid: u32,
    pub commands: Vec<BackgroundCommand>,
    /// Its Monitors: id, name and when each started.
    pub monitors: Vec<nekko_harness::Watcher>,
}

fn limit(c: &BackgroundCommand) -> u64 {
    c.started_at + c.timeout_ms.unwrap_or(DEFAULT_LIMIT_MS).min(LONGEST_LIMIT_MS)
}

fn same_file(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// The chat's background work as watches for the next daemon. `procs` are the
/// commands Claude Code runs now, each with the file it writes to.
pub fn records(running: &Running, procs: &[(Proc, PathBuf)], booted: u64) -> Vec<Value> {
    let now = nekko_js::now_ms();
    let record = |id: &str, name: &str, started: u64, deadline: u64| {
        json!({
            "id": id, "sessionId": running.session_id, "kind": "background", "name": name,
            "prompt": "Carry on with what was waiting for this.",
            "startedAt": started, "nextPollAt": now, "intervalMs": LOOK_EVERY_MS, "deadlineAt": deadline,
            "status": "active", "failures": 0, "booted": booted,
        })
    };
    let mut out = Vec::new();
    for c in &running.commands {
        let mut r = record(&c.id, &c.name, c.started_at, limit(c));
        if let Some(output) = &c.output {
            r["output"] = json!(output);
            if let Some((p, _)) = procs.iter().find(|(_, file)| same_file(file, Path::new(output))) {
                r["pid"] = json!(p.pid);
                r["pidStart"] = json!(p.start);
            }
        }
        out.push(r);
    }
    for m in running.monitors.iter().filter(|m| !running.commands.iter().any(|c| c.id == m.id)) {
        out.push(record(&m.id, &m.name, m.started_at, now));
    }
    out
}

/// The process a watch follows, while it is still that process.
fn process(w: &Value) -> Option<Proc> {
    let pid = i32::try_from(w.get("pid")?.as_i64()?).ok().filter(|p| *p > 1)?;
    crate::procgroup::info(pid).filter(|p| Some(p.start) == w.get("pidStart").and_then(Value::as_u64))
}

/// End the command a watch follows, and all it started. Nothing when it is over.
pub fn stop(w: &Value) {
    if let Some(p) = process(w) {
        crate::procgroup::end_group(p);
    }
}

/// What to tell the chat about a kept command; `None` while it runs.
pub fn news(w: &Value, now: f64) -> Option<String> {
    let late = now >= w.get("deadlineAt").and_then(Value::as_f64).unwrap_or(0.0);
    if process(w).is_some() {
        if !late {
            return None;
        }
        stop(w);
    }
    let name = w.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("A background command");
    let Some(output) = w.get("output").and_then(Value::as_str) else {
        return Some(format!(
            "{name}: stopped when Nekko Agent restarted, because it could not be kept running. Start it again if it is still needed."
        ));
    };
    // The command's session went with the computer's, not by finishing.
    let rebooted = w.get("booted").and_then(Value::as_u64).is_some_and(|at| at.abs_diff(boot_time()) > 5);
    let how = if rebooted {
        "stopped when the computer restarted. Start it again if it is still needed."
    } else if late {
        "stopped, or reached its time limit, while Nekko Agent was not following it."
    } else if w.get("pid").is_none() {
        "ended as Nekko Agent restarted. Its exit status is not known."
    } else {
        "ended. Nekko Agent restarted while it ran, so its exit status is not known."
    };
    let said = match tail(Path::new(output)) {
        Some(t) if t.trim().is_empty() => "It printed nothing.".to_string(),
        Some(t) => format!("All it printed is in {output}. The end of it:\n\n{}", t.trim_end()),
        None => "What it printed is no longer there.".to_string(),
    };
    Some(format!("{name}: {how} {said}"))
}

/// The last [`TAIL`] bytes of a file, from a whole line where there is one.
fn tail(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
    let mut bytes = Vec::new();
    f.take(TAIL).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Some(match text.split_once('\n') {
        Some((_, rest)) if len > TAIL && !rest.trim().is_empty() => rest.to_string(),
        _ => text,
    })
}

/// When the computer started, in seconds since the epoch.
pub fn boot_time() -> u64 {
    sysinfo::System::boot_time()
}

/// The commands `claude` runs in sessions of their own, each with the file its output goes to.
#[cfg(unix)]
pub fn commands_of(claude: u32) -> Vec<(Proc, PathBuf)> {
    let kids: Vec<Proc> = crate::procgroup::children_leading_groups(claude as i32);
    let files = outputs(&kids.iter().map(|p| p.pid).collect::<Vec<_>>());
    kids.into_iter().filter_map(|p| files.iter().find(|(pid, _)| *pid == p.pid).map(|(_, f)| (p, f.clone()))).collect()
}

/// Where each process's standard output goes, when that is a file.
#[cfg(target_os = "linux")]
fn outputs(pids: &[i32]) -> Vec<(i32, PathBuf)> {
    let file = |pid: i32| std::fs::read_link(format!("/proc/{pid}/fd/1")).ok().filter(|f| f.is_file());
    pids.iter().filter_map(|pid| Some((*pid, file(*pid)?))).collect()
}

#[cfg(all(unix, not(target_os = "linux")))]
fn outputs(pids: &[i32]) -> Vec<(i32, PathBuf)> {
    if pids.is_empty() {
        return Vec::new();
    }
    let list = pids.iter().map(i32::to_string).collect::<Vec<_>>().join(",");
    let out = std::process::Command::new("/usr/sbin/lsof")
        .args(["-n", "-P", "-w", "-a", "-d", "1", "-F", "pn", "-p", &list])
        .stdin(std::process::Stdio::null())
        .output();
    out.map(|o| parse_lsof(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// `lsof -F pn`: a `p<pid>` line, then `n<name>` for its file.
#[cfg(all(unix, not(target_os = "linux")))]
fn parse_lsof(text: &str) -> Vec<(i32, PathBuf)> {
    let mut pid = None;
    let mut out = Vec::new();
    for line in text.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse().ok();
        } else if let (Some(p), Some(name)) = (pid, line.strip_prefix('n'))
            && Path::new(name).is_file()
        {
            out.push((p, PathBuf::from(name)));
        }
    }
    out
}

/// End `p` at its time limit if it still runs then, from a process that needs no daemon.
#[cfg(unix)]
pub fn guard(p: &Proc, seconds: u64) {
    use std::os::unix::process::CommandExt;
    // The start time again at every look: a pid reused by something else is left alone.
    const SCRIPT: &str = r#"was=$(ps -o lstart= -p "$1"); end=$(( $(date +%s) + $2 ))
while [ -n "$was" ] && [ "$(ps -o lstart= -p "$1")" = "$was" ]; do
  if [ "$(date +%s)" -ge "$end" ]; then kill -KILL -- "-$1"; exit; fi
  sleep 15
done"#;
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.args(["-c", SCRIPT, "nekko-time-limit", &p.pid.to_string(), &seconds.to_string()]).current_dir("/");
    for io in [std::process::Command::stdin, std::process::Command::stdout, std::process::Command::stderr] {
        io(&mut cmd, std::process::Stdio::null());
    }
    // SAFETY: setsid is async-signal-safe and takes nothing. Out of the daemon's
    // session, or its final sweep would end this too.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    if let Err(e) = cmd.spawn() {
        eprintln!("nekkod: a kept background command has no time limit: {e}");
    }
}

/// The daemon is stopping: note every chat's background work for the next one,
/// and let go of the commands that can carry on.
pub async fn keep(harness: &crate::harness::Harness, profiles: &crate::profiles::Profiles) {
    for running in harness.running_background() {
        let watches = profiles.stores_of(&running.session_id).watches.clone();
        #[cfg(unix)]
        {
            let pid = running.pid;
            // Still our child, not a pid something else has now.
            if crate::procgroup::info(pid as i32).is_none_or(|p| p.ppid != std::process::id() as i32) {
                continue;
            }
            let procs = tokio::task::spawn_blocking(move || commands_of(pid)).await.unwrap_or_default();
            let kept = records(&running, &procs, boot_time());
            if let Err(e) = watches.keep(&running.session_id, kept.clone()).await {
                eprintln!("nekkod: could not keep a chat's background commands: {e}");
                continue;
            }
            // Killed, not asked: a Claude Code that exits by itself ends its commands first.
            crate::procgroup::kill_group(pid as i32);
            let now = nekko_js::now_ms();
            for (p, _) in &procs {
                match kept.iter().find(|r| r["pid"] == json!(p.pid)) {
                    Some(r) => guard(p, r["deadlineAt"].as_u64().unwrap_or(now).saturating_sub(now) / 1000),
                    // A sub-agent's: what would have read it is gone.
                    None => crate::procgroup::end_group(*p),
                }
            }
        }
        #[cfg(not(unix))]
        {
            // The job object ends them: none has an output to come back to.
            let mut lost = records(&running, &[], boot_time());
            for r in &mut lost {
                if let Some(o) = r.as_object_mut() {
                    o.remove("output");
                }
            }
            let _ = watches.keep(&running.session_id, lost).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(output: Option<&str>) -> BackgroundCommand {
        BackgroundCommand {
            id: "t1".into(),
            name: "Wait for CI".into(),
            started_at: 1_000,
            timeout_ms: None,
            output: output.map(str::to_string),
        }
    }

    #[test]
    fn a_command_is_matched_to_its_process_by_the_file_it_writes() {
        let file = std::env::temp_dir().join(format!("nekko-kept-{}.output", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        let p = Proc { pid: 77, ppid: 1, pgid: 77, start: 5 };
        let monitor = nekko_harness::Watcher { id: "m1".into(), name: "Errors".into(), started_at: 2_000 };
        let running = Running {
            session_id: "s".into(),
            pid: 9,
            commands: vec![
                command(file.to_str()),
                BackgroundCommand { id: "t2".into(), ..command(Some("/nope.output")) },
            ],
            monitors: vec![monitor],
        };
        let r = records(&running, &[(p, file.clone())], 42);
        assert_eq!((&r[0]["pid"], &r[0]["pidStart"], &r[0]["booted"]), (&json!(77), &json!(5), &json!(42)));
        assert_eq!(r[0]["deadlineAt"], json!(1_000 + DEFAULT_LIMIT_MS));
        assert!(r[1].get("pid").is_none(), "ended meanwhile: {}", r[1]);
        assert!(r[2].get("output").is_none() && r[2]["id"] == "m1", "{}", r[2]);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_time_limit_is_claude_codes_own_and_never_longer() {
        assert_eq!(limit(&BackgroundCommand { timeout_ms: Some(60_000), ..command(None) }), 61_000);
        assert_eq!(limit(&BackgroundCommand { timeout_ms: Some(u64::MAX), ..command(None) }), 1_000 + LONGEST_LIMIT_MS);
    }

    #[test]
    fn the_news_says_how_it_ended_and_quotes_the_end_of_its_output() {
        let file = std::env::temp_dir().join(format!("nekko-kept-news-{}.output", std::process::id()));
        std::fs::write(&file, format!("{}\nready 6387\n", "waiting\n".repeat(2_000))).unwrap();
        // A pid that is not the recorded process: whatever it is now is left alone.
        let w = json!({ "name": "Wait for CI", "output": file, "pid": std::process::id(), "pidStart": 1,
            "deadlineAt": 10.0, "booted": boot_time() });
        let said = news(&w, 5.0).unwrap();
        assert!(said.starts_with("Wait for CI: ended.") && said.ends_with("ready 6387"), "{said}");
        assert!(said.len() < TAIL as usize + 400, "{}", said.len());
        assert!(news(&w, 11.0).unwrap().contains("time limit"));
        let rebooted = json!({ "name": "x", "output": file, "pid": 2, "pidStart": 1, "deadlineAt": 10.0, "booted": 1 });
        assert!(news(&rebooted, 5.0).unwrap().contains("the computer restarted"));
        assert!(news(&json!({ "name": "Errors", "deadlineAt": 0 }), 5.0).unwrap().contains("could not be kept"));
        let _ = std::fs::remove_file(file);
    }

    #[cfg(all(unix, not(target_os = "linux")))]
    #[test]
    fn lsof_names_each_process_and_its_file() {
        let me = std::env::current_exe().unwrap();
        let text = format!("p12\nf1\nn->0xc99d\np13\nf1\nn{}\n", me.display());
        assert_eq!(parse_lsof(&text), [(13, me)]);
    }
}
