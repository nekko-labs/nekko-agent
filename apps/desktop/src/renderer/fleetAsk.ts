import { create } from 'zustand';
import type { OrgSummary } from '@nekko-agent/shared';

/**
 * Which organizations to ask about adding this computer to (#6266,
 * spec/platform/organizations.md). An account holder is asked once per
 * organization on each computer: after making or joining one, and after signing
 * in on another computer. Only a No is kept, and only on this computer. An Add
 * that failed is not a No: it is asked again the next time the app opens.
 */
type AskOrg = Pick<OrgSummary, 'id' | 'name' | 'hasKey' | 'sharing'>;
interface FleetAsk { account: string; orgs: AskOrg[]; declined: string[]; failed: string[] }

const DECLINED_KEY = 'nekko.fleetAsk.declined';
function readDeclined(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DECLINED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export const useFleetAsk = create<FleetAsk>(() => ({ account: '', orgs: [], declined: readDeclined(), failed: [] }));

const id = (account: string, orgId: string) => `${account.toLowerCase()}|${orgId}`;

/** The organizations as last read, by whoever read them. Signed out: none. */
export const setFleetAskOrgs = (account: string, orgs: AskOrg[]): void => useFleetAsk.setState({ account, orgs });

/**
 * The organizations to ask about. One whose key this computer doesn't hold is
 * left out: adding the computer would fail, and once the key arrives it is asked then.
 */
export const fleetAskDue = (s: FleetAsk): AskOrg[] =>
  s.account ? s.orgs.filter((o) => o.hasKey && !o.sharing && ![...s.declined, ...s.failed].includes(id(s.account, o.id))) : [];

/** Adding failed: the question goes away for now, so it never holds up the app. */
export const postponeFleetAsk = (orgId: string): void =>
  useFleetAsk.setState((s) => ({ failed: [...s.failed, id(s.account, orgId)] }));

/** Not now, or sharing turned off by hand: this computer doesn't ask about these again. */
export function declineFleetAsk(orgIds: string[]): void {
  const { account, declined } = useFleetAsk.getState();
  const next = [...new Set([...declined, ...orgIds.map((o) => id(account, o))])];
  useFleetAsk.setState({ declined: next });
  try { localStorage.setItem(DECLINED_KEY, JSON.stringify(next)); } catch { /* asked again next time */ }
}
