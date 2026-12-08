import React from 'react';
import type { FusionStrategy } from '@nekko-agent/shared';
import { FusionStrategyControl } from '../FusionSettings.js';
import { openSettingsGroup } from '../../settingsIndex.js';
import { RouteIcon } from '../../icons.js';

/**
 * The model picker's third row, under the Cloud and Local columns (#4478):
 * this chat's Fusion switch, and under it what only routing reads. Strategy
 * shows while Fusion is on; Subagents always does, since the subagent model
 * applies to every chat (outside Fusion it stays on the chat's provider).
 */
export function FusionRow({ active, unavailable, onToggle, strategy, onStrategy, subagents }: {
  active: boolean;
  /** Why Fusion can't be turned on in this chat (offline, incognito), or undefined when it can. */
  unavailable?: string;
  onToggle: (on: boolean) => void;
  strategy: FusionStrategy;
  onStrategy: (value: FusionStrategy) => void;
  /** The Subagents control, or nothing where no subagents run (a subagent's own chat). */
  subagents?: React.ReactNode;
}) {
  return (
    <section aria-label="Fusion" className="min-w-0 px-1" data-fusion-row>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2">
        <RouteIcon className="h-3.5 w-3.5 shrink-0 text-ink-soft" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-ink">Fusion</span>
          <span className="block truncate text-2xs text-ink-faint" data-fusion-state>
            {unavailable ?? (active ? 'Routes each reply across your providers' : 'Off: this chat stays on the model above')}
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-label="Fusion for this chat"
          title={unavailable ?? (active ? 'Turn Fusion off and stay on one model' : 'Let replies and subagents use your other providers')}
          className="quiet-switch shrink-0"
          disabled={!!unavailable}
          onClick={() => onToggle(!active)}
        />
      </div>
      {active && <div className="px-3 pb-2"><FusionStrategyControl value={strategy} onChange={onStrategy} /></div>}
      {subagents}
      <button type="button" className="quiet-row text-2xs text-ink-faint" onClick={() => openSettingsGroup('fusion-routing')}>
        Model tiers and routing settings <span aria-hidden="true">›</span>
      </button>
    </section>
  );
}
