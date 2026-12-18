import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_SKILL_SOURCES } from '@nekko-agent/shared';

// The default shelves are listed twice: in the shared package (the app) and in
// scripts/skill-shelves.json (the daily job reads it). They must match.
const job: unknown = JSON.parse(readFileSync(new URL('../../../scripts/skill-shelves.json', import.meta.url), 'utf8'));

describe('default shelves', () => {
  it('are the same list the daily skills job reads', () => {
    expect(DEFAULT_SKILL_SOURCES).toEqual(job);
  });
});
