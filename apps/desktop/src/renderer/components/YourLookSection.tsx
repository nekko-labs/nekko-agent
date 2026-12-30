import React, { useEffect, useState } from 'react';
import type { CloudStatus, Customizations } from '@nekko-agent/shared';
import { SettingRow, SettingsSection } from './SettingsSection.js';
import { Toggle } from './primitives/Toggle.js';
import { StyleExportSheet } from './StyleExport.js';
import { useStore } from '../store.js';
import { msg, tx, useTexts } from '../texts.js';

/*
 * Settings › Look and layout › Your look (#4335). The person's look is one
 * document the engine keeps: what shows, the theme, the side bar and where
 * things were moved. Here each part says whether it follows the person's
 * other computers through sync or stays on this one, and the whole look can
 * be exported as a Style plugin. A computer that joined sync with its own
 * choices has those parts kept here; this is where they follow again.
 */

type Field = Customizations['deviceOnly'][number];

export const LOOK_FIELDS: Array<{ field: Field; title: string; detail: string }> = [
  { field: 'pieces', title: msg('What shows'), detail: msg('Which pieces of the chat and app are on.') },
  { field: 'theme', title: msg('Theme and text'), detail: msg('The theme, its colours, the fonts and the text size.') },
  { field: 'nav', title: msg('Side bar'), detail: msg('The order of the side bar and its optional shortcuts.') },
  { field: 'fleetCanvas', title: msg('Fleet canvas'), detail: msg('The background and spacing on the Fleet map.') },
  { field: 'placements', title: msg('Moved pieces'), detail: msg('Where you moved pieces of the app.') },
];

/** Whether the person's look syncs here now: signed in, sync on, and Your look on. */
export function lookSyncs(status: CloudStatus | null): boolean {
  return !!status?.signedIn && !!status.sync?.enabled && status.sync.kinds?.prefs === true;
}

/** The fields kept on this computer after one is switched to follow, or not. */
export function nextDeviceOnly(deviceOnly: Field[], field: Field, follows: boolean): Field[] {
  const rest = deviceOnly.filter((f) => f !== field);
  return follows ? rest : [...rest, field];
}

/** One switch per part of the look, and the note about parts kept here when this computer joined. */
export function YourLookRows({ doc, syncs, busy, onFollow }: { doc: Customizations; syncs: boolean; busy: boolean; onFollow: (field: Field, follows: boolean) => void }) {
  const pinned = doc.deviceOnly;
  return (
    <div className="mt-(--q-group)">
      {pinned.length > 0 && syncs && (
        <p className="mb-(--q-inline) text-xs text-ink-soft" data-your-look-pinned>
          {pinned.length === 1
            ? tx('One part was set differently here when this computer joined Sync, so it stays on this computer. Turn a switch on to follow your other computers instead.')
            : tx('Some parts were set differently here when this computer joined Sync, so they stay on this computer. Turn a switch on to follow your other computers instead.')}
        </p>
      )}
      {LOOK_FIELDS.map(({ field, title, detail }) => {
        const follows = !pinned.includes(field);
        return (
          <SettingRow
            key={field}
            title={tx(title)}
            data-look-field={field}
            detail={`${tx(detail)} ${follows ? (syncs ? tx('Follows your other computers.') : tx('Will follow your other computers.')) : tx('This computer only.')}`}
            control={<Toggle label={tx('{part} follows your other computers', { part: tx(title) })} value={follows} disabled={busy} onChange={(v) => onFollow(field, v)} />}
          />
        );
      })}
    </div>
  );
}

export function YourLookSection() {
  useTexts();
  const [doc, setDoc] = useState<Customizations | null>(null);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [exporting, setExporting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    window.nekko.getCustomizations?.().then((d) => { if (live) setDoc(d); }, () => {});
    window.nekko.cloudStatus?.().then((s) => { if (live) setCloud(s); }, () => {});
    const offDoc = window.nekko.onCustomizationsChanged?.((d) => setDoc(d));
    const offCloud = window.nekko.onCloudStatus?.((s) => setCloud(s));
    return () => { live = false; offDoc?.(); offCloud?.(); };
  }, []);

  const setFollows = async (field: Field, follows: boolean) => {
    if (!doc) return;
    const deviceOnly = nextDeviceOnly(doc.deviceOnly, field, follows);
    setBusy(true);
    try {
      setDoc(await window.nekko.updateCustomizations({ deviceOnly }));
      // Following again takes the other computers' version at the next pass.
      if (follows && lookSyncs(cloud)) void window.nekko.cloudRefresh?.().catch(() => {});
    } catch (e) {
      useStore.getState().pushToast('error', tx('Could not change it: {error}', { error: e instanceof Error ? e.message : String(e) }));
    } finally { setBusy(false); }
  };

  const syncs = lookSyncs(cloud);
  const help = syncs
    ? tx('Your look follows your other computers through Sync. Keep any part of it on this computer only.')
    : tx('Your look stays on this computer until Sync is on. Choose now which parts will follow your other computers.');
  return (
    <SettingsSection
      id="your-look"
      title={tx('Your look')}
      help={help}
      actions={<button type="button" className="btn" onClick={() => setExporting(true)} data-style-export-open>{tx('Export your look…')}</button>}
      data-your-look
    >
      {doc && <YourLookRows doc={doc} syncs={syncs} busy={busy} onFollow={(f, v) => void setFollows(f, v)} />}
      {exporting && <StyleExportSheet onClose={() => setExporting(false)} />}
    </SettingsSection>
  );
}
