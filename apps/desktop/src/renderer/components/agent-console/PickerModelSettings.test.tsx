// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { EngineLoadPreset, LocalModel } from '@nekko-agent/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let PickerModelSettings: typeof import('./PickerModelSettings.js').default;
let root: Root | undefined;
const base = { id: 'base', name: 'Base', path: 'base.gguf', format: 'gguf', architecture: 'qwen3',
  modality: 'chat', maxContext: 8192, sizeBytes: 8e9, addedAt: 0, loaded: false } satisfies LocalModel & { loaded: boolean };
const draft = { ...base, id: 'draft', name: 'Draft', path: 'draft.gguf', sizeBytes: 1e9 };

beforeAll(async () => {
  vi.stubGlobal('nekkoChrome', { platform: 'win32' });
  ({ default: PickerModelSettings } = await import('./PickerModelSettings.js'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  window.localStorage.removeItem('nekko.pieces');
});

it.each(['context', 'draft'] as const)('keeps both edits when %s is changed first and the refresh is delayed', async (first) => {
  let preset: EngineLoadPreset = { contextTokens: 2048, threads: 4, budgetFraction: 0.8, speculative: false };
  const rows = () => [{ ...base, preset }, draft];
  const refreshes: (() => void)[] = [];
  const engineModels = vi.fn(async () => rows()).mockImplementation(async () => {
    const snapshot = rows();
    if (engineModels.mock.calls.length === 1) return snapshot;
    return new Promise(resolve => { refreshes.push(() => resolve(snapshot)); });
  });
  const engineSaveModelPreset = vi.fn(async (_id: string, next: EngineLoadPreset) => { preset = { ...next }; });
  vi.stubGlobal('nekko', {
    engineModels, engineSaveModelPreset,
    engineStatus: async () => ({ engines: [], resident: [], settings: {} }),
    runtimePlace: async () => null, runtimeRecommend: async () => null,
  });
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(<PickerModelSettings id={base.id} changed={vi.fn()} close={vi.fn()} />));
  const context = host.querySelector<HTMLInputElement>('[data-context-control] input')!;
  const select = host.querySelector<HTMLSelectElement>('[data-model-setup-draft]')!;
  const edit = (field: 'context' | 'draft') => act(async () => {
    if (field === 'context') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(context, context.max);
      context.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      select.value = draft.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  await edit(first);
  expect(engineSaveModelPreset).toHaveBeenCalledTimes(1);
  expect(refreshes).toHaveLength(1);
  await edit(first === 'context' ? 'draft' : 'context');
  expect(engineSaveModelPreset).toHaveBeenCalledTimes(2);
  expect(refreshes).toHaveLength(2);
  await act(async () => { refreshes[1](); });
  await act(async () => { refreshes[0](); });

  expect(preset).toMatchObject({ contextTokens: 8192, draftModelId: draft.id, threads: 4, budgetFraction: 0.8 });
  expect(preset.speculative).toBeUndefined();
  expect(context.value).toBe(context.max);
  expect(select.value).toBe(draft.id);
});

async function openExpert(engineSaveModelPreset: (id: string, next: EngineLoadPreset) => Promise<void>, rows: () => LocalModel[]) {
  vi.stubGlobal('nekko', {
    engineModels: async () => rows(), engineSaveModelPreset,
    engineStatus: async () => ({ engines: [], resident: [], settings: {} }),
    runtimePlace: async () => null, runtimeRecommend: async () => null,
  });
  window.localStorage.setItem('nekko.pieces', JSON.stringify({ engine: 'show' }));
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(<PickerModelSettings id={base.id} changed={vi.fn()} close={vi.fn()} />));
  const expert = host.querySelector<HTMLButtonElement>('[data-fold="expert"]')!;
  await act(async () => { expert.click(); });
  return host;
}

function raiseContext(host: HTMLElement) {
  const context = host.querySelector<HTMLInputElement>('[data-context-control] input')!;
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(context, context.max);
    context.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function chooseDraft(select: HTMLSelectElement, id: string) {
  return act(async () => {
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('saves a rejected speculative decoding change with the already queued context edit', async () => {
  let preset: EngineLoadPreset = { contextTokens: 2048, speculative: true };
  let rejectToggle!: (reason: Error) => void;
  const engineSaveModelPreset = vi.fn(async (_id: string, next: EngineLoadPreset) => { preset = { ...next }; })
    .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectToggle = reject; }));
  const host = await openExpert(engineSaveModelPreset, () => [{ ...base, preset }, draft]);
  const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Speculative decoding"]')!;

  expect(toggle.getAttribute('aria-checked')).toBe('true');
  await act(async () => { toggle.click(); });
  await raiseContext(host);
  expect(engineSaveModelPreset).toHaveBeenCalledTimes(1);
  await act(async () => { rejectToggle(new Error('Write failed')); });

  expect(engineSaveModelPreset).toHaveBeenCalledTimes(2);
  expect(preset).toMatchObject({ contextTokens: 8192, speculative: false });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(host.textContent).not.toContain('Settings not saved.');
});

it('does not replay a rejected drawer draft after Model Setup saves a different draft', async () => {
  let preset: EngineLoadPreset = { contextTokens: 2048 };
  const newerDraft = { ...draft, id: 'newer-draft', name: 'Newer Draft', path: 'newer-draft.gguf' };
  const engineSaveModelPreset = vi.fn(async (_id: string, next: EngineLoadPreset) => { preset = { ...next }; })
    .mockRejectedValueOnce(new Error('Write failed'));
  const host = await openExpert(engineSaveModelPreset, () => [{ ...base, preset }, draft, newerDraft]);
  const drawerDraft = host.querySelector<HTMLSelectElement>('select[aria-label="Draft model"]:not([data-model-setup-draft])')!;
  const setupDraft = host.querySelector<HTMLSelectElement>('[data-model-setup-draft]')!;

  await chooseDraft(drawerDraft, draft.id);
  expect(engineSaveModelPreset).toHaveBeenNthCalledWith(1, base.id, expect.objectContaining({ draftModelId: draft.id }));
  expect(host.textContent).toContain('Settings not saved.');
  await chooseDraft(setupDraft, newerDraft.id);
  expect(preset.draftModelId).toBe(newerDraft.id);
  await raiseContext(host);

  expect(engineSaveModelPreset).toHaveBeenCalledTimes(3);
  expect(preset).toMatchObject({ contextTokens: 8192, draftModelId: newerDraft.id });
  expect(drawerDraft.value).toBe(newerDraft.id);
  expect(setupDraft.value).toBe(newerDraft.id);
});
