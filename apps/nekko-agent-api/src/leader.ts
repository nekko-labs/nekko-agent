import { request } from "node:http";
import type { FastifyInstance } from "fastify";
import type { Db } from "./db.js";

/**
 * Two API machines, one of them leading.
 *
 * Fleet presence, live editing rooms, the Hypergate bridge, runner picks and job offers live in
 * one process's memory, and the scheduled jobs must run once. So one machine holds a lease in
 * Postgres and does all the work; the other passes every request to it and takes the lease when
 * it lapses. That is for uptime, not load.
 */
export const LEASE_MS = 30_000;
const RENEW_MS = 5_000;
/** Set on a request one machine passed to the other, so it is never passed on twice. */
const PASSED = "x-nekko-passed-by";

export interface LeaderOptions {
  /** This machine's id. */
  self: string;
  /** Where another machine answers, on the private network. */
  address: (machine: string) => { host: string; port: number };
  leaseMs?: number;
  renewMs?: number;
  /** Another machine took the lease. This one's sockets and memory are now stale: stop, and start again as the standby. */
  onLost: () => void;
}

export class Leader {
  /** By this process's clock, from before the lease was asked for, so it never outlasts the database's. */
  private heldUntil = 0;
  /** Who leads as last heard; null before the first answer. */
  private machine: string | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private asking: Promise<void> | null = null;
  private stopped = false;
  private first?: () => void;

  constructor(private readonly db: Db, private readonly opts: LeaderOptions) {}

  /** Asks for the lease now, then keeps asking. `onLead` runs once, when this machine first leads. */
  async start(onLead: () => void): Promise<void> {
    this.first = onLead;
    await this.claim();
    this.timer = setInterval(() => void this.claim(), this.opts.renewMs ?? RENEW_MS);
    this.timer.unref();
  }

  /** This machine holds the lease right now: scheduled jobs may run. */
  leading(): boolean {
    return performance.now() < this.heldUntil;
  }

  /** The other machine, when it leads. With the database away the last answer stands, so the leader keeps serving what it can. */
  elsewhere(): string | null {
    return this.machine === null || this.machine === this.opts.self ? null : this.machine;
  }

  address(machine: string) {
    return this.opts.address(machine);
  }

  get self(): string {
    return this.opts.self;
  }

  claim(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return (this.asking ??= this.ask().catch((e: Error) => console.error(`leader lease: ${e.name}`)).finally(() => { this.asking = null; }));
  }

  /** Gives the lease up, so the other machine takes over in seconds rather than when it lapses. */
  async release(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.asking;
    this.heldUntil = 0;
    await this.db.query("update api_leader set until = now() where machine = $1", [this.opts.self]);
  }

  private async ask(): Promise<void> {
    const lease = this.opts.leaseMs ?? LEASE_MS;
    const asked = performance.now();
    const { rows } = await this.db.query<{ machine: string }>(
      `with mine as (
         insert into api_leader (id, machine, until) values (1, $1, now() + $2 * interval '1 millisecond')
         on conflict (id) do update set machine = excluded.machine, until = excluded.until
           where api_leader.machine = excluded.machine or api_leader.until <= now()
         returning machine)
       select machine from mine union all select machine from api_leader where not exists (select 1 from mine)`,
      [this.opts.self, lease],
    );
    const before = this.machine;
    this.machine = rows[0]?.machine ?? before;
    if (this.machine === this.opts.self) {
      this.heldUntil = asked + lease;
      this.first?.();
      this.first = undefined;
    } else {
      this.heldUntil = 0;
      if (before === this.opts.self) this.opts.onLost();
    }
  }
}

/** On the standby, every request but its own health check goes to the leader. Registered before any other hook. */
export function passToLeader(app: FastifyInstance, leader: Leader): void {
  app.addHook("onRequest", async (req, reply) => {
    const to = leader.elsewhere();
    if (!to || req.url.split("?")[0] === "/healthz") return;
    const busy = JSON.stringify({ error: "unavailable" });
    // The lease moved while this was on its way: the caller tries again.
    if (req.headers[PASSED] || req.headers["fly-replay-src"]) return reply.code(503).header("retry-after", "2").type("application/json").send(busy);
    // A socket is handed over by Fly's proxy, which replays the request before it upgrades.
    if (req.headers.upgrade) {
      // Nothing else ends a socket that asked to upgrade and didn't.
      reply.raw.once("finish", () => req.raw.socket.end());
      return reply.header("fly-replay", `instance=${to};timeout=5s`).header("connection", "close").send();
    }
    // Anything else is passed on here: a replay is limited to 1 MB, and a sync push may be bigger.
    reply.hijack();
    const out = reply.raw;
    const up = request({ ...leader.address(to), method: req.method, path: req.url, headers: { ...req.headers, [PASSED]: leader.self } }, (res) => {
      out.writeHead(res.statusCode ?? 502, res.headers);
      res.pipe(out);
      res.on("error", () => out.destroy());
    });
    up.on("error", () => {
      if (out.headersSent) return out.destroy();
      out.writeHead(503, { "content-type": "application/json", "retry-after": "2" }).end(busy);
      // It may be gone: take over as soon as its lease allows.
      void leader.claim();
    });
    out.on("close", () => up.destroy());
    req.raw.pipe(up);
    return reply;
  });
}

/** On Fly, one leader among the app's machines; undefined elsewhere, where the only process does everything. */
export function leaderFromEnv(env: NodeJS.ProcessEnv, db: Db, port: number, onLost: () => void): Leader | undefined {
  const { FLY_MACHINE_ID: self, FLY_APP_NAME: app } = env;
  if (!self || !app) return undefined;
  return new Leader(db, { self, address: (machine) => ({ host: `${machine}.vm.${app}.internal`, port }), onLost });
}
