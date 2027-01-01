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
