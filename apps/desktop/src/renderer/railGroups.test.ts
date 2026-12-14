import { describe, expect, it, vi } from 'vitest';
import './tests/browserGlobals.js';
import { liveStore } from './tests/liveStore.js';
import { renderApp } from './tests/renderApp.js';

vi.mock('./store.js', (original) => liveStore(original as never));

const keys = (html: string) => [...html.matchAll(/data-rail-item="([^"]+)"/g)].map((m) => m[1]);
const rail = (html: string) => keys(html.slice(html.indexOf('<nav'), html.indexOf('</nav>')));

describe('rail groups (Code and Extras)', () => {
  it('nests each group directly after its heading, closed and out of the tab order', async () => {
    const html = await renderApp({});
    expect(rail(html)).toEqual(['command', 'artifacts', 'models', 'code', 'git', 'workflows', 'more', 'skills', 'connectors', 'plugins', 'settings']);
    for (const id of ['code', 'more']) {
      expect(html).toContain(`aria-expanded="false" aria-controls="rail-${id}" data-rail-item="${id}"`);
      expect(html).toContain(`id="rail-${id}" class="rail-children" inert="" role="group"`);
    }
    expect(html).not.toContain('rail-sub-panel');
  });

  it('places one tile on the heading of the current page while collapsed', async () => {
    const html = await renderApp({}, 'git');
    expect(html).toMatch(/class="rail-indicator"[^>]*style="--i:3;/);
    expect(html).toMatch(/class="nav-item active rail-group-head"[^>]*data-rail-item="code"/);
    expect(html).not.toMatch(/aria-current="page" data-rail-item="git"/);
  });

  it('leaves out hidden items and a group with nothing left, but never Agents or Settings', async () => {
    const html = await renderApp({ sidebarViews: { git: false, workflows: false, connectors: false, plugins: false, command: false, settings: false } });
    expect(rail(html)).toEqual(['command', 'artifacts', 'models', 'more', 'skills', 'settings']);
  });

  it('shows Fleet under Extras only with its experimental switch on', async () => {
    expect(rail(await renderApp({ experimental: { fleet: true } }))).toEqual(['command', 'artifacts', 'models', 'code', 'git', 'workflows', 'more', 'skills', 'connectors', 'plugins', 'fleet', 'settings']);
  });
});

describe('rail section motion', async () => {
  const { cssRule, stylesheet } = await import('./tests/css.js');
  const styles = stylesheet('styles.css');
  it('collapses as one block and only fades under reduced motion', () => {
    expect(cssRule(styles, '.rail-children')['grid-template-rows']).toBe('1fr');
    expect(cssRule(styles, '.rail-children[inert]')['grid-template-rows']).toBe('0fr');
    expect(cssRule(styles, '.rail-children', { media: 'prefers-reduced-motion: reduce' }).transition).toMatch(/^opacity /);
  });
});
