import React, { useRef } from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { CATEGORY } from '../components/PluginsBrowse.js';
import { PluginsSettings } from '../components/PluginsSettings.js';
import { PageGuideButton, PageIntro, PLUGINS_GUIDE, usePageIntro } from '../components/PageIntro.js';
import { hasAppChrome } from '../chrome.js';
import { CubeIcon } from '../icons.js';
import { forwardWheelToContent } from '../railWheel.js';
import { useStore, type PluginSection } from '../store.js';
import { ConnectorsSection } from './ConnectorsView.js';
import { SkillsSection } from './SkillsView.js';
import { tx, useTexts } from '../texts.js';

/** The page's list: everything, what agents use, then what changes the app. */
const SECTIONS: PluginSection[] = ['all', 'skills', 'connectors', 'themes', 'languages', 'panels', 'layouts'];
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
  const installed = useStore((s) => s.pluginsInstalled);
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <div className="automations-layout" onWheel={(e) => forwardWheelToContent(e, contentRef.current)} data-plugins-page={section}>
      <aside className="automations-rail plugins-rail">
        {!hasAppChrome && <h1 className="view-title">{tx('Plugins')}</h1>}
        <nav aria-label={tx('Plugin groups')} className="models-navigation">
          {SECTIONS.map((s) => {
            const Icon = s === 'all' ? CubeIcon : CATEGORY[s].Icon;
            return (
              <button
                key={s}
                type="button"
                className="settings-nav-item"
                aria-current={section === s ? 'page' : undefined}
                onClick={() => setSection(s)}
                data-plugin-section={s}
              >
                <Icon className="h-4 w-4 shrink-0" />{labelOf(s)}
              </button>
            );
          })}
        </nav>
      </aside>
      {/* Keyed, so another section, or a jump to what is installed, starts at its top. */}
      <div key={`${section}${installed}`} ref={contentRef} className="automations-content plugins-content @container">
        <ErrorBoundary label={labelOf(section)}>
          {section === 'skills' ? <SkillsSection /> : section === 'connectors' ? <ConnectorsSection /> : section === 'all' ? <AllPlugins /> : <PluginsSettings section={section} />}
        </ErrorBoundary>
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
