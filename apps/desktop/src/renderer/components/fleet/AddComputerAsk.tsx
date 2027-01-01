import React, { useEffect, useRef, useState } from 'react';
import type { CloudStatus, OrgSummary } from '@nekko-agent/shared';
import { declineFleetAsk, fleetAskDue, postponeFleetAsk, setFleetAskOrgs, useFleetAsk } from '../../fleetAsk.js';
import { networkAskDue, useNetworkAsk } from '../../networkAsk.js';
import { useStore } from '../../store.js';
import { tx, useTexts } from '../../texts.js';
import { orgErrorText, orgGate } from '../cloud/orgModel.js';
import { updatesOfferDue } from '../onboarding/UpdatesOffer.js';
import { Modal } from '../primitives/Modal.js';

const TITLE_ID = 'add-computer-title';
/** An organization's key can arrive while the app is open; a status event reads the list again this often at most. */
const READ_EVERY_MS = 5 * 60_000;

/** The question itself. With several organizations each is picked by hand; nothing starts picked. */
export function AddComputerAskView({ orgs, busy, onAnswer }: { orgs: ReadonlyArray<Pick<OrgSummary, 'id' | 'name'>>; busy?: boolean; onAnswer: (add: string[]) => void }) {
  useTexts();
  // It can open while someone types: Enter must never be a yes.
  const no = useRef<HTMLButtonElement>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const one = orgs.length === 1 ? orgs[0]! : null;
  const title = one ? tx('Add this computer to {name}?', { name: one.name }) : tx('Add this computer to your organizations?');
  const add = one ? [one.id] : picked;
  return (
    <Modal title={title} labelledBy={TITLE_ID} initialFocus={no} closeOnScrimClick={false} onClose={() => { if (!busy) onAnswer([]); }} className="card mx-4 flex max-h-[calc(100dvh-32px)] w-full max-w-md flex-col p-6">
      <div data-add-computer className="flex min-h-0 flex-col">
        {/* The answers stay in view: only what is above them scrolls. */}
        <div className="min-h-0 overflow-y-auto">
          <h2 id={TITLE_ID} className="text-lg font-semibold">{title}</h2>
          <p className="mt-2 text-sm text-ink-soft">{tx('Members will see its name, whether it’s online and the local models it can run.')}</p>
          <p className="mt-4 text-sm text-ink-soft">{tx('Your chats and files stay private, and nobody else can open or use it. With Remote access on, your own other computers can open chats here.')}</p>
          {!one && (
            <fieldset className="mt-5 flex flex-col gap-2 text-sm">
              <legend className="sr-only">{tx('Organizations')}</legend>
              {orgs.map((o) => (
                <label key={o.id} className="flex items-center gap-2 [overflow-wrap:anywhere]">
                  <input type="checkbox" checked={picked.includes(o.id)} disabled={busy}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, o.id] : picked.filter((x) => x !== o.id))} />
                  {o.name}
                </label>
              ))}
            </fieldset>
          )}
          <p className="mt-4 text-sm text-ink-soft">{tx('You’re asked once on each computer. Change it any time in Settings › Account › Fleet.')}</p>
        </div>
        <div className="mt-6 flex shrink-0 justify-end gap-2">
          <button ref={no} type="button" className="btn btn-outline" disabled={busy} onClick={() => onAnswer([])}>{tx('Not now')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !add.length} onClick={() => onAnswer(add)}>{tx('Add this computer')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Keeps the organizations current: on sign-in or unlock, when the account's keys change, and now and then after that. */
function useAskOrgs(): void {
  useEffect(() => {
    let live = true;
    let asked = '';
    let at = 0;
    const read = (s: CloudStatus) => {
      if (!live) return;
      const account = s.account?.email ?? '';
      if (orgGate(s) !== 'ready' || !account) { asked = ''; setFleetAskOrgs('', []); return; }
      const key = `${account}|${s.sync.keyEpoch ?? ''}`;
      if (key === asked && Date.now() - at < READ_EVERY_MS) return;
      asked = key;
      at = Date.now();
      window.nekko.orgList?.().then((l) => { if (live && asked === key) setFleetAskOrgs(account, l.orgs); }).catch(() => {});
    };
    window.nekko.cloudStatus?.().then(read).catch(() => {});
    const off = window.nekko.onCloudStatus?.(read);
    return () => { live = false; off?.(); };
  }, []);
}

/** Adds this computer to one organization and says what went wrong. False when it was not added. */
export async function addThisComputer(orgId: string): Promise<boolean> {
  try {
    const { sharing, state } = await window.nekko.fleetSetSharing(orgId, true);
    const { account, orgs } = useFleetAsk.getState();
    setFleetAskOrgs(account, orgs.map((o) => (o.id === orgId ? { ...o, sharing } : o)));
    if (state === 'error') useStore.getState().pushToast('info', tx('This computer is added, but its details haven’t reached the organization yet. Nekko Agent keeps trying.'));
    return true;
  } catch (e) {
    useStore.getState().pushToast('error', orgErrorText(e));
    return false;
  }
}

/** Asks whether to add this computer to each organization of the account, after setup and the questions before it. */
export function AddComputerDialog() {
  useAskOrgs();
  const ask = useFleetAsk();
  const settings = useStore((s) => s.settings);
  const onboardingOpen = useStore((s) => s.onboardingOpen);
  const network = useNetworkAsk();
  const [busy, setBusy] = useState(false);

  const due = fleetAskDue(ask);
  if (!settings || !due.length || onboardingOpen || updatesOfferDue(settings, onboardingOpen) || networkAskDue(network)) return null;

  const answer = async (add: string[]) => {
    declineFleetAsk(due.map((o) => o.id).filter((x) => !add.includes(x)));
    setBusy(true);
    try {
      for (const orgId of add) if (!(await addThisComputer(orgId))) postponeFleetAsk(orgId);
    } finally {
      setBusy(false);
    }
  };
  return <AddComputerAskView key={due.map((o) => o.id).join()} orgs={due} busy={busy} onAnswer={(add) => void answer(add)} />;
}
