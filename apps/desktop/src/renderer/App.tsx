import React, { Suspense, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore, viewEnabled, type View } from './store.js';
import { isScreenWindow } from './displays.js';
import { startCrashHelp } from './crashHelp.js';
import { startTelemetryTermsReminder } from './telemetryTerms.js';
import { useModelCatalogVersion } from './modelCatalog.js';
import { startLiveRuns } from './liveRuns.js';
import { startTokenRate } from './tokenRate.js';
import { startUsageBurst } from './usageBurst.js';
import { startSessionSummaryRefresh } from './sessionSummaryRefresh.js';
import { refreshSessionsSoon } from './sessionListRead.js';
import { startShareRefresh } from './shareService.js';
import { sendUnsentEdits } from './sharedEdit.js';
import { startShareArrivalNotes } from './shareArrivalNotes.js';
import { startAgentSubscription } from './agentSubscription.js';
import { startDesktopNotifications } from './notifications.js';
import { startCompactionStatus } from './compactionStatus.js';
import { useT, type MessageKey } from './i18n.js';
import { SHORTCUTS } from './shortcuts.js';
import { loadStartup } from './startupLoad.js';
import { hasAppChrome } from './chrome.js';
import { TitleBar } from './components/TitleBar.js';
import { StatusBar } from './components/StatusBar.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { NavRail } from './components/NavRail.js';
import { railItem } from './railItems.js';
import { AboutNekko } from './components/AboutNekko.js';
import { WhatsNewSheet } from './components/WhatsNewSheet.js';
import { FeedbackSheet } from './components/FeedbackSheet.js';
import { AutumnBackground } from './components/AutumnBackground.js';
import { WinterBackground } from './components/WinterBackground.js';
import { syncAppActivity } from './appActivity.js';
import { startDecorClock } from './decorClock.js';
import { startTextZoom } from './textZoom.js';
import { ResourceHud } from './components/ResourceMonitor.js';
import { Toasts } from './components/Toasts.js';
import { SharedFoldersPrompt } from './components/profiles/SharedFoldersPrompt.js';
import { StepUpSheet } from './components/security/StepUpSheet.js';
import { PluginToolAskSheet } from './components/PluginToolAccess.js';
import { installStepUpHandler } from './stepUp.js';
import { CommandPalette } from './components/CommandPalette.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { UpdateMoments } from './components/UpdateMoments.js';
import { UpdatesDialog } from './components/onboarding/UpdatesOffer.js';
import { NetworkAskDialog } from './components/NetworkAskDialog.js';
import { PhoneAutomationsDialog } from './components/PhoneAutomationsAsk.js';
import { AddComputerDialog } from './components/fleet/AddComputerAsk.js';
import { AppNotices } from './components/AppNotices.js';
import { RelayPairing } from './components/RelayPairing.js';
import { MergedWorktreeNotice } from './components/StorageAudit.js';
import { DiskDropNotice, LowDiskNotice } from './components/LowDiskNotice.js';
import { BillingNoticeBand } from './components/BillingNoticeBand.js';
import { useBillingNoticesSync } from './billingNotices.js';
import { useBillingNotifications } from './billingNotifications.js';
import { openSettingsPage } from './settingsPage.js';
import { parkedWallKey } from './commandWall.js';
import { profilesEnabled } from './profiles.js';
import { DeepLinkListener } from './components/DeepLink.js';
import { CustomizeExperience } from './components/CustomizeExperience.js';
import { CommandCenterView } from './views/CommandCenterView.js';
import { AgentsPage } from './components/CustomLayout.js';
import { MissingSurface } from './components/MissingSurface.js';
import { usePluginSlot } from './mods/PluginSlot.js';
import { ModFrame } from './mods/ModFrame.js';
import { officialSurface } from '@nekko-agent/shared';
import { ViewSkeleton } from './components/Skeleton.js';
import { frameCommitted } from './framePainted.js';
import { followArrangement } from './layouts.js';
import {
  ArtifactsView, DesignBoardView, FleetView, GitView, MemoryView, ModelsWorkspace, OnboardingView, PluginsView,
  SettingsView, TrainingView, WorkflowsView, prefetchViews,
} from './lazyViews.js';
import { ClaudePlanSheet } from './components/claude/ClaudeAgent.js';
import { useFleetQueue } from './components/FleetSend.js';
import { useFleetProfile, useHasFleet, useSharedAllocation } from './fleet.js';
import { tx, useTexts, msg } from './texts.js';
/** Each view's page, by registry id; an id with no page draws a placeholder (#4332). */
const VIEW_BODIES: Partial<Record<View, () => React.JSX.Element>> = {
  // A plugin's layout can draw the Agents page (#4336).
  command: () => <AgentsPage nekko={<CommandCenterView />} />,
  artifacts: () => <ArtifactsView />,
  training: () => <TrainingView />,
  workflows: () => <WorkflowsView />,
  design: () => <DesignBoardView />,
  models: () => <ModelsWorkspace />,
  // Skills and Connectors are sections of Plugins (#5461, #5464); `setView` opens the page on them.
  skills: () => <PluginsView />,
  connectors: () => <PluginsView />,
  plugins: () => <PluginsView />,
  git: () => <GitView />,
  memory: () => <MemoryView />,
  fleet: () => <FleetView />,
  settings: () => <SettingsView />,
};

/** The page for a view: Model Server is a part of Models. */
function ViewBody({ view }: { view: View }) {
  const page = view === 'modelserver' ? 'models' : view;
  const Body = officialSurface(`view.${page}`) ? VIEW_BODIES[page] : undefined;
  return Body ? <Body /> : <MissingSurface id={`view.${page}`} />;
}

/** Phone bottom-tab destinations (the remote-control essentials). */
const MOBILE_NAV: View[] = ['command', 'workflows', 'training', 'settings'];

// Once: the built-in arrangement follows the chosen layout (layouts.ts).
followArrangement();

export function App() {
  useTexts();
  useBillingNoticesSync();
  useBillingNotifications();
  // Fleet's queue (#5217) runs wherever the app is, not only on the Fleet page.
  useFleetProfile();
  useSharedAllocation();
  useFleetQueue();
  const { view, setView, settings, settingsLoaded, providers, providersLoaded, onboardingOpen, onboardingRun, refreshSessions, refreshTerminals } = useStore(
    useShallow((s) => ({
      view: s.view,
      setView: s.setView,
      settings: s.settings,
      settingsLoaded: s.settingsLoaded,
      providers: s.providers,
      providersLoaded: s.providersLoaded,
      onboardingOpen: s.onboardingOpen,
      onboardingRun: s.onboardingRun,
      refreshSessions: s.refreshSessions,
      refreshTerminals: s.refreshTerminals,
    })),
  );
  const t = useT();

  // Plugin pages (#4336): panels placed in `main` open in the main area; NavRail lists them.
  const pluginPage = useStore((s) => s.pluginPage);
  const pluginPages = usePluginSlot('main');
  const openPage = pluginPages.find((p) => p.id === pluginPage) ?? null;
  const agentsVisible = !openPage && view === 'command';
  // Once opened, the board stays behind every other page, so coming back to it is a
  // switch and not a rebuild. Activity disconnects its effects (shortcuts, subscriptions
  // and draft sync) while it is hidden. Another profile or saved wall lets it go.
  const wallKey = parkedWallKey(settings?.activeProfileId, settings?.commandWall);
  // Setup covers the page, so Tab and screen readers must not reach what is behind it.
  const [setupCovers, setSetupCovers] = useState(false);
  const canPark = !onboardingOpen && settingsLoaded;
  const [parkedKey, setParkedKey] = useState<string | null>(null);
  useEffect(() => {
    if (agentsVisible) setParkedKey(wallKey);
    else if (!canPark || parkedKey !== wallKey) setParkedKey(null);
  }, [agentsVisible, canPark, wallKey, parkedKey]);
  const hasFleet = useStore((s) => s.hasFleet);
  const mobileNav = MOBILE_NAV.filter((v) => viewEnabled(v, settings));

  // The frame is on screen: the launch cover can lift (main.tsx).
  useEffect(() => frameCommitted(), []);

  // A guarded call the computer refuses `step-up-required` opens the step-up sheet (SK-4, SK-5).
  useEffect(() => installStepUpHandler(window.nekko), []);

  // A plugin changed in any app or from the CLI (`plugin dev` reinstalls on each save, #4342):
  // its themes, panels and skills come again, and its open panels load the new version.
  useEffect(() => window.nekko.onPluginsChanged?.(() => {
    const s = useStore.getState();
    void s.loadPluginThemes?.();
    void s.loadPluginSurfaces?.();
    void s.refreshSkills?.();
  }), []);

  // If the surface you're looking at gets switched off (say from another
  // client over the same settings file), land somewhere real.
  useEffect(() => {
    if (!viewEnabled(view, settings)) setView('command');
  }, [view, settings, hasFleet, setView]);

  // Fold every running turn for the whole app, not just the visible one. A chat
  // pane is a view of this; without it, switching workspaces unmounted the only
  // listener and the run's output went nowhere until the next event arrived.
  useEffect(() => startLiveRuns(), []);
  // Each chat's token rate, for the activity row's tok/min, counted the same way.
  useEffect(() => startTokenRate(), []);
  // A toast when one chat uses tokens far faster than usual, for minutes on end.
  useEffect(() => startUsageBurst(), []);
  // Dropped events may include a chat's title, status or end: read the list again (#2269).
  useEffect(() => window.nekko.onEngineLagged?.(() => { void useStore.getState().refreshSessions(); }), []);
  // The other views load after first paint, one idle slice each, so a tab switch never waits on a fetch.
  useEffect(() => prefetchViews(), []);
  useEffect(() => {
    const { refreshComputers, refreshSessions: refreshChats } = useStore.getState();
    void refreshComputers();
    return window.nekko.onComputersUpdated?.(() => {
      void refreshComputers();
      void refreshChats();
    });
  }, []);
  useEffect(() => startSessionSummaryRefresh(refreshSessionsSoon), []);
  useEffect(() => startShareRefresh(), []);
  useEffect(() => startShareArrivalNotes(), []);
  useEffect(() => {
    void sendUnsentEdits();
    const again = () => void sendUnsentEdits();
    window.addEventListener('online', again);
    window.addEventListener('focus', again);
    return () => { window.removeEventListener('online', again); window.removeEventListener('focus', again); };
  }, []);
  // Take only the streams of the chats this window shows (agentSubscription.ts);
  // every chat's start, waits and end still arrive for the sidebar and board.
  useEffect(() => startAgentSubscription({ list: () => useStore.getState().sessions, watch: (fn) => useStore.subscribe(fn) }), []);
  useEffect(() => startCompactionStatus(), []);
  // An OS notification when a chat you are not looking at finishes or needs you.
  useEffect(() => startDesktopNotifications(), []);
  // The engine crashed and came back: offer to send the team a report.
  useEffect(() => startCrashHelp(), []);
  // Reports on under older terms: say once a week that there are new ones to accept.
  useEffect(() => startTelemetryTermsReminder(), []);
  // Hold looping decorations still while the window is unfocused or hidden.
  useEffect(() => syncAppActivity(), []);
  // Step the looping decorations on a clock of their own, not every frame.
  useEffect(() => startDecorClock(), []);
  // Ctrl/⌘ + Plus/Minus and Ctrl/⌘ + wheel step the text size; Ctrl/⌘+0 resets it.
  useEffect(() => startTextZoom(), []);

  // Agents idle past Settings → Archive idle agents after (a month unless
  // changed) are archived: the same reversible archive the window's Archive does.
  // Waits for settings and the chat list so the user's choice is the one used.
  const sweepReady = useStore((s) => s.settingsLoaded && !!s.settings && s.sessions.length > 0);
  const autoArchiveSetting = useStore((s) => s.settings?.autoCompleteAfterDays);
  const profilesOn = useStore((s) => profilesEnabled(s.settings));
  useHasFleet();
  useEffect(() => {
    if (!sweepReady) return;
    const sweep = () => {
      void useStore.getState().autoArchiveIdle().catch(() => { /* retried next sweep */ });
      // Chats opened and never touched in an earlier run (a crash, a quit) are not kept.
      if (!isScreenWindow) void useStore.getState().sweepEmptyChats({ staleOnly: true }).catch(() => { /* retried next sweep */ });
    };
    sweep();
    const t = window.setInterval(sweep, 6 * 60 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [sweepReady, autoArchiveSetting]);

  // A background catalog check (Settings → Updates), a finished download or a
  // provider change can land a new model list mid-session: re-list so pickers
  // show it immediately (modelCatalog.ts).
  const modelCatalog = useModelCatalogVersion();
  useEffect(() => {
    if (!modelCatalog) return;
    const { activeProviderId, reloadModels } = useStore.getState();
    if (activeProviderId) void reloadModels(activeProviderId).catch(() => {});
  }, [modelCatalog]);

  useEffect(() => {
    // Restore the saved provider/model before catalog loading chooses a fallback.
    const stopLoad = loadStartup();
    refreshSessions();
    refreshTerminals();
    useStore.getState().refreshSkills();
    let reusableVersion = 0;
    let prefsVersion = 0;
    const stopReusable = window.nekko.onCloudStatus?.(({ sync }) => {
      // The profile's name, icon, look or a setting changed on another device.
      const prefs = sync.prefsVersion ?? 0;
      if (prefs !== prefsVersion) {
        prefsVersion = prefs;
        if (prefs) void useStore.getState().refreshSettings(false).then(() => useStore.getState().applyTheme());
      }
      const version = sync.reusableVersion ?? 0;
      if (version === reusableVersion) return;
      reusableVersion = version;
      if (!version) return;
      void useStore.getState().refreshSettings(false);
      void useStore.getState().refreshSkills();
    });
    // Probe for Hypergate once at startup so the pairing is offered wherever
    // the user happens to be, not only after they open Settings.
    useStore.getState().refreshHypergate();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => useStore.getState().applyTheme();
    mq.addEventListener('change', onChange);

    // Global keyboard shortcuts (chords + their hint labels live in shortcuts.ts).
    const onKey = (e: KeyboardEvent) => {
      // While the setup wizard owns the screen its own keys apply (arrows,
      // Esc); firing global shortcuts underneath it would be a surprise.
      if (useStore.getState().onboardingOpen) return;
      if (SHORTCUTS.palette.matches(e)) {
        e.preventDefault();
        useStore.getState().setPaletteOpen(!useStore.getState().paletteOpen);
      } else if (SHORTCUTS.searchChats.matches(e)) {
        e.preventDefault();
        useStore.setState((s) => ({ view: 'command', chatFinderOpen: s.view !== 'command' || !s.chatFinderOpen }));
      } else if (SHORTCUTS.newAgent.matches(e)) {
        e.preventDefault();
        useStore.getState().newChat();
      } else if (SHORTCUTS.newMedia.matches(e)) {
        e.preventDefault();
        void useStore.getState().newImageChat().catch((error: Error) => useStore.getState().pushToast('error', error.message));
      } else if (SHORTCUTS.newTerminal.matches(e)) {
        e.preventDefault();
        useStore.getState().newTerminal();
      } else if (SHORTCUTS.contextPanel.matches(e)) {
        e.preventDefault();
        useStore.getState().toggleContextPanel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      stopLoad();
      stopReusable?.();
      mq.removeEventListener('change', onChange);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Native (mobile) only: notify when an agent run finishes while the app is
  // backgrounded. Local notification, no push backend / APNs / FCM needed.
  useEffect(() => {
    const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    let off: (() => void) | undefined;
    let nid = 1;
    (async () => {
      try {
        const { LocalNotifications } = await import('@capacitor/local-notifications');
        await LocalNotifications.requestPermissions();
        off = window.nekko.onAgentEvent((e) => {
          if (e.type === 'done' && document.hidden) {
            LocalNotifications.schedule({
              notifications: [{ id: nid++, title: 'Nekko Agent finished', body: 'Your task is ready in Nekko Agent.' }],
            }).catch(() => {});
          }
        });
      } catch {
        /* plugin unavailable */
      }
    })();
    return () => off?.();
  }, []);

  // Native (mobile) only: register for remote push and hand the token to the
  // relay, so a finished run can notify the phone even when it's offline.
  useEffect(() => {
    const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;
    let cancelled = false;
    (async () => {
      try {
        const { PushNotifications } = await import('@capacitor/push-notifications');
        const platform = cap.getPlatform?.() === 'android' ? 'android' : 'ios';
        const perm = await PushNotifications.requestPermissions();
        if (perm.receive !== 'granted') return;
        await PushNotifications.addListener('registration', (t) => {
          if (!cancelled) window.nekko.registerPushToken(t.value, platform).catch(() => {});
        });
        await PushNotifications.register();
      } catch {
        /* push not configured in this build */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  return (
    // viewport-fit=cover hands the notch and the rounded corners to the page:
    // the shell keeps clear of them (all zero on a desktop).
    <div className="flex h-full w-full flex-col" style={{ background: 'var(--field, var(--paper))', padding: 'env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) 0 env(safe-area-inset-left, 0px)' }}>
      {/* With the Lilac / Lavender pixel field on, the shell stays see-through so
          the dots (drawn behind it) show in the space around the panels; the
          body still paints --paper beneath them. */}
      {/* The window's own title bar, in the desktop shell only. */}
      <ErrorBoundary label={msg('Title bar')}><TitleBar /></ErrorBoundary>
      <ErrorBoundary label={msg('About')}><AboutNekko /></ErrorBoundary>
      <ErrorBoundary label={msg("What's new")}><WhatsNewSheet /></ErrorBoundary>
      <ErrorBoundary label={msg('Feedback')}><FeedbackSheet /></ErrorBoundary>

      {/* The frame paints straight away; until settings arrive, any page but Agents is its skeleton. */}
      <>
          <div className="relative flex min-h-0 w-full flex-1">
            {/* Left rail (components/NavRail). Hidden on phones, where the bottom tab bar below takes over. */}
        <div className="contents" inert={setupCovers}><NavRail profilesOn={profilesOn} /></div>

        {/* Main (bottom padding on phones so the tab bar never covers content,
            the home indicator's inset included) */}
        <main inert={setupCovers} className="relative flex min-w-0 flex-1 flex-col pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0">
          {settingsLoaded && <ErrorBoundary label={msg('Worktree reminder')}><MergedWorktreeNotice /></ErrorBoundary>}
          <ErrorBoundary label={msg('Billing notice')}><BillingNoticeBand openAccount={() => openSettingsPage('plan')} /></ErrorBoundary>
          {settingsLoaded && <ErrorBoundary label={msg('Low disk')}><LowDiskNotice openStorage={() => openSettingsPage('storage')} /></ErrorBoundary>}
          {settingsLoaded && <ErrorBoundary label={msg('Disk drop')}><DiskDropNotice openStorage={() => openSettingsPage('storage')} /></ErrorBoundary>}
          {providersLoaded && providers.length === 0 && view !== 'models' && view !== 'modelserver' && view !== 'settings' && (
            <button
              className="flex items-center justify-center gap-2 border-b border-line py-2 text-sm"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              onClick={() => setView('models')}
            >
              <span className="font-medium">{tx('Get started:')}</span> {tx('connect your first model in Models →')}
            </button>
          )}
          {(agentsVisible || (canPark && parkedKey === wallKey)) && (
            <React.Activity mode={agentsVisible ? 'visible' : 'hidden'}>
              <ErrorBoundary key={String(onboardingOpen)} label={t('nav.command')}>
                <Suspense fallback={<ViewSkeleton />}><ViewBody view="command" /></Suspense>
              </ErrorBoundary>
            </React.Activity>
          )}
          {!agentsVisible && <>
          {/* Keyed on the wizard too: setup writes wall prefs (the Monitors panel) the open view loaded before it. */}
          <ErrorBoundary key={`${openPage ? openPage.id : view === 'modelserver' ? 'models' : view}${onboardingOpen ? ':setup' : ''}`} label={openPage ? openPage.label : t(`nav.${view}`)}>
          {/* The Agents page is drawn before settings arrive: its panel, zones and toolbar
              paint at once, and only the chat list and each chat show loading. */}
          {openPage ? <div className="min-h-0 flex-1" data-plugin-page-body={openPage.id}><ModFrame surface={openPage} /></div> : !settingsLoaded && view !== 'command' ? <ViewSkeleton /> : (
          // A view whose code is not loaded yet shows its skeleton, which waits a beat so a quick load never flashes it.
          <Suspense fallback={<ViewSkeleton />}>
          <ViewBody view={view} />
          </Suspense>)}
          </ErrorBoundary>
          </>}
        </main>

        {/* First-run setup wizard: covers nav + main but leaves the window's
            title bar (and its OS buttons) reachable above it. */}
        {settingsLoaded && onboardingOpen && <ErrorBoundary label={msg('Setup')}><Suspense fallback={null}><OnboardingView key={onboardingRun} onCovers={setSetupCovers} /></Suspense></ErrorBoundary>}
      </div>
      {/* The optional status bar (#4959): branch, folder, model, context and CPU along the bottom. */}
      {hasAppChrome && <ErrorBoundary label={msg('Status bar')}><StatusBar /></ErrorBoundary>}

      {/* Phone bottom tab bar: the remote-control surface. The long tail of
          destinations (models, connectors, …) stays reachable via ⌘K / More. */}
      <nav
        inert={setupCovers}
        className="fixed inset-x-0 bottom-0 z-40 flex items-stretch justify-around border-t border-line md:hidden"
        style={{ background: 'var(--paper)', paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}
      >
        {mobileNav.map((v) => {
          const item = railItem(v);
          const { Icon } = item;
          return (
            <button
              key={v}
              className="phone-tab flex flex-1 flex-col items-center gap-0.5 py-1"
              style={view === v ? { color: 'var(--accent)' } : { color: 'var(--ink-faint)' }}
              aria-label={t(item.labelKey)}
              onClick={() => setView(v)}
            >
              <span className="grid h-7 w-7 place-items-center"><Icon /></span>
              <span className="text-2xs font-medium">{t(item.labelKey)}</span>
            </button>
          );
        })}
      </nav>

      </>

      {/* Global overlays stay mounted even while settings load, so deep links,
          toasts, and update banners keep working on any settings failure. */}
      {settings?.themePreset === 'autumn' && <AutumnBackground />}
      {settings?.themePreset === 'winter' && <WinterBackground />}
      <ErrorBoundary label={msg('Customize')}><CustomizeExperience /></ErrorBoundary>
      <ErrorBoundary label={msg('Updates')}><UpdateBanner /></ErrorBoundary>
      <ErrorBoundary label={msg('Updates')}><UpdateMoments /></ErrorBoundary>
      {/* After setup: the Nekko Cloud updates pop-up, once (the auto-update question waits for it). */}
      <ErrorBoundary label={msg('Updates offer')}><UpdatesDialog /></ErrorBoundary>
      <ErrorBoundary label={msg('Network access')}><NetworkAskDialog /></ErrorBoundary>
      <ErrorBoundary label={msg('Phone automations')}><PhoneAutomationsDialog /></ErrorBoundary>
      <ErrorBoundary label={msg('Fleet')}><AddComputerDialog /></ErrorBoundary>
      <ErrorBoundary label={msg('Notices')}><AppNotices /></ErrorBoundary>
      <ErrorBoundary label={msg('Pairing')}><RelayPairing /></ErrorBoundary>
      {/* The desktop shell carries the resource chip in its title bar; elsewhere it floats bottom-right. */}
      {!hasAppChrome && view !== 'command' && <ErrorBoundary label={msg('Resource monitor')}><ResourceHud /></ErrorBoundary>}
      <ErrorBoundary label={msg('Command palette')}><CommandPalette /></ErrorBoundary>
      <ErrorBoundary label={msg('Links')}><DeepLinkListener /></ErrorBoundary>
      <ErrorBoundary label={msg('Claude plan')}><ClaudePlanSheet /></ErrorBoundary>
      <ErrorBoundary label={msg('Notifications')}><Toasts /></ErrorBoundary>
      <ErrorBoundary label={msg('Shared folders')}><SharedFoldersPrompt /></ErrorBoundary>
      <ErrorBoundary label={msg('Step-up')}><StepUpSheet /></ErrorBoundary>
      <ErrorBoundary label={msg('Plugin tool requests')}><PluginToolAskSheet /></ErrorBoundary>
    </div>
  );
}
