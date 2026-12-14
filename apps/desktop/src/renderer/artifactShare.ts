import type { CloudStatus } from '@nekko-agent/shared';

/**
 * Where sharing with other people stands for this account. A share is a link other
 * people can open, so it needs somewhere to live: Nekko Cloud (Pro or Team,
 * with the Library cloud switch on for the account) or a server the user runs
 * (apps/artifact-server).
 *
 * - `sign-in`: not signed in to Nekko Cloud.
 * - `upgrade`: signed in on a plan that does not store shares.
 * - `unavailable`: the plan includes sharing but Cloud has it switched off.
 * - `ready`: the account may share (#4485).
 */
export type ShareGate = 'sign-in' | 'upgrade' | 'unavailable' | 'ready';

export function shareGate(cloud: CloudStatus | null | undefined): ShareGate {
  const account = cloud?.signedIn ? cloud.account : null;
  if (!account) return 'sign-in';
  // Match the API's share write check. Staff can manage switches, not bypass billing.
  if (account.plan !== 'pro' && account.plan !== 'team') return 'upgrade';
  return account.features?.libraryCloud ? 'ready' : 'unavailable';
}

/** What the explainer says, one sentence for the account's state. */
export const SHARE_NEEDS = 'Sharing with other people needs Nekko Cloud or a server of your own.';

export const SHARE_GATE_TEXT: Record<Exclude<ShareGate, 'ready'>, string> = {
  'sign-in': 'Sign in to Nekko Cloud to share this with others. Your own server works too.',
  upgrade: 'Sharing is part of Nekko Cloud Pro and Team. Your own server works too.',
  unavailable: 'Your plan includes sharing, but it’s currently unavailable on Nekko Cloud.',
};

/** Where to read how to run your own artifact server. */
export const OWN_SERVER_URL = 'https://github.com/nekko-labs/nekko-agent/tree/main/apps/artifact-server#readme';
