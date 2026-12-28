import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { DEFAULT_WALL_STATE, loadWallState, parkedWallKey, toWallSetting, WALL_STATE_KEY } from '../commandWall.js';
import { WallLayoutSettings, wallLayoutPatch } from './WallLayoutSettings.js';

const settings = { commandWall: toWallSetting({ ...DEFAULT_WALL_STATE, autoAdd: false, layout: { mode: 'grid', fixedGrid: true } }) } as AppSettings;

describe('wall layout settings', () => {
  it('keeps the parked board only for the same profile and layout preferences', () => {
    const wall = settings.commandWall!;
    const original = parkedWallKey('a', wall);
    expect(parkedWallKey('a', structuredClone(wall))).toBe(original);
    expect(parkedWallKey('b', wall)).not.toBe(original);
    expect(parkedWallKey('a', { ...wall, autoAdd: true })).not.toBe(original);
    for (const patch of [{ fixedGrid: false }, { mode: 'focus' as const }]) {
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
  it('leaves Single agent and Multi-agent to the View menu, and offers Fixed grid without asking for its size', () => {
    const html = renderToStaticMarkup(<WallLayoutSettings settings={settings} update={() => {}} />);
    for (const gone of ['Grid rows', 'Grid columns', '<select', 'Wall layout', 'Focused', 'Dynamic', 'wall-layout-setting']) expect(html).not.toContain(gone);
    for (const label of ['Fixed grid', 'Multi-agent lays windows out']) expect(html).toContain(label);
    expect(html).toMatch(/id="wall-fixed-grid"[^>]*type="checkbox"[^>]*checked=""/);
  });
  it('persists mode and Fixed grid to the host payload and browser without losing other wall preferences', () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const patch = wallLayoutPatch(settings, { fixedGrid: true }, storage);
    const loaded = loadWallState(storage, patch.commandWall);
    expect(loaded.layout).toEqual({ mode: 'grid', fixedGrid: true });
    expect(loaded.autoAdd).toBe(false);
    expect(values.has(WALL_STATE_KEY)).toBe(true);
    const free = wallLayoutPatch({ ...settings, ...patch }, { fixedGrid: false }, storage);
    expect(loadWallState(storage, free.commandWall).layout).toEqual({ mode: 'grid', fixedGrid: false });
    const focus = wallLayoutPatch({ ...settings, ...free }, { mode: 'focus' }, storage);
    expect(loadWallState(storage, focus.commandWall).layout).toEqual({ mode: 'focus', fixedGrid: false });
  });
});
