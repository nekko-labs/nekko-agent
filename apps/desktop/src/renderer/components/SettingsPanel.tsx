import React, { createContext, useContext } from 'react';
import { ChevronIcon } from '../icons.js';
import { PanelTitle } from './SettingsSection.js';
import { setSettingsPanel, useSettingsPanels } from './settingsPanels.js';

/** True while Settings is being searched: every panel shows what it holds. */
export const SearchingSettings = createContext(false);

/** Whether a panel is open by choice (a search opening them all does not count). */
export const useSettingsPanelOpen = (id: string, byDefault = false): boolean => useSettingsPanels((s) => s[id] ?? byDefault);

/**
 * A part of a Settings page that folds (decision 0196): its icon, its name, its
 * state in a word or two, and a chevron. `settings-<id>` is its anchor.
 */
export function SettingsPanel({ id, title, line, attention = false, Icon, openByDefault = false, children }: {
  id: string; title: string; line?: string; attention?: boolean; Icon: (p: { className?: string }) => React.JSX.Element;
  openByDefault?: boolean; children: React.ReactNode;
}) {
  const shown = useSettingsPanelOpen(id, openByDefault);
  const open = useContext(SearchingSettings) || shown;
  return (
    <section id={`settings-${id}`} className="settings-fold" data-settings-panel={id}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={`settings-${id}-body`} onClick={() => setSettingsPanel(id, !shown)}>
          <Icon className="h-4 w-4 shrink-0 text-ink-soft" />
          <span className="font-semibold">{title}</span>
          {line && <span className={`ml-auto min-w-0 truncate text-xs font-normal ${attention ? 'text-warning-text' : 'text-ink-faint'}`}>{line}</span>}
          <ChevronIcon className={`settings-fold-chevron ${line ? '' : 'ml-auto'}`} />
        </button>
      </h3>
      {/* Always mounted, only hidden: links and search find what is inside. */}
      <div id={`settings-${id}-body`} className="settings-fold-body" hidden={!open}><PanelTitle.Provider value={title}>{children}</PanelTitle.Provider></div>
    </section>
  );
}
