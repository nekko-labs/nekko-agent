import { describe, expect, it } from 'vitest';
import { connectorServerId, pluginConnectorsFrom, pluginHooksFrom, type PluginContribution } from './plugins.js';

const from = { plugin: 'com.example.kit', name: 'Kit', version: '1.0.0', level: 'full' as const, verified: false };
const items: PluginContribution[] = [
  { kind: 'connector', id: 'com.example.kit:notes', part: 'notes', label: 'Notes', detail: { command: 'node', args: ['server.js'] }, from },
  { kind: 'connector', id: 'com.example.kit:web', part: 'web', label: 'Web', detail: { url: 'https://mcp.example.com/mcp?x=1' }, from },
  { kind: 'hook', id: 'com.example.kit:fmt', part: 'fmt', detail: { id: 'fmt', event: 'PostToolUse', matcher: 'write_file', command: './fmt.sh' }, from },
  { kind: 'theme', id: 'com.example.kit:calm', part: 'calm', detail: {}, from },
];

describe('plugin pieces for the lists', () => {
  it('connectors run under an id that is safe in a tool name, like nekkod', () => {
    expect(connectorServerId('com.example.kit:notes.v2')).toBe('com-example-kit-notes-v2');
    expect(pluginConnectorsFrom(items).map((c) => [c.serverId, c.local, c.where])).toEqual([
      ['com-example-kit-notes', true, 'node server.js'],
      ['com-example-kit-web', false, 'mcp.example.com'],
    ]);
  });

  it('hooks keep their event, tools and command, and name their plugin', () => {
    expect(pluginHooksFrom(items)).toEqual([
      { id: 'com.example.kit:fmt', name: undefined, event: 'PostToolUse', matcher: 'write_file', command: './fmt.sh', pluginId: 'com.example.kit', pluginName: 'Kit' },
    ]);
  });
});
