import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CloudStatus, RemoteStatus } from '@nekko-agent/shared';
import '../../tests/browserGlobals.js';
import { liveStore } from '../../tests/liveStore.js';

vi.mock('../../store.js', (original) => liveStore(original as never));

import { accountLine, howLong, syncGlance } from './cloudGlance.js';
import { membership, MembershipCard } from './MembershipCard.js';
import { earn, milestoneRows, MILESTONES, readEarned, type MilestoneFacts } from './milestoneRules.js';
import { MilestonesView } from './Milestones.js';
import { CloudInvite } from './CloudInvite.js';
import { hostingLine, hostingOf, ServerView, type ServerViewProps } from './ServerPanel.js';
import { planLine } from './AccountPage.js';

const DAY = 86_400_000;
const now = Date.parse('2026-12-24T12:00:00Z');
const noop = () => {};
const device = (over = {}) => ({ id: 'd1', label: 'Studio PC', fingerprint: null, askedToJoin: false, createdAt: null, revoked: false, trusted: true, thisDevice: true, ...over });
const cloud = (plan = 'pro', sync: Partial<CloudStatus['sync']> = {}): CloudStatus => ({
  signedIn: true, account: { email: 'alex@example.com', plan, canSync: plan !== 'free' }, oauthPending: false, keysStoredIn: '',
  sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: now, error: null, progress: null, chats: 148, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices: [device()], usage: null, ...sync },
});
const facts = (over: Partial<MilestoneFacts> = {}): MilestoneFacts => ({ sessions: [], automations: 0, plugins: 0, skills: 0, profiles: 1, phones: 0, hasFleet: false, cloud: null, now, ...over });

describe('the sidebar line', () => {
  it('says what sync is doing, and puts what needs you first', () => {
    expect(accountLine(null)).toBe('Sync, Fleet and more');
    expect(accountLine(cloud())).toBe('Pro · Up to date');
    expect(accountLine(cloud('free', { phase: 'needs-plan' }))).toBe('Free · Sync off');
    const waiting = cloud('pro', { devices: [device(), device({ id: 'd2', thisDevice: false, trusted: false, askedToJoin: true })] });
    expect(syncGlance(waiting)).toEqual({ text: '1 waiting to join', tone: 'attention' });
    expect(accountLine(waiting)).toBe('1 waiting to join');
  });
  it('words a length of time in the largest unit that reads well', () => {
    expect([0, 1, 13, 45, 280, 800].map((d) => howLong(now - d * DAY, now))).toEqual(['Today', '1 day', '13 days', '6 weeks', '9 months', '2 years']);
  });
});

describe('membership card', () => {
  const base = { status: null, name: 'Alex', fleet: null, chats: 41, now };
  it('is a card for someone with no account too', () => {
    const m = membership({ ...base, firstChatAt: now - 45 * DAY });
    expect(m).toMatchObject({ kind: 'free', line: 'Not signed in', stats: [{ value: '6 weeks', label: 'with Nekko' }, { value: '41', label: 'chats' }] });
  });
  it('says how long you have been a member, and leaves it out when the service does not', () => {
    expect(membership({ ...base, status: cloud(), memberSince: '2026-03-12T00:00:00Z' }).stats[0].label).toContain('Member since');
    expect(membership({ ...base, status: cloud() }).stats.map((s) => s.label)).toEqual(['chats kept safe', 'device']);
  });
  it('counts a trial down, and shows a company its people and computers', () => {
    expect(membership({ ...base, status: cloud(), trialEndsAt: new Date(now + 12 * DAY).toISOString() })).toMatchObject({ plan: 'Nekko Cloud Pro, trial', stats: [{ value: '12 days' }, {}, {}] });
    const team = membership({ ...base, status: cloud('team'), fleet: { name: 'Northwind', role: 'Owner', people: 86, computers: 94, online: 90 } });
    expect(team).toMatchObject({ plan: 'Nekko Cloud Enterprise', line: 'Owner at Northwind' });
    expect(team.stats.map((s) => s.value)).toEqual(['86', '94']);
  });
  it('falls back to the email when there is no name', () => {
    expect(renderToStaticMarkup(<MembershipCard {...base} name="" status={cloud()} action={null} />)).toContain('>alex</h3>');
  });
});

describe('milestones', () => {
  const sessions = [{ createdAt: now - 40 * DAY }, { createdAt: now - 2 * DAY }];
  it('dates what the records can date, and notices the rest today', () => {
    const got = earn({}, facts({ sessions, automations: 1 }));
    expect(got).toEqual({ chat: now - 40 * DAY, month: now - 10 * DAY, automation: now });
  });
  it('never takes one away, and gives the same object back when nothing is new', () => {
    const before = earn({}, facts({ sessions }));
    expect(earn(before, facts())).toBe(before);
  });
  it('ignores a damaged record', () => {
    expect(readEarned({ getItem: () => '{"chat":"x","sync":5}' })).toEqual({ sync: 5 });
    expect(readEarned({ getItem: () => 'nope' })).toEqual({});
  });
  it('puts reached ones first, then the closest', () => {
    const f = facts({ sessions: Array.from({ length: 40 }, () => ({ createdAt: now - DAY })) });
    const rows = milestoneRows(earn({}, f), f);
    expect(rows[0].id).toBe('chat');
    expect(rows[1].id).toBe('chats-50');
  });
  it('shows six, with how many are done and a way to hide them', () => {
    const f = facts({ sessions });
    const html = renderToStaticMarkup(<MilestonesView earned={earn({}, f)} facts={f} onHide={noop} />);
    expect(html.match(/data-milestone=/g)).toHaveLength(6);
    expect(html).toContain(`2 of ${MILESTONES.length}`);
    expect(html).toContain('>Hide<');
  });
});

describe('Nekko Cloud invites', () => {
  const props = { onStart: noop, onSignIn: noop, onOwnServer: noop };
  it('offers Nekko Cloud, signing in, and your own server', () => {
    const html = renderToStaticMarkup(<CloudInvite kind="fleet" signedIn={false} {...props} />);
    for (const t of ['Start with Nekko Cloud', 'Sign in', 'Use your own server']) expect(html).toContain(t);
    expect(html.match(/btn-primary/g)).toHaveLength(1);
  });
  it('shows plans once signed in, and no dead button while plans are not on sale', () => {
    expect(renderToStaticMarkup(<CloudInvite kind="sync" signedIn {...props} />)).toContain('See plans');
    const html = renderToStaticMarkup(<CloudInvite kind="sync" signedIn {...props} onStart={undefined} />);
    expect(html).not.toContain('btn-primary');
    expect(html).toContain('Part of Nekko Cloud Pro and Enterprise.');
  });
});

describe('Server panel', () => {
  const own: RemoteStatus = { enabled: true, relayUrl: 'wss://relay.home.example', online: true };
  const html = (over: Partial<ServerViewProps> = {}) => renderToStaticMarkup(<ServerView cloud={null} remote={null} local={null} pick={null} url="" busy={false} problem=""
    onPick={noop} onUrl={noop} onConnectOwn={noop} onUseCloud={noop} onSignIn={noop} {...over} />);
  it('knows whose server is in use', () => {
    expect(hostingOf({ enabled: false })).toBeNull();
    expect(hostingOf(own)).toBe('own');
    expect(hostingLine(own, cloud())).toBe('Your own server');
    expect(hostingLine(null, cloud())).toBe('Nekko Cloud');
    expect(hostingLine(null, null)).toBe('Not chosen');
  });
  it('shows the server in use, and that Sync stays on Nekko Cloud', () => {
    const out = html({ remote: own, cloud: cloud() });
    expect(out).toContain('relay.home.example');
    expect(out).toContain('Connected');
    expect(out).toContain('Your own server can’t run Sync yet.');
  });
  it('says the hosted relay is coming rather than offering a button that fails', () => {
    const out = html({ cloud: cloud() });
    expect(out).toContain('Coming soon');
    expect(out).not.toContain('Use Nekko Cloud<');
  });
});

describe('the Plan panel line', () => {
  const b = { status: 'active', trialEndsAt: null, currentPeriodEnd: '2027-01-14T12:00:00Z', cancelAtPeriodEnd: false } as const;
  it('names the next date that matters', () => {
    expect(planLine(cloud(), b)).toMatch(/^Pro, renews /);
    expect(planLine(cloud(), { ...b, cancelAtPeriodEnd: true })).toMatch(/^Pro, ends /);
    expect(planLine(cloud(), { ...b, status: 'past_due' })).toBe('Payment failed');
    expect(planLine(cloud('free'), null)).toBe('Free');
  });
});
