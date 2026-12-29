import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { updateChecks, type AppInfo, type UpdateInfo } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { networkAskDue, useNetworkAsk } from '../networkAsk.js';
import { lineOf, markShown, openWhatsNew } from '../whatsNew.js';
import { GfCloseIcon } from '../gentleface-icons.js';
import { agentsBusy } from '../agentsBusy.js';
import { onLocalAgentWorking } from '../workingAgents.js';
import { BUILD_DATE, missedLines, openMissedUpdates, weeksOld } from '../updateMoments.js';
import { tx, useTexts } from '../texts.js';

const LS_LAST_VERSION = 'op_last_version';
/** How often a restart that is waiting for agents looks again, besides when a run ends. */
const WAIT_RECHECK_MS = 5_000;
const LS_SKIPPED_VERSION = 'nekko_skipped_update';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type UpdateStage =
  | 'unknown'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'waiting'
  | 'installing'
  | 'installed'
  | 'failed';

type RetryAction = 'check' | 'download' | 'download-install' | 'install';

export interface UpdaterState {
  app: AppInfo | null;
  /** The version the last launch ran, read before this launch replaced it; null on a first install. */
  previousVersion: string | null;
  info: UpdateInfo | null;
  stage: UpdateStage;
  error: string | null;
  check: (force?: boolean) => Promise<void>;
  downloadOnly: () => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  /** Restart into the downloaded update, once no agent is running. */
  install: () => Promise<void>;
  /** Keep running: a restart that was waiting for agents is called off. */
  cancelInstall: () => void;
  skip: () => void;
  retry: () => Promise<void>;
  dismissResult: () => void;
}

const UpdaterContext = createContext<UpdaterState | null>(null);

export function deriveUpdateStage({
  info,
  checking,
  installing,
  installed,
  skippedVersion,
  error,
  waiting = false,
}: {
  info: UpdateInfo | null;
  checking: boolean;
  installing: boolean;
  installed: string | null;
  skippedVersion: string | null;
  error: string | null;
  waiting?: boolean;
}): UpdateStage {
  if (checking) return 'checking';
  if (installed) return 'installed';
  if (installing) return 'installing';
  if (info?.state === 'error' || error) return 'failed';
  if (info?.state === 'downloading') return 'downloading';
  if (info?.version && info.version !== skippedVersion) {
    if (info.state === 'downloaded') return waiting ? 'waiting' : 'downloaded';
    if (info.state === 'available') return 'available';
  }
  if (!info) return 'unknown';
  return 'idle';
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const settings = useStore((s) => s.settings);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [previousVersion, setPreviousVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [justUpdated, setJustUpdated] = useState<string | null>(null);
  const [skippedVersion, setSkippedVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAction, setRetryAction] = useState<RetryAction>('check');

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    window.nekko.getAppInfo().then((ai) => {
      if (!live) return;
      // "Updated to version X", current version differs from the last one we saw.
      const last = localStorage.getItem(LS_LAST_VERSION);
      setPreviousVersion(last);
      setAppInfo(ai);
      if (last && last !== ai.version) setJustUpdated(ai.version);
      localStorage.setItem(LS_LAST_VERSION, ai.version);
      setSkippedVersion(localStorage.getItem(LS_SKIPPED_VERSION));
    });
    off = window.nekko.onUpdateEvent((next) => {
      setUpdate(next);
      setError(next.state === 'error' ? next.message ?? tx('Update failed.') : null);
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const check = useCallback(async (force = false) => {
    if (!force) {
      // Nobody asked: say nothing about looking, or about not being online.
      const found = await window.nekko.checkForUpdates({ quiet: true }).catch(() => null);
      if (found && found.state !== 'error') setUpdate(found);
      return;
    }
    setRetryAction('check');
    setChecking(true);
    setError(null);
    localStorage.removeItem(LS_SKIPPED_VERSION);
    setSkippedVersion(null);
    const [next] = await Promise.all([
      window.nekko.checkForUpdates().catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : tx('Update check failed.'));
        return null;
      }),
      sleep(500),
    ]);
    if (next) {
      setUpdate(next);
      setError(next.state === 'error' ? next.message ?? tx('Update check failed.') : null);
    }
    setChecking(false);
  }, []);

  // Once the user has opted into auto-update, do a check on load.
  useEffect(() => {
    if (settings?.autoUpdate) void check();
  }, [settings?.autoUpdate, check]);

  const restart = useCallback(async () => {
    setWaiting(false);
    setInstalling(true);
    setError(null);
    try {
      await window.nekko.quitAndInstall();
    } catch (cause) {
      setInstalling(false);
      setError(cause instanceof Error ? cause.message : tx('The update could not be installed.'));
    }
  }, []);

  // A restart would stop agents mid-task, so it waits for them. The web edition only reloads its page.
  const isWeb = appInfo?.edition === 'web';
  const install = useCallback(async () => {
    setRetryAction('install');
    setError(null);
    if (!isWeb && await agentsBusy()) setWaiting(true);
    else await restart();
  }, [isWeb, restart]);

  useEffect(() => {
    if (!waiting) return;

    let live = true;
    const look = async () => {
      if (!(await agentsBusy()) && live) {
        live = false;
        void restart();
      }
    };
    const timer = setInterval(() => void look(), WAIT_RECHECK_MS);
    const stopListening = onLocalAgentWorking((_, working) => { if (!working) void look(); });

    return () => {
      live = false;
      clearInterval(timer);
      stopListening();
    };
  }, [waiting, restart]);

  const cancelInstall = useCallback(() => setWaiting(false), []);

  const download = useCallback(async (installAfter: boolean) => {
    setRetryAction(installAfter ? 'download-install' : 'download');
    setError(null);
    const next = await window.nekko.downloadUpdate().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : tx('The update could not be downloaded.'));
      return null;
    });
    if (!next) return;
    setUpdate(next);
    if (next.state === 'error') {
      setError(next.message ?? tx('The update could not be downloaded.'));
      return;
    }
    if (installAfter && next.state === 'downloaded') await install();
  }, [install]);

  const downloadOnly = useCallback(() => download(false), [download]);
  const downloadAndInstall = useCallback(() => download(true), [download]);

  const skip = useCallback(() => {
    if (!update?.version) return;
    localStorage.setItem(LS_SKIPPED_VERSION, update.version);
    setSkippedVersion(update.version);
  }, [update?.version]);

  const retry = useCallback(async () => {
    if (retryAction === 'download') return downloadOnly();
    if (retryAction === 'download-install') return downloadAndInstall();
    if (retryAction === 'install') return install();
    return check(true);
  }, [retryAction, downloadOnly, downloadAndInstall, install, check]);

  const stage = deriveUpdateStage({
    info: update,
    checking,
    installing,
    installed: justUpdated,
    skippedVersion,
    error,
    waiting,
  });

  const value = useMemo<UpdaterState>(() => ({
    app: appInfo,
    previousVersion,
    info: update,
    stage,
    error,
    check,
    downloadOnly,
    downloadAndInstall,
    install,
    cancelInstall,
    skip,
    retry,
    dismissResult: () => setJustUpdated(null),
  }), [appInfo, previousVersion, update, stage, error, check, downloadOnly, downloadAndInstall, install, cancelInstall, skip, retry]);

  return <UpdaterContext.Provider value={value}>{children}</UpdaterContext.Provider>;
}

export function useUpdater(): UpdaterState {
  const value = useContext(UpdaterContext);
  if (!value) throw new Error('useUpdater must be used inside UpdateProvider');
  return value;
}

export function Spinner() {
  return (
    <svg className="update-spinner" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.5" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function UpdateProgress({ percent, installing = false }: { percent?: number; installing?: boolean }) {
  const known = !installing && percent != null;
  const value = known ? Math.max(0, Math.min(100, percent)) : undefined;
  return (
    <span
      className={`update-progress${known ? '' : ' update-progress-indeterminate'}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <span className="update-progress-fill" style={known ? { transform: `scaleX(${Math.max(0.03, value! / 100)})` } : undefined} />
    </span>
  );
}

/** The title-bar pill after an update: "What's new" opens the sheet, the ✕ only dismisses. */
export function UpdatedPill({ version, onOpen, onDismiss }: { version: string; onOpen: () => void; onDismiss: () => void }) {
  return (
    <span className="update-pill update-done" role="group" aria-label={tx('Updated to v{version}', { version })}>
      <button
        type="button"
        className="update-done-open"
        onClick={onOpen}
        aria-label={tx("Updated to v{version}. What's new", { version })}
        title={tx('Updated to v{version}', { version })}
        data-testid="update-whats-new"
      >
        {tx("What's new")}
      </button>

      <button type="button" className="update-done-dismiss" onClick={onDismiss} aria-label={tx('Dismiss')} title={tx('Dismiss')} data-testid="update-dismiss">
        <GfCloseIcon className="h-3 w-3" />
      </button>
    </span>
  );
}

export function UpdateControl() {
  useTexts();
  const updater = useUpdater();
  const [showDetails, setShowDetails] = useState(false);
  const { app, info, stage } = updater;
  const settings = useStore((s) => s.settings);
  const hasMissed = useMemo(() => !!app && missedLines(info?.highlights, app.version).length > 0, [app, info?.highlights]);
  const versionPill = useRef<HTMLButtonElement>(null);
  // Set by the pill's ✕: the button it was pressed on goes away, so focus moves to the version pill.
  const focusVersion = useRef(false);

  useEffect(() => {
    if (stage === 'installed' || !focusVersion.current) return;

    focusVersion.current = false;
    versionPill.current?.focus();
  }, [stage]);

  if (!app || app.edition !== 'desktop') return null;

  const version = app.version;
  const target = info?.version ?? '';
  const wrap = (children: ReactNode, extra = '') => <span className={`titlebar-updater ${extra}`}>{children}</span>;

  if (stage === 'checking') {
    return wrap(<span className="update-pill update-busy" role="status" aria-live="polite"><Spinner /> {tx('Checking…')}</span>);
  }

  if (stage === 'downloading') {
    return wrap(
      <span className="update-downloading" role="status" aria-label={tx('Downloading v{version}', { version: target })} title={tx('Downloading v{version}', { version: target })}>
        <UpdateProgress percent={info?.percent} />
        <b className="update-percent">{info?.percent ?? 0}%</b>
      </span>,
    );
  }

  if (stage === 'installing') {
    return wrap(
      <span className="update-pill update-busy update-progress-pill" role="status" aria-live="polite">
        <Spinner /> {tx('Installing v{version}', { version: target })}
        <UpdateProgress installing />
        <span className="update-percent text-ink-faint">{tx('restarting')}</span>
      </span>,
    );
  }

  if (stage === 'installed') {
    return wrap(
      <UpdatedPill
        version={version}
        onOpen={() => { openWhatsNew(); updater.dismissResult(); }}
        onDismiss={() => { focusVersion.current = true; markShown(lineOf(version)); updater.dismissResult(); }}
      />,
    );
  }

  if (stage === 'failed') {
    return wrap(
      <>
        <span className="update-pill update-failed" title={updater.error ?? tx('Update failed')}>{tx('Update failed')}</span>
        <button className="title-update-action" onClick={() => void updater.retry()}>{tx('Retry')}</button>
        <button className="title-update-action title-update-secondary" onClick={() => setShowDetails((shown) => !shown)} aria-expanded={showDetails}>{tx('Details')}</button>
        {showDetails && <span className="update-error-detail" role="alert">{updater.error ?? tx('The update failed. Try again or check the latest release.')}</span>}
      </>,
    );
  }

  if (stage === 'available') {
    return wrap(
      <>
        {hasMissed && <button className="title-update-action" onClick={openMissedUpdates} data-testid="update-missed">{tx("What's new")}</button>}
        <button className="title-update-action title-update-primary" onClick={() => void updater.downloadOnly()} title={tx('Update available: v{version}', { version: target })} data-testid="update-start">{tx('Update')}</button>
      </>,
    );
  }

  if (stage === 'downloaded') {
    return wrap(
      <button className="title-update-action title-update-primary" onClick={() => void updater.install()} title={tx('Ready to install v{version}.', { version: target })} data-testid="update-restart">{tx('Restart to update')}</button>,
    );
  }

  if (stage === 'waiting') {
    return wrap(
      <>
        <span role="status">{tx('Waiting for agents')}</span>
        <button className="title-update-action" onClick={updater.cancelInstall} data-testid="update-cancel">{tx('Cancel')}</button>
      </>,
    );
  }

  // Nobody is looking for updates: once the build is weeks old, say so beside a way to look.
  const weeks = stage !== 'idle' && settings && !updateChecks(settings).app ? weeksOld(BUILD_DATE, Date.now()) : null;
  if (weeks !== null) {
    return wrap(
      <>
        <span>{tx('{n} weeks old', { n: weeks })}</span>
        <button ref={versionPill} className="title-update-action" onClick={() => void updater.check(true)} title={tx('Current version {version}', { version })} data-testid="update-check">{tx('Check')}</button>
      </>,
    );
  }

  const checked = info?.state === 'none' && !info.message;
  return wrap(
    <button
      ref={versionPill}
      className="update-pill update-version"
      onClick={() => void updater.check(true)}
      aria-label={checked ? tx('Check for updates. Current version {version}, latest.', { version }) : tx('Check for updates. Current version {version}.', { version })}
      title={checked ? tx('You are on the latest version. Click to check again.') : tx('Check for updates')}
    >
      <span className="update-version-value">v{version}{checked && <span className="update-latest"> · {tx('latest')}</span>}</span>
      <span className="update-check-label">{tx('Check for updates')}</span>
    </button>,
  );
}

/**
 * Top-right update surface. Three jobs:
 *  1. First run (desktop): ask whether to auto-check for updates, once setup is done.
 *  2. When a newer version is available: offer an Update button.
 *  3. Right after updating: confirm the new version + link to the release notes.
 */
export function UpdateBanner() {
  useTexts();
  const settings = useStore((s) => s.settings);
  const refreshSettings = useStore((s) => s.refreshSettings);
  // The prompt waits until setup closes, and then for the Nekko Cloud updates pop-up setup queues, so two never open together.
  const onboardingOpen = useStore((s) => s.onboardingOpen);
  const updater = useUpdater();
  const [busy, setBusy] = useState(false);
  const [dismissedFirstRun, setDismissedFirstRun] = useState(false);
  const networkAsk = useNetworkAsk(networkAskDue);
  const { app: info, info: update } = updater;

  if (!info) return null;

  const isDesktop = info.edition === 'desktop';
  const notesUrl = update?.notesUrl ?? 'https://github.com/nekko-labs/nekko-agent/releases/latest';
  const openNotes = () => window.nekko.openPath(notesUrl);

  // First-run prompt (desktop only, the Local Web UI just refreshes). It comes after setup, not during it,
  // and after setup's Nekko Cloud pop-up and the network one if they are still to be answered, so two prompts never stack.
  const showFirstRun =
    isDesktop && !networkAsk && settings != null && !settings.autoUpdatePrompted && !dismissedFirstRun && !onboardingOpen && settings.onboarding?.cloudOffer !== 'pending';

  const enableAuto = async () => {
    setBusy(true);
    await window.nekko.updateSettings({ autoUpdate: true, autoUpdatePrompted: true });
    await refreshSettings();
    setBusy(false);
  };
  const declineAuto = async () => {
    await window.nekko.updateSettings({ autoUpdatePrompted: true });
    await refreshSettings();
    setDismissedFirstRun(true);
  };

  const doUpdate = async () => {
    setBusy(true);
    if (!isDesktop) {
      await window.nekko.quitAndInstall(); // reloads the page
      return;
    }
    await updater.downloadAndInstall();
    setBusy(false);
  };

  const available = !isDesktop && update && (update.state === 'available' || update.state === 'downloading' || update.state === 'downloaded');

  return (
    <div className="pointer-events-none absolute left-4 right-4 top-12 z-50 flex flex-col gap-3 sm:left-auto sm:w-80">
      {showFirstRun && (
        <div className="card pointer-events-auto fade-in p-3 shadow-(--shadow-float)">
          <div className="text-sm font-semibold">Auto-check for updates?</div>
          <p className="mt-1 text-2xs text-ink-faint">
            Periodically checks GitHub for new versions. <span className="italic">Note: connects to the internet.</span>
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button className="btn btn-ghost px-3 py-1 text-xs" onClick={declineAuto}>No thanks</button>
            <button className="btn btn-primary px-3 py-1 text-xs" onClick={enableAuto} disabled={busy}>
              {busy ? 'Checking…' : 'Yes, check'}
            </button>
          </div>
        </div>
      )}

      {available && (
        <div className="card pointer-events-auto fade-in p-3 shadow-(--shadow-float)">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold">{tx('A new version is available')}</div>
            <button className="text-ink-faint hover:text-ink" onClick={updater.skip} aria-label={tx('Skip this update')}>×</button>
          </div>
          {update.state === 'downloading' ? (
            <div className="mt-2">
              <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
                <div className="h-full rounded-full" style={{ width: `${update.percent ?? 0}%`, background: 'var(--accent)' }} />
              </div>
              <p className="mt-1 text-2xs text-ink-faint">{tx('Downloading… {percent}%', { percent: update.percent ?? 0 })}</p>
            </div>
          ) : (
            <div className="mt-2 flex items-center justify-between">
              <button className="text-xs text-accent hover:underline" onClick={openNotes}>{tx("What's new")}</button>
              <button className="btn btn-primary px-3 py-1 text-xs" onClick={doUpdate} disabled={busy}>{tx('Refresh now')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
