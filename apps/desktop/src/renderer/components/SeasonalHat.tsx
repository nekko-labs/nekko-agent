import React from 'react';
import type { SeasonalHat } from '../seasonal.js';

/**
 * The wizard hat is drawn at full size on the head's grid, then shrunk to 80% around
 * its brim and lifted so the brim sits on the crown between the ears rather
 * than over the forehead.
 */
const WIZARD_HAT_TRANSFORM = 'translate(16.5 9) scale(0.8) translate(-16.5 -12)';

/*
 * Winter's beanie, one letter per art pixel on the head's 32-unit grid, starting
 * at (0, -11). It slouches, its cuff sits lower on the left, and Nekko's own
 * ears poke out at two heights (N his outline, F his face). Nothing is drawn
 * from y=14 down, clear of his eyes. SeasonalDecoration.swift and
 * SeasonalDecoration.kt carry the same rows; SeasonalHat.test.ts compares them.
 */
export const BEANIE_ROWS = [
  '....................oooo.........',
  '...................owwtco........',
  '..................otwwctco.......',
  '..................owtwccto.......',
  '..................occtctto.......',
  '................oooocctto........',
  '.............ooolldroooo.........',
  '...........oolldrrdrrdddo........',
  '..........orirrirrirrirrio.......',
  '.........olldrrdrrdrrdrrddo......',
  '...NNN..ollcdrrdrcdrrdrcddo......',
  '...NNNN.olcrcrrdcrcrrdcrcdo......',
  '...NNFNNlcrcdcrcrcdcrcrcdcNNN....',
  '...NNFFNllcrcrrdcrcrrdcdcNNNN....',
  '...NNFFFolrcdrrdrcdrrdrcNNFNN....',
  '...NNFFFolrrdrrdrrdrrdrdNFFNN....',
  '...NNFFForcrcrcrcrcrcrcrFFFNN....',
  '...NNFFFolrrdrrdrrdrrdooooooo....',
  '...NNFFFolooooooooooootwtwtwto...',
  '....ooooootwtwtwtwtwtwtctctctco..',
  '...otwtwtwtctctctctctctctctctco..',
  '..octctctctctctctctctctctctcto...',
  '..octctctctctctctctctcooooooo....',
  '...otctctcoooooooooooo...........',
  '....oooooo.......................',
];
const BEANIE_TOP = -11;
/** Christmas: a holly sprig over the middle snowflake, from (13, -1). */
export const HOLLY_ROWS = [
  'rggrrrggr',
  'gggGrGggg',
  'rgGgbgGgr',
  'rrobwborr',
  'rrroborrr',
];
export const BEANIE_COLOURS: Record<string, string> = {
  o: '#5e1424', r: '#c8475d', d: '#a93549', l: '#dd6a7e', c: '#f6eee6', t: '#d9c6b6', w: '#fffaf4', i: '#bfe3ff',
  g: '#2f9e5b', G: '#14532d', b: '#ff3b4e',
};

/** One path per colour, a run of like pixels at a time. */
function pixelPaths(rows: string[], left: number, top: number): Array<[string, string]> {
  const paths = new Map<string, string>();
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/([^.])\1*/g)) {
      const [pixels, key] = run;
      paths.set(key, `${paths.get(key) ?? ''}M${left + run.index} ${top + y}h${pixels.length}v1h-${pixels.length}z`);
    }
  });
  return [...paths];
}
const BEANIE = pixelPaths(BEANIE_ROWS, 0, BEANIE_TOP);
const HOLLY = pixelPaths(HOLLY_ROWS, 13, -1);

/**
 * A seasonal theme's hat, on the head's 32-unit grid. The wizard hat is
 * Spooky's; the knitted beanie is Winter's, with snowflakes stitched round it,
 * the front one a holly sprig on December 24 and 25 (seasonal.ts). `face` and
 * `line` are the colours of the head it sits on, for the ears it lets through.
 */
export function SeasonalHatArt({ hat, face = '#16161c', line = '#f3e8ee' }: { hat: SeasonalHat; face?: string; line?: string }) {
  if (hat === 'wizard') return (
    <g data-part="orange-wizard-hat" strokeLinejoin="miter" transform={WIZARD_HAT_TRANSFORM}>
      <polygon points="9,10 16,0 19,2 23,10" fill="#fb923c" stroke="#9a3412" strokeWidth="1" />
      <rect x="8" y="9" width="17" height="3" fill="#ea580c" stroke="#9a3412" strokeWidth="1" />
      <rect x="16" y="7" width="3" height="2" fill="#fde68a" />
    </g>
  );
  return (
    <g data-part="winter-beanie" data-motif={hat === 'holly' ? 'holly' : 'snowflake'}>
      {BEANIE.map(([key, d]) => <path key={key} d={d} fill={key === 'F' ? face : key === 'N' ? line : BEANIE_COLOURS[key]} />)}
      {hat === 'holly' && <g data-part="holly">{HOLLY.map(([key, d]) => <path key={key} d={d} fill={BEANIE_COLOURS[key]} />)}</g>}
    </g>
  );
}
