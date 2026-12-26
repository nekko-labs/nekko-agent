import React from 'react';
import { placeOf, type SurfaceEntry } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { movables, usePlacements } from '../placements.js';
import { PlaceSelect } from '../components/EditLayoutSection.js';
import { ModFrame } from './ModFrame.js';

/*
 * The places a plugin's panels and monitors sit outside the wall (#4336):
 * a page of its own (`main`), under the chat (`chat.footer`), in Settings
 * (`settings.section`) and in the Monitors dock (`dock.monitors`). Each panel
 * sits in one of the slots it declares: where the person moved it, else the
 * first. Each draws in its sandboxed frame, like on the wall.
 */

/** The plugin surfaces that sit in `slot` now. */
export function usePluginSlot(slot: string): SurfaceEntry[] {
  const surfaces = useStore((s) => s.pluginSurfaces) ?? [];
  const placements = usePlacements();
  return surfaces.filter((p) => (p.kind === 'panel' || p.kind === 'monitor') && !!p.entry && placeOf(p, placements) === slot);
}

/**
 * Every plugin surface in `slot`, each titled with its plugin, at a fixed height.
 * `chatId` is the chat the slot sits under; only `chat.footer` passes it on to
 * its panels (#5069), null when there is no chat.
 * `plugin` keeps the surfaces of one plugin only.
 */
export function PluginSlot({ slot, height, className = '', chatId, plugin }: { slot: string; height: number; className?: string; chatId?: string | null; plugin?: string }) {
  const items = usePluginSlot(slot).filter((s) => !plugin || s.from?.plugin === plugin);
  const placements = usePlacements();
  if (!items.length) return null;
  const movable = new Map(movables(items, placements).map((m) => [m.surface.id, m]));
  return (
    <div className={`flex flex-col gap-(--q-inline) ${className}`} data-plugin-slot={slot}>
      {items.map((s) => (
        <section key={s.id} className="overflow-hidden rounded-xl border border-line bg-surface" data-plugin-surface={s.id}>
          <header className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs text-ink-soft">
            <span className="font-medium text-ink">{s.label}</span>
            <span className="min-w-0 flex-1 truncate">from {s.from?.name ?? s.from?.plugin}</span>
            {movable.get(s.id) && <PlaceSelect item={movable.get(s.id)!} compact />}
          </header>
          <div style={{ height }}><ModFrame surface={s} {...(slot === 'chat.footer' ? { chatId: chatId ?? null } : {})} /></div>
        </section>
      ))}
    </div>
  );
}
