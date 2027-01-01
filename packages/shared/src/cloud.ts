/**
 * Nekko Cloud sign-in and end-to-end encrypted sync, as the engine daemon
 * reports it (`crates/nekko-cloud`, channels `cloud:*` and `sync:*`). Nothing
 * here is secret: keys and tokens stay in the daemon's vault.
 */

export type SyncPhase =
  | 'signed-out'
  | 'needs-plan'
  | 'off'
  | 'needs-join'
  | 'awaiting-approval'
  | 'syncing'
  | 'idle'
  | 'paused'
  | 'error';

export interface SyncDevice {
  id: string;
  label: string | null;
  /** A short code for the device's public key (16 characters in four groups), to tell devices apart. */
  fingerprint: string | null;
  /** It asked to join: approve it by typing the join code its screen shows. */
  askedToJoin: boolean;
  createdAt: string | null;
  revoked: boolean;
  /** Listed in the account's sealed record (approved, or joined with the recovery key). */
  trusted: boolean;
  thisDevice: boolean;
}

/** A kind of record Settings > Nekko Cloud > Sync can turn off on one computer (#3089). */
export type SyncKind = 'chats' | 'library' | 'reusable';

export interface PersonalProjectIconScope {
  accountId: string;
  version: number;
}

export interface PersonalProjectIcons extends PersonalProjectIconScope {
  /** Present overrides only; resets are held by the daemon for sync. */
  icons: Record<string, string>;
}

export interface CloudStatus {
  signedIn: boolean;
  projectIcons?: PersonalProjectIconScope | null;
  account: {
    email: string; plan: 'free' | 'pro' | 'team' | string; canSync: boolean;
    /** A Nekko team account, which may switch unreleased Cloud features (decision 0092). */
    staff?: boolean;
    /** Unreleased Cloud features switched on for this account. */
    features?: { billing?: boolean; libraryCloud?: boolean; cloudRelay?: boolean };
  } | null;
  /** Library sync (#2748); null unless the account's plan syncs and the `library-cloud` switch is on for it. */
  library?: LibrarySyncStatus | null;
  /**
   * Decision 0116: the Nekko Cloud Relay account channel, while this account's
   * plan includes it. `online` is the account's other devices online now.
   */
  relay?: { connected: boolean; online: { dev: string; kind: 'computer' | 'phone' }[] } | null;
  /** A browser sign-in (GitHub, Google, Apple) is waiting for its callback. */
  oauthPending: boolean;
  /** Where this device's keys live ("macOS Keychain"…). */
  keysStoredIn: string;
  sync: {
    phase: SyncPhase;
    enabled: boolean;
    /** Per-computer switches. Reusable items are opt-in (#3880); null or absent on older/unsupported engines. */
    kinds?: { chats: boolean; library: boolean; reusable?: boolean | null };
    /** Advances when a saved prompt or personal skill was applied to the local store. */
    reusableVersion?: number;
  chatMetadataVersion?: number;
    /** Advances when the profile's look or settings came from another device (#4335). */
    prefsVersion?: number;
    recoveryConfirmed: boolean;
    keyEpoch: number | null;
    lastSyncAt: number | null;
    error: string | null;
    progress: { done: number; total: number } | null;
    chats: number;
    pushed: number;
    pulled: number;
    skipped: Partial<Record<'incognito' | 'localOnly' | 'tooLarge', number>>;
    fingerprint: string | null;
    /**
     * While this device waits for approval: the one-time code to type on a
     * device that syncs. It checks this device's key there, and that device
     * here. Never leaves this device except through the user.
     */
    joinCode: string | null;
    devices: SyncDevice[];
    /** `parts`: what the storage holds by kind (Settings → Storage); absent from older services. Shares count toward the limit on top of `bytes`. */
    usage: { bytes: number; limit: number; parts?: { chats: number; library: number; revisions: number; shares: number } } | null;
  };
}

/**
 * One Library file's sync state. `off`: sync is not on for this computer.
 * `pending`: new or changed, waiting for the next sync (about a minute at
 * most). `syncing`: uploading now. `synced`: backed up as of the last sync.
 * `tooLarge`: over 8 MB. `unreadable`: could not be read. `noRoom`: the plan's
 * storage is full.
 */
export type LibraryFileSync = 'off' | 'pending' | 'syncing' | 'synced' | 'tooLarge' | 'unreadable' | 'noRoom';

/** A file Library lists here, as `librarySync` reports it. */
export interface LibrarySyncFile {
  path: string;
  title: string;
  /** Library's kind: doc, web, design, diagram, data, office or image. */
  kind: string;
  /** The chat it came from (its title), or the project of a designs-folder file. */
  chat: string;
  /** Local cache revision. A missing picture for this same revision keeps the previous one. */
  thumbnailRevision?: number;
  /**
   * A small thumbnail for the file, as a data URL (base64 PNG or WebP, capped
   * at ~200 KB). The engine embeds it in the sealed record so another computer
   * can show it before the full file is opened (#3044).
   */
  thumbnailData?: string;
}

export interface LibraryPreviewRequest {
  id: string;
  fileRevision: number;
  previewRevision: number;
}

/** Another computer's Library file, copied here read-only. */
export interface LibraryRemoteFile {
  id: string;
  deviceId: string;
  /** That computer's name. */
  device: string;
  /** The copy on this computer, or the original path for thumb-only records (over 8 MB). */
  path: string;
  /** Where it is on the other computer. */
  originalPath: string;
  title: string;
  kind: string;
  chat: string;
  modifiedAt: number;
  size: number;
  /** Present together when a compact preview is available on demand. */
  fileRevision?: number;
  previewRevision?: number;
  /** The file's small thumbnail from the sealed record (#3044), as a data URL. */
  thumbnailData?: string;
  /** True when only a thumbnail record was pushed (the file was over 8 MB and skipped). */
  thumbOnly?: boolean;
}

export interface LibrarySyncStatus {
  /** Sync is on for this computer (its keys are held and Sync this computer is on). */
  on: boolean;
  /** Per path listed here. */
  files: Record<string, LibraryFileSync>;
  remote: LibraryRemoteFile[];
}

export type CloudOAuthProvider = 'github' | 'google' | 'apple';

/** `sync:turnOn` on an account's first device: the recovery key, shown once. */
export interface SyncTurnOnResult {
  recoveryKey?: string;
  status: CloudStatus;
}

/** The daemon refuses `sync:turnOn` with this prefix when the account already syncs elsewhere. */
export const NEEDS_JOIN = 'needs-join:';

/** Strips the machine prefix from a daemon error for display. */
export function cloudError(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  return m.startsWith(NEEDS_JOIN) ? m.slice(NEEDS_JOIN.length).trim() : m;
}

/*
 * Organizations and the shared computer fleet (`org:*` and `fleet:*`, served by
 * `crates/nekko-cloud`). Discovery only: a member sees which computers an
 * organization's members share, never connects to or runs anything on one.
 * Keys and descriptors are decrypted in the daemon; none of it is secret here.
 */

export type OrgRole = 'owner' | 'admin' | 'member';

export interface Org {
  id: string;
  name: string;
  /** The caller's role in it. */
  role: OrgRole;
  /** The organization's current key epoch (0 = no key yet). */
  keyId: number;
  memberCount: number;
  createdAt: string;
}

/** An organization as `org:list` returns it. */
export interface OrgSummary extends Org {
  /** This device holds the organization's current key. */
  hasKey: boolean;
  /** This computer is shared with the organization. */
  sharing: boolean;
}

export interface OrgMember {
  userId: string;
  email: string;
  role: OrgRole;
  addedAt: string;
  you: boolean;
}

/** An invite an owner or admin sent. */
export interface OrgInvite {
  id: string;
  email: string;
  role: Exclude<OrgRole, 'owner'>;
  createdAt: string;
  expiresAt: string;
}

/** An invite addressed to the signed-in account. */
export interface PendingOrgInvite {
  id: string;
  orgId: string;
  orgName: string;
  role: Exclude<OrgRole, 'owner'>;
  /** The email of whoever invited you. */
  invitedBy: string;
  expiresAt: string;
}

export interface OrgList {
  orgs: OrgSummary[];
  invites: PendingOrgInvite[];
}

/** `org:get`. `invites` is empty unless the caller is an owner or admin. */
export interface OrgDetail extends OrgSummary {
  members: OrgMember[];
  invites: OrgInvite[];
}

export type FleetOs = 'windows' | 'macos' | 'linux';

/** A CI runner on a shared Mac (decision 0064): no repos, jobs or reasons. */
export interface FleetRunner {
  label: string;
  state: 'off' | 'waiting' | 'ready' | 'running' | 'draining' | 'cleaning' | 'error';
  /** VMs running or draining a job. */
  busy: number;
  /** VMs it may run now, macOS and Linux together. */
  slots: number;
}

/** `fleet:runners`: per organization, the computers that run CI runners. */
export interface FleetRunners {
  orgs: { orgId?: string; orgName: string; computers: Pick<FleetComputerView, 'deviceId' | 'name' | 'os' | 'online' | 'seenAt' | 'you' | 'runners'>[] }[];
}

/** A local model a shared computer can serve. No URLs, ports or paths. */
export interface FleetModel {
  id: string;
  label: string;
  runtime: string;
  sizeBytes?: number;
}

export interface FleetComputerView {
  deviceId: string;
  name: string;
  os: FleetOs | string;
  arch: string;
  appVersion: string;
  models: FleetModel[];
  /** Its CI runners. Absent from an older engine. */
  runners?: FleetRunner[];
  online: boolean;
  /** When the computer last checked in (epoch milliseconds, or an RFC 3339 string). */
  seenAt: number | string | null;
  /** Published by this computer. */
  you: boolean;
  /** Checked against this account's own record of the device. */
  verified: boolean;
  ownerEmail?: string;
  /** Whether this desktop can open a chat on it (decision 0102). Absent from an older engine. */
  reach?: FleetReach;
}

/**
 * - `ready`: one of your own computers, with remote access on: it can be opened here.
 * - `you`: this computer.
 * - `other-account`: another member's computer: listed, not openable.
 * - `unverified`: its key isn't the one your account record lists.
 * - `no-remote`: remote access is off there, or its build is older.
 * - `locked`: it uses an account key this computer doesn't hold yet.
 */
export type FleetReach = 'ready' | 'you' | 'other-account' | 'unverified' | 'no-remote' | 'locked';

/** `fleet:list`. `error` is plain text for the person; `rejected` counts descriptors that failed to decrypt. */
export interface FleetList {
  orgId: string;
  orgKeyId: number;
  computers: FleetComputerView[];
  error?: string;
  rejected?: number;
  /** An explicit access denial, not a transient read failure. */
  accessDenied?: boolean;
}

export type FleetSharingState = 'off' | 'publishing' | 'online' | 'error';

/** `fleet:setSharing`. */
export interface FleetSharingResult {
  orgId: string;
  sharing: boolean;
  state: FleetSharingState;
}

/** `fleet:status`. */
export interface FleetStatus {
  sharing: Array<{ orgId: string; state: FleetSharingState; lastHeartbeat: number | string | null; error?: string }>;
}

/** A plan on sale through Stripe (#2724); `amount` in the currency's smallest unit. */
/** `placeholder` stands in for the amount in the test checkout, which has no real price. */
export interface BillingPlan { id: 'pro' | 'team'; amount: number; currency: string; interval: string; placeholder?: string }

/** Invite friends: this account's referral link and what it has earned. `eligible` is false on Free. */
export type ReferralInfo =
  | { eligible: false }
  | {
      eligible: true;
      code: string;
      link: string;
      /** Friends who arrived with this account's code. */
      referred: number;
      credited: number;
      /** Credits earned in the last 365 days, against `capPerYear`. */
      creditedThisYear: number;
      capPerYear: number;
      /** One credit, in the currency's smallest unit. */
      creditCents: number;
      friendTrialDays: number;
    };

/** What starting a checkout answers: the Stripe page, the trial, and what became of the offer code. */
export interface BillingCheckout {
  url: string;
  trialDays?: number;
  offer?: { code: string; kind: 'offer' | 'referral'; title: string } | null;
  /** none: no code sent; applied; unknown, inactive or expired: the code was ignored and checkout is standard. */
  codeStatus?: 'none' | 'applied' | 'unknown' | 'inactive' | 'expired';
}

export type TeamFeatureKey = 'billing';
/** off: nobody; team: Nekko team accounts only; on: everyone. */
export type TeamFeatureState = 'off' | 'team' | 'on';
export interface TeamFeatures { features: Record<TeamFeatureKey, TeamFeatureState>; available: TeamFeatureKey[] }
