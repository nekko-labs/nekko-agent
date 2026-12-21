import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SIMPLE_ITEMS } from '@nekko-agent/shared';

// The defaults, as a fresh install has them.
vi.mock('../simpleMode.js', async (original) => ({ ...(await original<object>()), useSimpleChoices: () => [{}, vi.fn()] }));
const { WhatShowsSettings } = await import('./WhatShowsSettings.js');

const desktop = SIMPLE_ITEMS.filter((i) => i.platforms.includes('desktop') && !i.fixed);

describe('What shows', () => {
  const html = renderToStaticMarkup(<WhatShowsSettings />);

  it('has one Show switch per desktop piece, and no Simple or Detailed choice', () => {
    expect(html.match(/role="switch"/g)).toHaveLength(desktop.length);
    for (const item of desktop) expect(html).toContain(`data-piece-row="${item.id}"`);
    for (const gone of ['Detailed only', 'Preview Simple', 'Preview Detailed', 'What Simple shows']) expect(html).not.toContain(gone);
    expect(html).toContain(`${desktop.filter((i) => i.default !== 'hide').length} of ${desktop.length} on`);
  });

  it('draws a sample chat with every chat piece in it', () => {
    expect(html).toContain('data-sample-chat');
    for (const item of desktop.filter((i) => i.area.startsWith('Chat'))) expect(html).toContain(`data-piece="${item.id}"`);
  });

  it('leaves hidden pieces out of the sample and keeps the shown ones', () => {
    expect(html).toMatch(/data-piece="stats" data-shown="false"/);
    // The sample has changes, a PR, a local model and agents at work, so contextual pieces have something to show.
    for (const id of ['changes', 'pr-status', 'agent-monitor']) expect(html).toMatch(new RegExp(`data-piece="${id}" data-shown="true"`));
  });

  it('groups the switches the way the sample reads, then the rest of the app', () => {
    const order = ['Header', 'Conversation', 'Elsewhere in the app'].map((label) => html.indexOf(`>${label}</h4>`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The message box is fixed: no switch for it, and its pieces are not in the sample as switchable.
    expect(html).not.toContain('>Message box</h4>');
    expect(html).not.toMatch(/data-piece="(model|effort|cost|privacy)"/);
  });
});
