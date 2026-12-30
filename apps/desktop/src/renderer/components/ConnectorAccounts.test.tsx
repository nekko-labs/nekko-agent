// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type {
  AccountChoice, AccountProviderAvailability, AccountSignInStatus, ConnectorAccount, ConnectorConfig, ConnectorKind,
} from '@nekko-agent/shared';
import { ConnectorGrid } from './ConnectorGrid.js';
import { ConnectorAccountWizard, stepSlots, type WizardStart } from './ConnectorAccountWizard.js';
import { loadDraft } from '../composerDrafts.js';
import { useStore } from '../store.js';
import {
  groupAccounts, jiraSelection, keyCardKinds, keyKindsOf, newProductsFor, selectionToSave, SIGN_IN_KINDS,
} from '../connectorAccounts.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const acct = (o: Partial<ConnectorAccount> & { id: string }): ConnectorAccount => ({
  provider: 'google', account: 'mika@nekkolabs.com', products: { gmail: { on: true } }, status: 'ok', connectedAt: 1_700_000_000_000, ...o,
});
const ALL_ON: AccountProviderAvailability[] = ['google', 'microsoft', 'atlassian', 'linear', 'trello', 'discord', 'slack'].map((provider) => ({ provider: provider as AccountProviderAvailability['provider'], signIn: true }));
const choice = (id: string, name: string, extra: Partial<AccountChoice> = {}): AccountChoice => ({ id, name, ...extra });

/** A stub of the parts of `window.nekko` the page and the wizard use, with every call recorded. */
function makeApi(init: { accounts?: ConnectorAccount[]; providers?: AccountProviderAvailability[]; configs?: ConnectorConfig[]; choices?: (id: string, kind: ConnectorKind, parent?: string) => AccountChoice[] } = {}) {
  let accounts = init.accounts ?? [];
  let status: ((s: AccountSignInStatus) => void) | undefined;
  const api = {
    listConnectors: vi.fn(async () => init.configs ?? []),
    disconnectConnector: vi.fn(async () => init.configs ?? []),
    listConnectorAccounts: vi.fn(async () => accounts),
    connectorAccountProviders: vi.fn(async () => init.providers ?? ALL_ON),
    beginConnectorAccount: vi.fn(async (provider: string) => ({ sessionId: `s-${provider}`, provider, authUrl: `https://auth.example/${provider}`, expiresAt: Date.now() + 600_000 })),
    cancelConnectorAccount: vi.fn(async () => {}),
    connectorAccountChoices: vi.fn(async (id: string, kind: ConnectorKind, parent?: string) => (init.choices ? init.choices(id, kind, parent) : [])),
    updateConnectorAccount: vi.fn(async (_id: string, _patch: unknown) => accounts),
    removeConnectorAccount: vi.fn(async (id: string) => { accounts = accounts.filter((a) => a.id !== id); return accounts; }),
    onConnectorAccountStatus: vi.fn((cb: (s: AccountSignInStatus) => void) => { status = cb; return () => { status = undefined; }; }),
    openPath: vi.fn(async () => {}),
    fetchConnector: vi.fn(async () => []),
  };
  return {
    api,
    setAccounts: (next: ConnectorAccount[]) => { accounts = next; },
    emit: (s: AccountSignInStatus) => act(async () => { status?.(s); await Promise.resolve(); }),
  };
}

let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  // jsdom has no SVG animation: Gentleface icons ask for it on mount.
  for (const m of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[m] ??= () => {};
  host = document.createElement('div');
  document.body.appendChild(host);
  localStorage.clear();
  useStore.setState({ toasts: [] });
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const text = () => document.body.textContent ?? '';
const button = (label: string | RegExp) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? '')));
const click = async (label: string | RegExp) => {
  const b = button(label);
  if (!b) throw new Error(`No button ${String(label)}. Page: ${text().slice(0, 400)}`);
  await act(async () => { b.click(); });
  await flush();
};
const tick = async (label: string) => {
  const row = [...document.body.querySelectorAll('label')].find((l) => l.textContent?.includes(label));
  if (!row) throw new Error(`No row ${label}`);
  await act(async () => { row.querySelector('input')!.click(); });
};

function mountGrid(nekko: ReturnType<typeof makeApi>) {
  (window as unknown as { nekko: unknown }).nekko = nekko.api;
  root = createRoot(host);
  act(() => root!.render(<ConnectorGrid />));
  return flush();
}

const fakeSetup = (connected: ConnectorKind[] = []) => ({
  configs: [], isConnected: (k: ConnectorKind) => connected.includes(k), stageOf: () => 'closed', busy: null,
  rowProps: (kind: ConnectorKind) => ({
    connected: connected.includes(kind), stage: 'closed', token: '', fields: {}, busy: false, error: undefined, exclusions: undefined,
    onExclude() {}, onStart() {}, onStage() {}, onToken() {}, onField() {}, onConnect() {}, onDisconnect() {},
  }),
}) as unknown as React.ComponentProps<typeof ConnectorAccountWizard>['setup'];

async function mountWizard(nekko: ReturnType<typeof makeApi>, start?: WizardStart, opts: { providers?: AccountProviderAvailability[]; accounts?: ConnectorAccount[]; onClose?: () => void } = {}) {
  (window as unknown as { nekko: unknown }).nekko = nekko.api;
  root = createRoot(host);
  const reload = () => nekko.api.listConnectorAccounts();
  await act(async () => {
    root!.render(<ConnectorAccountWizard start={start} accounts={opts.accounts ?? []} providers={opts.providers ?? ALL_ON} setup={fakeSetup()} reload={reload} onClose={opts.onClose ?? (() => {})} />);
  });
  await flush();
}

describe('the accounts on the Connectors page', () => {
  const accounts = [
    acct({ id: 'g1', account: 'mika@nekkolabs.com', workspace: 'Nekko Labs', products: { gmail: { on: true }, gdrive: { on: true }, gcal: { on: true } } }),
    acct({ id: 'g2', account: 'mika.tanaka@gmail.com', workspace: 'Personal', products: { gmail: { on: true }, gcal: { on: true } } }),
    acct({ id: 'j1', provider: 'atlassian', account: 'mika@nekkolabs.com', status: 'expired', message: 'Jira sign-in expired', products: { jira: { on: true } } }),
    acct({ id: 'l1', provider: 'linear', account: 'Nekko Labs', products: { linear: { on: true } } }),
  ];

  it('groups accounts under their service, with the rest under Not connected', async () => {
    await mountGrid(makeApi({ accounts }));
    const group = (p: string) => document.querySelector(`[data-account-provider="${p}"]`)!;
    expect(group('google').textContent).toContain('mika@nekkolabs.com');
    expect(group('google').textContent).toContain('mika.tanaka@gmail.com');
    expect(group('google').querySelectorAll('[data-account]').length).toBe(2);
    expect(group('google').textContent).toContain('Add account');
    expect(group('linear').textContent).toContain('Add workspace');
    expect(group('atlassian').textContent).toContain('Sign in again');
    expect(group('atlassian').textContent).toContain('Reconnect');
    const not = document.querySelector('[data-connector-group="accounts-not-connected"]')!;
    expect(not.textContent).toContain('Microsoft');
    expect(not.textContent).toContain('Trello');
    expect(not.textContent).toContain('Discord');
    expect(not.textContent).not.toContain('Google');
    expect(button('Connect an account')).toBeTruthy();
  });

  it('keeps the old key cards of the six services off the page when they can sign in', async () => {
    await mountGrid(makeApi({ accounts }));
    for (const kind of SIGN_IN_KINDS) expect(document.querySelector(`[data-connector="${kind}"]`), kind).toBeNull();
    expect(document.querySelector('[data-connector="github"]')).toBeTruthy();
  });

  it('shows a key connection a person already had, under its service and labelled as a key', async () => {
    const configs = [{ kind: 'gmail', connected: true }] as ConnectorConfig[];
    await mountGrid(makeApi({ accounts: [], configs }));
    const row = document.querySelector('[data-account-provider="google"] [data-key-connection]')!;
    expect(row.textContent).toContain('Gmail');
    expect(row.textContent).toContain('Added with a key');
    expect(row.textContent).toContain('Disconnect');
    expect(document.querySelector('[data-connector-group="accounts-not-connected"]')!.textContent).not.toContain('Google');
  });

  it('keeps a service the build cannot sign in to as its key cards, in place', async () => {
    const providers = ALL_ON.map((p) => (p.provider === 'discord' ? { ...p, signIn: false, reason: 'Sign-in with Discord is not set up in this build.' } : p));
    await mountGrid(makeApi({ providers }));
    expect(document.querySelector('[data-connector="discord"]')).toBeTruthy();
    expect(document.querySelector('[data-connector-group="accounts-not-connected"]')!.textContent).not.toContain('Discord');
    expect(keyCardKinds(providers)).toContain('discord');
    expect(keyCardKinds(null)).not.toContain('discord');
  });

  it('opens an account to a switch per product, and saves a switch through updateConnectorAccount', async () => {
    const nekko = makeApi({ accounts });
    await mountGrid(nekko);
    await act(async () => { document.querySelector<HTMLElement>('[data-account="g2"] [data-row-title]')!.closest('button')!.click(); });
    await flush();
    const panel = document.querySelector('[data-account="g2"] [data-account-panel]')!;
    expect(panel.querySelectorAll('[role="switch"]').length).toBe(5); // Gmail, its Save drafts and send email, Drive, Docs, Calendar
    expect(panel.textContent).toContain('Choose');
    const gmail = panel.querySelector<HTMLElement>('[data-product="gmail"] [role="switch"]')!;
    expect(gmail.getAttribute('aria-checked')).toBe('true');
    await act(async () => { gmail.click(); });
    expect(nekko.api.updateConnectorAccount).toHaveBeenCalledWith('g2', { products: { gmail: { on: false } } });
  });

  it('turning on a product the sign-in never granted opens a sign-in for just that product', async () => {
    const nekko = makeApi({ accounts });
    await mountGrid(nekko);
    await act(async () => { document.querySelector<HTMLElement>('[data-account="g2"] [data-row-title]')!.closest('button')!.click(); });
    await flush();
    await act(async () => { document.querySelector<HTMLElement>('[data-account="g2"] [data-product="gdrive"] [role="switch"]')!.click(); });
    await flush();
    expect(nekko.api.updateConnectorAccount).not.toHaveBeenCalled();
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('google', ['gdrive'], expect.objectContaining({ accountId: 'g2' }));
  });

  it('removes an account only after Undo has lapsed, and puts it back on Undo', async () => {
    const nekko = makeApi({ accounts });
    await mountGrid(nekko);
    const open = async () => {
      await act(async () => { document.querySelector<HTMLElement>('[data-account="g2"] [data-row-title]')!.closest('button')!.click(); });
      await flush();
    };
    await open();
    await click('Remove account');
    const toast = () => useStore.getState().toasts.filter((t) => !t.leaving && t.message.includes('mika.tanaka@gmail.com')).at(-1)!;
    expect(toast().action).toBe('Undo');
    expect(nekko.api.removeConnectorAccount).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.querySelector('[data-account="g2"]')).toBeNull();

    // Undo: the row returns and nothing is removed.
    await act(async () => { useStore.getState().runToastAction(toast().id); });
    await flush();
    expect(document.querySelector('[data-account="g2"]')).toBeTruthy();
    expect(nekko.api.removeConnectorAccount).not.toHaveBeenCalled();

    // Let it lapse: the account is removed.
    await open();
    await click('Remove account');
    await act(async () => { useStore.getState().dismissToast(toast().id, 'timeout'); });
    await flush();
    expect(nekko.api.removeConnectorAccount).toHaveBeenCalledTimes(1);
    expect(nekko.api.removeConnectorAccount).toHaveBeenCalledWith('g2');
  });

  it('Reconnect starts a sign-in as that account', async () => {
    const nekko = makeApi({ accounts });
    await mountGrid(nekko);
    await click('Reconnect');
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('atlassian', ['jira'], expect.objectContaining({ accountId: 'j1' }));
    expect(nekko.api.openPath).toHaveBeenCalledWith('https://auth.example/atlassian');
  });
});

describe('the wizard steps', () => {
  it('counts only the steps a service has', () => {
    expect(stepSlots(undefined)).toEqual(['service', 'products', 'signin', 'choose', 'done']);
    expect(stepSlots('google')).toHaveLength(5);
    expect(stepSlots('microsoft')).toHaveLength(5);
    for (const p of ['atlassian', 'linear', 'trello', 'discord'] as const) expect(stepSlots(p), p).toEqual(['service', 'signin', 'choose', 'done']);
  });

  it('starts at the service when opened from Connect an account, with a bar of five', async () => {
    await mountWizard(makeApi());
    expect(text()).toContain('What do you want to connect?');
    expect(document.querySelector('[data-step-bar]')!.getAttribute('data-step-bar')).toBe('5');
    for (const name of ['Google', 'Microsoft', 'Jira', 'Linear', 'Trello', 'Discord', 'Slack']) expect(text()).toContain(name);
  });

  it('skips products for a single-product service and signs in at once, with a bar of four', async () => {
    const nekko = makeApi();
    await mountWizard(nekko, { provider: 'atlassian' });
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('atlassian', ['jira'], undefined);
    expect(text()).toContain('Finish signing in in your browser');
    expect(document.querySelector('[data-step-bar]')!.getAttribute('data-step-bar')).toBe('4');
  });

  it('picking a single-product service from step one also goes straight to the browser', async () => {
    const nekko = makeApi();
    await mountWizard(nekko);
    await click(/^Linear/);
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('linear', ['linear'], undefined);
  });

  it('asks for products, then signs in directly when the service has no account yet', async () => {
    const nekko = makeApi();
    await mountWizard(nekko, { provider: 'google' });
    expect(text()).toContain('Choose what to connect');
    expect(button('Continue')!.disabled).toBe(true);
    await tick('Gmail');
    await tick('Google Calendar');
    await click('Continue');
    expect(text()).not.toContain('Which Google account?');
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('google', ['gmail', 'gcal'], undefined);
  });

  it('asks which account when the service has one, and asks only for the new products on it', async () => {
    const existing = acct({ id: 'g2', account: 'mika.tanaka@gmail.com', products: { gmail: { on: true } } });
    const nekko = makeApi({ accounts: [existing] });
    await mountWizard(nekko, { provider: 'google' }, { accounts: [existing] });
    await tick('Gmail');
    await tick('Google Calendar');
    await click('Continue');
    expect(text()).toContain('Which Google account?');
    expect(text()).toContain('Has Gmail. Adds Google Calendar');
    await tick('mika.tanaka@gmail.com');
    await click(/Sign in with Google/);
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('google', ['gcal'], { accountId: 'g2', loginHint: 'mika.tanaka@gmail.com' });
  });

  it('Back returns one step and Esc closes', async () => {
    const onClose = vi.fn();
    await mountWizard(makeApi({ accounts: [] }), { provider: 'google' }, { onClose });
    await tick('Gmail');
    await click('Continue');
    expect(text()).toContain('Finish signing in in your browser');
    await click('Cancel');
    expect(text()).toContain('Choose what to connect');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('signing in from the wizard', () => {
  const gmail = acct({ id: 'g3', account: 'mika@acme.co', products: { gmail: { on: true }, gcal: { on: true } } });
  const choices = (_id: string, kind: ConnectorKind) =>
    kind === 'gcal' ? [choice('c1', 'Mika', { detail: 'Primary' }), choice('c2', 'Acme delivery'), choice('c3', 'Birthdays'), choice('c4', 'Holidays in Japan')]
      : kind === 'gmail' ? [choice('INBOX', 'Inbox'), choice('L1', 'Clients')] : [];

  async function signedIn(nekko: ReturnType<typeof makeApi>, products: ConnectorKind[] = ['gmail', 'gcal']) {
    await mountWizard(nekko, { provider: 'google', products, at: 'browser' });
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('google', products, undefined);
  }

  it('waits for the browser, opens the link, and moves on to choosing when the sign-in succeeds', async () => {
    const nekko = makeApi({ choices });
    await signedIn(nekko);
    expect(nekko.api.openPath).toHaveBeenCalledWith('https://auth.example/google');
    expect(text()).toContain('Waiting for Google');
    // A status for another session is ignored.
    await nekko.emit({ sessionId: 'someone-else', state: 'success', accountId: 'g3' });
    expect(text()).toContain('Waiting for Google');
    nekko.setAccounts([gmail]);
    await nekko.emit({ sessionId: 's-google', state: 'success', accountId: 'g3' });
    await flush();
    expect(text()).toContain('Choose what Nekko can read');
    expect(text()).toContain('mika@acme.co');
    expect(nekko.api.connectorAccountChoices).toHaveBeenCalledWith('g3', 'gmail');
  });

  it('copies the link, opens it again and cancels', async () => {
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } });
    const nekko = makeApi();
    await signedIn(nekko);
    await click('Copy link');
    expect(write).toHaveBeenCalledWith('https://auth.example/google');
    await click('Open again');
    expect(nekko.api.openPath).toHaveBeenCalledTimes(2);
    await click('Cancel');
    expect(nekko.api.cancelConnectorAccount).toHaveBeenCalledWith('s-google');
  });

  it('says so when the sign-in was cancelled, and Try again begins a new one', async () => {
    const nekko = makeApi();
    await signedIn(nekko);
    await nekko.emit({ sessionId: 's-google', state: 'cancelled' });
    expect(text()).toContain('Sign-in was cancelled');
    expect(text()).toContain('Nothing was saved.');
    await click('Try again');
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Waiting for Google');
  });

  it('shows the service\'s error in words', async () => {
    const nekko = makeApi();
    await signedIn(nekko);
    await nekko.emit({ sessionId: 's-google', state: 'error', message: 'Google refused the code.' });
    expect(text()).toContain("Sign-in didn't finish");
    expect(text()).toContain('Google refused the code.');
  });

  it('says the link expired after ten minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const nekko = makeApi();
      nekko.api.beginConnectorAccount.mockImplementation(async (provider: string) => ({ sessionId: 's1', provider, authUrl: 'https://auth.example/g', expiresAt: Date.now() + 600_000 }));
      await signedIn(nekko);
      await act(async () => { vi.advanceTimersByTime(600_001); });
      expect(text()).toContain('The sign-in link expired');
      expect(button('Try again')).toBeTruthy();
      expect(nekko.api.cancelConnectorAccount).toHaveBeenCalledWith('s1');
    } finally { vi.useRealTimers(); }
  });

  it('names a product that was unticked on the service\'s page and lets the rest continue', async () => {
    const drive = acct({ id: 'g3', account: 'mika@nekkolabs.com', products: { gmail: { on: true }, gdrive: { on: false, missing: 'declined' } } });
    const nekko = makeApi({ choices });
    await signedIn(nekko, ['gmail', 'gdrive']);
    nekko.setAccounts([drive]);
    await nekko.emit({ sessionId: 's-google', state: 'success', accountId: 'g3' });
    await flush();
    expect(text()).toContain("Access wasn't allowed on Google's page");
    expect(button('Ask again')).toBeTruthy();
    expect(button('Continue with Gmail')).toBeTruthy();
    await click('Ask again');
    expect(nekko.api.beginConnectorAccount).toHaveBeenLastCalledWith('google', ['gdrive'], { accountId: 'g3', loginHint: 'mika@nekkolabs.com' });
  });

  it('closing the wizard mid sign-in cancels the session', async () => {
    const nekko = makeApi();
    await signedIn(nekko);
    act(() => root!.unmount());
    root = undefined;
    expect(nekko.api.cancelConnectorAccount).toHaveBeenCalledWith('s-google');
  });
});

describe('choosing what inside each product', () => {
  const choices = (_id: string, kind: ConnectorKind, parent?: string): AccountChoice[] => {
    if (kind === 'gcal') return [choice('c1', 'Mika', { detail: 'Primary' }), choice('c2', 'Acme delivery'), choice('c3', 'Birthdays'), choice('c4', 'Holidays in Japan')];
    if (kind === 'gmail') return [choice('INBOX', 'Inbox'), choice('L1', 'Clients')];
    if (kind === 'gdrive') return [choice('f1', 'Clients', { detail: 'My Drive' }), choice('f2', 'Nekko Agent', { detail: 'Shared drive' }), choice('f3', 'Personal')];
    if (kind === 'jira' && !parent) return [choice('siteA', 'nekko.atlassian.net'), choice('siteB', 'acme.atlassian.net')];
    if (kind === 'jira' && parent === 'siteA') return [choice('p1', 'Nekko Agent', { parent }), choice('p2', 'Website', { parent }), choice('p3', 'Ops', { parent })];
    if (kind === 'jira' && parent === 'siteB') return [choice('p9', 'Delivery', { parent })];
    if (kind === 'discord') return [choice('d1', 'Nekko Labs', { detail: 'Your bot is in it' }), choice('d2', 'Local LLM club', { detail: 'No bot yet' })];
    return [];
  };
  const google = acct({ id: 'g1', products: { gmail: { on: true }, gcal: { on: true }, gdrive: { on: true } } });

  const openChoose = async (account: ConnectorAccount, product: ConnectorKind, extra: Partial<Parameters<typeof makeApi>[0]> = {}) => {
    const nekko = makeApi({ accounts: [account], choices, ...extra });
    await mountWizard(nekko, { provider: account.provider, accountId: account.id, products: [product], at: 'choose' }, { accounts: [account] });
    return nekko;
  };

  it('starts with everything ticked and saves nothing chosen (which means all) when it stays that way', async () => {
    const nekko = await openChoose(google, 'gcal');
    expect(nekko.api.connectorAccountChoices).toHaveBeenCalledWith('g1', 'gcal');
    expect(document.querySelectorAll('input[type=checkbox]:checked').length).toBe(5);
    await click('Continue');
    expect(nekko.api.updateConnectorAccount).toHaveBeenCalledWith('g1', { products: { gcal: { selection: { calendars: [] } } } });
  });

  it('saves the ids ticked when some are unticked', async () => {
    const nekko = await openChoose(google, 'gcal');
    await tick('Birthdays');
    await tick('Holidays in Japan');
    await click('Continue');
    expect(nekko.api.updateConnectorAccount).toHaveBeenCalledWith('g1', { products: { gcal: { selection: { calendars: ['c1', 'c2'] } } } });
  });

  it('will not continue with nothing ticked', async () => {
    await openChoose(google, 'gcal');
    await tick('All calendars');
    expect(button('Continue')!.disabled).toBe(true);
  });

  it('has one tab per product, and loads each only when opened', async () => {
    const nekko = makeApi({ accounts: [google], choices });
    await mountWizard(nekko, { provider: 'google', accountId: 'g1', products: ['gcal', 'gmail'], at: 'choose' }, { accounts: [google] });
    expect(document.querySelectorAll('[role=tab]').length).toBe(2);
    expect(nekko.api.connectorAccountChoices).toHaveBeenCalledTimes(1);
    await act(async () => { document.querySelectorAll<HTMLElement>('[role=tab]')[1]!.click(); });
    await flush();
    expect(nekko.api.connectorAccountChoices).toHaveBeenCalledWith('g1', 'gmail');
    await tick('Clients');
    await click('Continue');
    const calls = nekko.api.updateConnectorAccount.mock.calls.map((c) => c[1]);
    expect(calls).toContainEqual({ products: { gcal: { selection: { calendars: [] } } } });
    expect(calls).toContainEqual({ products: { gmail: { selection: { labels: ['INBOX'] } } } });
  });

  it('Drive offers all of Drive or only some folders, with a filter field', async () => {
    const nekko = await openChoose(google, 'gdrive');
    expect(text()).toContain('All of Drive');
    expect(text()).toContain('Only these folders');
    await click('Continue');
    expect(nekko.api.updateConnectorAccount).toHaveBeenLastCalledWith('g1', { products: { gdrive: { selection: { folders: [] } } } });
    nekko.api.updateConnectorAccount.mockClear();
    // Back to the picker: only some folders.
    act(() => root!.unmount());
    root = createRoot(host);
    const some = acct({ id: 'g1', products: { gdrive: { on: true, selection: { folders: ['f1'] } } } });
    nekko.setAccounts([some]);
    await act(async () => { root!.render(<ConnectorAccountWizard start={{ provider: 'google', accountId: 'g1', products: ['gdrive'], at: 'choose' }} accounts={[some]} providers={ALL_ON} setup={fakeSetup()} reload={() => nekko.api.listConnectorAccounts()} onClose={() => {}} />); });
    await flush();
    const find = document.querySelector<HTMLInputElement>('input[aria-label="Find a folder"]')!;
    expect(find).toBeTruthy();
    expect(document.querySelectorAll('input[type=checkbox]:checked').length).toBe(1);
    await tick('Nekko Agent');
    await click('Continue');
    expect(nekko.api.updateConnectorAccount).toHaveBeenLastCalledWith('g1', { products: { gdrive: { selection: { folders: ['f1', 'f2'] } } } });
  });

  it('Jira lists sites, then a site\'s projects with the site as the parent', async () => {
    const jira = acct({ id: 'j1', provider: 'atlassian', account: 'mika@nekkolabs.com', products: { jira: { on: true } } });
    const nekko = await openChoose(jira, 'jira');
    expect(text()).toContain('nekko.atlassian.net');
    expect(text()).toContain('acme.atlassian.net');
    await act(async () => { document.querySelector<HTMLElement>('button[aria-label="Show projects in nekko.atlassian.net"]')!.click(); });
    await flush();
    expect(nekko.api.connectorAccountChoices).toHaveBeenCalledWith('j1', 'jira', 'siteA');
    expect(text()).toContain('Website');
    await tick('Ops');
    await click('Continue');
    expect(nekko.api.updateConnectorAccount).toHaveBeenLastCalledWith('j1', { products: { jira: { selection: { sites: ['siteA', 'siteB'], projects: ['p1', 'p2'] } } } });
  });

  it('shows Discord servers with their bot state, and the bot token behind a disclosure', async () => {
    const discord = acct({ id: 'd1', provider: 'discord', account: 'mika', products: { discord: { on: true } } });
    await openChoose(discord, 'discord');
    expect(text()).toContain('Your bot is in it');
    expect(text()).toContain('Ready');
    expect(text()).toContain('No bot yet');
    expect(document.querySelector('details')!.textContent).toContain('Bot: add your own bot token');
  });

  it('tells a Teams account that needs an admin so, and still lets the teams be chosen', async () => {
    const teams = acct({ id: 'm1', provider: 'microsoft', account: 'mika@acme.co', products: { teams: { on: true, missing: 'needs-admin' } } });
    await openChoose(teams, 'teams', { choices: () => [choice('t1', 'Acme · Delivery', { detail: '14 channels' })] });
    expect(text()).toContain("Messages need your admin's approval.");
    expect(text()).toContain('Acme · Delivery');
  });
});

describe('the done step', () => {
  it('lists the products and starts a chat with a suggested prompt typed in', async () => {
    const done = acct({ id: 'g3', account: 'mika@acme.co', products: { gcal: { on: true }, gmail: { on: true } } });
    const nekko = makeApi({ accounts: [], choices: () => [] });
    const newChat = vi.fn(async () => { useStore.setState({ activeSessionId: 'chat-1' }); });
    useStore.setState({ newChat });
    const onClose = vi.fn();
    await mountWizard(nekko, { provider: 'google', products: ['gmail', 'gcal'], at: 'browser' }, { onClose });
    nekko.setAccounts([done]);
    await nekko.emit({ sessionId: 's-google', state: 'success', accountId: 'g3' });
    await flush();
    // Gmail and Calendar have lists; Skip keeps everything.
    expect(text()).toContain('Choose what Nekko can read');
    await click('Skip');
    expect(text()).toContain('is connected');
    expect(text()).toContain('mika@acme.co is connected');
    expect(text()).toContain('Gmail');
    await click("What's on my calendar tomorrow?");
    expect(newChat).toHaveBeenCalled();
    expect(loadDraft('chat-1')?.text).toBe("What's on my calendar tomorrow?");
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Slack', () => {
  const labs = acct({ id: 'sl1', provider: 'slack', account: 'Nekko Labs', workspace: '@mika', products: { slack: { on: true } } });

  it('says what it reads and that it posts as the person before the browser opens, and has nothing to choose', async () => {
    const nekko = makeApi();
    await mountWizard(nekko, undefined);
    await click(/^Slack/);
    expect(document.querySelector('[data-step-bar]')!.getAttribute('data-step-bar')).toBe('3');
    expect(text()).toContain("The message has your name on it, not Nekko's.");
    expect(text()).toContain('direct messages included');
    expect(nekko.api.beginConnectorAccount).not.toHaveBeenCalled();
    await click('Sign in with Slack');
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('slack', ['slack'], undefined);
    nekko.setAccounts([labs]);
    await nekko.emit({ sessionId: 's-slack', state: 'success', accountId: 'sl1' } as AccountSignInStatus);
    await flush();
    expect(text()).toContain('Nekko Labs is connected');
    expect(text()).toContain('Reads what you can see. Posts as you');
  });

  it('keeps the bot token behind the sign-in, and says those messages come from an app', async () => {
    const nekko = makeApi();
    await mountWizard(nekko, { provider: 'slack' });
    await click('Post as an app with a bot token instead');
    expect(text()).toContain('Use a bot token');
    expect(text()).toContain('Messages come from your Slack app, not from you');
    expect(text()).toContain('Get a token from your Slack app');
  });

  it('offers the bot token beside a signed-in workspace, and shows no key row for the account itself', async () => {
    const configs = [{ kind: 'slack', connected: true, via: 'accounts' }] as unknown as ConnectorConfig[];
    const nekko = makeApi({ accounts: [labs], configs });
    await mountGrid(nekko);
    expect(document.querySelector('[data-account="sl1"]')).toBeTruthy();
    expect(document.querySelector('[data-key-connection]')).toBeNull();
    await click('Add workspace');
    await click('Post as an app with a bot token instead');
    expect(text()).toContain('Get a token from your Slack app');
    expect(text()).not.toContain('is connected with a key');
  });

  it('signs in again at once, for the same workspace', async () => {
    const nekko = makeApi({ accounts: [labs] });
    await mountWizard(nekko, { provider: 'slack', accountId: 'sl1', products: ['slack'], at: 'browser' }, { accounts: [labs] });
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('slack', ['slack'], { accountId: 'sl1', loginHint: 'Nekko Labs' });
  });
});

describe('when there is no sign-in, or a key is wanted', () => {
  it('shows the key steps in place, with the reason, when the build has no sign-in', async () => {
    const providers = ALL_ON.map((p) => (p.provider === 'discord' ? { ...p, signIn: false, reason: "Sign-in with Discord isn't set up in this build." } : p));
    const nekko = makeApi({ providers });
    await mountWizard(nekko, { provider: 'discord' }, { providers });
    expect(text()).toContain("Sign-in with Discord isn't set up in this build.");
    expect(text()).toContain('Get a bot token from Discord');
    expect(nekko.api.beginConnectorAccount).not.toHaveBeenCalled();
  });

  it('picking such a service from step one lands on its key steps', async () => {
    const providers = ALL_ON.map((p) => (p.provider === 'trello' ? { ...p, signIn: false } : p));
    const nekko = makeApi({ providers });
    await mountWizard(nekko, undefined, { providers });
    await click(/^Trello/);
    expect(text()).toContain('Get a Trello key and token');
    expect(nekko.api.beginConnectorAccount).not.toHaveBeenCalled();
  });

  it('every sign-in step offers Use a key instead, which opens the same key steps', async () => {
    const nekko = makeApi();
    await mountWizard(nekko, { provider: 'google' });
    expect(button('Use a key instead')).toBeTruthy();
    await click('Use a key instead');
    expect(text()).toContain('Use a key');
    expect(text()).toContain('Get an access token');
    // Google has Gmail and Drive key steps, one tab each.
    expect(document.querySelectorAll('[role=tab]').length).toBe(2);
    await click('Back');
    expect(text()).toContain('Choose what to connect');

    // The browser step has it too, and it cancels the waiting sign-in.
    await tick('Gmail');
    await click('Continue');
    await click('Use a key instead');
    expect(nekko.api.cancelConnectorAccount).toHaveBeenCalledWith('s-google');
    expect(text()).toContain('Get an access token');
  });
});

describe('connector account logic', () => {
  it('groups by service in order and leaves a service with neither account nor key under Not connected', () => {
    const accounts = [acct({ id: 'a', provider: 'linear', account: 'Nekko Labs' })];
    const { groups, notConnected } = groupAccounts(accounts, new Set<ConnectorKind>(['gmail']), ALL_ON);
    expect(groups.map((g) => g.provider)).toEqual(['google', 'linear']);
    expect(groups[0]!.keyKinds).toEqual(['gmail']);
    expect(notConnected).toEqual(['microsoft', 'atlassian', 'trello', 'discord', 'slack']);
  });

  it('asks a sign-in only for the products an account does not have on', () => {
    const a = acct({ id: 'a', products: { gmail: { on: true }, gdrive: { on: false, missing: 'declined' } } });
    expect(newProductsFor(a, ['gmail', 'gcal', 'gdrive'])).toEqual(['gcal', 'gdrive']);
    expect(newProductsFor(undefined, ['gmail'])).toEqual(['gmail']);
  });

  it('offers Gmail and Drive keys for Google and each other service its own', () => {
    expect(keyKindsOf('google')).toEqual(['gmail', 'gdrive']);
    expect(keyKindsOf('atlassian')).toEqual(['jira']);
    expect(keyKindsOf('microsoft')).toEqual(['teams']);
  });

  it('saves everything ticked as nothing chosen', () => {
    const all = [choice('1', 'a'), choice('2', 'b')];
    expect(selectionToSave(new Set(['1', '2']), all)).toEqual([]);
    expect(selectionToSave(new Set(['2']), all)).toEqual(['2']);
  });

  it('lists Jira projects only when a site is partly chosen', () => {
    const sites = [choice('A', 'a'), choice('B', 'b')];
    const projects = { A: [choice('p1', 'x'), choice('p2', 'y')], B: [choice('p3', 'z')] };
    expect(jiraSelection(sites, projects, new Set(['A', 'B']), new Set(['p1', 'p2', 'p3']))).toEqual({ sites: [], projects: [] });
    expect(jiraSelection(sites, projects, new Set(['A']), new Set(['p1', 'p2']))).toEqual({ sites: ['A'], projects: [] });
    expect(jiraSelection(sites, projects, new Set(['A', 'B']), new Set(['p1', 'p3']))).toEqual({ sites: ['A', 'B'], projects: ['p1', 'p3'] });
  });
});


describe('connector progress and details', () => {
  it('distinguishes sign-in discovery from waiting for input', async () => {
    const stub = makeApi();
    let finish!: () => void;
    Object.assign(stub.api, { detectConnectors: () => new Promise<void>((resolve) => { finish = resolve; }) });
    await mountGrid(stub);
    const row = host.querySelector('[data-connector="floop"]')!;
    const status = () => row.querySelector('[role="status"]')!.textContent;
    await act(async () => { row.querySelector<HTMLButtonElement>('button:not(.btn-ghost)')!.click(); });
    expect(status()).toBe('Checking Hypergate…');
    await act(async () => { finish(); });
    expect(status()).toBe('Waiting for you');
    await click('Cancel');
    expect(status()).toBe('Not connected');
  });

  it('only reads on request and keeps a failed check separate from disconnect', async () => {
    const stub = makeApi({ configs: [{ kind: 'floop', connected: true, token: 'secret', settings: { url: 'https://a:secret@team.test/x?secret' } }] });
    await mountGrid(stub);
    const row = host.querySelector('[data-connector="floop"]')!;
    const toggle = row.querySelector<HTMLButtonElement>('[aria-expanded]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(row.textContent).toContain('team.test');
    expect(stub.api.fetchConnector).not.toHaveBeenCalled();
    stub.api.fetchConnector.mockRejectedValueOnce(new Error('secret'));
    await click('Check connection');
    expect(row.textContent).toContain('Check failed');
    expect(row.innerHTML).not.toContain('secret');
    expect(stub.api.disconnectConnector).not.toHaveBeenCalled();
    await click('Check connection');
    expect(row.textContent).toContain('Read 0 items');
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Gmail: Save drafts and send email, a switch apart from reading (#6107)', () => {
  const open = async (nekko: ReturnType<typeof makeApi>) => {
    await mountGrid(nekko);
    await act(async () => { document.querySelector<HTMLElement>('[data-account="g1"] [data-row-title]')!.closest('button')!.click(); });
    await flush();
  };
  const sw = () => document.querySelector('[data-compose-row] [role="switch"]') as HTMLButtonElement;

  it('starts off, says what it can and cannot do, and turning it on signs in for just that', async () => {
    const nekko = makeApi({ accounts: [acct({ id: 'g1' })] });
    await open(nekko);
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-compose-row]')!.textContent).toContain('Off. Nekko can only read this mailbox.');
    await act(async () => { sw().click(); });
    await flush();
    expect(nekko.api.beginConnectorAccount).toHaveBeenCalledWith('google', [], { accountId: 'g1', loginHint: 'mika@nekkolabs.com', access: 'compose' });
    expect(nekko.api.openPath).toHaveBeenCalledWith('https://auth.example/google');
    expect(nekko.api.updateConnectorAccount).not.toHaveBeenCalled();
    expect(text()).toContain('Finish in your browser');
    // Google said yes: the account now carries the permission.
    nekko.setAccounts([acct({ id: 'g1', products: { gmail: { on: true, compose: true, composeGranted: true } } })]);
    await nekko.emit({ sessionId: 's-google', state: 'success', accountId: 'g1', merged: true });
    await flush();
    expect(sw().getAttribute('aria-checked')).toBe('true');
    const words = document.querySelector('[data-compose-row]')!.textContent!;
    expect(words).toContain("can't read, move or delete your mail");
    expect(words).toContain('only after a step asks you first');
  });

  it('turning it off needs no sign-in, stops at once, and says the grant remains', async () => {
    const on = acct({ id: 'g1', products: { gmail: { on: true, compose: true, composeGranted: true } } });
    const nekko = makeApi({ accounts: [on] });
    nekko.api.updateConnectorAccount.mockImplementation(async () => [acct({ id: 'g1', products: { gmail: { on: true, compose: false, composeGranted: true } } })]);
    await open(nekko);
    expect(sw().getAttribute('aria-checked')).toBe('true');
    await act(async () => { sw().click(); });
    await flush();
    expect(nekko.api.updateConnectorAccount).toHaveBeenCalledWith('g1', { products: { gmail: { compose: false } } });
    expect(nekko.api.beginConnectorAccount).not.toHaveBeenCalled();
    expect(document.querySelector('[data-compose-row]')!.textContent).toContain('Google still lists the permission');
  });

  it('turning it back on while Google still has the grant needs no sign-in', async () => {
    const nekko = makeApi({ accounts: [acct({ id: 'g1', products: { gmail: { on: true, compose: false, composeGranted: true } } })] });
    await open(nekko);
    await act(async () => { sw().click(); });
    await flush();
    expect(nekko.api.beginConnectorAccount).not.toHaveBeenCalled();
    expect(nekko.api.updateConnectorAccount).toHaveBeenCalledWith('g1', { products: { gmail: { compose: true } } });
  });

  it('an account with Gmail off has no such switch, and one whose Google page said no stays read-only', async () => {
    const nekko = makeApi({ accounts: [acct({ id: 'g1', products: { gmail: { on: false }, gcal: { on: true } } })] });
    await open(nekko);
    expect(sw()).toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const declined = makeApi({ accounts: [acct({ id: 'g1', products: { gmail: { on: true, compose: false, composeMissing: 'declined' } } })] });
    await open(declined);
    expect(document.querySelector('[data-compose-row]')!.textContent).toContain("Google didn't allow it. Gmail stays read-only.");
  });
});
