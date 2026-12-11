import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_WALL_STATE } from '../commandWall.js';
import { liveStore } from '../tests/liveStore.js';
vi.mock('../store.js', (original) => liveStore(original as never));
vi.mock('./ScreensControl.js', () => ({ ScreensControl: ({ embedded }: { embedded: boolean }) => <div data-embedded={embedded} /> }));
import { WallViewMenu, WallViewOptions } from './WallViewMenu.js';

describe('View options', () => {
  it('uses a quiet toolbar trigger with an illustrated current layout', () => {
    const html = renderToStaticMarkup(<WallViewMenu wall={DEFAULT_WALL_STATE} setWall={() => {}} />);
    expect(html).toContain('class="wall-view-trigger"');
    expect(html).toContain('class="wall-view-icon"');
    expect(html).toContain('View: Single agent');
    expect(html).not.toContain('btn-outline');
    expect(html).toContain('aria-haspopup="dialog"');
  });
  it('explains both layouts with decorative previews and native radio inputs', () => {
    const html = renderToStaticMarkup(<WallViewOptions wall={DEFAULT_WALL_STATE} setWall={() => {}} />);
    expect(html).toContain('Workspace view');
    // #2355: no subtitles; each shortcut sits on its label's line.
    expect(html).not.toContain('One chat at a time');
    expect(html).not.toContain('Chats side by side');
    expect(html).toMatch(/<span class="wall-view-choice__label"><strong>Single agent<\/strong><kbd>[^<]*Shift\+1<\/kbd><\/span>/);
    expect(html).toMatch(/<span class="wall-view-choice__label"><strong>Multi-agent<\/strong><kbd>[^<]*Shift\+2<\/kbd><\/span>/);
    expect(html.match(/class="wall-view-preview"/g)).toHaveLength(2);
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toContain('role="switch"');
  });
  it('links to What shows instead of a Detailed switch, and keeps the settings customization button', () => {
    const html = renderToStaticMarkup(<WallViewOptions wall={DEFAULT_WALL_STATE} setWall={() => {}} />);
    expect(html).not.toContain('data-view-interface-detail');
    expect(html).not.toContain('Detailed interface');
    expect(html).toMatch(/Choose which parts of a chat show in <button[^>]*data-view-what-shows[^>]*>What shows<\/button>/);
    expect(html).toContain('view-customize');
    expect(html).not.toContain('mode-seg');
  });
  it.each(['focus', 'grid', 'fixed'] as const)('keeps layout and snap semantics in %s', mode => {
    const wall = { ...DEFAULT_WALL_STATE, snap: true, layout: { ...DEFAULT_WALL_STATE.layout, mode: mode === 'fixed' ? 'grid' as const : mode, fixedGrid: mode === 'fixed' } };
    const html = renderToStaticMarkup(<WallViewOptions wall={wall} setWall={() => {}} />);
    expect(html).toContain('Single agent');
    expect(html).toContain('Multi-agent');
    expect(html).toContain('Shift+1');
    expect(html).toContain('Shift+2');
    expect(html).toContain('data-embedded="true"');
    const snap = html.match(/<input[^>]*data-view-snap[^>]*>/)![0];
    expect(snap).toContain('checked=""');
    expect(snap.includes('disabled=""')).toBe(mode !== 'grid');
    expect(html).not.toContain('Focused');
    expect(html).not.toContain('Dynamic');
  });
});

describe('Profiles in the View menu (profiles slice 2)', () => {
  const work = { id: 'p_work00000000', name: 'Work', color: 2, icon: { kind: 'cat' as const, id: 'x' }, createdAt: 1 };
  const home = { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat' as const, id: 'x' }, createdAt: 0 };
  it('is hidden until profiles are on and there are two of them', async () => {
    const { useStore } = await import('../store.js');
    useStore.setState({ settings: { experimental: { profiles: true }, profiles: [home] } as never });
    expect(renderToStaticMarkup(<WallViewOptions wall={DEFAULT_WALL_STATE} setWall={() => {}} />)).not.toContain('data-wall-profile-view');
    useStore.setState({ settings: { experimental: { profiles: false }, profiles: [home, work] } as never });
    expect(renderToStaticMarkup(<WallViewOptions wall={DEFAULT_WALL_STATE} setWall={() => {}} />)).not.toContain('data-wall-profile-view');
  });
  it('offers All profiles, Grouped and each profile, and says what one profile does to new agents', async () => {
    const { useStore } = await import('../store.js');
    useStore.setState({ settings: { experimental: { profiles: true }, profiles: [home, work], activeProfileId: home.id } as never });
    const all = renderToStaticMarkup(<WallViewOptions wall={DEFAULT_WALL_STATE} setWall={() => {}} />);
    expect(all).toContain('data-wall-profile-view');
    expect(all).toMatch(/data-profile-view="all"[^>]*checked/);
    expect(all).toContain('data-profile-view="grouped"');
    expect(all).toContain(`data-profile-view="${work.id}"`);
    expect(all).toContain('Agents from every profile, mixed.');
    const one = renderToStaticMarkup(<WallViewOptions wall={{ ...DEFAULT_WALL_STATE, profileView: work.id }} setWall={() => {}} />);
    expect(one).toContain('Only Work&#x27;s agents. New agents here go to Work.');
    // A deleted profile's view falls back to All profiles.
    const gone = renderToStaticMarkup(<WallViewOptions wall={{ ...DEFAULT_WALL_STATE, profileView: 'p_deleted' }} setWall={() => {}} />);
    expect(gone).toMatch(/data-profile-view="all"[^>]*checked/);
  });
});
