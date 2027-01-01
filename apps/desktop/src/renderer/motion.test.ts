// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyReduceMotion, reducedMotion, reducedMotionQuery } from './motion.js';

const os = (matches: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never;
};

afterEach(() => applyReduceMotion('system'));

describe('reduced motion', () => {
  it('follows the OS when the setting is Match system', () => {
    os(false);
    applyReduceMotion('system');
    expect(reducedMotion()).toBe(false);
    os(true);
    expect(reducedMotion()).toBe(true);
    expect(document.documentElement.dataset.reduceMotion).toBeUndefined();
  });

  it('reduces when the setting is Always, even with the OS off', () => {
    os(false);
    applyReduceMotion('always');
    expect(reducedMotion()).toBe(true);
    expect(document.documentElement.dataset.reduceMotion).toBe('always');
  });

  it('never undoes an OS request: unset still follows the OS', () => {
    os(true);
    applyReduceMotion(undefined);
    expect(reducedMotion()).toBe(true);
  });

  it('tells live listeners when the setting changes, and stops once removed', () => {
    os(false);
    const query = reducedMotionQuery();
    const heard = vi.fn();
    query.addEventListener('change', heard);
    applyReduceMotion('always');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(query.matches).toBe(true);
    query.removeEventListener('change', heard);
    applyReduceMotion('system');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
