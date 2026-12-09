import { describe, expect, it } from 'vitest';
import { nextDevLinkPhase, pageUnderFolder, restartRequest, staticFallbackPath, startProgress, START_GIVE_UP_MS, type DevLinkPhase } from './previewLiveness.js';

const live = (path: string) => ({ url: `http://localhost:5173${path}` });

describe('staticFallbackPath', () => {
  const known = ['C:/work/app/src/main.tsx', 'C:/work/nekko-designs/checkout-design.html', 'C:/work/site/index.html', 'C:/work/site/docs/index.html'];
  it('finds the file a link path names', () => {
    expect(staticFallbackPath(live('/checkout-design.html'), known)).toBe('C:/work/nekko-designs/checkout-design.html');
    expect(staticFallbackPath(live('/nekko-designs/checkout-design.html?x=1#top'), known)).toBe('C:/work/nekko-designs/checkout-design.html');
  });
  it('reads a folder link, and the root, as an index.html the chat made', () => {
    expect(staticFallbackPath(live('/docs/'), known)).toBe('C:/work/site/docs/index.html');
    expect(staticFallbackPath(live('/docs'), known)).toBe('C:/work/site/docs/index.html');
    expect(staticFallbackPath(live('/'), known.slice(0, 3))).toBe('C:/work/site/index.html');
  });
  it('never guesses from a route the chat made no file for', () => {
    expect(staticFallbackPath(live('/pricing'), known)).toBeNull();
    expect(staticFallbackPath(live('/other.html'), known)).toBeNull();
    expect(staticFallbackPath(live('/checkout-design.html'), [])).toBeNull();
    expect(staticFallbackPath({ url: 'not a url' }, known)).toBeNull();
  });
  it('prefers the newest file the chat touched, and ignores a name that only ends the same way', () => {
    expect(staticFallbackPath(live('/index.html'), ['C:/a/index.html', 'C:/b/index.html'])).toBe('C:/b/index.html');
    expect(staticFallbackPath(live('/x.html'), ['C:/a/prefix-x.html'])).toBeNull();
  });
});

describe('nextDevLinkPhase', () => {
  const step = (phase: DevLinkPhase, up: boolean) => nextDevLinkPhase(phase, { type: 'probed', up });
  it('is up when it answers and down when it does not', () => {
    expect(step('checking', true)).toBe('up');
    expect(step('checking', false)).toBe('down');
    expect(step('up', false)).toBe('down');
    expect(step('down', true)).toBe('up');
  });
  it('waits while starting, however often it is probed, and ends when it answers', () => {
    expect(step('starting', false)).toBe('starting');
    expect(step('starting', true)).toBe('up');
  });
  it('only a click starts the wait, never a probe', () => {
    expect(nextDevLinkPhase('down', { type: 'asked' })).toBe('starting');
    expect(nextDevLinkPhase('gave-up', { type: 'asked' })).toBe('starting');
    expect(nextDevLinkPhase('up', { type: 'asked' })).toBe('up');
    expect(nextDevLinkPhase('checking', { type: 'asked' })).toBe('checking');
  });
  it('gives up after three minutes, and keeps a failed wait failed until it answers', () => {
    expect(nextDevLinkPhase('starting', { type: 'tick', elapsedMs: START_GIVE_UP_MS - 1 })).toBe('starting');
    expect(nextDevLinkPhase('starting', { type: 'tick', elapsedMs: START_GIVE_UP_MS })).toBe('gave-up');
    expect(step('gave-up', false)).toBe('gave-up');
    expect(nextDevLinkPhase('up', { type: 'tick', elapsedMs: START_GIVE_UP_MS })).toBe('up');
  });
});

describe('startProgress', () => {
  it('counts only steps that happened', () => {
    expect(startProgress('starting', true)).toMatchObject({ percent: 33 });
    expect(startProgress('starting', true).steps.map((s) => s.state)).toEqual(['done', 'current', 'waiting']);
    expect(startProgress('starting', false)).toMatchObject({ percent: 67 });
    expect(startProgress('starting', false).steps.map((s) => s.state)).toEqual(['done', 'done', 'current']);
    expect(startProgress('up', false).percent).toBe(100);
    expect(startProgress('down', false).percent).toBe(0);
  });
});

describe('restartRequest', () => {
  it('names the address and asks for the same command in the same folder', () => {
    const text = restartRequest('http://localhost:5173/pricing');
    expect(text).toContain('http://localhost:5173/pricing');
    expect(text).toMatch(/same command/);
    expect(text).not.toContain('\u2014');
  });
});

describe('pageUnderFolder', () => {
  it('names the page a link means under the chat folder', () => {
    expect(pageUnderFolder(live('/nekko-designs/checkout.html'))).toBe('nekko-designs/checkout.html');
    expect(pageUnderFolder(live('/docs/'))).toBe('docs/index.html');
    expect(pageUnderFolder(live('/docs/guide?x=1'))).toBe('docs/guide/index.html');
  });
  it('has nothing to look for at the root or on a way out of the folder', () => {
    expect(pageUnderFolder(live('/'))).toBeNull();
    expect(pageUnderFolder(live('/a/../../secret.html'))).not.toMatch(/\.\./);
    expect(pageUnderFolder({ url: 'not a url' })).toBeNull();
  });
});
