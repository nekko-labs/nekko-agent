import { describe, expect, it } from 'vitest';
import { allPanes, isSplit, type WbNode, type WbPane } from './layout.js';
import { DEFAULT_WALL_STATE, PROFILE_GROUPS_SPLIT, loadWallState, profileViewTree, pruneTree, readProfileView, toWallSetting } from './commandWall.js';

const chat = (id: string): WbPane => ({ id, kind: 'chat', refId: `s-${id}`, zone: id });
const zone = (id: string): WbPane => ({ id, kind: 'zone', refId: '', zone: id });

// Work: a, c. Personal: b. The empty zone z has no profile.
const OWNER: Record<string, string> = { 's-a': 'p_work', 's-b': 'p_home', 's-c': 'p_work' };
const profileOf = (p: WbPane) => (p.kind === 'chat' ? OWNER[p.refId] ?? null : null);
const ORDER = ['p_home', 'p_work'];

const tree: WbNode = {
  id: 'split-1', dir: 'row', sizes: [0.5, 0.5],
  children: [
    chat('a'),
    { id: 'split-2', dir: 'col', sizes: [0.4, 0.3, 0.3], children: [chat('b'), chat('c'), zone('z')] },
  ],
};
const ids = (n: WbNode | null) => allPanes(n).map((p) => p.id);

describe('profiles on the wall (slice 2)', () => {
  it('All profiles draws the saved tree itself', () => {
    expect(profileViewTree(tree, 'all', profileOf, ORDER)).toBe(tree);
  });

  it('one profile keeps its windows and the ones with no profile, and keeps split ids', () => {
    const work = profileViewTree(tree, 'p_work', profileOf, ORDER)!;
    expect(ids(work)).toEqual(['a', 'c', 'z']);
    expect(work.id).toBe('split-1');
    const col = isSplit(work) ? work.children[1] : null;
    expect(col && isSplit(col) ? { id: col.id, sizes: col.sizes.map((s) => +s.toFixed(3)) } : null).toEqual({ id: 'split-2', sizes: [0.5, 0.5] });
  });

  it('a split that lost no windows is the saved one, untouched', () => {
    const t: WbNode = { id: 'r', dir: 'row', sizes: [0.3, 0.7], children: [chat('a'), { id: 'k', dir: 'col', sizes: [0.6, 0.4], children: [chat('c'), zone('z')] }] };
    const shown = pruneTree(t, (p) => p.id === 'nothing');
    expect(shown).toBe(t);
  });

  it('Grouped puts each profile in a section, in profile order, the unowned windows last', () => {
    const grouped = profileViewTree(tree, 'grouped', profileOf, ORDER)!;
    expect(grouped.id).toBe(PROFILE_GROUPS_SPLIT);
    expect(isSplit(grouped) && grouped.children.map(ids)).toEqual([['b'], ['a', 'c'], ['z']]);
    // Sections are as wide as the windows they hold.
    expect(isSplit(grouped) && grouped.sizes.map((s) => +s.toFixed(3))).toEqual([0.25, 0.5, 0.25]);
    // The saved tree is never changed.
    expect(ids(tree)).toEqual(['a', 'b', 'c', 'z']);
  });

  it('Grouped with only one profile on the wall draws the tree as it is', () => {
    const onlyWork: WbNode = { id: 's', dir: 'row', sizes: [0.5, 0.5], children: [chat('a'), chat('c')] };
    expect(profileViewTree(onlyWork, 'grouped', profileOf, ORDER)).toBe(onlyWork);
  });

  it('a profile with no windows on the wall leaves it empty but for unowned windows', () => {
    expect(ids(profileViewTree(tree, 'p_other', profileOf, ORDER))).toEqual(['z']);
    expect(profileViewTree(chat('a'), 'p_home', profileOf, ORDER)).toBeNull();
  });

  it('the view is saved with the wall and a damaged one reads as All profiles', () => {
    expect(readProfileView('grouped')).toBe('grouped');
    expect(readProfileView('p_0123456789ab')).toBe('p_0123456789ab');
    expect(readProfileView('<script>')).toBe('all');
    expect(readProfileView(3)).toBe('all');
    const saved = toWallSetting({ ...DEFAULT_WALL_STATE, profileView: 'p_work' });
    expect(saved.profileView).toBe('p_work');
    expect(loadWallState(undefined, saved).profileView).toBe('p_work');
    expect(loadWallState(undefined, { ...saved, profileView: undefined }).profileView).toBe('all');
  });
});
