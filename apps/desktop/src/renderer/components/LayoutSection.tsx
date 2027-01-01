import { SettingsSection } from './SettingsSection.js';
import { LayoutLine } from './LayoutGallery.js';
import { tx, useTexts } from '../texts.js';

/*
 * Settings › Look and layout › Agents page: which layout draws the page. It is
 * chosen in Plugins › Layouts (#5785). Board or Tabs is on Look and layout itself.
 */

export function LayoutSection() {
  useTexts();
  return (
    <SettingsSection id="look-layout-custom" title={tx('Layout')} help={tx('What the Agents page looks like. Kept on this computer.')}>
      <LayoutLine />
    </SettingsSection>
  );
}
