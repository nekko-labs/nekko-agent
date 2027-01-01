// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComputerStatus } from '@nekko-agent/shared';

const confirm = vi.hoisted(() => vi.fn(async (_message: string, _options?: object) => true));
vi.mock('../DeleteConfirmation.js', () => ({ confirmDeletion: confirm }));
vi.hoisted(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
import { useStore } from '../../store.js';
import { ComputerModels } from './ComputerModels.js';

const studio = { id: 'c1', name: 'Mac Studio', state: 'online', owner: true } as ComputerStatus;
const model = { id: 'qwen', name: 'Qwen3-30B', path: '/models/qwen.gguf', managed: true, loaded: false, sizeBytes: 1, addedAt: 0, modality: 'chat' };
let theirs: Record<string, unknown>;
const call = vi.fn(async (_id: string, channel: string, args: unknown[] = []): Promise<unknown> => {
  if (channel === 'engine:models') return [model];
  if (channel === 'engine:downloads') return [];
  if (channel === 'engine:deleteModel') return { ok: true, message: 'Deleted.' };
  if (channel === 'settings:update') theirs = { ...theirs, ...(args[0] as object) };
  return theirs;
});
let root: Root;
let host: HTMLElement;
const show = async (c: ComputerStatus) => { await act(async () => { root.render(<ComputerModels computer={c} />); }); };
const press = async (label: string) => { await act(async () => { host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); }); };

beforeEach(() => {
  theirs = { favoriteModels: ['nekko-engine::qwen'], defaultProviderId: 'nekko-engine', defaultModelId: 'other' };
  call.mockClear(); confirm.mockClear();
  Object.assign(window, { nekko: { computerModels: call, computerEngineStatus: async () => null, computerRead: async () => [], updateSettings: vi.fn() } });
  useStore.setState({ computerChoices: {} });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('asks nothing of a computer that is not on this account', async () => {
  await show({ ...studio, owner: false });
  expect(host.querySelector('[data-computer-models-denied]')).toBeTruthy();
  expect(call).not.toHaveBeenCalled();
});

it('stars and sets the default in that computer\'s own settings', async () => {
  await show(studio);
  expect(host.querySelector('[aria-label="Favorite Qwen3-30B"]')!.getAttribute('aria-pressed')).toBe('true');
  await press('Favorite Qwen3-30B');
  expect(theirs.favoriteModels).toEqual([]);
  await press('Set Qwen3-30B as default');
  expect(theirs).toMatchObject({ defaultProviderId: 'nekko-engine', defaultModelId: 'qwen' });
  expect(window.nekko.updateSettings).not.toHaveBeenCalled();
});

it('names the computer before deleting, then clears its star there', async () => {
  await show(studio);
  confirm.mockResolvedValueOnce(false);
  await press('Delete Qwen3-30B');
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('from Mac Studio'), { required: true });
  expect(call.mock.calls.some((c) => c[1] === 'engine:deleteModel')).toBe(false);
  await press('Delete Qwen3-30B');
  expect(call).toHaveBeenCalledWith('c1', 'engine:deleteModel', ['qwen', '/models/qwen.gguf']);
  expect(theirs.favoriteModels).toEqual([]);
});
