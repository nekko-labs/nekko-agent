import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { screenPhoneCall } from './phone-access.js';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/voice-lists.json', import.meta.url), 'utf8')) as {
  settings: { name: string; voice: unknown; ok: boolean }[];
  interpret: { value: unknown; ok: boolean }[];
};
const passes = (channel: string, args: unknown[]) => {
  try { screenPhoneCall(channel, args); return true; } catch { return false; }
};

describe('what a phone may save for voice', () => {
  it.each(fixture.settings)('$name: $ok', ({ voice, ok }) => {
    expect(passes('settings:update', [{ voice }])).toBe(ok);
  });
  it.each(fixture.interpret)('translates between $value: $ok', ({ value, ok }) => {
    expect(passes('session:setOptions', ['s_1', { interpret: value }])).toBe(ok);
  });
});
