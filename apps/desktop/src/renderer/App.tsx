import React, { Suspense, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { navOrder, moveNav, rememberRail, rememberedRail, sidebarViewVisible, NAV_ORDER_VERSION, placeGitUnderLibrary } from './nav-order.js';
import { useStore, viewEnabled, type View } from './store.js';
import { isScreenWindow } from './displays.js';
import { startCrashHelp } from './crashHelp.js';
import { startTelemetryTermsReminder } from './telemetryTerms.js';
import { useModelCatalogVersion } from './modelCatalog.js';
import { startLiveRuns } from './liveRuns.js';
import { startSessionSummaryRefresh } from './sessionSummaryRefresh.js';
import { startAgentSubscription } from './agentSubscription.js';
import { startDesktopNotifications } from './notifications.js';
import { startCompactionStatus } from './compactionStatus.js';
import { useT, type MessageKey } from './i18n.js';
import { SHORTCUTS } from './shortcuts.js';
import { loadStartup } from './startupLoad.js';
import { hasAppChrome } from './chrome.js';
import { TitleBar } from './components/TitleBar.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { BrandMark } from './components/BrandMark.js';
import { RailBackdrop } from './components/RailBackdrop.js';
import { AboutNekko } from './components/AboutNekko.js';
import { WhatsNewSheet } from './components/WhatsNewSheet.js';
import { FeedbackSheet, openFeedback } from './components/FeedbackSheet.js';
import { FeedbackIcon } from './icons.js';
import { AutumnBackground } from './components/AutumnBackground.js';
import { WinterBackground } from './components/WinterBackground.js';
import { syncAppActivity } from './appActivity.js';
import { startDecorClock } from './decorClock.js';
import { startTextZoom } from './textZoom.js';
import { NekkoAvatar } from './components/Mascot.js';
import { ResourceHud } from './components/ResourceMonitor.js';
import { Toasts } from './components/Toasts.js';
import { StepUpSheet } from './components/security/StepUpSheet.js';
import { PluginToolAskSheet } from './components/PluginToolAccess.js';
import { installStepUpHandler } from './stepUp.js';
import { CommandPalette } from './components/CommandPalette.js';
import { UpdateBanner } from './components/UpdateBanner.js';
import { AppNotices } from './components/AppNotices.js';
import { RelayPairing } from './components/RelayPairing.js';
import { MergedWorktreeNotice } from './components/StorageAudit.js';
import { LowDiskNotice } from './components/LowDiskNotice.js';
import { BillingNoticeBand } from './components/BillingNoticeBand.js';
import { useBillingNoticesSync } from './billingNotices.js';
import { useBillingNotifications } from './billingNotifications.js';
import { openSettingsPage } from './settingsPage.js';
import { ProfileSwitcher } from './components/profiles/ProfileSwitcher.js';
import { profilesEnabled } from './profiles.js';
import { DeepLinkListener } from './components/DeepLink.js';
import { CustomizeExperience } from './components/CustomizeExperience.js';
import { CommandCenterView } from './views/CommandCenterView.js';
import { MissingSurface } from './components/MissingSurface.js';
import { usePluginSlot } from './mods/PluginSlot.js';
import { ModFrame } from './mods/ModFrame.js';
import { CubeIcon } from './icons.js';
import { officialSurface, officialSurfaces, surfaceName } from '@nekko-agent/shared';
import { ViewSkeleton } from './components/Skeleton.js';
import { frameCommitted } from './framePainted.js';
import {
  ArtifactsView, ConnectorsView, DesignBoardView, GitView, MemoryView, ModelsWorkspace, OnboardingView,
  SettingsView, SkillsView, TrainingView, WorkflowsView, prefetchViews,
} from './lazyViews.js';
import { ClaudePlanSheet } from './components/claude/ClaudeAgent.js';
import {
  ArtifactsColorIcon,
  SkillsColorIcon,
  TrainingColorIcon,
  AutomationsColorIcon,
  DesignColorIcon,
  ModelsColorIcon,
  ConnectorsColorIcon,
  GitColorIcon,
  MemoryColorIcon,
  SettingsColorIcon,
} from './navIcons.js';

/** The Agent destination wears Aphelion herself, so the cat is the way in. */
// The nav rail's Agents cat is a plain silhouette: no eyes, so it reads as an icon beside the others rather than a face.
const AgentCatIcon = (_p: { className?: string }) => <NekkoAvatar size={22} stationary eyes={false} />;

type NavIcon = (p: { className?: string }) => React.JSX.Element;
const NAV_ICONS: Partial<Record<View, NavIcon>> = {
  command: AgentCatIcon,
  artifacts: ArtifactsColorIcon,
  git: GitColorIcon,
  skills: SkillsColorIcon,
  training: TrainingColorIcon,
  workflows: AutomationsColorIcon,
  design: DesignColorIcon,
  models: ModelsColorIcon,
  connectors: ConnectorsColorIcon,
  memory: MemoryColorIcon,
  settings: SettingsColorIcon,
};

// The rail is the registry's views that may sit in it, in its order (#4332).
// Git sits under Library (2026-12-06); saved orders get the same move once (placeGitUnderLibrary).
export const NAV: Array<{ view: View; labelKey: MessageKey; Icon: NavIcon }> = officialSurfaces('view', 'rail').flatMap((s) => {
  const view = surfaceName(s.id) as View;
  const Icon = NAV_ICONS[view];
  return Icon ? [{ view, labelKey: `nav.${view}` as MessageKey, Icon }] : [];
});

/** Each view's page, by registry id; an id with no page draws a placeholder. */
const VIEW_BODIES: Partial<Record<View, () => React.JSX.Element>> = {
  command: () => <CommandCenterView />,
  artifacts: () => <ArtifactsView />,
  skills: () => <SettingsDestination><SkillsView /></SettingsDestination>,
  training: () => <TrainingView />,
  workflows: () => <WorkflowsView />,
  design: () => <DesignBoardView />,
  models: () => <ModelsWorkspace />,
  connectors: () => <SettingsDestination><ConnectorsView /></SettingsDestination>,
  git: () => <GitView />,
  memory: () => <MemoryView />,
  settings: () => <SettingsView />,
};

/** The page for a view: Model Server is a part of Models. */
function ViewBody({ view }: { view: View }) {
  const page = view === 'modelserver' ? 'models' : view;
  const Body = officialSurface(`view.${page}`) ? VIEW_BODIES[page] : undefined;
  return Body ? <Body /> : <MissingSurface id={`view.${page}`} />;
}

/** Phone bottom-tab destinations (the remote-control essentials). */
const MOBILE_NAV: View[] = ['command', 'training', 'workflows', 'settings'];

export function App() {
  useBillingNoticesSync();
  useBillingNotifications();
  const { view, setView, settings, settingsLoaded, providers, providersLoaded, onboardingOpen, refreshSessions, refreshTerminals } = useStore(
    useShallow((s) => ({
      view: s.view,
      setView: s.setView,
      settings: s.settings,
      settingsLoaded: s.settingsLoaded,
      providers: s.providers,
      providersLoaded: s.providersLoaded,
      onboardingOpen: s.onboardingOpen,
      refreshSessions: s.refreshSessions,
      refreshTerminals: s.refreshTerminals,
    })),
  );
  const t = useT();

  // Experimental surfaces only exist in the nav once their Settings flag is on.
  const [draggedNav, setDraggedNav] = useState<View | null>(null);
  const [dropNav, setDropNav] = useState<View | null>(null);
  const order = navOrder(NAV.map(n => n.view), settings?.navOrder);
  // Until settings arrive the rail is drawn as it last showed, so the frame paints at once and does not reshuffle.
  const [railBeforeSettings] = useState(() => rememberedRail(NAV.map(n => n.view)));
  const visibleNav = !settingsLoaded && railBeforeSettings
    ? railBeforeSettings.map(v => NAV.find(n => n.view === v)!)
    : order.map(v => NAV.find(n => n.view === v)!).filter(n => viewEnabled(n.view, settings) && sidebarViewVisible(n.view, settings?.sidebarViews));
  const railKey = visibleNav.map(n => n.view).join(',');
  useEffect(() => { if (settingsLoaded) rememberRail(railKey.split(',')); }, [settingsLoaded, railKey]);
  // Plugin pages (#4336): panels placed in `main` join the rail after the destinations.
  const pluginPage = useStore((s) => s.pluginPage);
  const pluginPages = usePluginSlot('main');
  const openPage = pluginPages.find((p) => p.id === pluginPage) ?? null;
  const activeNavIndex = openPage ? -1 : visibleNav.findIndex(n => n.view === (view === 'modelserver' ? 'models' : view));
  const reorder = async (from: View, to: View) => {
    const previous = settings;
    const nextOrder = moveNav(order, from, to);
    useStore.setState({ settings: { ...settings!, navOrder: nextOrder } });
    try { useStore.setState({ settings: await window.nekko.updateSettings({ navOrder: nextOrder, navOrderVersion: NAV_ORDER_VERSION }) }); }
    catch (e) { useStore.setState({ settings: previous }); useStore.getState().pushToast('error', (e as Error).message); }
  };
  // A rail order saved before Git moved under Library gets that move once, then is left to the person.
  const savedOrder = settings?.navOrder;
  const savedVersion = settings?.navOrderVersion;
  useEffect(() => {
    if (!settingsLoaded || !savedOrder || (savedVersion ?? 1) >= NAV_ORDER_VERSION) return;
    const placed = placeGitUnderLibrary(navOrder(NAV.map(n => n.view), savedOrder));
    void window.nekko.updateSettings({ navOrder: placed, navOrderVersion: NAV_ORDER_VERSION })
      .then((next) => useStore.setState({ settings: next }))
      .catch(() => { /* the next launch tries again */ });
  }, [settingsLoaded, savedOrder, savedVersion]);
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
  }, [view, settings, setView]);

  // Fold every running turn for the whole app, not just the visible one. A chat
  // pane is a view of this; without it, switching workspaces unmounted the only
  // listener and the run's output went nowhere until the next event arrived.
  useEffect(() => startLiveRuns(), []);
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
  useEffect(() => startSessionSummaryRefresh(refreshSessions), [refreshSessions]);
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
    const stopReusable = window.nekko.onCloudStatus?.(({ sync }) => {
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
      <ErrorBoundary label="Title bar"><TitleBar /></ErrorBoundary>
      <ErrorBoundary label="About"><AboutNekko /></ErrorBoundary>
      <ErrorBoundary label="What's new"><WhatsNewSheet /></ErrorBoundary>
      <ErrorBoundary label="Feedback"><FeedbackSheet /></ErrorBoundary>

      {/* The frame paints straight away; until settings arrive, any page but Agents is its skeleton. */}
      <>
          <div className="relative flex min-h-0 w-full flex-1">
            {/* Left rail: icon-only at rest, expands over the content on hover to
            reveal each destination's label. Hidden on phones (hover is useless on
            touch), where the bottom tab bar below takes over. */}
        <nav className="pointer-events-none relative z-40 hidden w-[52px] shrink-0 md:block">
          <div className="rail absolute inset-y-0 left-0 flex flex-col py-4">
            <div className="rail-space-before" aria-hidden="true" />
            <div className="rail-group">
             <RailBackdrop />
            <div className="rail-destinations">
            {/* One tile slides to the active row. Where the brand row heads the
                list (no title bar), it starts below that 36px row and its 12px margin. */}
            <span
              className="rail-indicator"
              aria-hidden="true"
              style={{ '--i': Math.max(0, activeNavIndex), '--rail-head': hasAppChrome ? undefined : 'calc(48px + var(--rail-gap))', opacity: activeNavIndex < 0 ? 0 : 1 } as React.CSSProperties}
            />
            {/* The brand mark heads the rail. The wordmark joins it only where
                there is no title bar to carry it (web and phone builds), so the
                name is never shown twice. */}
            {!hasAppChrome && <div className="mb-3 flex h-9 items-center gap-2 px-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center text-ink"><BrandMark size={24} title={hasAppChrome ? undefined : 'Nekko Agent'} /></span>
              {!hasAppChrome && <span className="rail-label text-base font-semibold tracking-tight">Nekko Agent</span>}
            </div>}
            {visibleNav.map(({ view: v, labelKey, Icon }, navIndex) => (
              <button
                key={v}
                className={`nav-item ${!openPage && (view === 'modelserver' ? 'models' : view) === v ? 'active' : ''}`}
                aria-label={t(labelKey)}
                draggable={settingsLoaded}
                title={`${t(labelKey)}. Drag to reorder, or use Alt+Up / Alt+Down.`}
                style={{ ...({ '--n': navIndex } as React.CSSProperties), ...(dropNav === v ? { boxShadow: 'inset 0 2px var(--accent)' } : draggedNav === v ? { opacity: 0.5 } : {}) }}
                onDragStart={e => { e.dataTransfer.setData('text/plain', v); e.dataTransfer.effectAllowed = 'move'; setDraggedNav(v); }}
                onDragOver={e => { if (draggedNav) { e.preventDefault(); setDropNav(v); } }}
                onDrop={e => { e.preventDefault(); if (draggedNav) void reorder(draggedNav, v); setDraggedNav(null); setDropNav(null); }}
                onDragEnd={() => { setDraggedNav(null); setDropNav(null); }}
                onKeyDown={e => {
                  if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
                  e.preventDefault();
                  const i = visibleNav.findIndex(n => n.view === v);
                  const target = visibleNav[i + (e.key === 'ArrowUp' ? -1 : 1)];
                  if (target) void reorder(v, target.view);
                }}
                onClick={() => setView(v)}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center"><Icon /></span>
                <span className="rail-label text-sm font-medium">{t(labelKey)}</span>
              </button>
            ))}
            {pluginPages.map((p) => (
              <button
                key={p.id}
                className={`nav-item ${openPage?.id === p.id ? 'active' : ''}`}
                aria-label={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                title={`${p.label}, from ${p.from?.name ?? p.from?.plugin}`}
                onClick={() => useStore.getState().setPluginPage(p.id)}
                data-plugin-page={p.id}
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center"><CubeIcon /></span>
                <span className="rail-label text-sm font-medium">{p.label}</span>
              </button>
            ))}
            </div>
            {/* Not a destination: it opens the Send feedback sheet over the current view,
                so a divider sets it apart below the last destination. */}
            <div className="rail-divider" aria-hidden="true" />
            {profilesOn && <ErrorBoundary label="Profiles"><ProfileSwitcher label={(name) => `Profile: ${name}. Switch or edit profiles`} /></ErrorBoundary>}
            <button className="nav-item rail-feedback" aria-label={t('nav.feedback')} title={t('nav.feedback')} onClick={() => openFeedback('rail')} data-testid="rail-feedback">
              <span className="grid h-10 w-10 shrink-0 place-items-center text-ink-faint"><FeedbackIcon className="h-[18px] w-[18px]" /></span>
              <span className="rail-label text-sm font-medium">{t('nav.feedback')}</span>
            </button>
            </div>
            <div className="rail-space-after" aria-hidden="true" />
          </div>
        </nav>

        {/* Main (bottom padding on phones so the tab bar never covers content,
            the home indicator's inset included) */}
        <main className="relative flex min-w-0 flex-1 flex-col pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0">
          {settingsLoaded && <ErrorBoundary label="Worktree reminder"><MergedWorktreeNotice /></ErrorBoundary>}
          <ErrorBoundary label="Billing notice"><BillingNoticeBand openAccount={() => openSettingsPage('account')} /></ErrorBoundary>
          {settingsLoaded && <ErrorBoundary label="Low disk"><LowDiskNotice openStorage={() => openSettingsPage('storage')} /></ErrorBoundary>}
          {providersLoaded && providers.length === 0 && view !== 'models' && view !== 'modelserver' && view !== 'settings' && (
            <button
              className="flex items-center justify-center gap-2 border-b border-line py-2 text-sm"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              onClick={() => setView('models')}
            >
              <span className="font-medium">Get started:</span> connect your first model in Models →
            </button>
          )}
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
        </main>

        {/* First-run setup wizard: covers nav + main but leaves the window's
            title bar (and its OS buttons) reachable above it. */}
        {settingsLoaded && onboardingOpen && <ErrorBoundary label="Setup"><Suspense fallback={null}><OnboardingView /></Suspense></ErrorBoundary>}
      </div>

      {/* Phone bottom tab bar: the remote-control surface. The long tail of
          destinations (models, connectors, …) stays reachable via ⌘K / More. */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex items-stretch justify-around border-t border-line md:hidden"
        style={{ background: 'var(--paper)', paddingBottom: 'env(safe-area-inset-bottom)', paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)' }}
      >
        {mobileNav.map((v) => {
          const item = NAV.find((n) => n.view === v)!;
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
      <ErrorBoundary label="Customize"><CustomizeExperience /></ErrorBoundary>
      <ErrorBoundary label="Updates"><UpdateBanner /></ErrorBoundary>
      <ErrorBoundary label="Notices"><AppNotices /></ErrorBoundary>
      <ErrorBoundary label="Pairing"><RelayPairing /></ErrorBoundary>
      {/* The desktop shell carries the resource chip in its title bar; elsewhere it floats bottom-right. */}
      {!hasAppChrome && view !== 'command' && <ErrorBoundary label="Resource monitor"><ResourceHud /></ErrorBoundary>}
      <ErrorBoundary label="Command palette"><CommandPalette /></ErrorBoundary>
      <ErrorBoundary label="Links"><DeepLinkListener /></ErrorBoundary>
      <ErrorBoundary label="Claude plan"><ClaudePlanSheet /></ErrorBoundary>
      <ErrorBoundary label="Notifications"><Toasts /></ErrorBoundary>
      <ErrorBoundary label="Step-up"><StepUpSheet /></ErrorBoundary>
      <ErrorBoundary label="Plugin tool requests"><PluginToolAskSheet /></ErrorBoundary>
    </div>
  );
}

/** Catalog pages remain reachable from the rail, with a clear route back to Settings. */
function SettingsDestination({ children }: { children: React.ReactNode }) {
  return <div className="settings-destination">
    <div className="settings-bar"><div className="settings-back-bar"><button type="button" className="btn btn-ghost" onClick={() => useStore.getState().setView('settings')}><span aria-hidden="true">←</span> Back to Settings</button></div></div>
    <div className="settings-destination-content">{children}</div>
  </div>;
}
