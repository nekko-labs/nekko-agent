// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ImportChats } from './ImportChatsSection.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

it('clears an interrupted import once its retry works, even when that retry first failed under the error (#2259, Q6)', async () => {
  const request = { path: '/exports/chatgpt.zip' };
  const cut = { batchId: 'b_1_00ff00ff', provider: 'chatgpt', importedAt: 1, chats: 0, memories: 0, interrupted: true, request };
  const receipt = { provider: 'chatgpt', batchId: 'b_2_aa', imported: 2, duplicates: 0, empty: 0, unreadable: 0, offBranchMessages: 0, otherSenderMessages: 0, missingAttachments: 0, noTextMessages: 0, rejectedEntries: 0, memoriesImported: 0, memoryDuplicates: 0 };
  const importExport = vi.fn().mockRejectedValueOnce(new Error('The export file could not be opened')).mockResolvedValueOnce(receipt);
  const undoImport = vi.fn().mockResolvedValue({ removed: 0, kept: 0, memoriesRemoved: 0, memoriesKept: 0 });
  const api: Record<string, unknown> = { importBatches: vi.fn().mockResolvedValue([cut]), importExport, undoImport };
  vi.stubGlobal('nekko', new Proxy(api, { get: (t, k: string) => t[k] ?? (async () => []) }));
  const host = document.createElement('div');
  root = createRoot(host);

  await act(async () => root!.render(<ImportChats />));
  await settle();
  await act(async () => (host.querySelector('[data-import-retry="b_1_00ff00ff"]') as HTMLButtonElement).click());
  await settle();

  expect(host.querySelector('[data-import-failed]')?.textContent).toContain('Nothing was imported.');
  expect(undoImport).not.toHaveBeenCalled();

  await act(async () => (host.querySelector('[data-import-retry-failed]') as HTMLButtonElement).click());
  await settle();

  expect(importExport).toHaveBeenLastCalledWith(request);
  expect(undoImport).toHaveBeenCalledExactlyOnceWith('b_1_00ff00ff');
  expect(host.querySelector('[data-import-receipt]')?.textContent).toContain('2 chats imported from ChatGPT.');
  expect(host.querySelector('[data-import-failed]')).toBeNull();
});
