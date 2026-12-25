import { describe, expect, it, vi } from 'vitest';
import './tests/browserGlobals.js';
import { liveStore } from './tests/liveStore.js';
import { renderApp } from './tests/renderApp.js';

vi.mock('./store.js', (original) => liveStore(original as never));

const keys = (html: string) => [...html.matchAll(/data-rail-item="([^"]+)"/g)].map((m) => m[1]);
const rail = (html: string) => keys(html.slice(html.indexOf('<nav'), html.indexOf('</nav>')));

const { useStore } = await import('./store.js');

describe('rail groups (Code) and Fleet', () => {
  it('nests the group directly after its heading, closed and out of the tab order', async () => {
    const html = await renderApp({});
    expect(rail(html)).toEqual(['command', 'workflows', 'artifacts', 'models', 'code', 'git', 'plugins', 'settings']);
    expect(html).toContain('aria-expanded="false" aria-controls="rail-code" data-rail-item="code"');
    expect(html).toContain('id="rail-code" class="rail-children" inert="" role="group"');
    expect(html).not.toContain('rail-sub-panel');
  });

  it('places one tile on the heading of the current page while collapsed', async () => {
    const html = await renderApp({}, 'git');
    expect(html).toMatch(/class="rail-indicator"[^>]*style="--i:4;/);
    expect(html).toMatch(/class="nav-item active rail-group-head"[^>]*data-rail-item="code"/);
    expect(html).not.toMatch(/aria-current="page" data-rail-item="git"/);
  });

  it('leaves out hidden items and a group with nothing left, but never Agents or Settings', async () => {
    const html = await renderApp({ sidebarViews: { git: false, workflows: false, plugins: false, command: false, settings: false } });
    expect(rail(html)).toEqual(['command', 'artifacts', 'models', 'settings']);
  });

  it('gives Automations its own row, for a default sidebar, an arranged one and one with Code hidden', async () => {
    const html = await renderApp({}, 'workflows');
    expect(html).toMatch(/class="rail-indicator"[^>]*style="--i:1;/);
    expect(html).toMatch(/aria-current="page" data-rail-item="workflows"/);
    const arranged = { navOrder: ['models', 'command', 'code', 'workflows', 'git', 'artifacts', 'plugins', 'settings'], navOrderVersion: 8 };
    expect(rail(await renderApp(arranged))).toEqual(['models', 'command', 'code', 'git', 'workflows', 'artifacts', 'plugins', 'settings']);
    expect(rail(await renderApp({ sidebarViews: { code: false } }))).toEqual(['command', 'workflows', 'artifacts', 'models', 'plugins', 'settings']);
  });

  it('shows Fleet right below Plugins once the account has a fleet, or with its experimental switch on', async () => {
    const withFleet = ['command', 'workflows', 'artifacts', 'models', 'code', 'git', 'plugins', 'fleet', 'settings'];
    expect(rail(await renderApp({ experimental: { fleet: true } }))).toEqual(withFleet);
    useStore.setState({ hasFleet: true });
    try {
      expect(rail(await renderApp({}))).toEqual(withFleet);
      expect(rail(await renderApp({ sidebarViews: { fleet: false } }))).not.toContain('fleet');
    } finally { useStore.setState({ hasFleet: false }); }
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
