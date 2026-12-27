//! Say why before Windows asks (spec/platform/windows-network-prompts.md).
//!
//! Windows Firewall asks once for each program that opens a port beyond this computer and has no
//! rule yet. Two of ours do: the app, which runs the phone relay, and this service. A listener whose
//! program would make Windows ask is held (`nekko_net::ask`) until the person has read what it is for
//! and chosen Continue; Windows then asks as the port opens. Once Windows has an answer, allowed or
//! blocked, nothing is held and the app says nothing.
//!
//! Only reads the firewall's rules and switches from the registry. Never adds or changes a rule.

use nekko_net::ask;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const FILE: &str = "network-ask.json";
/// Pushed when what is waiting changes; the payload is `networkAsk:status`.
pub const EVENT: &str = "networkAsk:changed";
/// Windows adds its rule as it asks, so by now a prompt that was coming has come.
const SETTLE: Duration = Duration::from_secs(30);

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
    /// Programs Windows never asked about when their port opened (another firewall is in charge).
    quiet: Vec<String>,
}

pub struct NetworkAsk {
    file: PathBuf,
    app: String,
    service: String,
    would_ask: WouldAsk,
    saved: Mutex<Saved>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl NetworkAsk {
    /// Hold what would make Windows ask. Before any listener starts.
    pub fn new(file: PathBuf, app: String, service: String, would_ask: WouldAsk) -> Arc<Self> {
        let v: Value =
            std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let list = |k: &str| -> Vec<String> {
            v[k].as_array().map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
        };
        let saved = Saved { later: list("later"), quiet: list("quiet") };
        let asks =
            |program: &str| !program.is_empty() && !saved.quiet.iter().any(|q| q == program) && would_ask(program);
        let (for_app, for_service) = (asks(&app), asks(&service));
        ask::hold(ask::LISTENERS.iter().copied().filter(|id| if is_apps(id) { for_app } else { for_service }));
        Arc::new(Self { file, app, service, would_ask, saved: Mutex::new(saved) })
    }

    /// This computer's: the app that started this service, and the service itself.
    pub fn for_this_computer(file: PathBuf, app: String) -> Arc<Self> {
        let service = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        Self::new(file, app, service, Arc::new(firewall::would_ask))
    }

    /// `{ waiting, later }`: listeners waiting for an OK, and the ones of those put off with Not now.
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
        json!({ "waiting": waiting, "later": later })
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

    /// Continue: let the listeners open (the caller starts them), and learn whether Windows asked.
    /// Returns what was waiting.
    pub fn go_on(self: &Arc<Self>) -> Vec<String> {
        let opened = ask::wanted();
        // Windows asks once for a program, so one OK covers all it opens. The other program's
        // question was not explained and keeps waiting.
        ask::release(|id| opened.iter().any(|o| is_apps(o) == is_apps(id)));
        {
            let mut saved = lock(&self.saved);
            saved.later.clear();
            self.save(&saved);
        }
        let (me, waited) = (self.clone(), opened.clone());
        tokio::spawn(async move {
            tokio::time::sleep(SETTLE).await;
            let _ = tokio::task::spawn_blocking(move || me.learn(&waited)).await;
        });
        opened
    }

    /// A program whose port opened and that Windows still has no rule for was never asked about.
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

#[cfg(not(windows))]
mod firewall {
    /// macOS asks through Local Network, which has its own explanation; Linux never asks.
    pub fn would_ask(_program: &str) -> bool {
        false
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
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        // One program's OK leaves the other's question to be explained when it comes.
        let both = NetworkAsk::new(file.clone(), "app.exe".into(), "service.exe".into(), Arc::new(|_| true));
        assert!(ask::wait_for_ok("network-visibility"));
        assert_eq!(both.go_on(), ["network-visibility"]);
        assert!(!ask::held("model-server-lan") && ask::held("local-relay"));
        ask::release(|_| true);

        // Windows knows the service, not the app.
        let would_ask: WouldAsk = Arc::new(|p| p == "app.exe");
        let new = || NetworkAsk::new(file.clone(), "app.exe".into(), "service.exe".into(), would_ask.clone());
        let a = new();
        assert!(ask::held("local-relay") && !ask::held("network-visibility"));
        assert_eq!(a.status(), json!({ "waiting": [], "later": [] }), "held, but nothing wants it");

        assert!(ask::wait_for_ok("local-relay"));
        assert_eq!(a.status(), json!({ "waiting": ["local-relay"], "later": [] }));
        a.later();
        assert_eq!(
            new().status(),
            json!({ "waiting": ["local-relay"], "later": ["local-relay"] }),
            "kept for next time"
        );

        // At launch another feature starts first: the answer for this one is still kept.
        ask::release(|_| true);
        let a = new();
        assert_eq!(a.status(), json!({ "waiting": [], "later": [] }));
        assert!(ask::wait_for_ok("local-relay"));
        assert_eq!(a.status(), json!({ "waiting": ["local-relay"], "later": ["local-relay"] }));

        ask::unwant("local-relay");
        assert_eq!(new().status(), json!({ "waiting": [], "later": [] }), "switched off: asked again next time");

        assert!(ask::wait_for_ok("local-relay"));
        let a = new();
        a.go_on();
        assert!(!ask::wait_for_ok("local-relay"), "open now");

        // The port opened and Windows has no rule still: it doesn't ask here, so never hold again.
        a.learn(&["local-relay".into()]);
        let _ = new();
        assert!(!ask::held("local-relay"));
    }
}
