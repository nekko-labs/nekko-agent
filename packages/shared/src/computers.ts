/**
 * Other computers this desktop is connected to (Settings > Computers).
 * `nekkod` holds a relay link to each, the way a phone reaches a computer.
 * `computers:*` answers for the desktop window only.
 */

/** A paired computer, as `computers.json` holds it: no secrets. */
export interface PairedComputer {
  /** 8 hex chars, chosen at pairing. */
  id: string;
  /** Renameable; starts as the other computer's own name. */
  name: string;
  /** `process.platform` there: darwin, win32, linux. */
  platform?: string;
  relayUrl: string;
  alts: string[];
  pairedAt: number;
  /** An index into the computer palette. */
  color: number;
  /**
   * Reached through this organization's computer list with your account's
   * keys, not paired (decision 0102). Kept in memory only: gone after a
   * restart or when you sign out or lock.
   */
  fleet?: string;
  /**
   * A computer of your Nekko Cloud account, found with no pairing and no
   * organization (decision 0128, #3795). Kept in memory only, like `fleet`.
   */
  account?: boolean;
}

/**
 * The id `nekkod` gives a link opened with the account's keys (an account or
 * org computer): `f` and the first 11 hex digits of its account device id, the
 * same id a synced chat names as its home (`fleet_link_id` in computers.rs).
 */
export function fleetLinkIdOf(deviceId: string): string {
  return 'f' + deviceId.replace(/[^0-9a-fA-F]/g, '').slice(0, 11).toLowerCase();
}

export type ComputerState =
  | 'connecting'
  | 'online'
  /** Asleep, its app closed, or Connections has this switched off. */
  | 'offline'
  /** It removed this computer. */
  | 'denied'
  | 'stale'
  /** Its build is too old for computers. */
  | 'update';

export interface ComputerStatus extends PairedComputer {
  state: ComputerState;
  /** The address in use, when connected. */
  route: string | null;
  /** The switches it set for this computer, as of its last welcome. */
  read: boolean;
  change: boolean;
  /** It proved it is on this computer's own Nekko Cloud account, so its models can be managed from here. */
  owner?: boolean;
  /** Its device id in this computer's own Nekko Cloud account, for one that was paired with a code too. */
  deviceId?: string;
  /** Its `machineIcon`, when it has one. */
  icon?: string;
  /** The profile whose connected computer it is (decision 0131), once profiles have folders of their own. */
  profileId?: string;
}

/** A computer on this network with a pairing lobby open (`computers:nearby`). */
export interface NearbyComputer {
  name: string;
  lobby: string;
  relay: string;
}

/** A pairing lobby's news (`computers:lobby`): the host asks its owner, then either side closes. */
export type ComputerLobbyEvent =
  | { state: 'asking'; name: string; code: string }
  | { state: 'closed'; role: 'host' | 'joiner'; paired: boolean; error?: string | null };

/** What `computers:pair` takes: a parsed pairing link. */
export interface ComputerPairingLink {
  relayUrl: string;
  room: string;
  key: string;
  pair?: string;
  alts: string[];
}

/** A computer's providers and folders, for its pickers. Holds no secrets. Their ids are qualified. */
export interface ComputerCatalog {
  providers: import('./models.js').ProviderConfig[];
  workspaces: import('./workspace.js').WorkspaceFolder[];
}

/** One of these per computer. None is a status color: those mean working, warning, needs input and error. */
export const COMPUTER_COLORS = ['#5b8def', '#a57cf0', '#2fb7b1', '#e26fb4', '#7f8cf5', '#8aa0b8'] as const;

/**
 * The computer a chat synced through Nekko Cloud belongs to, as its sealed record names it
 * (#3143): its sync device id and the name it syncs under ("MacBook Pro").
 */
export interface ChatHome {
  deviceId: string;
  device: string;
}

/** A synced computer's place in the palette: the same on every computer, from its device id. */
export function syncedComputerColor(deviceId: string): number {
  let h = 0;
  for (let i = 0; i < deviceId.length; i++) h = (h * 31 + deviceId.charCodeAt(i)) >>> 0;
  return h % COMPUTER_COLORS.length;
}

export function computerColor(c: { color: number }): string {
  return COMPUTER_COLORS[c.color % COMPUTER_COLORS.length];
}

/**
 * The computer a chat or folder id belongs to, or null for this one. An id from
 * another computer reads `@<computerId>:<rawId>`; a local id never starts with `@`.
 */
export function computerIdOf(id: string | null | undefined): string | null {
  if (!id?.startsWith('@')) return null;
  const end = id.indexOf(':');
  return end > 1 ? id.slice(1, end) : null;
}

/**
 * The icons a computer can have. Set in that machine's settings (`machineIcon`),
 * so every device that connects shows the same one. Unset, nothing shows.
 */
export const COMPUTER_ICONS = [
  'laptop', 'desktop', 'tower', 'mini', 'server', 'rack', 'cloud', 'gpu',
  'chip', 'home', 'office', 'lab', 'bolt', 'moon', 'sun', 'star',
  'flame', 'leaf', 'globe', 'cube', 'rocket', 'shield', 'terminal', 'cat',
] as const;

export type ComputerIcon = (typeof COMPUTER_ICONS)[number];
