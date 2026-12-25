import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@nekko-agent/shared';
import { STARTER_MODES } from '@nekko-agent/shared';
import { OrchestrationGuide } from './OrchestrationGuide.js';
import { CODE_MODE_DOCS, CodeModeRow, ModePanel, chatModeState, modeButtonLabel, modePanelActions, summaryPartIcon, toolApproachLock } from './ModePanel.js';
import { chatEngine, dropCodeModeOnClaudeAgent } from './codeModeLock.js';

const store = vi.hoisted(() => ({
  providers: undefined as undefined | { id: string; kind: string; name: string }[],
  providersLoaded: true,
  settings: { defaultChatMode: 'guardrails', gitManagement: { mode: 'worktree' }, effort: 'normal', workspaces: [{ id: 'w1', name: 'agent-nekko', path: '/code/agent-nekko', addedAt: 1 }], mcpServers: [] } as Record<string, any>,
  sessions: [] as { id: string }[],
  computers: [] as { id: string; name: string; state: string; change: boolean }[],
  computerCatalogs: {} as Record<string, unknown>,
  refreshSettings: vi.fn(async () => {}),
  pushToast: vi.fn(),
}));
vi.mock('../store.js', () => ({ viewEnabled: () => false, useStore: Object.assign((select: (s: typeof store) => unknown) => select(store), { getState: () => store, setState: vi.fn() }) }));
const yolo = vi.hoisted(() => ({ allow: vi.fn(async (_current: string | undefined, _next: string) => true) }));
vi.mock('./YoloWarning.js', () => ({ allowModeChange: yolo.allow }));
vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: (node: unknown) => node }));

const base = { id: 'chat', messages: [], executionMode: 'worktree', gitIsolation: true, workspaceId: 'w1' } as unknown as Session;
const starter = (id: string) => STARTER_MODES.find((m) => m.id === id)!;
let session: Session;
const deps = (over: Partial<Parameters<typeof modePanelActions>[0]> = {}) => ({ session, isCloudModel: false, onChange: vi.fn(), onSandboxSetup: vi.fn(), ...over });

beforeEach(() => {
  session = { ...base };
  store.settings = { ...store.settings, savedModes: undefined, defaultSavedModeId: undefined };
  vi.stubGlobal('window', { innerWidth: 1400, innerHeight: 900, nekko: {
    setSessionOptions: vi.fn(async (_id: string, patch: Partial<Session>) => ({ ...session, ...patch })),
    updateSettings: vi.fn(async () => ({})), listTools: vi.fn(async () => []), openPath: vi.fn(),
  }, dispatchEvent: vi.fn() });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('Mode panel markup', () => {
  const html = () => renderToStaticMarkup(<ModePanel {...deps()} />);
  it('keeps the Folders row for a chat on another computer (#5897)', () => {
    session = { ...base, id: '@desk:chat' } as unknown as Session;
    expect(html()).toContain('data-mode-folders');
  });
  it('offers a connected computer under Run on until the chat has started', () => {
    store.computers = [{ id: 'desk', name: 'Desktop', state: 'online', change: true }];
    try {
      expect(html()).toContain('data-run-on-choice="desk"');
      session = { ...base, messages: [{ id: 'm1' }] } as unknown as Session;
      expect(html()).not.toContain('data-run-on-choice="desk"');
      // A chat already on that computer shows it chosen, and Sandbox is not offered there.
      session = { ...base, id: '@desk:chat' } as unknown as Session;
      const out = html();
      expect(out).toMatch(/aria-checked="true"[^>]*data-run-on-choice="desk"/);
      expect(out).not.toContain('data-execution="sandbox"');
    } finally { store.computers = []; }
  });
  it('shows the rail, environment, privacy and approach settings without duplicate model controls', () => {
    const out = html();
    for (const name of STARTER_MODES.map((m) => m.name)) expect(out).toContain(name);
    for (const text of ['Environment', 'Privacy', 'Approach', 'Run on', 'Use worktrees', 'Incognito', 'Read other chats', 'Internet access', 'Approvals', 'Tools', 'MCP servers', 'Connectors', 'Skills', 'Saved prompt', 'Memory', 'Run with every chat']) expect(out).toContain(text);
    expect(out).toContain('git-scm.com/docs/git-worktree');
    // Project rules are gone from the panel (saved modes still carry them).
    expect(out).not.toContain('Project rules');
    expect(out).not.toContain('data-guidance');
    // Environment holds the folders, memory, and what runs with every chat; Approach keeps orchestration and code mode.
    const col = (name: string) => out.match(new RegExp(`aria-label="${name}">([\\s\\S]*?)</section>`))![1];
    const env = col('Environment');
    for (const text of ['data-mode-folders', 'agent-nekko', 'data-memory="all"', 'Run with every chat', 'data-mode-fly="skills"', 'data-mode-fly="prompts"']) expect(env).toContain(text);
    expect(env.indexOf('Run with every chat')).toBeLessThan(env.indexOf('data-mode-fly="skills"'));
    expect(col('Privacy')).toContain('data-read-other-chats');
    for (const text of ['data-memory', 'data-mode-fly="skills"', 'data-mode-fly="prompts"']) expect(col('Approach')).not.toContain(text);
    // Explanation copy still ships, now as HoverTip labels on the row's info trigger.
    expect(out).toContain('data-hover-tip="Your machine, with your shell, apps and credentials.');
    expect(out).toContain('data-hover-tip="This chat is not saved to your history.');
  });
  it('shows every setting in Advanced (the default) and four choices in order in Simple', () => {
    const advanced = html();
    expect(advanced).toMatch(/aria-checked="true"[^>]*data-mode-view-choice="detailed"[^>]*><span>Advanced</);
    store.settings = { ...store.settings, configPanelView: 'simple' };
    try {
      const out = html();
      expect(out).toMatch(/aria-checked="true"[^>]*data-mode-view-choice="simple"/);
      const at = ['Incognito', 'data-mode-folders', 'data-chat-mode="ask"', 'data-chat-mode="yolo"', 'data-execution="local"'].map((t) => out.indexOf(t));
      expect(at.every((n) => n > 0)).toBe(true);
      expect(at).toEqual([...at].sort((x, y) => x - y));
      for (const text of ['data-saved-mode', 'New configuration', 'Save configuration', 'Use worktrees', 'Memory', 'Internet access', 'MCP servers', 'Run with every chat']) expect(out).not.toContain(text);
    } finally { store.settings = { ...store.settings, configPanelView: undefined }; }
  });
  it('names the hidden settings that apply, and fixes approvals in a sandbox, in Simple', () => {
    store.settings = { ...store.settings, configPanelView: 'simple' };
    try {
      session = { ...base, executionMode: 'worktree', memory: 'off', approachSkills: ['review'] } as unknown as Session;
      const also = html().match(/data-mode-also[^>]*>(.*?)<b>/)![1];
      for (const text of ['worktrees', 'memory off', '1 skill']) expect(also).toContain(text);
      session = { ...base, executionMode: 'sandbox', mode: 'yolo' } as unknown as Session;
      const out = html();
      expect(out).toContain('A sandbox always asks');
      expect(out).toMatch(/aria-checked="true"[^>]*data-chat-mode="ask"/);
      expect(out).toMatch(/disabled=""[^>]*data-chat-mode="yolo"/);
    } finally { store.settings = { ...store.settings, configPanelView: undefined }; }
  });
  it('puts the switch first in the panel, in both views', () => {
    for (const configPanelView of ['simple', 'detailed']) {
      store.settings = { ...store.settings, configPanelView };
      try {
        expect(html()).toMatch(new RegExp(`data-mode-panel="true"[^>]*><div class="mode-view"[^>]*data-mode-view="${configPanelView}"`));
      } finally { store.settings = { ...store.settings, configPanelView: undefined }; }
    }
  });
  it('remembers the view as a setting', async () => {
    await modePanelActions(deps()).setPanelView('simple');
    expect(window.nekko.updateSettings).toHaveBeenCalledWith({ configPanelView: 'simple' });
  });
  it('lists every mode in one list, starters included, with no Built-in group', () => {
    const mine = { id: 'careful', name: 'Careful', icon: 'sparkle' as const, options: starter('cloud').options };
    store.settings = { ...store.settings, savedModes: [mine, ...STARTER_MODES] };
    const out = html();
    const at = (s: string) => out.indexOf(s);
    expect(out).not.toContain('data-mode-group');
    expect(out).not.toContain('Built-in');
    expect(out).toContain('>Configurations</p>');
    expect(at('data-saved-mode="careful"')).toBeLessThan(at('data-saved-mode="cloud"'));
  });
  it('scrolls the modes on their own and keeps New configuration outside the list', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, name: `Mode ${i}`, icon: 'sparkle' as const, options: starter('cloud').options }));
    store.settings = { ...store.settings, savedModes: [...STARTER_MODES, ...many] };
    const list = html().match(/<div class="mode-rail-list"[^>]*>([\s\S]*?)<\/div><button[^>]*>.*?New configuration/);
    expect(list).not.toBeNull();
    expect(list![1]).toContain('data-saved-mode="m29"');
    expect(list![1]).not.toContain('New configuration');
  });
  it('marks the matching saved mode and has no planned settings left', () => {
    session = { ...base, cloudOnly: true };
    const out = html();
    expect(out).toMatch(/aria-checked="true"[^>]*data-saved-mode="cloud"/);
    expect(out).not.toContain("data-model-scope");
    expect(out).not.toContain('Coming soon');
    expect(out).toMatch(/aria-checked="true"[^>]*data-memory="all"/);
    expect(out).toMatch(/data-chat-mode="guardrails"|aria-checked="true"[^>]*data-chat-mode="guardrails"/);
  });
  it('reads other chats unless switched off, and incognito turns it off without changing the choice', async () => {
    const row = () => html().match(/<div class="mode-row[^"]*" data-read-other-chats[^>]*>[\s\S]*?role="switch"[^>]*>/)![0];
    expect(row()).toContain('aria-checked="true"');
    expect(row()).not.toContain('is-disabled');
    session = { ...base, readOtherChats: false };
    expect(row()).toContain('aria-checked="false"');
    // Incognito shows it off and locked, and says the choice comes back.
    session = { ...base, incognito: true };
    expect(row()).toContain('is-disabled');
    expect(row()).toContain('aria-checked="false"');
    expect(row()).toContain('comes back when incognito is off');
    // Turning incognito on writes only incognito: the chat's own choice is left as it was.
    session = { ...base };
    const d = deps();
    await modePanelActions(d).toggle('incognito');
    expect(window.nekko.setSessionOptions).toHaveBeenCalledExactlyOnceWith('chat', { incognito: true });
    await modePanelActions(deps()).setReadOtherChats(false);
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { readOtherChats: false });
  });
  it('counts MCP servers and connectors this chat sees', () => {
    store.settings = { ...store.settings, mcpServers: [{ id: 'web', name: 'web', enabled: true }, { id: 'files', name: 'files', enabled: true }, { id: 'off', name: 'off', enabled: false }], connectors: [{ kind: 'github', connected: true }, { kind: 'slack', connected: true }, { kind: 'linear', connected: false }] };
    session = { ...base, disabledMcpServers: ['web'], disabledConnectors: ['slack'] };
    const out = html();
    expect(out).toContain('1 of 3 on');
    expect(out).toContain('1 of 2 on');
    store.settings = { ...store.settings, mcpServers: [], connectors: [] };
  });
  it('offers code mode as its own switch under Approach, marked new, with a link to what it is', () => {
    const out = renderToStaticMarkup(<CodeModeRow on={false} onToggle={() => {}} />);
    expect(out).toContain('role="switch" aria-checked="false" aria-label="Code mode"');
    expect(out).toContain('Code mode<span class="mode-badge is-accent">New</span>');
    expect(out).toContain(`href="${CODE_MODE_DOCS}"`);
    expect(out).not.toContain('disabled');
    expect(out).not.toContain('data-tool-approach-lock');
    // The switch sits in the Approach column, after Orchestration mode, not in the Tools flyout.
    const panel = html();
    const approach = panel.slice(panel.indexOf('aria-label="Approach"'));
    expect(approach.indexOf('aria-label="Orchestration mode"')).toBeLessThan(approach.indexOf('data-code-mode-row'));
    expect(panel).not.toContain('data-tool-approaches');
    const sandboxed = renderToStaticMarkup(<CodeModeRow on locked="sandbox" onToggle={() => {}} />);
    expect(sandboxed).toContain('aria-checked="false" aria-label="Code mode" class="quiet-switch mt-px" disabled');
    expect(sandboxed).toContain('Sandbox chats always use the tool list.');
  });
  it('turns code mode on and off through the chat\'s tool approach', () => {
    const toggles: boolean[] = [];
    const row = (on: boolean) => (CodeModeRow({ on, onToggle: (v) => toggles.push(v) }) as React.ReactElement<{ children: React.ReactElement[] }>);
    const click = (on: boolean) => (row(on).props.children.at(-1) as React.ReactElement<{ onClick: () => void }>).props.onClick();
    click(false); click(true);
    expect(toggles).toEqual([true, false]);
  });
  it('shows the switch on when the chat is in code mode, and keeps it off the Tools row', () => {
    session = { ...base, toolApproach: 'code' } as Session;
    expect(html()).toContain('role="switch" aria-checked="true" aria-label="Code mode"');
    expect(html()).not.toContain('on · code mode');
    session = { ...base, toolApproach: 'code', executionMode: 'sandbox' } as Session;
    expect(html()).toContain('role="switch" aria-checked="false" aria-label="Code mode"');
  });
  it('never shows code mode as on for a Claude Agent chat, which the engine runs with a tool list', () => {
    store.providers = [{ id: 'cc', kind: 'claude-code', name: 'Claude' }];
    session = { ...base, toolApproach: 'code', providerId: 'cc' } as Session;
    expect(html()).toContain('role="switch" aria-checked="false" aria-label="Code mode"');
    store.providers = undefined;
  });
  it('lists the same three routes in the chooser and info guide', () => {
    const panel = html();
    const guide = renderToStaticMarkup(<OrchestrationGuide />);
    const order = ['solo', 'swarm', 'balanced'];
    expect([...panel.matchAll(/data-orchestration="([a-z]+)"/g)].map(m => m[1])).toEqual(order);
    expect([...guide.matchAll(/data-flow="([a-z]+)"/g)].map(m => m[1])).toEqual(order);
    for (const label of ['No subagents', 'Swarm only', 'Optimized (recommended)']) {
      expect(panel).toContain(label);
      expect(guide).toContain(label);
    }
    expect(guide).toContain('every task');
    expect(guide).toContain('quick tasks');
  });
  it('shows one choice for native chats and explains externally managed subagents', () => {
    expect(html()).toMatch(/aria-checked="true"[^>]*data-orchestration="balanced"/);
    session = { ...base, orchestrationMode: 'swarm' };
    expect(html()).toMatch(/aria-checked="true"[^>]*data-orchestration="swarm"/);
    store.providers = [{ id: 'cc', kind: 'claude-code', name: 'Claude' }];
    session.providerId = 'cc';
    expect(html()).toContain('Claude Code manages its own subagents.');
    expect(html()).not.toContain('data-orchestration=');
    store.providers = undefined;
  });
  it('leaves model and effort controls to the composer', () => {
    session = { ...base, effort: 'low' } as Session;
    const out = html();
    expect(out).not.toContain('Nekko router');
    expect(out).not.toContain('Models run');
    expect(out).not.toContain('Model router');
    expect(out).not.toContain('data-effort=');
    expect(out).not.toContain('What effort does');
  });
  it('makes Update the primary button and Save mode the secondary once the chat was edited', async () => {
    session = { ...base, mode: 'ask', disabledTools: ['bash'] };
    const saved = await modePanelActions(deps()).saveMode('Careful', false);
    store.settings = { ...store.settings, savedModes: [...STARTER_MODES, saved] };
    // The chat it was saved from is now in it.
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { savedModeId: 'careful' });
    session = { ...session, savedModeId: saved.id, incognito: true };
    const out = html();
    // The chat's own changes are the point: updating Careful is primary and sits last, on the right.
    expect(out).toContain('class="mode-btn is-primary">Update “Careful”</button>');
    // Saving the chat's settings again is the secondary one.
    // Update sits last in the header, on the right, after the save-new button.
    expect(out).not.toContain('class="mode-btn is-primary">Save configuration</button>');
    expect(out.indexOf('Save configuration</button>')).toBeLessThan(out.indexOf('Update '));
  });
  it('keeps Save mode primary while no mode is edited', () => {
    const out = html();
    // Not a saved mode: Save mode is the primary action.
    expect(out).toContain('Not saved');
    expect(out).toContain('class="mode-btn"');
    expect(out).not.toContain('class="mode-btn is-primary">Save configuration</button>');
  });
  it('locks internet on for a cloud model and approvals in a sandbox', () => {
    expect(renderToStaticMarkup(<ModePanel {...deps({ isCloudModel: true })} />)).toMatch(/aria-checked="true" aria-label="Internet access" class="quiet-switch mt-px" disabled/);
    session = { ...base, executionMode: 'sandbox' };
    expect(renderToStaticMarkup(<ModePanel {...deps()} />)).toContain('Sandbox always asks.');
  });
});

describe('Code mode on a Claude Agent chat', () => {
  const claude = [{ id: 'cc', kind: 'claude-code', name: 'Claude' }, { id: 'oa', kind: 'openai', name: 'OpenAI' }];
  const panel = (props: Record<string, unknown> = {}) => renderToStaticMarkup(<ModePanel {...deps()} {...props} />);
  afterEach(() => { store.providers = undefined; store.providersLoaded = true; });

  it('never shows code mode as on when the chat has no provider of its own and falls back to Claude Code', () => {
    store.providers = claude;
    session = { ...base, toolApproach: 'code' } as Session;
    // The chat window resolves the provider (saved default or first connected) and passes it down.
    const on = 'role="switch" aria-checked="true" aria-label="Code mode"';
    expect(panel()).toContain(on);
    expect(panel({ providerId: 'cc' })).not.toContain(on);
    expect(panel({ providerId: 'oa' })).toContain(on);
  });
  it('disables the switch on Claude Code with one line saying why', () => {
    expect(toolApproachLock(false, 'claude-agent')).toBe('claude-agent');
    expect(toolApproachLock(true, 'claude-agent')).toBe('sandbox');
    expect(toolApproachLock(false, 'other')).toBeNull();
    const out = renderToStaticMarkup(<CodeModeRow on locked="claude-agent" onToggle={() => {}} />);
    expect(out).toContain('<span class="mode-s" data-tool-approach-lock="claude-agent">Claude Code doesn&#x27;t allow this. It has its own, internal approach.</span>');
    expect(out).toContain('aria-checked="false" aria-label="Code mode" class="quiet-switch mt-px" disabled');
    expect(out.match(/class="mode-s"/g)).toHaveLength(1);
    store.providers = claude;
    session = { ...base, toolApproach: 'code' } as Session;
    expect(panel({ providerId: 'cc' })).toContain('data-tool-approach-lock="claude-agent"');
  });
  it('disables the switch on an agent app too', () => {
    expect(chatEngine([{ id: 'oc', kind: 'acp-agent' }], true, 'oc')).toBe('agent-app');
    expect(toolApproachLock(false, 'agent-app')).toBe('agent-app');
    expect(toolApproachLock(true, 'agent-app')).toBe('sandbox');
    const out = renderToStaticMarkup(<CodeModeRow on={false} locked="agent-app" onToggle={() => {}} />);
    expect(out).toContain('Agent apps don&#x27;t allow this.');
    expect(out).toContain('class="quiet-switch mt-px" disabled');
  });
  it('holds the picker until the provider list can say what runs the chat', () => {
    expect(chatEngine([], false, 'cc')).toBe('unknown');
    expect(toolApproachLock(false, 'unknown')).toBe('unknown');
    expect(chatEngine([], true, 'gone')).toBe('other');
    expect(chatEngine([], false, null)).toBe('other');
    expect(chatEngine(claude as never, true, 'cc')).toBe('claude-agent');
    store.providers = [];
    store.providersLoaded = false;
    session = { ...base, toolApproach: 'code' } as Session;
    const out = panel({ providerId: 'cc' });
    expect(out).toContain('role="switch" aria-checked="false" aria-label="Code mode" class="quiet-switch mt-px" disabled');
    expect(out).toContain('data-tool-approach-lock="unknown"');
  });
  const localProviders = [
    { id: 'engine', kind: 'llamacpp', name: 'Local Model Server' },
    { id: 'fleet', kind: 'openai-compat', name: 'Remote Model Server', computerId: 'fixture-computer' },
    { id: 'proxy', kind: 'openai-compat', name: 'Proxy', baseUrl: 'http://127.0.0.1:1/v1' },
    { id: 'hosted', kind: 'openai', name: 'Hosted' },
  ];
  const codeMode = (on: boolean) => `role="switch" aria-checked="${on}" aria-label="Code mode" class="quiet-switch mt-px"`;

  it.each([
    ['engine', 'qwen3-8b', false],
    ['engine', 'llama-2-13b', false],
    ['engine', 'qwen3-14b', true],
    ['engine', 'chat/gemma/Gemma-4-E4B-it-Q4_K_M.gguf', false],
    ['fleet', 'gemma4:e2b', false],
    ['engine', 'gemma-4', true],
    ['engine', 'gemma-4-26b-a4b', true],
    ['engine', 'qwen3.6-35b-a3b', true],
    ['engine', 'model-35b_a3b', true],
    ['engine', 'model-12b-a3b', false],
    ['engine', 'unknown', true],
    ['engine', '__auto__', true],
    ['engine', undefined, true],
    ['proxy', 'qwen3-8b', true],
    ['hosted', 'qwen3-8b', true],
  ] as const)('uses the selected %s model %s for the unset default (Code mode on: %s)', (providerId, modelId, on) => {
    store.providers = localProviders;
    expect(panel({ providerId, modelId })).toContain(`${codeMode(on)}></button>`);
  });

  it('uses the resolved pick instead of a stale session model and does not guess in Fusion', () => {
    store.providers = localProviders;
    session = { ...base, providerId: 'engine', modelId: 'gemma4:e2b' };
    expect(panel()).toContain(codeMode(false));
    expect(panel({ providerId: 'engine', modelId: 'qwen3.6-35b-a3b' })).toContain(codeMode(true));
    expect(panel({ providerId: 'engine', modelId: null })).toContain(codeMode(true));
    expect(panel({ providerId: 'engine', modelId: '__auto__' })).toContain(codeMode(true));
    session.autoModel = true;
    expect(panel()).toContain(codeMode(true));
  });

  it('uses explicit choices in both directions and leaves the small-model switch enabled', async () => {
    store.providers = localProviders;
    const pick = { providerId: 'engine', modelId: 'gemma4:e2b' };
    const mode = { ...starter('local'), id: 'custom-code', options: { ...starter('local').options, toolApproach: 'code' as const } };
    expect(panel(pick)).toContain(`${codeMode(false)}></button>`);
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
    await modePanelActions(deps({ onChange: next => { session = next!; } })).applyMode(mode);
    expect(panel(pick)).toContain(`${codeMode(true)}></button>`);
    await modePanelActions(deps({ onChange: next => { session = next!; } })).setToolApproach('list');
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { toolApproach: 'list' });
    expect(panel({ ...pick, modelId: 'qwen3-14b' })).toContain(`${codeMode(false)}></button>`);
    session.executionMode = 'sandbox';
    session.toolApproach = 'code';
    expect(panel(pick)).toContain(`${codeMode(false)} disabled`);
  });
  it('puts a chat that is on Claude Code back to the tool list on the chat alone', async () => {
    const api = { setSessionOptions: vi.fn(async (_id: string, patch: object) => ({ ...base, ...patch }) as Session) };
    await expect(dropCodeModeOnClaudeAgent(api, { id: 'chat', toolApproach: 'code' })).resolves.toMatchObject({ toolApproach: 'list' });
    expect(api.setSessionOptions).toHaveBeenCalledExactlyOnceWith('chat', { toolApproach: 'list' }, { chatOnly: true });
    expect(await dropCodeModeOnClaudeAgent(api, { id: 'chat', toolApproach: 'list' })).toBeNull();
    expect(await dropCodeModeOnClaudeAgent(api, { id: 'chat' })).toBeNull();
    expect(api.setSessionOptions).toHaveBeenCalledOnce();
  });
  it('applies the Local only starter without changing an explicit tool approach', async () => {
    session = { ...base, toolApproach: 'list' };
    const d = deps();
    await modePanelActions(d).applyMode(starter('local'));
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', expect.objectContaining({ offline: true }));
    expect(vi.mocked(window.nekko.setSessionOptions).mock.lastCall![1]).not.toHaveProperty('toolApproach');
    expect(d.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ offline: true, toolApproach: 'list' }));
  });
  it('leaves toolApproach out when a saved mode is applied to it, and out of the modes it saves', async () => {
    const savedWithCode = { ...starter('local'), id: 'mine', name: 'Mine', options: { ...starter('local').options, toolApproach: 'code' as const } };
    const d = deps({ claudeAgent: true } as never);
    await modePanelActions(d).applyMode(savedWithCode);
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', expect.not.objectContaining({ toolApproach: expect.anything() }));
    await modePanelActions(deps()).applyMode(savedWithCode);
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', expect.objectContaining({ toolApproach: 'code' }));
    session = { ...base, toolApproach: 'list' };
    store.settings = { ...store.settings, savedModes: [...STARTER_MODES, savedWithCode] };
    await modePanelActions(deps({ session, claudeAgent: true } as never)).updateMode('mine');
    expect(vi.mocked(window.nekko.updateSettings).mock.lastCall![0].savedModes!.at(-1)!.options.toolApproach).toBe('code');
    const saved = await modePanelActions(deps({ session, claudeAgent: true } as never)).saveMode('New', false);
    expect(saved.options.toolApproach).toBeUndefined();
  });
  it('still recognises a saved mode that pairs code mode with this chat', () => {
    session = { ...base, offline: true, toolApproach: 'list' };
    const explicit = { ...starter('local'), id: 'explicit-code', options: { ...starter('local').options, toolApproach: 'code' as const } };
    const settings = { ...store.settings, savedModes: [explicit] };
    expect(chatModeState(session, settings).active).toBeUndefined();
    expect(chatModeState(session, settings, { claudeAgent: true }).active).toBe(explicit);
  });
});

describe('Mode panel writes', () => {
  it('chooses the later of overlapping presets, then offers to update that preset', async () => {
    session = { ...base, id: 'ties' };
    const common = { ...starter('cloud').options, models: undefined };
    const first = { ...starter('cloud'), options: common };
    const last = { ...first, id: 'last', options: { ...common, orchestrationMode: 'swarm' as const } };
    store.settings.savedModes = [first, last];
    await modePanelActions(deps({ onChange: next => { session = next!; } })).applyMode(last);
    expect(session.orchestrationMode).toBe('swarm');
    expect(chatModeState(session, store.settings).active).toBe(last);
    session.orchestrationMode = 'solo';
    expect(chatModeState(session, store.settings).edited).toBe(last);
    const saved = await modePanelActions(deps()).saveMode('Private work', false);
    expect(saved.options.orchestrationMode).toBe('solo');
  });
  it('writes the strategy for this chat without changing tool style or app defaults', async () => {
    session.toolApproach = 'code';
    const d = deps();
    for (const orchestrationMode of ['solo', 'balanced', 'swarm'] as const) {
      await modePanelActions(d).setOrchestrationMode(orchestrationMode);
      expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { orchestrationMode });
      expect(d.onChange).toHaveBeenLastCalledWith(expect.objectContaining({ toolApproach: 'code', orchestrationMode }));
    }
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
  });
  it('saves approvals as the default only after the chat took them', async () => {
    const d = deps();
    await modePanelActions(d).setApprovals('ask');
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { mode: 'ask' });
    expect(window.nekko.updateSettings).toHaveBeenCalledExactlyOnceWith({ defaultChatMode: 'ask' });
    vi.mocked(window.nekko.updateSettings).mockClear();
    vi.mocked(window.nekko.setSessionOptions).mockResolvedValueOnce(null);
    await modePanelActions(d).setApprovals('yolo');
    vi.mocked(window.nekko.setSessionOptions).mockRejectedValueOnce(new Error('unavailable'));
    await modePanelActions(d).setApprovals('yolo');
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    expect(store.pushToast).toHaveBeenCalledWith('error', 'Error: unavailable');
  });
  it('asks before switching to YOLO, and changes nothing when the user keeps asking', async () => {
    const d = deps();
    yolo.allow.mockResolvedValueOnce(false);
    await modePanelActions(d).setApprovals('yolo');
    expect(yolo.allow).toHaveBeenCalledWith('guardrails', 'yolo');
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    yolo.allow.mockResolvedValueOnce(false);
    await modePanelActions(d).applyMode({ ...starter('fusion'), options: { ...starter('fusion').options, mode: 'yolo' } });
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
  });
  it('keeps execution default persistence and sends Sandbox through its setup', async () => {
    const d = deps();
    await modePanelActions(d).setExecution('unified');
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { executionMode: 'unified', gitIsolation: false });
    expect(window.nekko.updateSettings).toHaveBeenCalledWith({ defaultExecutionMode: 'unified', gitManagement: { mode: 'shared' } });
    await modePanelActions(d).setExecution('sandbox');
    expect(d.onSandboxSetup).toHaveBeenCalledOnce();
  });
  it('sets code mode on this chat only', async () => {
    const d = deps();
    await modePanelActions(d).setToolApproach('code');
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { toolApproach: 'code' });
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    expect(d.onChange).toHaveBeenCalledWith(expect.objectContaining({ toolApproach: 'code' }));
  });
  it('writes no work mode: they are retired, and a saved mode carries skills instead', async () => {
    const d = deps();
    await modePanelActions(d).applyMode({ ...starter('fusion'), options: { ...starter('fusion').options, approachSkills: ['review', 'plan'] } });
    const patch = (window.nekko.setSessionOptions as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(patch).not.toHaveProperty('workMode');
    expect(patch.approachSkills).toEqual(['review', 'plan']);
    expect(modePanelActions(d)).not.toHaveProperty('setWorkMode');
  });
  it('remembers effort on this computer after the chat accepts it', async () => {
    await modePanelActions(deps()).setEffort('max');
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { effort: 'max' });
    await modePanelActions(deps()).setEffort(null);
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { effort: null });
    expect(window.nekko.updateSettings).toHaveBeenCalledWith({ effort: 'max' });
  });
  it('switches MCP servers and connectors for this chat only', async () => {
    session = { ...base, disabledMcpServers: ['web'], disabledConnectors: ['slack'] };
    await modePanelActions(deps()).setMcpServer('files', false);
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { disabledMcpServers: ['files', 'web'] });
    await modePanelActions(deps()).setMcpServer('web', true);
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { disabledMcpServers: [] });
    await modePanelActions(deps()).setConnector('github', false);
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith('chat', { disabledConnectors: ['github', 'slack'] });
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
  });
  it('pins where this chat\'s models run, and unpins on a second click', async () => {
    await modePanelActions(deps({ isCloudModel: true })).setModelScope('cloud');
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { cloudOnly: true, offline: false });
    await modePanelActions(deps()).setModelScope('local');
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { offline: true, cloudOnly: false });
    await modePanelActions(deps()).setModelScope('fusion');
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { offline: false, cloudOnly: false, autoModel: true, autoProviderSwitch: true });
    // Auto came on, so the open chat pane hears its model changed.
    expect(window.dispatchEvent).toHaveBeenCalledOnce();
    session = { ...base, autoModel: true, autoProviderSwitch: true };
    await modePanelActions(deps()).setModelScope(null);
    expect(window.nekko.setSessionOptions).toHaveBeenLastCalledWith('chat', { autoProviderSwitch: false });
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
  });
  it('explains instead of pinning a scope the chat\'s model cannot take', async () => {
    await modePanelActions(deps({ isCloudModel: true })).setModelScope('local');
    await modePanelActions(deps({ isCloudModel: false })).setModelScope('cloud');
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
    expect(store.pushToast).toHaveBeenCalledTimes(2);
    expect(store.pushToast).toHaveBeenCalledWith('info', expect.stringContaining('Pick a cloud model'));
  });
  it('never takes a cloud model offline', async () => {
    await modePanelActions(deps({ isCloudModel: true })).toggle('offline');
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
  });
});

describe('saved modes', () => {
  it('names a chat by the mode it was put in, not by another mode its settings match', async () => {
    const phils = { id: 'phils', name: "Phil's", icon: 'sparkle' as const, options: { ...starter('fusion').options, mode: 'yolo' as const, toolApproach: 'list' as const } };
    const everyday = { id: 'everyday', name: 'Everyday', icon: 'bolt' as const, options: { ...starter('fusion').options, mode: 'yolo' as const } };
    store.settings = { ...store.settings, savedModes: [phils, everyday] };
    session = { ...base, id: 'ident' };
    await modePanelActions(deps({ onChange: (next) => { session = next!; } })).applyMode(phils);
    expect(session.savedModeId).toBe('phils');
    expect(chatModeState(session, store.settings).active?.id).toBe('phils');
    // Code mode on: Everyday fits the chat now, but it is still Phil's, changed, with Update offered.
    session = { ...session, toolApproach: 'code' };
    expect(chatModeState(session, store.settings)).toMatchObject({ active: undefined, edited: { id: 'phils' } });
    expect(modeButtonLabel(session, store.settings).name).toBe("Phil's (edited)");
    // A chat from before modes were recorded still falls back to the mode it matches.
    expect(chatModeState({ ...session, savedModeId: undefined }, store.settings).active?.id).toBe('everyday');
  });
  it('applies every setting, effort included, in one per-chat write', async () => {
    const d = deps();
    await modePanelActions(d).applyMode({ ...starter('fusion'), options: { ...starter('fusion').options, mode: 'yolo', effort: 'high' } });
    expect(window.nekko.setSessionOptions).toHaveBeenCalledExactlyOnceWith('chat', { executionMode: 'worktree', gitIsolation: true, mode: 'yolo', offline: false, incognito: false, disabledTools: [], effort: 'high', cloudOnly: false, autoModel: true, autoProviderSwitch: true, savedModeId: 'fusion' });
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    expect(d.onChange).toHaveBeenCalledWith(expect.objectContaining({ mode: 'yolo' }));
    expect(window.dispatchEvent).toHaveBeenCalledOnce();
  });
  it('says what a starter could not set for the chat\'s model', async () => {
    await modePanelActions(deps({ isCloudModel: true })).applyMode(starter('local'));
    expect(vi.mocked(window.nekko.setSessionOptions).mock.calls[0][1]).not.toHaveProperty('offline');
    expect(store.pushToast).toHaveBeenCalledWith('info', expect.stringContaining('Pick a local model'));
    await modePanelActions(deps({ isCloudModel: false })).applyMode(starter('cloud'));
    expect(vi.mocked(window.nekko.setSessionOptions).mock.calls[1][1]).not.toHaveProperty('cloudOnly');
    expect(store.pushToast).toHaveBeenCalledWith('info', expect.stringContaining('Pick a cloud model'));
  });
  it('opens sandbox setup instead of moving a chat into a sandbox unasked', async () => {
    const d = deps();
    await modePanelActions(d).applyMode(starter('risky-business'));
    const patch = vi.mocked(window.nekko.setSessionOptions).mock.calls[0][1];
    expect(patch).not.toHaveProperty('executionMode');
    expect(d.onSandboxSetup).toHaveBeenCalledOnce();
  });
  it('saves, updates, stars and deletes modes in settings', async () => {
    session = { ...base, mode: 'ask', disabledTools: ['bash'] };
    const saved = await modePanelActions(deps()).saveMode('Careful', true);
    expect(window.nekko.updateSettings).toHaveBeenLastCalledWith({ savedModes: [saved, ...STARTER_MODES], defaultSavedModeId: 'careful' });
    expect(saved.options).toMatchObject({ mode: 'ask', disabledTools: ['bash'], executionMode: 'worktree' });
    store.settings = { ...store.settings, savedModes: [...STARTER_MODES, saved], defaultSavedModeId: 'careful' };
    // Now edited away from Careful: the panel offers Update and Revert.
    session = { ...session, savedModeId: 'careful', incognito: true };
    expect(chatModeState(session, store.settings)).toMatchObject({ active: undefined, edited: { id: 'careful' } });
    await modePanelActions(deps()).updateMode('careful');
    expect(vi.mocked(window.nekko.updateSettings).mock.lastCall![0].savedModes!.at(-1)!.options.incognito).toBe(true);
    await modePanelActions(deps()).toggleDefault('careful');
    expect(window.nekko.updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({ defaultSavedModeId: undefined }));
    await modePanelActions(deps()).deleteMode('careful');
    expect(window.nekko.updateSettings).toHaveBeenLastCalledWith({ savedModes: STARTER_MODES, defaultSavedModeId: undefined });
  });
  it('labels the Mode button with the saved mode, or Custom', () => {
    expect(modeButtonLabel({ ...session, cloudOnly: true }, store.settings)).toMatchObject({ name: 'Cloud only', summary: 'worktree · cloud models' });
    expect(modeButtonLabel({ ...session, cloudOnly: true, disabledTools: ['grep'] }, store.settings).name).toBe('Custom');
    expect(modeButtonLabel(session, store.settings)).toMatchObject({ name: 'Custom', summary: 'worktree' });
    // A Claude Agent chat never runs in code mode, so its label doesn't claim it.
    expect(modeButtonLabel({ ...session, toolApproach: 'code' }, store.settings).summary).toContain('code mode');
    expect(modeButtonLabel({ ...session, toolApproach: 'code' }, store.settings, { claudeAgent: true }).summary).not.toContain('code mode');
  });
  it('names the mode the chat was put in, not an older one that leaves most settings unset', () => {
    // A user's own list, kept from before the starters changed: Deep work pins only a few settings.
    const deepWork = { id: 'deep-work', name: 'Deep work', icon: 'dial' as const, options: { executionMode: 'worktree' as const, mode: 'yolo' as const, offline: false, incognito: false, disabledTools: [], effort: 'high' as const } };
    const everyday = { id: 'everyday', name: 'Everyday', icon: 'bolt' as const, options: { ...deepWork.options, approachSkills: [], disabledMcpServers: [], disabledConnectors: ['github'], memory: 'all' as const, guidance: 'rules' as const, toolApproach: 'code' as const } };
    const listMode = { id: 'phils-mode', name: 'phils mode', icon: 'sparkle' as const, options: { ...everyday.options, toolApproach: 'list' as const } };
    store.settings.savedModes = [everyday, deepWork, listMode];
    const inEveryday = { ...session, id: 'fresh', mode: 'yolo', effort: 'high', disabledConnectors: ['github'], toolApproach: 'code' } as Session;
    expect(modeButtonLabel(inEveryday, store.settings).name).toBe('Everyday');
    expect(modeButtonLabel({ ...inEveryday, toolApproach: 'list' }, store.settings).name).toBe('phils mode');
    // Claude Code runs its own tools, so code mode can't tell Everyday from a chat put in it there.
    expect(modeButtonLabel({ ...inEveryday, toolApproach: 'list' }, { ...store.settings, savedModes: [everyday, deepWork] }, { claudeAgent: true }).name).toBe('Everyday');
    expect(modeButtonLabel({ ...inEveryday, disabledConnectors: [] }, store.settings).name).toBe('Deep work');
  });
  it('stars a mode without rewriting a saved list that may hold modes synced in meanwhile', async () => {
    await modePanelActions(deps()).toggleDefault('fusion');
    expect(window.nekko.updateSettings).toHaveBeenLastCalledWith({ savedModes: STARTER_MODES, defaultSavedModeId: 'fusion' });
    store.settings.savedModes = [starter('cloud')];
    await modePanelActions(deps()).toggleDefault('cloud');
    expect(window.nekko.updateSettings).toHaveBeenLastCalledWith({ defaultSavedModeId: 'cloud' });
  });
  it('draws each chosen option as its Mode panel icon, and none for running locally', () => {
    const icons = modeButtonLabel({ ...session, mode: 'yolo', incognito: true }, store.settings).parts.map((p) => [p.key, !!summaryPartIcon(p)]);
    expect(icons).toEqual([['where', true], ['approvals', true], ['incognito', true]]);
    expect(summaryPartIcon({ key: 'where', value: 'local', label: 'local' })).toBeNull();
  });
});
