import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
vi.mock('../../settingsIndex.js', () => ({ openSettingsGroup: () => {} }));
import { FusionRow } from './FusionRow.js';

const base = { onToggle: () => {}, strategy: 'balanced' as const, onStrategy: () => {} };

describe('FusionRow (#4478)', () => {
  it('is a switch for this chat, off with no strategy shown', () => {
    const out = renderToStaticMarkup(<FusionRow {...base} active={false} subagents={<div data-test-subagents />} />);
    expect(out).toContain('role="switch" aria-checked="false" aria-label="Fusion for this chat"');
    expect(out).toContain('Off: this chat stays on the model above');
    expect(out).not.toContain('aria-label="Fusion strategy"');
    // Subagents apply to every chat, so they show with Fusion off too.
    expect(out).toContain('data-test-subagents');
    expect(out).toContain('Model tiers and routing settings');
  });
  it('shows the strategy under it while on', () => {
    const out = renderToStaticMarkup(<FusionRow {...base} active subagents={<div data-test-subagents />} />);
    expect(out).toContain('aria-checked="true"');
    expect(out).toContain('Routes each reply across your providers');
    expect(out).toContain('aria-label="Fusion strategy"');
    expect(out.indexOf('aria-label="Fusion strategy"')).toBeLessThan(out.indexOf('data-test-subagents'));
    expect(out.match(/type="radio"/g)).toHaveLength(5);
    expect(out).toContain('checked="" value="balanced"');
    expect(out).toContain('Capacity fallback</span>');
    expect(out).not.toContain('<select');
  });
  it('greys out and says why when the chat cannot route', () => {
    const out = renderToStaticMarkup(<FusionRow {...base} active={false} unavailable="Offline chats stay on this computer" />);
    expect(out).toMatch(/disabled=""/);
    expect(out).toContain('Offline chats stay on this computer');
  });
});
