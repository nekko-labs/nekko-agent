import React from 'react';
import { monitorsShown, setMonitorsShown, type CommandWallState } from '../commandWall.js';
import { DEFAULT_NEXT_UP } from '../nextUp.js';
import { useWasDetailed } from '../simpleMode.js';
import { CompassIcon } from '../icons.js';
import { GfGaugeIcon } from '../gentleface-icons.js';
import { HoverTip } from './HoverTip.js';
import { track } from '../usage.js';
import './nextUpPanel.css';

/**
 * The Panels toggles beside View: one icon per panel the Agents wall can show
 * (Next up, Monitors), each opening or closing its panel on whichever side it
 * sits. While Next up is closed, its icon carries the count waiting on you.
 */
export function PanelToggles({ wall, setWall, waiting = 0 }: { wall: CommandWallState; setWall: (update: (s: CommandWallState) => CommandWallState) => void; waiting?: number }) {
  const detailed = useWasDetailed();
  const nextUp = wall.nextUp ?? DEFAULT_NEXT_UP;
  const monitors = monitorsShown(wall.dock, detailed);
  return <div className="wall-panel-toggles" role="group" aria-label="Panels" data-wall-panel-toggles>
    <HoverTip label={nextUp.show ? 'Hide Next up' : waiting ? `Show Next up: ${waiting} waiting on you` : 'Show Next up'}>
      <button type="button" className="wall-panel-toggle" data-panel-toggle="next-up" data-icon-hover aria-pressed={nextUp.show} aria-label={waiting && !nextUp.show ? `Next up, ${waiting} waiting on you` : 'Next up'}
        onClick={() => { track('next_up', nextUp.show ? 'closed' : 'opened', 'toggle'); setWall((w) => ({ ...w, nextUp: { ...(w.nextUp ?? DEFAULT_NEXT_UP), show: !(w.nextUp ?? DEFAULT_NEXT_UP).show } })); }}>
        <CompassIcon className="h-4 w-4" />
        {waiting > 0 && !nextUp.show && <span className="wall-panel-toggle__badge" aria-hidden="true">{waiting > 9 ? '9+' : waiting}</span>}
      </button>
    </HoverTip>
    <HoverTip label={monitors ? 'Hide monitors' : 'Show monitors'}>
      <button type="button" className="wall-panel-toggle" data-panel-toggle="monitors" data-icon-hover aria-pressed={monitors} aria-label="Monitors"
        onClick={() => setWall((w) => setMonitorsShown(w, !monitorsShown(w.dock, detailed)))}>
        <GfGaugeIcon className="h-4 w-4" />
      </button>
    </HoverTip>
  </div>;
}
