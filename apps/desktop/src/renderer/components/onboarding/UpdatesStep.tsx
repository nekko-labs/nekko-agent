import React, { useEffect, useState } from 'react';
import { PLAN_CATALOG, cloudError, type CloudStatus } from '@nekko-agent/shared';
import { useOnboardingT } from '../../onboardingMessages.js';
import { useStore } from '../../store.js';
import { ShieldCheckIcon } from '../../icons.js';
import { OWN_SERVER_URL } from '../../artifactShare.js';
import { CloudSignIn, CODE_LIFETIME_MS, hasBeenWelcomed, type PendingCode } from '../cloud/CloudSignIn.js';
import { SetupNekko, saveEmail } from './AboutYouSteps.js';
import { validEmail } from './aboutYou.js';
import { EXTRA_WEEK_OFFER_ENABLED } from './flags.js';

/** What Nekko Cloud adds, read from the plan catalog (the Pro plan's main points) so setup, the sign-in and the pricing page agree. */
export const cloudPerks = (): string[] => PLAN_CATALOG.plans.find((p) => p.id === 'pro')?.points ?? [];

/**
 * Setup's second page: updates by email, first. Email field and Keep me posted
 * (disabled until the address is valid), the promise, a fold-out for what Nekko
 * Cloud is (Create an account, See plans, Use my own server), and Not now. Sign in sits in the header corner (`SetupSignIn`).
 * Keep me posted joins the update list through `saveEmail`, which keeps the
 * address and retries later when Nekko Cloud can't be reached.
 *
 * The extra-week link and its page are built but hidden behind
 * `EXTRA_WEEK_OFFER_ENABLED` (off, Floop #4598).
 */
export function UpdatesStep({
  onContinue,
  onNotNow,
  onCreateAccount,
  extraWeek = EXTRA_WEEK_OFFER_ENABLED,
}: {
  onContinue: () => void;
  onNotNow: () => void;
  /** Open Nekko Cloud's create-account window. */
  onCreateAccount: () => void;
  extraWeek?: boolean;
}) {
  const t = useOnboardingT();
  const settings = useStore((s) => s.settings);
  const [email, setEmail] = useState(() => settings?.userEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState<'main' | 'week'>('main');
  const ok = validEmail(email);

  // "Check your inbox" shows for a moment, then setup moves on by itself.
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(onContinue, 1400);
    return () => clearTimeout(timer);
  }, [sent, onContinue]);

  const submit = async () => {
    if (!ok || busy || sent) return;
    setBusy(true);
    try {
      const error = await saveEmail(email, settings?.userName);
      if (error) {
        // The address is saved here and sent later; say so and carry on.
        useStore.getState().pushToast('error', t('emailSavedLocally', { error }));
        onContinue();
      } else {
        setSent(true);
      }
    } finally {
      setBusy(false);
    }
  };

  if (page === 'week') {
    return (
      <div className="flex w-full flex-col items-center text-center">
        <SetupNekko size={56} happy />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">{t('weekTitle')}</h1>
        <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-soft">{t('weekBody')}</p>
        <button type="button" className="btn btn-primary mt-6" onClick={onCreateAccount}>{t('createAccount')}</button>
        <button type="button" className="btn btn-ghost mt-2" onClick={() => setPage('main')}>{t('weekNo')}</button>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col items-center">
      <SetupNekko size={48} />
      <h1 className="mt-5 max-w-md text-center text-2xl font-semibold tracking-tight">{t('updatesTitle')}</h1>
      <p className="mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft">{t('updatesSub')}</p>

      {sent ? (
        <p role="status" className="mt-6 max-w-sm text-center text-sm text-ink-soft">
          <b className="font-semibold text-ink">{t('checkInbox')}</b> {t('checkInboxBody', { email: email.trim() })}
        </p>
      ) : (
        <form className="mt-6 flex w-full max-w-md items-center gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input
            type="email"
            className="input h-10 min-w-0 flex-1"
            aria-label={t('email')}
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn btn-primary" disabled={!ok || busy}>{t('keepPosted')}</button>
        </form>
      )}

      <p className="mt-4 flex max-w-md items-start gap-2 text-xs leading-relaxed text-ink-faint">
        <ShieldCheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t('updatesPromise')}</span>
      </p>

      <div className="mt-6 w-full max-w-md">
        <button
          type="button"
          className="btn btn-ghost"
          aria-expanded={more}
          aria-controls="setup-cloud-more"
          onClick={() => setMore((v) => !v)}
        >
          {t('cloudWhat')} <span aria-hidden="true" className={`ml-1 inline-block transition-transform ${more ? 'rotate-180' : ''}`}>▾</span>
        </button>
        {more && (
          <div id="setup-cloud-more" className="mt-2 text-sm">
            <p className="text-ink-soft">{t('cloudLead')}</p>
            <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-ink">
              {cloudPerks().map((perk) => <li key={perk}>{perk}</li>)}
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn" onClick={onCreateAccount}>{t('createAccount')}</button>
              <button type="button" className="btn btn-ghost" onClick={() => void window.nekko.openPath('https://nekkoagent.com/pricing').catch(() => {})}>{t('seePlans')}</button>
              <button type="button" className="btn btn-ghost" onClick={() => void window.nekko.openPath(OWN_SERVER_URL).catch(() => {})}>{t('ownServer')}</button>
            </div>
          </div>
        )}
      </div>

      {extraWeek && (
        <button type="button" className="btn btn-ghost mt-4" onClick={() => setPage('week')}>{t('extraWeek')} →</button>
      )}
      <button type="button" className="btn btn-ghost mt-6" onClick={onNotNow}>{t('notNow')}</button>
    </div>
  );
}

/**
 * Nekko Cloud's own sign-in window (the one in Settings > Account), opened from
 * setup. `start` is `account` to sign in, `welcome` to create an account (it
 * leads to the waitlist while sign-up is closed, as it does everywhere). When
 * it closes with an account signed in, `onSignedIn` lets setup move on.
 */
export function SetupCloudSignIn({ start, onClose, onSignedIn }: { start: 'welcome' | 'account'; onClose: () => void; onSignedIn: () => void }) {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [pending, setPending] = useState<PendingCode | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    window.nekko.cloudStatus().then((s) => { if (live) setStatus(s); }).catch((e) => { if (live) setError(cloudError(e)); });
    window.nekko.cloudRefresh().then((s) => { if (live) setStatus(s); }).catch(() => {});
    const off = window.nekko.onCloudStatus((s) => { if (live) setStatus(s); });
    return () => { live = false; off(); };
  }, []);
  useEffect(() => { if (status?.signedIn) setPending(null); }, [status?.signedIn]);

  const stale = pending && Date.now() - pending.sentAt > CODE_LIFETIME_MS;
  return (
    <>
      <CloudSignIn
        start={start === 'account' && !hasBeenWelcomed() ? 'welcome' : start}
        status={status}
        pending={stale ? null : pending}
        onPending={setPending}
        onClose={() => { onClose(); if (status?.signedIn) onSignedIn(); }}
      />
      {error && <p role="alert" className="sr-only">{error}</p>}
    </>
  );
}
