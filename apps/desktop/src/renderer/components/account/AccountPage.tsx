import React, { useEffect, useMemo, useState } from 'react';
import type { AppSettings, CloudStatus } from '@nekko-agent/shared';
import { msg, tx, useTexts } from '../../texts.js';
import { useStore } from '../../store.js';
import { activeProfile, profilesEnabled } from '../../profiles.js';
import { fleetGate } from '../../fleet.js';
import { cloudApi } from '../../cloudApiHelper.js';
import { ArchiveIcon, CloudIcon, GlobeIcon, ShieldIcon, StarIcon, UserIcon, WandIcon } from '../../icons.js';
import { GfServerIcon } from '../../gentleface-icons.js';
import { ErrorBoundary } from '../ErrorBoundary.js';
import { StatusDot } from '../primitives/index.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { formatBytes, StorageSettings } from '../StorageSettings.js';
import { UsageReportsSection } from '../UsageReports.js';
import { GitHubStarSupport } from '../GitHubStarSupport.js';
import { ProfilesSection } from '../profiles/ProfilesSection.js';
import { AboutYouSection } from '../../views/AboutYouSettings.js';
import { AccountBilling, type BillingGlance } from '../cloud/AccountBilling.js';
import { AccountCloseSection, AccountDataSection, AccountOverviewSection, type AccountProfile } from '../cloud/AccountSettings.js';
import { CloudSignIn, CODE_LIFETIME_MS, hasBeenWelcomed, type PendingCode } from '../cloud/CloudSignIn.js';
import { OrganizationSettings } from '../cloud/OrganizationSettings.js';
import { TeamSwitches } from '../cloud/PlanAndBilling.js';
import { NekkoCloudMark } from '../cloud/NekkoCloudMark.js';
import { SyncSettings } from '../cloud/SyncSettings.js';
import { DeviceArt } from '../cloud/SyncVisual.js';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { orgGate } from '../cloud/orgModel.js';
import { useCloudStatus } from '../cloud/useCloudStatus.js';
import { SettingsHub, SettingsHubHome, SettingsPanel, useSettingsPanelOpen } from '../SettingsPanel.js';
import { goToSettingsPanel, useSettingsPanels } from '../settingsPanels.js';
import { useFleetGlance } from './fleetGlance.js';
import { planWord, syncGlance } from './cloudGlance.js';
import { CloudInvite } from './CloudInvite.js';
import { FleetOnOwnServer } from './FleetOnOwnServer.js';
import { MembershipCard } from './MembershipCard.js';
import { Milestones } from './Milestones.js';
import { hostingLine, ServerPanel, useRemoteStatus } from './ServerPanel.js';
import { YourCat } from './YourCat.js';
import './account.css';

/** The pages only someone signed in has. */
const SIGNED_IN_PAGES = ['plan', 'data'];

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

/** The Plan panel's line: the plan, and the next date that matters. */
export function planLine(status: CloudStatus | null, billing: BillingGlance | null): string {
  const plan = planWord(status?.account?.plan);
  if (billing?.status === 'past_due') return tx('Payment failed');
  if (billing?.status === 'trialing' && billing.trialEndsAt) return tx('Trial, ends {date}', { date: shortDate(billing.trialEndsAt) });
  if (billing?.status === 'active' && billing.currentPeriodEnd) return tx(billing.cancelAtPeriodEnd ? msg('{plan}, ends {date}') : msg('{plan}, renews {date}'), { plan, date: shortDate(billing.currentPeriodEnd) });
  return plan;
}

/** A part of your account, drawn as what it is. Opens its page. */
function Tile({ id, title, line, attention = false, children }: { id: string; title: string; line: string; attention?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={() => goToSettingsPanel(id)} data-settings-open={id}>
      <span className="account-tile-art" aria-hidden="true">{children}</span>
      <span className="text-sm font-medium">{title}</span>
      <span className={`truncate text-xs ${attention ? 'text-warning-text' : 'text-ink-faint'}`}>{line}</span>
    </button>
  );
}

function PlanIncludes({ status }: { status: CloudStatus }) {
  const paid = status.account?.plan === 'pro' || status.account?.plan === 'team' || status.account?.staff === true;
  const word = (on: boolean, yes: string, no: string) => <span className="inline-flex items-center gap-1.5 text-xs text-ink-soft"><StatusDot tone={on ? 'success' : 'neutral'} size={7} />{on ? yes : no}</span>;
  const limit = status.sync.usage?.limit ?? 0;
  return (
    <SettingsSection bare id="plan-includes" title={tx('What you have')}>
      <SettingRow title={tx('Sync')} detail={tx('Your chats, on every device')} control={word(!!status.account?.canSync, tx('Included'), tx('Not included'))} />
      <SettingRow title={tx('Fleet')} detail={tx('Send work to any of your computers')} control={word(paid, tx('Included'), tx('Not included'))} />
      {limit > 0 && <SettingRow title={tx('Encrypted storage')} control={<span className="text-xs text-ink-soft">{formatBytes(limit, true)}</span>} />}
    </SettingsSection>
  );
}

/**
 * Settings > Account (#5763): your membership, sync, fleet and plan as tiles,
 * your milestones and your cat, then a page each for the server, profile,
 * storage, privacy and helping the team.
 */
export function AccountPage({ settings, update, active, goTo }: {
  settings: AppSettings; update: (patch: Partial<AppSettings>) => unknown;
  /** This page is the one on screen. */
  active: boolean; goTo: (page: string) => void;
}) {
  useTexts();
  const [status, setStatus] = useCloudStatus(true);
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [billing, setBilling] = useState<BillingGlance | null>(null);
  const [remote, setRemote] = useRemoteStatus();
  const [signIn, setSignIn] = useState<'welcome' | 'account' | null>(null);
  const [pendingCode, setPendingCode] = useState<PendingCode | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { fleet } = useFleetGlance();
  const serverOpen = useSettingsPanelOpen('hosting');
  const storageOpen = useSettingsPanelOpen('storage');
  const sessions = useStore((s) => s.sessions);
  const hasFleet = useStore((s) => s.hasFleet);
  const computers = useStore((s) => s.computers);

  const signedIn = !!status?.signedIn;
  const email = status?.account?.email;
  useEffect(() => {
    if (!signedIn) { setProfile(null); setBilling(null); setError(''); return; }
    setPendingCode(null);
    let live = true;
    // The card does without the name and date when the service can't be reached.
    void cloudApi<AccountProfile>('GET', '/v1/account/profile').then((p) => { if (live) setProfile(p); }).catch(() => {});
    return () => { live = false; };
  }, [signedIn, email]);

  // Closing the account takes its pages away: forget the open one, so signing in again starts at the overview.
  const signedOut = !!status && !signedIn;
  useEffect(() => {
    if (signedOut && SIGNED_IN_PAGES.includes(useSettingsPanels.getState().account ?? '')) useSettingsPanels.setState({ account: null });
  }, [signedOut]);

  const startSignIn = (create: boolean) => {
    if (pendingCode && Date.now() - pendingCode.sentAt > CODE_LIFETIME_MS) setPendingCode(null);
    setSignIn(create ? 'welcome' : 'account');
  };
  const sells = !!status?.account?.features?.billing;
  const seePlans = signedIn && sells ? () => goToSettingsPanel('plan') : undefined;
  const invite = {
    signedIn, onStart: signedIn ? seePlans : () => startSignIn(true), onSignIn: () => startSignIn(false), onOwnServer: () => goToSettingsPanel('hosting'),
  };

  const syncs = signedIn && status!.sync.phase !== 'needs-plan';
  const gate = orgGate(status);
  const ownFleet = fleetGate(status, computers) === 'ready';
  const mine = useMemo(() => sessions.filter((s) => !s.parentSessionId), [sessions]);
  const firstChatAt = useMemo(() => mine.reduce<number | undefined>((t, s) => (s.createdAt && (t === undefined || s.createdAt < t) ? s.createdAt : t), undefined), [mine]);

  const sync = syncGlance(status);
  const usage = status?.sync.usage;
  const name = profile?.displayName || settings.userName?.trim() || '';
  const editName = () => {
    goToSettingsPanel('profile');
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="account-name-edit"]')?.click());
  };

  const devices = (status?.sync.devices ?? []).filter((d) => !d.revoked && (d.trusted || d.thisDevice));
  const fleetLine = fleet?.computers ? tx('{n} of {total} online', { n: fleet.online, total: fleet.computers }) : hasFleet || ownFleet ? tx('Ready') : tx('Off');
  const resting = sync.tone === 'quiet';

  return (
    <div className="account-page" data-testid="account-page">
      <SettingsHub name={tx('Account')} unavailable={signedIn ? undefined : SIGNED_IN_PAGES}>
      <SettingsHubHome className="account-home">
      <MembershipCard status={status} name={name} memberSince={profile?.createdAt} trialEndsAt={billing?.status === 'trialing' ? billing.trialEndsAt : null}
        fleet={fleet} firstChatAt={firstChatAt} chats={mine.length}
        action={signedIn
          ? <button type="button" className="btn" onClick={editName}>{tx('Edit')}</button>
          : <button type="button" className="btn btn-primary" onClick={() => startSignIn(!hasBeenWelcomed())} data-testid="account-sign-in">{pendingCode ? tx('Enter your sign-in code') : tx('Sign up or sign in')}</button>} />
      <div className="account-tiles">
        <Tile id="cloud" title={tx('Sync')} line={sync.text} attention={sync.tone === 'attention'}>
          {(devices.length ? devices : [{ id: 'this', label: null }]).slice(0, 3).map((d) => <DeviceArt key={d.id} label={d.label} width={56} off={resting} />)}
        </Tile>
        <Tile id="fleet" title={tx('Fleet')} line={fleetLine}>
          <ComputerArt kind="server" state={fleet?.online ? 'free' : 'paused'} width={56} /><ComputerArt kind="pc" state={fleet?.online ? 'free' : 'paused'} width={56} />
        </Tile>
        {signedIn && status && <Tile id="plan" title={tx('Plan and billing')} line={planLine(status, billing)} attention={billing?.status === 'past_due'}><NekkoCloudMark size={60} hop={false} /></Tile>}
      </div>
      {/* Someone with nothing set up sees what Sync is for before they go looking. */}
      {status && !signedIn && <CloudInvite kind="sync" {...invite} />}
      <ErrorBoundary label={msg('Milestones')}><Milestones cloud={status} active={active} /></ErrorBoundary>
      <YourCat settings={settings} />
      <h3 className="settings-more">{tx('More')}</h3>
      </SettingsHubHome>

      {signedIn && status && (
        <SettingsPanel id="plan" title={tx('Plan and billing')} line={planLine(status, billing)} attention={billing?.status === 'past_due'} Icon={StarIcon} row={false}>
          <PlanIncludes status={status} />
          {sells && <ErrorBoundary label={msg('Plan and billing')}><AccountBilling status={status} onBilling={setBilling} /></ErrorBoundary>}
          {/* Decision 0092: how Nekko staff turn billing features on (team accounts only). */}
          {status.account?.plan === 'team' && <TeamSwitches />}
        </SettingsPanel>
      )}

      <SettingsPanel id="cloud" row={false} title={tx('Sync')} line={sync.text} attention={sync.tone === 'attention'} Icon={CloudIcon}>
        <ErrorBoundary label={msg('Sync')}>{syncs ? <SyncSettings /> : <CloudInvite kind="sync" {...invite} />}</ErrorBoundary>
      </SettingsPanel>

      <SettingsPanel id="fleet" row={false} title={tx('Fleet')} Icon={GfServerIcon} line={fleetLine}>
        <ErrorBoundary label={msg('Fleet')}>
          {gate !== 'signed-out' && gate !== 'needs-plan' ? <OrganizationSettings />
            : ownFleet ? <FleetOnOwnServer settings={settings} update={update} />
              : <CloudInvite kind="fleet" {...invite} />}
        </ErrorBoundary>
      </SettingsPanel>

      <SettingsPanel id="hosting" title={tx('Server')} line={hostingLine(remote, status)} Icon={GlobeIcon}>
        <ErrorBoundary label={msg('Server')}>
          <ServerPanel cloud={status} remote={remote} setRemote={setRemote} open={active && serverOpen} onSignIn={() => startSignIn(!hasBeenWelcomed())} onSeePlans={seePlans} />
        </ErrorBoundary>
      </SettingsPanel>

      <SettingsPanel id="profile" title={profilesEnabled(settings) ? tx('Profiles') : tx('Your profile')} line={profilesEnabled(settings) ? activeProfile(settings).name : name} Icon={UserIcon}>
        {signedIn && status && (
          <ErrorBoundary label={msg('Account')}>
            <AccountOverviewSection status={status} busy={busy} setBusy={setBusy} setStatus={setStatus} setError={setError} onProfile={setProfile} />
            {error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
          </ErrorBoundary>
        )}
        <ErrorBoundary label={msg('Profiles')}><ProfilesSection /></ErrorBoundary>
        <AboutYouSection settings={settings} update={update} />
      </SettingsPanel>

      <SettingsPanel id="storage" title={tx('Storage')} line={usage && usage.limit > 0 ? tx('{n} of {total}', { n: formatBytes(usage.bytes + (usage.parts?.shares ?? 0), true), total: formatBytes(usage.limit, true) }) : tx('This computer')} Icon={ArchiveIcon}>
        <ErrorBoundary label={msg('Storage')}>
          <StorageSettings active={active && storageOpen} goTo={goTo} openView={(v) => useStore.getState().setView(v)} refreshSessions={() => useStore.getState().refreshSessions()} />
        </ErrorBoundary>
      </SettingsPanel>

      {signedIn && status && (
        <SettingsPanel id="data" title={tx('Privacy and data')} Icon={ShieldIcon}>
          <ErrorBoundary label={msg('Account')}>
            <AccountDataSection />
            <AccountCloseSection status={status} busy={busy} setBusy={setBusy} setStatus={setStatus} />
          </ErrorBoundary>
        </SettingsPanel>
      )}

      <SettingsPanel id="support" title={tx('Help out the Nekko team')} Icon={WandIcon}>
        <ErrorBoundary label={msg('Usage reports')}><UsageReportsSection settings={settings} update={update} /></ErrorBoundary>
        <ErrorBoundary label={msg('GitHub support')}><GitHubStarSupport /></ErrorBoundary>
      </SettingsPanel>

      </SettingsHub>

      {signIn && <CloudSignIn start={signIn} status={status} pending={pendingCode} onPending={setPendingCode} onClose={() => setSignIn(null)} />}
    </div>
  );
}
