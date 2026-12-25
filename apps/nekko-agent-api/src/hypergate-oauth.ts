import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply } from "fastify";
import { AccountConflict, type SignInConfig, userForIdentity } from "./account.js";
import { signInAllowed } from "./auth.js";
import { clientIp } from "./client-ip.js";
import { escape } from "./confirmations.js";
import type { Db } from "./db.js";
import type { Features } from "./features.js";
import type { BridgeHub } from "./hypergate-bridge-hub.js";
import { hypergateAllowed } from "./hypergate.js";
import { InvalidSession, type SupabaseIdentity } from "./supabase.js";

const ACCESS_TOKEN = /^hga_[A-Za-z0-9_-]{43}$/;
const IOS_APP_KEY = "nekko-agent-ios";
/** How long a signed page blob (`req`, `consent`) lasts. */
const BLOB_MS = 10 * 60_000;
const EXPIRED = "This sign-in expired. Start again from the app.";
const PER_IP = { rateLimit: { max: 30, timeWindow: 60_000 } };

const sha256 = (s: string) => createHash("sha256").update(s).digest();
/** 43 base64url characters. */
const random = () => randomBytes(32).toString("base64url");

/** The account and app behind a live OAuth access token, or null. Only the token's SHA-256 is stored. */
export async function accessCaller(db: Db, token: string): Promise<{ userId: string; grantId: string; app: { key: string; name: string } } | null> {
  if (!ACCESS_TOKEN.test(token)) return null;
  const { rows } = await db.query<{ user_id: string; id: string; app_key: string; app_name: string }>(
    `select g.user_id, g.id, g.app_key, g.app_name
       from hypergate_oauth_tokens t join hypergate_oauth_grants g on g.id = t.grant_id
      where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now() and g.revoked_at is null`,
    [sha256(token)],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, grantId: row.id, app: { key: row.app_key, name: row.app_name } } : null;
}

/** The app a client's redirect URIs belong to: their one shared origin (https, or http on localhost), else null. */
export function appKeyFor(redirectUris: string[]): string | null {
  const origins = new Set<string>();
  for (const uri of redirectUris) {
    let u: URL;
    try {
      u = new URL(uri);
    } catch {
      return null;
    }
    const local = u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
    if ((u.protocol !== "https:" && !local) || u.hash) return null;
    origins.add(u.origin);
  }
  return origins.size === 1 ? [...origins][0] : null;
}

/**
 * Disconnects an app from the account: its grant is revoked and its tokens deleted (the iPhone app has
 * no grant, so its hypergate-mcp tokens are revoked). Pass the hub when the revoke started in the cloud,
 * so the Mac hears of it.
 */
export async function revokeApp(db: Db, userId: string, appKey: string, hub?: BridgeHub): Promise<void> {
  if (appKey === IOS_APP_KEY) {
    await db.query("update api_tokens set revoked_at = now() where user_id = $1 and purpose = 'hypergate-mcp' and revoked_at is null", [userId]);
  } else {
    await db.query(
      `with g as (update hypergate_oauth_grants set revoked_at = now() where user_id = $1 and app_key = $2 and revoked_at is null returning id)
       delete from hypergate_oauth_tokens where grant_id in (select id from g)`,
      [userId, appKey],
    );
  }
  hub?.revoked(userId, appKey);
}

interface Client {
  client_id: string;
  client_secret_hash: Uint8Array | null;
  client_name: string;
  redirect_uris: string[];
  app_key: string;
}
interface AuthRequest {
  k: "req" | "consent";
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state?: string;
  userId?: string;
  exp: number;
}

/** A form body (the server parses it to a string) or a JSON one, as string fields. */
const fieldsOf = (body: unknown): Record<string, string> => {
  if (typeof body === "string") return Object.fromEntries(new URLSearchParams(body));
  if (!body || typeof body !== "object") return {};
  return Object.fromEntries(Object.entries(body).filter((e): e is [string, string] => typeof e[1] === "string"));
};
// Format characters (zero-width, bidi overrides) go: the name is shown on the consent page.
const cleanName = (v: unknown) => (typeof v === "string" ? v.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ").slice(0, 60).trim() : "");

const STYLE = `:root{--ink:#000;--muted:#52525e;--bg:#fbf6f8;--accent:#5a2352}
@media (prefers-color-scheme:dark){:root{--ink:#fff;--muted:#a3a1b0;--bg:#0c0c11;--accent:#c99bb3}}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,'Segoe UI',sans-serif;display:grid;place-items:center;min-height:100vh}
main{max-width:460px;padding:32px 20px;text-align:center}h1{font-size:24px;margin:20px 0 12px}p{color:var(--muted);line-height:1.5}
input{font:inherit;padding:10px 12px;border-radius:10px;border:1px solid var(--muted);background:transparent;color:inherit;width:100%;box-sizing:border-box;margin:8px 0}
button{margin:12px 6px 4px;font:inherit;font-weight:600;color:#fff;background:var(--accent);border:0;border-radius:999px;padding:12px 22px;cursor:pointer}
button.quiet{background:transparent;color:var(--accent)}button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:3px}`;

const hiddenInput = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
const alert = (error?: string) => (error ? `<p role="alert">${escape(error)}</p>` : "");
const emailForm = (req: string, error?: string) =>
  `${alert(error)}<p>Sign in with your Nekko account to connect this app to your Mac.</p><form method="post" action="/oauth/authorize/email">${hiddenInput("req", req)}<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label><button type="submit">Send code</button></form>`;
const codeForm = (req: string, email: string, error?: string) =>
  `${alert(error)}<p>We sent a code to ${escape(email)}.</p><form method="post" action="/oauth/authorize/code">${hiddenInput("req", req)}${hiddenInput("email", email)}<label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required autofocus></label><button type="submit">Continue</button></form>`;

/** Every page: no scripts, nothing framed, forms only to here and (for the redirect after consent) the app's origin. */
function render(reply: FastifyReply, status: number, title: string, body: string, appOrigin?: string) {
  return reply.code(status).type("text/html; charset=utf-8").header("cache-control", "no-store").header("referrer-policy", "no-referrer")
    .header("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'${appOrigin ? ` ${appOrigin}` : ""}; frame-ancestors 'none'`)
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · Hypergate</title><style>${STYLE}</style></head>
<body><main><img src="/favicon.svg" alt="" width="48" height="48"><h1>${escape(title)}</h1>${body}</main></body></html>`);
}

/** Back to the app's (registered) redirect URI with these parameters. */
function back(reply: FastifyReply, redirectUri: string, params: Record<string, string | undefined>) {
  const to = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) to.searchParams.set(k, v);
  return reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").redirect(to.toString(), 302);
}

/** The OAuth server on the Hypergate host: metadata (RFC 9728, 8414), registration (RFC 7591), and the code flow with PKCE. */
export async function registerHypergateOAuth(
  app: FastifyInstance,
  db: Db,
  features: Features,
  opts: { host: string; baseUrl: string; oauthSecret: string },
  hub: BridgeHub,
  signIn: SignInConfig | undefined,
): Promise<void> {
  const constraints = { host: opts.host };
  const base = opts.baseUrl;
  await app.register(rateLimit, { global: false, keyGenerator: clientIp });

  const mac = (p: string) => createHmac("sha256", opts.oauthSecret).update(p).digest();
  const sign = (o: Omit<AuthRequest, "exp">) => {
    const p = Buffer.from(JSON.stringify({ ...o, exp: Date.now() + BLOB_MS })).toString("base64url");
    return `${p}.${mac(p).toString("base64url")}`;
  };
  const open = (blob: string | undefined, k: AuthRequest["k"]): AuthRequest | null => {
    const parts = (blob ?? "").split(".");
    if (parts.length !== 2) return null;
    const given = Buffer.from(parts[1], "base64url");
    const want = mac(parts[0]);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
    try {
      const o = JSON.parse(Buffer.from(parts[0], "base64url").toString()) as AuthRequest;
      return o.k === k && o.exp > Date.now() ? o : null;
    } catch {
      return null;
    }
  };
  const expired = (reply: FastifyReply) => render(reply, 400, "Start again", `<p>${escape(EXPIRED)}</p>`);
  const unavailable = (reply: FastifyReply, origin: string) => render(reply, 503, "Sign-in is unavailable", "<p>Try again in a minute.</p>", origin);

  const client = async (id: unknown): Promise<Client | null> => {
    if (typeof id !== "string" || id.length > 100) return null;
    const { rows } = await db.query<Client>("select client_id, client_secret_hash, client_name, redirect_uris, app_key from hypergate_oauth_clients where client_id = $1", [id]);
    return rows[0] ?? null;
  };
  /** Supabase Auth's email-code endpoints; null when it can't be reached. Bodies are never logged. */
  const gotrue = async (cfg: SignInConfig, path: "otp" | "verify", body: object) => {
    try {
      const res = await fetch(`${cfg.supabaseUrl.replace(/\/+$/, "")}/auth/v1/${path}`, {
        method: "POST",
        headers: { apikey: cfg.supabaseAnonKey, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return { ok: res.ok, json: (await res.json().catch(() => null)) as { access_token?: unknown } | null };
    } catch {
      return null;
    }
  };

  const resource = { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], resource_name: "Hypergate" };
  for (const url of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) app.get(url, { constraints }, async () => resource);
  app.get("/.well-known/oauth-authorization-server", { constraints }, async () => ({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: ["mcp"],
  }));

  app.post("/oauth/register", { constraints, config: PER_IP }, async (req, reply) => {
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const uris = b.redirect_uris;
    const appKey = Array.isArray(uris) && uris.length >= 1 && uris.length <= 5 && uris.every((u) => typeof u === "string" && u.length <= 2000) ? appKeyFor(uris) : null;
    if (!appKey) return reply.code(400).send({ error: "invalid_redirect_uri" });
    const method = b.token_endpoint_auth_method ?? "none";
    if (method !== "none" && method !== "client_secret_post") return reply.code(400).send({ error: "invalid_client_metadata" });
    const name = cleanName(b.client_name) || new URL(appKey).host;
    const clientId = randomBytes(16).toString("base64url");
    const secret = method === "client_secret_post" ? random() : null;
    await db.query("insert into hypergate_oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, app_key) values ($1, $2, $3, $4, $5)",
      [clientId, secret && sha256(secret), name, uris, appKey]);
    return reply.code(201).header("cache-control", "no-store").send({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    });
  });

  // 1. Check the request, then ask for the email. No error here redirects.
  app.get("/oauth/authorize", { constraints, config: PER_IP }, async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const c = await client(q.client_id);
    const redirectUri = typeof q.redirect_uri === "string" ? q.redirect_uri : "";
    if (!c || !c.redirect_uris.includes(redirectUri)) {
      return render(reply, 400, "This app can't connect", "<p>The app sent a sign-in request Hypergate doesn't recognise. Remove the connector in the app and add it again.</p>");
    }
    const state = typeof q.state === "string" ? q.state : undefined;
    // Rendered, never redirected: an authorize link must not bounce a person to another site without them doing anything.
    if (q.response_type !== "code" || q.code_challenge_method !== "S256" || typeof q.code_challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      return render(reply, 400, "This app can't connect", "<p>The app sent a sign-in request Hypergate can't use. Remove the connector in the app and add it again.</p>");
    }
    return render(reply, 200, "Connect to Hypergate", emailForm(sign({ k: "req", client_id: c.client_id, redirect_uri: redirectUri, code_challenge: q.code_challenge, state })), c.app_key);
  });

  // 2. Send the email code.
  app.post("/oauth/authorize/email", { constraints, config: PER_IP }, async (req, reply) => {
    const f = fieldsOf(req.body);
    const r = open(f.req, "req");
    if (!r) return expired(reply);
    const origin = new URL(r.redirect_uri).origin;
    if (!signIn) return unavailable(reply, origin);
    const email = (f.email ?? "").trim();
    if (!email.includes("@") || email.length > 320) return render(reply, 400, "Connect to Hypergate", emailForm(f.req, "Enter your email address."), origin);
    const sent = await gotrue(signIn, "otp", { email, create_user: false });
    if (!sent) return unavailable(reply, origin);
    if (!sent.ok) return render(reply, 400, "Connect to Hypergate", emailForm(f.req, "We couldn't send a code to that address. Check it, or create a Nekko account first."), origin);
    return render(reply, 200, "Check your email", codeForm(f.req, email), origin);
  });

  // 3. Check the code and the account, then ask for consent.
  app.post("/oauth/authorize/code", { constraints, config: PER_IP }, async (req, reply) => {
    const f = fieldsOf(req.body);
    const r = open(f.req, "req");
    if (!r) return expired(reply);
    const origin = new URL(r.redirect_uri).origin;
    if (!signIn) return unavailable(reply, origin);
    const email = (f.email ?? "").trim();
    const code = (f.code ?? "").trim();
    const wrong = () => render(reply, 400, "Check your email", codeForm(f.req, email, "That code didn't work. Check it and try again."), origin);
    const verified = email && code && code.length <= 20 ? await gotrue(signIn, "verify", { email, token: code, type: "email" }) : null;
    const session = verified?.ok && typeof verified.json?.access_token === "string" ? verified.json.access_token : null;
    if (!session) return wrong();
    let identity: SupabaseIdentity;
    try {
      identity = await signIn.verify(session);
    } catch (e) {
      if (e instanceof InvalidSession) return wrong();
      throw e;
    }
    if (!(await signInAllowed(req.server, db, identity))) {
      return render(reply, 403, "Not available yet", "<p>Nekko Cloud is invite-only for now. This account isn't on the list yet.</p>", origin);
    }
    let userId: string;
    try {
      userId = (await userForIdentity(db, identity)).id;
    } catch (e) {
      if (e instanceof AccountConflict) return render(reply, 409, "Can't sign in", `<p>${escape(e.message)}</p>`, origin);
      throw e;
    }
    if (!(await hypergateAllowed(db, features, userId))) {
      return render(reply, 403, "Hypergate in the cloud is coming soon", "<p>Connecting apps to your Mac through Nekko Cloud isn't open to this account yet.</p>", origin);
    }
    const c = await client(r.client_id);
    if (!c) return expired(reply);
    const online = hub.online(userId);
    const status = online ? `${escape(online.machine || "Your Mac")} is online.` : "Your Mac is offline right now; you can still connect.";
    return render(reply, 200, `${c.client_name} wants to use Hypergate on ${online?.machine || "your Mac"}`,
      // The name is whatever the app registered; the host is the one fact that says where the code goes.
      `<p>You'll be sent back to <strong>${escape(new URL(c.app_key).host)}</strong>.</p><p>${status}</p><p>Signed in as ${escape(identity.email)}.</p><form method="post" action="/oauth/authorize/consent">${hiddenInput("consent", sign({ ...r, k: "consent", userId }))}<button type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny" class="quiet">Deny</button></form>`,
      origin);
  });

  // 4. Allow mints a code for the app's grant (one per account and app); anything else is a denial.
  app.post("/oauth/authorize/consent", { constraints, config: PER_IP }, async (req, reply) => {
    const f = fieldsOf(req.body);
    const r = open(f.consent, "consent");
    if (!r?.userId) return expired(reply);
    if (f.decision !== "allow") return back(reply, r.redirect_uri, { error: "access_denied", state: r.state });
    const c = await client(r.client_id);
    if (!c || !c.redirect_uris.includes(r.redirect_uri)) return expired(reply);
    const code = random();
    await db.query(
      `with g as (insert into hypergate_oauth_grants (user_id, app_key, app_name) values ($1, $2, $3)
                  on conflict (user_id, app_key) where revoked_at is null do update set app_name = excluded.app_name returning id)
       insert into hypergate_oauth_tokens (token_hash, kind, grant_id, client_id, redirect_uri, code_challenge, expires_at)
       select $4, 'code', g.id, $5, $6, $7, now() + interval '5 minutes' from g`,
      [r.userId, c.app_key, c.client_name, sha256(code), c.client_id, r.redirect_uri, r.code_challenge],
    );
    return back(reply, r.redirect_uri, { code, state: r.state });
  });

  // No per-IP limit: Claude's and OpenAI's servers refresh every user's tokens from shared IPs, and codes and refresh tokens are 256-bit.
  app.post("/oauth/token", { constraints }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const f = fieldsOf(req.body);
    const fail = (error: string) => reply.code(400).send({ error });
    if (f.grant_type !== "authorization_code" && f.grant_type !== "refresh_token") return fail("unsupported_grant_type");
    const c = await client(f.client_id);
    if (!c || (c.client_secret_hash && !(f.client_secret && timingSafeEqual(sha256(f.client_secret), c.client_secret_hash)))) return fail("invalid_client");

    // Single use: the update claims the code or refresh token, so a second request finds it used.
    const claim = async (kind: "code" | "refresh", value: string | undefined) => (await db.query<{ grant_id: string; client_id: string; redirect_uri: string | null; code_challenge: string | null }>(
      `update hypergate_oauth_tokens t set used_at = now() from hypergate_oauth_grants g
        where t.token_hash = $1 and t.kind = $2 and t.used_at is null and t.expires_at > now() and g.id = t.grant_id and g.revoked_at is null
        returning t.grant_id, t.client_id, t.redirect_uri, t.code_challenge`,
      [sha256(value ?? ""), kind],
    )).rows[0];
    let grantId: string;
    if (f.grant_type === "authorization_code") {
      const row = await claim("code", f.code);
      const challenge = createHash("sha256").update(f.code_verifier ?? "").digest("base64url");
      if (!row || row.client_id !== c.client_id || row.redirect_uri !== f.redirect_uri || row.code_challenge !== challenge) return fail("invalid_grant");
      grantId = row.grant_id;
    } else {
      const row = await claim("refresh", f.refresh_token);
      if (!row || row.client_id !== c.client_id) return fail("invalid_grant");
      grantId = row.grant_id;
    }
    const access = `hga_${random()}`;
    const refresh = `hgr_${random()}`;
    await db.query(
      `insert into hypergate_oauth_tokens (token_hash, kind, grant_id, client_id, expires_at)
       values ($1, 'access', $3, $4, now() + interval '1 hour'), ($2, 'refresh', $3, $4, now() + interval '60 days')`,
      [sha256(access), sha256(refresh), grantId, c.client_id],
    );
    return { access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh, scope: "mcp" };
  });
}
