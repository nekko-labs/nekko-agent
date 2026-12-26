import React, { useEffect, useRef, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { openSettingsPage } from '../../settingsPage.js';
import { tx, useTexts } from '../../texts.js';
import { CloudSignIn, hasBeenWelcomed, type PendingCode } from '../cloud/CloudSignIn.js';
import { Computers, CreateOrg, Invites, Members, ShareRow, useOrganization } from '../cloud/OrganizationSettings.js';
import { canManage } from '../cloud/orgModel.js';
import { SyncSettings } from '../cloud/SyncSettings.js';
import { openSettingsPanel } from '../settingsPanels.js';
import { goToGuide, type GuideStep } from './openFleetSetup.js';

/**
 * Fleet's setup for a team or company, on the Fleet page: name the fleet or
 * join one, share computers, invite people. A fleet is an organization in
 * Nekko Cloud, so signing in and unlocking happen here too, before the first
 * step can. Groups, join keys and rules (fleet-introduction-design-v3, "Setup:
 * a company") need the service first and are not here.
 */
export const TEAM_STEPS = ['team', 'shared', 'people'] as const satisfies readonly GuideStep[];
export type TeamStep = (typeof TEAM_STEPS)[number];
export const isTeamStep = (s: GuideStep): s is TeamStep => (TEAM_STEPS as readonly GuideStep[]).includes(s);

export function TeamGuide({ step, onClose }: { step: TeamStep; onClose: () => void }) {
  useTexts();
  const root = useRef<HTMLDivElement>(null);
  const p = useOrganization(root);
  const org = p.detail;
  const ready = p.gate === 'ready';
  // Without a fleet there is nothing to share or invite to yet.
  const at: TeamStep = ready && org ? step : 'team';
  const foot = (back: GuideStep, next: string | null, onNext: () => void) => <div className="fleet-guide-foot">
    <button type="button" className="btn btn-quiet" onClick={() => goToGuide(back)}>{tx('Back')}</button>
    {next && <button type="button" className="btn btn-primary ml-auto" data-fleet-team-next disabled={!!p.busy} onClick={onNext}>{next}</button>}
  </div>;
  const problem = p.error && <div className="mt-3 flex flex-wrap items-center gap-2">
    <p role="alert" className="text-xs text-danger-text">{p.error}</p>
    {p.unavailable && <button type="button" className="btn" disabled={p.loading || !!p.busy} onClick={p.onRetry}>{tx('Try again')}</button>}
  </div>;
  return <div ref={root} data-fleet-team={at}>
    {at === 'team' && <>
      <h2>{!ready ? tx('Share computers with your team') : org ? tx('Your fleet') : tx('Name your fleet')}</h2>
      <p className="fleet-guide-lead">{!ready ? tx('A shared fleet needs a Nekko Cloud account. Its list of computers is encrypted.') : org ? tx('Set this one up, or make another.') : tx('Usually the name of your team or company.')}</p>
      {!ready ? <Gate gate={p.gate} onSeePlans={p.onSeePlans} /> : p.loading ? <p className="text-sm text-ink-faint">{tx('Loading…')}</p> : !p.unavailable && <>
        {p.orgs.length > 0 && <div role="radiogroup" aria-label={tx('Your fleet')} className="flex flex-wrap gap-1">
          {p.orgs.map((o) => <button key={o.id} type="button" role="radio" aria-checked={o.id === org?.id} className="quiet-tab" onClick={() => p.onSelect(o.id)}>{o.name}</button>)}
          {!p.creating && <button type="button" className="btn" data-fleet-team-new onClick={() => p.onCreating?.(true)}>{tx('New fleet')}</button>}
        </div>}
        {p.invites.length > 0 && <Invites invites={p.invites} busy={p.busy} onAccept={p.onAccept} primary={!org} />}
        {(!p.orgs.length || p.creating) && <CreateOrg busy={!!p.busy} cancel={p.orgs.length > 0} onCreate={async (name) => { await p.onCreate(name); goToGuide('shared'); }} onClose={() => p.onCreating?.(false)} />}
      </>}
      {problem}
      {foot('open', org && !p.creating ? tx('Continue') : null, () => goToGuide(org?.hasKey ? 'shared' : 'people'))}
    </>}
    {at === 'shared' && org && <>
      <h2>{tx('Which computers join {name}?', { name: org.name })}</h2>
      <p className="fleet-guide-lead">{tx('Share this one here. On your others, sign in with the same account and share them the same way. They show up by themselves.')}</p>
      <ShareRow org={org} busy={p.busy} onSetSharing={p.onSetSharing} />
      <Computers {...p} org={org} />
      {problem}
      {foot('team', tx('Continue'), () => goToGuide('people'))}
    </>}
    {at === 'people' && org && <>
      <h2>{tx('Who is in {name}?', { name: org.name })}</h2>
      <p className="fleet-guide-lead">{tx('People you invite see who is in the fleet. Seeing its computers and running work on them is not ready yet.')}</p>
      <Members {...p} org={org} manager={canManage(org.role)} />
      {problem}
      {/* Someone who joined can't share or see computers yet (#5858), so that step is skipped. */}
      {foot(org.hasKey ? 'shared' : 'team', tx('Go to Fleet'), onClose)}
    </>}
  </div>;
}

/** What has to happen before a fleet can be shared, done here rather than in Settings. Buying a plan is the one thing kept there. */
function Gate({ gate, onSeePlans }: { gate: ReturnType<typeof useOrganization>['gate']; onSeePlans?: () => void }) {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<PendingCode | null>(null);
  useEffect(() => {
    let live = true;
    window.nekko.cloudStatus().then((s) => { if (live) setStatus(s); }, () => {});
    const off = window.nekko.onCloudStatus((s) => { if (live) setStatus(s); });
    return () => { live = false; off(); };
  }, []);
  return <div data-fleet-team-gate={gate}>
    {gate === 'signed-out' && <button type="button" className="btn btn-primary" data-fleet-team-sign-in onClick={() => setOpen(true)}>{tx('Sign in to Nekko Cloud')}</button>}
    {gate === 'needs-plan' && <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-ink-soft">{tx('Organizations are part of Nekko Cloud Pro and Enterprise.')}</p>
      {onSeePlans && <button type="button" className="btn" onClick={() => { openSettingsPanel('plan'); openSettingsPage('account'); }}>{tx('See plans')}</button>}
    </div>}
    {(gate === 'needs-setup' || gate === 'locked') && <SyncSettings />}
    {/* Stays open past sign-in: its later steps are the plan and the recovery key. */}
    {open && <CloudSignIn start={hasBeenWelcomed() ? 'account' : 'welcome'} status={status} pending={pending} onPending={setPending} onClose={() => setOpen(false)} />}
  </div>;
}
