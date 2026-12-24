import React from 'react';
import type { CatalogPlugin } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { retryLayout, setLayout, useLayoutChoice, useLayouts } from '../layouts.js';
import { SettingRow } from './SettingsSection.js';
import { tx } from '../texts.js';

/*
 * Plugins › Layouts is where the layout is chosen (#5785), as Themes is for
 * themes: Nekko's own or one a plugin brings (#4336), then the catalog's.
 * Settings › Look and layout keeps one line that names it and opens this page.
 * The choice stays here: it doesn't follow your other computers and isn't in
 * an export.
 */

/** The layout that draws the Agents page, and whether the chosen one is still there. */
function useCurrentLayout() {
  const layouts = useLayouts();
  const { chosen, failed } = useLayoutChoice();
  const current = layouts.find((l) => l.id === chosen);
  return { layouts, chosen, failed, current };
}

const Failed = () => (
  <>
    {' '}{tx('It didn’t draw, so Nekko’s is showing.')}{' '}
    <button type="button" className="underline hover:text-ink" onClick={retryLayout} data-layout-retry>{tx('Try again')}</button>
  </>
);
const Missing = () => (
  <p className="text-xs text-ink-faint" data-layout-missing>
    {tx('The layout you chose is off or removed with its plugin, so the Agents page shows Nekko’s. It comes back when the plugin is on again.')}
  </p>
);

/** `more` draws the catalog's layouts that are not installed. */
export function LayoutGallery({ catalog, more }: { catalog: CatalogPlugin[]; more: (c: CatalogPlugin) => React.ReactNode }) {
  const { layouts, chosen, failed, current } = useCurrentLayout();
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
          checked={(current?.id ?? null) === id}
          onChange={() => void setLayout(id)}
        />
      }
    />
  );
  return (
    <div data-layout-gallery>
      <p className="mt-(--q-tight) max-w-[620px] text-xs text-ink-faint">{tx("What draws the Agents page. A plugin's layout fills the page and replaces Nekko's; the side bar and title bar stay Nekko's. Kept on this computer.")}</p>
      <div className="mt-(--q-group) max-w-[620px]" role="radiogroup" aria-label={tx('Layout')} data-layout-choices>
        {option(null, tx('Nekko’s layout'), tx('Your chats and the Agents wall.'))}
        {layouts.map((l) => option(l.id, l.label, <>{tx('From {plugin}.', { plugin: l.from?.name ?? l.from?.plugin ?? '' })}{l.id === chosen && failed && <Failed />}</>))}
        {chosen && !current && <Missing />}
      </div>
      {catalog.length > 0 && (
        <section className="mt-(--q-section)" data-layout-more>
          <div className="mb-3 flex items-baseline gap-2"><h3 className="text-sm font-semibold text-ink">{tx('Get more')}</h3><span className="text-xs text-ink-faint">{tx('From the catalog. Once installed, choose it above.')}</span></div>
          <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}>{catalog.map(more)}</div>
        </section>
      )}
    </div>
  );
}

/** Settings › Look and layout › Layout: the layout in use, and the way to the page where it is chosen. */
export function LayoutLine() {
  const { chosen, failed, current } = useCurrentLayout();
  return (
    <div className="flex min-w-0 items-center gap-4 py-2" data-layout-line>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{current ? current.label : tx('Nekko’s layout')}</span>
        <span className="mt-(--q-tight) block text-xs text-ink-faint">
          {current ? tx('From {plugin}.', { plugin: current.from?.name ?? current.from?.plugin ?? '' }) : tx('Layouts from plugins are in Plugins › Layouts.')}
          {current && failed && <Failed />}
        </span>
        {chosen && !current && <Missing />}
      </span>
      <button type="button" className="btn shrink-0" onClick={() => useStore.getState().openPlugins('layouts')} data-layout-change>{tx('Change layout')}</button>
    </div>
  );
}
