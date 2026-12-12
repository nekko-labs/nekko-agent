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

/** Render ImportChats over a stand-in `window.nekko`; anything not given resolves to an empty list. */
async function mount(api: Record<string, unknown>) {
  vi.stubGlobal('nekko', new Proxy(api, { get: (t, k: string) => t[k] ?? (async () => []) }));
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(<ImportChats />));
  await settle();

  return host;
}

const click = async (host: HTMLElement, selector: string) => {
  await act(async () => (host.querySelector(selector) as HTMLButtonElement).click());
  await settle();
};

it('shows a wrong file under Import chats, not as a toast, until a later file reads (#4096)', async () => {
  const { useStore } = await import('../store.js');
  const preview = { provider: 'grok', account: 'acct-1', chats: [], empty: 0, unreadable: 0, repeated: 0, rejectedEntries: 0, memories: [], memorySkipped: 0 };
  const previewImport = vi.fn()
    .mockRejectedValueOnce(new Error("This is Claude's projects file. Projects aren't imported yet."))
    .mockResolvedValueOnce(preview);
  const host = await mount({ openFilesDialog: vi.fn().mockResolvedValue(['/exports/projects-000.zip']), previewImport });

  await click(host, '[data-import-choose]');

  expect(host.querySelector('[data-import-error]')?.getAttribute('role')).toBe('alert');
  expect(host.querySelector('[data-import-error]')?.textContent).toContain("This is Claude's projects file. Projects aren't imported yet.");
  expect(useStore.getState().toasts).toEqual([]);

  await click(host, '[data-import-choose]');

  expect(host.querySelector('[data-import-preview]')).not.toBeNull();
  expect(host.querySelector('[data-import-error]')).toBeNull();
});

it('asks once, with the count, before Undo removes an import (#4096)', async () => {
  const batch = { batchId: 'b_1', provider: 'chatgpt', importedAt: 1, chats: 826, memories: 2 };
  const undoImport = vi.fn().mockResolvedValue({ removed: 826, kept: 0, memoriesRemoved: 2, memoriesKept: 0 });
  const host = await mount({ importBatches: vi.fn().mockResolvedValue([batch]), undoImport });

  await click(host, '[data-import-undo="b_1"]');

  expect(undoImport).not.toHaveBeenCalled();
  expect(host.querySelector('[data-import-confirm="b_1"]')?.textContent).toContain('Remove 826 chats and 2 memory notes?');
  expect(host.querySelector('[data-import-confirm="b_1"]')?.classList.contains('import-enter')).toBe(true);

  await click(host, '[data-import-keep="b_1"]');

  expect(undoImport).not.toHaveBeenCalled();
  expect(host.querySelector('[data-import-confirm="b_1"]')).toBeNull();

  await click(host, '[data-import-undo="b_1"]');
  await click(host, '[data-import-remove="b_1"]');

  expect(undoImport).toHaveBeenCalledExactlyOnceWith('b_1');
});

it('dismisses an import cut short without asking: nothing of it is here (#4096)', async () => {
  const cut = { batchId: 'b_3', provider: 'chatgpt', importedAt: 1, chats: 0, memories: 0, interrupted: true, request: { path: '/x.zip' } };
  const undoImport = vi.fn().mockResolvedValue({ removed: 0, kept: 0, memoriesRemoved: 0, memoriesKept: 0 });
  const host = await mount({ importBatches: vi.fn().mockResolvedValue([cut]), undoImport });

  await click(host, '[data-import-undo="b_3"]');

  expect(undoImport).toHaveBeenCalledExactlyOnceWith('b_3');
});

it('lists an import\'s memory notes under its row, each to read there (#4096)', async () => {
  const batch = { batchId: 'b_2', provider: 'claude', importedAt: 1, chats: 0, memories: 2 };
  const note = (id: string, title: string, body: string, tags: string[]) => ({ id, scope: 'global', title, body, tags, createdAt: 1, updatedAt: 1 });
  const listMemory = vi.fn().mockResolvedValue([
    note('n1', 'cooking/bread', 'Prefers 70 percent hydration.', ['imported', 'from-claude', 'import-b_2']),
    note('n2', '<b>work</b>', '<script>x</script>', ['imported', 'from-claude', 'import-b_2']),
    note('n3', 'mine', 'Written here.', []),
    note('n4', 'other import', 'Not this one.', ['imported', 'from-claude', 'import-b_9']),
  ]);
  const host = await mount({ importBatches: vi.fn().mockResolvedValue([batch]), listMemory });

  await click(host, '[data-import-notes="b_2"]');

  const list = host.querySelector('[data-import-notes-list="b_2"]');
  expect(listMemory).toHaveBeenCalledWith('global');
  expect([...list!.querySelectorAll('summary')].map((s) => s.textContent)).toEqual(['cooking/bread', '<b>work</b>']);
  expect(list!.textContent).toContain('Prefers 70 percent hydration.');
  expect(list!.querySelector('script, b')).toBeNull();
  expect(list!.querySelector('textarea, input')).toBeNull();
});
