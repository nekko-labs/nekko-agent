import { describe, expect, it, vi } from 'vitest';
import './tests/browserGlobals.js';
import { liveStore } from './tests/liveStore.js';
import { renderApp } from './tests/renderApp.js';

vi.mock('./store.js', (original) => liveStore(original as never));

const keys = (html: string) => [...html.matchAll(/data-rail-item="([^"]+)"/g)].map((m) => m[1]);
/** The rail's own rows, and each group's rows in its sub-panel, as `data-rail-item` keys. */
const rail = (html: string) => {
  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  const [rows, sub] = nav.split('class="rail-sub"');
  return { rows: keys(rows), ...Object.fromEntries(sub.split('data-rail-sub="').slice(1).map((part) => [part.slice(0, part.indexOf('"')), keys(part)])) };
};

describe('rail groups (Code and Extras)', () => {
  it('keeps each group in a closed sub-panel beside the rail, with Models above Code', async () => {
    const html = await renderApp({});
    expect(rail(html)).toEqual({
      rows: ['command', 'artifacts', 'models', 'code', 'more', 'settings'],
      code: ['git', 'workflows'],
      more: ['skills', 'connectors', 'plugins'],
    });
    expect(html).toMatch(/aria-label="Extras" aria-expanded="false"[^>]*data-rail-item="more"/);
    // Closed, nothing in it can take focus or be read out.
    expect(html).toContain('<div class="rail-sub-panel" inert="">');
  });

  it('lights a group\'s head, and its row, when one of its pages is open', async () => {
    const html = await renderApp({}, 'git');
    // Agents, Library, Models, then Code: the tile sits on the fourth row.
    expect(html).toMatch(/class="rail-indicator"[^>]*style="--i:3;/);
    expect(html).toMatch(/aria-current="page" data-rail-item="git"/);
  });

  it('leaves out hidden items and a group with nothing left, but never Agents or Settings', async () => {
    const html = await renderApp({ sidebarViews: { git: false, workflows: false, connectors: false, plugins: false, command: false, settings: false } });
    expect(rail(html)).toEqual({ rows: ['command', 'artifacts', 'models', 'more', 'settings'], more: ['skills'] });
  });

  it('shows Fleet under Extras only with its experimental switch on', async () => {
    expect(rail(await renderApp({ experimental: { fleet: true } }))).toMatchObject({ more: ['skills', 'connectors', 'plugins', 'fleet'] });
  });
});

describe('rail sub-panel motion', async () => {
  const { cssRule, stylesheet } = await import('./tests/css.js');
  const styles = stylesheet('styles.css');
  it('slides by transform alone, and only fades under reduced motion', () => {
    expect(cssRule(styles, '.rail-sub-panel').transform).toBe('translateX(-100%)');
    expect(cssRule(styles, '.rail-sub[data-open] .rail-sub-panel').transform).toBe('none');
    expect(cssRule(styles, '.rail-sub-panel', { media: 'prefers-reduced-motion: reduce' })).toMatchObject({ transform: 'none', opacity: '0' });
  });
});
