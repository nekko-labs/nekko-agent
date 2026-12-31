//! Nekko asks before macOS does (spec/desktop/system-permission-card.md).
//!
//! A command that controls another Mac app makes macOS show its own window
//! ("Nekko Agent wants access to control Pages") with no word of why, and the
//! command hangs until someone answers it. So a command that names an app
//! Nekko Agent may not control yet is held, the chat asks, and only a yes
//! there lets macOS ask. `request_system_permission` asks the same way before
//! any command is written.
//!
//! This is the order things happen in, without the OS ([`Os`]) or the chat
//! ([`Asker`]), so it is tested on every platform. turns.rs shows the card.

use nekko_native::automation::{self, App, State};
use nekko_tools::app_control::AppRef;
use std::collections::BTreeSet;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// How often a waiting card looks whether the app was allowed meanwhile.
const POLL: Duration = Duration::from_millis(1500);

/// The OS side. `launch` and `request` block.
pub trait Os: Send + Sync {
    fn find(&self, app: &AppRef) -> Option<App>;
    fn state(&self, app: &App) -> State;
    fn launch(&self, app: &App);
    fn request(&self, app: &App) -> State;
    fn open_settings(&self);
}

struct Mac;

impl Os for Mac {
    fn find(&self, app: &AppRef) -> Option<App> {
        match app {
            AppRef::Name(name) => automation::find(name),
            AppRef::Id(id) => automation::find_id(id),
        }
    }
    fn state(&self, app: &App) -> State {
        automation::state(app)
    }
    fn launch(&self, app: &App) {
        automation::launch(app)
    }
    fn request(&self, app: &App) -> State {
        automation::request(app)
    }
    fn open_settings(&self) {
        automation::open_settings()
    }
}

/// What the card is waiting for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// The person's word, before macOS asks.
    Ask,
    /// Refused in macOS before: the card offers System Settings.
    Off,
    /// macOS's own window is up.
    Macos,
    /// System Settings is open.
    Settings,
}

impl Phase {
    pub fn key(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Off => "off",
            Self::Macos => "macos",
            Self::Settings => "settings",
        }
    }

    /// The prompt as a sentence, for clients that draw no card (the phones).
    pub fn sentence(self, app: &str) -> String {
        match self {
            Self::Ask => format!("Let Nekko Agent control {app}. macOS may ask next, on the Mac."),
            Self::Off => format!(
                "Nekko Agent can't control {app}. Approve to open System Settings on the Mac, then turn on {app} under Automation."
            ),
            Self::Macos => format!("Answer the macOS window on the Mac to let Nekko Agent control {app}."),
            Self::Settings => {
                format!(
                    "On the Mac, turn on {app} under Nekko Agent in System Settings, Privacy & Security, Automation."
                )
            }
        }
    }
}

/// The chat's side of one request.
pub trait Asker: Send + Sync {
    /// Shows the card and waits for its answer. Its first poll shows it.
    fn ask<'a>(&'a self, phase: Phase, app: &'a App) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>>;
    /// Answers the card that is up, because the OS settled it.
    fn settle(&self, allowed: bool);
}

/// Why the app may not be controlled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum No {
    /// The person said no in the chat, or stopped the turn.
    Declined,
    /// The person said yes in the chat and no in macOS.
    Macos,
}

pub struct Gate {
    os: Arc<dyn Os>,
    /// Apps macOS allowed, by bundle id: it says nothing about a closed app,
    /// and opening one only to find out would be rude.
    known: Mutex<BTreeSet<String>>,
    file: Option<PathBuf>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

static GATE: OnceLock<Gate> = OnceLock::new();

/// Set at startup (main.rs), where there is a macOS to ask.
pub fn init(machine: &crate::profiles::MachineDir) {
    let file = machine.join("system-permissions.json");
    #[cfg(debug_assertions)]
    if let Ok(answer) = std::env::var("NEKKO_FAKE_APP_CONTROL") {
        let _ = GATE.set(Gate::new(Arc::new(fake::Fake::new(&answer)), Some(file)));
        return;
    }
    if cfg!(target_os = "macos") {
        let _ = GATE.set(Gate::new(Arc::new(Mac), Some(file)));
    }
}

/// The gate, on a computer that has these permissions.
pub fn gate() -> Option<&'static Gate> {
    GATE.get()
}

impl Gate {
    fn new(os: Arc<dyn Os>, file: Option<PathBuf>) -> Self {
        let known = file
            .as_ref()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self { os, known: Mutex::new(known), file }
    }

    /// Runs `f` against the OS off the async threads.
    async fn os<T: Send + 'static>(&self, f: impl FnOnce(&dyn Os) -> T + Send + 'static) -> Option<T> {
        let os = self.os.clone();
        tokio::task::spawn_blocking(move || f(&*os)).await.ok()
    }

    async fn state(&self, app: &App) -> State {
        let a = app.clone();
        let state = self.os(move |os| os.state(&a)).await.unwrap_or(State::NotRunning);
        self.note(app, state);
        state
    }

    fn note(&self, app: &App, state: State) {
        let mut known = lock(&self.known);
        let changed = match state {
            State::Granted => known.insert(app.id.clone()),
            State::Ask | State::Off => known.remove(&app.id),
            State::NotRunning => false,
        };
        if changed && let Some(file) = &self.file {
            let bytes = serde_json::to_vec(&*known).unwrap_or_default();
            // Lost, the chat only asks once more than it had to.
            let _ = nekko_js::fs::atomic_write(file, &bytes, nekko_js::fs::AtomicWrite::PRIVATE);
        }
    }

    /// The installed app `app` names.
    pub async fn find(&self, app: AppRef) -> Option<App> {
        self.os(move |os| os.find(&app)).await.flatten()
    }

    /// The apps `command` controls that Nekko Agent may not control yet.
    pub async fn needed(&self, command: &str) -> Vec<App> {
        let mut needed: Vec<App> = Vec::new();
        for named in nekko_tools::app_control::controlled_apps(command) {
            // Not installed: the command fails by itself, and macOS asks nothing.
            let Some(app) = self.find(named).await else { continue };
            if !needed.contains(&app) && !self.allowed(&app).await {
                needed.push(app);
            }
        }
        needed
    }

    pub async fn allowed(&self, app: &App) -> bool {
        match self.state(app).await {
            State::Granted => true,
            State::NotRunning => lock(&self.known).contains(&app.id),
            State::Ask | State::Off => false,
        }
    }

    /// Resolves once `app` may be controlled, whoever allowed it.
    async fn until_granted(&self, app: &App) -> State {
        loop {
            tokio::time::sleep(POLL).await;
            if self.state(app).await == State::Granted {
                return State::Granted;
            }
        }
    }

    /// Shows a card while `work` runs: the person's answer, or what the OS
    /// said first. The OS settling it takes the card down.
    async fn hold(
        asker: &dyn Asker,
        phase: Phase,
        app: &App,
        work: &mut (impl Future<Output = State> + Unpin),
    ) -> Result<bool, State> {
        let mut ask = asker.ask(phase, app);
        tokio::select! {
            // The card first: `settle` must have one to answer.
            biased;
            said = &mut ask => Ok(said),
            state = work => {
                asker.settle(state == State::Granted);
                ask.await;
                Err(state)
            }
        }
    }

    /// Asks for `app` in the chat, then has macOS ask.
    pub async fn request(&self, asker: &dyn Asker, app: &App) -> Result<(), No> {
        let mut state = self.state(app).await;
        if state == State::Granted {
            return Ok(());
        }
        if state != State::Off {
            let mut granted = Box::pin(self.until_granted(app));
            match Self::hold(asker, Phase::Ask, app, &mut granted).await {
                Err(_) => return Ok(()),
                Ok(false) => return Err(No::Declined),
                Ok(true) => {}
            }
            if state == State::NotRunning {
                let a = app.clone();
                self.os(move |os| os.launch(&a)).await;
                state = self.state(app).await;
            }
        }
        match state {
            State::Granted => Ok(()),
            State::Off => self.through_settings(asker, app).await,
            State::Ask | State::NotRunning => {
                let a = app.clone();
                let mut answer =
                    Box::pin(async { self.os(move |os| os.request(&a)).await.unwrap_or(State::NotRunning) });
                loop {
                    match Self::hold(asker, Phase::Macos, app, &mut answer).await {
                        // A yes here answers nothing: macOS's window is still up.
                        Ok(true) => {}
                        Ok(false) => return Err(No::Declined),
                        Err(state) => {
                            self.note(app, state);
                            // It would not open: they said yes, so let the command say what is wrong.
                            return if state == State::Off { Err(No::Macos) } else { Ok(()) };
                        }
                    }
                }
            }
        }
    }

    async fn through_settings(&self, asker: &dyn Asker, app: &App) -> Result<(), No> {
        let mut granted = Box::pin(self.until_granted(app));
        let mut phase = Phase::Off;
        loop {
            match Self::hold(asker, phase, app, &mut granted).await {
                Err(_) => return Ok(()),
                Ok(false) => return Err(No::Declined),
                Ok(true) => {
                    self.os(|os| os.open_settings()).await;
                    phase = Phase::Settings;
                }
            }
        }
    }
}

/// An OS that answers as a test says (`NEKKO_FAKE_APP_CONTROL`, debug builds only).
#[cfg(debug_assertions)]
mod fake {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// `allow` or `deny`: what the macOS window is answered with.
    pub struct Fake {
        allow: bool,
        granted: AtomicBool,
    }

    impl Fake {
        pub fn new(answer: &str) -> Self {
            Self { allow: answer != "deny", granted: AtomicBool::new(false) }
        }
    }

    impl Os for Fake {
        fn find(&self, app: &AppRef) -> Option<App> {
            let (AppRef::Name(n) | AppRef::Id(n)) = app;
            Some(App { id: format!("test.{n}"), name: n.clone() })
        }
        fn state(&self, _: &App) -> State {
            if self.granted.load(Ordering::SeqCst) { State::Granted } else { State::Ask }
        }
        fn launch(&self, _: &App) {}
        fn request(&self, app: &App) -> State {
            self.granted.store(self.allow, Ordering::SeqCst);
            if self.allow { self.state(app) } else { State::Off }
        }
        fn open_settings(&self) {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    struct TestOs {
        state: Mutex<State>,
        /// What macOS says once the app is open, and once its window is answered.
        opened: State,
        answer: State,
        calls: Mutex<Vec<&'static str>>,
    }

    impl TestOs {
        fn new(state: State, opened: State, answer: State) -> Arc<Self> {
            Arc::new(Self { state: Mutex::new(state), opened, answer, calls: Mutex::default() })
        }
    }

    impl Os for TestOs {
        fn find(&self, app: &AppRef) -> Option<App> {
            match app {
                AppRef::Name(n) if n != "Missing" => Some(App { id: format!("id.{n}"), name: n.clone() }),
                _ => None,
            }
        }
        fn state(&self, _: &App) -> State {
            *lock(&self.state)
        }
        fn launch(&self, _: &App) {
            lock(&self.calls).push("launch");
            *lock(&self.state) = self.opened;
        }
        fn request(&self, _: &App) -> State {
            lock(&self.calls).push("macos asks");
            *lock(&self.state) = self.answer;
            self.answer
        }
        fn open_settings(&self) {
            lock(&self.calls).push("settings");
            *lock(&self.state) = self.answer;
        }
    }

    /// Answers each card from a script; `None` leaves it up until it is settled.
    #[derive(Default)]
    struct Script {
        answers: Mutex<Vec<Option<bool>>>,
        shown: Mutex<Vec<Phase>>,
        up: Mutex<Option<oneshot::Sender<bool>>>,
    }

    impl Script {
        fn new(answers: &[Option<bool>]) -> Self {
            Self { answers: Mutex::new(answers.iter().rev().copied().collect()), ..Self::default() }
        }
    }

    impl Asker for Script {
        fn ask<'a>(&'a self, phase: Phase, _: &'a App) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
            Box::pin(async move {
                lock(&self.shown).push(phase);
                if let Some(said) = lock(&self.answers).pop().flatten() {
                    return said;
                }
                let (tx, rx) = oneshot::channel();
                *lock(&self.up) = Some(tx);
                rx.await.unwrap_or(false)
            })
        }
        fn settle(&self, allowed: bool) {
            if let Some(tx) = lock(&self.up).take() {
                let _ = tx.send(allowed);
            }
        }
    }

    fn app() -> App {
        App { id: "id.Pages".into(), name: "Pages".into() }
    }
    const TELL: &str = r#"osascript -e 'tell application "Pages" to quit'"#;

    #[tokio::test(start_paused = true)]
    async fn macos_asks_only_after_a_yes_in_the_chat() {
        let os = TestOs::new(State::Ask, State::Ask, State::Granted);
        let gate = Gate::new(os.clone(), None);
        let no = Script::new(&[Some(false)]);
        assert_eq!(gate.request(&no, &app()).await, Err(No::Declined));
        assert!(lock(&os.calls).is_empty(), "macOS was asked after a no");

        let yes = Script::new(&[Some(true), None]);
        assert_eq!(gate.request(&yes, &app()).await, Ok(()));
        assert_eq!(*lock(&yes.shown), [Phase::Ask, Phase::Macos]);
        assert_eq!(*lock(&os.calls), ["macos asks"]);
        assert!(gate.needed(TELL).await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_no_in_macos_is_told_apart() {
        let gate = Gate::new(TestOs::new(State::Ask, State::Ask, State::Off), None);
        assert_eq!(gate.request(&Script::new(&[Some(true), None]), &app()).await, Err(No::Macos));
        assert_eq!(gate.needed(TELL).await, [app()]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_app_turned_off_earlier_goes_through_system_settings() {
        let os = TestOs::new(State::Off, State::Off, State::Granted);
        let gate = Gate::new(os.clone(), None);
        let card = Script::new(&[Some(true), None]);
        assert_eq!(gate.request(&card, &app()).await, Ok(()));
        assert_eq!(*lock(&card.shown), [Phase::Off, Phase::Settings]);
        assert_eq!(*lock(&os.calls), ["settings"], "macOS does not ask twice");
    }

    #[tokio::test(start_paused = true)]
    async fn a_closed_app_is_opened_only_after_a_yes() {
        let os = TestOs::new(State::NotRunning, State::Ask, State::Granted);
        let gate = Gate::new(os.clone(), None);
        assert_eq!(gate.request(&Script::new(&[Some(false)]), &app()).await, Err(No::Declined));
        assert!(lock(&os.calls).is_empty());
        assert_eq!(gate.request(&Script::new(&[Some(true), None]), &app()).await, Ok(()));
        assert_eq!(*lock(&os.calls), ["launch", "macos asks"]);
        // Closed again: what macOS said is remembered.
        *lock(&os.state) = State::NotRunning;
        assert!(gate.needed(TELL).await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_card_goes_when_the_app_is_allowed_from_another_chat() {
        let os = TestOs::new(State::Ask, State::Ask, State::Granted);
        let gate = Gate::new(os.clone(), None);
        let card = Script::new(&[None]);
        let pages = app();
        let (said, ()) = tokio::join!(gate.request(&card, &pages), async {
            tokio::time::sleep(Duration::from_secs(5)).await;
            *lock(&os.state) = State::Granted;
        });
        assert_eq!(said, Ok(()));
        assert_eq!(*lock(&card.shown), [Phase::Ask]);
    }

    #[tokio::test]
    async fn a_missing_app_or_a_plain_command_needs_nothing() {
        let gate = Gate::new(TestOs::new(State::Ask, State::Ask, State::Granted), None);
        assert!(gate.needed(r#"osascript -e 'tell application "Missing" to quit'"#).await.is_empty());
        assert!(gate.needed("ls").await.is_empty());
        assert_eq!(gate.needed(TELL).await, [app()]);
    }
}
