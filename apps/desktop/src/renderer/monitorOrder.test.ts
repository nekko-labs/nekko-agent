import { describe, expect, it } from 'vitest';
import { DEFAULT_WALL_STATE, MONITORS, loadWallState, normalizeMonitorOrder, placeMonitor, reorderMonitor, sanitizeMonitorsDock, saveWallState, toWallSetting } from './commandWall.js';

const defaults = MONITORS.map(p => p.key);

describe('monitor order', () => {
  it('defaults legacy and malformed orders without losing any panels', () => {
    for (const raw of [undefined, null, false, {}, 'hardware', []]) {
      expect(normalizeMonitorOrder(raw)).toEqual(defaults);
    }
    expect(normalizeMonitorOrder(['hardware', 'alien', 'hardware', null, 'budget']))
      .toEqual(['hardware', 'budget', 'running', 'utilization', 'git']);
    expect(sanitizeMonitorsDock({}).monitorOrder).toEqual(defaults);
    // The retired Vitals and Insights panels drop out of a saved order; Running leads by default.
    expect(normalizeMonitorOrder(['vitals', 'insights', 'budget'])).toEqual(['budget', 'running', 'hardware', 'utilization', 'git']);
    expect(defaults).toEqual(['running', 'hardware', 'utilization', 'budget', 'git']);
    // Local models and Automations become Running, in the first one's place, once.
    expect(normalizeMonitorOrder(['budget', 'hardware', 'localModels', 'utilization', 'automations']))
      .toEqual(['budget', 'hardware', 'running', 'utilization', 'git']);
    // A dock saved before Running existed: on, because a monitor it replaced was.
    const legacy = sanitizeMonitorsDock({ monitorOrder: ['budget', 'hardware', 'utilization', 'automations'], monitors: { hardware: true, utilization: true, budget: true, automations: true } });
    expect(legacy.monitorOrder).toEqual(['budget', 'hardware', 'utilization', 'running', 'git']);
    expect(legacy.monitors.running).toBe(true);
    expect(legacy.minimized.running).toBe(false);
  });

  it('moves in either direction, keeps all panels, and does not mutate input', () => {
    const original = [...defaults];
    expect(reorderMonitor(original, 'running', 'utilization'))
      .toEqual(['hardware', 'utilization', 'running', 'budget', 'git']);
    expect(reorderMonitor(original, 'budget', 'running'))
      .toEqual(['budget', 'running', 'hardware', 'utilization', 'git']);
    expect(reorderMonitor(original, 'budget', 'budget')).toEqual(original);
    expect(original).toEqual(defaults);
    expect(new Set(reorderMonitor(['hardware', 'hardware'], 'hardware', 'running')).size).toBe(defaults.length);
  });

  it('places a dropped panel before or after the landing zone anchor', () => {
    const original = [...defaults];
    expect(placeMonitor(original, 'running', 'budget', 'before'))
      .toEqual(['hardware', 'utilization', 'running', 'budget', 'git']);
    expect(placeMonitor(original, 'hardware', 'budget', 'after'))
      .toEqual(['running', 'utilization', 'budget', 'hardware', 'git']);
    expect(placeMonitor(original, 'budget', 'running', 'before'))
      .toEqual(['budget', 'running', 'hardware', 'utilization', 'git']);
    expect(placeMonitor(original, 'budget', 'budget', 'after')).toEqual(original);
    expect(original).toEqual(defaults);
  });

  it('round-trips order through both persistence paths, preserving visibility and minimization', () => {
    const dock = sanitizeMonitorsDock({ side: 'left', monitorOrder: ['hardware', 'budget'], panels: { hardware: false, budget: true }, minimized: { budget: true, utilization: true } });
    const state = { ...DEFAULT_WALL_STATE, dock: { ...dock, monitorOrder: reorderMonitor(dock.monitorOrder, 'running', 'hardware') } };
    let saved = '';
    const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
    saveWallState(storage, state);
    expect(loadWallState(storage).dock).toEqual(state.dock);
    expect(loadWallState(undefined, toWallSetting(state)).dock).toEqual(state.dock);
    expect(state.dock.monitors).toEqual(dock.monitors);
    expect(state.dock.minimized).toEqual(dock.minimized);
  });
});
