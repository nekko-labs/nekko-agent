import { randomUUID } from "node:crypto";
import type { WebSocket } from "@fastify/websocket";

/** The account's Mac has no bridge socket open. */
export class OfflineError extends Error {}
/** The Mac did not answer a call in time. */
export class CallTimeoutError extends Error {}

interface Pending {
  resolve: (r: { status: number; body: string }) => void;
  reject: (e: Error) => void;
}
interface Conn {
  socket: WebSocket;
  machine: string;
  pending: Map<string, Pending>;
}

/**
 * One bridge socket per account, from the Mac's Hypergate. Kept in this
 * process only: the API is one machine.
 * Frame bodies are passed through and never logged.
 */
export class BridgeHub {
  private readonly conns = new Map<string, Conn>();
  private readonly timeoutMs: number;
  /** Set by the module: revoke the app's grant and tokens when the Mac asks. */
  onRevoke?: (userId: string, appKey: string) => Promise<void>;

  constructor(opts: { timeoutMs?: number } = {}) {
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  /** Make this the account's socket; an older one is closed with 4409 so it stops reconnecting. */
  attach(userId: string, socket: WebSocket, machine: string): void {
    this.conns.get(userId)?.socket.close(4409, "replaced");
    const conn: Conn = { socket, machine, pending: new Map() };
    this.conns.set(userId, conn);
    socket.on("message", (data: Buffer) => this.frame(userId, conn, data));
    socket.on("close", () => {
      if (this.conns.get(userId) === conn) this.conns.delete(userId);
      for (const p of conn.pending.values()) p.reject(new OfflineError());
      conn.pending.clear();
    });
  }

  online(userId: string): { machine: string } | null {
    const conn = this.conns.get(userId);
    return conn ? { machine: conn.machine } : null;
  }

  call(userId: string, app: { key: string; name: string }, protocol: string | null, body: string): Promise<{ status: number; body: string }> {
    const conn = this.conns.get(userId);
    if (!conn) return Promise.reject(new OfflineError());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new CallTimeoutError());
      }, this.timeoutMs);
      const done = () => { clearTimeout(timer); conn.pending.delete(id); };
      conn.pending.set(id, { resolve: (r) => { done(); resolve(r); }, reject: (e) => { done(); reject(e); } });
      conn.socket.send(JSON.stringify({ t: "call", id, app: { key: app.key, name: app.name }, protocol, body }));
    });
  }

  /** Tell the Mac an app was revoked in the cloud. Nothing to do when it is offline. */
  revoked(userId: string, appKey: string): void {
    this.conns.get(userId)?.socket.send(JSON.stringify({ t: "revoked", app: { key: appKey } }));
  }

  private frame(userId: string, conn: Conn, data: Buffer): void {
    let f: { t?: unknown; id?: unknown; status?: unknown; body?: unknown; app?: { key?: unknown } } | null;
    try {
      f = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (f?.t === "result" && typeof f.id === "string" && typeof f.status === "number" && typeof f.body === "string") {
      conn.pending.get(f.id)?.resolve({ status: f.status, body: f.body });
    } else if (f?.t === "revoke" && typeof f.app?.key === "string" && this.onRevoke) {
      // Only the error's name: a pg message can quote values.
      this.onRevoke(userId, f.app.key).catch((e: Error) => console.error(`bridge revoke failed: ${e.name}`));
    }
  }
}
