import React from 'react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArtifactsColorIcon, AutomationsColorIcon, ModelsColorIcon, PluginsColorIcon } from './navIcons.js';
import { AutomationsIcon } from './automationsIcon.js';

// Hash the joined path data so recoloring cannot accidentally redraw upstream geometry.
const geometryHash = (html: string) => createHash('sha256').update(
  [...html.matchAll(/ d="([^"]+)"/g)].map(match => match[1]).join(''),
).digest('hex');

for (const { label, Icon, glyph, paths, hash, fills } of [
  { label: 'Library', Icon: ArtifactsColorIcon, glyph: 'grid', paths: 4,
    hash: 'f68a912f1b5cbd4f50e8d687ed31b20c54e615b3f783b32568b021ff049e5b2b', fills: ['#0ea5e9', '#38bdf8', '#fbbf24'] },
  { label: 'Models', Icon: ModelsColorIcon, glyph: 'brain-circuit', paths: 1,
    hash: '7e3277ea8b49e859f3caec60698731e75e0586234d54d1dd237151ccb5bd7a7e', fills: ['#8b5cf6'] },
  { label: 'Plugins', Icon: PluginsColorIcon, glyph: 'puzzle', paths: 1,
    hash: '5bac891fc00fd348f185d1b97c8aaeb2cc295a2eb7127756e26b70bb5c36c029', fills: ['#3b82f6'] },
]) {
  describe(label + ' navigation icon', () => {
    it('uses the exact Gentleface solid-round geometry at rail size in its existing palette', () => {
      const html = renderToStaticMarkup(<Icon className="rail-icon" />);
      expect(html).toContain('data-gentleface-icon="' + glyph + '"');
      expect(html).toContain('viewBox="0 0 16 16" width="22" height="22" class="rail-icon"');
      for (const fill of fills) expect(html).toContain('fill="' + fill + '"');
      expect(html).not.toContain('currentColor');
      expect(html).not.toMatch(/https?:|<image|<use|<script/);
      expect(html.match(/<path /g)).toHaveLength(paths);
      expect(geometryHash(html)).toBe(hash);
    });
  });
}

describe('Automations icon', () => {
  const read = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
  const color = renderToStaticMarkup(<AutomationsColorIcon className="rail-icon" />);
  /** The lines between the blocks, without spacing, so the three platforms' notations compare. */
  const lines = (path: string) => path.replace(/[\s,]/g, '').replace(/(\d)-/g, '$1 -').replace(/\s/g, '');

  it('is two blocks joined by two lines, teal then gold, at rail size', () => {
    expect(color).toContain('viewBox="0 0 24 24" width="22" height="22"');
    expect(color).toContain('class="rail-icon" data-icon="automations"');
    expect([...color.matchAll(/<rect[^>]*fill="([^"]+)"/g)].map((m) => m[1])).toEqual(['#14b8a6', '#fbbf24']);
    expect(color.match(/<path [^>]*stroke="#14b8a6"/g)).toHaveLength(2);
    expect(color).not.toContain('currentColor');
  });

  it('has a one-colour version that follows the text', () => {
    const mono = renderToStaticMarkup(<AutomationsIcon />);
    expect(mono).toContain('currentColor');
    expect(mono).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it('is the same drawing and colours on both phones', () => {
    const drawn = lines([...color.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]).join(''));
    const ios = read('apps/ios/App/Assets.xcassets/PanelIcons/nav-automations.imageset/nav-automations.svg');
    const android = read('apps/android/app/src/main/res/drawable/panel_nav_automations.xml');
    expect(lines(ios.match(/ d="([^"]+)"/)![1])).toBe(drawn);
    expect(lines(android.match(/pathData="([^"]+)" android:strokeColor/)![1])).toBe(drawn);
    for (const copy of [ios, android]) for (const fill of ['14b8a6', 'fbbf24']) expect(copy.toLowerCase()).toContain(fill);
  });

  it('draws itself once on hover, and stays still under Reduce Motion', () => {
    const css = read('apps/desktop/src/renderer/styles.css');
    expect(css).toMatch(/@media \(hover: hover\) and \(prefers-reduced-motion: no-preference\) \{\s*:is\(\.nav-item, \.settings-nav-item\):hover \{\s*\.icon-draw \{[^}]*200ms/);
    expect(css).not.toMatch(/icon-(draw|land) [^;]*infinite/);
  });
});

it('rotates the Models glyph clockwise around its center without rotating the rail SVG', () => {
  const html = renderToStaticMarkup(<ModelsColorIcon />);
  expect(html).toContain('<path transform="rotate(90 8 8)"');
  expect(html).not.toMatch(/<svg[^>]*transform=/);
});
