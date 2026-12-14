import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { DEFAULT_WALL_STATE, loadWallState, parkedWallKey, toWallSetting, WALL_STATE_KEY } from '../commandWall.js';
import { WallLayoutSettings, wallLayoutPatch } from './WallLayoutSettings.js';

const settings = { commandWall: toWallSetting({ ...DEFAULT_WALL_STATE, autoAdd: false, layout: { mode: 'grid', rows: 3, cols: 4, fixedGrid: true } }) } as AppSettings;

describe('wall layout settings', () => {
  it('keeps the parked board only for the same profile and layout preferences', () => {
    const wall = settings.commandWall!;
    const original = parkedWallKey('a', wall);
    expect(parkedWallKey('a', structuredClone(wall))).toBe(original);
    expect(parkedWallKey('b', wall)).not.toBe(original);
    expect(parkedWallKey('a', { ...wall, autoAdd: true })).not.toBe(original);
    for (const patch of [{ fixedGrid: false }, { rows: 1 }, { cols: 2 }]) {
      expect(parkedWallKey('a', wallLayoutPatch(settings, patch).commandWall)).not.toBe(original);
    }
  });
  it('defaults subagent expansion off and reflects the saved choice', () => {
    const html = renderToStaticMarkup(<WallLayoutSettings settings={settings} update={() => {}} />);
    expect(html).toContain('Always expand subagents');
    expect(html).toContain('Off shows two until expanded.');
    expect(html).toMatch(/id="expand-subagents"[^>]*type="checkbox"/);
    expect(html).not.toMatch(/id="expand-subagents"[^>]*checked/);
    expect(renderToStaticMarkup(<WallLayoutSettings settings={{ ...settings, expandSubagents: true }} update={() => {}} />)).toMatch(/id="expand-subagents"[^>]*checked=""/);
  });
  it('leaves Single agent and Multi-agent to the View menu, and offers a Fixed grid toggle with bounded rows and columns', () => {
    const html = renderToStaticMarkup(<WallLayoutSettings settings={settings} update={() => {}} />);
    for (const gone of ['Wall layout', 'Focused', 'Dynamic', 'wall-layout-setting']) expect(html).not.toContain(gone);
    for (const label of ['Fixed grid', 'Grid rows', 'Grid columns', 'Multi-agent lays windows out']) expect(html).toContain(label);
    expect(html).toMatch(/id="wall-fixed-grid"[^>]*type="checkbox"[^>]*checked=""/);
    expect(html).toContain('<option value="3" selected="">3</option>');
    expect(html).toContain('<option value="4" selected="">4</option>');
    expect(html).not.toContain('<option value="7"');
  });
  it('disables rows and columns while Fixed grid is off', () => {
    const off = { commandWall: toWallSetting({ ...DEFAULT_WALL_STATE, layout: { mode: 'grid', rows: 3, cols: 4, fixedGrid: false } }) } as AppSettings;
    const html = renderToStaticMarkup(<WallLayoutSettings settings={off} update={() => {}} />);
    expect(html.match(/<select id="wall-grid-\w+"[^>]*disabled=""/g)).toHaveLength(2);
  });
  it('persists mode, Fixed grid and dimensions to the host payload and browser without losing other wall preferences', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const patch = wallLayoutPatch(settings, { rows: 6 }, storage);
    const loaded = loadWallState(storage, patch.commandWall);
    expect(loaded.layout).toEqual({ mode: 'grid', rows: 6, cols: 4, fixedGrid: true });
    expect(loaded.autoAdd).toBe(false);
    expect(values.has(WALL_STATE_KEY)).toBe(true);
    const free = wallLayoutPatch({ ...settings, ...patch }, { fixedGrid: false }, storage);
    expect(loadWallState(storage, free.commandWall).layout).toEqual({ mode: 'grid', rows: 6, cols: 4, fixedGrid: false });
    const focus = wallLayoutPatch({ ...settings, ...free }, { mode: 'focus' }, storage);
    expect(loadWallState(storage, focus.commandWall).layout).toEqual({ mode: 'focus', rows: 6, cols: 4, fixedGrid: false });
  });
});
