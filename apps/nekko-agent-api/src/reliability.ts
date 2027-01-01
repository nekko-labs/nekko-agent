import type { Db } from "./db.js";

export function connectionFailure(e: { message?: string; code?: unknown }) {
  if (e.code === "53300") return "database-capacity";
  if (["57P03", "57P01", "08006", "08001", "08003"].includes(String(e.code))) return "database-offline";
  if (/due to connection timeout|timeout exceeded when trying to connect/.test(e.message ?? "")) return "database-connect-timeout";
  return undefined;
}

// Share a single bounded probe even when the pool is wedged. Never replay writes.
export function readiness(db: Db) {
  let pending: Promise<boolean> | undefined;
  let expires = 0;
  let result = false;
  return async () => {
    if (Date.now() < expires) return result;
    pending ??= db.query("select 1").then(() => true, () => false).then(ok => {
      pending = undefined;
      result = ok;
      expires = Date.now() + 2000;
      return ok;
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([pending, new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), 3000);
      })]);
    } finally { clearTimeout(timer); }
  };
}

// Best effort: one batch at a time, never block a response on logging.
export function failureJournal(db: Db) {
  const queue: string[] = [];
  let writing = false;
  let purgeAt = 0;
  return {
    record(summary: string, detail: string) {
      if (queue.length < 500) queue.push(JSON.stringify({ time: new Date(), summary, detail }));
    },
    async flush() {
      if (writing) return;
      writing = true;
      try {
        if (queue.length) {
          const batch = queue.slice(0, 100);
          await db.query("insert into api_failures select (item->>'time')::timestamptz, item from unnest($1::jsonb[]) as item", [batch]);
          queue.splice(0, batch.length);
        }
        if (Date.now() >= purgeAt) {
          await db.query("delete from api_failures where occurred_at < now() - interval '14 days'");
          purgeAt = Date.now() + 3600000;
        }
      } catch { console.warn("Failure journal unavailable; retrying next tick"); }
      finally { writing = false; }
    },
  };
}
