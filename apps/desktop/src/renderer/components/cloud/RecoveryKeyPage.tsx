import { useEffect, useRef, useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import { tx, useTexts } from '../../texts.js';
import { SettingsBanner } from '../banner/SettingsBanner.js';
import { BannerCat, type CatEyes } from '../look/BannerCat.js';
import { SettingRow } from '../SettingsSection.js';
import { KeyGroups, KeyShown } from './KeyGroups.js';
import { emptyKey, enterKey, groupState, keyIsFull } from './recoveryKeyText.js';
import { saveKit } from './RecoveryKeyDialog.js';

const KeyArt = ({ eyes }: { eyes: CatEyes }) => (
  <>
    <svg x="150" y="-14" width="243" height="243" viewBox="0 0 32 32"><BannerCat eyes={eyes} /></svg>
    <g transform="translate(44 92) scale(7)" shapeRendering="crispEdges"><path className="banner-key" fillRule="evenodd" d="M1 1H7V0H1ZM0 1H1V7H0ZM1 7H7V8H1ZM7 1H8V3H20V5H18V8H16V5H14V7H12V5H8V7H7Z" /></g>
  </>
);

function KitPicture({ printed }: { printed: number }) {
  return (
    <svg key={printed} className="kit-sheet" data-printed={printed > 0 || undefined} width="62" height="80" viewBox="0 0 62 80" aria-hidden="true">
      <rect width="62" height="80" rx="5" fill="#fdfbf6" /><path d="M8 10H34" stroke="#2b1230" strokeWidth="3" /><path d="M8 17H46M8 21H40" stroke="#b9afb7" strokeWidth="1.6" />
      <path d="M8 29H54V41H8Z" fill="none" stroke="#6b2f62" /><path d="M11 33H51M11 37H45" stroke="#6b2f62" strokeWidth="1.6" strokeDasharray="5 2" />
      <path d="M8 48h7v7H8zM20 48h7v7h-7zM8 60h7v7H8zM18 58h3v3h-3zM23 63h4v4h-4z" fill="#2b1230" /><path d="M33 50H54M33 55H50M33 60H54M33 65H46" stroke="#b9afb7" strokeWidth="1.6" />
    </svg>
  );
}

/**
 * Settings > Account > Sync > Recovery key. New, the key is shown to save, then
 * typed back; each group is checked as it goes in, as the key is still here. It
 * is kept only in the page's memory: after that, or once the app restarts, this
 * computer holds no copy and only the engine can check a whole key.
 */
export function RecoveryKeyPage({ recoveryKey, confirmed, email, onConfirmed, onLater }: {
  recoveryKey: string | null; confirmed: boolean; email: string; onConfirmed: () => void; onLater: () => void;
}) {
  useTexts();
  const [step, setStep] = useState<'save' | 'check' | 'saved'>(confirmed ? 'saved' : recoveryKey ? 'save' : 'check');
  const [copied, setCopied] = useState(0);
  const [justCopied, setJustCopied] = useState(false);
  const [printed, setPrinted] = useState(0);
  const [groups, setGroups] = useState(emptyKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Copying and the kit are on the first step only, so what goes wrong with them stays there.
  const [keepError, setKeepError] = useState('');
  const title = useRef<HTMLParagraphElement>(null);

  const copy = async () => {
    if (!recoveryKey) return;
    try { await navigator.clipboard.writeText(recoveryKey); } catch { setKeepError(tx('Could not copy. Select the key and copy it.')); return; }
    setKeepError('');
    setCopied((n) => n + 1);
    setJustCopied(true);
  };
  // The app is not told whether the file was kept: the download can still be canceled.
  const kit = async () => {
    if (!recoveryKey) return;
    try { await saveKit(recoveryKey, email); } catch { setKeepError(tx('Could not make the kit. Copy the key instead.')); return; }
    setKeepError('');
    setPrinted((n) => n + 1);
  };
  useEffect(() => {
    if (!justCopied) return;
    const t = setTimeout(() => setJustCopied(false), 1600);
    return () => clearTimeout(t);
  }, [justCopied, copied]);

  const check = async (typed: string[]) => {
    setBusy(true);
    setError('');
    try {
      await window.nekko.syncConfirmRecoveryKey(typed.join('-'));
      setGroups(emptyKey());
      setStep('saved');
      onConfirmed();
      requestAnimationFrame(() => title.current?.focus());
    } catch (e) { setError(cloudError(e)); } finally { setBusy(false); }
  };
  const expected = recoveryKey?.split('-');
  const type = (next: string[]) => {
    setGroups(next);
    setError('');
    // Every group matches: nothing is left to press. The engine still has the last word.
    if (expected && next.every((g, i) => groupState(g, expected[i]) === 'ok')) void check(next);
  };
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      type(enterKey(emptyKey(), 0, text).groups);
    } catch { setError(tx('Could not read the clipboard. Click the first box and paste there.')); }
  };
  const full = keyIsFull(groups) && groups.every((g, i) => groupState(g, expected?.[i]) !== 'no');

  const HEAD = {
    save: { title: tx('Save your key'), line: tx('If you lose every device, this is the only way to your synced chats.'), eyes: 'open' },
    check: { title: tx('Check your key'), line: tx('Type or paste it from where you saved it.'), eyes: 'open' },
    saved: { title: tx('Saved'), line: tx('Keep it somewhere other than this computer. Nekko Labs does not have it.'), eyes: 'happy' },
  } as const;
  const head = HEAD[step];
  return (
    <div data-testid="recovery-page" data-step={step}>
      <SettingsBanner tone="key" kicker={tx('The way back to your chats')} title={<span ref={title} tabIndex={-1} className="outline-none">{head.title}</span>} line={head.line} data-lit={step === 'saved' || undefined} art={<KeyArt eyes={head.eyes} />} />

      {step === 'save' && recoveryKey && <>
        <KeyShown recoveryKey={recoveryKey} copied={copied} />
        <div className="key-ways">
          <button type="button" onClick={() => void kit()} data-testid="recovery-kit">
            <KitPicture printed={printed} />
            <span><b className="block text-sm font-medium">{tx('Save recovery kit')}</b><span className="text-xs text-ink-faint">{printed ? tx('Check that the file is where you want it before you go on.') : tx('A page to print, with a code your phone can scan')}</span></span>
          </button>
          <button type="button" onClick={() => void copy()} data-testid="recovery-copy">
            <svg width="62" height="80" viewBox="0 0 62 80" fill="none" stroke="var(--ink-faint)" strokeWidth="1.6" aria-hidden="true"><rect x="6" y="14" width="50" height="52" rx="8" fill="var(--surface)" /><circle cx="31" cy="35" r="8" /><path d="M31 43v11m0-4h5" strokeLinecap="round" /></svg>
            <span><b className="block text-sm font-medium" aria-live="polite">{justCopied ? tx('Copied') : tx('Copy')}</b><span className="text-xs text-ink-faint">{tx('For a password manager')}</span></span>
          </button>
        </div>
        {keepError && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{keepError}</p>}
        <p className="mt-(--q-group) max-w-[62ch] text-sm text-ink-soft">{tx('Anyone with this key and your sign-in can read your synced chats.')}</p>
        <div className="mt-(--q-group) flex flex-wrap justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onLater}>{tx('Remind me later')}</button>
          <button type="button" className="btn btn-primary" onClick={() => setStep('check')} data-testid="recovery-continue">{tx('I saved it, check it')}</button>
        </div>
      </>}

      {step === 'check' && <>
        <KeyGroups groups={groups} onChange={type} recoveryKey={recoveryKey} disabled={busy} />
        {error && <p role="alert" className="mt-(--q-tight) text-xs text-danger-text">{error}</p>}
        <div className="mt-(--q-inline) flex flex-wrap justify-end gap-2">
          {recoveryKey && !confirmed && <button type="button" className="btn btn-ghost mr-auto" onClick={() => { setError(''); setStep('save'); }}>{tx('Show the key again')}</button>}
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { if (confirmed) { setGroups(emptyKey()); setError(''); setStep('saved'); } else onLater(); }}>{tx('Later')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void paste()} data-testid="recovery-paste">{tx('Paste')}</button>
          {!recoveryKey && <button type="button" className="btn btn-primary" disabled={busy || !full} onClick={() => void check(groups)} data-testid="recovery-confirm">{busy ? tx('Checking…') : tx('Check')}</button>}
        </div>
      </>}

      {step === 'saved' && (
        <div className="mt-(--q-group)">
          <SettingRow title={tx('Still know where it is?')} detail={tx('Type it once more to be sure. Nothing changes.')} control={<button type="button" className="btn" onClick={() => setStep('check')} data-testid="recovery-check">{tx('Check my key')}</button>} />
        </div>
      )}
    </div>
  );
}
