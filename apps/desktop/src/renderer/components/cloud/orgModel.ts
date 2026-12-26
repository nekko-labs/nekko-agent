import { cloudError, type CloudStatus, type FleetComputerView, type FleetList, type FleetModel, type NekkoApi, type Org, type OrgDetail, type OrgList, type OrgRole, type OrgSummary, type Session } from '@nekko-agent/shared';
import { tx } from '../../texts.js';

/** How often the Computers list is refreshed while the Organization section is on screen. */
export const FLEET_POLL_MS = 15_000;
/**
 * The slower refresh while this computer is on the Relay account channel (presence and a `fleet`
 * nudge refresh the list sooner). Used only with `FLEET_FAST_PATH`.
 */
export const FLEET_POLL_CONNECTED_MS = 60_000;
/**
 * OFF until the Nekko Cloud API's fleet lease outlasts the engine's slow 10 minute heartbeat
 * (`crates/nekko-cloud/src/orgs.rs`, `SLOW_HEARTBEAT_ENABLED`). Turn both on together, with that API
 * change deployed: a slower poll beside the 30 s beat would only make the Computers list staler.
 */
export const FLEET_FAST_PATH = false;

/** How often to read the Computers list: a minute while the account channel is up and the fast path is on, else 15 s. */
export function fleetPollMs(relayConnected: boolean, fastPath: boolean = FLEET_FAST_PATH): number {
  return fastPath && relayConnected ? FLEET_POLL_CONNECTED_MS : FLEET_POLL_MS;
}

/** Who is online on the account channel, as one string, so a change in it can refresh the list. */
export function relayPresenceKey(status: CloudStatus | null): string {
  const relay = status?.relay;
  if (!relay?.connected) return '';
  return relay.online.map((d) => d.dev).sort().join(',') || '-';
}
/** Local models shown on a computer before the rest fold behind "+N more". */
export const MODELS_SHOWN = 3;

export type OrgGate = 'signed-out' | 'needs-plan' | 'needs-setup' | 'locked' | 'ready';

/**
 * Whether this computer can use organizations: signed in, on a plan that has
 * Nekko Cloud sync, and holding the account's key (the same unlock as sync:
 * the recovery key, or approval from another device).
 */
export function orgGate(status: CloudStatus | null): OrgGate {
  if (!status?.signedIn) return 'signed-out';
  const phase = status.sync.phase;
  if (phase === 'signed-out') return 'signed-out';
  if (phase === 'needs-plan') return 'needs-plan';
  // Sync was never turned on, so this account has no key on any device yet.
  if (phase === 'off') return 'needs-setup';
  if (phase === 'idle' || phase === 'syncing' || phase === 'paused' || phase === 'error') return 'ready';
  // needs-join or awaiting-approval: the account has keys, this computer does not.
  return 'locked';
}

const UNKNOWN_CHANNEL = /unknown (channel|command|method)|no such channel|no handler|not implemented|channel-denied|unsupported channel|404/i;

/**
 * Plain text for a failed organization call. A daemon that does not know the
 * channel yet (an older engine) is a quiet "not available", not a crash.
 */
export function orgErrorText(e: unknown): string {
  const raw = cloudError(e);
  if (UNKNOWN_CHANNEL.test(raw)) return tx('Organizations are not available in this version of Nekko Agent yet. Update the app and try again.');
  if (/orgs-not-available/.test(raw)) return tx('Organizations are not available for your account yet.');
  if (/plan-required/.test(raw)) return tx('Creating an organization needs Nekko Cloud Pro or Enterprise.');
  if (/last-owner/.test(raw)) return tx('An organization needs at least one owner.');
  if (/needs-synced-device/.test(raw)) return tx("Unlock your account on this computer to see this organization's computers.");
  return raw || tx('Something went wrong. Try again.');
}

/** Unlike a detail lookup, the fleet list does not address a particular organization. */
export function orgListErrorText(e: unknown): string {
  const raw = cloudError(e);
  if (/^That organization wasn't found\.$|^404\b/i.test(raw)) return tx('Fleet management is not available on Nekko Cloud right now.');
  return orgErrorText(e);
}

export const canManage = (role: OrgRole | undefined) => role === 'owner' || role === 'admin';

export function roleLabel(role: OrgRole): string {
  return role === 'owner' ? tx('Owner') : role === 'admin' ? tx('Admin') : tx('Member');
}

/** "an owner", "an admin", "a member". */
export const roleSentence = (role: OrgRole) => `${role === 'member' ? 'a' : 'an'} ${role}`;

/** Which of several organizations to show: the one asked for, else the first. */
export function pickOrg<T extends Pick<Org, 'id'>>(orgs: T[], wanted: string | null): T | null {
  return orgs.find((o) => o.id === wanted) ?? orgs[0] ?? null;
}

export function osLabel(os: string): string {
  return os === 'windows' ? 'Windows' : os === 'macos' ? 'macOS' : os === 'linux' ? 'Linux' : os;
}

/** "Last seen 5 min ago" from a timestamp the engine gives as epoch milliseconds or an RFC 3339 string. */
export function lastSeen(seenAt: number | string | null, now = Date.now()): string {
  const ms = typeof seenAt === 'string' ? Date.parse(seenAt) : seenAt;
  if (ms == null || Number.isNaN(ms)) return tx('Offline');
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return tx('Last seen just now');
  const m = Math.round(s / 60);
  if (m < 60) return tx('Last seen {n} min ago', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return tx('Last seen {n} h ago', { n: h });
  const d = Math.round(h / 24);
  return d < 8 ? tx('Last seen {n} d ago', { n: d }) : tx('Last seen {date}', { date: new Date(ms).toLocaleDateString() });
}

/** The first few local model names, and how many are folded away. */
export function splitModels(models: FleetModel[], expanded: boolean): { shown: FleetModel[]; hidden: number } {
  if (expanded || models.length <= MODELS_SHOWN) return { shown: models, hidden: 0 };
  return { shown: models.slice(0, MODELS_SHOWN), hidden: models.length - MODELS_SHOWN };
}

// One collator for the whole sort: `localeCompare` sets one up per comparison, which shows at thousands of computers.
const byName = new Intl.Collator();

/** Computers with this one first, then online, then by name. */
export function sortComputers<T extends { you: boolean; online: boolean; name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => Number(b.you) - Number(a.you) || Number(b.online) - Number(a.online) || byName.compare(a.name, b.name));
}

/** A list longer than this gets a find field and shows this many rows at a time (#5857). */
export const ROWS_SHOWN = 50;

/** The rows whose text has every word of `query`, cut to `count`, and how many matched. */
export function findRows<T>(items: T[], query: string, text: (item: T) => string, count: number): { rows: T[]; total: number } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? items.filter((i) => { const t = text(i).toLowerCase(); return words.every((w) => t.includes(w)); }) : items;
  return { rows: found.slice(0, count), total: found.length };
}

export const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

/** The slice of `window.nekko` the section uses, so tests can hand in a fake. */
export type OrgApi = Pick<NekkoApi, 'orgList' | 'orgGet' | 'fleetList' | 'fleetSetSharing'>;

export interface OrgSnapshot {
  list: OrgList;
  detail: OrgDetail | null;
  fleet: FleetList | null;
  selectedId: string | null;
  detailError: string;
  /** Plain text when only the Computers list could not be loaded. */
  fleetError: string;
}

/**
 * Everything the section shows: your organizations and invites, the selected
 * organization's members, and its computers. A failed Computers call keeps the
 * rest on screen.
 */
export async function loadOrgs(api: OrgApi, wanted: string | null): Promise<OrgSnapshot> {
  const list = await api.orgList();
  const org = pickOrg(list.orgs, wanted);
  const base = { list, selectedId: org?.id ?? null, detail: null, detailError: '', fleet: null, fleetError: '' };
  if (!org) return base;
  try {
    const detail = await api.orgGet(org.id);
    const fleet = await loadFleet(api, detail);
    return { ...base, detail, fleet: fleet.fleet, fleetError: fleet.error };
  } catch (e) {
    return { ...base, detailError: orgErrorText(e) };
  }
}

/** The Computers list for an organization; nothing to ask while this device lacks the key. */
export async function loadFleet(api: OrgApi, org: Pick<OrgSummary, 'id' | 'hasKey'>): Promise<{ fleet: FleetList | null; error: string }> {
  if (!org.hasKey) return { fleet: null, error: '' };
  try {
    const fleet = await api.fleetList(org.id);
    return { fleet, error: fleet.error ?? '' };
  } catch (e) {
    return { fleet: null, error: orgErrorText(e) };
  }
}

/** Turns sharing on or off for one organization; the answer says what the engine did. */
export async function setSharing(api: OrgApi, orgId: string, on: boolean): Promise<boolean> {
  const r = await api.fleetSetSharing(orgId, on);
  return r.sharing;
}

/** Whether a listed computer can be opened from here: one of your own, online, ready (decision 0102). */
export const canOpen = (c: Pick<FleetComputerView, 'you' | 'online' | 'reach'>) => !c.you && c.online && c.reach === 'ready';

/**
 * Why an online computer can't be opened from here, in one line, or null when
 * it can (or when nothing needs saying: this computer, an offline one, an older engine).
 */
export function reachNote(c: Pick<FleetComputerView, 'you' | 'online' | 'reach' | 'name' | 'ownerEmail'>): string | null {
  if (c.you || !c.online) return null;
  switch (c.reach) {
    case 'other-account': return `Shared by ${c.ownerEmail ?? 'another member'}. Only they can open chats on it.`;
    case 'no-remote': return tx('Turn on Remote access on {name} to open chats on it from here.', { name: c.name });
    case 'unverified': return 'Not verified against your account, so it can\'t be opened from here.';
    case 'locked': return 'This computer needs your account\'s newest key first. Open Sync.';
    default: return null;
  }
}

/** One line per CI runner on an online computer, or none (decision 0064). */
export function runnerLines(c: Pick<FleetComputerView, 'online' | 'runners'>): string[] {
  if (!c.online) return [];
  return (c.runners ?? []).map((r) => {
    const total = Math.max(r.slots, r.busy);
    const what = r.busy > 0
      ? (r.busy === 1 ? tx('running a job (1 of {total} VMs)', { total }) : tx('running {n} jobs ({n} of {total} VMs)', { n: r.busy, total }))
      : { off: tx('off'), waiting: tx('waiting'), ready: r.slots === 1 ? tx('ready (1 VM)') : tx('ready ({n} VMs)', { n: r.slots }), running: tx('starting a job'), draining: tx('finishing a job'), cleaning: tx('cleaning up'), error: tx('needs attention') }[r.state] ?? r.state;
    return tx('CI runner {name}: {state}', { name: r.label, state: what });
  });
}

/** The slice of `window.nekko` that opens a chat on a listed computer. */
export type FleetOpenApi = Pick<NekkoApi, 'connectFleetComputer' | 'createSessionOn'>;

/**
 * Open a chat on one of your own computers from an organization's list: connect
 * with the account's keys (no pairing), then start a chat over there.
 */
export async function openOnComputer(api: FleetOpenApi, orgId: string, deviceId: string): Promise<Session> {
  const computer = await api.connectFleetComputer(orgId, deviceId);
  return api.createSessionOn(computer.id);
}
