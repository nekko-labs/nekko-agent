//! Say why before Windows or macOS asks about the network (spec/platform/network-access-prompts.md).
//!
//! Windows Firewall asks once for each program that opens a port beyond this computer and has no
//! rule yet. Two of ours do: the app, which runs the phone relay, and this service. A listener whose
//! program would make Windows ask is held (`nekko_net::ask`) until the person has read what it is for
//! and chosen Continue; Windows then asks as the port opens. Once Windows has an answer, allowed or
//! blocked, nothing is held and the app says nothing.
//!
//! Only reads the firewall's rules and switches from the registry. Never adds or changes a rule.
//!
//! macOS 15 and later ask once for the whole app (this service counts as the app), and only for
//! reaching out to the local network: accepting connections never asks (Apple's TN3179). An app
//! can't read the answer, so a Continue is remembered and nothing is held after it.

use nekko_net::ask;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const FILE: &str = "network-ask.json";
/// Pushed when what is waiting changes; the payload is `networkAsk:status`.
pub const EVENT: &str = "networkAsk:changed";
/// Windows adds its rule as it asks, so by now a prompt that was coming has come.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const SETTLE: Duration = Duration::from_secs(30);

/// What can make Windows ask.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const WINDOWS: &[&str] = &["local-relay", "network-visibility", "api-server-lan", "model-server-lan"];
/// What makes macOS ask.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MACOS: &[&str] = &["network-visibility", "runner-router"];
/// Stands for the service in `quiet` on macOS, which knows the app by its signature, not its path.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MACOS_APP: &str = "macOS Local Network";

/// Which program opens each listener.
fn is_apps(id: &str) -> bool {
    id == "local-relay"
}

/// Whether Windows would ask when the program at this path opens a port beyond this computer.
type WouldAsk = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Default)]
struct Saved {
    /// Listeners the person said Not now to: not brought up again until switched off and on.
    later: Vec<String>,
    /// Programs never held again: Windows didn't ask when their port opened (another firewall is in
    /// charge), or macOS has asked.
    quiet: Vec<String>,
}

pub struct NetworkAsk {
    file: PathBuf,
    app: String,
    service: String,
    would_ask: WouldAsk,
    /// How long after Continue to look whether the system still has no answer.
    settle: Duration,
    saved: Mutex<Saved>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl NetworkAsk {
    /// Hold the `ids` that would make the system ask. Before any of them starts.
    fn new(
        file: PathBuf,
        app: String,
        service: String,
        ids: &[&str],
        settle: Duration,
        would_ask: WouldAsk,
    ) -> Arc<Self> {
        let v: Value =
            std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let list = |k: &str| -> Vec<String> {
            v[k].as_array().map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
        };
        let saved = Saved { later: list("later"), quiet: list("quiet") };
        let asks =
            |program: &str| !program.is_empty() && !saved.quiet.iter().any(|q| q == program) && would_ask(program);
        let (for_app, for_service) = (asks(&app), asks(&service));
        ask::hold(ids.iter().copied().filter(|id| if is_apps(id) { for_app } else { for_service }));
        Arc::new(Self { file, app, service, would_ask, settle, saved: Mutex::new(saved) })
    }

    /// This computer's: the app that started this service, and the service itself.
    #[cfg(target_os = "macos")]
    pub fn for_this_computer(file: PathBuf, _app: String) -> Arc<Self> {
        remember_earlier_answer(&file);
        Self::new(
            file,
            String::new(),
            MACOS_APP.into(),
            MACOS,
            Duration::ZERO,
            Arc::new(|_| local_network::would_ask()),
        )
    }

    /// This computer's: the app that started this service, and the service itself.
    #[cfg(not(target_os = "macos"))]
    pub fn for_this_computer(file: PathBuf, app: String) -> Arc<Self> {
        let service = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        Self::new(file, app, service, WINDOWS, SETTLE, Arc::new(firewall::would_ask))
    }

    /// `{ system, waiting, later }`: which system asks, listeners waiting for an OK, and the ones of
    /// those put off with Not now.
    pub fn status(&self) -> Value {
        let waiting = ask::wanted();
        let mut saved = lock(&self.saved);
        // Switched off since: the next time it is switched on, say it again. One that just isn't
        // waiting stays, because at launch the features start one after another.
        let (before, dropped) = (saved.later.len(), ask::take_dropped());
        saved.later.retain(|id| !dropped.contains(id));
        if saved.later.len() != before {
            self.save(&saved);
        }
        let later: Vec<&String> = saved.later.iter().filter(|id| waiting.contains(id)).collect();
        json!({ "system": std::env::consts::OS, "waiting": waiting, "later": later })
    }

    /// Not now: what is waiting stays closed, and isn't brought up again by itself.
    pub fn later(&self) {
        let mut saved = lock(&self.saved);
        for id in ask::wanted() {
            if !saved.later.contains(&id) {
                saved.later.push(id);
            }
        }
        self.save(&saved);
    }

    /// Continue: let the listeners open (the caller starts them), and learn whether the system asked.
    /// Returns what was waiting.
    pub fn go_on(self: &Arc<Self>) -> Vec<String> {
        let opened = ask::wanted();
        // The system asks once for a program, so one OK covers all it opens. The other program's
        // question was not explained and keeps waiting.
        ask::release(|id| opened.iter().any(|o| is_apps(o) == is_apps(id)));
        {
            let mut saved = lock(&self.saved);
            saved.later.clear();
            self.save(&saved);
        }
        if self.settle.is_zero() {
            self.learn(&opened);
            return opened;
        }
        let (me, waited) = (self.clone(), opened.clone());
        tokio::spawn(async move {
            tokio::time::sleep(me.settle).await;
            let _ = tokio::task::spawn_blocking(move || me.learn(&waited)).await;
        });
        opened
    }

    /// A program that opened its ports and that Windows still has no rule for was never asked about;
    /// one that macOS would ask about is being asked now. Neither is held again.
    fn learn(&self, opened: &[String]) {
        let mut saved = lock(&self.saved);
        for (program, apps) in [(&self.app, true), (&self.service, false)] {
            if opened.iter().any(|id| is_apps(id) == apps)
                && !saved.quiet.contains(program)
                && (self.would_ask)(program)
            {
                saved.quiet.push(program.clone());
            }
        }
        self.save(&saved);
    }

    fn save(&self, saved: &Saved) {
        // Not saved only means it is said once more next time.
        let text = json!({ "later": saved.later, "quiet": saved.quiet }).to_string();
        let _ = nekko_js::fs::atomic_write(
            &self.file,
            text.as_bytes(),
            nekko_js::fs::AtomicWrite { create_dir: true, ..Default::default() },
        );
    }
}

/// Whether one of the firewall's rules (`v2.10|Action=Allow|Active=TRUE|Dir=In|...|App=C:\x.exe|...`)
/// already answers for the program. Block rules count: Windows doesn't ask again after a no.
#[cfg_attr(not(windows), allow(dead_code))]
fn answers_for(rule: &str, program: &str) -> bool {
    let field = |k: &str| rule.split('|').find_map(|f| f.strip_prefix(k));
    field("Active=").is_some_and(|a| a.eq_ignore_ascii_case("true"))
        && field("Dir=").is_some_and(|d| d.eq_ignore_ascii_case("in"))
        && field("App=").is_some_and(|a| a.to_lowercase() == program.to_lowercase())
}

#[cfg(windows)]
mod firewall {
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_LOCAL_MACHINE, KEY_READ, REG_SZ, RRF_RT_REG_DWORD, RegCloseKey, RegEnumValueW, RegGetValueW,
        RegOpenKeyExW,
    };

    const POLICY: &str = r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy";
    const RULES: [&str; 2] = [
        r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules",
        r"SOFTWARE\Policies\Microsoft\WindowsFirewall\FirewallRules",
    ];

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn number(key: &str, value: &str) -> Option<u32> {
        let (key, value) = (wide(key), wide(value));
        let (mut out, mut bytes) = (0u32, 4u32);
        // SAFETY: NUL-terminated names and a DWORD-sized buffer.
        let rc = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&raw mut out).cast(),
                &mut bytes,
            )
        };
        (rc == 0).then_some(out)
    }

    /// Whether any text value under `key` passes `test`.
    fn any_value(key: &str, test: impl Fn(&str) -> bool) -> bool {
        const MORE_DATA: u32 = 234;
        let mut h: HKEY = std::ptr::null_mut();
        // SAFETY: a NUL-terminated name and an out handle, closed below.
        if unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, wide(key).as_ptr(), 0, KEY_READ, &mut h) } != 0 {
            return false;
        }
        let (mut name, mut data) = (vec![0u16; 16_384], vec![0u16; 32_768]);
        let mut found = false;
        for i in 0.. {
            let (mut name_len, mut bytes, mut kind) = (name.len() as u32, (data.len() * 2) as u32, 0u32);
            // SAFETY: both buffers are passed with their sizes (characters, then bytes).
            let rc = unsafe {
                RegEnumValueW(
                    h,
                    i,
                    name.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null(),
                    &mut kind,
                    data.as_mut_ptr().cast(),
                    &mut bytes,
                )
            };
            if rc == MORE_DATA {
                continue;
            }
            if rc != 0 {
                break;
            }
            if kind == REG_SZ && test(String::from_utf16_lossy(&data[..bytes as usize / 2]).trim_end_matches('\0')) {
                found = true;
                break;
            }
        }
        // SAFETY: opened above.
        unsafe { RegCloseKey(h) };
        found
    }

    /// The firewall is on and tells people about new programs on some kind of network, and no rule
    /// answers for this one.
    pub fn would_ask(program: &str) -> bool {
        let tells = ["StandardProfile", "PublicProfile", "DomainProfile"].iter().any(|p| {
            let key = format!(r"{POLICY}\{p}");
            number(&key, "EnableFirewall") == Some(1) && number(&key, "DisableNotifications").unwrap_or(0) == 0
        });
        tells && !RULES.iter().any(|key| any_value(key, |rule| super::answers_for(rule, program)))
    }

    #[cfg(test)]
    mod tests {
        /// Reads this computer's real rules (nothing is written): every Windows has some for svchost.
        #[test]
        fn reads_the_rules_windows_has() {
            assert!(super::any_value(super::RULES[0], |rule| rule.starts_with('v') && rule.contains("|Dir=In|")));
            assert!(!super::any_value(super::RULES[0], |rule| super::super::answers_for(rule, r"C:\no\such.exe")));
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod firewall {
    /// Linux never asks.
    pub fn would_ask(_program: &str) -> bool {
        false
    }
}

/// First run of a version that explains: someone who already had one of these on has answered macOS.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn remember_earlier_answer(file: &std::path::Path) {
    let Some(dir) = file.parent().filter(|_| !file.exists()) else { return };
    let visible = std::fs::read_to_string(dir.join("network-visibility.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .is_some_and(|v| v["enabled"] == true);
    let quiet: &[&str] = if visible || dir.join("runners/runners.json").exists() { &[MACOS_APP] } else { &[] };
    let _ = std::fs::write(file, json!({ "later": [], "quiet": quiet }).to_string());
}

/// The `major` of the `ProductVersion` in macOS's SystemVersion.plist.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_major(plist: &str) -> Option<u32> {
    let after = plist.split_once("<key>ProductVersion</key>")?.1;
    after.split_once("<string>")?.1.split(['.', '<']).next()?.trim().parse().ok()
}

#[cfg(target_os = "macos")]
mod local_network {
    /// Local Network came to the Mac in macOS 15.
    pub fn would_ask() -> bool {
        std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist")
            .ok()
            .and_then(|t| super::macos_major(&t))
            .is_some_and(|major| major >= 15)
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn reads_this_macs_version() {
            let plist = std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").unwrap();
            assert!(super::super::macos_major(&plist).unwrap() >= 11);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RULE: &str = r"v2.10|Action=Block|Active=TRUE|Dir=In|Protocol=6|Profile=Private|App=C:\users\sam\apps\nekkod.exe|Name=nekkod.exe|Defer=User|";

    #[test]
    fn a_rule_answers_for_its_program_whatever_it_says_and_however_the_path_is_written() {
        assert!(answers_for(RULE, r"C:\Users\Sam\Apps\nekkod.exe"));
        assert!(!answers_for(RULE, r"C:\Users\Sam\Apps\NekkoAgent.exe"));
        assert!(!answers_for(&RULE.replace("Active=TRUE", "Active=FALSE"), r"C:\users\sam\apps\nekkod.exe"));
        assert!(!answers_for(&RULE.replace("Dir=In", "Dir=Out"), r"C:\users\sam\apps\nekkod.exe"));
    }

    /// One test: what is held is the whole process's.
    #[tokio::test]
    async fn holds_until_continue_and_not_now_lasts_until_it_is_switched_off() {
        let shown = |a: &NetworkAsk| {
            let mut s = a.status();
            s.as_object_mut().unwrap().remove("system");
            s
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        // One program's OK leaves the other's question to be explained when it comes.
        let both =
            NetworkAsk::new(file.clone(), "app.exe".into(), "service.exe".into(), WINDOWS, SETTLE, Arc::new(|_| true));
        assert!(ask::wait_for_ok("network-visibility"));
        assert_eq!(both.go_on(), ["network-visibility"]);
        assert!(!ask::held("model-server-lan") && ask::held("local-relay"));
        ask::release(|_| true);

        // Windows knows the service, not the app.
        let would_ask: WouldAsk = Arc::new(|p| p == "app.exe");
        let new = || {
            NetworkAsk::new(file.clone(), "app.exe".into(), "service.exe".into(), WINDOWS, SETTLE, would_ask.clone())
        };
        let a = new();
        assert!(ask::held("local-relay") && !ask::held("network-visibility"));
        assert_eq!(shown(&a), json!({ "waiting": [], "later": [] }), "held, but nothing wants it");

        assert!(ask::wait_for_ok("local-relay"));
        assert_eq!(shown(&a), json!({ "waiting": ["local-relay"], "later": [] }));
        a.later();
        assert_eq!(
            shown(&new()),
            json!({ "waiting": ["local-relay"], "later": ["local-relay"] }),
            "kept for next time"
        );

        // At launch another feature starts first: the answer for this one is still kept.
        ask::release(|_| true);
        let a = new();
        assert_eq!(shown(&a), json!({ "waiting": [], "later": [] }));
        assert!(ask::wait_for_ok("local-relay"));
        assert_eq!(shown(&a), json!({ "waiting": ["local-relay"], "later": ["local-relay"] }));

        ask::unwant("local-relay");
        assert_eq!(shown(&new()), json!({ "waiting": [], "later": [] }), "switched off: asked again next time");

        assert!(ask::wait_for_ok("local-relay"));
        let a = new();
        a.go_on();
        assert!(!ask::wait_for_ok("local-relay"), "open now");

        // The port opened and Windows has no rule still: it doesn't ask here, so never hold again.
        a.learn(&["local-relay".into()]);
        let _ = new();
        assert!(!ask::held("local-relay"));

        // macOS: only reaching out is held, and one Continue is remembered at once, since macOS
        // doesn't say what the person answered.
        let mac = || {
            NetworkAsk::new(
                dir.path().join("mac.json"),
                String::new(),
                MACOS_APP.into(),
                MACOS,
                Duration::ZERO,
                Arc::new(|_| true),
            )
        };
        let a = mac();
        assert!(ask::held("network-visibility") && ask::held("runner-router") && !ask::held("local-relay"));
        assert!(ask::wait_for_ok("runner-router"));
        assert_eq!(a.go_on(), ["runner-router"]);
        let _ = mac();
        assert!(!ask::held("network-visibility") && !ask::held("runner-router"));
    }

    #[test]
    fn someone_who_already_answered_macos_is_not_told_again() {
        let quiet = |f: &std::path::Path| {
            serde_json::from_str::<Value>(&std::fs::read_to_string(f).unwrap()).unwrap()["quiet"].clone()
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        remember_earlier_answer(&file);
        assert_eq!(quiet(&file), json!([]), "a new install");
        // Switched on after that first run: still to be explained.
        std::fs::write(dir.path().join("network-visibility.json"), r#"{"enabled":true}"#).unwrap();
        remember_earlier_answer(&file);
        assert_eq!(quiet(&file), json!([]));
        std::fs::remove_file(&file).unwrap();
        remember_earlier_answer(&file);
        assert_eq!(quiet(&file), json!([MACOS_APP]), "on before this version");
    }

    #[test]
    fn reads_the_macos_version() {
        let plist =
            "<key>ProductName</key>\n<string>macOS</string>\n<key>ProductVersion</key>\n\t<string>15.6.1</string>";
        assert_eq!(macos_major(plist), Some(15));
        assert_eq!(macos_major("<plist/>"), None);
    }
}
