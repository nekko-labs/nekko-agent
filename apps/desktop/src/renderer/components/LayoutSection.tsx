import { ChoiceList, SettingsLabel, SettingsSection } from './SettingsSection.js';
import { setAgentsView, useAgentsView } from '../agentsView.js';
import { LayoutLine } from './LayoutGallery.js';
import { tx, useTexts } from '../texts.js';

/*
 * Settings › Look and layout › Layout: how Nekko's Agents page shows open
 * chats, and which layout draws the page. That one is chosen in Plugins ›
 * Layouts (#5785).
 */

export function LayoutSection() {
  useTexts();
  const agentsView = useAgentsView();
  return (
    <SettingsSection id="look-layout-custom" title={tx('Layout')} help={tx('What the Agents page looks like. Kept on this computer.')}>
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
      <LayoutLine />
    </SettingsSection>
  );
}
