//! `nekkod`, the Nekko Agent engine daemon.
//!
//! Started by the desktop app with `--config-stdin` and a JSON config as the
//! first line of its stdin (see `config.rs`). Prints one line,
//! `NEKKOD_READY {"port":N,"pid":P}`, once it is listening, and before that
//! `NEKKOD_WAITING {"on":"keychain"|null}` while the OS keystore holds its
//! startup up (`report_keychain_waits`); everything else goes to stderr. Shuts down when its stdin closes or on SIGTERM, SIGHUP or
//! Ctrl-C, ending everything it started (`procgroup.rs`). One daemon per data
//! directory (`datalock.rs`): a second exits with code 3. A data folder in a
//! newer layout than this build knows (`layout.rs`) exits with code 4.

mod accounts;
mod activity;
mod admission;
mod agent_apps;
mod agent_logs;
mod api_server;
mod app_config;
mod archive_sync;
mod artifacts;
mod audit;
mod auto_continue;
mod automation;
mod awake;
mod background;
mod billing;
mod dependency_manager;
mod energy;
mod recovery;
mod web_task_report;

mod boot;
mod builds;
mod catalog;
mod chat_client;
mod chat_reading;
mod chat_secrets;
mod claude_command_log;
mod claude_plan;
mod claude_policy;
mod cli_install;
mod cloud_media;
mod compaction;
mod computers;
mod config;
mod connections;
mod connectivity;
mod connectivity_resume;
mod connector_accounts;
mod connectors;
mod context;
mod customizations;
mod datalock;
mod decide;
mod decisions;
// Built and tested independently; admission integration is opt-in and separate.
#[allow(dead_code)]
mod dependency_snapshots;
// The authenticated dependency approval and foreground policy wire up this pilot separately.
#[allow(dead_code)]
mod dependency_warm;
// The scoped setup caller lands separately.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[allow(dead_code)]
mod dependency_storage;
mod desktop;
mod dlp;
mod downloads;
mod engine;
mod federation;
mod feedback;
mod fleet;
mod fleet_alerts;
mod fleet_allocation;
mod fleet_setup;
mod folder_trust;
mod gcp;
mod harness;
mod heic;
mod host_name;
mod hub;
mod hypergate;
mod image_turns;
mod import;
mod installs;
mod kept_commands;
mod kept_files;
mod keys;
mod layout;
mod library;
mod limit_resume;
mod local_relay;
mod logs;
mod machine;
mod made_files;
mod mcp;
mod mdns;
mod media_configurations;
mod media_tools;
mod messaging;
mod model_feed;
mod model_server;
mod model_setup;
mod model_tunnel;
mod native;
mod nekko_app_offers;
mod network_ask;
mod notebook;
mod oauth;
mod openvoice_pack;
mod pair_lobby;
mod plugin_catalog;
mod plugin_tools;
mod plugins;
mod prefs_sync;
mod voice_convert;
mod voice_edit;
mod voice_language;
mod voice_over;
mod voice_over_redo;
mod voice_packs;
mod voice_phone;
mod voice_redo;
mod voice_transcribe;
mod voice_turns;
mod voice_vocab;
mod voice_words;
// Prompt integration for Orchestrate is separate from its read-only projection.
#[allow(dead_code)]
mod orchestrate_state;
mod outward;
mod pr_autowatch;
mod pr_checkouts;
mod privacy;
mod processes;
mod procgroup;
mod profile_cloud;
mod profiles;
mod projects;
mod prompt_profile;
mod providers;
mod remote;
mod remote_image;
mod repos;
mod repository_review;
mod resource_queue;
mod routes;
mod support;
// The runner supervisor that calls into it lands with the VM pool (T211, T212).
// Unix only: VMs run only on macOS, and the NAT is built on Unix sockets.
mod git_panel;
mod ocr;
mod reusable;
#[cfg(unix)]
#[allow(dead_code)]
mod runner;
mod runtimes;
mod sandbox;
mod saved_chats;
mod saved_modes;
mod secure_run;
mod security;
mod servers;
mod service_management;
mod settings;
mod side;
mod sideband;
mod simulators;
mod skill_ranking;
mod skill_shelves;
mod skill_sources;
mod small_model;
mod small_services;
mod spawn;
mod speed_snapshot;
mod speeds;
mod storage;
mod storage_devtools;
mod storage_footprints;
mod storage_runners;
mod subagent_model;
mod subagents;
mod svg_safe;
mod system_permission;
mod taint;
mod telemetry;
mod todos;
mod tooling;
mod trace;
mod turns;
mod voice;
mod watches;
mod webhook_listener;
mod wire;
mod workspace;
mod worktrees;

use hub::Hub;
use nekko_term::Registry;
use routes::Ctx;
use std::io::Write;
use std::sync::Arc;

/// 32 random bytes as hex.
pub fn random_token() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("the OS random source is available");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn main() -> std::process::ExitCode {
    // A parent Claude Code session's variables would put every `claude` this
    // daemon starts (sign-in terminal, subscription turns) on that session's auth.
    let names: Vec<String> = std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()).collect();
    for name in nekko_harness::host_session_vars(names) {
        // SAFETY: first thing in main, before any other thread exists.
        unsafe { std::env::remove_var(name) };
    }
    if let Some(path) = std::env::var_os("PATH").and_then(|p| nekko_machine::simulators::path_with_android(&p)) {
        // SAFETY: as above.
        unsafe { std::env::set_var("PATH", path) };
    }
    // One attached PDF, read in a process of its own (nekko-docs): no config, no lock, no logs.
    let mut args = std::env::args().skip(1);
    let first = args.next();
    if first.as_deref() == Some(nekko_docs::READ_PDF_ARG) {
        nekko_docs::read_pdf_command(&args.next().unwrap_or_default());
        return std::process::ExitCode::SUCCESS;
    }
    if first.as_deref() == Some(nekko_docs::DRAW_PAGE_ARG) {
        nekko_docs::draw_page_command(&args.next().unwrap_or_default(), &args.next().unwrap_or_default());
        return std::process::ExitCode::SUCCESS;
    }
    machine::mark_started();
    let cfg = match config::load() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("nekkod: {e}");
            return std::process::ExitCode::from(2);
        }
    };
    // One daemon per data directory, held until the process ends.
    let _lock = match datalock::acquire(std::path::Path::new(&cfg.data_dir), LOCK_WAIT) {
        Err(e) => {
            eprintln!("nekkod: {e}");
            return std::process::ExitCode::from(datalock::LOCKED_EXIT);
        }
        Ok(f) => f,
    };
    // A folder a newer build has moved to a layout this one does not know (layout.rs).
    let layout = match layout::check(std::path::Path::new(&cfg.data_dir)) {
        Ok(layout) => layout,
        Err(e) => {
            eprintln!("nekkod: {e}");
            return std::process::ExitCode::from(layout::NEWER_LAYOUT_EXIT);
        }
    };
    // `<dataDir>/logs/nekkod.log` (logs.rs): stderr teed to a rotating file,
    // held until main returns so the last lines are copied out.
    let machine_dir = profiles::MachineDir::new(std::path::Path::new(&cfg.data_dir));
    // Plugin code never reads or writes the data folder or the CLI's link (#4337).
    nekko_tools::os_sandbox::protect(vec![machine_dir.dir().to_path_buf(), cli_install::cli_link_dir()]);
    let _daemon_log = logs::start_daemon_log(&machine_dir.join("logs"));
    logs::note(&format!("nekkod {} starting, pid {}", config::VERSION, std::process::id()));
    // Before the move below: its secrets step reads the keychain, and a
    // consent dialog then must hold the app's ready timeout, not trip it.
    report_keychain_waits();
    // Experimental > Profiles: the flat folder moves into a folder per
    // profile, still under the lock and before any store opens (profiles/migrate.rs).
    let layout = match migrate_to_profiles(&machine_dir, layout) {
        Ok(layout) => layout,
        Err(e) => {
            // The last line the app shows: what stopped it, by name.
            eprintln!("nekkod: {e}");
            return std::process::ExitCode::from(profiles::migrate::STOPPED_EXIT);
        }
    };
    procgroup::init();
    processes::init(cfg.edition.as_deref() == Some("desktop"));
    // Each job VM's NAT holds a socket per guest flow; 256 runs out.
    #[cfg(unix)]
    runner::raise_nofile();
    // What a predecessor killed outright left running goes first; then keep
    // our own record for the next one.
    {
        let run = procgroup::run_dir(&machine_dir);
        procgroup::reap_leftovers(&run);
        procgroup::track(&run);
        secure_run::sweep(&machine_dir);
    }

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    let result = rt.block_on(run(cfg, layout));
    // Whatever the shutdown above did not stop (or a failed start left).
    procgroup::sweep(SWEEP_GRACE);
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("nekkod: {e}");
            std::process::ExitCode::FAILURE
        }
    }
}

/// One profile's store set, opened from `scope` and nothing else (in the flat
/// layout, the one set every profile shares). Nothing is started here: the
/// daemon wires and starts each set once the router exists ([`wire_stores`]).
fn open_stores(
    scope: profiles::ProfileScope,
    machine: &profiles::MachineDir,
    hub: &Hub,
    github_api_url: Option<&str>,
    sign_in: bool,
    running: &profile_cloud::Running,
) -> Arc<profiles::ProfileStores> {
    if scope.id().is_some()
        && let Err(e) = std::fs::create_dir_all(scope.dir())
    {
        eprintln!("nekkod: could not make {}: {e}", scope.dir().display());
    }
    let sessions = Arc::new(nekko_store::SessionStore::new(scope.dir()));
    // An import the daemon stopped in the middle of is taken back out before
    // anything reads the chats: each profile's store as it is opened.
    import::recover(&sessions);
    let changes = Arc::new(nekko_tools::ChangeTracker::persistent(sessions.clone()));
    {
        // The UI (and a paired phone, through the relay agent here) hears that a chat's changes moved.
        let hub = hub.clone();
        changes.set_notifier(move |session_id| {
            hub.publish("changes:updated", serde_json::json!({ "sessionId": session_id }), false);
        });
    }
    let settings = settings::Settings::open(machine, &scope, hub.clone());
    let accounts = Arc::new(accounts::Accounts::open(machine, &scope, hub.clone(), settings.store.clone()));
    let oauth = oauth::OAuth::open(
        machine,
        &scope,
        settings.store.clone(),
        accounts.clone(),
        hub.clone(),
        sign_in,
        oauth::Endpoints::default(),
    );
    let _ = accounts.oauth.set(Arc::downgrade(&oauth));
    let connector_accounts =
        connector_accounts::ConnectorAccounts::open(machine, &scope, settings.store.clone(), hub.clone(), sign_in);
    let automation = Arc::new(automation::Automation::new(sessions.clone(), settings.clone(), hub.clone()));
    // Agent watches (watches.rs).
    let watches = watches::Watches::new(&scope, sessions.clone(), hub.clone());
    // To-dos, notes and their reminders (todos.rs).
    let todos = todos::Todos::for_profile(&scope, hub.clone(), settings.store.clone());
    let workspace = Arc::new(workspace::Workspace::new(scope.clone(), machine.clone(), github_api_url));
    workspace.route_gh_through_hypergate(settings.store.clone());
    let read: agent_logs::ReadSettings = {
        let store = settings.store.clone();
        Arc::new(move || store.get())
    };
    let agent_logs = agent_logs::AgentLogs::new(&scope, sessions.clone(), read, hub.clone());
    // The profile's own Nekko Cloud sign-in and sync (decision 0131). A chat a
    // turn is running in is never overwritten from the cloud.
    let cloud = profile_cloud::open(
        machine,
        &scope,
        sessions.clone(),
        &settings,
        hub,
        &feedback::cloud_url(),
        running,
        todos.clone(),
    );
    // GitHub actions of its automations post as nekko-agent[bot] (decision 0140, phase 3).
    automation.set_cloud(cloud.clone());
    automation.set_connector_accounts(connector_accounts.clone());
    let _ = accounts.cloud.set(Arc::downgrade(&cloud));
    // Its connected computers: their keys in its namespace, their Model Servers in its settings.
    let computers = computers::Computers::of_scope(machine, &scope, hub.clone(), settings.clone());
    Arc::new(profiles::ProfileStores {
        cloud,
        computers,
        scope,
        sessions,
        changes,
        settings,
        agent_logs,
        watches,
        todos,
        accounts,
        oauth,
        connector_accounts,
        mcp: Arc::default(),
        automation,
        workspace,
    })
}

/// What the daemon starts for each profile's store set once the router
/// exists: its automations' and watches' way back into the router, and their
/// schedulers, and its Nekko Cloud's sync and Relay channel. Every profile's
/// run, whichever is active.
fn wire_stores(ctx: &Ctx, stores: &profiles::ProfileStores, host: &profile_cloud::HostOf) {
    stores.automation.set_dispatcher(automation_route(ctx));
    stores.automation.start();
    stores.watches.set_dispatcher(automation_route(ctx));
    stores.watches.start(ctx.turns.clone());
    stores.todos.start();
    profile_cloud::start(ctx, stores, host);
    // Its connected computers' links, and its account's computers from its own sign-in.
    stores.computers.start(ctx.clone());
    fleet::start_computers(stores.computers.clone(), stores.cloud.clone(), &ctx.hub);
}

/// The router, for a service that calls a channel as the UI would.
fn automation_route(ctx: &Ctx) -> automation::Dispatcher {
    let ctx = ctx.clone();
    Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
        let ctx = ctx.clone();
        Box::pin(async move { routes::route(&ctx, &channel, args).await })
    })
}

/// Run the move into a folder per profile when it is wanted (a flat folder
/// with Profiles on) or under way (its journal is there, whatever the
/// layout says: the move writes layout 2 before its first change), and
/// return the layout the daemon opens. A move that fails before it started
/// leaves the folder flat; one that fails part way stops the start (exit
/// [`profiles::migrate::STOPPED_EXIT`]), since half the data is in the
/// profiles' folders: the next start resumes it.
fn migrate_to_profiles(machine: &profiles::MachineDir, layout: u64) -> Result<u64, String> {
    use profiles::migrate;
    if !migrate::under_way(machine) && (layout != layout::FLAT || !migrate::wanted(machine)) {
        return Ok(layout);
    }
    match migrate::run(machine) {
        Ok(migrate::Outcome::NotWanted) => Ok(layout),
        Ok(migrate::Outcome::Moved(r)) => {
            logs::note(&format!("nekkod: moved the data folder into {} profile folder(s)", r.profiles.len()));
            Ok(migrate::LAYOUT)
        }
        Err(e) if !machine.dir().join(migrate::JOURNAL).exists() => {
            logs::note(&format!("nekkod: did not move the data folder into profiles: {e}"));
            Ok(layout)
        }
        Err(e) => {
            Err(format!("the data folder's move into profiles stopped part way: {e}; it resumes at the next start"))
        }
    }
}

/// How long a second daemon waits for the data directory's lock: long
/// enough for a predecessor that is shutting down to finish.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// Open connections get this long to finish once shutdown starts.
const DRAIN: std::time::Duration = std::time::Duration::from_secs(2);
/// A shutdown that takes longer than this is cut short (children ended, exit 1).
const SHUTDOWN_DEADLINE: std::time::Duration = std::time::Duration::from_secs(8);
/// Saving the replies still being written gets this long.
const CUT_REPLIES: std::time::Duration = std::time::Duration::from_secs(1);
/// Shutting down agents' simulators gets this long, from the start of cleanup.
/// Well inside [`SHUTDOWN_DEADLINE`], and inside the 6 s the desktop app gives
/// the daemon before it sends SIGTERM (engine-process.ts `stop`).
const SIMULATORS_WITHIN: std::time::Duration = std::time::Duration::from_secs(4);
/// Children still running at the end get this long after SIGTERM before SIGKILL.
const SWEEP_GRACE: std::time::Duration = std::time::Duration::from_millis(1500);

async fn run(cfg: config::Config, layout_version: u64) -> anyhow::Result<()> {
    // Before anything starts children: SIGTERM and SIGHUP stop the daemon
    // gracefully instead of killing it with them still running.
    let signals = Signals::new()?;
    let listener = tokio::net::TcpListener::bind(&cfg.listen).await?;
    let port = listener.local_addr()?.port();

    let hub = Hub::new();
    let terminals = Arc::new(Registry::new());
    let engine = Arc::new(engine::Engine::new());
    // Every store opens from one of these two, never from the data folder
    // itself (profiles/). In the flat layout the one scope is the data folder;
    // in layout 2 each profile has its own folder, and the legacy profile (the
    // one the migration gave the data from before profiles) is `scope` here:
    // what is still daemon-wide (the messaging bridges, sandboxes, Claude
    // Code's files) is its.
    let machine_dir = profiles::MachineDir::new(std::path::Path::new(&cfg.data_dir));
    let registry = if layout_version >= profiles::migrate::LAYOUT {
        let r = profiles::migrate::read_registry(&machine_dir)
            .ok_or_else(|| anyhow::anyhow!("the data folder is in profile folders but profiles.json cannot be read"))?;
        let swept = profiles::migrate::sweep(&machine_dir, &r);
        if !swept.is_empty() {
            logs::note(&format!("nekkod: moved {} into the {} profile", swept.join(", "), r.legacy_profile_id));
        }
        let removed = profiles::migrate::sweep_deleted(&machine_dir, &r);
        if !removed.is_empty() {
            logs::note(&format!("nekkod: removed what was left of deleted profile(s) {}", removed.join(", ")));
        }
        Some(r)
    } else {
        None
    };
    let scope = match &registry {
        Some(r) => profiles::ProfileScope::of(&machine_dir, &r.legacy_profile_id, true),
        None => profiles::ProfileScope::flat(machine_dir.dir()),
    };
    // The turns, once the context below is built: each profile's Nekko Cloud
    // never overwrites a chat a turn is running in.
    let running: profile_cloud::Running = Arc::default();
    let open = {
        let (machine_dir, hub, github, sign_in, running) =
            (machine_dir.clone(), hub.clone(), cfg.github_api_url.clone(), cfg.sign_in, running.clone());
        move |scope: profiles::ProfileScope| {
            open_stores(scope, &machine_dir, &hub, github.as_deref(), sign_in, &running)
        }
    };
    let first = open(scope.clone());
    let profiles = match &registry {
        None => profiles::Profiles::flat(first.clone()),
        Some(r) => {
            // Settings' list is the authority: a profile deleted there (and
            // still in profiles.json, which lists the folders) is not opened,
            // its schedulers do not start and no chat routes to it.
            let mut sets = std::collections::HashMap::from([(r.legacy_profile_id.clone(), first.clone())]);
            for id in profiles::registry_ids(&first.settings.store.shared()) {
                if !sets.contains_key(&id) && nekko_cloud::vault::is_profile_id(&id) && !r.deleted.contains(&id) {
                    sets.insert(id.clone(), open(profiles::ProfileScope::of(&machine_dir, &id, false)));
                }
            }
            profiles::Profiles::per_profile(first.settings.store.clone(), sets)
        }
    };
    // A dev build's keystore files hold every profile's secrets: no chat reads them.
    profiles.deny_always(keys::stand_in_files(&machine_dir).iter().map(|p| p.to_string_lossy().into_owned()).collect());
    let (sessions, settings) = (first.sessions.clone(), first.settings.clone());
    simulators::init(&machine_dir, hub.clone(), settings.store.clone(), sessions.clone());
    system_permission::init(&machine_dir);
    processes::start_auto_stop(settings.store.clone());
    for stores in profiles.each() {
        // Older builds signed in to Claude plans; delete what they left (claude_plan.rs).
        let tokens = keys::tokens(&machine_dir, &stores.scope);
        match claude_plan::migrate(&tokens, &stores.settings.store, nekko_oauth::now_ms()) {
            Ok(done) if !done.is_empty() => eprintln!(
                "nekkod: removed {} Claude sign-in token(s) and turned off {} Claude plan provider(s)",
                done.tokens.len(),
                done.providers.len()
            ),
            Ok(_) => {}
            Err(e) => eprintln!("nekkod: Claude sign-in cleanup failed: {e}"),
        }
    }
    // Settings > Connections: the switch, before anything below reaches the network.
    connections::start(&machine_dir, &settings);
    // Voice reads its settings from the daemon's store.
    let voice = {
        let store = settings.store.clone();
        let read: Arc<dyn Fn() -> serde_json::Value + Send + Sync> = Arc::new(move || store.get());
        voice::Voice::new(machine_dir.join("voice"), read, voice::Sources::default())
    };
    let compactions = compaction::Compactions::new();
    let sandboxes = sandbox::Sandboxes::new(&scope);
    let admission = admission::Admission::new(compactions.clone(), cfg.allow_browser_control);
    let catalog = catalog::new(&settings, cfg.hugging_face_url.clone(), &machine_dir);
    // Remote access and paired phones are this computer's; linked computers
    // are each profile's (decision 0131, ProfileStores::computers).
    let remote = Arc::new(remote::Remote::new(machine_dir.dir().to_path_buf(), hub.clone()));
    {
        // A chat's files are its profile's (attachment:import writes there).
        let weak = Arc::downgrade(&profiles);
        remote.set_chat_dir(Arc::new(move |chat: &str| {
            weak.upgrade().map(|p| p.stores_of(chat).scope.dir().to_path_buf())
        }));
    }
    // Each profile has its own Nekko Cloud sign-in and sync (profile_cloud.rs).
    // What is this computer's and still needs an account (remote access, CI
    // runners) uses the legacy profile's.
    let cloud = first.cloud.clone();
    // The messaging bridges.
    let messaging = {
        let api = cfg
            .telegram_api_url
            .clone()
            .or_else(|| std::env::var("NEKKO_TELEGRAM_API_URL").ok().filter(|u| !u.is_empty()));
        messaging::Messaging::new(scope.dir().to_path_buf(), settings.store.clone(), sessions.clone(), api)
    };
    // The machine probes and the resource queue read the daemon's settings store.
    let read_settings = || {
        let store = settings.store.clone();
        move || store.get()
    };
    let engine_bin = {
        let read = read_settings();
        move || nekko_js::truthy_str(read().get("engineBinPath")).map(str::to_string)
    };
    {
        // `session_meta` events carry the chat's changed fields (title, plan,
        // updatedAt, ...), read from whichever profile holds the chat.
        let profiles = profiles.clone();
        hub.set_meta_fields(Arc::new(move |id| profiles.stores_of(id).sessions.meta_event_fields(id)));
    }
    let machine = Arc::new(nekko_machine::Machine::new(Some(machine_dir.dir().to_path_buf()), Box::new(engine_bin)));
    let library = library::Library::new(settings.clone(), machine.clone(), engine.clone());
    let _ = engine.speeds.sink.set(speeds::Speeds::new(machine.clone(), library.clone(), engine.server.clone()));
    // Before the runners: it holds what would make the system ask about network access.
    let desktop = cfg.native.as_ref().map(|n| desktop::Desktop::new(n, &machine_dir));
    #[cfg(unix)]
    let runners = runner::Runners::start(
        machine_dir.dir().to_path_buf(),
        machine.clone(),
        Box::new(read_settings()),
        hub.clone(),
        cfg.github_api_url.clone(),
    );
    #[cfg(unix)]
    runner::picker_presence_loop(runners.clone(), cloud.clone());
    // What this computer tells the organizations it is shared with: its name, the
    // local models it can serve (the model library, never a cloud provider's models)
    // and its CI runners' coarse state. Each profile's account hears its name and
    // models; how to reach this computer and its runners (this computer's, behind
    // the legacy profile's remote access gate) only the legacy profile's.
    let host: profile_cloud::HostOf = {
        let (app_version, store, library, remote, desktop) = (
            cfg.app_version.clone().unwrap_or_else(|| config::VERSION.to_string()),
            settings.store.clone(),
            library.clone(),
            remote.clone(),
            desktop.clone(),
        );
        #[cfg(unix)]
        let runners = runners.clone();
        Arc::new(move |legacy: bool| nekko_cloud::HostInfo {
            app_version: app_version.clone(),
            name: {
                let store = store.clone();
                Arc::new(move || small_services::computer_name(&store.get(), &host_name::friendly_host_name()))
            },
            models: {
                let library = library.clone();
                Arc::new(move || {
                    let library = library.clone();
                    Box::pin(async move { library::shareable_models(&library).await })
                })
            },
            // How this account's other desktops reach this one, while remote access is on.
            connect: legacy.then(|| {
                let (remote, desktop) = (remote.clone(), desktop.clone());
                Arc::new(move || fleet::connect_info(&remote, desktop.as_deref())) as _
            }),
            // How this account's devices reach this one without pairing (decision 0128).
            reach: legacy.then(|| {
                let (remote, desktop) = (remote.clone(), desktop.clone());
                Arc::new(move || fleet::reach_info(&remote, desktop.as_deref())) as _
            }),
            #[cfg(unix)]
            runners: legacy.then(|| {
                let runners = runners.clone();
                Arc::new(move || runners.fleet_summary()) as _
            }),
            #[cfg(not(unix))]
            runners: None,
        })
    };
    {
        // Abandoned downloads can be GBs each (#1035).
        let dir = std::path::PathBuf::from(library.models_dir());
        tokio::task::spawn_blocking(move || {
            let freed = downloads::sweep_stale_parts(&dir, std::time::SystemTime::now());
            if freed > 0 {
                logs::note(&format!("nekkod: removed {freed} bytes of abandoned downloads"));
            }
        });
    }
    let model_downloads = {
        let fetch =
            downloads::Rebased(nekko_engine::download::HttpFetch(reqwest::Client::new()), cfg.hugging_face_url.clone());
        downloads::ModelDownloads::new(Arc::new(fetch), library.clone(), catalog.clone(), hub.clone())
    };
    // The runtimes install through the same queue as the models.
    let installs = installs::Installs::new(
        &machine_dir.dir().to_string_lossy(),
        model_downloads.queue(),
        settings.store.clone(),
        machine.clone(),
        engine.clone(),
        cfg.github_api_url.clone(),
    );
    let ocr = {
        let store = settings.store.clone();
        let auto = move || store.get()["installForFiles"] == true;
        ocr::Ocr::new(machine_dir.join("ocr"), Some(installs.clone()), ocr::Sources::default(), auto)
    };
    ocr.serve_readers();
    // The model server's policy, over the daemon's own processes and router.
    library.set_installs(installs.clone());
    // Presets planned for the old q8_0 default move to f16 on a CUDA engine (#3825).
    {
        let library = library.clone();
        tokio::spawn(async move { library.replan_untouched_presets().await });
    }
    // A stock Qwen3.8-27B already in the library gets its DFlash2 drafter on a CUDA engine, once.
    {
        let downloads = model_downloads.clone();
        tokio::spawn(async move { downloads.fetch_default_drafter_once().await });
    }
    let server = model_server::Server::new(
        settings.clone(),
        machine_dir.dir().to_string_lossy().into_owned(),
        library.clone(),
        installs.clone(),
        machine.clone(),
        engine.clone(),
    );
    let _ = engine.server.set(server.model.clone());
    let runtimes = runtimes::new(&settings, machine.clone(), library.clone(), installs.clone(), server.clone());
    // The desktop app's Electron-main channels, with its browser bridge.
    let native = cfg
        .native
        .clone()
        .filter(|_| cfg.browser_bridge.is_some())
        .map(|n| native::Native::new(n, cfg.app_version.clone()));
    let claude_policy = Arc::new(claude_policy::ClaudePolicyStore::new(
        Some(machine_dir.dir().to_path_buf()),
        cfg.native.as_ref().is_some_and(|n| n.is_packaged),
        Some(settings.store.clone()),
    ));
    let ctx = Ctx {
        profiles: profiles.clone(),
        storage: Default::default(),
        idle_scans: Default::default(),
        machine_dir: machine_dir.clone(),
        terminals: terminals.clone(),
        hub: hub.clone(),
        engine: engine.clone(),
        turns: Arc::new(
            turns::Turns::new(profiles.clone(), engine.decide.clone(), sandboxes.clone())
                .with_claude_policy(claude_policy.clone())
                .with_bridge(cfg.browser_bridge.clone().map(|b| (b.url, b.token)))
                .with_media(server.clone())
                .with_downloads(model_downloads.clone()),
        ),
        admission,
        machine: machine.clone(),
        runtimes: runtimes.clone(),
        library: library.clone(),
        downloads: model_downloads.clone(),
        installs: installs.clone(),
        server: server.clone(),
        #[cfg(unix)]
        runners: runners.clone(),
        resource_queue: Arc::new(resource_queue::ResourceQueue::new(
            machine_dir.dir().to_path_buf(),
            Box::new(read_settings()),
        )),
        voice: voice.clone(),
        voice_packs: {
            let store = settings.store.clone();
            voice_packs::VoicePacks::new(machine_dir.join("voice-packs"), Arc::new(move || store.get()))
        },
        ocr: ocr.clone(),
        catalog,
        remote: remote.clone(),
        tunnel: Arc::default(),
        security: Arc::new(security::Security::new(Some(remote.security_store()), nekko_remote::system_clock())),
        sandboxes,
        compactions,
        image_turns: image_turns::ImageTurns::new(),
        app: Arc::new(routes::AppCtx {
            facts: small_services::AppFacts { version: cfg.app_version.clone(), edition: cfg.edition.clone() },
            bridge: cfg.browser_bridge.clone().map(|b| (b.url, b.token)),
            decision_models_url: cfg.decision_models_url.clone(),
        }),
        update_checks: small_services::UpdateChecks::new(),
        claude_policy,
        model_feed: Arc::new(model_feed::ModelFeedStore::new(machine.clone(), Some(machine_dir.dir().to_path_buf()))),
        messaging: messaging.clone(),
        native: native.clone(),
        desktop,
        git_panel: Arc::new(git_panel::GitPanel::new()),
        routes: Arc::new(routes::Table::new(native.is_some(), cfg.native.is_some())),
    };
    let _ = running.set(ctx.turns.clone());
    if registry.is_some() {
        // A profile made from now on gets its own folder and stores, started
        // like the rest. Set before anything can ask for one (until then such
        // a profile would read as the first one).
        let (c, machine, host) = (ctx.clone(), machine_dir.clone(), host.clone());
        profiles.set_opener(Arc::new(move |id: &str| {
            let stores = open(profiles::ProfileScope::of(&machine, id, false));
            wire_stores(&c, &stores, &host);
            stores
        }));
    }
    routes::forward_terminal_events(&ctx);
    ctx.turns.set_background(background::Background::new(
        ctx.machine.clone(),
        Some(ctx.admission.clone()),
        Some(settings::machine(&ctx).store.clone()),
        ctx.hub.clone(),
    ));
    {
        let (c, adm) = (ctx.clone(), ctx.admission.clone());
        ctx.turns.set_preparer(Arc::new(move |payload| {
            let (c, adm) = (c.clone(), adm.clone());
            Box::pin(async move { admission::admit_queued(&c, &adm, &payload).await })
        }));
    }
    {
        // A turn's tool that asks another service (delegation_targets), through the router.
        let c = ctx.clone();
        ctx.turns.set_dispatcher(Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
            let c = c.clone();
            Box::pin(async move { routes::route(&c, &channel, args).await })
        }));
        // A chat's agent (a sub-agent included) calling back into the app acts
        // in its chat's profile only (routes/callers.rs).
        let c = ctx.clone();
        ctx.turns.set_agent_dispatcher(Arc::new(move |chat: &str| -> automation::Dispatcher {
            let (c, chat) = (c.clone(), chat.to_string());
            Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
                let (c, chat) = (c.clone(), chat.clone());
                Box::pin(async move {
                    let (profiles, id) = (c.profiles.clone(), chat.clone());
                    let profile =
                        tokio::task::spawn_blocking(move || profiles.locate(&id).0).await.map_err(|e| e.to_string())?;
                    routes::route_as(&c, &routes::Caller::Agent { profile, chat }, &channel, args).await
                })
            })
        }));
    }
    // What a host used to do when it started (boot.rs): first, so no turn
    // starts before the last run's leftovers are written off. Each profile's
    // automations reach the router before then (a workflow stops a chat
    // through it, as the UI would).
    for stores in profiles.each() {
        stores.automation.set_dispatcher(automation_route(&ctx));
    }
    boot::start(&ctx, cfg.auto_start_engine);
    // Every profile's tasks, workflows and watches run, whichever profile is active.
    for stores in profiles.each() {
        wire_stores(&ctx, &stores, &host);
    }
    // The window follows the active profile's Nekko Cloud account.
    profile_cloud::follow_active(&profiles, &hub);
    if let Some(n) = &ctx.native {
        n.start(ctx.clone());
    }
    // The catalog refresh checks (`updates:check`).
    ctx.update_checks.start(ctx.clone());
    let processes = ctx.turns.processes.clone();
    {
        // A paired phone reaches what the UI reaches: the router.
        let ctx = ctx.clone();
        remote.set_dispatcher(Arc::new(move |channel: String, args: serde_json::Value| {
            let ctx = ctx.clone();
            Box::pin(async move {
                // The TS dispatcher destructures the list and threw on anything else.
                let serde_json::Value::Array(args) = args else {
                    return Err(format!("{channel}: args is not a list"));
                };
                plugins::check_phone_call(&ctx, &channel, &args)?;
                routes::route_as(&ctx, &routes::Caller::Phone, &channel, args).await
            })
        }));
    }
    remote.start();
    // This computer's remote access admits the legacy profile's account's computers.
    fleet::start_remote(remote.clone(), cloud.clone(), &hub);
    {
        // A chat's turn, approvals and answers go through the router, as the UI's do.
        let ctx = ctx.clone();
        messaging.set_dispatcher(Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
            let ctx = ctx.clone();
            Box::pin(async move { routes::route(&ctx, &channel, args).await })
        }));
        messaging.start(&hub);
    }

    if let Some(d) = ctx.desktop.clone() {
        let c = ctx.clone();
        tokio::spawn(async move { d.start(&c).await });
    }
    connections::follow(ctx.clone());
    telemetry::start(ctx.clone());
    // A setup email that didn't reach Nekko Cloud is sent again later.
    feedback::start_retry(ctx.clone());
    // Nekko's plugin safety list, at start and every 6 hours (#4338).
    plugin_catalog::configure(
        cfg.plugin_raw_url.clone(),
        cfg.plugin_counts_url.clone(),
        cfg.plugin_community_folder.clone(),
        cfg.app_version.clone().unwrap_or_else(|| config::VERSION.to_string()),
    );
    plugin_catalog::start(ctx.clone());
    // A `plugin dev --official` that was killed leaves its `dev.` copy behind (#4948): remove it.
    plugins::remove_dev_leftovers(ctx.profiles.active_stores().1.scope.dir());
    plugins::move_skills(ctx.profiles.active_stores().1.scope.dir());
    // Claude Agent chats' idle Claude Code children are ended after 5 minutes.
    ctx.turns.harness.start_reaper();
    // Agent-app chats' idle app processes likewise, and the terminals they run commands in.
    ctx.turns.agent_apps.start_reaper();
    ctx.turns.agent_apps.set_terminals(terminals.clone());
    // Claude Agent's approval bridge: the app's own CLI, else `nekko-agent` on PATH.
    ctx.turns.harness.configure(harness::BridgeSetup {
        wire_url: format!("http://127.0.0.1:{port}"),
        command: cfg
            .native
            .as_ref()
            .and_then(cli_install::bundled_cli)
            .map(|(exe, cli)| harness::BridgeCommand::electron(&exe, &cli))
            .or_else(|| harness::cli_on_path().map(|p| harness::BridgeCommand::launcher(&p.to_string_lossy()))),
        dir: scope.join("harness"),
    });
    let after = ctx.clone();
    let app = wire::App { ctx, token: cfg.token.clone().into(), origins: Arc::new(cfg.allowed_origins.clone()) };
    let router = wire::router(app);

    {
        let mut out = std::io::stdout().lock();
        READY.store(true, std::sync::atomic::Ordering::SeqCst);
        writeln!(out, "NEKKOD_READY {}", serde_json::json!({ "port": port, "pid": std::process::id() }))?;
        out.flush()?;
    }

    // Serve until told to stop; open connections (the UI's sockets) then get
    // a moment to finish, and cleanup goes ahead either way.
    let (drain_tx, drain_rx) = tokio::sync::oneshot::channel::<()>();
    let serve = axum::serve(listener, router).with_graceful_shutdown(async {
        let _ = drain_rx.await;
    });
    let mut serve = std::pin::pin!(std::future::IntoFuture::into_future(serve));
    let mut signals = signals;
    tokio::select! {
        r = &mut serve => r?,
        why = shutdown_signal(cfg.exit_on_stdin_close, &mut signals) => {
            procgroup::begin_stop();
            // A shutdown that hangs ends hard.
            std::thread::spawn(|| {
                std::thread::sleep(SHUTDOWN_DEADLINE);
                procgroup::hard_exit("shutdown took too long");
            });
            logs::note(&format!("nekkod: shutting down ({why})"));
            // Before anything ends a running step's process, which must not start the next
            // event. After the deadline above: it waits for any write in progress.
            for stores in profiles.each() {
                stores.automation.workflows.stop();
            }
            // A reply being written is kept as far as it got.
            after.turns.save_cut_replies(CUT_REPLIES).await;
            // Before anything else ends Claude Code: what it runs in the background carries on.
            // Like the replies above, a second signal must not cut it short.
            kept_commands::keep(&after.turns.harness, &after.profiles).await;
            // From here a second signal ends it hard. Not sooner: logging out or
            // shutting down sends the signal and closes stdin at once.
            tokio::spawn(async move {
                let why = signals.next().await;
                procgroup::hard_exit(&format!("{why} during shutdown"));
            });
            let _ = drain_tx.send(());
            after.turns.dependency_setup.pilots.shutdown().await;
            if tokio::time::timeout(DRAIN, &mut serve).await.is_err() {
                eprintln!("nekkod: open connections did not close; shutting down anyway");
            }
        }
    }

    // Simulators and emulators agents booted go down with the daemon, since
    // the agents that would have shut them down are stopping. Started first
    // so it runs alongside the rest of the cleanup, and awaited at the end.
    let simulators_down = tokio::spawn(simulators::shutdown_agent_devices(SIMULATORS_WITHIN));

    // Running turns hold their newest checkpoint for up to two seconds: write them.
    {
        let profiles = profiles.clone();
        let _ = tokio::task::spawn_blocking(move || {
            for stores in profiles.each() {
                stores.sessions.flush_all();
                // So the next launch reads only the chats changed after this.
                stores.sessions.save_index();
            }
        })
        .await;
    }
    if let Some(d) = &after.desktop {
        d.shutdown(&after).await;
    }
    #[cfg(unix)]
    after.runners.shutdown().await;
    remote.stop();
    for stores in profiles.each() {
        stores.computers.stop();
    }
    messaging.stop();
    engine.shutdown();
    // The servers this daemon started (Ollama) go down with it.
    runtimes.kill_all().await;
    voice.stop().await;
    ocr.stop().await;
    terminals.close_all();
    for stores in profiles.each() {
        stores.mcp.stop_all();
    }
    processes.kill_all();
    // Build daemons agents started (a Gradle daemon leaves the daemon's
    // session on macOS and Linux, so the final sweep would miss it).
    let _ = tokio::task::spawn_blocking(crate::processes::stop_build_daemons).await;
    let _ = simulators_down.await;
    Ok(())
}

/// Set, under the stdout lock, just before the `NEKKOD_READY` line goes out.
static READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A keystore call this slow is waiting on the user (a consent dialog, a
/// locked keychain), not on the keystore itself.
const KEYCHAIN_WAIT: std::time::Duration = std::time::Duration::from_secs(1);

/// Until the daemon is ready, tell the app that started it whenever startup is
/// held up by the OS keystore: `NEKKOD_WAITING {"on":"keychain"}` when a call
/// has waited [`KEYCHAIN_WAIT`], `NEKKOD_WAITING {"on":null}` once none is
/// waiting. The app holds its ready timeout meanwhile (engine-process.ts), so
/// a user still reading a Keychain dialog is not answered with a restart and
/// the same dialog again.
fn report_keychain_waits() {
    use std::sync::atomic::Ordering;
    std::thread::spawn(|| {
        let mut waiting = false;
        while !READY.load(Ordering::SeqCst) {
            let now = nekko_vault::waits::longest().is_some_and(|d| d >= KEYCHAIN_WAIT);
            if now != waiting {
                let mut out = std::io::stdout().lock();
                if READY.load(Ordering::SeqCst) {
                    break;
                }
                let on = if now { serde_json::json!("keychain") } else { serde_json::Value::Null };
                let _ = writeln!(out, "NEKKOD_WAITING {}", serde_json::json!({ "on": on }));
                let _ = out.flush();
                drop(out);
                logs::note(if now {
                    "nekkod: waiting for the keychain (a consent dialog or a locked keychain)"
                } else {
                    "nekkod: the keychain answered"
                });
                waiting = now;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    });
}

/// The signals that stop the daemon: Ctrl-C everywhere, SIGTERM and SIGHUP on Unix.
struct Signals {
    #[cfg(unix)]
    term: tokio::signal::unix::Signal,
    #[cfg(unix)]
    hup: tokio::signal::unix::Signal,
}

impl Signals {
    fn new() -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            Ok(Self { term: signal(SignalKind::terminate())?, hup: signal(SignalKind::hangup())? })
        }
        #[cfg(not(unix))]
        Ok(Self {})
    }

    /// The next one, by name.
    async fn next(&mut self) -> &'static str {
        #[cfg(unix)]
        {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => "SIGINT",
                _ = self.term.recv() => "SIGTERM",
                _ = self.hup.recv() => "SIGHUP",
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
            "Ctrl-C"
        }
    }
}

/// Resolves when the app that started us is gone (stdin closed) or on a
/// stop signal, with which.
async fn shutdown_signal(watch_stdin: bool, signals: &mut Signals) -> &'static str {
    let stdin_closed = async {
        if !watch_stdin {
            return std::future::pending::<()>().await;
        }
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        std::thread::spawn(move || {
            let mut sink = [0u8; 256];
            let mut stdin = std::io::stdin();
            loop {
                match std::io::Read::read(&mut stdin, &mut sink) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            let _ = tx.send(());
        });
        let _ = rx.await;
    };
    tokio::select! {
        _ = stdin_closed => "stdin closed",
        why = signals.next() => why,
        _ = small_services::QUIT.notified() => "app:quit from a phone",
    }
}
