import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { cssRule, cssValue, stylesheet } from '../tests/css.js';
import { DEFAULT_WALL_STATE, sanitizeMonitorsDock } from '../commandWall.js';
vi.mock('../store.js', () => ({ useStore: (select: (s: unknown) => unknown) => select({ settings: {} }) }));
vi.mock('../simpleMode.js', async (original) => ({ ...(await original<object>()), useShown: () => true }));
vi.mock('../useLimits.js', () => ({ useProviderLimitsPortfolio: () => ({ byToken: {}, answered: new Set() }) }));
vi.mock('./AutomationsPane.js', () => ({ AutomationsPane: () => null }));
vi.mock('./ResourceMonitor.js', () => ({ MonitorComputerSwitch: () => null, useWatchedComputer: () => null, useMonitors: () => ({}), useResourceSample: () => ({ system: null, gpu: null }) }));
import { MonitorsDock } from './MonitorsDock.js';

function render(side: string) {
  const dock = sanitizeMonitorsDock({ side, monitorOrder: ['budget', 'hardware', 'automations'], panels: { automations: true, utilization: false }, minimized: { budget: true } });
  return renderToStaticMarkup(<MonitorsDock state={{ ...DEFAULT_WALL_STATE, dock }} setState={vi.fn()} tasks={[]} running={new Set()} now={0} sessions={[]} providers={[]} usage={null} onOpenChat={vi.fn()} onOpenModels={vi.fn()} />);
}

describe('dock reorder headers', () => {
  it.each(['left', 'right'])('renders saved order and accessible draggable headers on the %s', side => {
    const html = render(side);
    expect(html.indexOf('aria-label="Hardware monitor"')).toBeGreaterThan(-1);
    // A saved Automations monitor became Running, in its place after Hardware.
    expect(html.indexOf('aria-label="Hardware monitor"')).toBeLessThan(html.indexOf('aria-label="Running monitor"'));
    expect(html).not.toContain('aria-label="Insights monitor"');
    expect(html).not.toContain('aria-label="Vitals monitor"');
    expect(html).toContain('draggable="true" tabindex="0"');
    expect(html).toContain('Hardware monitor header; use Alt+ArrowUp or Alt+ArrowDown to reorder');
    expect(html).toContain('aria-label="Expand Budget monitor"');
    expect(html).not.toContain('aria-label="Budget monitor"');
    expect(html).toContain('aria-label="Minimize Hardware monitor"');
  });
  it('boxes only the dock\'s own controls: header icons and the Running monitor\'s chat links stay quiet', () => {
    expect(render('right')).toContain('data-running-monitor');
    const css = stylesheet('components/monitorsDock.css');
    // The catch-all once outranked the header's quieter rule (#3025), so it leaves these out itself, inside :where() so it
    // still loses to the dock's narrower rules (Budget's range buttons, text buttons).
    const boxed = cssValue('.monitors-dock button:not(.quiet-switch):where(:not(.monitors-dock__toggle, .monitors-dock__monitor-header button, .monitors-dock__app button, .monitors-dock__icon-action, .running-monitor__link, .simulator-rows button, .monitors-computer-switch button))');
    expect(cssRule(css, boxed)).toMatchObject({ border: '1px solid var(--line)' });
    expect(cssRule(css, '.monitors-dock__monitor-header button')).toMatchObject({ border: '0', background: 'transparent' });
    // Local models' Settings and Load icons are quiet too.
    expect(cssRule(css, '.monitors-dock button.monitors-dock__icon-action')).toMatchObject({ border: '0', background: 'transparent' });
  });
  it('shows no landing zone until a panel is lifted, and styles the zone and the lifted panel', () => {
    const html = render('right');
    expect(html).not.toContain('monitors-dock__landing');
    expect(html).toContain('data-monitor="hardware"');
    const css = stylesheet('components/monitorsDock.css');
    // The zone opens on a 0fr to 1fr grid row (no height tween); its span is the panel's height plus one gap.
    // minmax(0, ...): a bare 0fr keeps the zone's full height, spreading every gap while dragging.
    expect(cssRule(css, '.monitors-dock__landing')['grid-template-rows']).toBe('minmax(0,0fr)');
    expect(cssRule(css, '.monitors-dock__landing[data-open]')['grid-template-rows']).toBe('minmax(0,1fr)');
    expect(cssRule(css, '.monitors-dock__landing > span')).toMatchObject({ height: 'var(--landing-height)', 'margin-bottom': '8px' });
    expect(Object.values(cssRule(css, '.monitors-dock__landing > span')).join(' ')).toMatch(/\bdashed\b/);
    expect(cssRule(css, '.monitors-dock__monitor[data-monitor-lifted]').display).toBe('none');
  });
  // Source pin, pending a monitors-dock e2e journey: the lift starts on a timer
  // after dragstart and the zones are page state, which a server render never
  // reaches; placeMonitor itself is unit-tested in monitorOrder.test.ts.
  it('opens a landing zone per slot while dragging and flies the panel into it on drop (source pin)', () => {
    const source = readFileSync(new URL('./MonitorsDock.tsx', import.meta.url), 'utf8');
    expect(source).toMatch(/<LandingZone open=\{slot === restIndex\} height=\{lift\.height\} \/>/);
    expect(source).toMatch(/placeMonitor\(s\.dock\.monitorOrder, key, anchor\.key, where\)/);
    expect(source).toMatch(/node\.animate\(\[/);
  });
  it.each(['top', 'bottom'])('does not expose vertical reorder controls on the %s', side => {
    const html = render(side);
    expect(html).not.toContain('draggable="true"');
    expect(html).not.toContain('Alt+ArrowUp');
  });
});
