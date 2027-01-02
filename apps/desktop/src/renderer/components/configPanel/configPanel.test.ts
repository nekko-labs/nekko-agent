import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PluginMcpConnector, Session } from '@nekko-agent/shared';

vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null, setItem: () => {} } }); });
import { sideColumns, sideRoom } from '../ModePanel.js';
import { AppDetail, AppsPanel, appOn, chatApps } from './AppsPanel.js';
import { ToolDetail, ToolsPanel, asksFirst, groupTools, removedServers, toolState, toolsPatch, withoutRemoved } from './ToolsPanel.js';
import { foldFrames } from './foldMotion.js';
import { moved, pinnedPlaces, readPanelPrefs, withPins } from './panelPrefs.js';

afterEach(() => vi.unstubAllGlobals());
const session = (over: Partial<Session> = {}) => ({ id: 's', ...over }) as Session;
const tool = (name: string) => ({ name, description: '' });
const plugin = { serverId: 'x-charts', id: 'x:charts', name: 'Charts', pluginId: 'x', pluginName: 'Chart maker', local: true, where: 'charts' } as PluginMcpConnector;

describe('side panels', () => {
  it('fits as many as the window has room for, and none when narrow', () => {
    expect([390, 719, 720, 1000, 1440].map(sideRoom)).toEqual([0, 0, 1, 2, 3]);
  });
  const columns = (over: Partial<Parameters<typeof sideColumns>[0]>) => sideColumns({ open: null, sub: null, kept: [], room: 2, ...over });
  it('puts what is open beside what opened it', () => {
    expect(columns({})).toEqual([]);
    expect(columns({ open: 'access', sub: 'tools' })).toEqual([['access'], ['tools']]);
    // With room for one, the deepest wins.
    expect(columns({ open: 'access', sub: 'tools', room: 1 })).toEqual([['tools']]);
  });
  it('gives kept panels the columns left over, and stacks them when there are too few', () => {
    expect(columns({ kept: ['folders', 'workspace'] })).toEqual([['folders'], ['workspace']]);
    expect(columns({ kept: ['folders', 'workspace', 'access'] })).toEqual([['folders'], ['workspace', 'access']]);
    expect(columns({ kept: ['folders', 'workspace'], open: 'approach' })).toEqual([['folders', 'workspace'], ['approach']]);
    expect(columns({ kept: ['folders'], open: 'access', sub: 'apps' })).toEqual([['access'], ['apps']]);
  });
  it('never draws a panel twice', () => {
    expect(columns({ kept: ['access', 'folders'], open: 'access', sub: 'tools', room: 3 }).flat().sort()).toEqual(['access', 'folders', 'tools']);
  });
});

describe('the tools of a removed plugin', () => {
  afterEach(() => removedServers.clear());
  const tools = [tool('bash'), tool('mcp__x-charts__draw'), tool('mcp__notes__add')];
  const names = (plugins: PluginMcpConnector[], servers: { id: string }[]) => withoutRemoved(tools, plugins, servers).map((t) => t.name);
  it('leave the list, but not those of another server with the same id', () => {
    expect(names([], [])).toHaveLength(3);
    removedServers.add('x-charts');
    expect(names([], [])).toEqual(['bash', 'mcp__notes__add']);
    expect(names([], [{ id: 'x-charts' }])).toHaveLength(3);
    expect(names([plugin], [])).toHaveLength(3);
  });
});

describe('pinned places', () => {
  const all = { fleet: true, sandbox: true };
  it('starts with this computer, then a few others, Fleet and Sandbox', () => {
    expect(pinnedPlaces(null, ['a', 'b', 'c', 'd', 'e'], all)).toEqual(['here', 'a', 'b', 'c', 'd', 'fleet', 'sandbox']);
    expect(pinnedPlaces(null, [], { fleet: false, sandbox: true })).toEqual(['here', 'sandbox']);
  });
  it('keeps the person\'s order, drops what is not there, and never loses this computer', () => {
    expect(pinnedPlaces(['b', 'here', 'gone', 'b'], ['a', 'b'], all)).toEqual(['b', 'here']);
    expect(pinnedPlaces(['a'], ['a'], all)).toEqual(['here', 'a']);
  });
  it('keeps the pin of a place that is away while the others move', () => {
    expect(withPins(['here', 'gone', 'a'], ['here', 'a'], ['a', 'here'])).toEqual(['a', 'here', 'gone']);
    expect(withPins(['here', 'a'], ['here', 'a'], ['here'])).toEqual(['here']);
  });
  it('moves one step, and stops at the ends', () => {
    expect(moved(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moved(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moved(['a'], 'z', 1)).toEqual(['a']);
  });
  it('reads damaged or foreign storage as nothing chosen', () => {
    for (const raw of ['{', '[]', '{"pins":3,"kept":"x"}']) {
      vi.stubGlobal('localStorage', { getItem: () => raw });
      expect(readPanelPrefs()).toEqual({ pins: null, kept: [] });
    }
    vi.stubGlobal('localStorage', { getItem: () => '{"pins":["here",4],"kept":["access","nope","folders"]}' });
    expect(readPanelPrefs()).toEqual({ pins: ['here'], kept: ['folders', 'access'] });
  });
});

describe('tools', () => {
  it('groups added tools by plugin and built-in ones by purpose, and leaves an MCP server\'s to its app', () => {
    const { added, builtIn } = groupTools([tool('read_file'), tool('bash'), tool('mcp__x-charts__draw'), tool('mcp__notes__add')], [plugin], [{ id: 'notes' }]);
    expect(added).toEqual([{ id: 'x', name: 'Chart maker', pluginId: 'x', tools: [tool('mcp__x-charts__draw')] }]);
    expect(builtIn.map((g) => [g.id, g.tools.map((t) => t.name)])).toEqual([['files', ['read_file']], ['run', ['bash']]]);
  });
  it('says why one cannot be on', () => {
    expect(toolState(session({ offline: true }), 'fetch_url')).toEqual({ on: false, locked: 'internet' });
    expect(toolState(session({ disabledMcpServers: ['notes'] }), 'mcp__notes__add')).toEqual({ on: false, locked: 'app' });
    expect(toolState(session({ disabledTools: ['bash'] }), 'bash')).toEqual({ on: false });
    expect(toolsPatch(session({ disabledTools: ['bash', 'glob'] }), ['bash'], true)).toEqual({ disabledTools: ['glob'] });
  });
  it('says when it asks, as the chat\'s approvals have it', () => {
    expect(asksFirst('read_file', 'ask')).toBe('No, it only reads');
    expect(asksFirst('mcp__notes__add', 'ask')).toBe('Every time');
    expect(asksFirst('mcp__notes__add', 'guardrails')).toBe('When it matters');
    expect(asksFirst('bash', 'yolo')).toBe('Never');
  });
});

describe('apps', () => {
  const settings = { connectors: [{ kind: 'github', connected: true }, { kind: 'slack', connected: false }], mcpServers: [{ id: 'notes', name: 'Notes', enabled: true, command: 'notes' }, { id: 'old', name: 'Old', enabled: false, url: 'https://old.example.com/mcp' }] } as never;
  const apps = chatApps(settings, [plugin], [tool('mcp__notes__add'), tool('mcp__x-charts__draw')]);
  it('lists services, MCP servers and plugin servers as one kind of thing', () => {
    expect(apps.map((a) => [a.id, a.type])).toEqual([['service:github', 'Key'], ['mcp:notes', 'MCP server'], ['mcp:old', 'MCP server'], ['mcp:x-charts', 'MCP server']]);
    expect(apps.find((a) => a.id === 'mcp:old')!.where).toBe('old.example.com');
    expect(apps.find((a) => a.id === 'mcp:notes')!.tools).toHaveLength(1);
    expect(apps.at(-1)!.plugin).toEqual({ id: 'x', name: 'Chart maker' });
  });
  it('is on unless the chat, its internet, a sandbox or Settings says otherwise', () => {
    const on = (s: Session, sandbox = false) => apps.filter((a) => appOn(s, a, sandbox)).map((a) => a.id);
    expect(on(session())).toEqual(['service:github', 'mcp:notes', 'mcp:x-charts']);
    expect(on(session({ disabledConnectors: ['github'], disabledMcpServers: ['notes'] }))).toEqual(['mcp:x-charts']);
    expect(on(session({ offline: true }))).toEqual([]);
    expect(on(session(), true)).toEqual([]);
  });
});

describe('a chat that runs elsewhere', () => {
  const nothing = async () => {};
  const tools = [tool('bash'), tool('mcp__notes__add'), tool('mcp__x-charts__draw')];
  const servers = [{ id: 'notes', name: 'Team notes' }];
  const apps = chatApps({ connectors: [{ kind: 'github', connected: true }], mcpServers: [{ id: 'notes', name: 'Team notes', enabled: true, command: 'notes' }] } as never, [plugin], tools);
  const every = (elsewhere?: string) => [
    createElement(AppsPanel, { session: session(), apps, sandbox: false, status: null, onSet: () => {}, onOpen: () => {}, elsewhere }),
    ...apps.map((app) => createElement(AppDetail, { key: app.id, session: session(), app, sandbox: false, status: null, onSet: () => {}, onSetTools: () => {}, onOpenTool: () => {}, onRemove: nothing, elsewhere })),
    createElement(ToolsPanel, { session: session(), tools, plugins: [plugin], servers, onSet: () => {}, onOpen: () => {}, onRemovePlugin: nothing, elsewhere }),
    createElement(ToolDetail, { session: session(), tool: tools[2]!, mode: 'guardrails', plugins: [plugin], servers, installed: [], onSet: () => {}, onRemovePlugin: nothing, elsewhere }),
  ].map((e) => renderToStaticMarkup(e));
  const changes = /data-remove-app|data-remove-plugin|data-connect-app|data-add-mcp|>Manage<|>Open Plugins</;
  it('offers no way to add, remove or manage what is on this computer, and says where to', () => {
    for (const html of every('Open Nekko on Studio.')) { expect(html).not.toMatch(changes); expect(html).toContain('Open Nekko on Studio.'); }
    for (const html of every()) { expect(html).toMatch(changes); expect(html).not.toContain('data-elsewhere'); }
  });
  it('opens the details of an MCP server\'s tool from its app, and names that app', () => {
    expect(every()[2]).toContain('aria-label="About Add"');
    const html = renderToStaticMarkup(createElement(ToolDetail, { session: session(), tool: tools[1]!, mode: 'ask', plugins: [], servers, installed: [], onSet: () => {}, onRemovePlugin: nothing }));
    expect(html).toContain('Team notes');
    expect(html).toContain('Every time');
  });
});

describe('the fold into the button', () => {
  const panel = { left: 100, top: 100, width: 340, height: 600 };
  it('ends at the button, whichever side of the panel it is on', () => {
    expect(foldFrames(panel, { left: 120, top: 710, width: 100, height: 30 }).origin).toBe('70px 625px');
    expect(foldFrames(panel, { left: 120, top: 60, width: 100, height: 30 }).origin).toBe('70px -25px');
  });
  it('moves only transform, clip-path and opacity, from fully shown', () => {
    const { frames } = foldFrames(panel, { left: 120, top: 710, width: 100, height: 30 });
    expect(new Set(frames.flatMap(Object.keys))).toEqual(new Set(['clipPath', 'transform', 'opacity']));
    expect(frames[0]).toMatchObject({ transform: 'scale(1.0000, 1.0000)', opacity: 1 });
    expect(frames.at(-1)!.opacity).toBeCloseTo(0.1);
  });
});
