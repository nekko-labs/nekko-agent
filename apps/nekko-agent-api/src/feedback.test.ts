import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db.js";
import { MAX_FEEDBACK_CHARS, parseFeedback } from "./feedback.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

let db: Db;

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

function send(app: ReturnType<typeof buildServer>, payload: unknown) {
  return app.inject({ method: "POST", url: "/v1/feedback", payload: payload as object });
}

const APP = { app: "ios", version: "1.4.0", os: "iOS", osVersion: "18.1", arch: "arm64" };

describe("parseFeedback", () => {
  it("trims the note and needs one", () => {
    expect(parseFeedback({ message: "  the cat is slow  " })).toEqual({ ok: true, value: { message: "the cat is slow", appInfo: null } });
    expect(parseFeedback({ message: "   " }).ok).toBe(false);
    expect(parseFeedback({ message: "hi", source: "next_up", feature: "todos" })).toEqual({ ok: true, value: { message: "hi", appInfo: null, source: "next_up", feature: "todos" } });
    expect(parseFeedback({ message: "hi", source: "DROP TABLE", feature: 7 })).toEqual({ ok: true, value: { message: "hi", appInfo: null } });
    expect(parseFeedback({ message: "hi", details: { kind: "good", rating: "down", reasons: ["easy", "My secret", 3], note: "x" } })).toEqual({
      ok: true, value: { message: "hi", appInfo: null, details: { kind: "good", rating: "down", reasons: ["easy"] } },
    });
    const many = parseFeedback({ message: "hi", details: { reasons: Array.from({ length: 20 }, (_, i) => `r${i}`) } });
    expect(many.ok && many.value.details?.reasons).toHaveLength(10);
    expect(parseFeedback({}).ok).toBe(false);
    expect(parseFeedback({ message: 42 }).ok).toBe(false);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(parseFeedback({ message: "🐈".repeat(MAX_FEEDBACK_CHARS) }).ok).toBe(true);
    expect(parseFeedback({ message: "a".repeat(MAX_FEEDBACK_CHARS + 1) }).ok).toBe(false);
  });

  it("keeps only the known app info fields", () => {
    const parsed = parseFeedback({ message: "hi", app: { ...APP, deviceName: "Ada's iPhone", locale: "ja-JP" } });
    expect(parsed).toEqual({ ok: true, value: { message: "hi", appInfo: APP } });
    expect(parseFeedback({ message: "hi", app: { app: "web", version: "1.0.0", os: "Linux" } })).toEqual({
      ok: true,
      value: { message: "hi", appInfo: { app: "web", version: "1.0.0", os: "Linux" } },
    });
  });

  it("keeps a well-formed support code and drops any other", () => {
    expect(parseFeedback({ message: "hi", app: { ...APP, supportCode: "7F3A9-0C21B" } })).toEqual({
      ok: true,
      value: { message: "hi", appInfo: { ...APP, supportCode: "7F3A9-0C21B" } },
    });
    for (const supportCode of ["7f3a9-0c21b", "7F3A90C21B", "bob@example.com", 42]) {
      expect(parseFeedback({ message: "hi", app: { ...APP, supportCode } }), String(supportCode)).toEqual({ ok: true, value: { message: "hi", appInfo: APP } });
    }
  });

  it("rejects app info it can't vouch for", () => {
    for (const app of [
      { ...APP, app: "watch" },
      { ...APP, version: "" },
      { ...APP, os: undefined },
      { ...APP, osVersion: "18.1\nfoo" },
      { ...APP, arch: "x".repeat(17) },
      { ...APP, version: "<script>" },
      [APP],
      "ios",
    ]) expect(parseFeedback({ message: "hi", app }).ok, JSON.stringify(app)).toBe(false);
  });
});

describe("POST /v1/feedback", () => {
  it("stores the note and nothing about the sender", async () => {
    const app = buildServer({ db, allowedOrigins: [] });
    const res = await send(app, { message: "Love it", app: APP });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    await send(app, { message: "No info" });
    const { rows } = await db.query<Record<string, unknown>>("select * from feedback order by message", []);
    const columns = ["app_info", "details", "feature", "id", "message", "received_on", "source"];
    expect(rows.map((r) => Object.keys(r).sort())).toEqual([columns, columns]);
    expect(rows.map((r) => [r.message, r.app_info, r.source, r.feature, r.details])).toEqual([["Love it", APP, null, null, null], ["No info", null, null, null, null]]);
  });

  it("files a note under the feature and place it came from", async () => {
    const app = buildServer({ db, allowedOrigins: [] });
    const details = { rating: "up", reasons: ["easy", "looks"] };
    expect((await send(app, { message: "Good: To-dos", source: "next_up", feature: "todos", details })).statusCode).toBe(202);
    expect((await send(app, { message: "Odd origin", source: "Next Up!", feature: "x".repeat(41), details: { rating: "meh", reasons: ["Ada"] } })).statusCode).toBe(202);
    const { rows } = await db.query<Record<string, unknown>>("select message, source, feature, details from feedback order by message", []);
    expect(rows).toEqual([
      { message: "Good: To-dos", source: "next_up", feature: "todos", details },
      { message: "Odd origin", source: null, feature: null, details: null },
    ]);
  });

  it("answers 400 for a bad note", async () => {
    const res = await send(buildServer({ db, allowedOrigins: [] }), { message: "" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "bad-feedback" });
  });

  it("rate-limits per IP", async () => {
    const app = buildServer({ db, allowedOrigins: [], feedbackRateLimit: { max: 2, windowMs: 60_000 } });
    expect((await send(app, { message: "1" })).statusCode).toBe(202);
    expect((await send(app, { message: "2" })).statusCode).toBe(202);
    const res = await send(app, { message: "3" });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: "rate-limited" });
  });
});
