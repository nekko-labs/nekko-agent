import React, { useEffect, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { SettingsSection } from './SettingsSection.js';
import { StyleExportSheet } from './StyleExport.js';
import { tx, useTexts } from '../texts.js';

/*
 * Settings > Look and layout > Your look (#4335). The person's look (what
 * shows, the theme, the side bar and where things were moved) belongs to the
 * profile: it is the same on every computer that syncs, with no per-computer
 * part. Here the whole look can be exported as a Style plugin.
 */

/** Whether the person's look and settings sync here now: signed in and Sync on. */
export function lookSyncs(status: CloudStatus | null): boolean {
  return !!status?.signedIn && !!status.sync?.enabled;
}

/** What the section says about where the look applies. */
export function yourLookHelp(syncs: boolean): string {
  return syncs
    ? tx('Your theme, text, side bar and layout are the same on every computer that syncs.')
    : tx('Turn on Sync to have the same theme, text, side bar and layout on every computer.');
}

export function YourLookSection() {
  useTexts();
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let live = true;
    window.nekko.cloudStatus?.().then((s) => { if (live) setCloud(s); }, () => {});
    const off = window.nekko.onCloudStatus?.((s) => setCloud(s));
    return () => { live = false; off?.(); };
  }, []);

  return (
    <SettingsSection
      id="your-look"
      title={tx('Your look')}
      help={yourLookHelp(lookSyncs(cloud))}
      actions={<button type="button" className="btn" onClick={() => setExporting(true)} data-style-export-open>{tx('Export your look…')}</button>}
      data-your-look
    >
      {exporting && <StyleExportSheet onClose={() => setExporting(false)} />}
    </SettingsSection>
  );
}
