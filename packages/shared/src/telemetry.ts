/**
 * Usage and crash reports (crates/nekkod/src/telemetry.rs), on by default in setup since 2026-12-07 (decision 0160). The words
 * shown wherever someone is asked, so onboarding and Settings promise the same.
 *
 * The line they draw: we never see what people do in the app (chats, prompts,
 * files, replies); we do see how the app is used, roughly where and when, and
 * who someone is only when they link their Nekko Cloud account.
 */
export const TELEMETRY_PROMISES = [
  'On by default in setup. One switch turns it off, any time, in Settings.',
  'Includes a random id, your approximate location (city and country, looked up from your IP address, which is not kept), your time zone and when you use the app, your app version, OS and hardware, which features, models, modes and settings you use, and how fast local models run on your computer.',
  'Never your chats, prompts, files, folder names or model replies.',
  'Error reports are scrubbed of secrets, personal details and file paths.',
  'Not tied to your name or email unless you link your Nekko Cloud account in Settings, so we can contact you about a problem.',
  'Never sold or shared. Used only to fix bugs, help you with problems and decide what to build.',
];

/**
 * The version of the terms above. 2 added the approximate location and time
 * zone (version 1 promised "no IP location"). Someone who turned reports on
 * under an older version keeps its terms, and the engine sends what those
 * allowed, until they accept these in Settings (`LOCATION_TERMS` in
 * crates/nekkod/src/telemetry.rs).
 */
export const TELEMETRY_TERMS = 2;

type TelemetrySettings = { enabled?: boolean; installId?: string; linkAccount?: boolean; terms?: number };

/**
 * The install id as a person can read it out: its first ten hex digits,
 * `7F3A9-0C21B`. Reports carry it as `anonymous_id`, Settings shows it, and
 * Send feedback includes it with the app info. The same as `support_code_of`
 * in crates/nekkod/src/telemetry.rs. Null for an id that is not a UUID.
 */
export function supportCode(installId: string | undefined | null): string | null {
  const hex = (installId ?? '').replace(/-/g, '').slice(0, 10);
  if (!/^[0-9a-fA-F]{10}$/.test(hex)) return null;
  const up = hex.toUpperCase();
  return `${up.slice(0, 5)}-${up.slice(5)}`;
}

/** The settings once someone turns reports on or off: a new id and the current terms each time it is turned on. */
export function telemetryChoice(on: boolean): { enabled: boolean; installId?: string; terms?: number } {
  return on ? { enabled: true, installId: crypto.randomUUID(), terms: TELEMETRY_TERMS } : { enabled: false };
}

/** Reports are on under older terms than the ones shown now. */
export function telemetryTermsOutdated(t: TelemetrySettings | undefined): boolean {
  return t?.enabled === true && (t.terms ?? 1) < TELEMETRY_TERMS;
}

/** The same reports, the same id, under the current terms. */
export function acceptTelemetryTerms<T extends TelemetrySettings>(t: T): T & { terms: number } {
  return { ...t, terms: TELEMETRY_TERMS };
}
