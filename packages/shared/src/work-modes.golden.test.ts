import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SKILLS } from './skills.js';

describe('the retired work modes table', () => {
  const table = JSON.parse(readFileSync(new URL('../../../crates/nekko-js/src/work_modes.json', import.meta.url), 'utf8')) as Record<string, string[]>;

  it('maps only to built-in skills, so a marketplace name cannot slip back in', () => {
    const builtIn = new Set(SKILLS.map((s) => s.name));
    for (const [mode, names] of Object.entries(table)) {
      for (const name of names) expect(builtIn.has(name), `${mode} -> ${name}`).toBe(true);
    }
  });

  it('is the rule of decision 0174', () => {
    expect(table).toEqual({ 'better-review': ['review', 'security-review'], design: [], 'best-output': ['plan'] });
  });
});
