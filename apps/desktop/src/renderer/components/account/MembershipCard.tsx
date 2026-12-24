import React from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { howLong } from './cloudGlance.js';
import type { FleetGlance } from './accountPanels.js';
import './account.css';

export interface MembershipFacts {
  status: CloudStatus | null;
  /** The name to greet; falls back to the account's email. */
  name: string;
  /** When the account was made (absent from older services). */
  memberSince?: string | null;
  trialEndsAt?: string | null;
  fleet: FleetGlance | null;
  /** On this computer: the first chat and how many there are. */
  firstChatAt?: number;
  chats: number;
  now?: number;
}

export interface CardStat { value: string; label: string }

/** What the card says, apart from how it looks. */
export function membership(f: MembershipFacts): { kind: 'free' | 'pro' | 'team'; plan: string; name: string; line: string; stats: CardStat[] } {
  const now = f.now ?? Date.now();
  const n = (count: number, one: string, many: string): CardStat => ({ value: count.toLocaleString(), label: count === 1 ? one : many });
  const account = f.status?.signedIn ? f.status.account : null;
  const name = f.name || account?.email.split('@')[0] || tx('You');
  if (!account) {
    return { kind: 'free', plan: tx('Nekko on this computer, free'), name, line: tx('Not signed in'), stats: [
      ...(f.firstChatAt ? [{ value: howLong(f.firstChatAt, now), label: tx('with Nekko') }] : []), n(f.chats, tx('chat'), tx('chats')),
    ] };
  }
  const kind = account.plan === 'team' ? 'team' : account.plan === 'pro' ? 'pro' : 'free';
  const since = f.memberSince ? Date.parse(f.memberSince) : NaN;
  const daysLeft = f.trialEndsAt ? Math.max(0, Math.ceil((Date.parse(f.trialEndsAt) - now) / 86_400_000)) : null;
  const devices = f.status!.sync.devices.filter((d) => !d.revoked && d.trusted).length;
  const stats: CardStat[] = [];
  if (daysLeft !== null) stats.push({ value: daysLeft === 1 ? tx('1 day') : tx('{n} days', { n: daysLeft }), label: tx('left to try everything') });
  else if (Number.isFinite(since)) stats.push({ value: howLong(since, now), label: tx('Member since {date}', { date: new Date(since).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) }) });
  if (kind === 'team' && f.fleet) stats.push(n(f.fleet.people, tx('person'), tx('people')), n(f.fleet.computers, tx('computer'), tx('computers')));
  else {
    if (f.status!.sync.chats > 0) stats.push(n(f.status!.sync.chats, tx('chat kept safe'), tx('chats kept safe')));
    if (devices > 0) stats.push(n(devices, tx('device'), tx('devices')));
  }
  return {
    kind, name, stats,
    plan: kind === 'team' ? 'Nekko Cloud Enterprise' : kind === 'pro' ? (daysLeft !== null ? tx('Nekko Cloud Pro, trial') : 'Nekko Cloud Pro') : tx('Nekko Cloud, free'),
    line: kind === 'team' && f.fleet ? tx('{role} at {fleet}', { role: f.fleet.role, fleet: f.fleet.name }) : account.email,
  };
}

/** The top of Settings > Account: your plan as something to have, not a row to read (#5765). */
export function MembershipCard({ action, ...facts }: MembershipFacts & { action: React.ReactNode }) {
  useTexts();
  const m = membership(facts);
  return (
    <section className="member-card" data-plan={m.kind} aria-label={tx('Your membership')} data-testid="membership-card">
      <svg className="member-cat" viewBox="0 0 32 32" aria-hidden="true" shapeRendering="crispEdges">
        <path d="M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z" />
        <path className="member-cat-face" d="M11 15H13V18H11Z M20 15H22V18H20Z M15 20H17V21H15Z" />
      </svg>
      <div className="member-plan" data-testid="account-plan">{m.plan}</div>
      <h3 className="member-name" dir="auto">{m.name}</h3>
      <div className="member-line">{m.line}</div>
      <div className="member-foot">
        <dl>{m.stats.map((s) => <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl>
        <div className="member-action">{action}</div>
      </div>
    </section>
  );
}
