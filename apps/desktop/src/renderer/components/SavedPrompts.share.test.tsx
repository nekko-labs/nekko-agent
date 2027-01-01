// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
vi.mock('./StyleExport.js', () => ({ download: vi.fn() }));
import { useStore } from '../store';
import { download } from './StyleExport';
import { SavedPromptsTab } from './SavedPromptsTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const own = { id: 'a', name: 'Weekly summary', body: 'Summarise the week.\nKeep it short.' };
const theirs = { id: 'com.example.kit:sum', name: 'weekly summary', body: 'Another one.', from: 'Kit' };
let root: Root;
const exportPromptPlugin = vi.fn(async () => ({ id: 'local.prompt-weekly-summary', fileName: 'prompt-weekly-summary.nekko', data: 'UEs=' }));
const updateSettings = vi.fn(async (patch: object) => ({ ...useStore.getState().settings, ...patch }));

beforeEach(async () => {
  window.nekko = { exportPromptPlugin, updateSettings } as never;
  useStore.setState({ settings: { prompts: [own] }, pluginPrompts: [theirs], pushToast: vi.fn() } as never);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<SavedPromptsTab />); });
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); vi.clearAllMocks(); });

const click = async (sel: string) => { await act(async () => { document.querySelector<HTMLElement>(sel)!.click(); }); };

describe('sharing a saved prompt (#5463)', () => {
  it('shows the whole text, then saves a plugin file with it', async () => {
    await click('[data-saved-prompt-share]');
    expect(document.querySelector('[data-share-prompt-text]')!.textContent).toBe(own.body);
    await click('[data-share-prompt-go]');
    expect(exportPromptPlugin).toHaveBeenCalledWith({ name: own.name, text: own.body });
    expect(download).toHaveBeenCalledWith('prompt-weekly-summary.nekko', 'UEs=');
    expect(document.querySelector('[data-share-prompt]')).toBeNull();
  });

  it("keeps the sheet and says why when the engine can't write it", async () => {
    exportPromptPlugin.mockRejectedValueOnce(new Error('the prompt is empty'));
    await click('[data-saved-prompt-share]');
    await click('[data-share-prompt-go]');
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('the prompt is empty');
  });

  it("lists a plugin's prompts apart, read only, until the person keeps a copy under a free name", async () => {
    const row = document.querySelector('[data-plugin-prompt="com.example.kit:sum"]')!;
    expect(row.textContent).toContain('From Kit');
    expect(row.querySelector('[aria-label^="Delete"]')).toBeNull();
    await click('[data-plugin-prompt] button');
    const [patch] = updateSettings.mock.calls[0] as unknown as [{ prompts: Array<{ name: string; body: string }> }];
    expect(patch.prompts.at(-1)).toMatchObject({ name: 'weekly summary 2', body: theirs.body });
  });
});
