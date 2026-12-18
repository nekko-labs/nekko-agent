import { useFleet } from './fleet.js';
import { here, tiers, type Activity, type Preference, type Tier } from './views/fleetRouting.js';

/**
 * Fleet setup (#5225): what Nekko found on each computer, the part it
 * recommends for it, and applying the parts the person reviewed. Used by the
 * setup steps on the Fleet page and by the card a `fleet-setup` agent reply
 * ends with. Nothing here changes the fleet until `applySetup`.
 */
export interface Found {
  id: string;
  name: string;
  online: boolean;
  /** Models loaded in its Model Server; undefined while still checking. */
  models?: string[];
  activity?: Activity | null;
}

export type Role = 'Personal' | 'Dedicated';

export interface SetupChoice {
  id: string;
  name: string;
  takesWork: boolean;
  model: string;
  role: Role;
  largestTask: Tier;
  why: string;
}

export interface SetupProposal {
  preference: Preference;
  computers: SetupChoice[];
}

/** A model's size in billions of parameters, read from its id ("qwen3-32b" is 32), or 0 when the id doesn't say. */
export function paramsOf(model: string): number {
  let best = 0;
  for (const m of model.matchAll(/(\d+(?:\.\d+)?)b(?![a-z])/gi)) best = Math.max(best, Number(m[1]));
  return best;
}

const tierFor = (params: number): Tier => params >= 30 ? 'Heavy' : params >= 7 || params === 0 ? 'Standard' : 'Quick';
const smaller = (a: Tier, b: Tier): Tier => tiers.indexOf(a) <= tiers.indexOf(b) ? a : b;

/** The part Nekko recommends for one computer, with its reason in a few words. */
export function recommend(c: Found): SetupChoice {
  const base = { id: c.id, name: c.name, model: '', role: (c.id === here ? 'Personal' : 'Dedicated') as Role, largestTask: 'Standard' as Tier };
  if (!c.online) return { ...base, takesWork: false, why: 'Offline. Set it up when it’s back' };
  if (!c.models) return { ...base, takesWork: false, why: 'Still checking its models' };
  if (!c.models.length) return { ...base, takesWork: false, why: 'No model loaded in its Model Server' };
  const model = [...c.models].sort((a, b) => paramsOf(b) - paramsOf(a))[0];
  const params = paramsOf(model);
  const size = params ? `${params}B loaded` : `${model} loaded`;
  const fits = tierFor(params);
  if (c.id === here) return { ...base, takesWork: true, model, role: 'Personal', largestTask: 'Quick', why: `${size}. You use this computer, so small tasks only` };
  if (c.activity === 'person') return { ...base, takesWork: true, model, role: 'Personal', largestTask: smaller(fits, 'Standard'), why: `${size}. Someone was using it, so it steps aside for them` };
  return { ...base, takesWork: true, model, role: 'Dedicated', largestTask: fits, why: `${size}, nobody was using it` };
}

export function recommendAll(found: Found[]): SetupProposal {
  return { preference: 'Balanced', computers: found.map(recommend) };
}

const isTier = (t: unknown): t is Tier => typeof t === 'string' && (tiers as readonly string[]).includes(t);

/**
 * The proposal in an agent's `fleet-setup` block, or null when it isn't one.
 * Only shape is checked here; `applySetup` skips computers this app doesn't know.
 */
export function parseProposal(code: string): SetupProposal | null {
  let raw: unknown;
  try { raw = JSON.parse(code); } catch { return null; }
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { computers?: unknown }).computers)) return null;
  const r = raw as { preference?: unknown; computers: unknown[] };
  const computers = r.computers.flatMap((c): SetupChoice[] => {
    if (!c || typeof c !== 'object') return [];
    const o = c as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return [];
    const model = typeof o.model === 'string' ? o.model : '';
    return [{
      id: o.id,
      name: typeof o.name === 'string' && o.name ? o.name : o.id,
      takesWork: o.takesWork !== false && !!model,
      model,
      role: o.role === 'Personal' ? 'Personal' : 'Dedicated',
      largestTask: isTier(o.largestTask) ? o.largestTask : 'Standard',
      why: typeof o.why === 'string' ? o.why.slice(0, 160) : '',
    }];
  });
  if (!computers.length) return null;
  const preference: Preference = r.preference === 'Dedicated' || r.preference === 'Personal' ? r.preference : 'Balanced';
  return { preference, computers };
}

/** One line for a choice: "Dedicated · Heavy · qwen3-32b", or why it stays out. */
export function choiceLine(c: SetupChoice): string {
  return c.takesWork && c.model ? `${c.role} · ${c.largestTask} · ${c.model}` : 'Not in the fleet';
}

/**
 * Apply what the person reviewed: computers that take work get their part;
 * ones turned off are paused if they were in the fleet. Computers this app
 * doesn't know (`known`) are skipped. Returns how many computers were set.
 */
export function applySetup(p: SetupProposal, known: ReadonlyArray<string>): number {
  const fleet = useFleet.getState();
  let set = 0;
  for (const c of p.computers) {
    if (!known.includes(c.id)) continue;
    if (c.takesWork && c.model) {
      fleet.setHost(c.id, { model: c.model, tier: c.largestTask, dedicated: c.role === 'Dedicated', paused: false });
      set++;
    } else if (useFleet.getState().hosts[c.id]?.model) fleet.setHost(c.id, { paused: true });
  }
  fleet.setPreference(p.preference);
  fleet.seeSetup();
  return set;
}

/** What the agent chat gets: only names, ids, loaded models and whether someone is on each computer. */
export function setupBrief(found: Found[], proposal: SetupProposal): string {
  const rows = found.map((f) => {
    const rec = proposal.computers.find((c) => c.id === f.id);
    return {
      id: f.id,
      name: f.name,
      online: f.online,
      modelsLoaded: f.models ?? null,
      inUseByAPerson: f.activity === 'person' ? true : f.activity ? false : null,
      ...(f.id === here ? { thisComputer: true } : {}),
      recommended: rec ? { takesWork: rec.takesWork, model: rec.model, role: rec.role, largestTask: rec.largestTask, why: rec.why } : null,
    };
  });
  return `What Nekko found:\n${JSON.stringify({ computers: rows }, null, 2)}`;
}
