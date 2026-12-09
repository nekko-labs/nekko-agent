import type { CloudStatus } from '@nekko-agent/shared';

/**
 * Where sharing with other people stands for this account. A share is a link other
 * people can open, so it needs somewhere to live: Nekko Cloud (Pro or Team,
 * with the Library cloud switch on for the account) or a server the user runs
 * (apps/artifact-server).
 *
 * - `sign-in`: not signed in to Nekko Cloud.
 * - `upgrade`: signed in on a plan that does not store shares.
 * - `soon`: the account may share, but this version of the app has no share
 *   client yet (the Cloud API takes shares; the app does not send them).
 */
export type ShareGate = 'sign-in' | 'upgrade' | 'soon';

export function shareGate(cloud: CloudStatus | null | undefined): ShareGate {
  const account = cloud?.signedIn ? cloud.account : null;
  if (!account) return 'sign-in';
  const paid = account.plan === 'pro' || account.plan === 'team' || !!account.staff;
  return paid && account.features?.libraryCloud ? 'soon' : 'upgrade';
}

/** What the explainer says, one sentence for the account's state. */
export const SHARE_NEEDS = 'Sharing with other people needs Nekko Cloud or a server of your own.';

export const SHARE_GATE_TEXT: Record<ShareGate, string> = {
  'sign-in': 'Sign in to Nekko Cloud to share this with others. Your own server works too.',
  upgrade: 'Sharing is part of Nekko Cloud Pro and Team. Your own server works too.',
  soon: 'Your account can share, but this version of Nekko Agent cannot send a share yet. Your own server works in the meantime.',
};

/** Where to read how to run your own artifact server. */
export const OWN_SERVER_URL = 'https://github.com/nekko-labs/nekko-agent/tree/main/apps/artifact-server#readme';
