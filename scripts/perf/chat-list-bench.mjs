#!/usr/bin/env node
/**
 * The chat list (`sessions:summaries`) against the real nekkod binary, on
 * synthetic chats in a temp data dir (never the user's own data).
 *
 *   node scripts/perf/chat-list-bench.mjs --bin target/release/nekkod [--bin other/nekkod] [--chats 2240]
 *
 * The chats are shaped like a long-lived desktop history: half archived, a few
 * dozen turns each, replies from a line to several thousand characters. Per
 * binary it reports the list's size, and the time from request to parsed list
 * for: the first launch (no saved index, every chat read), a listing on the
 * same daemon right after (nothing changed), and a relaunch (saved index).
 * Each binary gets its own copy of the chats.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const all = (name) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
const BINS = all('bin').map((b) => resolve(b));
const CHATS = Number(all('chats')[0] ?? 2240);
const RUNS = 7;
const TOKEN = 'bench-token-0123456789abcdef';
if (!BINS.length) throw new Error('pass --bin <nekkod>');

const WORDS = 'the agent read the module wrote a test fixed the parser and opened a pull request for review'.split(' ');
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const text = (n) => { let s = ''; while (s.length < n) s += WORDS[Math.floor(rnd() * WORDS.length)] + ' '; return s.trim(); };
const replyLength = () => [120, 600, 1500, 3000, 6000][Math.floor(rnd() * 5)];

function chat(i) {
  const messages = [];
  let at = 1_780_000_000_000 + i * 60_000;
  for (let t = 0; t < 6 + (i % 18); t++) {
    messages.push({ id: `u${t}`, role: 'user', content: text(300), createdAt: at++ });
    messages.push({ id: `c${t}`, role: 'assistant', content: '', createdAt: at++, toolCalls: [{ id: `k${t}`, name: 'bash', input: { command: 'npm test' } }] });
    messages.push({ id: `r${t}`, role: 'tool', content: '', createdAt: at++, toolResult: { toolCallId: `k${t}`, output: text(1500) } });
    messages.push({ id: `a${t}`, role: 'assistant', content: text(replyLength()), createdAt: at++ });
  }
  return {
    id: `s_${i}`, title: `Chat ${i}`, createdAt: 1_780_000_000_000 + i * 60_000, updatedAt: at,
    providerId: 'p', modelId: 'm', workspaceId: 'w1', ...(i % 2 ? { archivedAt: at } : {}), messages,
  };
}

function generate() {
  const root = mkdtempSync(join(tmpdir(), 'chat-list-bench-'));
  mkdirSync(join(root, 'sessions'));
  for (let i = 0; i < CHATS; i++) writeFileSync(join(root, 'sessions', `s_${i}.json`), JSON.stringify(chat(i)));
  return root;
}

async function daemon(bin, root) {
  const env = { ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, NEKKO_FILE_VAULT: '1' };
  const child = spawn(bin, ['--config-stdin'], { stdio: ['pipe', 'pipe', 'ignore'], env });
  child.stdin.write(`${JSON.stringify({ token: TOKEN, allowedOrigins: ['null'], dataDir: root })}\n`);
  const port = await new Promise((ok, fail) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const m = /NEKKOD_READY (.*)\n/.exec(buf); if (m) ok(JSON.parse(m[1]).port); });
    child.on('exit', () => fail(new Error('daemon exited')));
  });
  child.stdout.resume();
  return { child, port };
}

/** Request to parsed list, as the app's main process sees it. */
async function list(d) {
  const t = performance.now();
  const res = await fetch(`http://127.0.0.1:${d.port}/api/sessions%3Asummaries`, {
    method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{"args":[]}',
  });
  const body = await res.text();
  const rows = JSON.parse(body);
  if (!Array.isArray(rows) || rows.length !== CHATS) throw new Error(`listed ${rows?.length} of ${CHATS}`);
  return { ms: performance.now() - t, bytes: Buffer.byteLength(body) };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const stop = (d) => new Promise((ok) => { d.child.once('exit', ok); d.child.kill(); });

const source = generate();
console.error(`${CHATS} chats in ${source}`);
const results = [];
try {
  for (const bin of BINS) {
    const root = mkdtempSync(join(tmpdir(), 'chat-list-run-'));
    cpSync(join(source, 'sessions'), join(root, 'sessions'), { recursive: true });
    try {
      let d = await daemon(bin, root);
      const first = await list(d);
      const again = [];
      for (let i = 0; i < RUNS; i++) again.push((await list(d)).ms);
      await stop(d);
      const relaunch = [];
      for (let i = 0; i < 3; i++) {
        d = await daemon(bin, root);
        relaunch.push((await list(d)).ms);
        await stop(d);
      }
      results.push({ bin, MB: +(first.bytes / 1e6).toFixed(2), firstLaunchMs: Math.round(first.ms), listAgainMs: Math.round(median(again)), relaunchMs: Math.round(median(relaunch)) });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
} finally { rmSync(source, { recursive: true, force: true }); }
console.table(results);
