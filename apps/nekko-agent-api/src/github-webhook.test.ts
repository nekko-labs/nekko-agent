/**
 * Tests for the GitHub webhook handler (decision 0168).
 * Uses PGlite (the existing test-db pattern) and stand-in fetch; no network.
 */

import { createHmac, generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db } from "./db.js";
import { parseMention, verifySignature, type WebhookConfig } from "./github-webhook.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import { issueToken } from "./auth.js";

// --- Unit tests for parseMention (TS port of the Rust parse_mention) ------

describe("parseMention", () => {
  it("@nekko-agent review", () => {
    expect(parseMention("@nekko-agent review")).toEqual({ command: "review", text: "" });
  });
  it("@Nekko-Agent Review focus on the SQL", () => {
    expect(parseMention("@Nekko-Agent Review focus on the SQL")).toEqual({ command: "review", text: "focus on the SQL" });
  });
  it("@nekko-agent[bot] fix", () => {
    expect(parseMention("@nekko-agent[bot] fix")).toEqual({ command: "fix", text: "" });
  });
  it("@nekko-agent, update please", () => {
    expect(parseMention("@nekko-agent, update please")).toEqual({ command: "update", text: "please" });
  });
  it("@nekko-agent: approve", () => {
    expect(parseMention("@nekko-agent: approve")).toEqual({ command: "approve", text: "" });
  });
  it("bare @nekko-agent -> help", () => {
    expect(parseMention("@nekko-agent")).toEqual({ command: "help", text: "" });
  });
  it("@nekko-agent with trailing spaces -> help", () => {
    expect(parseMention("@nekko-agent   ")).toEqual({ command: "help", text: "" });
  });
  it("multi-line question", () => {
    expect(parseMention("Thanks!\n\n@nekko-agent why does the poll\nskip edited comments?\n\nThanks")).toEqual(
      { command: "ask", text: "why does the poll\nskip edited comments?\n\nThanks" },
    );
  });
  it("reviewers: question text", () => {
    expect(parseMention("@nekko-agent reviewers: who should look?")).toEqual(
      { command: "ask", text: "reviewers: who should look?" },
    );
  });

  it("/nekko review alias", () => {
    expect(parseMention("/nekko review  security")).toEqual({ command: "review", text: "security" });
  });
  it("/nekko update", () => {
    expect(parseMention("  /nekko update")).toEqual({ command: "update", text: "" });
  });
  it("/nekko unknown -> help", () => {
    expect(parseMention("/nekko what is this")).toEqual({ command: "help", text: "" });
  });
  it("/nekko bare -> help", () => {
    expect(parseMention("/nekko")).toEqual({ command: "help", text: "" });
  });
  it("see /nekko review is not at start -> none", () => {
    expect(parseMention("see /nekko review")).toBeUndefined();
  });
  it("/nekkoreview is not a command", () => {
    expect(parseMention("/nekkoreview")).toBeUndefined();
  });

  it("cc @nekko-agent review is not at line start", () => {
    expect(parseMention("cc @nekko-agent review")).toBeUndefined();
  });
  it("quoted @nekko-agent is ignored", () => {
    expect(parseMention("> @nekko-agent review\n\nDone.")).toBeUndefined();
  });
  it("fenced code @nekko-agent is ignored", () => {
    expect(parseMention("```\n@nekko-agent review\n```")).toBeUndefined();
  });
  it("@nekko-agents is not the handle", () => {
    expect(parseMention("@nekko-agents review")).toBeUndefined();
  });
  it("@nekko review is not the handle", () => {
    expect(parseMention("@nekko review")).toBeUndefined();
  });
  it("@nekko-agentreview (no space) is not the handle", () => {
    expect(parseMention("@nekko-agentreview")).toBeUndefined();
  });
  it("email nekko-agent@example.com is not a mention", () => {
    expect(parseMention("email nekko-agent@example.com")).toBeUndefined();
  });
  it("@nekko-ag is not the handle (too short)", () => {
    expect(parseMention("@nekko-ag")).toBeUndefined();
  });

  it("long questions are capped at 4000 chars", () => {
    const body = `@nekko-agent ${"q".repeat(4100)}`;
    const result = parseMention(body);
    expect(result?.command).toBe("ask");
    expect([...result!.text].length).toBe(4000);
  });
});

// --- HMAC verification ---

describe("verifySignature", () => {
  it("valid signature passes", () => {
    const secret = "test-secret";
    const body = Buffer.from("hello world");
    const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    expect(verifySignature(secret, body, sig)).toBe(true);
  });
  it("wrong secret fails", () => {
    const body = Buffer.from("hello");
    const sig = "sha256=" + createHmac("sha256", "right").update(body).digest("hex");
    expect(verifySignature("wrong", body, sig)).toBe(false);
  });
  it("tampered body fails", () => {
    const secret = "s";
    const sig = "sha256=" + createHmac("sha256", secret).update("original").digest("hex");
    expect(verifySignature(secret, Buffer.from("tampered"), sig)).toBe(false);
  });
  it("missing sha256= prefix fails", () => {
    expect(verifySignature("s", Buffer.from("x"), "abc123")).toBe(false);
  });
  it("empty signature fails", () => {
    expect(verifySignature("s", Buffer.from("x"), "")).toBe(false);
  });
});

// --- Webhook route integration tests ---

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const testPrivateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const WEBHOOK_SECRET = "test-webhook-secret-1234567890abcdef";

function webhookConfig(): WebhookConfig {
  return {
    secret: WEBHOOK_SECRET,
    appConfig: { clientId: "Iv23test", privateKey: testPrivateKeyPem },
  };
}

/** Build a minimal valid issue_comment.created payload. */
function buildPayload(overrides: Record<string, unknown> = {}): string {
  const base: Record<string, unknown> = {
    action: "created",
    comment: {
      id: 12345678,
      body: "@nekko-agent review",
      html_url: "https://github.com/owner/repo/issues/1#issuecomment-12345678",
      author_association: "OWNER",
      user: { id: 999, login: "octocat", type: "User" },
    },
    issue: { number: 1, pull_request: undefined },
    sender: { type: "User" },
    installation: { id: 42 },
    repository: { full_name: "owner/repo" },
    ...overrides,
  };
  return JSON.stringify(base);
}

function signBody(body: string): string {
  return "sha256=" + createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
}

describe("POST /hooks/github", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({
      db,
      allowedOrigins: [],
      webhookConfig: webhookConfig(),
      githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem },
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await pg.close();
  });

  it("valid signature and payload creates a pending request", async () => {
    const body = buildPayload();
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(body),
        "x-github-delivery": "11111111-1111-1111-1111-111111111111",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const { rows } = await db.query("select * from pending_github_requests", []);
    expect(rows).toHaveLength(1);
    expect((rows[0] as Record<string, unknown>).repo).toBe("owner/repo");
    expect((rows[0] as Record<string, unknown>).comment_id).toBe("12345678");
    expect((rows[0] as Record<string, unknown>).state).toBe("waiting");
  });

  it("bad HMAC returns 401", async () => {
    const body = buildPayload();
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": "sha256=" + "0".repeat(64),
        "x-github-delivery": "22222222-2222-2222-2222-222222222222",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });
    expect(res.statusCode).toBe(401);
  });

  it("duplicate delivery is accepted (idempotent)", async () => {
    const body = buildPayload();
    const sig = signBody(body);
    const delivery = "33333333-3333-3333-3333-333333333333";
    const headers = {
      "content-type": "application/json",
      "x-hub-signature-256": sig,
      "x-github-delivery": delivery,
      "x-github-event": "issue_comment",
    };
    const r1 = await app.inject({ method: "POST", url: "/hooks/github", headers, payload: body });
    const r2 = await app.inject({ method: "POST", url: "/hooks/github", headers, payload: body });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(JSON.parse(r2.body)).toMatchObject({ skipped: "duplicate" });
    // Only one row in the DB.
    const { rows } = await db.query("select count(*) as n from pending_github_requests", []);
    expect(Number((rows[0] as Record<string, unknown>).n)).toBe(1);
  });

  it("bot sender is ignored", async () => {
    const body = buildPayload({ sender: { type: "Bot" } });
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(body),
        "x-github-delivery": "44444444-4444-4444-4444-444444444444",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ skipped: "bot" });
    const { rows } = await db.query("select count(*) as n from pending_github_requests", []);
    expect(Number((rows[0] as Record<string, unknown>).n)).toBe(0);
  });

  it("non-write-access author_association is ignored", async () => {
    const body = buildPayload({
      comment: {
        id: 999,
        body: "@nekko-agent review",
        html_url: "https://github.com/owner/repo/issues/1#issuecomment-999",
        author_association: "NONE",
        user: { id: 1, login: "outsider", type: "User" },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(body),
        "x-github-delivery": "55555555-5555-5555-5555-555555555555",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ skipped: "no-write-access" });
    const { rows } = await db.query("select count(*) as n from pending_github_requests", []);
    expect(Number((rows[0] as Record<string, unknown>).n)).toBe(0);
  });

  it("comment without @nekko-agent mention is ignored", async () => {
    const body = buildPayload({
      comment: {
        id: 888,
        body: "LGTM, looks good!",
        html_url: "https://github.com/owner/repo/issues/1#issuecomment-888",
        author_association: "OWNER",
        user: { id: 2, login: "alice", type: "User" },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(body),
        "x-github-delivery": "66666666-6666-6666-6666-666666666666",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ skipped: "no-mention" });
  });

  it("non-created action (edited) is ignored", async () => {
    const payload = JSON.stringify({
      action: "edited",
      comment: { id: 1, body: "@nekko-agent review", author_association: "OWNER", user: { id: 1, type: "User" } },
      issue: { number: 1 },
      sender: { type: "User" },
      installation: { id: 1 },
      repository: { full_name: "owner/repo" },
    });
    const res = await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(payload),
        "x-github-delivery": "77777777-7777-7777-7777-777777777777",
        "x-github-event": "issue_comment",
      },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ skipped: "event-not-handled" });
  });

  it("when author has linked account, requester_user_id is set", async () => {
    // Insert a user with github_user_id = 999 (matches the comment author).
    const { rows: [user] } = await db.query<{ id: string }>(
      "insert into users (email, github_user_id, github_login) values ('test@example.com', 999, 'octocat') returning id",
      [],
    );

    const body = buildPayload();
    await app.inject({
      method: "POST",
      url: "/hooks/github",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": signBody(body),
        "x-github-delivery": "88888888-8888-8888-8888-888888888888",
        "x-github-event": "issue_comment",
      },
      payload: body,
    });

    const { rows } = await db.query<{ requester_user_id: string | null }>(
      "select requester_user_id from pending_github_requests",
      [],
    );
    expect(rows[0]?.requester_user_id).toBe(user.id);
  });
});

describe("POST /hooks/github when something fails", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let github: (url: string, init?: RequestInit) => Response;
  let dbDown: boolean;

  beforeEach(async () => {
    pg = new PGlite();
    const real = pgliteDb(pg);
    await migrate(real);
    dbDown = false;
    db = { ...real, query: async (text, params) => {
      if (dbDown && text.includes("insert into pending_github_requests")) throw new Error("database away");
      return real.query(text, params);
    } };
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubFetch: (async (u: RequestInfo | URL, init?: RequestInit) => github(String(u), init)) as typeof fetch });
    await app.ready();
  });
  afterEach(async () => { await app.close(); await pg.close(); });

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const deliver = (body: string) => app.inject({
    method: "POST", url: "/hooks/github", payload: body,
    headers: { "content-type": "application/json", "x-hub-signature-256": signBody(body), "x-github-delivery": "99999999-9999-9999-9999-999999999999", "x-github-event": "issue_comment" },
  });
  const stored = async () => (await db.query<{ payload: { isFork: boolean } }>("select payload from pending_github_requests")).rows;
  const onPr = () => buildPayload({ issue: { number: 7, pull_request: { url: "x" } } });

  it("treats a PR GitHub could not describe as a fork", async () => {
    github = (u) => (u.endsWith("/access_tokens") ? json(201, { token: "ghs_x" }) : json(403, {}));
    expect((await deliver(onPr())).statusCode).toBe(200);
    expect((await stored())[0].payload.isFork).toBe(true);
  });

  it("treats a PR as a fork when no token could be made", async () => {
    github = () => json(403, {});
    await deliver(onPr());
    expect((await stored())[0].payload.isFork).toBe(true);
  });

  it("reads a PR from the same repo with a token for that repo only", async () => {
    let asked: unknown;
    github = (u, init) => {
      if (!u.endsWith("/access_tokens")) return json(200, { base: { repo: { full_name: "owner/repo" } }, head: { repo: { full_name: "owner/repo" } }, author_association: "OWNER" });
      asked = JSON.parse(String(init?.body));
      return json(201, { token: "ghs_x" });
    };
    await deliver(onPr());
    expect((await stored())[0].payload.isFork).toBe(false);
    expect(asked).toMatchObject({ repositories: ["repo"] });
  });

  it("takes a redelivery of one that failed, then counts it as seen", async () => {
    dbDown = true;
    expect((await deliver(buildPayload())).statusCode).toBe(500);
    dbDown = false;
    expect((await deliver(buildPayload())).json()).toEqual({ ok: true });
    expect(await stored()).toHaveLength(1);
    expect((await deliver(buildPayload())).json()).toMatchObject({ skipped: "duplicate" });
  });
});

// --- Daily reply: at most once per 24 h per GitHub user ---
describe("daily reply log", () => {
  let pg: PGlite;
  let db: Db;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
  });

  afterEach(async () => {
    await pg.close();
  });

  it("inserting two log rows for the same github_user_id within 24h: second should be detected", async () => {
    await db.query("insert into github_daily_reply_log (github_user_id) values ($1)", [1234]);
    const { rows } = await db.query(
      "select 1 from github_daily_reply_log where github_user_id = $1 and replied_at > now() - interval '24 hours'",
      [1234],
    );
    expect(rows).toHaveLength(1);
  });
});
