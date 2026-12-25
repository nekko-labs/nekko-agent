import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";

declare module "fastify" {
  interface FastifyInstance {
    /** True when Fly's proxy is in front, so its own client address header can be trusted. */
    behindFly?: true;
  }
}

/** The /64 an IPv6 address is in: one subscriber usually holds a whole /64, so it counts as one client. */
function network64(ip: string): string {
  const [head, tail] = ip.toLowerCase().split("%")[0].split("::");
  const left = head ? head.split(":") : [];
  // An embedded IPv4 ending fills two groups.
  const right = tail ? tail.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

/**
 * Who a rate limit counts: the client's address, IPv6 by its /64. On Fly it is
 * `Fly-Client-IP`, which Fly's proxy sets itself and overwrites when a client
 * sends one; the last `X-Forwarded-For` entry can be the app's own address,
 * which would put everyone in one bucket. Kept in memory only, never logged.
 */
export function clientIp(req: FastifyRequest): string {
  const fly = req.server.behindFly ? req.headers["fly-client-ip"] : undefined;
  const ip = typeof fly === "string" && isIP(fly.trim()) ? fly.trim() : req.ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  return isIP(ip) === 6 ? network64(ip) : ip;
}
