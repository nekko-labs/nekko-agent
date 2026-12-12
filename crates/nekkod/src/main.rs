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

mod boot;
mod builds;
mod catalog;
mod chat_client;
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
mod connectors;
mod context;
mod customizations;
mod datalock;
mod decide;
mod decisions;
mod desktop;
mod dlp;
mod downloads;
mod engine;
mod federation;
mod feedback;
mod fleet;
mod fleet_alerts;
mod gcp;
mod harness;
mod host_name;
mod hub;
mod hypergate;
mod image_turns;
mod import;
mod installs;
mod keys;
mod layout;
mod library;
mod limit_resume;
mod local_relay;
mod logs;
mod machine;
mod mcp;
mod mdns;
mod media_tools;
mod messaging;
mod model_feed;
mod model_server;
mod model_tunnel;
mod native;
mod nekko_app_offers;
mod oauth;
mod pair_lobby;
mod plugin_catalog;
mod plugin_tools;
mod plugins;
mod prefs_sync;
// Prompt integration for Orchestrate is separate from its read-only projection.
#[allow(dead_code)]
mod orchestrate_state;
mod outward;
mod pr_autowatch;
mod pr_checkouts;
mod privacy;
mod processes;
mod procgroup;
mod profiles;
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
mod reusable;
#[cfg(unix)]
#[allow(dead_code)]
mod runner;
mod runtimes;
mod sandbox;
mod security;
mod servers;
mod service_management;
mod settings;
mod side;
mod sideband;
mod simulators;
mod skill_sources;
mod small_services;
mod spawn;
mod speed_snapshot;
mod speeds;
mod storage;
mod storage_runners;
mod subagent_model;
mod subagents;
mod svg_safe;
mod taint;
mod telemetry;
mod tooling;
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
    if let Err(e) = layout::check(std::path::Path::new(&cfg.data_dir)) {
        eprintln!("nekkod: {e}");
        return std::process::ExitCode::from(layout::NEWER_LAYOUT_EXIT);
    }
    // `<dataDir>/logs/nekkod.log` (logs.rs): stderr teed to a rotating file,
    // held until main returns so the last lines are copied out.
    let machine_dir = profiles::MachineDir::new(std::path::Path::new(&cfg.data_dir));
    // Plugin code never reads or writes the data folder or the CLI's link (#4337).
    nekko_tools::os_sandbox::protect(vec![machine_dir.dir().to_path_buf(), cli_install::cli_link_dir()]);
    let _daemon_log = logs::start_daemon_log(&machine_dir.join("logs"));
    logs::note(&format!("nekkod {} starting, pid {}", env!("CARGO_PKG_VERSION"), std::process::id()));
    report_keychain_waits();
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
    }

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    let result = rt.block_on(run(cfg));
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

/// How long a second daemon waits for the data directory's lock: long
/// enough for a predecessor that is shutting down to finish.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(10);
/// Open connections get this long to finish once shutdown starts.
const DRAIN: std::time::Duration = std::time::Duration::from_secs(2);
/// A shutdown that takes longer than this is cut short (children ended, exit 1).
const SHUTDOWN_DEADLINE: std::time::Duration = std::time::Duration::from_secs(8);
/// Shutting down agents' simulators gets this long, from the start of cleanup.
/// Well inside [`SHUTDOWN_DEADLINE`], and inside the 6 s the desktop app gives
/// the daemon before it sends SIGTERM (engine-process.ts `stop`).
const SIMULATORS_WITHIN: std::time::Duration = std::time::Duration::from_secs(4);
/// Children still running at the end get this long after SIGTERM before SIGKILL.
const SWEEP_GRACE: std::time::Duration = std::time::Duration::from_millis(1500);

async fn run(cfg: config::Config) -> anyhow::Result<()> {
    // Before anything starts children: SIGTERM and SIGHUP stop the daemon
    // gracefully instead of killing it with them still running.
    let signals = Signals::new()?;
    let listener = tokio::net::TcpListener::bind(&cfg.listen).await?;
    let port = listener.local_addr()?.port();

    let hub = Hub::new();
    let terminals = Arc::new(Registry::new());
    let engine = Arc::new(engine::Engine::new());
    // Every store opens from one of these two, never from the data folder
    // itself (profiles/). One scope for now, the data folder: the flat layout.
    let (scope, machine_dir) = {
        let data = std::path::Path::new(&cfg.data_dir);
        (profiles::ProfileScope::flat(data), profiles::MachineDir::new(data))
    };
    let sessions = Arc::new(nekko_store::SessionStore::new(scope.dir()));
    // An import the daemon stopped in the middle of is taken back out before
    // anything reads the chats: each profile's store as it is opened.
    import::recover(&sessions);
    let mcp: Arc<mcp::Mcp> = Arc::default();
    let changes = Arc::new(nekko_tools::ChangeTracker::persistent(sessions.clone()));
    {
        // The UI (and a paired phone, through the relay agent here) hears that a chat's changes moved.
        let hub = hub.clone();
        changes.set_notifier(move |session_id| {
            hub.publish("changes:updated", serde_json::json!({ "sessionId": session_id }), false);
        });
    }
    let settings = settings::Settings::open(&machine_dir, &scope, hub.clone());
    let accounts = Arc::new(accounts::Accounts::open(&machine_dir, &scope, hub.clone(), settings.store.clone()));
    simulators::init(&machine_dir, hub.clone(), settings.store.clone(), sessions.clone());
    processes::start_auto_stop(settings.store.clone());
    // Older builds signed in to Claude plans; delete what they left (claude_plan.rs).
    match claude_plan::migrate(&keys::tokens(&machine_dir, &scope), &settings.store, nekko_oauth::now_ms()) {
        Ok(done) if !done.is_empty() => eprintln!(
            "nekkod: removed {} Claude sign-in token(s) and turned off {} Claude plan provider(s)",
            done.tokens.len(),
            done.providers.len()
        ),
        Ok(_) => {}
        Err(e) => eprintln!("nekkod: Claude sign-in cleanup failed: {e}"),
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
    let automation = Arc::new(automation::Automation::new(sessions.clone(), settings.clone(), hub.clone()));
    // Remote access and paired phones are this computer's; linked computers
    // are the profile's (decision 0131).
    let remote = Arc::new(remote::Remote::new(machine_dir.dir().to_path_buf(), hub.clone()));
    let computers = computers::Computers::of_scope(&machine_dir, &scope, hub.clone());
    // Nekko Cloud sign-in and end-to-end encrypted sync. A chat a turn is
    // running in is never overwritten from the cloud; the turns are known
    // once the context below is built.
    let running: Arc<std::sync::OnceLock<Arc<turns::Turns>>> = Arc::default();
    let cloud = {
        let dir = scope.join("cloud");
        let publish_hub = hub.clone();
        let busy = running.clone();
        let cloud = nekko_cloud::Cloud::new(nekko_cloud::Options {
            // Tests: a test run writes nothing to the login keychain (as computers.rs).
            // The profile's namespace of the keystore `cloud/` always had (keys.rs).
            vault: if cfg!(debug_assertions) && std::env::var("NEKKO_FILE_VAULT").as_deref() == Ok("1") {
                Box::new(nekko_cloud::vault::FileVault::new(dir.join("secrets.json")))
            } else {
                keys::profile_keystore_in(&machine_dir, &scope, "cloud", "cloud")
                    .unwrap_or_else(|| Box::new(nekko_cloud::vault::FileVault::new(dir.join("secrets.json"))))
            },
            dir,
            api_url: feedback::cloud_url(),
            device_label: host_name::friendly_host_name().chars().take(40).collect(),
            sessions: sessions.clone(),
            publish: Arc::new(move |status| publish_hub.publish(nekko_cloud::EVENT, status, false)),
            busy: Arc::new(move |id| busy.get().is_some_and(|t| t.running_sessions().iter().any(|s| s == id))),
        });
        cloud.attach_reusable(reusable::store(settings.store.clone(), scope.dir().to_path_buf()));
        cloud.attach_prefs(prefs_sync::store(settings.store.clone(), scope.dir().to_path_buf(), hub.clone()));
        cloud
    };
    {
        // A store-level notifier covers setOptions, cascades and complete_session alike.
        // Keep only a weak reference: Cloud itself holds the session store.
        let cloud = Arc::downgrade(&cloud);
        archive_sync::start(&sessions, move || {
            let cloud = cloud.upgrade();
            async move {
                if let Some(cloud) = cloud {
                    let _ = cloud.sync_archive_change().await;
                }
            }
        });
    }
    // Wire the Cloud client into the automation engine so GitHub actions can
    // post as nekko-agent[bot] (decision 0140, phase 3).
    automation.set_cloud(cloud.clone());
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
    // Agent watches (watches.rs).
    let agent_watches = watches::Watches::new(&scope, sessions.clone(), hub.clone());
    let workspace = {
        let w = Arc::new(workspace::Workspace::new(scope.clone(), machine_dir.clone(), cfg.github_api_url.as_deref()));
        w.route_gh_through_hypergate(settings.store.clone());
        w
    };
    let agent_logs = agent_logs::AgentLogs::new(&scope, sessions.clone(), Arc::new(read_settings()), hub.clone());
    // One store set, every profile's, until the migration gives each its own (profiles/).
    let profiles = profiles::Profiles::flat(Arc::new(profiles::ProfileStores {
        scope: scope.clone(),
        sessions: sessions.clone(),
        changes: changes.clone(),
        settings: settings.clone(),
        agent_logs,
        watches: agent_watches.clone(),
        accounts: accounts.clone(),
        mcp: mcp.clone(),
        automation: automation.clone(),
        workspace,
    }));
    // A dev build's keystore files hold every profile's secrets: no chat reads them.
    profiles.deny_always(keys::stand_in_files(&machine_dir).iter().map(|p| p.to_string_lossy().into_owned()).collect());
    {
        // `session_meta` events carry the chat's changed fields (title, plan,
        // updatedAt, ...), read from whichever profile holds the chat.
        let profiles = profiles.clone();
        hub.set_meta_fields(Arc::new(move |id| profiles.stores_of(id).sessions.meta_event_fields(id)));
    }
    let machine = Arc::new(nekko_machine::Machine::new(Some(machine_dir.dir().to_path_buf()), Box::new(engine_bin)));
    let library = library::Library::new(settings.clone(), machine.clone(), engine.clone());
    let _ = engine.speeds.sink.set(speeds::Speeds::new(machine.clone(), library.clone(), engine.server.clone()));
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
    // and its CI runners' coarse state.
    let desktop = cfg.native.as_ref().map(|n| desktop::Desktop::new(n, &machine_dir));
    cloud.set_host(nekko_cloud::HostInfo {
        app_version: cfg.app_version.clone().unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string()),
        name: {
            let store = settings.store.clone();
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
        connect: {
            let remote = remote.clone();
            let desktop = desktop.clone();
            Some(Arc::new(move || fleet::connect_info(&remote, desktop.as_deref())))
        },
        // How this account's devices reach this one without pairing (decision 0128).
        reach: {
            let remote = remote.clone();
            let desktop = desktop.clone();
            Some(Arc::new(move || fleet::reach_info(&remote, desktop.as_deref())))
        },
        #[cfg(unix)]
        runners: {
            let runners = runners.clone();
            Some(Arc::new(move || runners.fleet_summary()))
        },
        #[cfg(not(unix))]
        runners: None,
    });
    fleet_alerts::spawn(cloud.clone(), hub.clone());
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
    let oauth = oauth::OAuth::open(
        &machine_dir,
        &scope,
        settings.store.clone(),
        accounts.clone(),
        hub.clone(),
        cfg.sign_in,
        oauth::Endpoints::default(),
    );
    let _ = accounts.oauth.set(Arc::downgrade(&oauth));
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
        machine_dir: machine_dir.clone(),
        terminals: terminals.clone(),
        hub: hub.clone(),
        engine: engine.clone(),
        turns: Arc::new(
            turns::Turns::new(profiles.clone(), engine.decide.clone(), sandboxes.clone())
                .with_claude_policy(claude_policy.clone())
                .with_bridge(cfg.browser_bridge.clone().map(|b| (b.url, b.token)))
                .with_media(server.clone()),
        ),
        accounts: accounts.clone(),
        admission,
        oauth,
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
        cloud: cloud.clone(),
        catalog,
        remote: remote.clone(),
        tunnel: Arc::default(),
        computers: computers.clone(),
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
    cloud.start(std::time::Duration::from_secs(60));
    // Presence and sync nudges through Nekko Cloud Relay, for accounts whose plan includes it (decision 0116).
    cloud.start_relay_channel(nekko_remote::route::cloud_relay_url());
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
    }
    for stores in profiles.each() {
        // A workflow stops a chat through the router, as the UI would.
        let ctx = ctx.clone();
        stores.automation.set_dispatcher(Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
            let ctx = ctx.clone();
            Box::pin(async move { routes::route(&ctx, &channel, args).await })
        }));
    }
    // What a host used to do when it started (boot.rs): first, so no turn
    // starts before the last run's leftovers are written off.
    boot::start(&ctx, cfg.auto_start_engine);
    // Every profile's tasks and workflows run, whichever profile is active.
    for stores in profiles.each() {
        stores.automation.start();
    }
    automation.start_nekko_app_offers();
    if let Some(n) = &ctx.native {
        n.start(ctx.clone());
    }
    {
        let c = ctx.clone();
        agent_watches.set_dispatcher(Arc::new(move |channel: String, args: Vec<serde_json::Value>| {
            let c = c.clone();
            Box::pin(async move { routes::route(&c, &channel, args).await })
        }));
        agent_watches.start(ctx.turns.clone());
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
                routes::route(&ctx, &channel, args).await
            })
        }));
    }
    remote.start();
    computers.start(ctx.clone());
    fleet::start(remote.clone(), computers.clone(), cloud.clone(), &hub);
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
        cfg.app_version.clone().unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string()),
    );
    plugin_catalog::start(ctx.clone());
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
            logs::note(&format!("nekkod: shutting down ({why})"));
            // A second signal, or a shutdown that hangs, ends it hard.
            tokio::spawn(async move {
                let why = signals.next().await;
                procgroup::hard_exit(&format!("{why} during shutdown"));
            });
            std::thread::spawn(|| {
                std::thread::sleep(SHUTDOWN_DEADLINE);
                procgroup::hard_exit("shutdown took too long");
            });
            let _ = drain_tx.send(());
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
    computers.stop();
    messaging.stop();
    engine.shutdown();
    // The servers this daemon started (Ollama) go down with it.
    runtimes.kill_all().await;
    voice.stop().await;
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
