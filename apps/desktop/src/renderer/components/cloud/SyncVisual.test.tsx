import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceKind, SyncVisual } from './SyncVisual.js';

const device = (i: number, label = `Computer ${i}`) => ({ id: `d${i}`, label, thisDevice: i === 1 });
const html = (phase: React.ComponentProps<typeof SyncVisual>['phase'], count = 3) => renderToStaticMarkup(<SyncVisual phase={phase} devices={Array.from({ length: count }, (_, i) => device(count - i))} />);

describe('SyncVisual', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('moves only while a sync runs', () => {
    expect(html('syncing')).toContain('is-moving');
    expect(html('syncing')).toContain('<animateMotion');
    for (const still of ['idle', 'off', 'error', 'awaiting-approval', 'signed-out', 'paused'] as const) expect(html(still), still).not.toContain('<animateMotion');
  });

  it('is still under reduced motion, even mid-sync', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
    expect(html('syncing')).not.toContain('<animateMotion');
  });

  it('joins each device to the cloud, this computer first, and counts the ones it leaves out', () => {
    const out = html('idle');
    expect(out.match(/class="sync-link"/g)).toHaveLength(3);
    expect(out.indexOf('Computer 1')).toBeLessThan(out.indexOf('Computer 3'));
    expect(html('idle', 6).match(/class="sync-link"/g)).toHaveLength(4);
    expect(html('idle', 6)).toContain('and 2 more');
  });

  it('shows the state', () => {
    expect(html('idle')).toContain('tone-ok');
    expect(html('error')).toContain('tone-error');
    expect(html('paused')).toContain('is-dim');
  });

  it('draws a device by its name', () => {
    expect(['Alex’s iPhone', 'MacBook Air', 'Studio PC', 'home-server', null].map(deviceKind)).toEqual(['phone', 'laptop', 'pc', 'server', 'pc']);
  });
});
