import React, { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { PLAN_CATALOG, cloudError, type AppSettings, type CloudStatus } from '@nekko-agent/shared';
import { useOnboardingT } from '../../onboardingMessages.js';
import { useStore } from '../../store.js';
import { ShieldCheckIcon } from '../../icons.js';
import { GfCloseIcon } from '../../gentleface-icons.js';
import { Modal } from '../primitives/Modal.js';
import { OWN_SERVER_URL } from '../../artifactShare.js';
import { CloudSignIn, CODE_LIFETIME_MS, hasBeenWelcomed, type PendingCode } from '../cloud/CloudSignIn.js';
import { SETUP_NEKKO_SIZE, SetupNekko, saveEmail } from './AboutYouSteps.js';
import { validEmail } from './aboutYou.js';
import { EXTRA_WEEK_OFFER_ENABLED } from './flags.js';

/** What Nekko Cloud adds, read from the plan catalog (the Pro plan's main points) so setup, the sign-in and the pricing page agree. */
export const cloudPerks = (): string[] => PLAN_CATALOG.plans.find((p) => p.id === 'pro')?.points ?? [];

/**
 * The Nekko Cloud updates offer: updates by email, first. Email field and Keep me
 * posted (disabled until the address is valid), the promise, and a fold-out for
 * what Nekko Cloud is (Create an account, See plans, Use my own server). It used to
 * be setup's second page; it now opens as a pop-up (`UpdatesDialog`) on the main
 * screen once setup is done, so it closes with an X. Every button but the primary Keep me posted is outlined.
 * Keep me posted joins the update list through `saveEmail`, which keeps the
 * address and retries later when Nekko Cloud can't be reached.
 *
 * The extra-week link and its page are built but hidden behind
 * `EXTRA_WEEK_OFFER_ENABLED` (off, Floop #4598).
 */
export function UpdatesOffer({
  onClose,
  onCreateAccount,
  extraWeek = EXTRA_WEEK_OFFER_ENABLED,
}: {
  /** The X, Escape, a click outside, or what follows a sent address. */
  onClose: () => void;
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

  // "Check your inbox" shows for a moment, then the pop-up closes by itself.
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(onClose, 1400);
    return () => clearTimeout(timer);
  }, [sent, onClose]);

  const submit = async () => {
    if (!ok || busy || sent) return;
    setBusy(true);
    try {
      const error = await saveEmail(email, settings?.userName);
      if (error) {
        // The address is saved here and sent later; say so and carry on.
        useStore.getState().pushToast('error', t('emailSavedLocally', { error }));
        onClose();
      } else {
        setSent(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const closeButton = (
    // Tucked into the pop-up's corner: the negative offsets cancel most of its 24px padding.
    <button type="button" className="btn btn-ghost absolute -right-3 -top-3 px-2" aria-label={t('close')} onClick={onClose}>
      <GfCloseIcon className="h-4 w-4" />
    </button>
  );

  if (page === 'week') {
    return (
      <div className="relative flex w-full flex-col items-center text-center">
        <SetupNekko size={SETUP_NEKKO_SIZE} happy />
        <h2 id={OFFER_TITLE_ID} className="mt-5 text-2xl font-semibold tracking-tight">{t('weekTitle')}</h2>
        <p className="mt-2 max-w-md text-sm leading-relaxed text-ink-soft">{t('weekBody')}</p>
        <button type="button" className="btn btn-primary mt-6" onClick={onCreateAccount}>{t('createAccount')}</button>
        <button type="button" className="btn btn-outline mt-2" onClick={() => setPage('main')}>{t('weekNo')}</button>
        {closeButton}
      </div>
    );
  }

  return (
    <div className="relative flex w-full flex-col items-center">
      {/* Nekko on the left, centred on the title beside him. The right padding keeps the title clear of the X. */}
      <div className="flex w-full max-w-md items-center gap-4 pr-6">
        <div className="shrink-0"><SetupNekko size={SETUP_NEKKO_SIZE} /></div>
        <h2 id={OFFER_TITLE_ID} className="min-w-0 text-xl font-semibold tracking-tight">{t('updatesTitle')}</h2>
      </div>

      {sent ? (
        <p role="status" className="mt-6 max-w-sm text-center text-sm text-ink-soft">
          <b className="font-semibold text-ink">{t('checkInbox')}</b> {t('checkInboxBody', { email: email.trim() })}
        </p>
      ) : (
        <div className="mt-6 w-full max-w-md">
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <input
              type="email"
              className="input h-10 min-w-0 flex-1"
              aria-label={t('email')}
              aria-describedby="updates-offer-sub"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
            <button type="submit" className="btn btn-primary" disabled={!ok || busy}>{t('keepPosted')}</button>
          </form>
          {/* What the address is for, right under the field it describes. */}
          <p id="updates-offer-sub" className="mt-2 text-sm leading-relaxed text-ink-soft">{t('updatesSub')}</p>
        </div>
      )}

      <p className="mt-4 flex max-w-md items-start gap-2 text-xs leading-relaxed text-ink-faint">
        <ShieldCheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t('updatesPromise')}</span>
      </p>

      <div className="mt-6 w-full max-w-md">
        <button
          type="button"
          className="btn btn-outline"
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
              <button type="button" className="btn btn-outline" onClick={onCreateAccount}>{t('createAccount')}</button>
              <button type="button" className="btn btn-outline" onClick={() => void window.nekko.openPath('https://nekkoagent.com/pricing').catch(() => {})}>{t('seePlans')}</button>
              <button type="button" className="btn btn-outline" onClick={() => void window.nekko.openPath(OWN_SERVER_URL).catch(() => {})}>{t('ownServer')}</button>
            </div>
          </div>
        )}
      </div>

      {extraWeek && (
        <button type="button" className="btn btn-outline mt-4" onClick={() => setPage('week')}>{t('extraWeek')} →</button>
      )}
      {/* Last in the DOM so focus opens on the email field; drawn top-right. */}
      {closeButton}
    </div>
  );
}

const OFFER_TITLE_ID = 'updates-offer-title';

/** Whether the pop-up is due: setup is finished and has asked for it, and it was not shown yet. */
export const updatesOfferDue = (settings: AppSettings | null | undefined, onboardingOpen: boolean): boolean =>
  !!settings && !onboardingOpen && !!settings.onboarding?.completedAt && settings.onboarding.cloudOffer === 'pending';

/**
 * The offer as a pop-up over the main screen, once, after setup finishes (setup sets
 * `onboarding.cloudOffer` to `pending`; closing it any way sets `shown`). Setup does
 * not ask for it when signing in brought the account's answers back, or an email was already given. It waits
 * for setup to close, and the auto-update question (`UpdateBanner`) waits for it, so
 * two prompts never open together.
 */
export function UpdatesDialog() {
  const t = useOnboardingT();
  const { settings, onboardingOpen } = useStore(useShallow((s) => ({ settings: s.settings, onboardingOpen: s.onboardingOpen })));
  const [signIn, setSignIn] = useState(false);
  // Closes at once, before the write lands, so a failed save can never leave the pop-up stuck open.
  const [closed, setClosed] = useState(false);
  const due = !closed && updatesOfferDue(settings, onboardingOpen);

  const markShown = useCallback(async () => {
    setClosed(true);
    const current = useStore.getState().settings?.onboarding;
    if (!current || current.cloudOffer === 'shown') return;
    try {
      useStore.setState({ settings: await window.nekko.updateSettings({ onboarding: { ...current, cloudOffer: 'shown' } }) });
    } catch {
      // Not saved: closed for this run, and it may show once more next launch, which beats trapping the user.
    }
  }, []);

  return (
    <>
      {due && (
        <Modal
          title={t('updatesTitle')}
          labelledBy={OFFER_TITLE_ID}
          onClose={() => void markShown()}
          overlayClassName="p-5"
          className="relative w-[480px] max-w-full overflow-y-auto rounded-2xl bg-surface p-6 shadow-(--shadow-float) max-h-full"
        >
          <UpdatesOffer onClose={() => void markShown()} onCreateAccount={() => { setSignIn(true); void markShown(); }} />
        </Modal>
      )}
      {signIn && <SetupCloudSignIn start="welcome" onClose={() => setSignIn(false)} onSignedIn={() => {}} />}
    </>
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
