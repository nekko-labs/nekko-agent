// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FusionSettings, ModelInfo, ProviderConfig } from '@nekko-agent/shared';
import { FusionColumn, fusionEntries, fusionStarterSettings, fusionStatus, type FusionCatalog } from './FusionColumn.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
for (const k of ['pauseAnimations', 'unpauseAnimations', 'setCurrentTime']) (SVGElement.prototype as unknown as Record<string, unknown>)[k] ??= () => {};
(SVGElement.prototype as unknown as Record<string, unknown>).getCurrentTime ??= () => 0;

const provider = (id: string, kind: string, label: string) => ({ id, kind, label, enabled: true }) as unknown as ProviderConfig;
const models = (providerId: string, ids: string[]): ModelInfo[] => ids.map((id) => ({ id, providerId, name: id }));
const cloud = provider('cloud', 'anthropic', 'Anthropic');
const local = provider('local', 'llamacpp', 'Model Server');
const both: FusionCatalog = [
  { provider: cloud, models: models('cloud', ['claude-haiku', 'claude-sonnet']) },
  { provider: local, models: models('local', ['qwen-8b', 'qwen-32b', 'mystery']) },
];
const smallOnly: FusionCatalog = [both[0]!, { provider: local, models: models('local', ['qwen-8b']) }];

const props = (extra: Partial<React.ComponentProps<typeof FusionColumn>> = {}): React.ComponentProps<typeof FusionColumn> => ({
  mode: 'all', homeLabel: 'Anthropic', onToggle: () => {}, onAllowAll: () => {}, fusion: undefined, onFusion: () => {},
  subagents: 'local', onSubagents: () => {}, showSubagents: true, catalog: both, onOpenModels: () => {}, ...extra,
});

describe('what each model is strong enough for (#4527)', () => {
  it('lets a cloud model lead from any tier, a local one only from Medium, and neither without a tier', () => {
    const byKey = Object.fromEntries(fusionEntries(both).map((e) => [e.key, e]));
    expect(byKey['cloud::claude-haiku']).toMatchObject({ canLead: true, canSubagent: true });
    expect(byKey['local::qwen-8b']).toMatchObject({ local: true, canLead: false, canSubagent: true });
    expect(byKey['local::qwen-32b']).toMatchObject({ canLead: true, canSubagent: true });
    expect(byKey['local::mystery']).toMatchObject({ canLead: false, canSubagent: false, tier: undefined });
  });
  it('says plainly when a local preference cannot be honored yet', () => {
    const strong = fusionStatus(fusionEntries(both), { lead: 'local' }, 'local');
    expect(strong.lead).toEqual({ tone: 'ok', text: 'qwen-32b leads everyday tasks. Harder ones go to cloud.' });
    expect(strong.subagents.text).toBe('2 local models are strong enough. Bigger jobs still go to cloud.');
    const weak = fusionStatus(fusionEntries(smallOnly), { lead: 'local' }, 'local');
    expect(weak.lead.tone).toBe('warn');
    expect(weak.lead.text).toContain('qwen-8b is too small to drive a chat');
    expect(weak.subagents.text).toBe('qwen-8b takes subagent jobs. Bigger ones go to cloud.');
    expect(fusionStatus(fusionEntries(both), { lead: 'local', excluded: { lead: ['local::qwen-32b'] } }, 'cloud').lead.tone).toBe('warn');
    expect(fusionStatus(fusionEntries(both), undefined, 'cloud').subagents.text).toBe('Subagents run on a lighter cloud model.');
  });
});

describe('the Fusion column (#4527)', () => {
  it('off, recommends Fusion with the same switch and the Approach', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ mode: 'off' })} />);
    expect(out).toContain('data-fusion-recommended');
    expect(out).toContain('Let Nekko decide');
    expect(out).toContain('aria-label="Automatic for this chat"');
    expect(out).toContain('role="switch" aria-checked="false"');
    expect(out).toContain('aria-label="Automatic approach"');
    for (const label of ['Balanced', 'Economical', 'Quality first', 'Capacity fallback']) expect(out).toContain(label);
    expect(out).not.toContain('data-fusion-lead');
  });
  it('on, names the model that answers the next message, and says nothing of one while off or offline', () => {
    const next = { name: 'claude-haiku', reason: 'balanced: quick task.' };
    const text = (extra: object) => { const el = document.createElement('div'); el.innerHTML = renderToStaticMarkup(<FusionColumn {...props({ next, ...extra })} />); return el.querySelector('[data-fusion-pitch]')!; };
    expect(text({}).textContent).toBe('claude-haiku answers your next message. Pick a model to stay on it.');
    expect(text({}).getAttribute('title')).toBe('balanced: quick task.');
    expect(text({ mode: 'off' }).textContent).not.toContain('answers your next message');
    expect(text({ unavailable: 'Offline chats stay on this computer', mode: 'provider' }).textContent).toBe('Offline chats stay on this computer');
    expect(text({ next: undefined }).textContent).toBe('Choose a primary model, or let Nekko route each prompt.');
  });
  it('on, offers Cloud or Local for the lead and the subagents, with what that means here', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ fusion: { lead: 'local' } })} />);
    expect(out).toContain('Nekko decides');
    expect(out).toContain('role="switch" aria-checked="true"');
    expect(out).toContain('aria-label="Lead prefers"');
    expect(out).toContain('aria-label="Subagents prefer"');
    expect(out).toContain('qwen-32b leads everyday tasks');
    // Five chat models, four strong enough for a role (the unclassified one is not).
    expect(out).toContain('data-fusion-models-count="true">4 of 4');
  });
  it('reads a saved Local first as Balanced with a local lead', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ fusion: { strategy: 'local-first' } })} />);
    expect(out).toMatch(/role="radio" aria-checked="true"[^>]*>.*?Balanced/);
    expect(out).toContain('qwen-32b leads everyday tasks');
  });
  it('without local models, says Fusion uses the cloud and offers one', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ catalog: [both[0]!] })} />);
    expect(out).toContain('data-fusion-no-local');
    expect(out).toContain('Get a local model');
    expect(out).not.toContain('aria-label="Lead prefers"');
  });
  it('names a chat that stays on its provider and offers every provider', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ mode: 'provider' })} />);
    expect(out).toContain('Stays on Anthropic.');
    expect(out).toContain('data-fusion-allow-all');
    const offline = renderToStaticMarkup(<FusionColumn {...props({ mode: 'provider', unavailable: 'Offline chats stay on this computer' })} />);
    expect(offline).toContain('Offline chats stay on this computer');
    expect(offline).not.toContain('data-fusion-allow-all');
  });
  it('shows what decides the subagents instead of the choice when something else does', () => {
    const out = renderToStaticMarkup(<FusionColumn {...props({ subagentNote: 'Claude Code runs its own subagents, on Claude models.' })} />);
    expect(out).toContain('Claude Code runs its own subagents');
    expect(out).not.toContain('aria-label="Subagents prefer"');
    expect(renderToStaticMarkup(<FusionColumn {...props({ showSubagents: false })} />)).not.toContain('data-fusion-subagents');
  });
});

describe('Models Fusion can use (#4527)', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  const open = (fusion: FusionSettings | undefined, onFusion = vi.fn()) => {
    act(() => root.render(<FusionColumn {...props({ fusion, onFusion })} />));
    act(() => host.querySelector<HTMLButtonElement>('[data-fusion-models-row]')!.click());
    return onFusion;
  };
  const box = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

  it('lists every chat model with a box under Lead and Subagents, weak ones disabled', () => {
    open(undefined);
    expect(host.querySelector('[data-fusion-models]')).not.toBeNull();
    expect(box('qwen-8b: lead').disabled).toBe(true);
    expect(box('qwen-8b: subagents').disabled).toBe(false);
    expect(box('mystery: lead').disabled).toBe(true);
    expect(box('mystery: subagents').disabled).toBe(true);
    expect(host.textContent).toContain('No tier yet · Set one ›');
    expect(box('All lead models').checked).toBe(true);
    expect(host.querySelector('[data-fusion-column-head="lead"]')!.textContent).toBe('Lead');
  });
  it('takes one model out of a role, and the header box clears or restores the whole column', () => {
    const onFusion = open(undefined);
    act(() => box('claude-sonnet: lead').click());
    expect(onFusion).toHaveBeenLastCalledWith({ excluded: { lead: ['cloud::claude-sonnet'] } });
    act(() => box('All subagents models').click());
    expect(onFusion.mock.lastCall![0].excluded.subagents).toEqual(['cloud::claude-haiku', 'cloud::claude-sonnet', 'local::qwen-32b', 'local::qwen-8b']);
  });
  it('shows a mixed header box and warns when no lead is left', () => {
    open({ excluded: { lead: ['cloud::claude-haiku'] } });
    expect(box('All lead models').indeterminate).toBe(true);
    act(() => root.render(<FusionColumn {...props({ fusion: { excluded: { lead: ['cloud::claude-haiku', 'cloud::claude-sonnet', 'local::qwen-32b'] } } })} />));
    expect(host.querySelector('[data-fusion-models-foot]')!.textContent).toContain('Tick at least one Lead model');
  });
  it('goes back to the column', () => {
    open(undefined);
    act(() => host.querySelector<HTMLButtonElement>('[data-fusion-models-back]')!.click());
    expect(host.querySelector('[data-fusion-column]')).not.toBeNull();
  });
});

it('seeds only unset roles with current capable releases plus favorites and recents', () => {
  const catalog = [{ provider: cloud, models: models('cloud', ['claude-opus-5-5', 'claude-opus-4-6', 'claude-opus-4-5', 'claude-opus-4-1', 'claude-opus-4-0']) },
    { provider: local, models: models('local', ['qwen4-27b', 'qwen3.8-72b', 'qwen4-8b']) }];
  const saved = { excluded: { subagents: [] } };
  const favorites = ['cloud::claude-opus-4-5'];
  const recent = ['cloud::claude-opus-4-6'];
  const next = fusionStarterSettings(catalog, saved, favorites, recent);
  expect(next.excluded?.lead).toEqual(['cloud::claude-opus-4-1', 'cloud::claude-opus-4-0', 'local::qwen3.8-72b']);
  expect(next.excluded?.subagents).toBe(saved.excluded.subagents);
  expect(fusionStarterSettings(catalog, next, [], []).excluded).toEqual(next.excluded);
});
