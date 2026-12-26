import Fastify from "fastify";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { clientIp } from "./client-ip.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

const FLY_APP_IP = "66.241.124.10";

describe("clientIp", () => {
  const seen = async (behindFly: boolean, headers: Record<string, string>, remoteAddress = "10.0.0.1") => {
    const app = Fastify();
    if (behindFly) app.decorate("behindFly", true as const);
    app.get("/", async (req) => clientIp(req));
    const res = await app.inject({ method: "GET", url: "/", headers, remoteAddress });
    await app.close();
    return res.body;
  };

  it("reads Fly's own header on Fly only, and falls back to the socket when it is missing or not an address", async () => {
    expect(await seen(true, { "fly-client-ip": "203.0.113.7" })).toBe("203.0.113.7");
    expect(await seen(false, { "fly-client-ip": "203.0.113.7" })).toBe("10.0.0.1");
    expect(await seen(true, {})).toBe("10.0.0.1");
    for (const bad of ["", "nonsense", "203.0.113.7, 198.51.100.1"]) expect(await seen(true, { "fly-client-ip": bad })).toBe("10.0.0.1");
  });

  it("counts an IPv6 /64 as one client, however the address is written", async () => {
    const ip = (a: string) => seen(true, { "fly-client-ip": a });
    expect(await ip("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(await ip("2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2::/64");
    expect(await ip("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(await ip("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(await ip("::1")).toBe("0:0:0:0::/64");
    expect(await ip("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });
});

describe("rate limits behind Fly", () => {
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  afterEach(async () => { await app.close(); await db.close(); });

  it("give each client its own budget, whatever X-Forwarded-For says", async () => {
    db = pgliteDb(new PGlite());
    await migrate(db, undefined, { lock: false });
    app = buildServer({
      db, allowedOrigins: [], behindFly: true,
      rateLimit: { max: 1, windowMs: 60_000 }, authRateLimit: { max: 1, windowMs: 60_000 }, donationRateLimit: { max: 1, windowMs: 60_000 },
    });
    for (const url of ["/v1/signups", "/v1/auth/session", "/v1/donations"]) {
      const from = async (ip: string, forwarded = ip) => (await app.inject({
        method: "POST", url, payload: {}, headers: { "fly-client-ip": ip, "x-forwarded-for": `${forwarded}, ${FLY_APP_IP}` },
      })).statusCode;
      expect(await from("198.51.100.1"), url).not.toBe(429);
      expect(await from("198.51.100.1", "192.0.2.99"), url).toBe(429);
      expect(await from("203.0.113.77"), url).not.toBe(429);
    }
  });
});
