import { resolveTxt } from 'node:dns/promises';

/**
 * Several relay machines acting as one relay.
 *
 * Rooms and account sockets stay in one machine's memory. Each machine opens a
 * private socket to every other (`/peer`) and is told what that one holds: its
 * rooms (who is connected, never a frame of a chat) and its accounts' online
 * devices, in full first and then as they change. So any machine can answer
 * "who holds this room?" from memory and hand a connection over before it
 * upgrades, and can pass account nudges on.
 */

/** What the other machines need to know about a room. */
export interface RoomFacts {
  /** Its computer is connected. */
  agent: boolean;
  /** The waiting count can be trusted (`attentionKnown`). */
  known: boolean;
  waiting: number;
  /** iPhones registered for alerts: a hash of the push token and app, the phone's own list of rooms (JSON), and whether it wants needs-you. */
  targets: { key: string; rooms?: string; wants: boolean }[];
}

export type PeerMessage =
  | { t: 'state'; rooms: [string, RoomFacts][]; accounts: [string, [string, string][]][] }
  | { t: 'room'; code: string; facts: RoomFacts | null }
  | { t: 'dev'; acct: string; dev: string; kind: string; online: boolean }
  | { t: 'nudge'; acct: string; topic: string; rev?: number; from: string }
  | { t: 'signal'; acct: string; to: string; from: string; data: string }
  | { t: 'beat' };

export interface PeerOptions {
  /** This machine's id. */
  self: string;
  /** Shared by the relay's machines only. */
  secret: string;
  /** Every machine of the relay now, this one included or not. */
  list: () => Promise<{ id: string; url: string }[]>;
  /** How often to look for new machines and redial lost ones. */
  pollMs?: number;
  /** How often a machine says it is alive; three missed beats end the link. */
  beatMs?: number;
  /** A lost machine's rooms and devices are kept this long, so a blip between regions doesn't flash everyone offline. */
  graceMs?: number;
}

export interface PeerEvents {
  /** A device of the account came or went on another machine. */
  device(acct: string, dev: string, kind: string, online: boolean): void;
  nudge(m: Extract<PeerMessage, { t: 'nudge' }>): void;
  signal(m: Extract<PeerMessage, { t: 'signal' }>): void;
  /** The room's computer is connected to another machine. */
  agentElsewhere(code: string): void;
}

interface Link {
  ws: WebSocket | null;
  heard: number;
  /** When the link was lost; 0 while it is up. */
  lostAt: number;
  synced: boolean;
  rooms: Map<string, RoomFacts>;
  accounts: Map<string, Map<string, string>>;
}

export class Peers {
  private readonly links = new Map<string, Link>();
  private timer?: ReturnType<typeof setInterval>;
  private polling: Promise<void> | null = null;
  private stopped = false;
  readonly beatMs: number;

  constructor(private readonly opts: PeerOptions, private readonly on: PeerEvents) {
    this.beatMs = opts.beatMs ?? 5_000;
  }

  /** Resolves once every other machine's state is here, or after `waitMs`: a machine that starts must not claim rooms others hold. */
  async start(waitMs = 3_000): Promise<void> {
    const until = Date.now() + waitMs;
    this.timer = setInterval(() => void this.poll(), this.opts.pollMs ?? 2_000);
    this.timer.unref();
    await Promise.race([this.poll(), new Promise((r) => setTimeout(r, waitMs).unref())]);
    while (Date.now() < until && [...this.links.values()].some((l) => !l.synced)) await new Promise((r) => setTimeout(r, 25));
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    for (const l of this.links.values()) l.ws?.close();
  }

  /** The machine a room's connections belong on, or null for this one. A connected computer wins over a room that only remembers phones. */
  home(code: string, here: { agent: boolean } | null): string | null {
    if (here?.agent) return null;
    let holding: string | null = null;
    for (const [id, l] of this.links) {
      const f = l.rooms.get(code);
      if (f?.agent) return id;
      if (f) holding ??= id;
    }
    return here ? null : holding;
  }

  *rooms(): Iterable<[string, RoomFacts]> {
    for (const l of this.links.values()) yield* l.rooms;
  }

  /** The account's devices online on other machines: device to kind. */
  devices(acct: string): Map<string, string> {
    return new Map([...this.links.values()].flatMap((l) => [...(l.accounts.get(acct) ?? [])]));
  }

  private poll(): Promise<void> {
    return (this.polling ??= this.look().catch((e) => console.error('relay peers:', (e as Error)?.message)).finally(() => { this.polling = null; }));
  }

  private async look(): Promise<void> {
    const now = Date.now();
    for (const [id, l] of this.links) {
      if (l.ws && now - l.heard > this.beatMs * 3) this.lose(id, l, l.ws);
      if (l.lostAt && now - l.lostAt >= (this.opts.graceMs ?? 10_000)) {
        this.links.delete(id);
        // It may be mid-redial: left open, it would deliver everything twice once that machine wakes.
        const ws = l.ws;
        l.ws = null;
        ws?.close();
        for (const [acct, devs] of l.accounts) for (const [dev, kind] of devs) this.on.device(acct, dev, kind, false);
      }
    }
    for (const { id, url } of await this.opts.list()) {
      if (id === this.opts.self || this.stopped) continue;
      let l = this.links.get(id);
      if (l?.ws) continue;
      if (!l) this.links.set(id, (l = { ws: null, heard: 0, lostAt: now, synced: false, rooms: new Map(), accounts: new Map() }));
      this.dial(id, l, url);
    }
  }

  private dial(id: string, l: Link, url: string): void {
    // Node's WebSocket takes headers; the DOM type it borrows doesn't know that.
    const ws = new (WebSocket as unknown as new (url: string, init: object) => WebSocket)(url, { headers: { authorization: `Bearer ${this.opts.secret}` } });
    l.ws = ws;
    l.heard = Date.now();
    ws.addEventListener('message', (ev) => {
      if (l.ws !== ws) return;
      l.heard = Date.now();
      this.take(l, JSON.parse(String(ev.data)) as PeerMessage);
    });
    ws.addEventListener('error', () => this.lose(id, l, ws));
    ws.addEventListener('close', () => this.lose(id, l, ws));
  }

  private lose(id: string, l: Link, ws: WebSocket): void {
    if (l.ws !== ws || this.links.get(id) !== l) return;
    l.ws = null;
    l.lostAt ||= Date.now();
    ws.close();
  }

  private take(l: Link, m: PeerMessage): void {
    switch (m.t) {
      case 'state': {
        l.synced = true;
        l.lostAt = 0;
        const before = l.accounts;
        l.rooms = new Map(m.rooms);
        l.accounts = new Map(m.accounts.map(([acct, devs]) => [acct, new Map(devs)]));
        for (const [acct, devs] of before) for (const [dev, kind] of devs) if (!l.accounts.get(acct)?.has(dev)) this.on.device(acct, dev, kind, false);
        for (const [acct, devs] of l.accounts) for (const [dev, kind] of devs) if (!before.get(acct)?.has(dev)) this.on.device(acct, dev, kind, true);
        for (const [code, f] of l.rooms) if (f.agent) this.on.agentElsewhere(code);
        return;
      }
      case 'room':
        if (m.facts) l.rooms.set(m.code, m.facts);
        else l.rooms.delete(m.code);
        if (m.facts?.agent) this.on.agentElsewhere(m.code);
        return;
      case 'dev': {
        const devs = l.accounts.get(m.acct) ?? new Map<string, string>();
        if (m.online) l.accounts.set(m.acct, devs.set(m.dev, m.kind));
        else if (devs.delete(m.dev) && devs.size === 0) l.accounts.delete(m.acct);
        return this.on.device(m.acct, m.dev, m.kind, m.online);
      }
      case 'nudge':
        return this.on.nudge(m);
      case 'signal':
        return this.on.signal(m);
    }
  }
}

/** The relay's machines on Fly, from its private DNS; undefined off Fly or without the shared secret. */
export function peersFromEnv(env: NodeJS.ProcessEnv, port: number, secret: string | undefined): PeerOptions | undefined {
  const { FLY_MACHINE_ID: self, FLY_APP_NAME: app } = env;
  if (!self || !app || !secret) return undefined;
  if (secret.length < 32) throw new Error('NEKKO_RELAY_PEER_SECRET must be at least 32 characters');
  return {
    self,
    secret,
    // "<machine id> <region>,<machine id> <region>", running machines only.
    list: async () => (await resolveTxt(`vms.${app}.internal`)).map((parts) => parts.join('')).join(',').split(',')
      .map((vm) => vm.trim().split(' ')[0]).filter(Boolean)
      .map((id) => ({ id, url: `ws://${id}.vm.${app}.internal:${port}/peer` })),
  };
}
