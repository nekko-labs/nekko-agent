import React, { useEffect, useRef } from 'react';
import { useStore } from '../../store.js';
import { openSettingsPage } from '../../settingsPage.js';
import { shareLink } from '../../shareService.js';
import { appDeps, openShared, SharedLinkError, type SharedOpening, type SharedProblem, type SharedStage } from '../../sharedLinkOpen.js';
import './sharedFileLoader.css';
import { tx, useTexts, msg } from '../../texts.js';

/**
 * The card over Library while a share link opens (#4720; design: frames 9-11 of
 * nekko-designs/share-link-open-or-view-design.html): Downloaded, Unlocking on this computer,
 * Opening in Library, then it fades as the file opens full screen. A problem stays on the card
 * with one way forward.
 */

/** Only the newest link counts: a second click replaces the first. */
let current = 0;

/** Moves to Library and opens a share link there. */
export async function openSharedLink(link: { id: string; key: string; ticket?: string }, pace?: number): Promise<void> {
  const run = ++current;
  const store = useStore;
  let state: SharedOpening = { id: link.id, key: link.key, name: null, stage: 'download', problem: null };
  const set = (next: SharedOpening | null) => { if (run === current) store.setState({ sharedOpening: next }); };
  store.getState().setView('artifacts');
  set(state);
  try {
    const path = await openShared(link, appDeps((stage, name, own) => { state = { ...state, stage, name: name ?? state.name, own: own ?? state.own }; set(state); }, pace));
    if (run !== current) return;
    // Library lists the kept copy as Shared with you before it opens (#4728).
    if (!state.own) await store.getState().loadSharedCopies();
    if (run !== current) return;
    store.getState().openInLibrary(path);
    set({ ...state, closing: true });
    setTimeout(() => set(null), 150);
  } catch (e) {
    const problem: SharedProblem = e instanceof SharedLinkError ? e.problem : 'unavailable';
    set({ ...state, problem, detail: e instanceof Error ? e.message : String(e) });
  }
}

const STAGES: Array<[SharedStage, string, string]> = [
  ['download', msg('Downloading from Nekko Cloud'), msg('Downloaded')],
  ['unlock', msg('Unlocking on this computer'), msg('Unlocked')],
  ['open', msg('Opening in Library'), msg('Opening in Library')],
];
const FILL: Record<SharedStage, number> = { download: 0.3, unlock: 0.7, open: 1 };

const PROBLEMS: Record<SharedProblem, [string, string]> = {
  guest: [msg('Verify your email'), msg('Continue in your browser, then choose Open in Nekko Agent. No subscription needed.')],
  'sign-in': [msg('Sign in to open this file'), msg('Only certain people can open this one. Sign in as someone it was shared with, or view it on the web.')],
  denied: [msg('This account can’t open the file'), msg('Ask the person who sent it to add you, or sign in as the address it was shared with.')],
  gone: [msg('This file is no longer shared'), msg('Ask the person who sent it to share it again.')],
  damaged: [msg('This file can’t be opened'), msg('The link doesn’t match the file. Ask the person who sent it for a new link.')],
  unavailable: [msg('Couldn’t open the shared file'), ''],
  'desktop-only': [msg('Open this link in the desktop app'), msg('Shared files open in Nekko Agent on your computer, or on the web.')],
};

function Mark({ state }: { state: 'done' | 'on' | 'next' }) {
  return (
    <span className="shared-loader-mark" data-state={state} aria-hidden="true">
      {state === 'done' && <svg viewBox="0 0 16 16"><path d="M4.5 8.5l2.2 2.2L11.5 5.5" /></svg>}
    </span>
  );
}

export function SharedFileLoader() {
  const opening = useStore((s) => s.sharedOpening);
  return opening ? <SharedFileCard opening={opening} /> : null;
}

/** The card itself, for the state it is given. */
export function SharedFileCard({ opening }: { opening: SharedOpening }) {
  useTexts();
  const primary = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null);
  useEffect(() => { if (opening.problem) primary.current?.focus(); }, [opening.problem]);
  const close = () => useStore.setState({ sharedOpening: null });
  const at = STAGES.findIndex(([s]) => s === opening.stage);
  const web = shareLink(opening);
  const title = opening.name ? tx('Opening “{name}”', { name: opening.name }) : tx('Opening a shared file');

  if (opening.problem) {
    const [heading, words] = PROBLEMS[opening.problem];
    const signIn = opening.problem === 'sign-in';
    const guest = opening.problem === 'guest';
    const offerWeb = guest || signIn || opening.problem === 'denied' || opening.problem === 'unavailable' || opening.problem === 'desktop-only';
    return (
      <div className="shared-loader-veil" data-shared-loader="problem" data-problem={opening.problem}>
        <div className="shared-loader-card shared-loader-problem" role="alertdialog" aria-labelledby="shared-loader-title" aria-describedby="shared-loader-words">
          <h2 id="shared-loader-title">{tx(heading)}</h2>
          <p id="shared-loader-words">{words ? tx(words) : opening.detail}</p>
          <div className="shared-loader-actions">
            {signIn && (
              <button ref={(b) => { primary.current = b; }} type="button" className="btn btn-primary py-1 text-xs" onClick={() => { close(); openSettingsPage('account'); }}>{tx('Sign in')}</button>
            )}
            {offerWeb && (
              <a ref={(a) => { if (!signIn) primary.current = a; }} className={`btn ${guest ? 'btn-primary' : 'btn-outline'} py-1 text-xs`} href={web} target="_blank" rel="noopener noreferrer" onClick={close}>{guest ? tx('Continue in browser') : tx('View on the web')}</a>
            )}
            <button ref={(b) => { if (!offerWeb) primary.current = b; }} type="button" className="btn btn-ghost py-1 text-xs" onClick={close}>{tx('Close')}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shared-loader-veil" data-shared-loader={opening.closing ? 'closing' : 'loading'}>
      <div className="shared-loader-card" role="status" aria-live="polite" aria-busy={!opening.closing}>
        <h2>{title}</h2>
        <p className="shared-loader-sub">{opening.own ? tx('Your file on this computer') : tx('Shared with you · from Nekko Cloud')}</p>
        <div className="shared-loader-meter" role="progressbar" aria-label={tx('Opening the shared file')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(FILL[opening.stage] * 100)}>
          <i style={{ transform: `scaleX(${FILL[opening.stage]})` }} />
        </div>
        <ol className="shared-loader-steps">
          {STAGES.map(([stage, doing, done], i) => {
            // Your own file skips the download and the unlock.
            if (opening.own && stage !== 'open') return null;
            const state = i < at || opening.closing ? 'done' : i === at ? 'on' : 'next';
            return <li key={stage} data-state={state}><Mark state={state} />{tx(state === 'done' ? done : doing)}</li>;
          })}
        </ol>
      </div>
    </div>
  );
}
