/**
 * Opt-in usage and crash reports (crates/nekkod/src/telemetry.rs). The words
 * shown wherever someone is asked, so onboarding and Settings promise the same.
 */
export const TELEMETRY_PROMISES = [
  'Off unless you turn it on. Turn it off any time in Settings.',
  'Anonymous: a random id, your app version, OS and hardware, and which features, models and modes you use. No name, email, IP location or account, unless you choose to link your Nekko Cloud account in Settings.',
  'Never your chats, prompts, files, folder names or model replies.',
  'Error reports are scrubbed of secrets, personal details and file paths.',
  'Never sold or shared. Used only to fix bugs and decide what to build.',
];

/** The settings once someone turns reports on or off. A new id each time it is turned on. */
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

export function telemetryChoice(on: boolean): { enabled: boolean; installId?: string } {
  return on ? { enabled: true, installId: crypto.randomUUID() } : { enabled: false };
}
