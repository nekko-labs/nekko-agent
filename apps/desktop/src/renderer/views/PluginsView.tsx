import React from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { CATEGORY } from '../components/PluginsBrowse.js';
import { PluginsSettings } from '../components/PluginsSettings.js';
import { PageGuideButton, PageIntro, PLUGINS_GUIDE, usePageIntro } from '../components/PageIntro.js';
import { hasAppChrome } from '../chrome.js';
import { useStore, type PluginSection } from '../store.js';
import { ConnectorsSection } from './ConnectorsView.js';
import { SkillsSection } from './SkillsView.js';
import { tx, useTexts } from '../texts.js';

/** The page's list, in groups a gap sets apart: everything, what agents use, what changes the app. */
const SECTIONS: PluginSection[][] = [['all'], ['skills', 'connectors'], ['themes', 'languages', 'panels', 'layouts']];
const labelOf = (s: PluginSection) => (s === 'all' ? tx('All') : tx(CATEGORY[s].label));

/**
 * The Plugins page (#4666, #5461; design nekko-designs/plugins-sections-design.html, option A):
 * one place for everything you can add, with a section for each kind. Skills and Connectors
 * have their own pages here; the other sections are the plugin catalog's groups.
 */
export function PluginsView() {
  useTexts();
  const section = useStore((s) => s.pluginSection);
  const setSection = useStore((s) => s.setPluginSection);
  return (
    // Keyed, so another section starts at its top.
    <div key={section} className="h-full overflow-y-auto [scrollbar-gutter:stable]" data-plugins-page={section}>
      <div className="@container mx-auto max-w-5xl px-4 pt-3 pb-8">
        {!hasAppChrome && <h1 className="view-title">{tx('Plugins')}</h1>}
        <div className="flex flex-col gap-5 @3xl:mt-2 @3xl:grid @3xl:grid-cols-[176px_minmax(0,1fr)] @3xl:gap-10">
          <nav aria-label={tx('Plugin groups')} className="flex min-w-0 gap-1 overflow-x-auto @3xl:sticky @3xl:top-0 @3xl:flex-col @3xl:self-start @3xl:overflow-visible">
            {SECTIONS.map((group, i) => (
              <div key={group[0]} className={`flex shrink-0 gap-1 @3xl:flex-col ${i > 0 ? '@3xl:mt-3' : ''}`}>
                {group.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-current={section === s ? 'page' : undefined}
                    className={`rounded-lg px-3 py-1.5 text-left text-sm whitespace-nowrap transition-colors duration-(--dur-fast) ${section === s ? 'bg-accent-soft font-medium text-accent' : 'text-ink-soft hover:bg-(--q-wash) hover:text-ink'}`}
                    onClick={() => setSection(s)}
                    data-plugin-section={s}
                  >
                    {labelOf(s)}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="min-w-0">
            <ErrorBoundary label={labelOf(section)}>
              {section === 'skills' ? <SkillsSection /> : section === 'connectors' ? <ConnectorsSection /> : section === 'all' ? <AllPlugins /> : <PluginsSettings section={section} />}
            </ErrorBoundary>
          </div>
        </div>
      </div>
    </div>
  );
}

function AllPlugins() {
  const intro = usePageIntro('plugins');
  return (
    <>
      {intro.show && <PageIntro guide={PLUGINS_GUIDE} onClose={intro.close} />}
      <PluginsSettings section="all" actions={<PageGuideButton name="Plugins" onClick={intro.open} />} />
    </>
  );
}
