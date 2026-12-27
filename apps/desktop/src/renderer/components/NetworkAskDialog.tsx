import React, { useEffect, useRef, useState } from 'react';
import type { NetworkAskListener } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { tx, useTexts } from '../texts.js';
import { answerNetworkAsk, networkAskDue, setNetworkAsk, useNetworkAsk } from '../networkAsk.js';
import { updatesOfferDue } from './onboarding/UpdatesOffer.js';
import { Modal } from './primitives/Modal.js';

/** The names the system puts in its question, and what each needs the network for. macOS asks once, for the app. */
export function networkAskRows(waiting: readonly NetworkAskListener[], mac = false): { name: string; uses: string[] }[] {
  const has = (id: NetworkAskListener) => waiting.includes(id);
  return [
    { name: 'Nekko Agent', uses: has('local-relay') ? [tx('Lets your paired phone reach this computer over Wi-Fi or Tailscale.')] : [] },
    {
      name: mac ? 'Nekko Agent' : 'Nekko Agent Service',
      uses: [
        ...(has('network-visibility') ? [tx('Lets your phones and computers on the same network find each other by name.')] : []),
        ...(has('api-server-lan') ? [tx('Lets other devices on your network use the agent server.')] : []),
        ...(has('model-server-lan') ? [tx('Lets other devices on your network use your local models.')] : []),
        ...(has('runner-router') ? [tx('Lets CI runners ask your router for its public address, so jobs can be kept away from it.')] : []),
      ],
    },
  ].filter((row) => row.uses.length > 0);
}

export function NetworkAskView({ waiting, mac = false, busy, onAnswer }: { waiting: readonly NetworkAskListener[]; mac?: boolean; busy?: boolean; onAnswer: (ok: boolean) => void }) {
  useTexts();
  const go = useRef<HTMLButtonElement>(null);
  const rows = networkAskRows(waiting, mac);
  const title = mac ? tx('macOS will ask about your local network') : tx('Windows will ask about network access');
  return (
    <Modal title={title} labelledBy={TITLE_ID} initialFocus={go} closeOnScrimClick={false} onClose={() => onAnswer(false)} className="card mx-4 w-full max-w-md p-6">
      <div data-network-ask>
        <h2 id={TITLE_ID} className="text-lg font-semibold">{title}</h2>
        <p className="mt-2 text-sm text-ink-soft">
          {rows.length === 1 ? tx('It asks once, after you continue. This is what it’s for:') : tx('It asks twice, after you continue. This is what each one is for:')}
        </p>
        <dl className="mt-5 flex flex-col gap-4 text-sm">
          {rows.map((row) => (
            <div key={row.name}>
              <dt className="font-medium">{row.name}</dt>
              {row.uses.map((use) => <dd key={use} className="mt-0.5 text-ink-soft">{use}</dd>)}
            </div>
          ))}
        </dl>
        <p className="mt-5 text-sm text-ink-soft">{mac
          ? tx('Choose Allow to use this. Without it, everything else still works. You can change it later in System Settings › Privacy & Security › Local Network.')
          : tx('Choose Allow to use this. Private networks are enough, unless Windows lists your Wi-Fi as public. Without it, everything else still works.')}</p>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => onAnswer(false)}>{tx('Not now')}</button>
          <button ref={go} type="button" className="btn btn-primary" disabled={busy} onClick={() => onAnswer(true)}>{tx('Continue')}</button>
        </div>
      </div>
    </Modal>
  );
}

const TITLE_ID = 'network-ask-title';

/**
 * Says why before Windows or macOS asks (spec/platform/network-access-prompts.md). Only opens when a feature
 * that is on would make it ask, and after setup and its updates pop-up, so prompts never stack.
 */
export function NetworkAskDialog() {
  const ask = useNetworkAsk();
  const settings = useStore((s) => s.settings);
  const onboardingOpen = useStore((s) => s.onboardingOpen);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const off = window.nekko.onNetworkAsk?.(setNetworkAsk);
    // An older daemon has no such channel: nothing waits.
    void window.nekko.networkAskStatus?.().then(setNetworkAsk).catch(() => {});
    return () => off?.();
  }, []);

  if (!settings || !networkAskDue(ask)) return null;
  if (!ask.review && (onboardingOpen || updatesOfferDue(settings, onboardingOpen))) return null;

  const answer = async (ok: boolean) => {
    setBusy(true);
    try {
      await answerNetworkAsk(ok);
    } catch (e) {
      useStore.getState().pushToast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return <NetworkAskView waiting={ask.waiting} mac={ask.mac} busy={busy} onAnswer={(ok) => void answer(ok)} />;
}
