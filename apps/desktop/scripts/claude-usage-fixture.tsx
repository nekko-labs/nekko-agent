// Isolated real-renderer verification; this bridge never contacts an account.
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { ProviderConfig, SubscriptionLimits } from '@nekko-agent/shared';
import type { MonitorsDockProps } from '../src/renderer/components/MonitorsDock';
import '../src/renderer/styles.css';

const now = Date.now();
const make = (id: string, plan: string, name: string, scope: 'personal' | 'organization'): ProviderConfig => ({
  id, kind: 'claude-code', label: id === 'team' ? 'Claude subscription' : 'Claude subscription · Personal', enabled: true, baseUrl: '',
  account: { signedIn: true, plan, name, scope, email: 'shared@example.test' },
});
const providers = [make('team', 'team', 'Studio', 'organization'), make('personal', 'max', 'Personal', 'personal')];
const limits = (usedPercent: number): SubscriptionLimits => ({
  updatedAt: now - 5000, staleAfterMs: 600000, windows: [{ id: 'session', scope: 'session', label: 'Current session', usedPercent, status: 'allowed', resetAt: now + 7200_000 }],
});
const listeners = new Set<(event: { tokenKey: string; limits: SubscriptionLimits }) => void>();
let delayed = false;
let pending: ((value: SubscriptionLimits) => void) | undefined;
const bridge = {
  getClaudeCodeStatus: async (id: string) => {
    const a = providers.find(p => p.id === id)?.account;
    return a ? { installed: true, loggedIn: true, auth: 'subscription', email: a.email, subscriptionType: a.plan, orgName: a.scope === 'organization' ? a.name : undefined } : { installed: false };
  },
  testProvider: async () => ({ ok: true }), listModels: async () => [],
  getLimits: async (key: string) => key.endsWith(':team') ? (delayed ? new Promise<SubscriptionLimits>(resolve => { pending = resolve; }) : limits(62)) : undefined,
  onLimitsUpdated: (cb: typeof listeners extends Set<infer T> ? T : never) => { listeners.add(cb); return () => listeners.delete(cb); },
};
Object.assign(window, { nekko: new Proxy(bridge, { get(t, k: keyof typeof bridge) { return t[k] ?? (String(k).startsWith('on') ? () => () => {} : async () => undefined); } }) });
void Promise.all([import('../src/renderer/components/MonitorsDock'), import('../src/renderer/views/ProviderFamilies')]).then(([{ MonitorsDock }, { ProviderFamilies }]) => {
const state = { dock: { side: 'right', show: true, simpleShow: true, monitors: { utilization: true }, minimized: {} } } as MonitorsDockProps['state'];
const root = createRoot(document.getElementById('root')!);
root.render(<main style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 650 ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) 300px', gap: 20, padding: 20, maxWidth: 1080, margin: 'auto' }}>
  <section><h2 className="mb-5 text-lg font-semibold">Models</h2><ProviderFamilies providers={providers} onAdd={() => {}} renderDetails={p => <p>Account settings for {p.account?.name}</p>} /></section>
  <div><MonitorsDock state={state} setState={() => {}} tasks={[]} running={new Set()} now={now} sessions={[]} providers={providers} usage={null} onOpenChat={() => {}} onOpenModels={() => {}} /></div>
</main>);
});
Object.assign(window, { quotaFixture: {
  startDelayed: () => { delayed = true; }, hasPending: () => !!pending,
  release: () => { pending?.(limits(62)); pending = undefined; },
  report: (id: string, used: number) => listeners.forEach(cb => cb({ tokenKey: `claude-code:${id}`, limits: limits(used) })),
} });
