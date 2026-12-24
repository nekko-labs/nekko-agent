// The real Nekko Cloud service on this machine, with one file shared for editing together, for
// shared-live-sandbox.cjs. Needs `npm ci` and `npm run build` in apps/nekko-agent-api. Prints one JSON line.
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const api = new URL('../../nekko-agent-api/', import.meta.url);
const from = (p) => import(new URL(`dist/${p}`, api));
const { PGlite } = await import(pathToFileURL(createRequire(new URL('package.json', api)).resolve('@electric-sql/pglite')).href);
const [{ buildServer }, { migrate }, { pgliteDb }, { issueToken }] = await Promise.all([from('server.js'), from('migrate.js'), from('test-db.js'), from('auth.js')]);
const { name, type, text } = JSON.parse(process.env.NEKKO_LIVE_FILE);
const db = pgliteDb(new PGlite());
await migrate(db, undefined, { lock: false });
// The address the tickets name is only known once the port is.
const port = await new Promise((r) => import('node:net').then(({ createServer }) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }));
const base = `http://127.0.0.1:${port}`;
const app = buildServer({ db, allowedOrigins: [base], hostedShares: true, publicUrl: base, syncRateLimit: { max: 100_000, windowMs: 60_000 } });
const account = async (email, name, plan) => {
  const { rows } = await db.query('insert into users (email, name, plan, email_verified) values ($1, $2, $3, true) returning id', [email, name, plan]);
  return { email, token: await issueToken(db, rows[0].id) };
};
const people = { sam: await account('philip@nekkolabs.com', 'Sam Hill', 'pro'), dana: await account('dana@acme.example', 'Dana Reyes', 'free'), ben: await account('ben@acme.example', 'Ben Okoro', 'free') };
const call = async (who, method, url, payload) => (await app.inject({ method, url, headers: { authorization: `Bearer ${people[who].token}` }, payload })).json();
for (const f of ['library-cloud', ...(process.env.NEKKO_LIVE_OFF ? [] : ['library-multiplayer'])]) await call('sam', 'PUT', `/v1/staff/features/${f}`, { state: 'on' });
const key = randomBytes(32), nonce = randomBytes(12);
const header = Buffer.from(JSON.stringify({ n: name, t: type }));
const len = Buffer.alloc(4); len.writeUInt32BE(header.length);
const { createCipheriv } = await import('node:crypto');
const c = createCipheriv('aes-256-gcm', key, nonce);
const blob = Buffer.concat([Buffer.from([1]), nonce, c.update(Buffer.concat([len, header, Buffer.from(text)])), c.final(), c.getAuthTag()]).toString('base64url');
const { id } = await call('sam', 'POST', '/v1/shares', { blob, access: 'people' });
await call('sam', 'PUT', `/v1/shares/${id}/people`, { people: [{ email: people.dana.email, role: 'editor' }, { email: people.ben.email, role: 'viewer' }] });
// A browser Ben already opened a link in, for the web page.
const visitor = 'visitor_' + randomBytes(32).toString('base64url');
await db.query("insert into share_visitors (token_hash, user_id, expires_at) select $1, id, now() + interval '1 day' from users where email = $2", [createHash('sha256').update(visitor).digest(), people.ben.email]);
await app.listen({ port, host: '127.0.0.1' });
console.log(JSON.stringify({ base, id, key: key.toString('base64url'), digest: createHash('sha256').update(text).digest('base64url'), people, visitor }));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
