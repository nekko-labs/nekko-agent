import { CONNECTION_GROUPS, CONNECTIONS, FUSION_APPROACHES, ORCHESTRATION_CHOICES, simpleAreas, SUBAGENT_MODEL_CHOICES, WORKING_STEPS } from '@nekko-agent/shared';
import { TONES } from './experienceTone.js';

/*
 * English texts that are written elsewhere, for the engine and the phones too,
 * and shown here with `tx(x.label)`. `texts.test.ts` reads this list, so they
 * need a translation like any other. Nothing in the app imports it.
 */

/** Say what is sent or who can connect: English until a native speaker has read them (#3464). */
const CONNECTIONS_IN_ENGLISH = new Set(['cloud-sync', 'connectors', 'decide', 'telemetry', 'plugins', 'updates-email', 'model-providers', 'model-server-lan', 'local-relay', 'phone-relay', 'api-server']);

export const SHARED_TEXTS: readonly string[] = [
  ...CONNECTION_GROUPS.flatMap((g) => [g.label, g.desc]),
  ...CONNECTIONS.map((c) => c.label),
  // An address is not translated, a description of one is.
  ...CONNECTIONS.map((c) => c.where).filter((w) => /^[A-Z]/.test(w)),
  ...CONNECTIONS.filter((c) => !CONNECTIONS_IN_ENGLISH.has(c.id)).map((c) => c.desc),
  ...simpleAreas('desktop').flatMap((a) => a.items.flatMap((i) => [i.label, i.hint])),
  ...WORKING_STEPS.flatMap((s) => [s.label, s.detail]),
  ...[...ORCHESTRATION_CHOICES, ...SUBAGENT_MODEL_CHOICES, ...FUSION_APPROACHES].flatMap((c) => [c.label, c.description]),
  ...Object.keys(TONES),
  // Returned by the daemon's repository project and dependency controls.
  'No computer or tool setup currently enforces a separate project security domain.',
  'This dependency pilot is not available for the current checkout and permissions.',
  'Scoped dependency cache storage is unavailable.',
  'Saved dependency setup changed. Review the current recipe before proceeding.',
  'The dependency pilot recipe changed. Review the current options before confirming.',
  'A selected folder changed. Reopen project setup and choose its folders again.',
  'A selected folder already belongs to a repository project.',
];
