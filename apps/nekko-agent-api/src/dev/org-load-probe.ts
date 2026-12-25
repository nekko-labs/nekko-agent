import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { issueToken } from "../auth.js";
import { migrate } from "../migrate.js";
import { buildServer } from "../server.js";
import { pgliteDb } from "../test-db.js";

/**
 * A load probe for one large organization (#5857): the real server on a real port over in-memory
 * Postgres (PGlite), nothing leaves the machine.
 *
 *   npm run probe:orgs                 # 5,000 members with one computer each
 *   npm run probe:orgs -- 1000         # another size
 *
 * It sends every computer's heartbeat at the pace the apps keep (one per 30 seconds), and reads the
 * whole Computers list the way the engine does, page after page, while those run. Exit 1 when a
 * request is refused, a computer is missing from the list, or a beat takes a second.
 *
 * PGlite runs in this process, one statement at a time: no network round trip, and no second CPU for
 * the database either. The numbers compare changes; they do not size production.
 */
const n = Number(process.argv[2] ?? 5000);
const BEAT_MS = 30_000;
const vectors = JSON.parse(readFileSync(new URL("../../../../crates/nekko-sync/tests/golden/sync-crypto.json", import.meta.url), "utf8"));
const db = pgliteDb(new PGlite());
await migrate(db, undefined, { lock: false });
const app = buildServer({ db, allowedOrigins: [], orgsEnabled: true, orgLimits: { members: n + 1, computers: n + 1 } });
await app.listen({ host: "127.0.0.1", port: 0 });
const port = (app.server.address() as net.AddressInfo).port;
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

function request(method: string, path: string, token: string, body?: object): Promise<{ status: number; json: any; bytes: number; ms: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const payload = body && JSON.stringify(body);
    const req = http.request({ agent, host: "127.0.0.1", port, method, path, headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const b = Buffer.concat(parts); resolve({ status: res.statusCode ?? 0, json: b.length ? JSON.parse(b.toString()) : null, bytes: b.length, ms: performance.now() - t0 }); });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

// One real account that owns the organization, then `n` members written straight into the tables.
const { rows: [owner] } = await db.query<{ id: string }>("insert into users (email, plan, email_verified) values ('owner@example.com', 'pro', true) returning id");
const ownerToken = await issueToken(db, owner.id);
const device = await request("POST", "/v1/sync/devices", ownerToken, { publicKey: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url"), label: "owner" });
const proof = vectors.epochProofs.find((p: { keyId: number }) => p.keyId === 1).proof;
const ring = await request("PUT", "/v1/sync/keyrings/1", ownerToken, { recoveryWrap: vectors.recovery.blob, proof, wraps: [{ deviceId: device.json.deviceId, wrap: vectors.wrap.blob }] });
if (device.status >= 300 || ring.status >= 300) throw new Error(`setting up the owner answered ${device.status} and ${ring.status}: ${JSON.stringify(ring.json)}`);
const org = await request("POST", "/v1/orgs", ownerToken, { name: "Load" });
if (org.status !== 201) throw new Error(`creating the organization answered ${org.status}`);
const orgId: string = org.json.id;
const key = await request("PUT", `/v1/orgs/${orgId}/key`, ownerToken, { keyId: 1, proof });
if (key.status !== 200) throw new Error(`the organization's key answered ${key.status}: ${JSON.stringify(key.json)}`);
const tokens = Array.from({ length: n }, () => `nk_${randomBytes(32).toString("base64url")}`);
await db.query(
  `with s as (select t.hash, t.n, gen_random_uuid() as user_id, gen_random_uuid() as device_id, gen_random_uuid() as token_id from unnest($2::bytea[]) with ordinality t(hash, n)),
        u as (insert into users (id, email, plan, email_verified) select user_id, 'member' || n || '@example.com', 'pro', true from s returning id),
        m as (insert into org_members (org_id, user_id, role) select $1, s.user_id, 'member' from s join u on u.id = s.user_id returning user_id),
        k as (insert into sync_keyrings (user_id, key_id, recovery_wrap, proof_hash) select m.user_id, 1, r.recovery_wrap, r.proof_hash from m, (select recovery_wrap, proof_hash from sync_keyrings limit 1) r returning user_id),
        d as (insert into sync_devices (id, user_id, public_key, label) select s.device_id, s.user_id, decode('04' || md5(s.n::text) || md5('b' || s.n) || md5('c' || s.n) || md5('d' || s.n), 'hex'), 'computer' from s join k on k.user_id = s.user_id returning id),
        t as (insert into api_tokens (id, user_id, token_hash, device_id, sync_proven_key_id) select s.token_id, s.user_id, s.hash, s.device_id, 1 from s join d on d.id = s.device_id returning id),
        w as (insert into sync_key_wraps (user_id, device_id, key_id, wrap) select s.user_id, s.device_id, 1, r.wrap from s join t on t.id = s.token_id, (select wrap from sync_key_wraps limit 1) r returning device_id)
   insert into org_fleet_computers (org_id, device_id, user_id, token_id, org_key_id, revision, descriptor, seen_at)
     select $1, s.device_id, s.user_id, s.token_id, 1, 1, $3, now() - interval '1 day' from s join w on w.device_id = s.device_id`,
  [orgId, tokens.map((t) => createHash("sha256").update(t).digest()), randomBytes(1200)],
);
const { rows: [seeded] } = await db.query<{ n: number }>("select count(*)::int as n from org_fleet_computers");
if (seeded.n !== n) throw new Error(`seeded ${seeded.n} computers, not ${n}`);
await db.query("analyze");
console.log(`${n} members, one computer each`);

const failures: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const at = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))];

async function readFleet() {
  const t0 = performance.now();
  let computers = 0, online = 0, bytes = 0, after = "", worst = 0;
  do {
    const r = await request("GET", `/v1/orgs/${orgId}/fleet?limit=1000${after && `&after=${after}`}`, ownerToken);
    if (r.status !== 200) throw new Error(`the list answered ${r.status}`);
    computers += r.json.computers.length; bytes += r.bytes; worst = Math.max(worst, r.ms);
    online += r.json.computers.filter((c: { online: boolean }) => c.online).length;
    after = r.json.next ?? "";
  } while (after);
  return { ms: performance.now() - t0, computers, online, bytes, worst };
}

/** One round of heartbeats spread over the beat, with a list read every 5 seconds. */
async function round(name: string) {
  const times: number[] = [], statuses = new Map<number, number>(), pending: Promise<void>[] = [], reads: Awaited<ReturnType<typeof readFleet>>[] = [];
  const start = performance.now(), cpu = process.cpuUsage();
  const reader = (async () => { for (let i = 1; i <= 5; i++) { await new Promise((r) => setTimeout(r, Math.max(0, start + i * 5000 - performance.now()))); reads.push(await readFleet()); } })();
  for (let sent = 0; sent < n;) {
    const due = Math.min(n, Math.ceil(((performance.now() - start) / BEAT_MS) * n));
    for (; sent < due; sent++) pending.push(request("POST", `/v1/orgs/${orgId}/fleet/self/heartbeat`, tokens[sent]).then((r) => { times.push(r.ms); statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1); }));
    await new Promise((r) => setTimeout(r, 10));
  }
  await Promise.all([...pending, reader]);
  const used = process.cpuUsage(cpu), wall = performance.now() - start;
  console.log(`${name}: beats median ${at(times, 0.5).toFixed(1)} ms, p99 ${at(times, 0.99).toFixed(1)}, worst ${Math.max(...times).toFixed(1)}; whole list median ${at(reads.map((r) => r.ms), 0.5).toFixed(0)} ms, worst page ${Math.max(...reads.map((r) => r.worst)).toFixed(0)} ms, ${(reads[0].bytes / 1024 / 1024).toFixed(2)} MB; one CPU ${(((used.user + used.system) / 1000 / wall) * 100).toFixed(0)}% busy (probe and database included)`);
  check([...statuses.keys()].every((s) => s < 300), `${name}: every heartbeat was taken (${JSON.stringify(Object.fromEntries(statuses))})`);
  check(at(times, 0.99) < 1000, `${name}: 99 of 100 heartbeats answered within a second`);
}

await round("first round (computers come online)");
await round("steady round");
const last = await readFleet();
check(last.computers === n && last.online === n, `the list has every computer, all online (${last.online} of ${last.computers}, ${last.ms.toFixed(0)} ms)`);
console.log(`memory ${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB (database included)`);
agent.destroy();
await app.close();
await db.close();
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
