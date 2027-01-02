// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProviderConfig } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ModelPicker: typeof import('./ModelPicker.js').ModelPicker;
let root: Root | undefined;
let resident: string[] = [];

const providers: ProviderConfig[] = [
  { id: 'cloud', kind: 'anthropic', label: 'Claude API', enabled: true, baseUrl: '' },
  { id: 'nekko-engine', kind: 'llamacpp', label: 'Nekko Agent engine', enabled: true, baseUrl: '' },
];
const cloud = ['claude-opus-5-5', 'claude-opus-4-6'].map((id) => ({ id, providerId: 'cloud', name: id }));
const local = ['one', 'two', 'three'].map((id) => ({ id, providerId: 'nekko-engine', name: `Local ${id}` }));

beforeAll(async () => {
  vi.stubGlobal('nekkoChrome', { platform: 'win32' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  Element.prototype.scrollIntoView ??= () => {};
  ({ ModelPicker } = await import('./ModelPicker.js'));
});

beforeEach(() => {
  resident = [];
  localStorage.clear();
  vi.stubGlobal('nekko', new Proxy({
    listModels: async (id: string) => (id === 'cloud' ? cloud : local),
    engineStatus: async () => ({ running: true, engines: [], settings: {}, resident: resident.map((id) => ({ id, name: id })), loading: [] }),
    engineModels: async () => local.map((m) => ({ id: m.id, name: m.name, path: `${m.id}.gguf`, format: 'gguf' })),
    runtimeLoad: async (_p: string, id: string) => { resident.push(id); return { ok: true }; },
    unloadModel: async (_p: string, id: string) => { resident = resident.filter((x) => x !== id); return { ok: true }; },
  } as Record<string, unknown>, { get: (t, k: string) => t[k] ?? (async () => null) }));
});

afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ''; });

const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });
async function show(props: Partial<React.ComponentProps<typeof ModelPicker>> = {}) {
  const box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  act(() => root!.render(<ModelPicker open providers={providers} providerId="cloud" modelId="claude-opus-5-5" models={cloud} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} {...props} />));
  await settle();
  return document.querySelector<HTMLElement>('[data-model-picker]')!;
}
const names = (box: Element) => [...box.querySelectorAll('[data-provider-group] [data-model-name]')].map((n) => n.textContent);

it('lists this computer first, and a loaded model first in its own group', async () => {
  const box = await show();
  expect(names(box).slice(0, 3)).toEqual(['Local one', 'Local two', 'Local three']);
  const row = [...box.querySelectorAll<HTMLElement>('[data-row-key]')].find((r) => r.textContent?.includes('Local three'))!;
  const load = row.querySelector<HTMLButtonElement>('[data-row-control="load"]')!;
  load.focus();
  act(() => load.click());
  await settle();
  expect(resident).toEqual(['three']);
  expect(names(box).slice(0, 3)).toEqual(['Local three', 'Local one', 'Local two']);
  // Focus went with the row, on the button that now unloads it.
  expect(document.activeElement?.closest('[data-row-key]')?.textContent).toContain('Local three');
});

it('gives Automatic the first row, and its settings every model, older releases too', async () => {
  const fusion = vi.fn(() => <div data-test-fusion />);
  const onAutomatic = vi.fn();
  const box = await show({ fusion, onAutomatic });
  const row = box.querySelector('[data-automatic-row]')!;
  expect(row.compareDocumentPosition(box.querySelector('[data-provider-group]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  act(() => row.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(onAutomatic).toHaveBeenCalledWith(true, expect.arrayContaining([expect.objectContaining({ models: cloud })]));
});

it('keeps the picker open while a question asked from it is answered', async () => {
  const onOpenChange = vi.fn();
  await show({ onOpenChange });
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('aria-modal', 'true');
  const press = (target: Element) => act(() => {
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  press(dialog);
  expect(onOpenChange).not.toHaveBeenCalled();
  dialog.remove();
  press(document.body);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('folds Local and Cloud, says what is inside, and stays folded', async () => {
  resident = ['two'];
  const box = await show();
  const parts = [...box.querySelectorAll<HTMLElement>('[data-model-part]')];
  expect(parts.map((p) => p.dataset.modelPart)).toEqual(['local', 'cloud']);
  const toggle = parts[0].querySelector<HTMLButtonElement>('[data-model-part-toggle]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  act(() => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('3 models · 1 loaded');
  expect(names(box)).not.toContain('Local one');
  act(() => root!.unmount());
  document.body.innerHTML = '';
  expect(names(await show())).not.toContain('Local one');
});

it('moves a group only among its own kind, and remembers it', async () => {
  const box = await show({ providers: [...providers, { id: 'oai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '' }] });
  const heads = () => [...box.querySelectorAll('[data-provider-heading]')].map((h) => h.textContent);
  expect(heads()).toEqual(['This computer', 'Claude', 'OpenAI']);
  // The only local group has nowhere to go.
  expect(box.querySelector('[data-model-part="local"] [data-row-control="down"]')).toBeNull();
  const up = box.querySelector<HTMLElement>('[data-model-part="cloud"] [data-row-control="up"]')!;
  expect(up.getAttribute('aria-disabled')).toBe('true');
  act(() => up.click());
  expect(heads()).toEqual(['This computer', 'Claude', 'OpenAI']);
  act(() => box.querySelector<HTMLElement>('[data-model-part="cloud"] [data-row-control="down"]')!.click());
  expect(heads()).toEqual(['This computer', 'OpenAI', 'Claude']);
  expect(JSON.parse(localStorage.getItem('nekko.modelPicker.order')!)).toHaveLength(3);
});
