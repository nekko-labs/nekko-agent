import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ImageModeControls } from './ImageModeControls.js';
import { PHOTO_SHAPES } from './photoStage.js';
import type { Session } from '@nekko-agent/shared';

describe('simple photo controls', () => {
  it('shows the frame, then the few choices, with the numbers behind More', () => {
    const html = renderToStaticMarkup(<ImageModeControls session={{ id: 's', imageParams: {} } as Session} onChange={() => {}} busy={false} />);
    expect(html).toContain('data-configurations-panel="photo"');
    expect(html).toContain('aria-label="Image model"');
    expect(html.indexOf('data-stage-frame')).toBeLessThan(html.indexOf('data-config-shape'));
    expect(html).toContain('1:1');
    expect(html).toMatch(/aria-checked="true"[^>]*>(<[^>]+>)*Standard/);
    expect(html).not.toContain('data-configurations-trigger');
    expect(html).toContain('data-photo-advanced');
    expect(html).not.toContain('type="number"');
    expect(html).not.toContain('config-panel-scroll');
  });
  it('follows the photo in the box: an edit takes its shape, a clip starts from it', () => {
    const render = (kind: 'photo' | 'video', photos: string[]) => {
      const nothing = () => {};
      return renderToStaticMarkup(<ImageModeControls session={{ id: 's' } as Session} onChange={nothing} busy={false} kind={kind}
        stage={{ photos, onAdd: nothing, onRemove: nothing, onFirst: nothing, onPreview: nothing, onStarter: nothing, onGetEditModel: nothing }} />);
    };
    const edit = render('photo', ['data:image/png;base64,AA']);
    expect(edit).toContain('aria-label="Remove the photo"');
    expect(edit).toContain('>Background<');
    expect(edit).not.toContain('data-config-shape');
    const words = render('video', []);
    expect(words).toContain('data-clip-length="2"');
    expect(words).toContain('data-config-shape');
    expect(words).not.toContain('data-stage-starters');
    expect(render('video', ['data:image/png;base64,AA'])).toContain('>Slow zoom<');
    // Video has no sampling settings of its own.
    expect(words).not.toContain('data-photo-advanced');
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
