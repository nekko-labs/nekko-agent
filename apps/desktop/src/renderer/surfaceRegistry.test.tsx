import { describe, expect, it, vi } from 'vitest';
import './tests/browserGlobals.js';
import { liveStore } from './tests/liveStore.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { officialSurfaces, surfaceName } from '@nekko-agent/shared';
import { renderApp } from './tests/renderApp.js';
import { MissingSurface } from './components/MissingSurface.js';
vi.mock('./store.js', (original) => liveStore(original as never));

// The surface registry (#4332): it lists the rail pages, the page comes from it, and an id
// nobody registers draws a placeholder instead of nothing or a crash.
describe('surface registry in the shell', () => {
  it('lists the rail pages in the registry, in the rail order', async () => {
    const { RAIL_KEYS } = await import('./railItems.js');
    const { isRailGroup } = await import('./nav-order.js');
    expect(RAIL_KEYS.filter((k) => !isRailGroup(k))).toEqual(officialSurfaces('view', 'rail').map((s) => surfaceName(s.id)));
  });

  it('draws the page the registry names, and a placeholder for an unknown view', async () => {
    // Other pages load lazily, so a static render only shows their skeleton.
    expect(await renderApp({}, 'command')).toContain('data-view="CommandCenterView"');
    const missing = await renderApp({}, 'gone');
    expect(missing).toContain('data-missing-surface="view.gone"');
    expect(missing).toContain('Not in this version');
  });

  it("names the plugin a missing panel needs, with the way to turn it back on", () => {
    const html = renderToStaticMarkup(<MissingSurface id="com.example.gpu:wall" compact />);
    expect(html).toContain('This plugin is off or removed');
    expect(html).toContain('<code>com.example.gpu</code>');
    expect(html).toContain('Open Plugins');
  });
});
