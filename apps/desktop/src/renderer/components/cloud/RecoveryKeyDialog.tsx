import { useState } from 'react';
import { cloudError } from '@nekko-agent/shared';
import { KeyGroups, KeyShown } from './KeyGroups.js';
import { emptyKey, keyIsFull } from './recoveryKeyText.js';
import './cloud.css';
import { tx, useTexts } from '../../texts.js';

/**
 * The recovery key in the Nekko Cloud walkthrough: shown once as sync is turned
 * on, then typed back so we know it was saved. It is the only way back to the
 * synced chats if every device is lost: Nekko Labs doesn't have it and can't
 * reset it. In Settings it is a page of its own (RecoveryKeyPage).
 */
export function RecoveryKeySteps({ recoveryKey, email, onDone }: {
  recoveryKey: string | null; email: string; onDone: (confirmed: boolean) => void;
}) {
  const [step, setStep] = useState<'show' | 'confirm'>(recoveryKey ? 'show' : 'confirm');
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copies, setCopies] = useState(0);
  const [typed, setTyped] = useState(emptyKey);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const copy = async () => {
    if (!recoveryKey) return;
    await navigator.clipboard.writeText(recoveryKey);
    setCopied(true);
    setCopies((n) => n + 1);
    setTimeout(() => setCopied(false), 1600);
  };

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await window.nekko.syncConfirmRecoveryKey(typed.join('-'));
      onDone(true);
    } catch (e) {
      setError(cloudError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
        {step === 'show' && recoveryKey ? (
          <>
            <h1 id="recovery-title">{tx('Save your recovery key')}</h1>
            <p className="cloud-lede">
              Sync is on. If you ever lose every device, this key is the only way back to your chats. We can't reset it.
            </p>
            <KeyShown recoveryKey={recoveryKey} copied={copies} />
            <div className="mt-3 flex gap-2">
              <button className="btn btn-outline flex-1 py-1! text-xs!" onClick={() => void copy()}>{copied ? tx('Copied') : tx('Copy')}</button>
              <button className="btn btn-outline flex-1 py-1! text-xs!" onClick={() => { setError(''); saveKit(recoveryKey, email).catch(() => setError(tx('Could not make the kit. Copy the key instead.'))); }} data-testid="recovery-kit">{tx('Save recovery kit')}</button>
            </div>
            {error && <p role="alert" className="mt-2 text-xs text-(--danger)">{error}</p>}
            <p className="mt-3 text-xs leading-relaxed text-ink-faint">Keep it somewhere other than this computer: a password manager, or the printed kit with your important papers. Anyone with this key and your sign-in can read your synced chats.</p>
            <label className="mt-4 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} data-testid="recovery-saved" />
              I've saved my recovery key somewhere safe
            </label>
            <div className="mt-4 flex gap-2">
              <button className="btn btn-ghost flex-1 text-xs!" onClick={() => onDone(false)}>{tx('Remind me later')}</button>
              <button className="btn btn-primary flex-1" disabled={!saved} onClick={() => { setError(''); setStep('confirm'); }} data-testid="recovery-continue">{tx('Continue')}</button>
            </div>
          </>
        ) : (
          <>
            <h1 id="recovery-title">{tx('Check your recovery key')}</h1>
            <p className="cloud-lede">Type or paste it from where you saved it, to make sure it's right.</p>
            <KeyGroups groups={typed} onChange={(g) => { setTyped(g); setError(''); }} recoveryKey={recoveryKey} disabled={busy} />
            {error && <p role="alert" className="mt-2 text-xs text-(--danger)">{error}</p>}
            <div className="mt-4 flex gap-2">
              <button className="btn btn-ghost flex-1 text-xs!" onClick={() => onDone(false)}>{tx('Later')}</button>
              <button className="btn btn-primary flex-1" disabled={busy || !keyIsFull(typed)} onClick={() => void confirm()} data-testid="recovery-confirm">
                {busy ? tx('Checking…') : tx('Confirm')}
              </button>
            </div>
          </>
        )}
    </>
  );
}

/** A one-page recovery kit (HTML, prints well) with the key as text and as a QR code for the phone. */
export async function saveKit(key: string, email: string) {
  const { qrSvgUrl } = await import('../../qr.js');
  const qr = qrSvgUrl(key, { level: 'M', margin: 1 });
  const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Nekko Agent recovery kit</title>
<style>body{font:14px/1.5 system-ui,sans-serif;color:#17171d;max-width:640px;margin:40px auto;padding:0 24px}
h1{font-size:22px;margin:0 0 4px}.muted{color:#52525e}.key{display:grid;grid-template-columns:repeat(4,auto);gap:8px 16px;justify-content:start;font:600 18px/1.3 ui-monospace,monospace;letter-spacing:.06em;padding:18px;border:1.5px solid #5a2352;border-radius:12px;margin:20px 0}
.row{display:flex;gap:28px;align-items:flex-start}ol{padding-left:18px}.box{border:1px dashed #b9b9c6;border-radius:8px;height:46px;margin-top:4px}</style></head>
<body><h1>Nekko Agent recovery kit</h1><p class="muted">For ${esc(email)} · made ${esc(date)}</p>
<div class="key">${key.split('-').map((g) => `<span>${g}</span>`).join('')}</div>
<div class="row"><img src="${qr}" width="180" height="180" alt="Recovery key QR code"><div>
<p><strong>What this is.</strong> Your chats sync end-to-end encrypted. This key can unlock them if you lose every device you use Nekko Agent on. Nekko Labs doesn't have it and can't reset it.</p>
<ol><li>Sign in to Nekko Cloud on the new device.</li><li>In Settings, open Account, then Sync (on a phone, Nekko Cloud), and choose <em>Use my recovery key</em>.</li><li>Type the key above, or scan the code with the Nekko Agent iPhone app.</li></ol></div></div>
<p><strong>Keep it safe.</strong> Store this page with your important papers or in a password manager. Anyone with this key and your sign-in can read your synced chats.</p>
<p class="muted">Where I keep this:</p><div class="box"></div></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Nekko Agent recovery kit.html';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
