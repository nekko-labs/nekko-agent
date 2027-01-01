import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { CloudStatus, FleetComputerView, FleetList, OrgDetail, OrgMember, OrgSummary, PendingOrgInvite } from '@nekko-agent/shared';
import { ComputerArt } from '../fleet/ComputerArt.js';
import { SettingsBanner } from '../banner/SettingsBanner.js';
import { BannerCat } from '../look/BannerCat.js';
import { SlideToggle } from '../library/SlideToggle.js';
import { FleetArt, FleetBanner, bannerComputers } from './FleetBanner.js';
import { SettingRow, SettingsSection } from '../SettingsSection.js';
import { StatusDot } from '../primitives/index.js';
import { Toggle } from '../primitives/Toggle.js';
import {
  FLEET_FAST_PATH, canManage, canOpen, loadFleet, loadOrgs, lastSeen, openOnComputer, orgErrorText, fleetPollMs, orgGate, orgListErrorText, osLabel, reachNote, relayPresenceKey, runnerLines,
  roleLabel, setSharing, sortComputers, splitModels, validEmail, type OrgGate, type OrgSnapshot,
} from './orgModel.js';
import { addCreatedSession, setHasFleet, useStore } from '../../store.js';
import { declineFleetAsk, setFleetAskOrgs } from '../../fleetAsk.js';
import { putCachedSession } from '../../sessionCache.js';
import { LongList } from './LongList.js';
import { useFleetGlance } from '../account/fleetGlance.js';
import { goToSettingsPanel } from '../settingsPanels.js';
import { useFleetInSidebar } from '../account/FleetOnOwnServer.js';
import { saveSettings } from '../../settingsIndex.js';
import './cloud.css';
import { tx, useTexts } from '../../texts.js';

/** Cloud status events can arrive every second while syncing; the lists need no more than this. */
const EVENT_REFRESH_MS = 3000;

export interface OrgHandlers {
  onSelect(orgId: string): void;
  onCreate(name: string): Promise<void>;
  onRetry(): void;
  onAccept(inviteId: string): void;
  onInvite(email: string, role: 'admin' | 'member'): void;
  onRevokeInvite(inviteId: string): void;
  onRemoveMember(member: OrgMember): void;
  onSetSharing(on: boolean): void;
  /** Open a chat on one of your own listed computers. Resolves when it is open; rejects with what to do. */
  onOpenChat?: (c: FleetComputerView) => Promise<void>;
  onGoToSync(): void;
  /** Owners only: the fleet, its invitations and its list of computers. */
  onDelete?: () => void;
  /** Fleet's own page. */
  onOpenFleet?: () => void;
  /** Absent while plans and billing are switched off (#2724). */
  onSeePlans?: () => void;
}

export interface OrgViewProps extends OrgHandlers {
  gate: OrgGate;
  /** Nothing loaded yet. */
  loading: boolean;
  orgs: OrgSummary[];
  selectedId?: string | null;
  invites: PendingOrgInvite[];
  detail: OrgDetail | null;
  fleet: FleetList | null;
  /** Why the last call failed, in plain words. */
  error: string;
  /** The lists could not be loaded at all (an older engine, or offline). */
  unavailable?: boolean;
  fleetError: string;
  busy: string;
  /** The name form for a new fleet is open. */
  creating?: boolean;
  onCreating?: (open: boolean) => void;
  /** Whether Fleet shows in the sidebar; absent leaves the row out. */
  sidebar?: { on: boolean; set: (on: boolean) => void };
  /** The computer a chat is on its way to. */
  sending?: string | null;
  /** For "Last seen" wording; tests pin it. */
  now?: number;
}

/** The Fleet panel of Settings > Account: your organization, whether this computer is shared with it, and its computers. */
export function OrganizationView(p: OrgViewProps) {
  // Signed out: the Account page shows what Fleet is for instead.
  if (p.gate === 'signed-out') return null;
  const org = p.detail;
  const hasOrgs = p.orgs.length > 0;
  const ready = p.gate === 'ready' && !p.loading && !p.unavailable;
  // Nothing yet and nobody asking: the page is the name form.
  const first = ready && !hasOrgs && !p.invites.length;
  return (
    <SettingsSection bare id="organization" title={tx('Fleet')} aria-label={tx('Fleet')} data-testid="org-settings">
      {first && (
        <SettingsBanner tone="fleet" kicker={tx('Your computers, working as one')} title={tx('No fleet yet')} line={tx('Name one, then choose which computers to share.')}
          art={<FleetArt happy={false} computers={[{ id: 'a', kind: 'laptop', online: false }, { id: 'b', kind: 'pc', online: false }]} />} data-testid="fleet-none" />
      )}
      {p.gate === 'needs-plan' && (
        <div className="sync-row mt-(--q-inline)" data-testid="org-needs-plan">
          <p className="text-sm text-ink-soft">{tx('Organizations are part of Nekko Cloud Pro and Enterprise.')}</p>
          {p.onSeePlans && <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={p.onSeePlans}>{tx('See plans')}</button>}
        </div>
      )}
      {p.gate === 'needs-setup' && (
        <div className="sync-row mt-(--q-inline)" data-testid="org-needs-setup">
          <p className="text-sm text-ink-soft">Turn on sync first. Organizations use the same encryption key as your synced chats.</p>
          <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={p.onGoToSync}>{tx('Go to Sync')}</button>
        </div>
      )}
      {p.gate === 'locked' && (
        <div className="sync-row mt-(--q-inline)" data-testid="org-locked">
          <p className="text-sm text-ink-soft">Unlock your account on this computer to use organizations. Use your recovery key, or approve this computer from another device, in Sync.</p>
          <button className="btn btn-ghost shrink-0 py-1! text-xs!" onClick={p.onGoToSync}>{tx('Go to Sync')}</button>
        </div>
      )}
      {first && <>
        <CreateOrg busy={!!p.busy} onCreate={p.onCreate} onClose={() => p.onCreating?.(false)} cancel={false} suggest={tx('Home')} />
        <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Your chats are never shared.')}</p>
      </>}
      {p.gate === 'ready' && <Ready {...p} org={org} />}
      {p.gate === 'ready' && p.error && (
        <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
          <p role={p.unavailable ? 'status' : 'alert'} className={`text-xs ${p.unavailable ? 'text-ink-soft' : 'text-danger-text'}`} data-testid="org-error">{p.error}</p>
          {p.unavailable && <button className="btn btn-ghost" onClick={p.onRetry} disabled={p.loading || !!p.busy} data-testid="org-retry">{tx('Try again')}</button>}
        </div>
      )}
    </SettingsSection>
  );
}

function Ready(p: OrgViewProps & { org: OrgDetail | null }) {
  const { org } = p;
  if (p.loading) return <p className="mt-(--q-inline) text-sm text-ink-faint" data-testid="org-loading">{tx('Loading…')}</p>;
  const hasOrgs = p.orgs.length > 0;
  // Without a fleet, the first invitation is the page; the rest, and any beside a fleet, are rows.
  const [first, ...others] = p.invites;
  const rows = hasOrgs ? p.invites : others;
  return (
    <>
      {!hasOrgs && first && <InviteBanner invite={first} busy={p.busy} onAccept={p.onAccept} />}
      {hasOrgs && p.orgs.length > 1 && (
        <div className="flex flex-wrap gap-1" role="tablist" aria-label={tx('Your organizations')}>
          {p.orgs.map((o) => (
            <button key={o.id} type="button" role="tab" aria-selected={o.id === (p.selectedId ?? org?.id)} className="quiet-tab" onClick={() => p.onSelect(o.id)}>{o.name}</button>
          ))}
        </div>
      )}
      {org && <OrgBody key={org.id} {...p} org={org} />}
      {rows.length > 0 && <Invites invites={rows} busy={p.busy} onAccept={p.onAccept} primary={false} />}
      {(hasOrgs || p.invites.length > 0) && !p.unavailable && (p.creating
        ? <CreateOrg busy={!!p.busy} onCreate={p.onCreate} onClose={() => p.onCreating?.(false)} />
        : <FleetActions {...p} org={org} hasOrgs={hasOrgs} />)}
    </>
  );
}

/** The fleet's last line: another one, and the end of this one. */
function FleetActions(p: OrgViewProps & { org: OrgDetail | null; hasOrgs: boolean }) {
  return (
    <div className="mt-(--q-section) flex flex-wrap justify-end gap-2">
      <button type="button" className="btn btn-ghost" disabled={!!p.busy} onClick={() => p.onCreating?.(true)} data-testid="org-create-open">{p.hasOrgs ? tx('New fleet') : tx('Create a fleet')}</button>
      {p.org?.role === 'owner' && p.onDelete && <button type="button" className="btn btn-quiet-danger" disabled={!!p.busy} onClick={p.onDelete} data-testid="org-delete">{tx('Delete fleet')}</button>}
    </div>
  );
}

const invitedLine = (i: PendingOrgInvite) => (i.role === 'admin' ? tx('{name} invited you as an admin', { name: i.invitedBy }) : tx('{name} invited you as a member', { name: i.invitedBy }));

function InviteBanner({ invite, busy, onAccept }: { invite: PendingOrgInvite; busy: string; onAccept: (id: string) => void }) {
  return (
    <SettingsBanner tone="fleet" kicker={tx('Invitation')} title={tx('Join {name}', { name: invite.orgName })} line={invitedLine(invite)} data-testid="org-invites"
      art={<FleetArt computers={[{ id: 'a', kind: 'server', online: true }, { id: 'b', kind: 'pc', online: true }, { id: 'c', kind: 'laptop', online: false }]} />}>
      <div className="member-action ml-0!"><button type="button" className="btn" disabled={!!busy} onClick={() => onAccept(invite.id)} data-testid="org-accept">{busy === `accept:${invite.id}` ? tx('Joining…') : tx('Accept')}</button></div>
    </SettingsBanner>
  );
}

export function Invites({ invites, busy, onAccept, primary }: { invites: PendingOrgInvite[]; busy: string; onAccept: (id: string) => void; primary: boolean }) {
  return (
    <div className="mt-(--q-group)" data-testid="org-invites">
      <div className="quiet-group-label mb-(--q-heading)">{tx('Invitations')}</div>
      <ul>
        {invites.map((i) => (
          <li key={i.id} className="flex min-h-(--q-row) items-center justify-between gap-4 py-(--q-inline)">
            <div className="min-w-0 text-sm">
              <div className="truncate font-medium text-ink">{tx('Join {name}', { name: i.orgName })}</div>
              <div className="mt-(--q-tight) truncate text-xs text-ink-faint">{invitedLine(i)}</div>
            </div>
            <button className={`btn ${primary ? 'btn-primary' : 'btn-ghost'} shrink-0 py-1! text-xs!`} disabled={!!busy} onClick={() => onAccept(i.id)} data-testid="org-accept">
              {busy === `accept:${i.id}` ? tx('Joining…') : tx('Accept')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** `onClose` runs once it is made, and on Cancel; `cancel={false}` leaves that button out. */
export function CreateOrg({ busy, onCreate, onClose, cancel = true, suggest = '' }: { busy: boolean; onCreate: (name: string) => Promise<void>; onClose: () => void; cancel?: boolean; /** A name to start from; the page then opens without taking the focus. */ suggest?: string }) {
  const [name, setName] = useState(suggest);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  return (
    <form className="mt-(--q-group)" data-testid="org-create" onSubmit={async (e) => {
      e.preventDefault();
      if (!name.trim() || busy || creating) return;
      setCreating(true); setError('');
      try { await onCreate(name.trim()); onClose(); }
      catch (e) { setError(orgErrorText(e)); }
      finally { setCreating(false); }
    }}>
      <label htmlFor="org-create-name" className="text-sm font-medium text-ink">{tx('Fleet name')}</label>
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <input id="org-create-name" autoFocus={!suggest} className="quiet-field min-w-28 flex-1 py-1.5" value={name} maxLength={80} placeholder={tx('Fleet name')} readOnly={creating}
          onChange={(e) => setName(e.target.value)} data-testid="org-create-name" />
        <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy || creating} data-testid="org-create-submit">{creating ? tx('Creating…') : tx('Create fleet')}</button>
        {cancel && <button type="button" className="btn btn-ghost" disabled={creating} onClick={onClose}>{tx('Cancel')}</button>}
      </div>
      {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text" data-testid="org-create-error">{error}</p>}
    </form>
  );
}

function OrgBody(p: OrgViewProps & { org: OrgDetail }) {
  const { org } = p;
  const manager = canManage(org.role);
  const computers = p.fleet?.computers ?? [];
  const role = org.role === 'owner' ? tx('You are an owner') : org.role === 'admin' ? tx('You are an admin') : tx('You are a member');
  return (
    <div data-testid="org-body" data-org-id={org.id}>
      <FleetBanner name={org.name} line={role} computers={bannerComputers(computers)} people={org.members.length} sending={p.sending}
        models={new Set(computers.filter((c) => c.online).flatMap((c) => c.models.map((m) => m.label))).size} />
      <div className="mt-(--q-group)">
        <ShareRow org={org} busy={p.busy} onSetSharing={p.onSetSharing} />
        {p.sidebar && <SettingRow title={tx('Show Fleet in the sidebar')} control={<Toggle label={tx('Show Fleet in the sidebar')} value={p.sidebar.on} onChange={p.sidebar.set} />} />}
      </div>
      <Computers {...p} />
      <Members {...p} manager={manager} />
    </div>
  );
}

/** Whether this computer is listed for the fleet's members. Nothing while this device lacks the fleet's key. */
export function ShareRow({ org, busy, onSetSharing }: { org: OrgDetail; busy: string; onSetSharing: (on: boolean) => void }) {
  if (!org.hasKey) return null;
  return <SettingRow title={tx('Share this computer with {name}', { name: org.name })}
    detail={`Lists this computer and its local models for members of ${org.name}. With Remote access on, your own other computers can open chats on it. Your chats are not uploaded.`}
    control={<Toggle label={tx('Share this computer with {name}', { name: org.name })} value={org.sharing} disabled={!!busy} onChange={onSetSharing} />}
    data-testid="org-share" />;
}

/** A computer as what it is, by its system. */
function OsArt({ os, on }: { os: string; on: boolean }) {
  return <span aria-hidden className="flex w-12 shrink-0 justify-center" data-os={os} title={osLabel(os)}><ComputerArt kind={os === 'linux' ? 'server' : os === 'macos' ? 'laptop' : 'pc'} state={on ? 'free' : 'off'} width={48} /></span>;
}

export function Computers(p: OrgViewProps & { org: OrgDetail }) {
  const { org } = p;
  const list = sortComputers(p.fleet?.computers ?? []);
  return (
    <div className="mt-(--q-group)" data-testid="org-computers">
      <div className="mb-(--q-heading) flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold">{tx('Computers')}</h4>
        {p.onOpenFleet && <button type="button" className="btn" onClick={p.onOpenFleet} data-testid="org-open-fleet">{tx('Open Fleet')}</button>}
      </div>
      {!org.hasKey ? (
        <p className="text-sm text-ink-soft" data-testid="org-missing-key">{`This device does not have ${org.name}'s key yet. Ask an owner or admin to share it.`}</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-ink-soft" data-testid="org-empty">{tx('No computers shared with {name} yet.', { name: org.name })}</p>
      ) : (
        <LongList key={org.id} items={list} find={tx('Find a computer')} text={(c) => `${c.name} ${osLabel(c.os)} ${c.ownerEmail ?? ''}`}
          row={(c) => <ComputerRow key={c.deviceId} c={c} now={p.now} onOpenChat={p.onOpenChat} />} />
      )}
      {p.fleetError && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text" data-testid="org-fleet-error">{p.fleetError}</p>}
    </div>
  );
}

function ComputerRow({ c, now, onOpenChat }: { c: FleetComputerView; now?: number; onOpenChat?: (c: FleetComputerView) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState('');
  const { shown, hidden } = splitModels(c.models, open);
  const openable = !!onOpenChat && canOpen(c);
  const note = failed || reachNote(c);
  const start = async () => {
    if (!onOpenChat || opening) return;
    setOpening(true);
    setFailed('');
    try {
      await onOpenChat(c);
    } catch (e) {
      setFailed(orgErrorText(e));
    } finally {
      setOpening(false);
    }
  };
  return (
    <li className="row-in flex min-h-(--q-row) items-center justify-between gap-x-4 gap-y-2 py-(--q-inline) max-sm:flex-wrap" data-testid="org-computer" data-online={c.online} data-you={c.you}
      data-reach={c.reach ?? ''} data-quiet-row={openable ? '' : undefined}
      title={c.ownerEmail ? `${c.name}, ${c.ownerEmail}` : undefined}>
      <div className="flex min-w-0 items-center gap-4 max-sm:w-full">
        <OsArt os={c.os} on={c.online} />
        <div className="min-w-0 text-sm">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate font-medium text-ink">{c.name}</span>
            {c.you && <span className="shrink-0 text-xs text-ink-faint" data-testid="org-this-computer">{tx('This computer')}</span>}
          </div>
          <div className="mt-(--q-tight) text-xs text-ink-faint" data-testid="org-models">
            {c.models.length === 0 ? tx('No local models') : shown.map((m) => m.label).join(', ')}
            {hidden > 0 && <> <button type="button" className="text-ink-soft underline-offset-2 hover:underline" onClick={() => setOpen(true)} data-testid="org-more-models">{tx('+{n} more', { n: hidden })}</button></>}
            {open && c.models.length > 3 && <> <button type="button" className="text-ink-soft underline-offset-2 hover:underline" onClick={() => setOpen(false)}>{tx('Show less')}</button></>}
          </div>
          {runnerLines(c).map((line) => <div key={line} className="mt-(--q-tight) text-xs text-ink-faint" data-testid="org-runner">{line}</div>)}
          {note && <div role={failed ? 'alert' : undefined} className={`mt-(--q-tight) text-xs ${failed ? 'text-danger-text' : 'text-ink-faint'}`} data-testid="org-reach-note">{note}</div>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 max-sm:w-full max-sm:justify-between max-sm:pl-16">
        <span className={`inline-flex items-center gap-1.5 text-xs ${c.online ? 'text-ink-soft' : 'text-ink-faint'}`} data-testid="org-presence">
          <StatusDot tone={c.online ? 'success' : 'neutral'} size={7} />
          {c.online ? tx('Online') : lastSeen(c.seenAt, now)}
        </span>
        {openable && (
          <button type="button" className="btn" disabled={opening} aria-busy={opening}
            aria-label={tx('Open a chat on {name}', { name: c.name })} onClick={() => void start()} data-testid="org-open-chat">
            {opening ? tx('Connecting…') : tx('Open chat')}
          </button>
        )}
      </div>
    </li>
  );
}

export function Members(p: OrgViewProps & { org: OrgDetail; manager: boolean }) {
  const { org, manager } = p;
  return (
    <div className="mt-(--q-group)" data-testid="org-members">
      <h4 className="mb-(--q-heading) text-sm font-semibold">{tx('Members')}</h4>
      <LongList key={org.id} items={org.members} find={tx('Find a member')} text={(m) => `${m.email} ${roleLabel(m.role)}`}
        row={(m) => (
          <li key={m.userId} className="flex min-h-(--q-row) items-center justify-between gap-4 py-(--q-inline)" data-quiet-row>
            <div className="flex min-w-0 items-center text-sm">
              <PersonCat id={m.userId} />
              <span className="ml-3 truncate font-medium text-ink" title={m.email}>{m.email}</span>
              {m.you && <span className="ml-2 shrink-0 text-xs text-ink-faint">{tx('You')}</span>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-right text-xs sm:w-16 text-ink-faint">{roleLabel(m.role)}</span>
              <span className="flex justify-end sm:w-20">{((manager && !m.you && m.role !== 'owner') || (m.you && m.role !== 'owner')) && (
                <button className="btn btn-quiet-danger" disabled={!!p.busy} onClick={() => p.onRemoveMember(m)} data-testid="org-remove-member">
                  {m.you ? tx('Leave') : tx('Remove')}
                </button>
              )}</span>
            </div>
          </li>
        )} />
      {manager && org.invites.length > 0 && (
        <LongList key={`${org.id}:invites`} className="mt-(--q-inline)" testId="org-sent-invites" items={org.invites} find={tx('Find an invitation')} text={(i) => i.email}
          row={(i) => (
            <li key={i.id} className="row-in flex min-h-(--q-row) items-center justify-between gap-4 py-(--q-inline)" data-quiet-row>
              <div className="min-w-0 truncate text-sm text-ink-soft">{i.email}<span className="ml-2 text-xs text-ink-faint">{i.role === 'admin' ? tx('Invited as admin') : tx('Invited as member')}</span></div>
              <button className="btn btn-ghost quiet-row-action shrink-0 py-1! text-xs!" disabled={!!p.busy} onClick={() => p.onRevokeInvite(i.id)}>{tx('Cancel invite')}</button>
            </li>
          )} />
      )}
      {manager && <InviteForm busy={p.busy === 'invite'} onInvite={p.onInvite} />}
    </div>
  );
}

const CATS = ['var(--disk-4)', 'var(--disk-2)', 'var(--disk-3)', 'var(--disk-1)', 'var(--disk-5)', 'var(--disk-6)'];
/** Everyone in a fleet has a cat; theirs keeps its colour. */
function PersonCat({ id }: { id: string }) {
  const n = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0);
  return <span className="cat-face" style={{ '--cat': CATS[n % CATS.length] } as React.CSSProperties}><svg width="26" height="26" viewBox="2 3 28 25"><svg width="32" height="32" viewBox="0 0 32 32"><BannerCat eyes="happy" /></svg></svg></span>;
}

function InviteForm({ busy, onInvite }: { busy: boolean; onInvite: (email: string, role: 'admin' | 'member') => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'member'>('member');
  const ok = validEmail(email);
  return (
    <form className="mt-(--q-group)" data-testid="org-invite-form" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) { onInvite(email.trim(), role); setEmail(''); } }}>
      <div className="flex flex-wrap items-center gap-2">
        <input className="quiet-field min-w-44 flex-1 py-1.5" type="email" value={email} placeholder={tx('Invite by email')} aria-label={tx('Email to invite')}
          onChange={(e) => setEmail(e.target.value)} data-testid="org-invite-email" />
        <SlideToggle options={[{ id: 'member' as const, label: tx('Member') }, { id: 'admin' as const, label: tx('Admin') }]} value={role} onChange={setRole} label={tx('Role for the new member')} />
        <button type="submit" className="btn shrink-0" disabled={!ok || busy} data-testid="org-invite-submit">{busy ? tx('Inviting…') : tx('Invite')}</button>
      </div>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('They see the invitation when they sign in to Nekko Cloud with that email.')}</p>
    </form>
  );
}

/** The section, wired to the engine: loads on mount, refreshes on cloud status events and polls the Computers list. */
export function OrganizationSettings() {
  const root = useRef<HTMLDivElement>(null);
  const view = useOrganization(root);
  return <div ref={root}><OrganizationView {...view} /></div>;
}

/** The same fleet on the Fleet page's Team tab, without the rows that lead to that page. */
export function TeamFleet() {
  const root = useRef<HTMLDivElement>(null);
  const view = useOrganization(root);
  return <div ref={root}><OrganizationView {...view} sidebar={undefined} onOpenFleet={undefined} /></div>;
}

/** Your fleets and what can be done with them, read from the engine while `root` is on screen. */
export function useOrganization(root: RefObject<HTMLDivElement | null>): OrgViewProps {
  useTexts();
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [snap, setSnap] = useState<OrgSnapshot | null>(null);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [busy, setBusy] = useState('');
  const [visible, setVisible] = useState(true);
  const [creating, setCreating] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const wanted = useRef<string | null>(null);
  const seq = useRef(0);
  const lastLoad = useRef(0);
  const gate = orgGate(status);
  const account = useRef('');
  account.current = status?.account?.email ?? '';

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    lastLoad.current = Date.now();
    try {
      const next = await loadOrgs(window.nekko, wanted.current);
      if (mine !== seq.current) return;
      wanted.current = next.selectedId;
      setSnap(next);
      setHasFleet(next.list.orgs.length > 0);
      setFleetAskOrgs(account.current, next.list.orgs);
      setListError('');
    } catch (e) {
      if (mine === seq.current) setListError(orgListErrorText(e));
    }
  }, []);

  // Cloud status: now, and whenever the engine says it changed (also how an org change elsewhere reaches us).
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    window.nekko.cloudStatus().then((s) => { if (live) setStatus(s); }).catch(() => {});
    const off = window.nekko.onCloudStatus((s) => {
      if (!live) return;
      setStatus(s);
      const wait = EVENT_REFRESH_MS - (Date.now() - lastLoad.current);
      if (wait <= 0) void reload();
      else if (!timer) timer = setTimeout(() => { timer = undefined; if (live) void reload(); }, wait);
    });
    return () => { live = false; off(); if (timer) clearTimeout(timer); };
  }, [reload]);

  useEffect(() => {
    if (gate === 'ready') void reload();
    else { seq.current++; wanted.current = null; setSnap(null); setError(''); setListError(''); }
  }, [gate, reload]);

  // Pause while the section is scrolled out of view.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [gate]);

  const orgId = snap?.detail?.id ?? null;
  const hasKey = snap?.detail?.hasKey ?? false;
  const relayUp = status?.relay?.connected === true;
  const presence = relayPresenceKey(status);
  useEffect(() => {
    if (gate !== 'ready' || !orgId || !hasKey || !visible) return;
    const tick = async () => {
      if (document.visibilityState === 'hidden') return;
      const r = await loadFleet(window.nekko, { id: orgId, hasKey });
      setSnap((s) => (s?.detail?.id === orgId ? { ...s, fleet: r.fleet ?? s.fleet, fleetError: r.error } : s));
    };
    const id = setInterval(() => void tick(), fleetPollMs(relayUp));
    return () => clearInterval(id);
  }, [gate, orgId, hasKey, visible, relayUp]);

  // With the fast path, someone coming or going on the account channel reads the Computers list now.
  const lastPresence = useRef(presence);
  useEffect(() => {
    const changed = lastPresence.current !== presence;
    lastPresence.current = presence;
    if (FLEET_FAST_PATH && changed && gate === 'ready' && orgId && hasKey && visible) {
      void loadFleet(window.nekko, { id: orgId, hasKey }).then((r) =>
        setSnap((s) => (s?.detail?.id === orgId ? { ...s, fleet: r.fleet ?? s.fleet, fleetError: r.error } : s)));
    }
  }, [presence, gate, orgId, hasKey, visible]);

  const act = useCallback(async (label: string, work: () => Promise<unknown>) => {
    setError('');
    setBusy(label);
    try {
      await work();
      await reload();
    } catch (e) {
      setError(orgErrorText(e));
    } finally {
      setBusy('');
    }
  }, [reload]);

  const detail = snap?.detail ?? null;
  const settings = useStore((s) => s.settings);
  const sidebar = useFleetInSidebar(settings);

  // The panel's folded line and the membership card say how the fleet is doing.
  const list = snap?.fleet?.computers;
  useEffect(() => {
    useFleetGlance.setState({ fleet: detail ? { name: detail.name, role: roleLabel(detail.role), people: detail.members.length, computers: list?.length ?? 0, online: list?.filter((c) => c.online).length ?? 0 } : null });
  }, [detail, list]);
  useEffect(() => () => useFleetGlance.setState({ fleet: null }), []);

  const handlers: OrgHandlers = {
    onSelect: (id) => { setError(''); wanted.current = id; void reload(); },
    onRetry: () => { setRetrying(true); void reload().finally(() => setRetrying(false)); },
    onCreate: async (name) => {
      setError('');
      setBusy('create');
      try {
        const created = await window.nekko.orgCreate(name);
        wanted.current = created.id;
        await reload();
      } finally { setBusy(''); }
    },
    onAccept: (id) => void act(`accept:${id}`, async () => { await window.nekko.orgAcceptInvite(id); }),
    onInvite: (email, role) => void act('invite', () => window.nekko.orgInvite(detail!.id, email, role)),
    onRevokeInvite: (id) => void act('revoke', () => window.nekko.orgRevokeInvite(detail!.id, id)),
    onRemoveMember: (m) => {
      const msg = m.you ? `Leave ${detail?.name}? Your computers stop being shared with it.` : `Remove ${m.email} from ${detail?.name}?`;
      if (window.confirm(msg)) void act('remove', () => window.nekko.orgRemoveMember(detail!.id, m.userId));
    },
    onSetSharing: (on) => void act('share', () => {
      // Turned off by hand is an answer: this computer isn't asked about it again.
      if (!on) declineFleetAsk([detail!.id]);
      return setSharing(window.nekko, detail!.id, on);
    }),
    onOpenChat: async (c) => {
      setSending(c.deviceId);
      const s = await openOnComputer(window.nekko, detail!.id, c.deviceId).finally(() => setSending(null));
      // As a new chat from the toolbar: cached and listed before its window opens, safe from a stale refresh.
      putCachedSession(s);
      addCreatedSession(s);
      const store = useStore.getState();
      store.openChatPane(s.id);
      store.setView('command');
    },
    onDelete: () => {
      if (!detail || !window.confirm(`Delete ${detail.name}? Its members and invitations go, and its computers stop being shared. Chats and computers stay as they are. This can't be undone.`)) return;
      void act('delete', async () => { await window.nekko.orgDelete(detail.id); wanted.current = null; });
    },
    onOpenFleet: sidebar.reachable ? () => useStore.getState().setView('fleet') : undefined,
    onGoToSync: () => goToSettingsPanel('cloud'),
    onSeePlans: status?.account?.features?.billing ? () => goToSettingsPanel('plan') : undefined,
  };

  return {
    ...handlers, sending, gate, loading: gate === 'ready' && !snap && !listError,
    creating, onCreating: (open) => {
      setCreating(open);
      if (!open) requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-testid="org-create-open"]')?.focus());
    },
    sidebar: { on: sidebar.on, set: (on) => void saveSettings(sidebar.patch(on)) },
    orgs: snap?.list.orgs ?? [], selectedId: snap?.selectedId, invites: snap?.list.invites ?? [], detail, fleet: snap?.fleet ?? null,
    error: error || listError || snap?.detailError || '', unavailable: !snap && !!listError, fleetError: snap?.fleetError ?? '', busy: busy || (retrying ? 'retry' : ''),
  };
}
