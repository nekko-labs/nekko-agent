import { describe, expect, it } from 'vitest';
import { DEFAULT_MONITORS_DOCK, DEFAULT_WALL_LAYOUT, keepSecrets, updateChecks, withoutSecrets, type AppSettings, type CommandWallSetting } from './settings.js';

describe('command wall settings schema', () => {
  it('allows legacy settings without the new optional fields', () => {
    const legacy: CommandWallSetting = { root: null, autoAdd: true, filter: 'all', insights: { panels: {} }, watermark: 0 };
    expect(legacy.layout).toBeUndefined();
  });
  it('exports reusable layout and dock defaults', () => {
    expect(DEFAULT_WALL_LAYOUT).toEqual({ mode: 'focus', cols: 3, rows: 2, fixedGrid: false });
    expect(DEFAULT_MONITORS_DOCK.side).toBe('right');
    expect(DEFAULT_MONITORS_DOCK.show).toBe(true);
    expect(DEFAULT_MONITORS_DOCK.minimized).toEqual({
      running: false, utilization: false, budget: false, hardware: false, git: false,
    });
    // Git (#4240) comes last.
    expect(DEFAULT_MONITORS_DOCK.monitorOrder?.at(-1)).toBe('git');
    // Running (which took in Local models and Automations on 2026-12-03) leads, Hardware under it.
    expect(DEFAULT_MONITORS_DOCK.monitorOrder?.[0]).toBe('running');
    expect(DEFAULT_MONITORS_DOCK.monitorOrder?.[1]).toBe('hardware');
    expect(Object.keys(DEFAULT_MONITORS_DOCK.minimized)).toEqual(Object.keys(DEFAULT_MONITORS_DOCK.monitors));
    expect(Object.entries(DEFAULT_MONITORS_DOCK.monitors).filter(([, enabled]) => !enabled)).toEqual([]);
    // The Insights monitor retired on 2026-11-09.
    expect(DEFAULT_MONITORS_DOCK.monitorOrder).not.toContain('insights');
  });
});

describe('settings backups', () => {
  const settings = {
    theme: 'dark',
    hfToken: 'hf_x',
    providers: [{ id: 'p1', kind: 'openai', apiKey: 'sk-1' }, { id: 'p2', kind: 'ollama' }],
    connectors: [{ kind: 'github', connected: true, token: 'ghp_1' }],
    mcpServers: [{ id: 'm', name: 'M', command: '', args: [], enabled: true, url: 'http://x', token: 'mt' }],
    apiServer: { enabled: true, token: 'api' },
    messaging: { telegram: { enabled: true, botToken: '123:abc', allowedChatIds: ['42'] } },
  };

  it('exports no key or token', () => {
    const backup = withoutSecrets(settings);
    expect(JSON.stringify(backup)).not.toMatch(/hf_x|sk-1|ghp_1|"mt"|"api"|123:abc/);
    expect(backup.messaging.telegram).toEqual({ enabled: true, allowedChatIds: ['42'] });
    expect(backup.providers.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(settings.providers[0].apiKey).toBe('sk-1');
  });

  it('round-trips: importing a backup on the same computer keeps its keys', () => {
    const restored = keepSecrets(JSON.parse(JSON.stringify(withoutSecrets(settings))), settings);
    expect(restored).toEqual(settings);
  });

  it('keeps a key the backup itself carries, and gives none to a provider this computer lacks', () => {
    const imported = { providers: [{ id: 'p1', apiKey: 'sk-new' }, { id: 'p3' }] };
    expect(keepSecrets(imported, settings).providers).toEqual([{ id: 'p1', apiKey: 'sk-new' }, { id: 'p3' }]);
  });
});

describe('updateChecks', () => {
  const base = {} as AppSettings;

  it("opens What's new after an update by default", () => {
    expect(updateChecks(base).whatsNew).toBe(true);
  });

  it('keeps the switch off once turned off', () => {
    expect(updateChecks({ ...base, updates: { whatsNew: false } }).whatsNew).toBe(false);
  });

  it('updates from the weekly stable channel unless nightly is chosen', () => {
    expect(updateChecks(base).channel).toBe('stable');
    expect(updateChecks({ ...base, updates: { channel: 'nightly' } }).channel).toBe('nightly');
    // An unknown value from an older or hand-edited settings file is stable.
    expect(updateChecks({ ...base, updates: { channel: 'beta' as never } }).channel).toBe('stable');
  });
});
