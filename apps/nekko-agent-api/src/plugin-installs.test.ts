import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { catalogReader, idsInCatalog, purgeInstallReceipts } from "./plugin-installs.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

let db: Db;
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

const receipt = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const server = (rateLimit?: { max: number; windowMs: number }) =>
  buildServer({ db, pluginInstalls: { catalogIds: async () => new Set(["nekko.notes", "nekko.ide"]), rateLimit } } as never);
const install = (app: ReturnType<typeof server>, id: unknown, r: unknown) => app.inject({ method: "POST", url: "/v1/plugins/installs", payload: { id, receipt: r } });
const counts = async (app: ReturnType<typeof server>) => (await app.inject({ method: "GET", url: "/v1/plugins/counts" })).json();

describe("plugin install counts (#4931)", () => {
  it("counts each install once, however often it is sent", async () => {
    const app = server();
    for (const n of [1, 1, 2]) expect((await install(app, "nekko.notes", receipt(n))).statusCode).toBe(202);
    expect(await counts(app)).toEqual({ "nekko.notes": 2 });
  });

  it("drops a plugin the catalog doesn't list, and refuses what isn't an install", async () => {
    const app = server();
    expect((await install(app, "com.example.other", receipt(1))).statusCode).toBe(202);
    for (const [id, r] of [["Not an id", receipt(2)], ["nekko.notes", "me"], ["nekko.notes", undefined], [7, receipt(3)]]) expect((await install(app, id, r)).statusCode).toBe(400);
    expect(await counts(app)).toEqual({});
    expect((await db.query("select * from plugin_install_counts")).rows).toEqual([]);
  });

  it("limits how many one address sends", async () => {
    const app = server({ max: 2, windowMs: 60_000 });
    const codes = [];
    for (const n of [1, 2, 3]) codes.push((await install(app, "nekko.notes", receipt(n))).statusCode);
    expect(codes).toEqual([202, 202, 429]);
  });

  it("keeps nothing about who installed it, and forgets receipts after a week", async () => {
    await install(server(), "nekko.notes", receipt(1));
    const columns = await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name like 'plugin_install%' order by column_name");
    expect(columns.rows.map((r) => r.column_name)).toEqual(["created_on", "installs", "plugin_id", "receipt_id"]);
    expect(await purgeInstallReceipts(db)).toBe(0);
    await db.query("update plugin_install_receipts set created_on = current_date - 8");
    expect(await purgeInstallReceipts(db)).toBe(1);
  });

  it("reads the catalog's ids at most hourly, and keeps the last ones when it can't", async () => {
    expect([...idsInCatalog(JSON.stringify({ plugins: [{ id: "nekko.a" }, { id: "Bad Id" }, null, {}] }))]).toEqual(["nekko.a"]);
    let time = 0;
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ plugins: [{ id: "nekko.a" }] })));
    const read = catalogReader(fetcher as never, () => time);
    await read();
    time = 30 * 60_000;
    await read();
    expect(fetcher).toHaveBeenCalledTimes(1);
    time = 61 * 60_000;
    fetcher.mockRejectedValueOnce(new Error("offline"));
    expect([...(await read())]).toEqual(["nekko.a"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
