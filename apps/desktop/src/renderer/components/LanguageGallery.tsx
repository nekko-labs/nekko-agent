import React from 'react';
import type { CatalogPlugin } from '@nekko-agent/shared';
import { languageChoices, packOf } from '../../languages.js';
import { languagePatch, supportedLanguage } from '../i18n.js';
import { saveSettings } from '../settingsIndex.js';
import { useStore } from '../store.js';
import { SettingRow } from './SettingsSection.js';
import { tx } from '../texts.js';

/*
 * Plugins › Languages (#5467): the languages Nekko ships and the ones plugins
 * bring, with the one in use, then the catalog's. The same choice as Settings ›
 * General › Language.
 */

/** `more` draws the catalog's languages that are not installed. */
export function LanguageGallery({ catalog, more }: { catalog: CatalogPlugin[]; more: (c: CatalogPlugin) => React.ReactNode }) {
  useStore((s) => s.packsVersion);
  const setting = useStore((s) => s.settings?.language);
  const current = (setting && supportedLanguage(setting)) || '';
  const option = (code: string, label: string, detail?: string) => (
    <SettingRow
      key={code}
      data-language-option={code || 'system'}
      htmlFor={`language-${code || 'system'}`}
      title={<span lang={code || undefined}>{label}</span>}
      detail={detail}
      control={<input id={`language-${code || 'system'}`} type="radio" name="app-language" checked={current === code} onChange={() => void saveSettings(languagePatch(code))} />}
    />
  );
  return (
    <div data-language-gallery>
      <div className="mt-(--q-group) max-w-[620px]" role="radiogroup" aria-label={tx('Languages')}>
        {option('', tx('System default'), tx('The language of this computer, or English when Nekko doesn’t have it.'))}
        {languageChoices().map((l) => option(l.code, l.label, packOf(l.code) && tx('From {plugin}.', { plugin: packOf(l.code)!.name })))}
      </div>
      {catalog.length > 0 && (
        <section className="mt-(--q-section)" data-language-more>
          <div className="mb-3 flex items-baseline gap-2"><h3 className="text-sm font-semibold text-ink">{tx('Get more')}</h3><span className="text-xs text-ink-faint">{tx('From the catalog. Installing one puts it on.')}</span></div>
          <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))' }}>{catalog.map(more)}</div>
        </section>
      )}
    </div>
  );
}
