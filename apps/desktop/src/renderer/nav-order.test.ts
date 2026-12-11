import { describe, expect, it } from 'vitest';
import { NAV_ORDER_VERSION, moveNav, navOrder, placeAfter, placeGitUnderLibrary, placeRailGroups, railGroupOf, railItemVisible, railTree, rememberOpenGroups, rememberRail, rememberedOpenGroups, rememberedRail, upgradeNavOrder } from './nav-order.js';
describe('navigation ordering', () => {
  it('drops unknown ids, removes duplicates and retains newly added views', () => {
    expect(navOrder(['chat','models','settings'], ['settings','bad','settings'])).toEqual(['settings','chat','models']);
  });
  it('preserves hidden destinations while moving visible ones', () => {
    expect(moveNav(['chat','training','models','settings'], 'settings','chat')).toEqual(['settings','chat','training','models']);
  });
  it('does not mutate input or reorder unknown destinations', () => {
    const order = ['chat','models']; expect(moveNav(order,'missing','models')).toEqual(order); expect(order).toEqual(['chat','models']);
  });
});

describe('remembered rail', () => {
  const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  it('returns the rail as it last showed', () => {
    const storage = memory();
    rememberRail(['command', 'models', 'settings'], storage);
    expect(rememberedRail(['command', 'models', 'settings', 'memory'], storage)).toEqual(['command', 'models', 'settings']);
  });
  it('drops destinations that no longer exist and duplicates', () => {
    const storage = memory();
    rememberRail(['command', 'gone', 'command', 'settings'], storage);
    expect(rememberedRail(['command', 'settings'], storage)).toEqual(['command', 'settings']);
  });
  it('is null with nothing usable saved', () => {
    const storage = memory();
    expect(rememberedRail(['command'], storage)).toBeNull();
    storage.setItem('nekko.rail', '{bad');
    expect(rememberedRail(['command'], storage)).toBeNull();
    rememberRail(['gone'], storage);
    expect(rememberedRail(['command'], storage)).toBeNull();
  });
});

describe('hiding rail items', () => {
  it('shows every item, Skills and Connectors included, until it is hidden', () => {
    expect(railItemVisible('skills')).toBe(true);
    expect(railItemVisible('connectors', {})).toBe(true);
    expect(railItemVisible('code', { skills: true })).toBe(true);
  });
  it('hides only what is set to false, and never Agents or Settings', () => {
    expect(railItemVisible('skills', { skills: false })).toBe(false);
    expect(railItemVisible('more', { more: false })).toBe(false);
    expect(railItemVisible('connectors', { skills: false })).toBe(true);
    expect(railItemVisible('command', { command: false })).toBe(true);
    expect(railItemVisible('settings', { settings: false })).toBe(true);
  });
});

describe('Code and More groups', () => {
  const order = ['command', 'artifacts', 'code', 'git', 'workflows', 'models', 'more', 'skills', 'connectors', 'fleet', 'memory', 'settings'];
  it('knows which group each destination sits in', () => {
    expect(railGroupOf('git')).toBe('code');
    expect(railGroupOf('workflows')).toBe('code');
    expect(railGroupOf('connectors')).toBe('more');
    expect(railGroupOf('fleet')).toBe('more');
    expect(railGroupOf('models')).toBeNull();
  });
  it('nests each group\'s members under it, in the saved order', () => {
    expect(railTree(order, () => true)).toEqual([
      { key: 'command' }, { key: 'artifacts' },
      { key: 'code', children: ['git', 'workflows'] },
      { key: 'models' },
      { key: 'more', children: ['skills', 'connectors', 'fleet', 'memory'] },
      { key: 'settings' },
    ]);
    const moved = moveNav(order, 'connectors', 'skills');
    expect(railTree(moved, () => true).find((n) => n.key === 'more')?.children).toEqual(['connectors', 'skills', 'fleet', 'memory']);
  });
  it('leaves out hidden members, a hidden group, and a group with nothing shown', () => {
    const tree = railTree(order, (k) => !['skills', 'fleet', 'memory', 'connectors', 'git'].includes(k));
    expect(tree.map((n) => n.key)).toEqual(['command', 'artifacts', 'code', 'models', 'settings']);
    expect(tree.find((n) => n.key === 'code')?.children).toEqual(['workflows']);
    expect(railTree(order, (k) => k !== 'code').map((n) => n.key)).not.toContain('code');
  });
  it('places Code after Library and More before Settings in an order saved before them (navOrderVersion 3)', () => {
    const saved = ['command', 'models', 'artifacts', 'git', 'skills', 'workflows', 'connectors', 'settings'];
    expect(placeRailGroups(saved)).toEqual(['command', 'models', 'artifacts', 'code', 'git', 'skills', 'workflows', 'connectors', 'more', 'settings']);
    expect(placeRailGroups(['more', 'command', 'code'])).toEqual(['command', 'code', 'more']);
    expect(NAV_ORDER_VERSION).toBe(4);
  });
  it('upgrades an order by every placement it missed, and only those', () => {
    const v1 = ['command', 'skills', 'artifacts', 'git', 'settings'];
    expect(upgradeNavOrder(v1, 1)).toEqual(placeRailGroups(placeGitUnderLibrary(v1)));
    expect(upgradeNavOrder(['git', 'artifacts', 'settings'], 2)).toEqual(['git', 'artifacts', 'code', 'more', 'settings']);
  });
  it('puts Plugins right after Connectors in an order saved before it (navOrderVersion 4)', () => {
    const saved = navOrder(['more', 'skills', 'connectors', 'fleet', 'memory', 'plugins', 'settings'], ['more', 'skills', 'connectors', 'fleet', 'memory', 'settings']);
    expect(saved).toEqual(['more', 'skills', 'connectors', 'fleet', 'memory', 'settings', 'plugins']);
    expect(upgradeNavOrder(saved, 3)).toEqual(['more', 'skills', 'connectors', 'plugins', 'fleet', 'memory', 'settings']);
    expect(upgradeNavOrder(['fleet', 'plugins', 'connectors'], 4)).toEqual(['fleet', 'plugins', 'connectors']);
    expect(placeAfter(['plugins', 'settings'], 'plugins', 'connectors')).toEqual(['plugins', 'settings']);
  });
  it('remembers which groups were open, closed by default', () => {
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(rememberedOpenGroups(storage)).toEqual({ code: false, more: false });
    rememberOpenGroups({ code: true, more: false }, storage);
    expect(rememberedOpenGroups(storage)).toEqual({ code: true, more: false });
    storage.setItem('nekko.railGroups', '{bad');
    expect(rememberedOpenGroups(storage)).toEqual({ code: false, more: false });
  });
});

describe('Git under Library (navOrderVersion 2)', () => {
  it('moves Git right under Library and leaves the rest where the person put it', () => {
    expect(placeGitUnderLibrary(['command', 'models', 'artifacts', 'skills', 'git', 'settings']))
      .toEqual(['command', 'models', 'artifacts', 'git', 'skills', 'settings']);
    expect(placeGitUnderLibrary(['git', 'artifacts', 'command'])).toEqual(['artifacts', 'git', 'command']);
  });

  it('keeps an order without Library or without Git as it is', () => {
    expect(placeGitUnderLibrary(['command', 'git', 'settings'])).toEqual(['command', 'git', 'settings']);
    expect(placeGitUnderLibrary(['command', 'artifacts', 'settings'])).toEqual(['command', 'artifacts', 'settings']);
  });

  it('is a version step past the first', () => {
    expect(NAV_ORDER_VERSION).toBeGreaterThanOrEqual(2);
  });
});
