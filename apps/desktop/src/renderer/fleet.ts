import { useEffect } from 'react';
import { create } from 'zustand';
import { isCloudRelay, type CloudStatus, type ComputerStatus, type FleetAllocation, type FleetAllocationChange } from '@nekko-agent/shared';
import type { Form, Host, Preference, Tier } from './views/fleetRouting.js';
import { setHasFleet, useStore } from './store.js';

/**
 * Fleet's saved state for one profile (#5130): each computer's part in the
 * fleet and the routing preference, set on the Fleet page; which blank chats
 * send through Fleet, chosen under Run on; and the chats Fleet placed, for
 * the Tasks tab and the "Fleet chose" line. Kept in localStorage per profile:
 * it describes this computer's view of the fleet, not the account. The parts
 * and the preference are also the profile's `fleetAllocation` setting, which
 * phones change too (#6197): that one is followed, and the copy here is what
 * an older engine, which has no such setting, goes by.
 */
export interface Placement {
  sessionId: string;
  hostId: string;
  hostName: string;
  effort: Tier;
  reason: string;
  title: string;
  at: number;
}

/**
 * A prompt waiting for a computer that can handle it (#5217): sent first in,
 * first out as soon as one is available, from the blank chat it was typed in.
 */
export interface Queued {
  id: string;
  sessionId: string;
  text: string;
  effort: Tier;
  at: number;
}

export interface FleetSaved {
  preference: Preference;
  hosts: Record<string, Omit<Host, 'id' | 'name'>>;
  placements: Placement[];
  queue: Queued[];
  /** What each computer said it is (#5796), kept so an offline one is still drawn as itself. */
  forms: Record<string, Form>;
  /** Setup was offered (#5225): the first visit to Fleet opens it, Set up opens it again. */
  setupSeen: boolean;
  /** What was chosen here before every window and phone shared one setting (#6197) is in that setting. */
  moved: boolean;
}

const KEEP_PLACEMENTS = 50;
const EMPTY: FleetSaved = { preference: 'Balanced', hosts: {}, placements: [], queue: [], forms: {}, setupSeen: false, moved: false };
const isQueued = (q: unknown): q is Queued => !!q && typeof q === 'object' && typeof (q as Queued).id === 'string' && typeof (q as Queued).sessionId === 'string' && typeof (q as Queued).text === 'string';

const keyFor = (profile: string) => 'fleet:' + profile;

export function readSaved(profile: string, storage: Pick<Storage, 'getItem'> = localStorage): FleetSaved {
  try {
    const raw = JSON.parse(storage.getItem(keyFor(profile)) ?? 'null') as Partial<FleetSaved> | null;
    // The first Fleet page kept only the preference, under its own key.
    const legacy = storage.getItem('fleet-routing:' + profile);
    const preference = raw?.preference ?? (legacy === 'Dedicated' || legacy === 'Personal' ? legacy : 'Balanced');
    return {
      preference: preference === 'Dedicated' || preference === 'Personal' ? preference : 'Balanced',
      hosts: raw?.hosts && typeof raw.hosts === 'object' ? raw.hosts : {},
      placements: Array.isArray(raw?.placements) ? raw.placements.slice(0, KEEP_PLACEMENTS) : [],
      queue: Array.isArray(raw?.queue) ? raw.queue.filter(isQueued) : [],
      forms: raw?.forms && typeof raw.forms === 'object' ? raw.forms : {},
      // Someone who set computers up before setup existed has seen enough. A saved answer wins: Settings > Developer can take it back.
      setupSeen: typeof raw?.setupSeen === 'boolean' ? raw.setupSeen : (!!raw?.hosts && typeof raw.hosts === 'object' && Object.keys(raw.hosts).length > 0),
      moved: raw?.moved === true,
    };
  } catch { return { ...EMPTY }; }
}

interface FleetState extends FleetSaved {
  profile: string | null;
  /** Blank chats that send through Fleet. The router sizes each prompt; people never pick a size (#5220). */
  chosen: Record<string, true>;
  /** Why the last Fleet send from a chat did not go, shown above its composer. */
  refused: Record<string, string>;
  load: (profile: string) => void;
  /** Take the parts and preference as the engine has them; with none there yet, give it the ones kept here. */
  follow: (shared: FleetAllocation | undefined) => void;
  setPreference: (p: Preference) => void;
  setHost: (id: string, patch: Partial<Omit<Host, 'id' | 'name'>>) => void;
  choose: (sessionId: string, on: boolean) => void;
  refuse: (sessionId: string, why: string | null) => void;
  placed: (p: Placement) => void;
  enqueue: (q: Omit<Queued, 'id' | 'at'>) => Queued;
  /** Take a prompt off the queue; returns it, or null when it already left. */
  dequeue: (id: string) => Queued | null;
  /** Remember what computers said they are. */
  setForms: (said: Record<string, Form>) => void;
  /** Setup was offered, opened or skipped: the next visit doesn't open it. */
  seeSetup: () => void;
  /** Settings > Developer: `false` makes the next visit a first one, whatever is set up. */
  markSetup: (seen: boolean) => void;
}

const persist = (s: FleetState) => {
  if (!s.profile) return;
  const saved: FleetSaved = { preference: s.preference, hosts: s.hosts, placements: s.placements, queue: s.queue, forms: s.forms, setupSeen: s.setupSeen, moved: s.moved };
  try { localStorage.setItem(keyFor(s.profile), JSON.stringify(saved)); } catch { /* storage full: kept for this visit */ }
};

/**
 * What was chosen here and the shared setting does not have yet. A phone may
 * have written that setting first, with only what it changed: what it chose
 * stays, and the rest is still at its starting value, so it comes from here.
 */
function leftToMove({ preference, hosts }: FleetSaved, shared: FleetAllocation): FleetAllocationChange | null {
  const left: NonNullable<FleetAllocationChange['hosts']> = {};
  for (const [id, mine] of Object.entries(hosts)) {
    const theirs = shared.hosts[id];
    if (!theirs) { left[id] = { ...mine, paused: !!mine.paused }; continue; }
    const patch: (typeof left)[string] = {};
    if (!theirs.model && mine.model) patch.model = mine.model;
    if (theirs.tier === 'Standard' && mine.tier !== 'Standard') patch.tier = mine.tier;
    // `paused` is there once someone chose when it takes work.
    if (theirs.paused === undefined && (mine.dedicated || mine.paused || mine.hours)) Object.assign(patch, { dedicated: mine.dedicated, paused: !!mine.paused, ...(mine.hours ? { hours: mine.hours } : {}) });
    if (Object.keys(patch).length) left[id] = patch;
  }
  const prefer = shared.preference === 'Balanced' && preference !== 'Balanced';
  return prefer || Object.keys(left).length ? { ...(prefer ? { preference } : {}), ...(Object.keys(left).length ? { hosts: left } : {}) } : null;
}

/** Save a change for every window and phone. One that is refused goes back to what is saved. */
function share(change: FleetAllocationChange): void {
  window.nekko?.fleetSetAllocation?.(change).catch(() => {
    const saved = useStore.getState().settings?.fleetAllocation;
    if (saved) useFleet.getState().follow(saved);
  });
}

export const useFleet = create<FleetState>((set, get) => ({
  ...EMPTY,
  profile: null,
  chosen: {},
  refused: {},
  load: (profile) => { if (get().profile !== profile) set({ ...readSaved(profile), profile, chosen: {}, refused: {} }); },
  follow: (shared) => {
    const { preference, hosts, moved } = get();
    // Until the engine has it all, this window keeps its own copy: the change it is told of next brings both together.
    const left = shared && !moved ? leftToMove(get(), shared) : null;
    if (left) window.nekko?.fleetSetAllocation?.(left).catch(() => {});
    else if (shared) { set({ preference: shared.preference, hosts: shared.hosts, moved: true }); persist(get()); }
    else if (preference !== 'Balanced' || Object.keys(hosts).length) share({ preference, hosts });
  },
  setPreference: (preference) => { set({ preference }); persist(get()); share({ preference }); },
  setHost: (id, patch) => {
    const prev = get().hosts[id] ?? { model: '', tier: 'Standard' as Tier, dedicated: false };
    set({ hosts: { ...get().hosts, [id]: { ...prev, ...patch } } });
    persist(get());
    // Hours taken away are said: a missing key would leave them.
    share({ hosts: { [id]: 'hours' in patch ? { ...patch, hours: patch.hours ?? null } : patch } });
  },
  choose: (sessionId, on) => set(({ chosen, refused }) => {
    const next = { ...chosen };
    if (on) next[sessionId] = true; else delete next[sessionId];
    const r = { ...refused };
    delete r[sessionId];
    return { chosen: next, refused: r };
  }),
  refuse: (sessionId, why) => set(({ refused }) => {
    const r = { ...refused };
    if (why) r[sessionId] = why; else delete r[sessionId];
    return { refused: r };
  }),
  placed: (p) => { set({ placements: [p, ...get().placements.filter((x) => x.sessionId !== p.sessionId)].slice(0, KEEP_PLACEMENTS) }); persist(get()); },
  enqueue: (q) => {
    const item: Queued = { ...q, id: 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: Date.now() };
    set({ queue: [...get().queue.filter((x) => x.sessionId !== q.sessionId), item] });
    persist(get());
    return item;
  },
  dequeue: (id) => {
    const item = get().queue.find((x) => x.id === id) ?? null;
    if (item) { set({ queue: get().queue.filter((x) => x.id !== id) }); persist(get()); }
    return item;
  },
  setForms: (said) => { if (Object.entries(said).some(([id, form]) => get().forms[id] !== form)) { set({ forms: { ...get().forms, ...said } }); persist(get()); } },
  seeSetup: () => get().markSetup(true),
  markSetup: (setupSeen) => { if (get().setupSeen !== setupSeen) { set({ setupSeen }); persist(get()); } },
}));

/** The hosts Fleet may use: computers with a model chosen on the Fleet page. */
export function fleetHosts(saved: FleetSaved['hosts'], pool: ReadonlyArray<{ id: string; name: string }>): Host[] {
  return pool.flatMap(({ id, name }) => saved[id]?.model ? [{ id, name, ...saved[id] }] : []);
}

/**
 * Whether Run on may offer Fleet (#5130): Nekko Cloud Pro or Team (or a Nekko
 * team account), or a server of your own, meaning a connected computer
 * reached through a relay you run rather than Nekko Cloud Relay.
 */
export type FleetGate = 'ready' | 'locked';
export function fleetGate(cloud: CloudStatus | null | undefined, computers: ReadonlyArray<Pick<ComputerStatus, 'relayUrl' | 'fleet' | 'account'>>): FleetGate {
  const a = cloud?.signedIn ? cloud.account : null;
  if (a && (a.plan === 'pro' || a.plan === 'team' || a.staff)) return 'ready';
  const ownServer = computers.some((c) => !c.fleet && !c.account && !!c.relayUrl && !isCloudRelay(c.relayUrl));
  return ownServer ? 'ready' : 'locked';
}

export const FLEET_LOCKED = 'Needs Nekko Cloud Pro or a server of your own';

/**
 * Keep `hasFleet` current (mounted once, in App): asked when an account signs in
 * or its sync state settles, not on every status event. A failed look-up keeps the
 * last answer; signing out clears it. Settings reports changes made there itself.
 */
export function useHasFleet(): void {
  useEffect(() => {
    let live = true;
    let asked = '';
    const read = (s: CloudStatus) => {
      if (!live) return;
      if (!s.signedIn) { asked = ''; setHasFleet(false); return; }
      const key = `${s.account?.email ?? ''}|${s.sync.keyEpoch ?? ''}`;
      if (key === asked) return;
      asked = key;
      window.nekko.orgList?.().then((l) => { if (live && asked === key) setHasFleet(l.orgs.length > 0); }).catch(() => { if (asked === key) asked = ''; });
    };
    window.nekko.cloudStatus?.().then(read).catch(() => {});
    const off = window.nekko.onCloudStatus?.(read);
    return () => { live = false; off?.(); };
  }, []);
}

/** Load the active profile's Fleet state; call where Fleet shows. */
export function useFleetProfile(): void {
  const profile = useStore((s) => s.settings?.activeProfileId ?? 'default');
  useEffect(() => { useFleet.getState().load(profile); }, [profile]);
}

/** Keep Fleet's Allocation the one the engine has, whoever changed it (mounted once, in App). */
export function useSharedAllocation(): void {
  const profile = useStore((s) => s.settings?.activeProfileId ?? 'default');
  const known = useStore((s) => !!s.settings), shared = useStore((s) => s.settings?.fleetAllocation);
  useEffect(() => {
    if (!known) return;
    useFleet.getState().load(profile);
    useFleet.getState().follow(shared);
  }, [known, profile, shared]);
  useEffect(() => window.nekko.onFleetAllocation?.((fleetAllocation) => {
    useStore.setState((s) => (s.settings ? { settings: { ...s.settings, fleetAllocation } } : {}));
  }), []);
}
