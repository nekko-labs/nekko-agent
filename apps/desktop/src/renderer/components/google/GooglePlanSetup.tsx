import { useEffect, useRef, useState } from 'react';
import { acpAgentProvider, acpProviderId, getAgentApp, type AcpSignInStatus } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { windowChrome } from '../../chrome.js';
import { CheckIcon, ChevronIcon, GlobeIcon } from '../../icons.js';
import { TerminalPane } from '../TerminalPane.js';
import { ANTIGRAVITY_APP, SubscriptionAppNotice } from '../providers/SubscriptionAppNotice.js';
import { tx, useTexts } from '../../texts.js';

/**
 * A Google AI plan, connected in one press (spec: google-ai-plan-through-antigravity).
 * The plan only runs through Google's Antigravity CLI, so Nekko installs it
 * with Google's own installer and opens its Google sign-in, each in a terminal
 * that stays out of sight unless something needs the person (a code to paste,
 * an error). Signed in is the app's own answer (`acp:signIn`); Nekko never
 * reads the login. Then the plan joins the model picker.
 */

const APP_ID = 'antigravity';
const hostPlatform = () => windowChrome?.platform ?? (typeof navigator === 'undefined' ? '' : navigator.platform);
const isWindows = (platform: string) => /^win/i.test(platform);

/** Google's installer for this platform, from the catalog. */
export function googlePlanInstallCommand(platform: string): string {
  const install = getAgentApp(APP_ID)!.install;
  return (isWindows(platform) ? install.windows : install.unix)!;
}

/**
 * Starts `agy`, whose first run opens Google's sign-in in the browser. The
 * installer's folder goes first on PATH: a terminal opened right after the
 * install may not have it yet.
 */
export function googlePlanSignInCommand(platform: string): string {
  return isWindows(platform) ? '$env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:Path"; agy' : 'PATH="$HOME/.local/bin:$PATH" agy';
}

export type GooglePlanScreen = 'checking' | 'ready' | 'installing' | 'signing-in' | 'connected';

/** What the setup shows, from what the app answered and which terminal is working. */
export function googlePlanScreen(status: AcpSignInStatus | null, terminal: 'install' | 'signin' | null, connected: boolean): GooglePlanScreen {
  if (connected) return 'connected';
  if (terminal === 'install') return 'installing';
  if (terminal === 'signin') return 'signing-in';
  return status ? 'ready' : 'checking';
}

/** The one button on the ready screen: whatever is left to do. */
export function googlePlanAction(status: AcpSignInStatus | null): string {
  if (!status?.installed) return tx('Install and sign in');
  return status.signedIn ? tx('Connect') : tx('Sign in with Google');
}

/** How long a step runs before its terminal opens, so an error there is in view. */
const SLOW_MS = { install: 120_000, signin: 180_000 } as const;

export function GooglePlanSetup({ onBack, onDone }: { onBack?: () => void; onDone: () => void }) {
  useTexts();
  const providers = useStore((s) => s.providers);
  const refreshProviders = useStore((s) => s.refreshProviders);
  const pushToast = useStore((s) => s.pushToast);
  const newChat = useStore((s) => s.newChat);
  const setView = useStore((s) => s.setView);
  const workspaceId = useStore((s) => s.activeProjectId) ?? undefined;
  const platform = hostPlatform();

  const [status, setStatus] = useState<AcpSignInStatus | null>(null);
  const [terminal, setTerminal] = useState<{ id: string; purpose: 'install' | 'signin' } | null>(null);
  const [connected, setConnected] = useState(() => providers.some((p) => p.id === acpProviderId(APP_ID)));
  const [details, setDetails] = useState(false);
  const [slow, setSlow] = useState(false);
  const busy = useRef(false);

  const check = async () => {
    if (busy.current) return;
    busy.current = true;
    try { setStatus(await window.nekko.acpSignIn(APP_ID)); } catch (e) { setStatus({ installed: false, signedIn: null, message: String(e) }); } finally { busy.current = false; }
  };
  useEffect(() => { void check(); }, []);

  // While a terminal works, ask again every few seconds, so the setup moves on by itself.
  useEffect(() => {
    if (!terminal) return;
    const t = setInterval(() => void check(), 5000);
    return () => clearInterval(t);
  }, [terminal?.id]);

  useEffect(() => {
    setSlow(false);
    if (!terminal) { setDetails(false); return; }
    const t = setTimeout(() => { setSlow(true); setDetails(true); }, SLOW_MS[terminal.purpose]);
    return () => clearTimeout(t);
  }, [terminal?.id]);

  const open = async (purpose: 'install' | 'signin') => {
    try {
      const t = await window.nekko.createTerminal({ workspaceId, title: purpose === 'install' ? tx('Install Google AI plan') : tx('Google sign-in') });
      setTerminal({ id: t.id, purpose });
      await window.nekko.runInTerminal(t.id, purpose === 'install' ? googlePlanInstallCommand(platform) : googlePlanSignInCommand(platform));
    } catch (e) {
      setTerminal(null);
      pushToast('error', tx('Could not open a terminal: {error}', { error: String(e) }));
    }
  };
  const closeTerminal = () => {
    if (terminal) void window.nekko.closeTerminal(terminal.id).catch(() => {});
    setTerminal(null);
  };

  const connect = async () => {
    try {
      await window.nekko.saveProvider({ ...acpAgentProvider(getAgentApp(APP_ID)!), label: 'Gemini' });
      await refreshProviders();
      setConnected(true);
      pushToast('success', tx('Google AI plan connected.'));
    } catch (e) {
      pushToast('error', tx('Could not save: {error}', { error: String(e) }));
    }
  };

  // Each answer moves the setup on: installed, then signed in, then connected.
  useEffect(() => {
    if (!terminal || !status) return;
    if (terminal.purpose === 'install' && status.installed) {
      closeTerminal();
      if (status.signedIn) void connect(); else void open('signin');
    } else if (terminal.purpose === 'signin' && status.signedIn) {
      closeTerminal();
      void connect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const start = () => {
    if (!status?.installed) void open('install');
    else if (!status.signedIn) void open('signin');
    else void connect();
  };

  const screen = googlePlanScreen(status, terminal?.purpose ?? null, connected);
  const back = onBack ? <button type="button" className="claude-wiz-back" onClick={() => { closeTerminal(); onBack(); }}>{tx('Back')}</button> : null;
  const terminalToggle = terminal && (
    <button type="button" className="claude-wiz-disclosure" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
      <ChevronIcon className="h-3.5 w-3.5" />{screen === 'signing-in' ? tx('No page opened?') : tx('Show details')}
    </button>
  );

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (screen === 'connected') {
    body = (
      <div className="claude-wiz-hero" role="status">
        <CheckIcon className="claude-wiz-hero-icon" data-tone="ok" />
        <h3>{tx('Google AI plan is connected')}</h3>
        <p>{tx('Pick Google AI plan in the model picker to chat with Gemini on your plan.')}</p>
      </div>
    );
    footer = <>
      <button type="button" className="btn btn-ghost" onClick={onDone}>{tx('Done')}</button>
      <span className="flex-1" />
      <button type="button" className="btn btn-primary" onClick={() => { setView('command'); void newChat(); }}>{tx('Start a chat')}</button>
    </>;
  } else if (screen === 'checking') {
    body = <div className="claude-wiz-hero"><span className="claude-spin claude-wiz-hero-spin" /><h3>{tx('Checking this computer')}</h3><p>{tx('This takes a few seconds.')}</p></div>;
    footer = back;
  } else if (screen === 'ready') {
    body = <>
      <h3>{tx('Use your Google AI plan')}</h3>
      <p className="claude-wiz-sub">{tx('Gemini on your Google AI Pro or Ultra plan. Nekko sets up Google’s app and opens Google’s sign-in for you.')}</p>
      {status?.installed && status.signedIn && <p className="claude-wiz-line"><CheckIcon className="h-4 w-4" data-tone="ok" />{tx('Already signed in to Google on this computer')}</p>}
      {status?.signedIn === null && status.installed && <p className="claude-wiz-faint">{tx('Could not check the sign-in: {message}', { message: status.message ?? '' })}</p>}
      <SubscriptionAppNotice app={ANTIGRAVITY_APP} />
    </>;
    footer = <>{back}<span className="flex-1" /><button type="button" className="btn btn-primary" onClick={start}>{googlePlanAction(status)}</button></>;
  } else if (screen === 'installing') {
    body = <>
      <h3>{tx('Setting up Google’s app')}</h3>
      <p className="claude-wiz-sub">{tx('Sign-in starts by itself when it finishes.')}</p>
      <p className="claude-wiz-line"><span className="claude-spin" />{slow ? tx('This is taking longer than usual. Check the details below.') : tx('Running Google’s installer…')}</p>
      {terminalToggle}
    </>;
    footer = <>{back}<span className="flex-1" /><button type="button" className="btn btn-primary" disabled>{tx('Installing…')}</button></>;
  } else {
    body = <>
      <div className="claude-wiz-hero">
        <GlobeIcon className="claude-wiz-hero-icon" />
        <h3>{tx('Finish in your browser')}</h3>
        <p>{tx('Sign in with the Google account that has your plan. This moves on by itself.')}</p>
        <p className="claude-wiz-line justify-center"><span className="claude-spin" />{slow ? tx('Still waiting. Check the details below.') : tx('Waiting for sign-in')}</p>
      </div>
      {terminalToggle}
      {details && <p className="claude-wiz-faint">{tx('If no page opened, choose Google sign-in in the app below and open the link it shows.')}</p>}
    </>;
    footer = <>{back}<span className="flex-1" /><button type="button" className="btn" onClick={() => { closeTerminal(); void open('signin'); }}>{tx('Start again')}</button></>;
  }
  if (details && terminal) {
    body = <>{body}<div className="claude-terminal claude-wiz-reveal"><div className="claude-terminal-body"><TerminalPane terminalId={terminal.id} /></div></div></>;
  }

  return (
    <section className="claude-setup claude-wizard col-span-2" aria-label={tx('Set up a Google AI plan')} aria-live="polite" data-google-plan={screen}>
      <div key={screen} className="claude-wiz-body" data-step={screen}>{body}</div>
      <div className="claude-wiz-foot">{footer}</div>
    </section>
  );
}
