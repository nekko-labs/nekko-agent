// Isolated real-renderer evidence for the one-line Utilization rows and the coloured effort track.
// Run: NEKKO_LAYOUT_FIXTURE=usage-effort-evidence-fixture.tsx NEKKO_LAYOUT_SANDBOX=usage-effort-evidence-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { ModelInfo, ProviderConfig, SubscriptionLimits } from '@nekko-agent/shared';
import type { MonitorsDockProps } from '../src/renderer/components/MonitorsDock';
import { EffortSection } from '../src/renderer/components/ChatMetrics';
import { ModelPicker } from '../src/renderer/components/agent-console/ModelPicker';
import { useStore } from '../src/renderer/store';
import '../src/renderer/styles.css';

const now = Date.UTC(2026, 11, 18, 0, 24);
const min = 60_000;
const claude = (id: string, plan: string, name: string, scope: 'personal' | 'organization'): ProviderConfig => ({
  id, kind: 'claude-code', label: 'Claude subscription', enabled: true, baseUrl: '',
  account: { signedIn: true, plan, name, scope, email: `${id}@example.test` },
});
const accounts = [claude('personal', 'pro', 'Personal', 'personal'), claude('studio', 'team', 'Studio', 'organization'), claude('partner', 'team', 'Partner', 'organization')];
const windows: Record<string, [number, number, number, number]> = { personal: [0, 0, 8, 9000], studio: [36, 86, 55, 756], partner: [88, 22, 71, 4440] };
const limits = (id: string): SubscriptionLimits => {
  const [s, sReset, w, wReset] = windows[id];
  return { updatedAt: now, staleAfterMs: 600_000, windows: [
    { id: 'session', label: 'Current session', scope: 'session', usedPercent: s, resetAt: sReset ? now + sReset * min : 0, status: 'allowed' },
    { id: 'weekly', label: 'This week', scope: 'weekly', usedPercent: w, resetAt: now + wReset * min, status: 'allowed' },
  ] };
};
const models: ModelInfo[] = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map((id) => ({ id, providerId: 'anthropic', name: id }));
const local: ModelInfo[] = ['local-model-1', 'local-model-2'].map((id) => ({ id, providerId: 'local', name: id }));
const pickerProviders: ProviderConfig[] = [
  { id: 'anthropic', kind: 'anthropic', label: 'Anthropic', enabled: true, baseUrl: '' },
  { id: 'local', kind: 'lmstudio', label: 'LM Studio', enabled: true, baseUrl: '' },
];
const metadata = { levels: ['low', 'medium', 'high', 'xhigh', 'max'].map((effort) => ({ effort })), default: 'medium' } as never;
Object.assign(window, { nekko: new Proxy({
  getClaudeCodeStatus: async (id: string) => { const a = accounts.find((p) => p.id === id)?.account; return { installed: true, loggedIn: true, auth: 'subscription', email: a?.email, subscriptionType: a?.plan, orgName: a?.scope === 'organization' ? a.name : undefined }; },
  getLimits: async (key: string) => limits(key.split(':').pop()!),
  listModels: async (id: string) => (id === 'local' ? local : models),
} as Record<string, unknown>, { get: (t, k: string) => t[k] ?? (k.startsWith('on') ? () => () => {} : async () => undefined) }) });
useStore.setState({ settings: { providers: [...pickerProviders, ...accounts], effort: 'medium' } as never, refreshSettings: async () => {} });

// The base revision has no .menu-divider rule, so it keeps its own full-width border there.
const probe = document.createElement('div'); probe.className = 'menu-divider'; document.body.append(probe);
const inset = getComputedStyle(probe).backgroundImage !== 'none'; probe.remove();

void import('../src/renderer/components/MonitorsDock').then(({ MonitorsDock }) => {
  const state = { dock: { side: 'right', show: true, simpleShow: true, monitors: { utilization: true }, minimized: {} } } as MonitorsDockProps['state'];
  createRoot(document.getElementById('root')!).render(<main className="bg-paper text-ink" style={{ display: 'grid', gridTemplateColumns: '300px 460px 440px', gap: 24, padding: 20, alignItems: 'start', height: '100%' }}>
    <div data-evidence="dock"><MonitorsDock state={state} setState={() => {}} tasks={[]} running={new Set()} now={now} sessions={[]} providers={accounts} usage={null} onOpenChat={() => {}} onOpenModels={() => {}} /></div>
    <div data-evidence="levels" className="quiet-popover p-2">
      {['low', 'medium', 'high', 'xhigh', 'max'].map((effort) => <EffortSection key={effort} modelId="claude-opus-5-5" metadata={metadata} session={{ id: effort, effort } as never} />)}
    </div>
    <div data-evidence="picker" className="composer-bar relative self-end flex items-center rounded-xl bg-surface p-2">
      <ModelPicker providers={pickerProviders} providerId="anthropic" modelId="claude-opus-5-5" models={models} open onOpenChange={() => {}} recent={[]}
        onProvider={() => {}} onModel={() => {}}
        footer={<div className={inset ? 'menu-divider mt-1 shrink-0 px-1' : 'mt-1 shrink-0 border-t border-line px-1'}><EffortSection modelId="claude-opus-5-5" metadata={metadata} session={{ id: 'p', effort: 'medium' } as never} /></div>} />
    </div>
  </main>);
});
