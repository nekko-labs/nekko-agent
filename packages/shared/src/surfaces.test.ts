import { describe, expect, it } from 'vitest';
import { OFFICIAL_SURFACES } from './nekko-plugin.generated.js';
import { SIMPLE_ITEMS } from './simple-mode.js';
import { DEFAULT_MONITORS_DOCK } from './index.js';
import { isPluginSurfaceId, officialSurface, officialSurfaces, slotAllowed, surfaceName, surfacePlugin } from './surfaces.js';
import { parseLayoutDoc, resolveSlots } from './ui-layout.js';

describe('surface registry', () => {
  it('registers every Simple-mode control under its catalogue id, so saved choices carry over', () => {
    const controls = officialSurfaces('control').map((s) => [surfaceName(s.id), [...s.platforms].sort()]);
    expect(controls).toEqual(SIMPLE_ITEMS.map((i) => [i.id, [...i.platforms].sort()]));
  });

  it('registers every monitor the dock knows', () => {
    expect(officialSurfaces('monitor', 'dock.monitors').map((s) => surfaceName(s.id)).sort())
      .toEqual(Object.keys(DEFAULT_MONITORS_DOCK.monitors).sort());
  });

  it('tells official and plugin ids apart', () => {
    expect(officialSurface('view.models')?.label).toBe('Models');
    expect(officialSurface('view.gone')).toBeUndefined();
    expect(isPluginSurfaceId('com.example.gpu:wall')).toBe(true);
    expect(isPluginSurfaceId('view.models')).toBe(false);
    expect(surfacePlugin('com.example.gpu:wall')).toBe('com.example.gpu');
    expect(OFFICIAL_SURFACES.every((s) => !isPluginSurfaceId(s.id))).toBe(true);
  });

  it('lets resolveSlots honour only placements the registry allows', () => {
    const layout = parseLayoutDoc({ id: 'nekko.expert', name: 'Expert', slots: { 'chat.composer': ['control.effort'], 'titlebar.end': [], rail: [] } })!;
    const allowed = slotAllowed();
    expect(resolveSlots(layout, { allowed, placements: { 'control.effort': 'titlebar.end' } })['titlebar.end']).toEqual(['control.effort']);
    expect(resolveSlots(layout, { allowed, placements: { 'control.effort': 'rail' } })['chat.composer']).toEqual(['control.effort']);
  });
});
