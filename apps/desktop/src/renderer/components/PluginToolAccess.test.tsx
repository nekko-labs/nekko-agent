// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin, PluginToolAsk } from '@nekko-agent/shared';

vi.mock('./primitives/Modal.js', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

import { askSummary, PluginToolAskSheet, PluginToolFolders } from './PluginToolAccess.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ask = (over: Partial<PluginToolAsk> = {}): PluginToolAsk => ({
  id: 'ask_1', plugin: 'com.example.runner', name: 'Runner', tool: 'bash', input: { command: 'ls -la' }, reason: 'Run a tool', severity: 'medium', ...over,
});
const plugin = { id: 'com.example.runner', name: 'Runner', permissions: ['tools:run'], enabled: true } as unknown as InstalledPlugin;

let root: Root | undefined;
let host: HTMLDivElement;
let changed: (() => void) | undefined;
const nekko: Record<string, ReturnType<typeof vi.fn>> = {};

beforeEach(() => {
  for (const k of Object.keys(nekko)) delete nekko[k];
  (window as unknown as { nekko: unknown }).nekko = nekko;
  nekko.onPluginToolAsks = vi.fn((cb: () => void) => { changed = cb; return () => {}; });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => { act(() => root?.unmount()); root = undefined; });

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const click = (sel: string) => act(() => { (host.querySelector(sel) as HTMLButtonElement).click(); });

describe('plugin tool runs', () => {
  it('says which plugin asks and what it would run, and sends the answer', async () => {
    const waiting = [ask(), ask({ id: 'ask_2', tool: 'write_file', input: { path: 'out.txt' } })];
    nekko.pluginToolAsks = vi.fn(async () => [...waiting]);
    nekko.answerPluginToolAsk = vi.fn(async (id: string) => { waiting.splice(waiting.findIndex((a) => a.id === id), 1); });
    act(() => root!.render(<PluginToolAskSheet />));
    await flush();
    expect(host.textContent).toContain('Runner wants to run a command');
    expect(host.querySelector('[data-plugin-ask-detail]')?.textContent).toBe('ls -la');
    expect(host.textContent).toContain('1 more waiting');
    click('[data-plugin-ask-deny]');
    await flush();
    expect(nekko.answerPluginToolAsk).toHaveBeenCalledWith('ask_1', false);
    expect(host.textContent).toContain('Runner wants to write a file');
    click('[data-plugin-ask-allow]');
    await flush();
    expect(nekko.answerPluginToolAsk).toHaveBeenCalledWith('ask_2', true);
    expect(host.querySelector('[data-plugin-ask]')).toBeNull();
  });

  it('shows a question that arrives later', async () => {
    let waiting: PluginToolAsk[] = [];
    nekko.pluginToolAsks = vi.fn(async () => waiting);
    act(() => root!.render(<PluginToolAskSheet />));
    await flush();
    expect(host.querySelector('[data-plugin-ask]')).toBeNull();
    waiting = [ask({ tool: 'read_file', input: { path: 'notes.txt' } })];
    changed?.();
    await flush();
    expect(host.textContent).toContain('Runner wants to read a file');
  });

  it('sums a run up in one line', () => {
    expect(askSummary(ask())).toBe('ls -la');
    expect(askSummary(ask({ tool: 'grep', input: { pattern: 'TODO' } }))).toBe('grep TODO');
    expect(askSummary(ask({ tool: 'list_dir', input: {} }))).toBe('list_dir');
  });

  it('starts with no folders and Ask, and adds the folder the person picks', async () => {
    nekko.pluginToolAccess = vi.fn(async () => ({ folders: [], policy: 'ask' }));
    nekko.pickFolder = vi.fn(async () => '/Users/someone/code/site');
    nekko.setPluginToolAccess = vi.fn(async (_id: string, a: unknown) => a);
    act(() => root!.render(<PluginToolFolders plugin={plugin} />));
    await flush();
    expect(host.textContent).toContain('What Runner may run');
    expect(host.querySelector('[data-plugin-folders-empty]')).not.toBeNull();
    click('[data-plugin-add-folder]');
    await flush();
    expect(nekko.setPluginToolAccess).toHaveBeenCalledWith('com.example.runner', { folders: ['/Users/someone/code/site'], policy: 'ask' });
    expect(host.querySelector('[data-plugin-folders]')?.textContent).toContain('/Users/someone/code/site');
  });
});
