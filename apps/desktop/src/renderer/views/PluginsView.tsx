import React, { useEffect, useState } from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { PluginsSettings } from '../components/PluginsSettings.js';
import { PageGuideButton, PageIntro, SKILLS_GUIDE, usePageIntro } from '../components/PageIntro.js';
import { SavedPromptsTab } from '../components/SavedPromptsTab.js';
import { hasAppChrome } from '../chrome.js';
import { useStore, type SkillsTab } from '../store.js';
import { LibraryTab, MarketplaceTab } from './SkillsView.js';

/** The Plugins page's three sub-pages (#5461). Skills moved here from their own destination. */
type SubPage = 'installed' | 'marketplace' | 'prompts';
const SUB_LABEL: Record<SubPage, string> = { installed: 'Installed', marketplace: 'Marketplace', prompts: 'Saved prompts' };
const SUB_OF_SKILLS_TAB: Record<SkillsTab, SubPage> = { library: 'installed', market: 'marketplace', prompts: 'prompts' };

/**
 * The Plugins page (#4666, #5461): one place for everything you can install. Installed shows the
 * skills and plugins you have; Marketplace shows the skills marketplace and the plugin catalog;
 * Saved prompts is the prompts you keep. A jump from the Mode panel opens the sub-page it asked for.
 */
export function PluginsView() {
  const requested = useStore((s) => s.skillsTab);
  const [sub, setSub] = useState<SubPage>(SUB_OF_SKILLS_TAB[requested]);
  useEffect(() => setSub(SUB_OF_SKILLS_TAB[requested]), [requested]);
  const intro = usePageIntro('skills');
  return (
    <div className="h-full overflow-y-auto">
      {intro.show && <PageIntro guide={SKILLS_GUIDE} onClose={intro.close} />}
      <div className="@container mx-auto max-w-5xl px-4 pt-3 pb-8">
        {!hasAppChrome && <h1 className="view-title">Plugins</h1>}
        <div className="flex items-center gap-1" role="tablist" aria-label="Plugins pages">
          {(Object.keys(SUB_LABEL) as SubPage[]).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={sub === k}
              className={`rounded-lg border px-3 py-1 text-xs transition ${sub === k ? 'border-transparent' : 'border-line text-ink-faint hover:text-ink'}`}
              style={sub === k ? { background: 'var(--accent-soft)', color: 'var(--accent)' } : undefined}
              onClick={() => setSub(k)}
            >
              {SUB_LABEL[k]}
            </button>
          ))}
          <span className="ml-auto" />
          <PageGuideButton name="Plugins" onClick={intro.open} />
        </div>
        <div className="mt-5">
          <ErrorBoundary label="Plugins">
            {sub === 'installed' && <><LibraryTab /><PluginsSettings scope="installed" /></>}
            {sub === 'marketplace' && <><MarketplaceTab /><PluginsSettings scope="marketplace" /></>}
            {sub === 'prompts' && <SavedPromptsTab />}
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
