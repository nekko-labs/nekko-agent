import { computerIdOf, fleetLinkIdOf, syncedComputerColor, type ChatHome, type ComputerState, type ComputerStatus, type SessionSummary } from '@nekko-agent/shared';

/**
 * Other computers' chats, synced here through Nekko Cloud (#3143, decision 0112).
 * Each chat belongs to the computer it started on; a copy here names that
 * computer in `home` and is read-only. The Agents panel labels and groups them
 * like a connected computer's chats.
 */

/** What a computer chip or group heading needs: a connected computer, or a synced one. */
export interface ChipComputer {
  id: string;
  name: string;
  color: number;
  icon?: string;
  /** Only a connected computer has a live state; a synced one is a copy, with none. */
  state?: ComputerState;
}

const NONE: ChatHome[] = [];
const homesOf = new WeakMap<readonly SessionSummary[], ChatHome[]>();

/** The other computers the chats here belong to, once each, in the order the list first names them. */
export function syncedHomes(sessions: readonly SessionSummary[] | undefined): ChatHome[] {
  if (!sessions) return NONE;
  const cached = homesOf.get(sessions);
  if (cached) return cached;
  const seen = new Map<string, ChatHome>();
  for (const s of sessions) {
    const id = s.home?.deviceId;
    if (id && !seen.has(id)) seen.set(id, s.home!);
  }
  const homes = [...seen.values()];
  homesOf.set(sessions, homes);
  return homes;
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * The connected computer a synced computer is, when one is connected: it lends its colour, icon and state.
 * A link opened with the account's keys is known for sure by its id (#3795); a paired one by its name.
 */
export function connectedTwin(home: ChatHome, computers: readonly ComputerStatus[]): ComputerStatus | null {
  const linkId = fleetLinkIdOf(home.deviceId);
  return computers.find((c) => c.id === linkId) ?? computers.find((c) => sameName(c.name, home.device)) ?? null;
}

/**
 * Where a reply to a synced copy goes: the same chat, live, on the computer it
 * belongs to, once that computer is connected here (`@<computer>:<id>`). It
 * runs there, with its folder, tools and models. None until that computer
 * lists the chat (so a paired computer that only shares the name never takes it).
 */
export function liveChatOf(
  sessionId: string,
  home: ChatHome,
  computers: readonly ComputerStatus[],
  sessions: readonly SessionSummary[],
): string | null {
  const twin = connectedTwin(home, computers);
  // Only while it is online: an offline computer can't send the transcript, and the copy has it (#5097).
  const id = twin?.state === 'online' ? `@${twin.id}:${sessionId}` : null;
  return id && sessions.some((s) => s.id === id) ? id : null;
}

/** A synced chat's computer as its chip and group show it. */
export function syncedComputer(home: ChatHome, computers: readonly ComputerStatus[]): ChipComputer {
  const twin = connectedTwin(home, computers);
  if (twin) return twin;
  return { id: 'cloud:' + home.deviceId, name: home.device.trim() || 'Another computer', color: syncedComputerColor(home.deviceId) };
}

const visibleOf = new WeakMap<readonly SessionSummary[], { computers: readonly ComputerStatus[]; out: SessionSummary[] }>();

/**
 * Each chat once, when a connected computer shows it live and Nekko Cloud synced
 * a copy here too. While that computer is online the live chat is listed (it can
 * take a message); while it is offline the copy is, since it holds the whole
 * transcript and can be carried on here (#5097). The live entry of an offline
 * computer has nothing to show but what this computer saved of it.
 */
export function withoutShadowedCopies(sessions: readonly SessionSummary[], computers: readonly ComputerStatus[]): SessionSummary[] {
  const cached = visibleOf.get(sessions);
  if (cached?.computers === computers) return cached.out;
  let out = sessions as SessionSummary[];
  if (sessions.some((s) => s.home)) {
    const online = new Set(computers.filter((c) => c.state === 'online').map((c) => c.id));
    const copies = new Set(sessions.filter((s) => s.home).map((s) => s.id));
    // Raw chat id → whether its computer is online, for every live entry that has a copy here.
    const live = new Map<string, boolean>();
    for (const s of sessions) {
      const cid = computerIdOf(s.id);
      const raw = cid ? s.id.slice(cid.length + 2) : null;
      if (cid && raw && copies.has(raw)) live.set(raw, (live.get(raw) ?? false) || online.has(cid));
    }
    if (live.size > 0) {
      const kept = sessions.filter((s) => {
        if (s.home) return live.get(s.id) !== true;
        const cid = computerIdOf(s.id);
        const raw = cid ? s.id.slice(cid.length + 2) : null;
        return !(raw && live.get(raw) === false);
      });
      if (kept.length !== sessions.length) out = kept;
    }
  }
  visibleOf.set(sessions, { computers, out });
  return out;
}

/**
 * What a copy says where its composer would be, while its computer isn't
 * connected here: why, and what lets a reply run there. Once it is, the
 * copy opens as the live chat instead.
 */
export function syncedBlock(home: ChatHome): string {
  return `From ${home.device.trim() || 'another computer'}, through Nekko Cloud. Turn on Remote access there to carry it on from here`;
}
