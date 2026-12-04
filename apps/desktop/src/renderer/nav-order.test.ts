import { describe, expect, it } from 'vitest';
import { moveNav, navOrder, rememberRail, rememberedRail, sidebarViewVisible } from './nav-order.js';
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

describe('optional sidebar shortcuts', () => {
  it('hides Skills and Connectors by default without hiding other views', () => {
    expect(sidebarViewVisible('skills')).toBe(false);
    expect(sidebarViewVisible('connectors', {})).toBe(false);
    expect(sidebarViewVisible('settings')).toBe(true);
  });
  it('opts into each shortcut independently', () => {
    expect(sidebarViewVisible('skills', { skills: true })).toBe(true);
    expect(sidebarViewVisible('connectors', { skills: true })).toBe(false);
    expect(sidebarViewVisible('connectors', { connectors: true })).toBe(true);
  });
});
