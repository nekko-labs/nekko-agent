import React, { useEffect } from 'react';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { ExternalIcon, FolderIcon } from '../icons.js';
import { radioKeys } from '../components/primitives/radioKeys.js';
import { SettingsSection } from '../components/SettingsSection.js';
import { tx, useTexts } from '../texts.js';

type Props = { settings: AppSettings; update: (patch: Partial<AppSettings>) => void };

const FONTS_DOCS = 'https://nekkoagent.com/docs/fonts-and-text';

/** The interface font's name, for the row that opens this page. */
export const fontName = (settings: AppSettings): string => (!settings.fontSans ? 'Geist' : settings.fontSans === 'system-ui' ? tx('System') : settings.fontSans);

/** One font per choice, each drawn in itself. */
function FontChoice({ label, value, onPick, fonts, missing, code = false }: { label: string; value: string; onPick: (v: string) => void; fonts: Array<{ value: string; name: string; family: string }>; missing: (v: string) => boolean; code?: boolean }) {
  return (
    <div className="font-choices" role="radiogroup" aria-label={label}>
      {fonts.map((f) => (
        <button key={f.value} type="button" role="radio" aria-checked={f.value === value} tabIndex={f.value === value ? 0 : -1} className="font-choice" data-code={code || undefined} data-font={f.value} onKeyDown={radioKeys} onClick={() => { if (f.value !== value) onPick(f.value); }}>
          <span style={{ fontFamily: f.family }} aria-hidden="true">{code
            ? <b>{'const nekko = () => "meow";\n// 0O 1lI'}</b>
            : <><b>Nekko Agent</b><i>{tx('The quick brown fox jumps over the lazy cat.')}</i></>}</span>
          <small>{f.name}{missing(f.value) ? ` ${tx('(missing)')}` : ''}</small>
        </button>
      ))}
    </div>
  );
}

/**
 * Settings > Look and layout > Fonts: the two families, each choice set in its
 * own font. The defaults are the design system's (Geist, Geist Mono); a font
 * file dropped in the fonts folder joins both after Reload. An empty string
 * saves "default", since a patch cannot carry `undefined`.
 */
export function FontsSection({ settings, update }: Props) {
  useTexts();
  const customFonts = useStore((s) => s.customFonts);
  const loadCustomFonts = useStore((s) => s.loadCustomFonts);
  useEffect(() => { void loadCustomFonts(); }, [loadCustomFonts]);
  const families = customFonts?.families ?? [];
  const list = (value: string | undefined, own: string, ownFamily: string, system: string) => {
    // A saved font whose file is gone still shows, so something is picked.
    const mine = value && value !== system && !families.includes(value) ? [...families, value] : families;
    return [{ value: '', name: own, family: ownFamily }, { value: system, name: tx('System'), family: system === 'ui-monospace' ? 'ui-monospace, monospace' : system }, ...mine.map((f) => ({ value: f, name: f, family: `"${f.replace(/["\\]/g, '')}"` }))];
  };
  const missing = (system: string) => (v: string) => !!v && v !== system && !families.includes(v);

  return <SettingsSection id="style" title={tx('Fonts')}>
    <h4 className="mt-(--q-group) text-sm font-semibold">{tx('Interface font')}</h4>
    <FontChoice label={tx('Interface font')} value={settings.fontSans ?? ''} onPick={(v) => update({ fontSans: v })} missing={missing('system-ui')} fonts={list(settings.fontSans, 'Geist', "'Geist Variable'", 'system-ui')} />
    <h4 className="mt-(--q-section) text-sm font-semibold">{tx('Code font')}</h4>
    <FontChoice code label={tx('Code font')} value={settings.fontMono ?? ''} onPick={(v) => update({ fontMono: v })} missing={missing('ui-monospace')} fonts={list(settings.fontMono, 'Geist Mono', "'Geist Mono Variable'", 'ui-monospace')} />
    <div className="mt-(--q-section)">
      <div className="text-sm font-semibold">{tx('Add your own fonts')}</div>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('Drop .ttf, .otf, .woff or .woff2 files into your fonts folder, then press Reload. Each file joins the choices above under its file name.')}</p>
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <button className="btn btn-ghost py-1 text-xs" disabled={!customFonts} onClick={() => customFonts && void window.nekko.openPath(customFonts.dir)}>
          <FolderIcon className="h-3.5 w-3.5" />{tx('Open fonts folder')}
        </button>
        <button className="btn btn-ghost py-1 text-xs" onClick={() => void loadCustomFonts()}>{tx('Reload fonts')}</button>
        <a className="text-xs text-accent" href={FONTS_DOCS} onClick={(e) => { e.preventDefault(); void window.nekko.openPath(FONTS_DOCS); }}>{tx('How to add fonts')} <ExternalIcon className="inline h-2.5 w-2.5" /></a>
        {customFonts && <code className="min-w-0 truncate text-2xs text-ink-faint" title={customFonts.dir}>{customFonts.dir}</code>}
      </div>
    </div>
  </SettingsSection>;
}
