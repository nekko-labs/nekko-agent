import { useCallback, useEffect, useState } from 'react';
import type { AppConfigAction, AppConfigStatus } from '@nekko-agent/shared';
import { AppConfigDialog } from '../appconfig/AppConfigDialog.js';
import { ProviderMark } from '../providers/ProviderMark.js';
import { tx, useTexts } from '../../texts.js';

/**
 * "Use with OpenClaw", beside the Model Server's address: writes Nekko's
 * address, key and models into OpenClaw's own config after showing the diff,
 * and puts it back on Undo (#3774). The daemon does the work; this only asks.
 */
export function UseWithOpenClaw() {
  useTexts();
  const [status, setStatus] = useState<AppConfigStatus | null>(null);
  const [dialog, setDialog] = useState<AppConfigAction | null>(null);

  const refresh = useCallback(() => {
    window.nekko.appConfigStatus('openclaw').then(setStatus, () => setStatus(null));
  }, []);
  useEffect(refresh, [refresh]);

  // An older engine without the channel: no button rather than one that fails.
  if (!status) return null;
  const applied = !!status.applied['use-nekko'] && status.facts?.providerPresent === true;

  return (
    <>
      <span className="inline-flex items-center gap-2 text-xs" data-use-with-openclaw>
        <button
          type="button"
          className="btn btn-ghost gap-2 text-xs"
          title={applied ? tx('Update the Nekko provider in OpenClaw') : tx("Add Nekko's models to OpenClaw's config")}
          onClick={() => setDialog('use-nekko')}
        >
          <ProviderMark kind="openclaw" inline />
          {applied ? tx('Update OpenClaw') : tx('Use with OpenClaw')}
        </button>
        {applied && (
          <button type="button" className="btn btn-ghost text-xs text-ink-soft" onClick={() => setDialog('undo:use-nekko')}>
            {tx('Undo')}
          </button>
        )}
      </span>
      {dialog && (
        <AppConfigDialog
          app="openclaw"
          action={dialog}
          title={dialog === 'undo:use-nekko' ? tx('Undo Nekko in OpenClaw') : tx('Use Nekko in OpenClaw')}
          confirm={dialog === 'undo:use-nekko' ? tx('Undo') : tx('Write to OpenClaw')}
          toggle={dialog === 'use-nekko' ? { key: 'makeDefault', label: tx("Make Nekko's model OpenClaw's default") } : undefined}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
    </>
  );
}
