import { describe, expect, it } from 'vitest';
import { SIMPLE_ITEMS, agentMonitorRelevant, localModelHost, localModelRunning, migrateModeChoices, parseSimpleChoices, pieceChoice, pieceOn, simpleAreas, simpleOptions, simpleShown, simpleVisibility } from './simple-mode.js';

const item = (id: string) => SIMPLE_ITEMS.find((i) => i.id === id)!;
const desktop = SIMPLE_ITEMS.filter((i) => i.platforms.includes('desktop') && !i.fixed);
const everything = { localModel: true, changes: true, pr: true, agents: true, computers: true, runners: true };

describe('what shows', () => {
  it('has unique ids', () => {
    expect(new Set(SIMPLE_ITEMS.map((i) => i.id)).size).toBe(SIMPLE_ITEMS.length);
  });

  it('shows only the everyday pieces when nothing is going on', () => {
    const shown = SIMPLE_ITEMS.filter((i) => simpleShown(i.id)).map((i) => i.id);
    expect(shown).toEqual(['model', 'effort', 'asks', 'context', 'context-count']);
  });

  it('a hidden piece stays hidden whatever is going on, and a shown one shows', () => {
    expect(simpleShown('stats', {}, everything)).toBe(false);
    expect(simpleShown('stats', { stats: 'show' })).toBe(true);
    expect(simpleShown('computers', { computers: 'hide' }, everything)).toBe(false);
  });

  it('waits for its condition when contextual, and Show pins it on', () => {
    for (const [id, when] of [['hardware', 'localModel'], ['ph-monitors', 'localModel'], ['agent-monitor', 'agents'], ['ci', 'runners']] as const) {
      expect(simpleShown(id)).toBe(false);
      expect(simpleShown(id, {}, { [when]: true })).toBe(true);
      expect(simpleShown(id, { [id]: 'show' })).toBe(true);
      expect(simpleShown(id, { [id]: 'hide' }, { [when]: true })).toBe(false);
    }
  });

  it('needs something to show, whatever is chosen', () => {
    for (const [id, needs] of [['changes', 'changes'], ['change-lines', 'changes'], ['pr-status', 'pr'], ['computers', 'computers']] as const) {
      expect(simpleShown(id, { [id]: 'show' })).toBe(false);
      expect(simpleShown(id, { [id]: 'show' }, { [needs]: true })).toBe(true);
    }
  });

  it('turns every desktop piece on with Show', () => {
    const all = Object.fromEntries(desktop.map((i) => [i.id, pieceChoice(i, true) ?? i.default]));
    expect(desktop.every((i) => simpleShown(i.id, all, everything))).toBe(true);
    expect(desktop.every((i) => pieceOn(i.id, all))).toBe(true);
  });

  it('reads a contextual default as on, and restores it rather than pinning', () => {
    expect(pieceOn('hardware')).toBe(true);
    expect(pieceChoice(item('hardware'), false)).toBe('hide');
    expect(pieceChoice(item('hardware'), true)).toBeNull();
    expect(pieceChoice(item('cost'), true)).toBe('show');
    expect(pieceChoice(item('cost'), false)).toBeNull();
    expect(pieceChoice(item('model'), false)).toBe('hide');
  });

  it('offers only Show and Hide, plus When running on contextual pieces', () => {
    expect(simpleOptions(item('hardware'))).toEqual(['auto', 'show', 'hide']);
    expect(simpleOptions(item('cost'))).toEqual(['show', 'hide']);
    expect(parseSimpleChoices({ hardware: 'expert', cost: 'auto', model: 'expert' })).toEqual({});
  });

  it('parses saved choices defensively', () => {
    expect(parseSimpleChoices('{"effort":"hide","model":"show","bad":"hide","stats":"maybe"}')).toEqual({ effort: 'hide' });
    expect(parseSimpleChoices('not json')).toEqual({});
    expect(parseSimpleChoices(null)).toEqual({});
    expect(parseSimpleChoices([])).toEqual({});
    expect(parseSimpleChoices({ 'mon-hw': 'hide' })).toEqual({});
  });

  it('shows ids it does not know', () => {
    expect(simpleVisibility('nope', { nope: 'hide' })).toBe('show');
    expect(simpleShown('nope')).toBe(true);
  });

  it('groups each platform by area without the other platform', () => {
    const phone = simpleAreas('phone');
    expect(phone.flatMap((a) => a.items).some((i) => i.id === 'logs')).toBe(false);
    expect(phone.flatMap((a) => a.items).some((i) => i.id === 'ph-monitors')).toBe(true);
    expect(simpleAreas('desktop')[0]).toMatchObject({ area: 'Chat · header' });
  });
});

describe('carrying Simple and Detailed over', () => {
  /** What Simple or Detailed put on screen before, with the old rules. */
  const before = (expert: boolean, old: Record<string, string>, id: string, ctx: Record<string, boolean>) => {
    const detailedOnly = ['worktree', 'logs', 'agent-monitor', 'cost', 'privacy', 'tools', 'internet', 'thinking', 'stats', 'cardmeta', 'ci', 'engine', 'set-tools'];
    const it = item(id);
    const v = old[id] ?? (detailedOnly.includes(id) ? 'expert' : it.id === 'hardware' ? 'auto' : 'show');
    if (v === 'hide' || (it.needs && !ctx[it.needs])) return false;
    const relevant = !!it.when && !!ctx[it.when];
    if (v === 'auto') return relevant;
    return v === 'show' || expert || relevant;
  };

  for (const expert of [false, true]) for (const old of [{}, { cost: 'show', model: 'expert', hardware: 'show', effort: 'hide' }, { 'agent-monitor': 'show', suggest: 'hide' }] as Array<Record<string, string>>) {
    it(`keeps every screen the same from ${expert ? 'Detailed' : 'Simple'} with ${JSON.stringify(old)}`, () => {
      const next = migrateModeChoices(expert, JSON.stringify(old));
      for (const ctx of [{}, everything, { agents: true }, { runners: true }, { localModel: true, changes: true }] as Array<Record<string, boolean>>) {
        for (const i of desktop.filter((d) => !['change-lines', 'context-count', 'statusbar'].includes(d.id))) {
          expect([i.id, simpleShown(i.id, next, ctx)]).toEqual([i.id, before(expert, old, i.id, ctx)]);
        }
      }
    });
  }

  it('never turns the status bar on: neither mode had it', () => {
    for (const expert of [false, true]) expect(migrateModeChoices(expert, null)).not.toHaveProperty('statusbar');
    expect(simpleShown('statusbar', migrateModeChoices(true, null), everything)).toBe(false);
    expect(item('statusbar')).toMatchObject({ default: 'hide', platforms: ['desktop'] });
  });

  it('keeps Detailed\'s line counts for Detailed only', () => {
    expect(migrateModeChoices(true, null)).toMatchObject({ 'change-lines': 'show' });
    expect(migrateModeChoices(false, null)).not.toHaveProperty('change-lines');
  });

  it('always shows the usage numbers, whatever an older build saved', () => {
    expect(simpleShown('context-count')).toBe(true);
    expect(simpleShown('context-count', { 'context-count': 'hide' })).toBe(true);
  });

  it('comes to the defaults from a fresh Simple', () => {
    expect(migrateModeChoices(false, '')).toEqual({});
    expect(migrateModeChoices(false, 'not json')).toEqual({});
  });
});

describe('relevance checks', () => {
  it('counts a local model on a connected computer', () => {
    const idle = { running: true, resident: [] };
    expect(localModelRunning(idle, [idle, null])).toBe(false);
    expect(localModelRunning(null, [idle, { running: true, resident: [{}] }])).toBe(true);
    expect(localModelHost(null, [idle, { running: true, resident: [{}] }])).toBe(1);
    expect(localModelHost({ running: true, resident: [{}] }, [{ running: true, resident: [{}] }])).toBe('here');
    expect(localModelHost(idle, [idle, null])).toBeNull();
  });

  it('reads a local model only from a running engine that holds one', () => {
    expect(localModelRunning(null)).toBe(false);
    expect(localModelRunning({ running: true, resident: [] })).toBe(false);
    expect(localModelRunning({ running: false, resident: [{}] })).toBe(false);
    expect(localModelRunning({ running: true, resident: [{}] })).toBe(true);
  });

  it('calls the Agent Monitor relevant for running sub-agents or background tasks only', () => {
    expect(agentMonitorRelevant({ runningSubAgents: 0, backgroundTasks: 0 })).toBe(false);
    expect(agentMonitorRelevant({ runningSubAgents: 1, backgroundTasks: 0 })).toBe(true);
    expect(agentMonitorRelevant({ runningSubAgents: 0, backgroundTasks: 2 })).toBe(true);
  });
});

describe('the message box is fixed on the desktop', () => {
  const fixed = SIMPLE_ITEMS.filter((i) => i.fixed);
  it('ignores a saved choice and keeps the default', () => {
    expect(fixed.length).toBe(8);
    for (const i of fixed) expect(simpleVisibility(i.id, { [i.id]: i.default === 'show' ? 'hide' : 'show' })).toBe(i.default);
    expect(simpleShown('model', { model: 'hide' })).toBe(true);
    expect(simpleShown('cost', { cost: 'show' })).toBe(false);
  });
  it('is not listed in Settings on the desktop, and still is on phones that share the id', () => {
    const ids = simpleAreas('desktop').flatMap((a) => a.items.map((i) => i.id));
    for (const i of fixed) expect(ids).not.toContain(i.id);
    expect(simpleAreas('phone').flatMap((a) => a.items.map((i) => i.id))).toContain('model');
  });
});
