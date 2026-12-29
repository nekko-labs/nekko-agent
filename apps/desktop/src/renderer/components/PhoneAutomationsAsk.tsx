import React, { useEffect, useRef, useState } from 'react';
import type { AutomationPhone } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { tx, useTexts } from '../texts.js';
import { Modal } from './primitives/Modal.js';

const TITLE_ID = 'phone-automations-title';

/** The question itself (#5832), the same whether the phone just asked or the owner opened it from Settings. */
export function PhoneAutomationsAskView({ phone, busy, onAnswer }: { phone: Pick<AutomationPhone, 'name'>; busy?: boolean; onAnswer: (ok: boolean) => void }) {
  useTexts();
  // It can open while someone types: Enter must never be a yes.
  const no = useRef<HTMLButtonElement>(null);
  const title = tx('Let {name} change automations?', { name: phone.name || tx('your phone') });
  return (
    <Modal title={title} labelledBy={TITLE_ID} initialFocus={no} closeOnScrimClick={false} onClose={() => onAnswer(false)} className="card mx-4 w-full max-w-md p-6">
      <div data-phone-automations>
        <h2 id={TITLE_ID} className="text-lg font-semibold">{title}</h2>
        <p className="mt-2 text-sm text-ink-soft">{tx('It could make, change, stop and delete automations on this computer.')}</p>
        <p className="mt-4 text-sm text-ink-soft">{tx('Automations keep running after the phone is gone. They can run commands here and use your connected accounts.')}</p>
        <p className="mt-4 text-sm text-ink-soft">{tx('You’re asked once for this phone. Take it back any time in Settings › Remote access.')}</p>
        <div className="mt-6 flex justify-end gap-2">
          <button ref={no} type="button" className="btn btn-outline" disabled={busy} onClick={() => onAnswer(false)}>{tx('Not now')}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onAnswer(true)}>{tx('Allow this phone')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Asks when a phone first tries to change an automation, one phone at a time. */
export function PhoneAutomationsDialog() {
  const [waiting, setWaiting] = useState<AutomationPhone[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    // The engine's list, not the event's word: a question answered elsewhere, or a phone revoked, goes away.
    const read = () => void window.nekko.getRemoteStatus()
      .then((s) => live && setWaiting((s?.automationPhones ?? []).filter((p) => p.state === 'asked')))
      .catch(() => {});
    const off = window.nekko.onRemoteAutomations?.(read);
    read();
    return () => { live = false; off?.(); };
  }, []);

  const phone = waiting[0];
  if (!phone) return null;
  const answer = async (ok: boolean) => {
    setBusy(true);
    try {
      await (ok ? window.nekko.allowRemoteAutomations?.(phone.id) : window.nekko.stopRemoteAutomations?.(phone.id));
      setWaiting((all) => all.filter((p) => p.id !== phone.id));
    } catch (e) {
      useStore.getState().pushToast('error', String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };
  return <PhoneAutomationsAskView key={phone.id} phone={phone} busy={busy} onAnswer={(ok) => void answer(ok)} />;
}

/** Under a phone in *What phones can do*: what was said, by whom and when, and the way to change it. */
export function PhoneAutomationsRow({ phone, ago, busy, onAnswer }: { phone: AutomationPhone; ago: string; busy?: boolean; onAnswer: (ok: boolean) => void }) {
  const said = phone.state === 'allowed'
    ? phone.by ? tx('Can change automations. Allowed by {who}, {ago}.', { who: phone.by, ago }) : tx('Can change automations. Allowed {ago}.', { ago })
    : phone.state === 'asked' ? tx('Asks to change automations.') : tx('Can’t change automations.');
  return (
    <div className="mt-(--q-tight) flex flex-wrap items-center gap-3 text-ink-soft" data-shot="phone-automations">
      <span className="min-w-0 flex-1">{said}</span>
      {phone.state !== 'allowed' && (
        <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => onAnswer(true)} aria-label={tx('Let {name} change automations', { name: phone.name })}>{tx('Allow…')}</button>
      )}
      {phone.state === 'allowed' && (
        <button type="button" className="btn btn-quiet-danger py-1 text-xs" disabled={busy} onClick={() => onAnswer(false)} aria-label={tx('Stop {name} changing automations', { name: phone.name })}>{tx('Take back')}</button>
      )}
    </div>
  );
}
