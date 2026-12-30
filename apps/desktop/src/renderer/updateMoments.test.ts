import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { daysBetween, linesBehind, linesSince, missedLines, promptFor, readableInk, scenesOf, weeksOld, type PromptInput } from './updateMoments.js';

const h = (pr: number, over: object = {}) => ({ title: `Change ${pr}`, detail: 'One line.', pr, ...over });
const scene = { headline: 'See it.', name: 'Next up', rows: [{ title: 'Row', action: 'Press', done: 'Pressed' }] };
const line = (...highlights: object[]) => ({ highlights });
const shared = JSON.parse(readFileSync(new URL('../../../../docs/hub/whats-new.json', import.meta.url), 'utf8')) as Record<string, unknown>;

describe('missedLines', () => {
  it('lists the newer lines, newest first, by number and not by text', () => {
    const missed = missedLines({ '0.10': line(h(2)), '0.9': line(h(1)), '0.11': line(h(3)) }, '0.9.5', { '0.9': line(h(1)) });
    expect(missed.map((l) => l.line)).toEqual(['0.11', '0.10']);
  });

  it('shows the headliners, or the first few of a line without any', () => {
    const missed = missedLines({ '0.11': line(h(1), h(2, { major: true })), '0.12': line(...[3, 4, 5, 6, 7, 8].map((n) => h(n))) }, '0.10.1', {});
    expect(missed.map((l) => l.items.map((i) => i.pr))).toEqual([[3, 4, 5, 6, 7], [2]]);
  });

  it('within a line, shows only what this build does not already have', () => {
    const offer = { '0.12': line(h(1), h(2)) };
    expect(missedLines(offer, '0.12.1000', { '0.12': line(h(1)) })[0]!.items.map((i) => i.pr)).toEqual([2]);
    expect(missedLines(offer, '0.12.1000', offer)).toEqual([]);
  });

  it('drops anything malformed, from the whole file down to one row of a scene', () => {
    for (const bad of [undefined, null, 'x', [], { '0.12': null }, { '0.12': { highlights: 'x' } }, { '0.12': line({ title: 1 }, { title: 'x', detail: 'y', pr: '1' }) }, { constructor: line(h(1)) }]) {
      expect(missedLines(bad, '0.11.1', {})).toEqual([]);
    }
    const over = 'x'.repeat(33);
    const read = (s: unknown) => missedLines({ '0.12': line(h(1, { scene: s })) }, '0.11.1', {})[0]!.items[0]!.scene;
    expect(read(scene)).toEqual(scene);
    expect(read({ ...scene, headline: over })).toBeUndefined();
    expect(read({ ...scene, rows: [{ title: 'x' }] })).toBeUndefined();
    expect(read({ ...scene, rows: [{ title: 'x' }, ...scene.rows] })!.rows).toHaveLength(1);
  });

  it('reads every scene the shared file has', () => {
    const written = JSON.stringify(shared).match(/"scene":/g)!.length;
    expect(scenesOf(missedLines(shared, '0.0.1', {})).length).toBe(Math.min(3, written));
  });
});

it('linesSince lists what an install just moved through, not the line it came from', () => {
  const own = { '0.13': line(h(4)), '0.12': line(h(3)), '0.11': line(h(2)), '0.10': line(h(1)) };
  expect(linesSince('0.10', '0.12.1000', own).map((l) => l.line)).toEqual(['0.12', '0.11']);
});

describe('promptFor', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const day = 86_400_000;
  const at = (over: Partial<PromptInput> = {}): PromptInput => ({ running: '0.12.1000', offered: '0.12.1020', built: '2026-12-10', released: '2026-12-24T09:00:00Z', hasHighlights: true, lastPrompt: null, now, ...over });

  it('asks once the newest release is two weeks newer than this build', () => {
    expect(promptFor(at())).toBe('behind');
    expect(promptFor(at({ built: '2026-12-11' }))).toBeNull();
  });

  it('counts two release lines, or a new major, as very old whatever the dates', () => {
    expect(promptFor(at({ running: '0.10.1000', built: null }))).toBe('old');
    expect(promptFor(at({ running: '0.12.1000', offered: '1.0.1000', built: null }))).toBe('old');
    expect(promptFor(at({ running: '0.11.1000', built: '2026-12-20' }))).toBeNull();
  });

  it('never asks with nothing to show, twice in a week, or without knowing its age', () => {
    expect(promptFor(at({ hasHighlights: false }))).toBeNull();
    expect(promptFor(at({ lastPrompt: now - 6 * day }))).toBeNull();
    expect(promptFor(at({ lastPrompt: now - 7 * day }))).toBe('behind');
    expect(promptFor(at({ lastPrompt: now + day })), 'a clock that moved back').toBe('behind');
    expect(promptFor(at({ built: null }))).toBeNull();
    expect(promptFor(at({ released: undefined }))).toBeNull();
  });
});

it('counts lines, days and weeks', () => {
  expect(linesBehind('0.9.8', '0.11.1000')).toBe(2);
  expect(linesBehind('0.12.1', '0.11.1')).toBe(0);
  expect(linesBehind('dev', '0.11.1')).toBe(0);
  expect(daysBetween('nonsense', '2026-12-01')).toBeNull();
  const now = Date.parse('2026-12-29T00:00:00Z');
  expect(weeksOld('2026-11-10', now)).toBe(7);
  expect(weeksOld('2026-12-02', now)).toBeNull();
  expect(weeksOld(null, now)).toBeNull();
});

it('readableInk keeps the theme\'s text colour when it reads, else takes the clearest', () => {
  expect(readableInk('#5a2352', '#fdf6fa', ['#0b0c14'])).toBe('#fdf6fa');
  expect(readableInk('#88c0d0', '#ffffff', ['#1e222a', '#eceff4'])).toBe('#1e222a');
  expect(readableInk('color-mix(in srgb, red, blue)', '#ffffff', ['#000000'])).toBe('#ffffff');
});
