import { describe, expect, it, vi } from 'vitest';
import './tests/browserGlobals.js';
import { liveStore } from './tests/liveStore.js';
import { renderApp } from './tests/renderApp.js';

vi.mock('./store.js', (original) => liveStore(original as never));

/** The desktop rail's items, in order, as `data-rail-item` keys. */
const railItems = (html: string) => {
  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  return [...nav.matchAll(/data-rail-item="([^"]+)"/g)].map((m) => m[1]);
};

describe('rail groups (Code and More)', () => {
  it('draws Code and More as closed heads, with Skills, Connectors and Plugins inside More', async () => {
    localStorage.removeItem('nekko.railGroups');
    const html = await renderApp({});
    expect(railItems(html)).toEqual(['command', 'artifacts', 'code', 'models', 'more', 'settings']);
    expect(html).toMatch(/aria-expanded="false"[^>]*data-rail-item="code"/);
    expect(html).toMatch(/aria-expanded="false"[^>]*data-rail-item="more"/);
  });

  it('opens a group in place, its members right under its head', async () => {
    localStorage.setItem('nekko.railGroups', JSON.stringify({ code: true, more: true }));
    const html = await renderApp({});
    expect(railItems(html)).toEqual(['command', 'artifacts', 'code', 'git', 'workflows', 'models', 'more', 'skills', 'connectors', 'plugins', 'settings']);
    localStorage.removeItem('nekko.railGroups');
  });

  it('lights a closed group\'s head when one of its pages is open', async () => {
    localStorage.removeItem('nekko.railGroups');
    const html = await renderApp({}, 'git');
    // Agents, Library, then Code: the tile sits on the third row.
    expect(html).toMatch(/class="rail-indicator"[^>]*style="--i:2;/);
  });

  it('leaves out hidden items and a group with nothing left, but never Agents or Settings', async () => {
    localStorage.setItem('nekko.railGroups', JSON.stringify({ code: true, more: true }));
    const html = await renderApp({ sidebarViews: { git: false, workflows: false, connectors: false, plugins: false, command: false, settings: false } });
    expect(railItems(html)).toEqual(['command', 'artifacts', 'models', 'more', 'skills', 'settings']);
    localStorage.removeItem('nekko.railGroups');
  });

  it('shows Fleet under More only with its experimental switch on', async () => {
    localStorage.setItem('nekko.railGroups', JSON.stringify({ more: true }));
    expect(railItems(await renderApp({}))).not.toContain('fleet');
    const on = railItems(await renderApp({ experimental: { fleet: true } }));
    expect(on.slice(on.indexOf('more'))).toEqual(['more', 'skills', 'connectors', 'plugins', 'fleet', 'settings']);
    localStorage.removeItem('nekko.railGroups');
  });
});

describe('rail group motion', async () => {
  const { cssRule, stylesheet } = await import('./tests/css.js');
  const styles = stylesheet('styles.css');
  it('lets a group\'s rows arrive even in an unfocused window, and only fades them under reduced motion', () => {
    // The inactive-app pause would hold them at opacity 0 for good.
    expect(cssRule(styles, 'html[data-app-inactive] .rail .rail-child')['animation-play-state']).toBe('running !important');
    expect(cssRule(styles, '.rail .rail-child', { media: 'prefers-reduced-motion: reduce' })['animation-name']).toBe('inline-terminal-fade');
  });
});
