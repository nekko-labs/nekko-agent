// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SKILLS, type Session, type SkillDef } from '@nekko-agent/shared';
import { ChatControls } from './ChatControls.js';
import { openFolderPicker } from '../chatOpeners.js';
import { ModePanel, modePanelActions } from './ModePanel.js';
import { filterPickerItems } from './SearchablePicker.js';
import { clearSkillUsage } from '../skillUsage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const skill = (name: string, description = `${name} skill`): SkillDef => ({ ...SKILLS[0], id: name, name, description, kind: 'prompt' });
const store = vi.hoisted(() => ({
  providers: undefined,
  providersLoaded: true,
  sessions: [] as { id: string }[],
  computers: [] as { id: string; name: string; state: string; change: boolean }[],
  settings: {} as Record<string, any>,
  installedSkillDefs: [] as SkillDef[],
  refreshSettings: vi.fn(async () => {}),
  refreshSkills: vi.fn(async () => {}),
  openSkillsPage: vi.fn(),
  pushToast: vi.fn(),
}));
vi.mock('../store.js', () => ({ viewEnabled: () => false, useStore: Object.assign((select: (s: typeof store) => unknown) => select(store), { getState: () => store, setState: vi.fn() }) }));
vi.mock('./YoloWarning.js', () => ({ allowModeChange: vi.fn(async () => true) }));

it('opens the folders in an existing chat from the status bar', () => {
  session.messages = [{ role: 'user', content: 'Existing chat' } as Session['messages'][number]];
  act(() => root.render(<ChatControls session={session} isCloudModel={false} onChange={onChange} />));
  act(() => openFolderPicker('another-chat'));
  expect(q('[data-mode-panel]')).toBeNull();
  act(() => openFolderPicker(session.id));
  expect(q('[data-cfg-pane="folders"]')!.textContent).toContain('Add folder');
  // Asked for again while open on something else, it comes back to the folders.
  act(() => q('[data-cfg-row="access"]')!.click());
  expect(q('[data-cfg-pane="folders"]')).toBeNull();
  act(() => openFolderPicker(session.id));
  expect(q('[data-cfg-pane="folders"]')).not.toBeNull();
  act(() => q('[data-cfg-close]')!.click());
  expect(q('[data-mode-panel]')).toBeNull();
});

const base = { id: 'chat', messages: [], executionMode: 'worktree', gitIsolation: true, workspaceId: 'w1' } as unknown as Session;
let session: Session;
let host: HTMLDivElement;
let root: Root;
let onChange: Mock<(s: Session | null) => void>;
const setSessionOptions = vi.fn(async (_id: string, patch: Partial<Session>) => ({ ...session, ...patch }));

const render = () => act(() => root.render(<ModePanel session={session} isCloudModel={false} onChange={onChange} onSandboxSetup={() => {}} />));
const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const workspace = () => { render(); if (!q('[data-cfg-pane="workspace"]')) act(() => { q('[data-cfg-row="workspace"]')!.click(); }); };
const open = (fly: 'skills' | 'prompts') => { workspace(); act(() => { q(`[data-mode-fly="${fly}"]`)!.click(); }); };
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const rows = () => [...document.querySelectorAll('[data-searchable-picker] [data-picker-item]')].map((r) => r.getAttribute('data-picker-item'));

beforeEach(() => {
  clearSkillUsage();
  session = { ...base };
  onChange = vi.fn<(s: Session | null) => void>();
  store.settings = { defaultChatMode: 'guardrails', mcpServers: [], workspaces: [], prompts: [
    { id: 'p1', name: 'Be brief', body: 'Answer in two sentences.' },
    { id: 'p2', name: 'Cite sources', body: 'Link every claim.' },
  ] };
  store.installedSkillDefs = [skill('nyaa', 'Five reviewer cats'), skill('tidy', 'Tidy the repo'), skill('review')];
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }), innerWidth: 1400, innerHeight: 900, nekko: { setSessionOptions, updateSettings: vi.fn(async () => ({})), listTools: vi.fn(async () => []), pluginContributions: vi.fn(async () => ({ items: [] })), openPath: vi.fn() } });
  // jsdom has no SMIL clock; the icons pause theirs on mount.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('Approach: Skills picker', () => {
  it('lists the saved skills and adds one with a click, keeping the order picked', async () => {
    open('skills');
    // No history yet: the built-in skills and the installed ones, alphabetical, five of them.
    expect(rows()).toEqual(['commit', 'explain', 'fix', 'fleet-setup', 'nyaa']);
    await act(async () => { q('[data-picker-item="fix"]')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['fix'] });
    session = { ...session, approachSkills: ['fix'] };
    render();
    await act(async () => { q('[data-picker-item="nyaa"]')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['fix', 'nyaa'] });
  });

  it('shows the added skills first, removes one with its X, and still lets a deleted skill be removed', async () => {
    session = { ...session, approachSkills: ['review', 'long-gone'] };
    open('skills');
    expect(rows()).toEqual(['review', 'long-gone', 'commit', 'explain', 'fix', 'fleet-setup', 'nyaa']);
    expect(q('[data-picker-section="added"]')!.textContent).toContain('No longer saved');
    await act(async () => { q('[data-picker-remove="review"]')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['long-gone'] });
    // The X is a remove, not an add-then-remove through the row.
    expect(setSessionOptions).toHaveBeenCalledTimes(1);
  });

  it('searches by name and description, and Enter adds the first match', async () => {
    open('skills');
    const search = q('[data-searchable-picker="skill"] [data-picker-search]') as HTMLInputElement;
    type(search, 'cats');
    expect(rows()).toEqual(['nyaa']);
    type(search, 'zzz');
    expect(rows()).toEqual([]);
    expect(document.body.textContent).toContain('Nothing matches.');
    type(search, 'TIDY');
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['tidy'] });
  });

  it('jumps to the Skills page', () => {
    open('skills');
    act(() => { q('[data-searchable-picker="skill"] [data-picker-manage]')!.click(); });
    expect(store.openSkillsPage).toHaveBeenCalledWith('library');
    // The flyout closes behind the jump.
    expect(q('[data-searchable-picker="skill"]')).toBeNull();
  });

  it('offers the built-in skills, and does not call a picked one "No longer saved"', () => {
    store.installedSkillDefs = [];
    session = { ...session, approachSkills: ['plan', 'security-review'] };
    open('skills');
    expect(rows().slice(0, 2)).toEqual(['plan', 'security-review']);
    expect(rows()).toContain('commit');
    expect(document.body.textContent).not.toContain('No longer saved');
    expect(q('[data-picker-remove="plan"]')).not.toBeNull();
    // A built-in nothing has installed can be found by searching.
    type(q('[data-searchable-picker="skill"] [data-picker-search]') as HTMLInputElement, 'simplif');
    expect(rows()).toContain('simplify');
  });

  it('two quick picks before the first write returns both land', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    setSessionOptions.mockImplementationOnce(async (_id, patch) => { await gate; return { ...session, ...patch }; });
    const actions = modePanelActions({ session, isCloudModel: false, onChange, onSandboxSetup: () => {} });
    const first = actions.setApproachSkill('plan', true);
    const second = actions.setApproachSkill('review', true);
    release();
    await Promise.all([first, second]);
    expect(setSessionOptions.mock.calls.map((c) => c[1])).toEqual([{ approachSkills: ['plan'] }, { approachSkills: ['plan', 'review'] }]);
    // The same for saved prompts, and a later pick starts from the chat again.
    const more = modePanelActions({ session, isCloudModel: false, onChange, onSandboxSetup: () => {} });
    await Promise.all([more.setSavedPrompt('p1', true), more.setSavedPrompt('p2', true)]);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: ['p1', 'p2'] });
    await more.setApproachSkill('fix', true);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['fix'] });
  });

  it('has no work-mode UI at all, even for a chat that still carries one', () => {
    session = { ...session, workMode: 'better-review' } as unknown as Session;
    open('skills');
    expect(q('[role="radiogroup"][aria-label="Work mode"]')).toBeNull();
    expect(q('[data-work-mode], [data-work-mode-note], [data-work-mode-clear]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/work mode/i);
  });

  it('has no "Your skills" or "Add" heading, and its description is plain text without a box', () => {
    session = { ...session, approachSkills: ['review'] };
    open('skills');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('Your skills');
    expect([...document.querySelectorAll('.chat-picker-label')].map((l) => l.textContent)).toEqual(['Added']);
    expect(text).not.toContain('Add more');
    const note = q('[data-searchable-picker="skill"] .pill-picker-note')!;
    expect(note.textContent).toContain('system prompt, so every message has them');
  });
});

describe('Approach: the five most used skills', () => {
  const many = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf'];
  const chat = (names: string[][]) => ({ messages: names.map((n) => ({ id: 'm', role: 'user', content: 'x', createdAt: 1, skill: { input: '', names: n } })) });
  beforeEach(() => {
    store.installedSkillDefs = many.map((n) => skill(n));
    (store as Record<string, unknown>).sessions = [{ id: 's1', updatedAt: 1 }, { id: 's2', updatedAt: 1 }, { id: 'inc', updatedAt: 1, incognito: true }];
  });
  const withHistory = () => {
    (window.nekko as unknown as Record<string, unknown>).finderChatText = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, id === 's1'
      ? { ...chat([['golf'], ['golf', 'echo'], ['foxtrot']]), approachSkills: ['echo'] }
      : chat([['golf'], ['delta']])])));
  };

  it('lists the five most used when the search is empty, most used first', async () => {
    withHistory();
    workspace();
    await act(async () => { q('[data-mode-fly="skills"]')!.click(); });
    // golf 3, echo 2 (one use, one chat that always runs it), then one use each, alphabetical.
    expect(rows()).toEqual(['golf', 'echo', 'delta', 'foxtrot', 'alpha']);
    // The two skills left over and every built-in one wait behind the search.
    expect(q('[data-picker-more]')!.textContent).toBe(`Search to find ${2 + SKILLS.filter((k) => k.kind !== 'goal').length} more.`);
    // The history of an incognito chat is never read.
    expect((window.nekko as unknown as { finderChatText: ReturnType<typeof vi.fn> }).finderChatText.mock.calls.flat(2)).not.toContain('inc');
  });

  it('searches every skill, not only the quick list', async () => {
    withHistory();
    workspace();
    await act(async () => { q('[data-mode-fly="skills"]')!.click(); });
    type(q('[data-searchable-picker="skill"] [data-picker-search]') as HTMLInputElement, 'char');
    expect(rows()).toEqual(['charlie']);
  });

  it('keeps picked skills listed with their X and gives their place to the next most used', async () => {
    withHistory();
    session = { ...session, approachSkills: ['golf'] };
    workspace();
    await act(async () => { q('[data-mode-fly="skills"]')!.click(); });
    expect(rows()).toEqual(['golf', 'echo', 'delta', 'foxtrot', 'alpha', 'bravo']);
    expect(q('[data-picker-remove="golf"]')).not.toBeNull();
  });

  it('falls back to alphabetical when nothing has been used', async () => {
    (window.nekko as unknown as Record<string, unknown>).finderChatText = vi.fn(async () => ({}));
    workspace();
    await act(async () => { q('[data-mode-fly="skills"]')!.click(); });
    expect(rows()).toEqual(['alpha', 'bravo', 'charlie', 'commit', 'delta']);
  });

  it('falls back to alphabetical when the host cannot answer', async () => {
    (window.nekko as unknown as Record<string, unknown>).finderChatText = vi.fn(async () => { throw new Error('no channel'); });
    workspace();
    await act(async () => { q('[data-mode-fly="skills"]')!.click(); });
    expect(rows()).toEqual(['alpha', 'bravo', 'charlie', 'commit', 'delta']);
  });

  it('does not limit the Saved prompt list: prompts have no usage to rank by', () => {
    store.settings = { ...store.settings, prompts: Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `Prompt ${i}`, body: 'b' })) };
    open('prompts');
    expect(rows().length).toBe(7);
    expect(q('[data-picker-more]')).toBeNull();
    expect(document.body.textContent).not.toContain('Add more');
  });
});

describe('Approach: Saved prompt picker', () => {
  it('replaces the free-text System prompt row with a Saved prompt row', () => {
    workspace();
    const panel = document.body.textContent ?? '';
    expect(panel).toContain('Saved prompt');
    expect(panel).not.toContain('System prompt');
    expect(q('[data-mode-fly="prompts"]')!.textContent).toContain('None');
    expect(q('textarea')).toBeNull();
  });

  it('lists the saved prompts, adds, searches by body, removes and counts them', async () => {
    open('prompts');
    expect(rows()).toEqual(['p1', 'p2']);
    await act(async () => { q('[data-picker-item="p2"]')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: ['p2'] });
    session = { ...session, savedPromptIds: ['p2'] };
    render();
    expect(q('[data-mode-fly="prompts"]')!.textContent).toContain('1 added');
    const search = q('[data-searchable-picker="prompt"] [data-picker-search]') as HTMLInputElement;
    type(search, 'two sentences');
    expect(rows()).toEqual(['p1']);
    type(search, '');
    await act(async () => { q('[data-picker-remove="p2"]')!.click(); });
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: [] });
  });

  it('jumps to the saved prompts page', () => {
    open('prompts');
    act(() => { q('[data-searchable-picker="prompt"] [data-picker-manage]')!.click(); });
    expect(store.openSkillsPage).toHaveBeenCalledWith('prompts');
  });

  it('says so when no prompts are saved', () => {
    store.settings = { ...store.settings, prompts: undefined };
    open('prompts');
    expect(document.body.textContent).toContain('No saved prompts yet.');
  });
});

describe('the writes behind the pickers', () => {
  it('adds each skill and prompt once, and takes them off by name or id', async () => {
    session = { ...session, approachSkills: ['a', 'b'], savedPromptIds: ['p1'] };
    const actions = modePanelActions({ session, isCloudModel: false, onChange, onSandboxSetup: () => {} });
    await actions.setApproachSkill('a', true);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['b', 'a'] });
    await actions.setApproachSkill('b', false);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { approachSkills: ['a'] });
    await actions.setSavedPrompt('p1', true);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: ['p1'] });
    await actions.setSavedPrompt('p1', false);
    expect(setSessionOptions).toHaveBeenLastCalledWith('chat', { savedPromptIds: [] });
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('filters picker items case-insensitively over name and description', () => {
    const items = [{ id: '1', name: 'Alpha', description: 'first' }, { id: '2', name: 'beta', description: 'ALPHA twin' }];
    expect(filterPickerItems(items, ' alpha ').map((i) => i.id)).toEqual(['1', '2']);
    expect(filterPickerItems(items, '').length).toBe(2);
  });
});
