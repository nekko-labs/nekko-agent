//! Reserving a simulator for one chat (the `simulator` tool, #6018).
//!
//! A chat asks for a device and gets one Nekko made (or a throwaway copy of an
//! Android virtual device) that no other chat may name in a command until it
//! is given back. At the computer's limit the chats wait in line. A chat and
//! its sub-agents share what either of them reserved.
//!
//! A reservation ends when the chat releases it, when a person shuts the
//! device down, or when it goes unused for [`UNUSED_MINUTES`] (the auto
//! shutdown time when one is set) with none of the chat's device commands
//! still running. Ending one takes the chat's apps off the device and shuts
//! it down. Reservations are not kept over a restart: a quitting daemon shuts
//! the devices down.

use super::*;

/// How long a reservation lasts unused, unless auto shutdown says otherwise.
const UNUSED_MINUTES: u64 = 15;
/// How long one `reserve` call waits in line, then boots. Together they stay
/// under the 5 minutes after which the Claude Code bridge's `fetch` gives up.
const LINE_FOR: Duration = Duration::from_secs(120);
const BOOT_FOR: Duration = Duration::from_secs(150);
const LINE_EVERY: Duration = Duration::from_secs(3);
/// A chat that has not asked again for this long has left the line.
const LEFT_LINE_MS: u64 = 60_000;
/// A device command with no result for this long is taken as over.
const CALL_MAX_MS: u64 = 2 * 60 * 60 * 1000;

#[derive(Debug, Clone)]
pub(super) struct Lease {
    pub session_id: String,
    /// The top chat of `session_id`'s tree: its sub-agents may use the device too.
    pub root: String,
    pub loan: probe::Loan,
    pub at: u64,
}

#[derive(Debug, Clone)]
pub(super) struct Waiter {
    pub session_id: String,
    pub what: String,
    /// When it last asked (epoch ms).
    seen: u64,
}

/// What the `simulator` tool answers: words for the agent, and a picture of
/// the screen as (mime type, base64).
pub struct Answer {
    pub text: String,
    pub image: Option<(&'static str, String)>,
}

enum Step {
    Granted(Lease),
    InLine(usize),
}

/// Whether a command reaches a simulator at all, to use it or to stop it.
fn touches(c: &str) -> bool {
    acts_on_simulator(c)
        || c.contains("simctl shutdown")
        || c.contains("simctl erase")
        || c.contains("simctl delete")
        || c.contains("emu kill")
        || c.contains("coresimulator")
        || c.contains("killall simulator")
}

/// Why the chat under `root` may not run `command`: it names, or could hit, a
/// device reserved for another chat, or a Nekko device it has no reservation for.
pub(super) fn not_yours(
    command: &str,
    root: &str,
    leases: &HashMap<String, Lease>,
    ended: &HashSet<String>,
) -> Option<String> {
    let text = without_heredoc_text(command);
    let c = text.to_ascii_lowercase();
    if !touches(&c) {
        return None;
    }
    let named = |id: &str| names(&text, id);
    let own = |l: &&Lease| l.root == root;
    let on = |l: &Lease| named(&l.loan.id) || l.loan.serial.as_deref().is_some_and(named);
    const RESERVE: &str = "Reserve one of your own with the `simulator` tool, or use a device no chat has reserved.";
    if let Some(l) = leases.values().filter(|l| !own(l)).find(|l| on(l)) {
        return Some(format!("Not run: this {} is reserved for another chat. {RESERVE}", l.loan.model));
    }
    if !leases.values().any(|l| own(&l) && on(l))
        && (c.contains(&probe::POOL.to_ascii_lowercase()) || ended.iter().any(|id| named(id)))
    {
        return Some(format!("Not run: this simulator is not reserved for this chat (any more). {RESERVE}"));
    }
    let others = |kind: Kind| leases.values().any(|l| !own(&l) && l.loan.kind == kind);
    let words: Vec<&str> = c.split(|ch: char| ch.is_whitespace() || ";&|\"'".contains(ch)).collect();
    let everything = ["shutdown", "erase", "delete"].iter().any(|v| words.windows(2).any(|w| w == [*v, "all"]))
        || words.iter().any(|w| w.starts_with("killall") || w.starts_with("pkill"));
    if others(Kind::Ios) && (everything || says_booted(&text)) {
        return Some(
            "Not run: other chats are using simulators on this computer, and this command could reach theirs. \
             Name your own device by its UDID instead of `booted` or `all`."
                .into(),
        );
    }
    let adb = words.iter().any(|w| *w == "adb" || w.ends_with("/adb"));
    if others(Kind::Android) && adb && !words.contains(&"-s") && !c.contains("android_serial=") {
        return Some(
            "Not run: another chat is using an emulator on this computer. Name your own with `adb -s <serial>`.".into(),
        );
    }
    None
}

/// When `lease` ends if nothing more happens (epoch ms), or `None` while one
/// of its chat's device commands is still running.
fn ends_at(lease: &Lease, s: &State, minutes: u64, now: u64) -> Option<u64> {
    if s.calls.values().any(|(root, at)| *root == lease.root && now.saturating_sub(*at) < CALL_MAX_MS) {
        return None;
    }
    let used = s.uses.get(&lease.loan.id).map_or(0, |u| u.at);
    Some(lease.at.max(used) + minutes * 60_000)
}

impl Simulators {
    /// The top chat of this chat's tree.
    pub(super) fn root(&self, session_id: &str) -> String {
        let mut id = session_id.to_string();
        for _ in 0..8 {
            let parent = self.sessions.as_ref().and_then(|s| s.meta(&id));
            let parent = parent.and_then(|m| m.get("parentSessionId").and_then(Value::as_str).map(str::to_string));
            match parent.filter(|p| !p.is_empty()) {
                Some(p) => id = p,
                None => break,
            }
        }
        id
    }

    fn unused_minutes(&self) -> u64 {
        self.auto_shutdown_minutes().unwrap_or(UNUSED_MINUTES)
    }

    /// Take the next place, or a device when it is this chat's turn and there is room.
    async fn step(&self, session_id: &str, kind: Kind, model: Option<&str>) -> Result<Step, String> {
        let _one = self.lending.lock().await;
        let devices = self.sample(Duration::ZERO).await;
        let limit = self.limit();
        let now = now_ms();
        let taken: HashSet<String> = {
            let mut s = lock(&self.state);
            s.waiting.retain(|w| now.saturating_sub(w.seen) < LEFT_LINE_MS);
            let place = match s.waiting.iter().position(|w| w.session_id == session_id) {
                Some(i) => i,
                None => {
                    let any = if kind == Kind::Ios { "iPhone or iPad" } else { "Android emulator" };
                    let what = model.unwrap_or(any).to_string();
                    s.waiting.push_back(Waiter { session_id: session_id.into(), what, seen: now });
                    s.waiting.len() - 1
                }
            };
            s.waiting[place].seen = now;
            let booting = s.booting(&devices, None, now);
            if place > 0 || limit.is_some_and(|n| devices.len() + booting >= n) {
                return Ok(Step::InLine(place + 1));
            }
            s.leases.keys().cloned().chain(devices.iter().map(|d| d.id.clone())).collect()
        };
        let loan = match kind {
            Kind::Ios => probe::loan_ios(model, &taken).await,
            Kind::Android => probe::loan_android(model, &taken).await,
        };
        let root = self.root(session_id);
        let mut s = lock(&self.state);
        s.waiting.retain(|w| w.session_id != session_id);
        let loan = loan?;
        let at = now_ms();
        let lease = Lease { session_id: session_id.into(), root, loan, at };
        s.leases.insert(lease.loan.id.clone(), lease.clone());
        s.uses.insert(lease.loan.id.clone(), Use { session_id: session_id.into(), at });
        Ok(Step::Granted(lease))
    }

    async fn reserve(&self, session_id: &str, input: &Value) -> Result<String, String> {
        let kind = match input.get("platform").and_then(Value::as_str) {
            Some("ios") => Kind::Ios,
            Some("android") => Kind::Android,
            _ => return Err("Say which platform: ios or android.".into()),
        };
        if !lendable().await.contains(&kind) {
            return Err(match kind {
                Kind::Ios => "iOS simulators need a Mac with Xcode, which this computer does not have.",
                Kind::Android => "This computer has no Android emulator with a virtual device.",
            }
            .into());
        }
        let model = input.get("model").and_then(Value::as_str).filter(|m| !m.trim().is_empty());
        let told = |l: &Lease| {
            let name = l.loan.serial.as_ref().map_or_else(
                || {
                    let id = &l.loan.id;
                    format!(
                        "UDID {id}. Name it by that UDID in every command, never `booted`. \
                         Build with `xcodebuild ... -destination 'id={id}' -derivedDataPath build`, `xcrun simctl install {id} <App.app>`, \
                         read the bundle id with `plutil -extract CFBundleIdentifier raw <App.app>/Info.plist`, `xcrun simctl launch {id} <bundle id>`."
                    )
                },
                |s| {
                    format!(
                        "adb serial {s}. Use `adb -s {s}` in every command: `adb -s {s} install -r <app.apk>`, \
                         `adb -s {s} shell am start -W -n <package>/<activity>`."
                    )
                },
            );
            format!(
                "Reserved for this chat: {} ({}), {name} To see its screen, use this tool's screenshot action, also for dark mode and the largest text: a picture saved by a command shows you nothing. \
                 It has started (its screen may show a logo for a few more seconds). No other chat can use it. \
                 Release it as soon as you have finished testing; it is also given back after {} minutes without use.",
                l.loan.model,
                l.loan.os,
                self.unused_minutes(),
            )
        };
        let has =
            lock(&self.state).leases.values().find(|l| l.session_id == session_id && l.loan.kind == kind).cloned();
        if let Some(l) = has.filter(|l| model.is_none_or(|m| l.loan.model.eq_ignore_ascii_case(m.trim()))) {
            return Ok(told(&l));
        }
        let until = Instant::now() + LINE_FOR;
        let lease = loop {
            match self.step(session_id, kind, model).await? {
                Step::Granted(lease) => break lease,
                Step::InLine(place) if Instant::now() >= until => {
                    let ahead = if place == 1 {
                        "You are next in line".into()
                    } else {
                        format!("You are number {place} in line")
                    };
                    return Err(format!(
                        "No simulator is free yet: this computer already runs as many as it allows. {ahead}. \
                         Call reserve again within a minute to keep your place, or do other work and try later."
                    ));
                }
                Step::InLine(_) => {
                    self.hub.publish("simulators:updated", json!({}), false);
                    tokio::time::sleep(LINE_EVERY).await;
                }
            }
        };
        self.save();
        let id = lease.loan.id.clone();
        self.hub.publish(
            "simulators:updated",
            json!({ "used": { "deviceId": id, "sessionId": session_id, "at": lease.at } }),
            false,
        );
        if let Err(e) = probe::start(&lease.loan, input.get("clean") == Some(&json!(true)), BOOT_FOR).await {
            self.end(&id).await;
            return Err(format!("{e} It was given back. Try again, or test another way."));
        }
        if let Some(l) = lock(&self.state).leases.get_mut(&id) {
            l.at = now_ms();
        }
        Ok(told(&lease))
    }

    async fn release(&self, session_id: &str, input: &Value) -> Result<String, String> {
        let root = self.root(session_id);
        let which = input.get("id").and_then(Value::as_str).map(str::trim).filter(|i| !i.is_empty());
        let mine: Vec<Lease> = lock(&self.state)
            .leases
            .values()
            .filter(|l| match which {
                // Without an id: only what this very chat reserved, not its sub-agents' devices.
                None => l.session_id == session_id,
                Some(i) => l.root == root && (l.loan.id.eq_ignore_ascii_case(i) || l.loan.serial.as_deref() == Some(i)),
            })
            .cloned()
            .collect();
        if mine.is_empty() {
            return Ok("This chat has no simulator reserved.".into());
        }
        for l in &mine {
            self.end(&l.loan.id).await;
        }
        Ok(format!("Released: {}.", mine.iter().map(|l| l.loan.model.as_str()).collect::<Vec<_>>().join(", ")))
    }

    /// A picture of the chat's own device, and how it is set in words read
    /// back from the device, so nobody has to guess whether dark mode was on.
    async fn picture(&self, session_id: &str, input: &Value) -> Result<Answer, String> {
        let root = self.root(session_id);
        let which = input.get("id").and_then(Value::as_str).map(str::trim).filter(|i| !i.is_empty());
        let lease = lock(&self.state)
            .leases
            .values()
            .filter(|l| l.root == root)
            .filter(|l| which.is_none_or(|i| l.loan.id.eq_ignore_ascii_case(i) || l.loan.serial.as_deref() == Some(i)))
            // Its own before its sub-agents'.
            .max_by_key(|l| (l.session_id == session_id, l.at))
            .cloned()
            .ok_or("This chat has no simulator reserved. Reserve one first.")?;
        let device = self
            .sample(Duration::ZERO)
            .await
            .into_iter()
            .find(|d| d.id == lease.loan.id)
            .ok_or("The device is not running. Call reserve again to start it.")?;
        lock(&self.state).uses.insert(device.id.clone(), Use { session_id: session_id.into(), at: now_ms() });
        let wants = |key: &str, yes: &str| input.get(key).and_then(Value::as_str).map(|v| v == yes);
        let looks = probe::looks(&lease.loan, wants("appearance", "dark"), wants("text_size", "largest")).await;
        let (mime, bytes) = probe::settled_screenshot(&device).await?;
        Ok(Answer {
            text: format!(
                "{} ({}), {looks}. Look at the picture before you say anything passed: is everything readable, inside the screen and not cut off? \
                 If you see no picture, say that you cannot look at pictures and that this screen was not checked.",
                lease.loan.model, lease.loan.os
            ),
            image: Some((mime, base64::engine::general_purpose::STANDARD.encode(bytes))),
        })
    }

    /// End a reservation: from here no command of the chat reaches the device,
    /// which is cleaned and shut down. `false` when it was not reserved.
    pub(super) async fn end(&self, id: &str) -> bool {
        let Some(lease) = ({
            let mut s = lock(&self.state);
            let lease = s.leases.remove(id);
            if lease.as_ref().is_some_and(|l| l.loan.kind == Kind::Ios) {
                s.ended.insert(id.to_string());
            }
            lease
        }) else {
            return false;
        };
        let device = self.sample(Duration::ZERO).await.into_iter().find(|d| d.id == id);
        if let Some(d) = device {
            if lease.loan.kind == Kind::Ios {
                probe::reset_ios(id).await;
            }
            if let Err(e) = probe::shutdown(&d).await {
                eprintln!("nekkod: {} was given back but not shut down: {e}", lease.loan.model);
            }
        }
        self.forget_sample();
        self.hub.publish("simulators:updated", json!({}), false);
        true
    }

    /// Once a minute: end the reservations nobody uses, and those whose device
    /// the chat shut down itself.
    pub(super) async fn end_unused(&self) {
        if lock(&self.state).leases.is_empty() {
            return;
        }
        let devices = self.sample(STATE_TTL).await;
        let (now, minutes) = (now_ms(), self.unused_minutes());
        let over: Vec<Lease> = {
            let s = lock(&self.state);
            let gone = |l: &Lease, end: u64| {
                // Booting counts as here: a start can take a few minutes.
                let quiet = now.saturating_sub(end.saturating_sub(minutes * 60_000));
                !devices.iter().any(|d| d.id == l.loan.id) && quiet > (BOOT_FOR.as_millis() as u64) + 30_000
            };
            s.leases
                .values()
                .filter(|l| ends_at(l, &s, minutes, now).is_some_and(|end| end <= now || gone(l, end)))
                .cloned()
                .collect()
        };
        for l in over {
            eprintln!("nekkod: {} given back, unused", l.loan.model);
            self.end(&l.loan.id).await;
        }
    }

    /// What the windows show of the reservations: on each reserved device, who
    /// has it and when it ends; and who waits.
    pub(super) fn show_leases(&self, devices: &mut [Value]) -> Value {
        let (now, minutes) = (now_ms(), self.unused_minutes());
        let (held, line) = {
            let s = lock(&self.state);
            let held: HashMap<String, (Lease, Option<u64>)> =
                s.leases.iter().map(|(id, l)| (id.clone(), (l.clone(), ends_at(l, &s, minutes, now)))).collect();
            let line =
                s.waiting.iter().filter(|w| now.saturating_sub(w.seen) < LEFT_LINE_MS).cloned().collect::<Vec<_>>();
            (held, line)
        };
        for d in devices.iter_mut() {
            let Some((l, ends)) = d.get("id").and_then(Value::as_str).and_then(|id| held.get(id)) else { continue };
            d["reserved"] = json!({ "sessionId": l.session_id, "title": self.title(&l.session_id), "endsAt": ends });
            // "iPhone 18 Pro", not the name Nekko gave the device.
            d["name"] = json!(l.loan.model);
        }
        line.iter()
            .map(|w| json!({ "sessionId": w.session_id, "title": self.title(&w.session_id), "what": w.what }))
            .collect()
    }
}

/// Which kinds of device this computer can lend, looked up once.
pub async fn lendable() -> &'static [Kind] {
    static KINDS: tokio::sync::OnceCell<Vec<Kind>> = tokio::sync::OnceCell::const_new();
    KINDS.get_or_init(probe::lendable).await
}

/// The `simulator` tool, for chat `session_id`: what to tell the agent.
pub async fn tool(session_id: &str, input: &Value) -> Result<Answer, String> {
    let reg = registry().ok_or("Simulators are not available")?;
    let words = |text| Answer { text, image: None };
    match input.get("action").and_then(Value::as_str) {
        Some("reserve") => reg.reserve(session_id, input).await.map(words),
        Some("screenshot") => reg.picture(session_id, input).await,
        Some("release") => reg.release(session_id, input).await.map(words),
        _ => Err("Say which action: reserve, screenshot or release.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UDID: &str = "A205885C-E689-4FCE-93EE-E39B21CC52F8";

    fn lease(session: &str, id: &str, kind: Kind) -> Lease {
        let serial = (kind == Kind::Android).then(|| "emulator-5556".to_string());
        let loan = probe::Loan { id: id.into(), kind, model: "iPhone 18 Pro".into(), os: "iOS 27.2".into(), serial };
        Lease { session_id: session.into(), root: session.into(), loan, at: 1_000 }
    }

    #[test]
    fn a_reserved_device_answers_to_its_own_chat_only() {
        let leases = HashMap::from([(UDID.to_string(), lease("a", UDID, Kind::Ios))]);
        let no = |cmd: &str, root: &str| not_yours(cmd, root, &leases, &HashSet::new()).is_some();
        for cmd in [
            format!("xcrun simctl launch {} dev.x", UDID.to_lowercase()),
            format!("xcodebuild test -destination 'platform=iOS Simulator,id={UDID}'"),
            format!("xcrun simctl shutdown {UDID}"),
        ] {
            assert!(no(&cmd, "b") && !no(&cmd, "a"), "{cmd}");
        }
        // Commands that pick a device themselves could pick this one.
        for cmd in [
            "xcrun simctl install booted App.app",
            "xcrun simctl shutdown all",
            "killall -9 com.apple.CoreSimulator.CoreSimulatorService",
        ] {
            assert!(no(cmd, "b") && !no(cmd, "a"), "{cmd}");
        }
        for cmd in [
            "xcrun simctl list devices booted",
            "cargo test",
            "adb install app.apk",
            "xcrun simctl boot 937C0078-69EC-4BEF-8C34-710DA0A4F98F",
        ] {
            assert!(!no(cmd, "b"), "{cmd}");
        }
        assert!(!no(&format!("cat > notes.md <<EOF\nxcrun simctl boot {UDID}\nEOF"), "b"));
    }

    #[test]
    fn a_nekko_device_needs_a_reservation() {
        let ended = HashSet::from([UDID.to_string()]);
        let boot = format!("xcrun simctl boot {UDID}");
        assert!(not_yours(&boot, "a", &HashMap::new(), &ended).is_some());
        assert!(
            not_yours("xcrun simctl boot Nekko-Pool-iPhone-18-Pro-1", "a", &HashMap::new(), &HashSet::new()).is_some()
        );
        // Reserved again, by this chat.
        let leases = HashMap::from([(UDID.to_string(), lease("a", UDID, Kind::Ios))]);
        assert!(not_yours(&boot, "a", &leases, &ended).is_none());
    }

    #[test]
    fn adb_must_name_the_device_while_another_chat_has_one() {
        let leases = HashMap::from([("pixel".to_string(), lease("a", "pixel", Kind::Android))]);
        let no = |cmd: &str| not_yours(cmd, "b", &leases, &HashSet::new()).is_some();
        assert!(no("adb install app.apk") && no("adb -s emulator-5556 install app.apk"));
        assert!(!no("adb -s emulator-5558 install app.apk"));
    }

    #[test]
    fn a_reservation_ends_after_its_last_use_unless_a_command_is_running() {
        let l = lease("a", UDID, Kind::Ios);
        let mut s = State::default();
        assert_eq!(ends_at(&l, &s, 15, 2_000), Some(1_000 + 15 * 60_000));
        s.uses.insert(UDID.into(), Use { session_id: "a".into(), at: 60_000 });
        assert_eq!(ends_at(&l, &s, 15, 70_000), Some(60_000 + 15 * 60_000));
        s.calls.insert("c1".into(), ("b".into(), 70_000));
        assert!(ends_at(&l, &s, 15, 80_000).is_some());
        s.calls.insert("c2".into(), ("a".into(), 70_000));
        assert_eq!(ends_at(&l, &s, 15, 80_000), None);
        // A call whose result never came does not hold it for ever.
        assert!(ends_at(&l, &s, 15, 70_000 + CALL_MAX_MS).is_some());
    }

    #[test]
    fn a_reserved_device_that_is_still_starting_takes_a_place() {
        let mut s = State::default();
        s.leases.insert(UDID.into(), lease("a", UDID, Kind::Ios));
        assert_eq!(s.booting(&[], None, 2_000), 1);
        let up = Device {
            id: UDID.into(),
            kind: Kind::Ios,
            name: "x".into(),
            model: None,
            os: None,
            cpu_pct: 0.0,
            up_secs: 3,
            processes: 1,
            serial: None,
            pid: 1,
        };
        assert_eq!(s.booting(&[up], None, 2_000), 0);
    }
}
