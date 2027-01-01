import { describe, expect, it } from 'vitest';
import { NAV_ORDER_VERSION, moveNav, navOrder, placeAfter, placeGitUnderLibrary, placeRailGroups, railGroupOf, railItemVisible, railTree, rememberRail, rememberedRail, upgradeNavOrder } from './nav-order.js';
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
    expect(railItemVisible('fleet', { fleet: false })).toBe(false);
    expect(railItemVisible('connectors', { skills: false })).toBe(true);
    expect(railItemVisible('command', { command: false })).toBe(true);
    expect(railItemVisible('settings', { settings: false })).toBe(true);
  });
});

describe('the Code group', () => {
  const order = ['command', 'workflows', 'artifacts', 'code', 'git', 'models', 'training', 'fleet', 'memory', 'settings'];
  it('knows which group each destination sits in', () => {
    expect(railGroupOf('git')).toBe('code');
    expect(railGroupOf('workflows')).toBeNull();
    expect(railGroupOf('fleet')).toBeNull();
    expect(railGroupOf('models')).toBeNull();
  });
  it('nests each group\'s members under it, and keeps Automations on the rail itself', () => {
    expect(railTree(order, () => true)).toEqual([
      { key: 'command' }, { key: 'workflows' }, { key: 'artifacts' },
      { key: 'code', children: ['git'] },
      { key: 'models' },
      { key: 'training' }, { key: 'fleet' }, { key: 'memory' },
      { key: 'settings' },
    ]);
  });
  it('leaves out hidden members, a hidden group, and a group with nothing shown', () => {
    const tree = railTree(order, (k) => !['fleet', 'memory', 'training', 'git'].includes(k));
    expect(tree.map((n) => n.key)).toEqual(['command', 'workflows', 'artifacts', 'models', 'settings']);
    const codeHidden = railTree(order, (k) => k !== 'code').map((n) => n.key);
    expect(codeHidden).not.toContain('code');
    expect(codeHidden, 'hiding Code no longer hides Automations').toContain('workflows');
  });
  it('places Code after Library in an order saved before them (navOrderVersion 3)', () => {
    const saved = ['command', 'models', 'artifacts', 'git', 'skills', 'workflows', 'connectors', 'settings'];
    expect(placeRailGroups(saved)).toEqual(['command', 'models', 'artifacts', 'code', 'git', 'skills', 'workflows', 'connectors', 'settings']);
    expect(placeRailGroups(['command', 'code'])).toEqual(['command', 'code']);
    expect(NAV_ORDER_VERSION).toBe(8);
  });
  it('upgrades an order by every placement it missed, and only those', () => {
    const v1 = ['command', 'skills', 'artifacts', 'git', 'settings'];
    expect(upgradeNavOrder(v1, 1)).toEqual(placeRailGroups(placeGitUnderLibrary(v1)));
    expect(upgradeNavOrder(['git', 'artifacts', 'settings'], 2)).toEqual(['git', 'artifacts', 'code', 'settings']);
  });
  it('puts Plugins right after Connectors in an order saved before it (navOrderVersion 4)', () => {
    const saved = navOrder(['more', 'skills', 'connectors', 'fleet', 'memory', 'plugins', 'settings'], ['more', 'skills', 'connectors', 'fleet', 'memory', 'settings']);
    expect(saved).toEqual(['more', 'skills', 'connectors', 'fleet', 'memory', 'settings', 'plugins']);
    expect(placeAfter(saved, 'plugins', 'connectors')).toEqual(['more', 'skills', 'connectors', 'plugins', 'fleet', 'memory', 'settings']);
    expect(placeAfter(['plugins', 'settings'], 'plugins', 'connectors')).toEqual(['plugins', 'settings']);
  });
  it('puts Models above Code in an order saved before it, and leaves one that already has it there (navOrderVersion 5)', () => {
    expect(upgradeNavOrder(['command', 'artifacts', 'code', 'git', 'workflows', 'models', 'training', 'fleet', 'memory', 'settings'], 4)).toEqual(['command', 'artifacts', 'models', 'code', 'workflows', 'git', 'training', 'fleet', 'memory', 'settings']);
    expect(upgradeNavOrder(['models', 'command', 'code', 'settings'], 4)).toEqual(['models', 'command', 'code', 'settings']);
    expect(upgradeNavOrder(['code', 'command', 'models'], 5)).toEqual(['code', 'command', 'models']);
  });
  it('drops Extras and puts Fleet right below Plugins, once (navOrderVersion 7)', () => {
    expect(upgradeNavOrder(['command', 'more', 'fleet', 'plugins', 'settings'], 5)).toEqual(['command', 'plugins', 'fleet', 'settings']);
    expect(upgradeNavOrder(['fleet', 'plugins', 'command', 'more'], 6)).toEqual(['plugins', 'fleet', 'command']);
    expect(upgradeNavOrder(['fleet', 'plugins', 'command'], 7)).toEqual(['fleet', 'plugins', 'command']);
  });
  it('takes Automations out of Code and leaves it beside Code in an arranged order, once (navOrderVersion 8)', () => {
    const arranged = ['settings', 'plugins', 'workflows', 'git', 'code', 'command', 'models', 'artifacts'];
    const upgraded = upgradeNavOrder(arranged, 7);
    expect(upgraded).toEqual(['settings', 'plugins', 'git', 'code', 'workflows', 'command', 'models', 'artifacts']);
    expect(railTree(upgraded, () => true).map((n) => n.key)).toEqual(['settings', 'plugins', 'code', 'workflows', 'command', 'models', 'artifacts']);
    // With Code hidden it still takes Code's place, and once moved it is left alone.
    expect(railTree(upgraded, (k) => k !== 'code').map((n) => n.key)).toEqual(['settings', 'plugins', 'workflows', 'command', 'models', 'artifacts']);
    const moved = moveNav(upgraded, 'workflows', 'settings');
    expect(upgradeNavOrder(moved, NAV_ORDER_VERSION)).toEqual(moved);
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
