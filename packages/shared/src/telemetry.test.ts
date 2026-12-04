import { describe, expect, it } from 'vitest';
import { supportCode, telemetryChoice } from './telemetry.js';

describe('telemetry choice', () => {
  it('gives a fresh random id each time it is turned on, and none when off', () => {
    const a = telemetryChoice(true);
    const b = telemetryChoice(true);
    expect(a.enabled).toBe(true);
    expect(a.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.installId).not.toBe(b.installId);
    expect(telemetryChoice(false)).toEqual({ enabled: false });
  });
});

describe('support code', () => {
  it('is the install id\'s first ten hex digits, as the engine makes it', () => {
    // The same vector as crates/nekkod/src/telemetry.rs.
    expect(supportCode('7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b')).toBe('7F3A9-0C21B');
    expect(supportCode(telemetryChoice(true).installId)).toMatch(/^[0-9A-F]{5}-[0-9A-F]{5}$/);
  });

  it('is null without a UUID', () => {
    expect(supportCode('i-1')).toBeNull();
    expect(supportCode(undefined)).toBeNull();
    expect(supportCode('zzzzzzzzzzzz')).toBeNull();
  });
});
