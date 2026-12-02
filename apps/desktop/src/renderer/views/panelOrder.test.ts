import { describe, expect, it } from 'vitest';
import { byPanelOrder, parsePanelOrder, placeBeside, placeInPanelOrder } from './panelOrder.js';

const sortBy = (order: string[], items: string[], newest: string[] = items) =>
  [...items].sort(byPanelOrder(order, (k) => k, (a, b) => newest.indexOf(a) - newest.indexOf(b)));

describe('panel manual order', () => {
  it('reads only a list of keys, once each', () => {
    expect(parsePanelOrder(null)).toEqual([]);
    expect(parsePanelOrder('nope')).toEqual([]);
    expect(parsePanelOrder('{"a":1}')).toEqual([]);
    expect(parsePanelOrder('["a", 2, "b", "a"]')).toEqual(['a', 'b']);
  });

  it('puts dragged cards above the rest, which stay in their fallback order', () => {
    expect(sortBy(['c', 'a'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'a', 'b', 'd']);
  });

  it('drops a card before another and keeps the group exactly as it showed', () => {
    const order = placeInPanelOrder([], ['a', 'b', 'c', 'd'], 'd', 'b');
    expect(sortBy(order, ['a', 'b', 'c', 'd'])).toEqual(['a', 'd', 'b', 'c']);
  });

  it('drops at the end of the group when there is no card to go before', () => {
    expect(placeInPanelOrder([], ['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a']);
  });

  it('drops before or after a card', () => {
    expect(placeBeside(['a', 'b', 'c', 'd'], 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd']);
    expect(placeBeside(['a', 'b', 'c', 'd'], 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a']);
    expect(placeBeside(['a', 'b', 'c', 'd'], 'd', 'a', 'before')).toEqual(['d', 'a', 'b', 'c']);
    const order = placeInPanelOrder([], ['a', 'b', 'c', 'd'], 'a', 'c', 'after');
    expect(sortBy(order, ['a', 'b', 'c', 'd'])).toEqual(['b', 'c', 'a', 'd']);
  });

  it('leaves a drop on the card itself as it was', () => {
    expect(placeInPanelOrder(['b', 'a'], ['b', 'a'], 'a', 'a')).toEqual(['b', 'a']);
  });

  it('moves nothing in another group', () => {
    // Two groups share the list: x, y in one, a, b, c in the other.
    const start = ['x', 'a', 'y', 'b', 'c'];
    const next = placeInPanelOrder(start, ['a', 'b', 'c'], 'c', 'a');
    expect(sortBy(next, ['x', 'y'])).toEqual(['x', 'y']);
    expect(sortBy(next, ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    // Cards of both groups together (None grouping) keep the other group's places too.
    expect(next.filter((k) => k === 'x' || k === 'y')).toEqual(['x', 'y']);
  });

  it('ranks a group of cards never dragged in the order they showed', () => {
    const shown = ['n3', 'n2', 'n1'];
    const next = placeInPanelOrder(['old'], shown, 'n1', 'n3');
    expect(sortBy(next, shown)).toEqual(['n1', 'n3', 'n2']);
    expect(next).toContain('old');
  });
});
