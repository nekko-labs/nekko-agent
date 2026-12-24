import React from 'react';
import { ChoiceList, SettingRow, SettingsLabel, SettingsSection } from './SettingsSection.js';
import { setAgentsView, useAgentsView } from '../agentsView.js';
import { retryLayout, setLayout, useLayoutChoice, useLayouts } from '../layouts.js';
import { tx, useTexts } from '../texts.js';

/*
 * Settings › Look and layout › Layout (#4336): which layout draws the Agents
 * page on this computer, Nekko's own or one a plugin brings. The choice stays
 * here: it doesn't follow your other computers and isn't in an export.
 */

export function LayoutSection() {
  useTexts();
  const layouts = useLayouts();
  const agentsView = useAgentsView();
  const { chosen, failed } = useLayoutChoice();
  const known = !!chosen && layouts.some((l) => l.id === chosen);
  const current = known ? chosen : null;
  const option = (id: string | null, title: React.ReactNode, detail: React.ReactNode) => (
    <SettingRow
      key={id ?? 'nekko'}
      data-layout-option={id ?? 'nekko'}
      htmlFor={`layout-${id ?? 'nekko'}`}
      title={title}
      detail={detail}
      control={
        <input
          id={`layout-${id ?? 'nekko'}`}
          type="radio"
          name="agents-layout"
          checked={current === id}
          onChange={() => void setLayout(id)}
        />
      }
    />
  );
  return (
    <SettingsSection id="look-layout-custom" title={tx('Layout')} help={tx("What draws the Agents page. A plugin's layout fills the page and replaces Nekko's; the side bar and title bar stay Nekko's. Kept on this computer.")}>
      <SettingsLabel>{tx('Open chats')}</SettingsLabel>
      <ChoiceList
        label={tx('How the Agents page shows open chats')}
        value={agentsView}
        onChange={(v) => void setAgentsView(v)}
        items={[
          { value: 'board', label: tx('Board'), detail: tx('Windows on a wall, in zones.') },
          { value: 'tabs', label: tx('Tabs'), detail: tx('Open chats across the top, one fills the page.') },
        ]}
      />
      <SettingsLabel>{tx('Drawn by')}</SettingsLabel>
      <div data-layout-choices>
        {option(null, tx('Nekko’s layout'), tx('Your chats and the Agents wall.'))}
        {layouts.map((l) => option(
          l.id,
          l.label,
          <>
            {tx('From {plugin}.', { plugin: l.from?.name ?? l.from?.plugin ?? '' })}
            {l.id === chosen && failed && (
              <>
                {' '}{tx('It didn’t draw, so Nekko’s is showing.')}{' '}
                <button type="button" className="underline hover:text-ink" onClick={retryLayout} data-layout-retry>{tx('Try again')}</button>
              </>
            )}
          </>,
        ))}
        {chosen && !known && (
          <p className="text-xs text-ink-faint" data-layout-missing>
            {tx('The layout you chose is off or removed with its plugin, so the Agents page shows Nekko’s. It comes back when the plugin is on again.')}
          </p>
        )}
        {layouts.length === 0 && !chosen && (
          <p className="text-xs text-ink-faint" data-layout-none>{tx('Layouts from plugins show here once their plugin is on.')}</p>
        )}
      </div>
    </SettingsSection>
  );
}
