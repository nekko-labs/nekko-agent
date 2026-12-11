import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { GfIcon } from './gentleface-icons.js';
import { GENTLEFACE_MOTION } from './gentleface-motion-assets.js';
import { FolderIcon, GaugeIcon, InfoIcon, LockIcon, SendIcon, ServerIcon, TerminalIcon } from './icons.js';

describe('Gentleface controls', () => {
  it('wires shared app exports to actual animated SVGs, not just static weight swaps', () => {
    for (const Icon of [FolderIcon, GaugeIcon, InfoIcon, LockIcon, SendIcon, ServerIcon, TerminalIcon]) {
      const html = renderToStaticMarkup(<Icon className="h-4 w-4" />);
      expect(html).toContain('gf-icon-motion');
      expect(html).toContain('<animate');
      expect(html).not.toContain('gf-icon-solid');
    }
  });

  it('preserves sizing, inherited color and optional accessible titles', () => {
    const html = renderToStaticMarkup(<GfIcon name="send" title="Send message" className="h-4 w-4" />);
    expect(html).toContain('gf-icon h-4 w-4');
    expect(html).toContain('stroke="currentColor"');
    expect(html).toContain('role="img"');
    expect(html).toContain('Send message');
    expect(renderToStaticMarkup(<GfIcon name="send" />)).toContain('aria-hidden="true"');
  });

  it('animates the locally moved glyphs without replacing their licensed artwork', () => {
    for (const name of ['shield-question', 'brain-circuit', 'brain-gear', 'x', 'minus'] as const) {
      const html = renderToStaticMarkup(<GfIcon name={name} />);
      expect(html).toContain('gf-icon-motion');
      expect(html).toContain('<animateTransform');
      expect(html).toContain('fill="currentColor" stroke="none"');
      expect(html).not.toContain('gf-icon-solid');
    }
  });

  it('turns only the gear of brain-gear, about its hub, landing one tooth on', () => {
    const html = renderToStaticMarkup(<GfIcon name="brain-gear" />);
    const [brain, gear] = html.split('<g><animateTransform');
    expect(brain).toContain('<path d="M8.5 3C');
    expect(brain).not.toContain('M15.573 9.587');
    expect(gear).toContain('values="0 11.5 11.5;68 11.5 11.5;57 11.5 11.5;60 11.5 11.5"');
    expect(gear).toContain('<path d="M15.573 9.587');
    // Still, line and solid all draw the full upstream glyph.
    const still = renderToStaticMarkup(<GfIcon name="brain-gear" still />);
    expect(still).toContain('M8.5 3C');
    expect(still).toContain('M15.573 9.587');
  });

  it('bundles the 0.6.0 glyphs as line and solid artwork in the inherited colour', () => {
    for (const name of ['search', 'keyboard', 'palette', 'cloud', 'puzzle', 'sparkles'] as const) {
      const html = renderToStaticMarkup(<GfIcon name={name} />);
      expect(html, name).toContain('gf-icon-line');
      expect(html, name).toContain('gf-icon-solid');
      expect(html, name).toContain('fill="currentColor"');
      expect(html, name).not.toMatch(/<script|<foreignObject|\bon\w+=|(?:href|src)=/i);
    }
  });

  it('keeps the previously unused helpers wired to real semantic controls', () => {
    const controls = {
      'components/ModePanel.tsx': ['BrainCircuitIcon', 'ShieldQuestionIcon'],
      'components/PaneFrame.tsx': ['ArchiveIcon'],
      'components/cloud/AccountSettings.tsx': ['LogOutIcon'],
      'components/RemoteAccess.tsx': ['RouterIcon', 'LogOutIcon'],
      'views/WorkflowsView.tsx': ['WorkflowIcon'],
      'components/MonitorsDock.tsx': ['GfCloseIcon', 'GfMinusIcon'],
      'components/engine/Engines.tsx': ['GfDownloadIcon'],
    };
    for (const [file, icons] of Object.entries(controls)) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const icon of icons) expect(source, file).toContain('<' + icon);
    }
  });

  it('embeds only self-contained trusted SVG motion with valid one-shot intervals', () => {
    expect(Object.keys(GENTLEFACE_MOTION)).toHaveLength(21);
    for (const { svg, frames } of Object.values(GENTLEFACE_MOTION)) {
      expect(svg).toMatch(/^<svg\s/);
      expect(svg).not.toMatch(/<script|<foreignObject|\bon\w+=|(?:href|src)="(?:https?:|data:|javascript:)/i);
      expect(frames[0]).toBeGreaterThanOrEqual(0);
      expect(frames[1]).toBeGreaterThan(frames[0]);
    }
  });
});
