import { useCallback, useEffect, useRef, useState } from 'react';
import { fleetLinkIdOf, type ComputerStatus, type FleetComputerView, type OrgSummary } from '@nekko-agent/shared';
import { useVisibleInterval } from '../../visibleInterval.js';
import { here } from '../../views/fleetRouting.js';
import { FLEET_POLL_MS, loadFleet, orgGate, orgListErrorText, sortComputers } from '../cloud/orgModel.js';
import { useCloudStatus } from '../cloud/useCloudStatus.js';

/**
 * Every organization's computers at once, for the Fleet page
 * (spec/platform/organizations.md, decision 0208). Each organization's list is
 * read by itself and they are joined only here, in this window: nothing about
 * one organization is ever sent to another.
 */
export interface OrgFleets {
  orgs: OrgSummary[];
  /** Each organization's computers as last read, by organization id. */
  lists: Record<string, FleetComputerView[]>;
  /** Why an organization's last read failed. Its computers stay only through transient failures. */
  errors: Record<string, string>;
  /** The organizations themselves could not be read. */
  listError: string;
}
export const NO_FLEETS: OrgFleets = { orgs: [], lists: {}, errors: {}, listError: '' };

/** With more organizations than this, they are read once a minute. */
const MANY_ORGS = 4;

/** A new list of organizations: what was read from one no longer in it goes. */
export function withOrgs(s: OrgFleets, orgs: OrgSummary[]): OrgFleets {
  // Without the key there is nothing to read, and what was read before can't be trusted to be current.
  const keep = new Set(orgs.filter((o) => o.hasKey).map((o) => o.id));
  const only = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([id]) => keep.has(id)));
  return { orgs, lists: only(s.lists), errors: only(s.errors), listError: '' };
}

/** One organization's answer. A transient failure keeps its last computers; denial clears them. */
export function withList(s: OrgFleets, orgId: string, got: Awaited<ReturnType<typeof loadFleet>>): OrgFleets {
  const { [orgId]: _, ...errors } = s.errors;
  const computers = got.fleet?.accessDenied ? [] : got.error && !got.fleet?.computers.length ? s.lists[orgId] : got.fleet?.computers;
  return { ...s, lists: computers ? { ...s.lists, [orgId]: computers } : s.lists, errors: got.error ? { ...errors, [orgId]: got.error } : errors };
}

/** Reads them while the page shows. Signed out or locked: none. */
export function useOrgFleets(): [OrgFleets, () => void] {
  const [status] = useCloudStatus();
  const account = orgGate(status) === 'ready' ? status?.account?.email ?? '' : '';
  const [fleets, setFleets] = useState<OrgFleets>(NO_FLEETS);
  /** Which account is being read: an answer for an earlier one is dropped. */
  const turn = useRef(0);
  const asking = useRef(new Set<string>());
  const read = useCallback(async () => {
    const mine = turn.current;
    const set = (f: (s: OrgFleets) => OrgFleets) => { if (mine === turn.current) setFleets(f); };
    try {
      const { orgs } = await window.nekko.orgList();
      set((s) => withOrgs(s, orgs));
      // Each shows as it arrives, so a slow organization holds up no other. One still being asked isn't asked twice.
      for (const o of orgs) {
        if (!o.hasKey || mine !== turn.current || asking.current.has(o.id)) continue;
        asking.current.add(o.id);
        void loadFleet(window.nekko, o).then((got) => {
          if (mine !== turn.current) return;
          asking.current.delete(o.id);
          setFleets((s) => s.orgs.some((x) => x.id === o.id && x.hasKey) ? withList(s, o.id, got) : s);
        });
      }
    } catch (e) {
      set((s) => ({ ...s, listError: orgListErrorText(e) }));
    }
  }, []);
  // Another account, or none: nothing of the last one stays, and its late answers are dropped.
  useEffect(() => () => { turn.current++; asking.current = new Set(); setFleets(NO_FLEETS); }, [account]);
  useVisibleInterval(() => { void read(); }, account ? (fleets.orgs.length > MANY_ORGS ? 4 : 1) * FLEET_POLL_MS : null, { immediate: true, deps: [account] });
  return [fleets, () => { void read(); }];
}

/** Which organizations a computer is in, and whether it is one of your own. */
export interface Place { orgIds: string[]; mine: boolean }
export type ListedComputer = FleetComputerView & Place;

/**
 * Each computer once, by device id, with every organization it is in. `places`
 * is about the computers Fleet already has (this one and the connected ones);
 * `listed` is the rest, which only an organization's list knows.
 */
export function joinComputers(fleets: Pick<OrgFleets, 'orgs' | 'lists'>, links: ReadonlyArray<Pick<ComputerStatus, 'id' | 'deviceId'>>): { places: Record<string, Place>; listed: ListedComputer[] } {
  const byDevice = new Map<string, ListedComputer>();
  for (const { id: orgId } of fleets.orgs) {
    for (const c of fleets.lists[orgId] ?? []) {
      const had = byDevice.get(c.deviceId);
      const mine = !c.ownerEmail && c.reach !== 'other-account';
      // Two organizations can have heard from it at different times: the one that sees it online is right.
      const best = had && (had.online || !c.online) ? had : c;
      byDevice.set(c.deviceId, { ...best, orgIds: [...new Set([...(had?.orgIds ?? []), orgId])], mine: mine && (had?.mine ?? true) });
    }
  }
  const linkOf = new Map(links.flatMap((l) => l.deviceId ? [[l.deviceId, l.id]] : []));
  const ids = new Set(links.map((l) => l.id));
  const places: Record<string, Place> = {};
  const listed: ListedComputer[] = [];
  for (const c of byDevice.values()) {
    const fleetId = fleetLinkIdOf(c.deviceId);
    const id = c.you ? here : linkOf.get(c.deviceId) ?? (ids.has(fleetId) ? fleetId : undefined);
    if (id) places[id] = { orgIds: c.orgIds, mine: c.mine };
    else listed.push(c);
  }
  return { places, listed: sortComputers(listed) };
}

/** What the list is narrowed to: every computer, your own, or one organization's (`org:<id>`). */
export type Scope = 'all' | 'mine' | `org:${string}`;
/** One organization or none leaves nothing to choose. */
export const scopesOf = (orgs: OrgSummary[]): Scope[] => orgs.length > 1 ? ['all', ...orgs.map((o) => `org:${o.id}` as const), 'mine'] : [];
/** A computer no organization lists is your own. */
export const inScope = (scope: Scope, place: Place | undefined): boolean =>
  scope === 'all' || (scope === 'mine' ? place?.mine ?? true : !!place?.orgIds.includes(scope.slice(4)));
