import React from 'react';
import type { ComposerStyle } from '@nekko-agent/shared';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { setComposerStyle, useComposerStyle } from '../composerPanel.js';

/*
 * Settings › Look and layout › Message box (#4958): drawn as today's card, or
 * as a panel docked at the bottom of the chat, like the terminal panel of a
 * code editor. Same box and menus either way. The choice stays on this
 * computer: it doesn't follow your other computers and isn't in an export.
 */

const OPTIONS: Array<{ id: ComposerStyle; title: string; detail: string }> = [
  { id: 'card', title: 'Card', detail: 'A rounded box over the conversation. The default.' },
  { id: 'panel', title: 'Panel', detail: 'Docked at the bottom with a header. Drag its top edge to resize, Ctrl+` hides or shows it.' },
];

export function ComposerStyleSection() {
  const current = useComposerStyle();
  return (
    <SettingsSection id="look-composer-style" title="Message box" help="How the box you type in is drawn. Kept on this computer.">
      <div className="mt-(--q-group)" data-composer-style-choices>
        {OPTIONS.map((o) => (
          <SettingRow
            key={o.id}
            data-composer-style-option={o.id}
            htmlFor={`composer-style-${o.id}`}
            title={o.title}
            detail={o.detail}
            control={
              <input
                id={`composer-style-${o.id}`}
                type="radio"
                name="composer-style"
                checked={current === o.id}
                onChange={() => void setComposerStyle(o.id)}
              />
            }
          />
        ))}
      </div>
    </SettingsSection>
  );
}
