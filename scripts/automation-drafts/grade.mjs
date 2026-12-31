// Whether what came of a request is what the set says must come of it.

const MINUTE = 60_000;

/** A cron with its hours, days and minute as sets, so 7,19 and 19,7 or 1-5 and 1,2,3,4,5 are the same. */
export function cronKey(cron) {
  return cron.trim().split(/\s+/).map((f) => (f === '*' ? '*' : f.split(',').flatMap((p) => {
    const [a, b] = p.split('-').map(Number);
    return b === undefined ? [a] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }).sort((x, y) => x - y).join(','))).join(' ');
}
const sorted = (list) => list.map(cronKey).sort().join('|');

function wrongStart(want, triggers) {
  if (want.cron && sorted((triggers ?? []).map((t) => t.cron ?? '')) !== sorted(want.cron)) return 'start';
  if (want.everyMs && !(triggers?.length === 1 && triggers[0].intervalMs === want.everyMs)) return 'start';
  if (want.runAt && !(triggers?.length === 1 && Math.abs(triggers[0].runAt - Date.parse(want.runAt)) < MINUTE)) return 'start';
  if (want.github && !(triggers?.length === 1 && triggers[0].event === want.github && triggers[0].repo.toLowerCase() === want.repo)) return 'start';
  return null;
}

/** Null when it is right, else the part that is wrong. */
export function grade(want, got) {
  const { proposal, reply, asked } = got;
  if (want.kind === 'none') return proposal ? 'a card for no automation' : null;
  if (want.kind === 'question') return proposal ? 'a card instead of a question' : asked || /[?？]/.test(reply ?? '') ? null : 'no question';
  if (!proposal) return 'no card';
  if (proposal.kind !== (want.kind === 'draft' ? 'new' : 'change')) return `a ${proposal.kind} card`;
  if (want.id && proposal.workflowId !== want.id) return 'the wrong automation';
  const w = want.kind === 'draft' ? proposal.draft : { ...proposal.patch };
  // A change names the steps it keeps and what it sets on them.
  if (want.kind !== 'draft' && w.steps) w.steps = w.steps.map((s) => s.add ?? { id: s.keep, ...s.set });
  const start = wrongStart(want, w.triggers);
  if (start) return start;
  if (want.can && w.toolAccess !== (want.can === 'read' ? 'allowlist' : 'workspace')) return 'access';
  if (want.notify && w.notify !== want.notify) return 'when it tells';
  if (want.steps && w.steps?.length !== want.steps) return 'steps';
  if (want.keeps && !want.keeps.every((id, i) => w.steps[i]?.id === id)) return 'steps';
  // A yes that waits has to come before something, and only where it was asked for.
  if (want.asks !== undefined) {
    const at = (w.steps ?? []).findIndex((s) => s.kind === 'approve');
    if (want.asks ? at < 0 || at === w.steps.length - 1 : at >= 0) return 'asking first';
  }
  if (want.goesBack && !w.steps.some((s) => s.onFailure?.goto === 'step')) return 'going back';
  if (want.only && Object.keys(w).some((k) => !want.only.includes(k))) return 'more than was asked';
  return null;
}
