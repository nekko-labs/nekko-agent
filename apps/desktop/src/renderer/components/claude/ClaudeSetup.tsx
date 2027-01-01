import React, { useEffect, useRef, useState } from 'react';
import type { ClaudeCodeStatus, ClaudeComparisonColumn, ProviderConfig, ProviderKind } from '@nekko-agent/shared';
import { CLAUDE_CODE_PROVIDER_KIND, claudeAccountCheck, claudeComparisonTable, claudePlanLabel } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { windowChrome } from '../../chrome.js';
import { BanIcon, CheckIcon, ChevronIcon, CloudIcon, GlobeIcon, LaptopIcon, TerminalIcon, WarningIcon } from '../../icons.js';
import { TerminalPane } from '../TerminalPane.js';
import { ProviderMark } from '../providers/ProviderMark.js';
import { accountIdentity, identityLine } from '../../providerAccounts.js';
import { ClaudeAccounts, addableLogins, claudeFolderInUse, signInEmail, useFoundLogins, type ClaudeFolder, type KnownIdentity } from './ClaudeAccounts.js';
import { claudeProfileConflict } from './claudeProfiles.js';
import { ClaudeWhyLink, useClaudeCodeStatus, useClaudePolicy } from './ClaudeAgent.js';
import { CLAUDE_CODE_APP, SubscriptionAppNotice } from '../providers/SubscriptionAppNotice.js';
import { tx, useTexts, msg } from '../../texts.js';

/**
 * The single Claude provider: Subscription (the user's own Claude Code,
 * signed in there) or API (Anthropic, Bedrock, Vertex, Foundry, run by
 * Nekko's own engine), set up as a step-by-step wizard under the provider
 * cards. The comparison and the diagram are generated from the policy
 * nekkod enforces and wait behind a disclosure.
 */

export type ClaudeChoice = ClaudeComparisonColumn['id'];

/** Provider kinds that run Claude on an API or cloud account (Nekko's engine). */
export const CLAUDE_API_KINDS: ProviderKind[] = ['anthropic', 'bedrock', 'vertex', 'foundry'];
/** Every kind the Claude choice covers. */
export const CLAUDE_KINDS: ProviderKind[] = [...CLAUDE_API_KINDS, CLAUDE_CODE_PROVIDER_KIND];
export const isClaudeKind = (k: ProviderKind) => CLAUDE_KINDS.includes(k);

/** Anthropic's official installer for the platform the terminal runs on. */
export function claudeInstallCommand(platform: string): string {
  return /^win/i.test(platform) ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash';
}

/**
 * Claude Code's own sign-in for a Claude plan: it opens Anthropic's page in
 * the browser, so the user never has to find `/login` inside Claude Code.
 */
export const CLAUDE_SIGNIN_COMMAND = 'claude auth login --claudeai';

/** The sign-in with `email` already filled in on Anthropic's page, so it opens on that account and not whichever the browser is on. */
export function claudeSignInCommand(email?: string): string {
  const safe = email ? signInEmail(email) : undefined;
  return safe ? `${CLAUDE_SIGNIN_COMMAND} --email ${safe}` : CLAUDE_SIGNIN_COMMAND;
}

const hostPlatform = () => windowChrome?.platform ?? (typeof navigator === 'undefined' ? '' : navigator.platform);

/** The Claude Code folder an account's login lives in. */
export function claudeAccountFolder(account?: string): string {
  return account ? `~/.claude-${account}` : '~/.claude';
}

/** Who a signed-in Claude Code is, in a few words: "me@example.com · Max plan". */
export function claudeIdentityLine(status: ClaudeCodeStatus | null | undefined): string {
  if (!status?.installed || !status.loggedIn) return '';
  return [status.email, status.orgName, claudePlanLabel(status.subscriptionType)].filter(Boolean).join(' · ');
}

/**
 * Where a Claude provider's models come from, for its card: "Subscription ·
 * Claude Code 2.1.263 · ~/.claude-work · me@example.com · Team plan", or
 * "API · Amazon Bedrock · us-east-1".
 */
export function claudeSourceLine(provider: ProviderConfig, status?: ClaudeCodeStatus | null): string {
  if (provider.kind === CLAUDE_CODE_PROVIDER_KIND) {
    const account = provider.claudeCode?.account;
    return [
      'Subscription',
      status?.installed ? `Claude Code ${status.version}` : 'through Claude Code',
      account ? claudeAccountFolder(account) : `${claudeAccountFolder()} (your usual login)`,
      claudeIdentityLine(status),
    ].filter(Boolean).join(' · ');
  }
  if (provider.kind === 'bedrock') {
    const region = /bedrock-mantle\.([a-z0-9-]+)\./.exec(provider.baseUrl)?.[1];
    return ['API', 'Amazon Bedrock', region].filter(Boolean).join(' · ');
  }
  if (provider.kind === 'vertex') return 'API · Google Vertex AI';
  if (provider.kind === 'foundry') return 'API · Microsoft Foundry';
  // A plan card from an older build, retired by the startup migration.
  if (provider.auth === 'subscription') return 'Old Claude plan sign-in, turned off';
  return 'API · Anthropic API key';
}

/** Claude Code's status for each saved subscription account, read once per provider. */
export function useClaudeCodeStatuses(providers: ProviderConfig[], rev = 0): Record<string, ClaudeCodeStatus> {
  const [byId, setById] = useState<Record<string, ClaudeCodeStatus>>({});
  const ids = providers.filter((p) => p.kind === CLAUDE_CODE_PROVIDER_KIND).map((p) => p.id).join('|');
  useEffect(() => {
    if (!ids) return;
    let live = true;
    void Promise.all(ids.split('|').map((id) => window.nekko.getClaudeCodeStatus(id).then((s) => [id, s] as const).catch(() => null))).then((entries) => {
      if (live) setById(Object.fromEntries(entries.filter((e): e is readonly [string, ClaudeCodeStatus] => !!e)));
    });
    return () => { live = false; };
  }, [ids, rev]);
  return byId;
}

/** A Claude Code terminal shown inline: the installer, or Claude Code's sign-in. */
interface InlineTerminal { id: string; purpose: 'install' | 'signin'; account?: string; email?: string }

export function useInlineTerminal(onTick: () => void) {
  const [term, setTerm] = useState<InlineTerminal | null>(null);
  const pushToast = useStore((s) => s.pushToast);
  const workspaceId = useStore((s) => s.activeProjectId) ?? undefined;
  // While the terminal works, re-read Claude Code's status so the panel moves on by itself.
  const tick = useRef(onTick);
  tick.current = onTick;
  useEffect(() => {
    if (!term) return;
    const t = setInterval(() => tick.current(), 3000);
    return () => clearInterval(t);
  }, [term]);
  const open = async (purpose: InlineTerminal['purpose'], account?: string, email?: string) => {
    try {
      const t = await window.nekko.createTerminal({
        workspaceId,
        title: purpose === 'install' ? tx('Install Claude Code') : account ? tx('Claude Code sign-in ({account})', { account }) : tx('Claude Code sign-in'),
        ...(account ? { claudeAccount: account } : {}),
      });
      setTerm({ id: t.id, purpose, account, email });
      await window.nekko.runInTerminal(t.id, purpose === 'install' ? claudeInstallCommand(hostPlatform()) : claudeSignInCommand(email));
      return true;
    } catch (e) {
      pushToast('error', tx('Could not open a terminal: {error}', { error: String(e) }));
      return false;
    }
  };
  /** Start the sign-in again in the open terminal, after a cancelled or expired one. */
  const retry = () => {
    if (term) void window.nekko.runInTerminal(term.id, claudeSignInCommand(term.email)).catch((e) => pushToast('error', String(e)));
  };
  return { term, open, retry, close: () => setTerm(null) };
}

/** What the user sees once a Claude account is connected. */
export interface ClaudeConnected { title: string; detail: string }

export type ClaudeFlowStep = 'install' | 'signin' | 'connect' | 'done';

/** Which step of the subscription workflow this computer is on; `null` while still checking. */
export function claudeFlowStep(status: ClaudeCodeStatus | null, connected: boolean): ClaudeFlowStep | null {
  if (connected) return 'done';
  if (!status) return null;
  if (!status.installed) return 'install';
  return status.loggedIn ? 'connect' : 'signin';
}

/** The wizard's steps. Connected is not a step of its own: it is whatever `connected` says. */
export type ClaudeWizardStep = 'choose' | 'accounts' | 'code' | 'account' | 'api-source' | 'api-key';

/** Where each step sits on the four-bar progress line (Connected is the fourth). */
export function claudeWizardProgress(step: ClaudeWizardStep, connected: boolean): number {
  if (connected) return 3;
  return { choose: 0, accounts: 1, code: 1, 'api-source': 1, account: 2, 'api-key': 2 }[step];
}

/** What the Claude Code part of the wizard shows right now. */
export type ClaudeCodeScreen = 'checking' | 'install' | 'installing' | 'signin' | 'waiting';

export function claudeCodeScreen(flow: ClaudeFlowStep | null, terminal: 'install' | 'signin' | undefined): ClaudeCodeScreen {
  if (terminal === 'install') return 'installing';
  if (terminal === 'signin') return 'waiting';
  if (flow === 'install') return 'install';
  if (flow === 'signin') return 'signin';
  return 'checking';
}

/** How long a terminal step runs before the wizard opens its terminal to show what is going on. */
const SLOW_MS = { install: 120_000, signin: 180_000 } as const;

/** Where a Claude API account lives, as the source step names it. */
export const CLAUDE_API_SOURCES: { kind: ProviderKind; label: string; detail: string }[] = [
  { kind: 'anthropic', label: msg('Anthropic API key'), detail: msg('From the Claude Console') },
  { kind: 'bedrock', label: 'Amazon Bedrock', detail: msg('An AWS account with Claude turned on') },
  { kind: 'vertex', label: 'Google Vertex AI', detail: msg('A Google Cloud project') },
  { kind: 'foundry', label: 'Microsoft Foundry', detail: msg('An Azure resource') },
];

/**
 * The Claude setup wizard, shown under the provider cards once Claude is
 * picked. One question per step: subscription or API; then, for a
 * subscription, Claude Code's install and sign-in (skipping what this
 * computer already did, moving on by itself); then which account; then
 * connected. With an account connected already, it opens on the accounts
 * instead (`ClaudeAccounts`): add one this computer is signed in to, or sign in
 * to a different one, in a Claude Code folder of its own. The API path picks where the account lives and hands over to
 * the add form's own fields (`apiFields`), which save through the form.
 */
export function ClaudeSetup({
  initialChoice,
  apiKind,
  connected,
  apiFields,
  onChoice,
  onApiSource,
  onConnectApi,
  onBackFromApi,
  onConnected,
  onDone,
}: {
  initialChoice?: ClaudeChoice;
  /** The API kind the add form is on (Anthropic until another source is picked). */
  apiKind?: ProviderKind;
  connected: ClaudeConnected | null;
  /** The add form's fields for the chosen API source, shown on the key step. */
  apiFields?: React.ReactNode;
  onChoice: (choice: ClaudeChoice) => void;
  onApiSource?: (kind: ProviderKind) => void;
  onConnectApi: () => void;
  onBackFromApi?: () => void;
  /** `null` clears a finished connection, to add another account. */
  onConnected: (c: ClaudeConnected | null) => void;
  onDone: () => void;
}) {
  useTexts();
  const [choice, setChoice] = useState<ClaudeChoice | undefined>(initialChoice);
  // "Use my subscription" (a notice, Agent apps) already made the choice.
  const [step, setStep] = useState<ClaudeWizardStep>(() => initialChoice === 'subscription' ? (useStore.getState().providers.some((p) => p.kind === CLAUDE_CODE_PROVIDER_KIND) ? 'accounts' : 'code') : initialChoice === 'api' ? 'api-source' : 'choose');
  const [compare, setCompare] = useState(false);
  const [howOpen, setHowOpen] = useState(false);

  const providers = useStore((s) => s.providers);
  const refreshProviders = useStore((s) => s.refreshProviders);
  const newChat = useStore((s) => s.newChat);
  const setView = useStore((s) => s.setView);
  const pushToast = useStore((s) => s.pushToast);
  const table = claudeComparisonTable(useClaudePolicy());

  const subs = providers.filter((p) => p.kind === CLAUDE_CODE_PROVIDER_KIND);
  const [statusRev, setStatusRev] = useState(0);
  // Which Claude Code folder this setup signs in: the usual `~/.claude` the
  // first time; the accounts screen picks one for every other account
  // (`undefined` until it has).
  const [target, setTarget] = useState<ClaudeFolder | undefined>(undefined);
  const adding = target !== undefined;
  const folder = target ?? undefined;
  const [email, setEmail] = useState('');
  const { status, checking, refresh } = useClaudeCodeStatus(undefined, folder);
  const terminal = useInlineTerminal(refresh);
  const flow = claudeFlowStep(status, false);
  // One press runs what is left: Install then Sign in, each when the last finishes.
  const [auto, setAuto] = useState(false);
  const [details, setDetails] = useState(false);
  const [slow, setSlow] = useState(false);
  const termPurpose = terminal.term?.purpose;
  // Install in the default terminal before looking for another account's folder.
  const installForAccounts = step === 'accounts' && (!status?.installed || termPurpose === 'install');
  const logins = useFoundLogins(step === 'accounts' && !installForAccounts && !connected, providers);
  const statuses = useClaudeCodeStatuses(installForAccounts ? [] : subs, statusRev);
  // Who each connected account is: its own status, or what nekkod last read until that answers.
  const identities = subs.flatMap((p): KnownIdentity[] => {
    const s = statuses[p.id];
    const label = identityLine(accountIdentity(p, { claude: s })) || p.label;
    if (s) return s.installed && s.loggedIn ? [{ ...s, label }] : [];
    return p.account?.signedIn && p.account.email ? [{ label, email: p.account.email, orgId: p.account.orgId, subscriptionType: p.account.plan }] : [];
  });

  // Close the terminal once it did its job: Claude Code installed, or the login signed in.
  useEffect(() => {
    if (!terminal.term || !status?.installed) return;
    if (terminal.term.purpose === 'install' || status.loggedIn) terminal.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  useEffect(() => {
    if (step !== 'code' || !auto || terminal.term) return;
    if (adding && (flow === 'signin' || flow === 'install')) {
      if (checking) return;
      if (claudeFolderInUse(useStore.getState().providers, target) || !status?.installed || (!status.loggedIn && status.message)) {
        toAccounts();
        return;
      }
    }
    if (flow === 'install' || flow === 'signin') {
      void terminal.open(flow, folder, adding ? email : undefined).then((opened) => { if (!opened) setAuto(false); });
    } else if (flow === 'connect') {
      setAuto(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, auto, flow, termPurpose, checking]);

  // Signed in: on to the account. Signed out again: back to Claude Code.
  useEffect(() => {
    if (step === 'code' && flow === 'connect' && !terminal.term) setStep('account');
    if (step === 'account' && (flow === 'install' || flow === 'signin')) setStep('code');
  }, [step, flow, termPurpose, terminal.term]);

  // A step that runs long opens its terminal, so an error there is in view.
  useEffect(() => {
    setSlow(false);
    if (!termPurpose) { setDetails(false); return; }
    const t = setTimeout(() => { setSlow(true); setDetails(true); }, SLOW_MS[termPurpose]);
    return () => clearTimeout(t);
  }, [termPurpose, terminal.term?.id]);

  const stopTerminal = () => { setAuto(false); terminal.close(); };
  const toChoose = () => { stopTerminal(); setTarget(undefined); setStep('choose'); };
  /** The accounts there are, and a way to add another. */
  const toAccounts = () => { stopTerminal(); setTarget(undefined); setStep('accounts'); };
  /** Set up the account in `to`: straight to it when it is signed in, else sign in first. */
  const setUp = (to: ClaudeFolder, signIn: boolean) => {
    if (signIn && claudeFolderInUse(useStore.getState().providers, to)) return;
    if (signIn && to === null) refresh();
    setTarget(to); setAuto(signIn); setStep('code');
  };

  const [saving, setSaving] = useState(false);
  const check = status?.installed && status.loggedIn && status.auth === 'subscription' ? claudeAccountCheck(status, identities) : null;
  const [attested, setAttested] = useState(false);
  const signedIn = status?.installed && status.loggedIn ? status : null;
  useEffect(() => { setAttested(false); }, [folder, signedIn?.email, signedIn?.orgId]);
  const who = claudeIdentityLine(status);
  const save = async () => {
    if (!status?.installed || !status.loggedIn) return;
    if (folder && claudeProfileConflict(useStore.getState().providers, folder)) {
      pushToast('error', tx('That Claude Code profile is already connected. Sign in again to add another account.'));
      toAccounts();
      return;
    }
    setSaving(true);
    try {
      const name = folder ? accountIdentity({ id: '', kind: CLAUDE_CODE_PROVIDER_KIND, label: '', baseUrl: '', enabled: true }, { claude: status }).name : '';
      await window.nekko.saveProvider({
        id: `claude-code-${Date.now().toString(36)}`,
        kind: CLAUDE_CODE_PROVIDER_KIND,
        label: folder ? `Claude subscription · ${name || folder}` : 'Claude subscription',
        baseUrl: '',
        enabled: true,
        ...(folder ? { claudeCode: { account: folder } } : {}),
      });
      onConnected({ title: subs.length ? tx('Account added') : tx('Claude is connected'), detail: who || tx('Your Claude subscription') });
      pushToast('success', who ? tx('Claude subscription connected as {who}.', { who }) : tx('Claude subscription connected.'));
      setTarget(undefined);
      setEmail('');
      await refreshProviders();
    } catch (e) {
      pushToast('error', tx('Could not save: {error}', { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  const choose = (c: ClaudeChoice) => { setChoice(c); onChoice(c); };
  const go = () => setStep(choice === 'subscription' ? (subs.length ? 'accounts' : 'code') : 'api-source');
  const apiSource: ProviderKind = apiKind && CLAUDE_API_SOURCES.some((s) => s.kind === apiKind) ? apiKind : 'anthropic';

  const progress = claudeWizardProgress(step, !!connected);
  const screenKey = connected ? 'done' : step === 'code' || installForAccounts ? `code-${claudeCodeScreen(flow, termPurpose)}` : step;

  let body: React.ReactNode;
  let footer: React.ReactNode;
  const back = (onClick: () => void) => <button type="button" className="claude-wiz-back" onClick={onClick}>{tx('Back')}</button>;

  if (connected) {
    body = (
      <div className="claude-wiz-hero" role="status">
        <CheckIcon className="claude-wiz-hero-icon" data-tone="ok" />
        <h3>{connected.title}</h3>
        <p>{connected.detail}</p>
        {choice !== 'api' && (
          <button type="button" className="claude-link self-center" onClick={() => { onConnected(null); toAccounts(); }}>{tx('Add another account')}</button>
        )}
      </div>
    );
    footer = <>
      <button type="button" className="btn btn-ghost" onClick={onDone}>{tx('Done')}</button>
      <span className="flex-1" />
      <button type="button" className="btn btn-primary" onClick={() => { setView('command'); void newChat(); }}>{tx('Start a chat')}</button>
    </>;
  } else if (step === 'choose') {
    const note = subscriptionNote(status, subs.length > 0);
    body = <>
      <h3>{tx('How do you pay for Claude?')}</h3>
      <p className="claude-wiz-sub">{tx('You can add the other one later.')}</p>
      <div className="claude-wiz-options" role="radiogroup" aria-label={tx('Pick how to use Claude')}>
        <WizardOption id="subscription" on={choice === 'subscription'} label={tx('Claude subscription')} detail="Pro, Max or Team. Billed to your plan." onPick={choose}
          meta={<span className="claude-wiz-meta" data-tone={note.tone}>{note.tone === 'busy' ? <span className="claude-spin" /> : <span className="claude-wiz-dot" />}{note.text}</span>} />
        <WizardOption id="api" on={choice === 'api'} label={tx('API key or cloud account')} detail="Anthropic, Bedrock, Vertex or Foundry. Billed per token." onPick={choose} />
      </div>
      <button type="button" className="claude-wiz-disclosure" aria-expanded={compare} onClick={() => setCompare((v) => !v)}>
        <ChevronIcon className="h-3.5 w-3.5" />{tx('Compare what each one can do')}
      </button>
      {compare && (
        <div className="claude-wiz-reveal">
          <table className="claude-wiz-compare">
            <thead><tr><th><span className="sr-only">{tx('Feature')}</span></th><th>{tx('Plan')}</th><th>API</th></tr></thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={r.capability}>
                  <th scope="row">{r.label}</th>
                  {r.cells.map((cell, i) => <td key={i} data-yes={cell === 'Yes' || undefined}>{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="claude-wiz-faint">A plan runs through Claude Code on this computer. <button type="button" className="claude-link" aria-expanded={howOpen} onClick={() => setHowOpen((v) => !v)}>{howOpen ? tx('Hide how it works') : tx('How it works')}</button></p>
          {howOpen && <ClaudeHowItWorks choice={choice ?? 'subscription'} />}
        </div>
      )}
    </>;
    footer = <><span className="flex-1" /><button type="button" className="btn btn-primary" disabled={!choice} onClick={go}>{tx('Continue')}</button></>;
  } else if (step === 'accounts' && !installForAccounts) {
    const free = logins?.free;
    const canSignIn = free !== undefined && !claudeFolderInUse(providers, free);
    body = logins
      ? <ClaudeAccounts connected={subs} statuses={statuses} addable={addableLogins(logins.found, identities)} canSignIn={canSignIn} email={email} onEmail={setEmail}
          onUse={(to) => setUp(to, false)} onSignedInAgain={() => { setStatusRev((n) => n + 1); void refreshProviders(); }} />
      : <div className="claude-wiz-hero"><span className="claude-spin claude-wiz-hero-spin" /><h3>{tx('Looking for your Claude accounts')}</h3><p>{tx('This takes a second.')}</p></div>;
    footer = <>
      {back(toChoose)}<span className="flex-1" />
      <button type="button" className="btn btn-primary" disabled={!canSignIn || (!!email.trim() && !signInEmail(email))} onClick={() => { if (canSignIn) setUp(free, true); }}>{tx('Sign in with Claude')}</button>
    </>;
  } else if (step === 'code' || installForAccounts) {
    const screen = claudeCodeScreen(flow, termPurpose);
    const another = adding;
    const toBack = adding ? toAccounts : toChoose;
    const aimed = signInEmail(email);
    const showTerminal = details && !!terminal.term;
    const terminalToggle = terminal.term && (
      <button type="button" className="claude-wiz-disclosure" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
        <ChevronIcon className="h-3.5 w-3.5" />{screen === 'waiting' ? tx('No page opened?') : tx('Show details')}
      </button>
    );
    if (screen === 'checking') {
      body = <div className="claude-wiz-hero"><span className="claude-spin claude-wiz-hero-spin" /><h3>{tx('Looking for Claude Code')}</h3><p>{tx('This takes a second.')}</p></div>;
      footer = <>{back(toBack)}</>;
    } else if (screen === 'install') {
      body = <>
        <h3>{tx('Install Claude Code')}</h3>
        <p className="claude-wiz-sub">Your plan works through Anthropic’s Claude Code app. Nekko runs Anthropic’s installer for you.</p>
        <p className="claude-wiz-line"><TerminalIcon className="h-4 w-4" /><code>{claudeInstallCommand(hostPlatform())}</code></p>
      </>;
      footer = <>
        {back(toBack)}<span className="flex-1" />
        <button type="button" className="claude-link" onClick={refresh} disabled={checking}>{checking ? tx('Checking…') : tx('Already installed? Check again')}</button>
        <button type="button" className="btn btn-primary" onClick={() => { if (installForAccounts) void terminal.open('install'); else setAuto(true); }}>{tx('Install')}</button>
      </>;
    } else if (screen === 'installing') {
      body = <>
        <h3>{tx('Installing Claude Code')}</h3>
        {!installForAccounts && <p className="claude-wiz-sub">{tx('Sign-in starts by itself when it finishes.')}</p>}
        <p className="claude-wiz-line"><span className="claude-spin" />{slow ? tx('This is taking longer than usual. Check the terminal below.') : tx('Running Anthropic’s installer…')}</p>
        {terminalToggle}
      </>;
      footer = <>{back(toBack)}<span className="flex-1" /><button type="button" className="btn btn-primary" disabled>{tx('Installing…')}</button></>;
    } else if (screen === 'signin') {
      body = <>
        <h3>{another ? tx('Sign in to another account') : tx('Sign in to Claude')}</h3>
        <p className="claude-wiz-sub">
          {another
            ? 'A work, team or client plan. It gets its own sign-in, so the accounts you have stay connected.'
            : 'Use the Claude account that has your plan. Nekko never sees your login.'}
        </p>
        {another
          ? <p className="claude-wiz-faint">Same email with a personal plan and an organization? Pick the other one when Anthropic asks which to use.</p>
          : status?.installed && <p className="claude-wiz-line"><CheckIcon className="h-4 w-4" data-tone="ok" />{tx('Claude Code {version} is installed', { version: status.version ?? '' })}</p>}
      </>;
      footer = <>{back(toBack)}<span className="flex-1" /><button type="button" className="btn btn-primary" onClick={() => setAuto(true)}>{tx('Sign in with Claude')}</button></>;
    } else {
      body = <>
        <div className="claude-wiz-hero">
          <GlobeIcon className="claude-wiz-hero-icon" />
          <h3>{tx('Finish in your browser')}</h3>
          <p>{another && aimed ? tx('Sign in as {email}. If the page shows another account, switch there first.', { email: aimed }) : another ? tx('Sign in with the other account. Already signed in there? Switch accounts on Anthropic’s page first.') : tx('Anthropic’s sign-in page opened. Approve there and come back; this moves on by itself.')}</p>
          <p className="claude-wiz-line justify-center"><span className="claude-spin" />{slow ? tx('Still waiting. Check the terminal below.') : tx('Waiting for sign-in')}</p>
        </div>
        {terminalToggle}
        {showTerminal && <p className="claude-wiz-faint">{tx('Open the link Claude Code shows. If the page gives you a code, paste it into the terminal and press Enter.')}</p>}
      </>;
      footer = <>{back(toBack)}<span className="flex-1" /><button type="button" className="btn" onClick={terminal.retry}>{tx('Start again')}</button></>;
    }
    if (showTerminal && terminal.term) {
      body = <>{body}<div className="claude-terminal claude-wiz-reveal"><div className="claude-terminal-body"><TerminalPane terminalId={terminal.term.id} /></div></div></>;
    }
  } else if (step === 'account') {
    const verdict = check?.verdict;
    body = <>
      <h3>{verdict === 'blocked' ? tx('That is the same account') : tx('Use this account?')}</h3>
      <p className="claude-wiz-sub">Claude Code{folder ? ` (${claudeAccountFolder(folder)})` : ''} is signed in as:</p>
      <div className="claude-wiz-who">
        <ProviderMark kind="claude-code" tile />
        <span className="min-w-0"><strong>{signedIn?.email ?? tx('Signed in')}</strong><small>{[signedIn?.orgName, claudePlanLabel(signedIn?.subscriptionType)].filter(Boolean).join(' · ')}</small></span>
      </div>
      {!check && <p className="claude-wiz-notice" data-tone="blocked" role="alert">That sign-in uses an API key, not a Claude plan. Sign in again with your Claude account.</p>}
      {verdict === 'blocked' && (
        <div className="claude-wiz-notice" data-tone="blocked" role="alert">
          <strong><BanIcon className="h-4 w-4" />{tx('Nothing was added')}</strong>
          <p>{tx('It is already connected as {name}. Your browser is still signed in to it: switch accounts on claude.ai, then try again.', { name: check?.sameAs ?? '' })} <a className="claude-link" href="https://claude.ai" target="_blank" rel="noreferrer">{tx('Open claude.ai')}</a></p>
        </div>
      )}
      {verdict === 'confirm' && <>
        <div className="claude-wiz-notice" data-tone="confirm">
          <strong><WarningIcon className="h-4 w-4" />You already have a personal plan</strong>
          <p>{check?.message} <a className="claude-link" href="https://nekkoagent.com/docs/accounts" target="_blank" rel="noreferrer">What Anthropic allows</a></p>
        </div>
        <label className="claude-attest">
          <input type="checkbox" checked={attested} onChange={(e) => setAttested(e.target.checked)} />
          This account is for separate work, not for adding up my limits.
        </label>
      </>}
      {(verdict === 'ok' || verdict === 'confirm') && <SubscriptionAppNotice app={CLAUDE_CODE_APP} more={<ClaudeWhyLink label={tx('Details')} />} />}
    </>;
    footer = verdict === 'ok' || verdict === 'confirm' ? <>
      {back(subs.length ? toAccounts : toChoose)}<span className="flex-1" />
      <button type="button" className="btn" onClick={toAccounts}>{tx('Use a different account')}</button>
      <button type="button" className="btn btn-primary" disabled={saving || (verdict === 'confirm' && !attested)} onClick={() => void save()}>{saving ? tx('Connecting…') : tx('Use this account')}</button>
    </> : <>
      {back(subs.length ? toAccounts : toChoose)}<span className="flex-1" />
      <button type="button" className="btn btn-primary" onClick={toAccounts}>{verdict === 'blocked' ? tx('Try again') : tx('Sign in with a different account')}</button>
    </>;
  } else if (step === 'api-source') {
    body = <>
      <h3>{tx('Where do you have access?')}</h3>
      <p className="claude-wiz-sub">Pick the account that bills your Claude usage.</p>
      <div className="claude-wiz-options" role="radiogroup" aria-label={tx('Where your Claude API account is')}>
        {CLAUDE_API_SOURCES.map((s) => (
          <WizardOption key={s.kind} id={s.kind} on={apiSource === s.kind} label={tx(s.label)} detail={tx(s.detail)} onPick={(k) => onApiSource?.(k)} />
        ))}
      </div>
    </>;
    footer = <>{back(() => setStep('choose'))}<span className="flex-1" /><button type="button" className="btn btn-primary" onClick={() => { onConnectApi(); setStep('api-key'); }}>{tx('Continue')}</button></>;
  } else {
    const source = CLAUDE_API_SOURCES.find((s) => s.kind === apiSource);
    body = <>
      <h3>{source?.kind === 'anthropic' ? tx('Add your Anthropic API key') : source ? tx('Connect {name}', { name: tx(source.label) }) : tx('Connect your account')}</h3>
      <div className="claude-wiz-fields">{apiFields}</div>
    </>;
    footer = <>{back(() => { onBackFromApi?.(); setStep('api-source'); })}</>;
  }

  return (
    <section className="claude-setup claude-wizard col-span-2" aria-label={tx('Set up Claude')} aria-live="polite">
      <div className="claude-wiz-progress" role="progressbar" aria-valuemin={1} aria-valuemax={4} aria-valuenow={progress + 1} aria-label={tx('Step {n} of 4', { n: progress + 1 })}>
        {[0, 1, 2, 3].map((i) => <i key={i} data-state={i < progress ? 'done' : i === progress ? 'on' : undefined} />)}
      </div>
      <div key={screenKey} className="claude-wiz-body" data-step={screenKey}>{body}</div>
      <div className="claude-wiz-foot">{footer}</div>
    </section>
  );
}

/** The dot and word on the subscription choice: what was found on this computer. */
function subscriptionNote(status: ClaudeCodeStatus | null, hasUsual: boolean): { tone: 'busy' | 'ok' | 'off'; text: string } {
  if (!status) return { tone: 'busy', text: tx('Checking…') };
  if (!status.installed) return { tone: 'off', text: tx('Installs Claude Code') };
  if (hasUsual) return { tone: 'ok', text: tx('Adds another account') };
  return { tone: 'ok', text: status.loggedIn ? tx('Claude Code signed in') : tx('Claude Code found') };
}

/** A radio row: title, one line of detail, and what applies to it on the right. */
export function WizardOption<T extends string>({ id, on, label, detail, meta, onPick }: { id: T; on: boolean; label: string; detail: string; meta?: React.ReactNode; onPick: (id: T) => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} data-claude-option={id} data-on={on || undefined} className="claude-option" onClick={() => onPick(id)}>
      <span className="claude-radio" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <strong>{label}</strong>
        <small>{detail}</small>
      </span>
      {meta}
    </button>
  );
}

/** Claude's spark, drawn here: marks the parts that are Claude itself. */
function SparkIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" className={className}>
      <path d="M12 2.5v6M12 15.5v6M2.5 12h6M15.5 12h6M5.3 5.3l4.2 4.2M14.5 14.5l4.2 4.2M18.7 5.3l-4.2 4.2M9.5 14.5l-4.2 4.2" />
    </svg>
  );
}

const FEATURES: { label: string; subscription: boolean }[] = [
  { label: msg('Chat & approvals'), subscription: true },
  { label: msg('Phone remote'), subscription: true },
  { label: msg('Scheduled tasks'), subscription: false },
  { label: msg('Nekko tools'), subscription: false },
  { label: msg('Usage limits'), subscription: false },
  { label: msg('Model routing'), subscription: false },
];

/** "How Nekko works with Claude": what runs on this computer and what is in the cloud. */
export function ClaudeHowItWorks({ choice }: { choice: ClaudeChoice }) {
  useTexts();
  const sub = choice === 'subscription';
  return (
    <section className="claude-how" aria-label={tx('How Nekko works with Claude')}>
      <h4>{tx('How Nekko works with Claude')}</h4>
      <div className="claude-diagram">
        <div className="claude-zone" data-zone="machine">
          <span className="claude-zone-label"><LaptopIcon className="h-3.5 w-3.5" />{tx('Your computer')}</span>
          <div className="claude-nekko">
            <strong>Nekko Agent</strong>
            <div className="claude-feats">
              {FEATURES.map((f) => {
                const on = !sub || f.subscription;
                return (
                  <span key={f.label} className="claude-feat" data-on={on || undefined}>
                    {on ? <CheckIcon className="h-3.5 w-3.5" /> : <BanIcon className="h-4 w-4" />}
                    {tx(f.label)}
                  </span>
                );
              })}
            </div>
            {sub ? (
              <div className="claude-engine" data-engine="external"><TerminalIcon className="h-4 w-4" /><span><b>{tx('Hands the turn to Claude Code')}</b><small>Nekko shows the work and your approvals</small></span></div>
            ) : (
              <div className="claude-engine" data-engine="built-in"><SparkIcon /><span><b>{tx('Claude, built in')}</b><small>{tx('Nekko runs every turn itself')}</small></span></div>
            )}
          </div>
          {sub && (
            <>
              <span className="claude-wire"><span aria-hidden="true">→</span>{tx('runs')}</span>
              <div className="claude-svc" data-svc="claude-code"><TerminalIcon className="h-5 w-5" /><span><b>Claude Code</b><small>{tx('signed in by you')}</small></span></div>
            </>
          )}
        </div>
        <span className="claude-wire"><span aria-hidden="true">→</span>{tx('API call')}</span>
        <div className="claude-zone" data-zone="cloud">
          <span className="claude-zone-label"><CloudIcon className="h-3.5 w-3.5" />{tx('Cloud')}</span>
          <div className="claude-svc" data-svc="api"><SparkIcon className="h-5 w-5" /><span><b>Claude API</b><small>{sub ? 'on your Claude plan' : tx('Anthropic, Bedrock, Vertex or Foundry')}</small></span></div>
        </div>
      </div>
      <p className="claude-how-note">
        {sub
          ? 'Claude Code runs on your computer, outside Nekko, and calls Claude on your plan. Nekko never sees your Claude login, so the features that need Nekko to run the turn are off.'
          : 'Everything happens inside Nekko on your computer. It only reaches out to the Claude API for each answer, using your key or cloud account, so every feature is on.'}
      </p>
    </section>
  );
}

