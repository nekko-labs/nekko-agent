import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ImageModeControls, PHOTO_SHAPES } from './ImageModeControls.js';
import type { Session } from '@nekko-agent/shared';

describe('simple photo controls', () => {
  it('holds the model as the panel\'s first row, then the shape, with no chip of its own', () => {
    const html = renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} busy={false} />);
    expect(html).toContain('data-configurations-panel="photo"');
    expect(html).toContain('aria-label="Image model"');
    expect(html.indexOf('data-config-persona="photo"')).toBeLessThan(html.indexOf('data-config-shape'));
    expect(html).toContain('1:1');
    expect(html).not.toContain('data-configurations-trigger');
    expect(html).not.toContain('data-photo-advanced-trigger');
    // Advanced is a row that expands inside the panel; its numbers wait until it is opened.
    expect(html).toContain('data-photo-advanced');
    expect(html).not.toContain('type="number"');
  });
  it('follows whether a photo is in the box: Create or Edit, From words or From a photo', () => {
    const photo = (kind: 'photo' | 'video', hasPhoto: boolean) => renderToStaticMarkup(<ImageModeControls session={{ id: 's' } as Session} onChange={() => {}} busy={false} kind={kind} hasPhoto={hasPhoto} />);
    expect(photo('photo', false)).toMatch(/aria-checked="true"[^>]*>(<[^>]+>)*Create/);
    expect(photo('photo', true)).toMatch(/aria-checked="true"[^>]*>(<[^>]+>)*Edit/);
    expect(photo('video', false)).toContain('From words');
    expect(photo('video', true)).toMatch(/aria-checked="true"[^>]*>(<[^>]+>)*From a photo/);
    // Video has no sampling settings of its own.
    expect(photo('video', false)).not.toContain('data-photo-advanced');
  });
  it('retains custom/previous dimensions rather than silently changing them', () => {
    const html = renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: { width: 1344, height: 768 } } as Session} onChange={() => {}} busy={false} />);
    expect(html).toContain('Custom · 1344×768');
    expect(html).toContain('data-size="1344x768"');
  });
  it('uses backend-supported dimensions with exact wide/tall proportions', () => {
    for (const shape of PHOTO_SHAPES) for (const n of shape.size.split('x').map(Number)) {
      expect(n % 64).toBe(0); expect(n).toBeGreaterThanOrEqual(256); expect(n).toBeLessThanOrEqual(2048);
    }
    const [w, h] = PHOTO_SHAPES.find(s => s.label === 'Wide')!.size.split('x').map(Number);
    expect(w / h).toBeCloseTo(16 / 9);
  });
  it('names every shape for where the picture goes', () => {
    for (const shape of PHOTO_SHAPES) expect(shape.uses.length).toBeGreaterThan(0);
    expect(PHOTO_SHAPES.find(s => s.label === 'Wide')!.uses).toContain('YouTube thumbnails');
    expect(PHOTO_SHAPES.find(s => s.label === 'Square')!.uses).toContain('Icons');
  });
  it('greys the panel while a turn runs', () => {
    const html = renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} busy />);
    expect(html).toContain('data-busy="true"');
    expect(html).toMatch(/data-photo-shape-option="1024x576"[^>]*>|disabled=""[^>]*data-photo-shape-option="1024x576"/);
  });
});
