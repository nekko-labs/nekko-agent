import React from 'react';
import { hasAppChrome } from '../chrome.js';
import { openSettingsPage } from '../settingsPage.js';
import { FleetColorIcon } from '../navIcons.js';

/**
 * Fleet, behind Settings > Developer > Experimental while its page is designed
 * (nekko-designs/fleet-page-concepts-design.html). Until then it says what is
 * coming and where the computers are today.
 */
export function FleetView() {
  return (
    <div className="h-full overflow-y-auto" data-fleet-placeholder>
      <div className="mx-auto flex max-w-[34rem] flex-col items-start gap-2 px-5 py-20">
        {!hasAppChrome && <h1 className="view-title">Fleet</h1>}
        <FleetColorIcon className="h-8 w-8" />
        <h2 className="mt-3 text-lg font-semibold">Fleet is on its way</h2>
        <p className="text-sm text-ink-soft">
          One place for every connected machine and what it is running: CI runner jobs, Kitts and automations, and which machines each automation may use.
        </p>
        <button type="button" className="btn btn-ghost -ml-4 mt-3" onClick={() => openSettingsPage('phone')}>
          Your computers are in Settings for now
        </button>
      </div>
    </div>
  );
}
