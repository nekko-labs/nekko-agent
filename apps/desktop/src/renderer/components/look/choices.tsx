import React from 'react';
import { setAgentsView, useAgentsView } from '../../agentsView.js';
import { setComposerStyle, useComposerStyle } from '../../composerPanel.js';
import { tx, useTexts } from '../../texts.js';
import { SlideToggle } from '../library/SlideToggle.js';
import { SettingRow } from '../SettingsSection.js';

/** Board or tabs on the Agents page. Kept on this computer. */
export function OpenChatsChoice() {
  useTexts();
  const view = useAgentsView();
  return <SettingRow title={tx('Open chats')} control={<SlideToggle label={tx('How the Agents page shows open chats')} value={view} onChange={(v) => void setAgentsView(v)} options={[{ id: 'board', label: tx('Board') }, { id: 'tabs', label: tx('Tabs') }]} />} />;
}

/** The message box as a card, or docked as a panel (#4958). Kept on this computer: it never syncs or exports. */
export function MessageBoxChoice() {
  useTexts();
  const view = useAgentsView();
  const box = useComposerStyle();
  return <SettingRow id="look-composer-style" title={tx('Message box')} detail={box === 'panel' && view === 'board' ? tx('The panel shows with Tabs.') : undefined}
    control={<SlideToggle label={tx('Message box')} value={box} onChange={(b) => void setComposerStyle(b)} options={[{ id: 'card', label: tx('Card') }, { id: 'panel', label: tx('Panel') }]} />} />;
}
