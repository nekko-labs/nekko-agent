import { describe, expect, it } from 'vitest';
import { DECLINE_REASONS, downloadSize, parseWebTaskAsk, withDownloadRule } from './web-task.js';

describe('what a web task prompt is about', () => {
  it('reads each kind the engine sends', () => {
    expect(parseWebTaskAsk({ kind: 'task', goal: 'Get invoices', sites: ['fly.io'] })).toEqual({ kind: 'task', goal: 'Get invoices', sites: ['fly.io'] });
    expect(parseWebTaskAsk({ kind: 'stop', stop: 'pay', host: 'fly.io', step: 'click "Pay"', signedIn: false })).toEqual({ kind: 'stop', stop: 'pay', host: 'fly.io', step: 'click "Pay"', signedIn: false });
    expect(parseWebTaskAsk({ kind: 'download', name: 'a.pdf', host: 'fly.io', bytes: 10, safe: true, folder: '/x', rule: true })).toEqual({ kind: 'download', name: 'a.pdf', host: 'fly.io', bytes: 10, safe: true, folder: '/x', rule: true });
    expect(parseWebTaskAsk({ kind: 'sign_in', host: 'fly.io' })).toEqual({ kind: 'sign_in', host: 'fly.io' });
  });

  it('ignores what it does not know, so the plain prompt shows', () => {
    for (const bad of [undefined, null, 'task', {}, { kind: 'teleport' }, { kind: 'task', goal: 'x', sites: [] }, { kind: 'task', goal: 'x', sites: [1] }, { kind: 'stop', stop: 'bribe', host: 'a.com', step: 'x' }, { kind: 'download', name: 'a.pdf', host: 'a.com', bytes: -1, folder: '/x' }, { kind: 'sign_in', host: '' }]) {
      expect(parseWebTaskAsk(bad)).toBeUndefined();
    }
  });

  it('never offers a standing choice for a file that is not safe', () => {
    expect(parseWebTaskAsk({ kind: 'download', name: 'a.exe', host: 'fly.io', bytes: 1, safe: false, folder: '/x', rule: true })).toMatchObject({ rule: false });
  });

  it('has five reasons for a no', () => {
    expect(DECLINE_REASONS.map((r) => r.key)).toEqual(['not_asked', 'wrong_item', 'do_it_myself', 'not_now', 'no_trust']);
  });

  it('says sizes the way the prompt does', () => {
    expect(downloadSize(0)).toBe('');
    expect(downloadSize(900)).toBe('900 bytes');
    expect(downloadSize(120_000)).toBe('118 KB');
    expect(downloadSize(2_500_000)).toBe('2.4 MB');
  });

  it('adds a standing download choice without losing the others', () => {
    expect(withDownloadRule(undefined, 'safe', 'fly.io')).toEqual({ safeFiles: true });
    expect(withDownloadRule({ safeFiles: true, sites: ['vercel.com'] }, 'site', 'www.Fly.io')).toEqual({ safeFiles: true, sites: ['vercel.com', 'fly.io'] });
    expect(withDownloadRule({ sites: ['fly.io'] }, 'site', 'fly.io')).toEqual({ sites: ['fly.io'] });
  });
});
