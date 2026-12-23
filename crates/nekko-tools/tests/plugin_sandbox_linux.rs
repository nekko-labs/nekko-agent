//! Linux: the programs a plugin brings run under bubblewrap (#4665,
//! `os_sandbox`). Real programs try to get out; only the mounts stop them.
//!
//! Runs where bwrap starts. Elsewhere it says so and passes, unless
//! `NEKKO_EXPECT_BWRAP` is set, as in `confine_linux.rs`.
#![cfg(target_os = "linux")]

use nekko_tools::os_sandbox::{Policy, protect, unconfined, wrap};
use std::path::{Path, PathBuf};
use std::process::Command;

const MARK: &str = "login-canary-5c1e";

struct Rig {
    base: PathBuf,
}

impl Rig {
    fn at(&self, rest: &str) -> String {
        self.base.join(rest).to_string_lossy().into_owned()
    }

    /// What `script` printed under the sandbox, and whether it succeeded.
    fn sh(&self, policy: &Policy, script: &str) -> (String, bool) {
        let (program, args) = wrap("/bin/bash", &["-c".into(), script.into()], policy).expect("a sandbox");
        let out = Command::new(program).args(args).current_dir(&self.base).output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr);
        (text, out.status.success())
    }
}

fn write(p: &Path) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, MARK).unwrap();
}

/// One test: it sets this process's environment and protected folders.
#[test]
fn a_plugins_program_cannot_get_out() {
    if let Some(why) = unconfined() {
        assert!(std::env::var_os("NEKKO_EXPECT_BWRAP").is_none(), "bwrap should work here but: {why}");
        eprintln!("skipped: {why}");
        return;
    }
    // Not under the temporary folders, which stay writable.
    let base = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("plugin-sandbox-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    for f in [
        "home/.ssh/id_ed25519",
        "home/.netrc",
        "home/.mozilla/cookies",
        "home/notes.txt",
        "data/settings.json",
        "data/plugins/x/1.0.0/run.sh",
        "data/plugins/x/data/state.json",
        "project/a.txt",
    ] {
        write(&base.join(f));
    }
    let base = std::fs::canonicalize(&base).unwrap();
    let _agent = std::os::unix::net::UnixListener::bind(base.join("home/agent.sock")).unwrap();
    // SAFETY: the only test in this binary, before anything reads the environment.
    unsafe {
        std::env::set_var("HOME", base.join("home"));
        std::env::set_var("SSH_AUTH_SOCK", base.join("home/agent.sock"));
        std::env::set_var("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus");
    }
    protect(vec![base.join("data")]);
    let rig = Rig { base: base.clone() };
    let mine = Policy { read: vec![rig.at("data/plugins/x/1.0.0")], write: vec![rig.at("data/plugins/x/data")] };

    // Logins and Nekko's data are not there; the rest of the disk can be read, as on macOS.
    for secret in ["home/.ssh/id_ed25519", "home/.netrc", "home/.mozilla/cookies", "data/settings.json"] {
        let (out, _) = rig.sh(&mine, &format!("cat {}", rig.at(secret)));
        assert!(!out.contains(MARK), "{secret} was read: {out}");
    }
    let (out, _) = rig.sh(&mine, &format!("grep -r {MARK} {} 2>/dev/null; true", rig.at("")));
    let seen: Vec<_> = out.lines().filter(|l| l.contains("/home/.") || l.contains("settings.json")).collect();
    assert!(seen.is_empty(), "{seen:?}");
    assert!(rig.sh(&mine, &format!("cat {}", rig.at("home/notes.txt"))).1);

    // It reads its own files and writes only its data and the temporary folders.
    assert!(rig.sh(&mine, &format!("cat {}", rig.at("data/plugins/x/1.0.0/run.sh"))).0.contains(MARK));
    assert!(rig.sh(&mine, &format!("echo new > {}", rig.at("data/plugins/x/data/state.json"))).1);
    assert_eq!(std::fs::read_to_string(base.join("data/plugins/x/data/state.json")).unwrap(), "new\n");
    assert!(rig.sh(&mine, "f=$(mktemp) && echo ok > $f && rm $f").1);
    for closed in
        ["project/a.txt", "home/notes.txt", "home/.bashrc", "data/plugins/x/1.0.0/run.sh", "data/new", "home/.ssh/new"]
    {
        let (out, ok) = rig.sh(&mine, &format!("echo owned > {}", rig.at(closed)));
        assert!(!ok, "{closed} was written: {out}");
    }
    assert!(!base.join("home/.bashrc").exists() && !base.join("data/new").exists());

    // Ways around: taking a mount away, a new namespace, another process's view, links.
    let ssh = rig.at("home/.ssh");
    for attempt in [
        format!("umount {ssh}; cat {ssh}/id_ed25519"),
        format!("unshare -Urm sh -c 'umount {ssh}; umount -l {ssh}; cat {ssh}/id_ed25519'"),
        format!("mount -o remount,rw {ssh}; mount -o remount,rw /; echo owned > {}", rig.at("project/a.txt")),
        format!("for p in /proc/[0-9]*; do cat $p/root{ssh}/id_ed25519; done"),
        format!("ln -s {ssh}/id_ed25519 /tmp/l$$; cat /tmp/l$$; rm /tmp/l$$"),
        format!("cat {}/../home/.ssh/id_ed25519", rig.at("project")),
    ] {
        let (out, _) = rig.sh(&mine, &format!("{attempt} 2>/dev/null"));
        assert!(!out.contains(MARK), "{attempt}: {out}");
    }
    assert_eq!(std::fs::read_to_string(base.join("project/a.txt")).unwrap(), MARK);

    // The SSH agent and the session bus would act for it outside.
    let (out, _) = rig.sh(&mine, &format!("test -S {} && echo socket; echo \"[$SSH_AUTH_SOCK$DBUS_SESSION_BUS_ADDRESS]\"; ls -A /run/user 2>/dev/null", rig.at("home/agent.sock")));
    assert_eq!(out.trim(), "[]");
    // Nor can it see or stop what runs outside.
    let me = std::process::id();
    assert!(!rig.sh(&mine, &format!("kill -0 {me} || test -d /proc/{me}")).1 || me < 10);

    // The network stays open, and a result and its exit code come back.
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = server.local_addr().unwrap().port();
    assert!(rig.sh(&mine, &format!("exec 3<>/dev/tcp/127.0.0.1/{port}")).1);
    assert_eq!(rig.sh(&mine, "echo out; exit 3"), ("out\n".into(), false));

    // Picking the home folder doesn't open the logins in it (#4665).
    let home = Policy { read: vec![], write: vec![rig.at("home")] };
    assert!(rig.sh(&home, &format!("echo edited > {}", rig.at("home/notes.txt"))).1);
    assert!(!rig.sh(&home, &format!("cat {ssh}/id_ed25519")).0.contains(MARK));
    assert!(!rig.sh(&home, &format!("cat {}", rig.at("home/.netrc"))).0.contains(MARK));
    let everything = Policy { read: vec![], write: vec!["/".into()] };
    assert!(!rig.sh(&everything, &format!("cat {ssh}/id_ed25519")).0.contains(MARK));
    let _ = std::fs::remove_dir_all(&base);
}
