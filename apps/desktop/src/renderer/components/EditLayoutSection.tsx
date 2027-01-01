import React from 'react';
import { OFFICIAL_SURFACES, type SurfaceEntry } from '@nekko-agent/shared';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { useStore } from '../store.js';
import { movables, placeWord, setPlacement, usePlacements, type Movable } from '../placements.js';
import { tx, useTexts } from '../texts.js';

/*
 * Settings › Look and layout › Edit layout (#4336). Plugin panels,
 * monitors and status bar items, and Effort, can sit in more than one place: each row says where
 * it is and moves it. A move is a placement in the person's look, so it
 * follows their other computers when Moved pieces does. The app's own pages
 * and panels stay where they are.
 */

const EFFORT = OFFICIAL_SURFACES.find((s) => s.id === 'control.effort');

/** A menu of the places one piece can sit; choosing its first place puts it back. */
export function PlaceSelect({ item, compact = false }: { item: Movable; compact?: boolean }) {
  useTexts();
  const name = item.surface.label;
  return (
    <select
      className={compact ? 'quiet-field shrink-0 py-0.5 text-2xs' : 'input shrink-0'}
      style={{ width: 'auto' }}
      aria-label={tx('Where {name} sits', { name })}
      value={item.place}
      data-place-select={item.surface.id}
      onChange={(e) => { const slot = e.target.value; void setPlacement(item.surface.id, slot === item.places[0] ? null : slot); }}
    >
      {item.places.map((slot, i) => <option key={slot} value={slot}>{placeWord(slot)}{i === 0 && !compact ? ` ${tx('(where it starts)')}` : ''}</option>)}
    </select>
  );
}

/** The movable pieces now: Effort first, then the plugins'. */
export function useMovables(): Movable[] {
  const surfaces = useStore((s) => s.pluginSurfaces) ?? [];
  const placements = usePlacements();
  return movables([...(EFFORT ? [EFFORT] : []), ...surfaces] as SurfaceEntry[], placements);
}

export function EditLayoutSection() {
  useTexts();
  const items = useMovables();
  const plugins = items.filter((m) => m.surface.from);
  return (
    <SettingsSection id="look-layout-places" title={tx('Edit layout')} help={tx('Move Effort and plugin panels to another place they can sit. Moves follow your other computers when Moved pieces does.')}>
      <div className="mt-(--q-group)" data-edit-layout>
        {items.map((item) => (
          <SettingRow
            key={item.surface.id}
            data-movable={item.surface.id}
            title={item.surface.label}
            detail={item.surface.from
              ? tx('From {plugin}.', { plugin: item.surface.from.name ?? item.surface.from.plugin })
              : tx('In the chat you are in.')}
            control={<span className="flex items-center gap-3">
              {item.moved && <button type="button" className="text-xs text-ink-soft hover:text-ink" onClick={() => void setPlacement(item.surface.id, null)} data-place-reset={item.surface.id}>{tx('Put back')}</button>}
              <PlaceSelect item={item} />
            </span>}
          />
        ))}
        {plugins.length === 0 && <p className="text-xs text-ink-faint" data-edit-layout-no-plugins>{tx('Plugin pieces that can sit in more than one place show here once their plugin is on.')}</p>}
      </div>
    </SettingsSection>
  );
}
