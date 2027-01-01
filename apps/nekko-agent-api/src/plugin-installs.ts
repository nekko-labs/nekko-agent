import type { FastifyInstance } from "fastify";
import { clientIp } from "./client-ip.js";
import type { Db } from "./db.js";

/**
 * Install counts for the plugins in Nekko's catalogs (#4931). An app that has
 * usage reports on sends one note after an install from the catalog; what is
 * kept is a total per plugin. Unauthenticated, and nothing about the sender is
 * stored or logged, not even the IP (the rate limit is in memory only).
 */

const HOUR = 60 * 60 * 1000;
const PLUGIN_ID = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CATALOG = "https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/plugins/index.json";
const MAX_CATALOG_BYTES = 16 * 1024 * 1024;

export interface PluginInstallsOptions {
  /** The ids that may be counted; by default the ones Nekko's catalog lists, read at most hourly. */
  catalogIds?: () => Promise<ReadonlySet<string>>;
  rateLimit?: { max: number; windowMs: number };
}

/** The plugin ids in a catalog's text; anything that isn't a plain id is left out. */
export function idsInCatalog(text: string): Set<string> {
  const plugins = (JSON.parse(text) as { plugins?: unknown }).plugins;
  const ids = Array.isArray(plugins) ? plugins.map((p) => (p as { id?: unknown } | null)?.id) : [];
  return new Set(ids.filter((id): id is string => typeof id === "string" && id.length <= 128 && PLUGIN_ID.test(id)));
}

/** Reads Nekko's catalog at most once an hour. When it can't be read, the last list stays in force. */
export function catalogReader(fetcher: typeof fetch = fetch, now: () => number = Date.now): () => Promise<ReadonlySet<string>> {
  let ids: ReadonlySet<string> = new Set();
  let nextRead = 0;
  let reading: Promise<void> | null = null;
  const read = async () => {
    try {
      const res = await fetcher(CATALOG, { signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MAX_CATALOG_BYTES) throw new Error(`catalog answered ${res.status}`);
      ids = idsInCatalog(await res.text());
      nextRead = now() + HOUR;
    } catch {
      nextRead = now() + 60_000;
    }
  };
  return async () => {
    if (now() >= nextRead) await (reading ??= read().finally(() => { reading = null; }));
    return ids;
  };
}

/** Counts one install. False when this install was counted already. */
export async function countInstall(db: Db, pluginId: string, receiptId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query("insert into plugin_install_receipts (receipt_id) values ($1) on conflict do nothing returning receipt_id", [receiptId]);
    if (!rows.length) return false;
    await tx.query("insert into plugin_install_counts (plugin_id, installs) values ($1, 1) on conflict (plugin_id) do update set installs = plugin_install_counts.installs + 1", [pluginId]);
    return true;
  });
}

/** Receipts only stop a retry from counting twice: a week is long enough. */
export async function purgeInstallReceipts(db: Db): Promise<number> {
  const { rows } = await db.query("delete from plugin_install_receipts where created_on < current_date - 7 returning receipt_id");
  return rows.length;
}

export function registerPluginInstalls(app: FastifyInstance, db: Db, opts: PluginInstallsOptions = {}): void {
  const catalogIds = opts.catalogIds ?? catalogReader();
  const { max, windowMs } = opts.rateLimit ?? { max: 60, windowMs: HOUR };
  const hits = new Map<string, { count: number; resetAt: number }>();
  const over = (ip: string): boolean => {
    const now = Date.now();
    const hit = hits.get(ip);
    if (hit && hit.resetAt > now) return ++hit.count > max;
    hits.set(ip, { count: 1, resetAt: now + windowMs });
    if (hits.size > 10_000) for (const [key, h] of hits) if (h.resetAt <= now) hits.delete(key);
    return false;
  };

  // logLevel silent: Fastify's request log would otherwise record the sender's IP.
  app.post("/v1/plugins/installs", { bodyLimit: 1024, logLevel: "silent" }, async (req, reply) => {
    if (over(clientIp(req))) return reply.code(429).send({ error: "rate-limited" });
    const { id, receipt } = (req.body ?? {}) as { id?: unknown; receipt?: unknown };
    if (typeof id !== "string" || id.length > 128 || !PLUGIN_ID.test(id) || typeof receipt !== "string" || !UUID.test(receipt)) {
      return reply.code(400).send({ error: "bad-install" });
    }
    // A plugin the catalog doesn't list is dropped, with the same answer.
    if ((await catalogIds()).has(id)) await countInstall(db, id, receipt);
    return reply.code(202).send({ ok: true });
  });

  let kept: { body: Record<string, number>; until: number } | null = null;
  app.get("/v1/plugins/counts", { logLevel: "silent" }, async (_req, reply) => {
    if (!kept || kept.until <= Date.now()) {
      const listed = await catalogIds();
      const { rows } = await db.query<{ plugin_id: string; installs: string | number }>("select plugin_id, installs from plugin_install_counts");
      kept = { body: Object.fromEntries(rows.filter((r) => listed.has(r.plugin_id)).map((r) => [r.plugin_id, Number(r.installs)])), until: Date.now() + 5 * 60_000 };
    }
    return reply.header("Cache-Control", "public, max-age=3600").send(kept.body);
  });
}
