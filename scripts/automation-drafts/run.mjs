#!/usr/bin/env node
// How often a model turns a plain request into the right automation draft
// (#5804): node scripts/automation-drafts/run.mjs --url http://127.0.0.1:PORT/v1 --model NAME
//   --only id,id   some requests   --out FILE   every answer, as JSON   --min-free GB   stop below this much free memory
//   --at-once N   requests in flight together (1)   --times N   ask each this often (1): one run of a small model is noisy
//   --set FILE   other requests than requests.json, with its clock and automations (held-out.json)
// The endpoint speaks OpenAI chat completions; a key, if it needs one, is read from
// the variable named by --key-env and never printed. The tool list, the system prompt
// and the reading of each call are the app's own (crates/nekko-automation/examples/draft_call.rs).
// Nothing is saved, turned on or run.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { grade } from './grade.mjs';

const { values: args } = parseArgs({ options: {
  url: { type: 'string' }, model: { type: 'string' }, only: { type: 'string' }, out: { type: 'string' },
  'key-env': { type: 'string' }, 'min-free': { type: 'string', default: '10' }, extra: { type: 'string', default: '{}' },
  'at-once': { type: 'string', default: '1' }, times: { type: 'string', default: '1' }, set: { type: 'string' },
} });
if (!args.url || !args.model) { console.error('Give --url and --model.'); process.exit(2); }

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixed = JSON.parse(readFileSync(new URL('./requests.json', import.meta.url), 'utf8'));
const set = { ...fixed, ...(args.set ? JSON.parse(readFileSync(args.set, 'utf8')) : {}) };
execFileSync('cargo', ['build', '-q', '-p', 'nekko-automation', '--example', 'draft_call'], { cwd: root, stdio: 'inherit' });
const target = JSON.parse(execFileSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd: root, maxBuffer: 1 << 28 })).target_directory;
const drafter = `${target}/debug/examples/draft_call${process.platform === 'win32' ? '.exe' : ''}`;
const draft = (cmd, input) => JSON.parse(execFileSync(drafter, [cmd], { input: input ?? '', encoding: 'utf8' }));

const chat = draft('tools');
const tools = chat.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
const now = new Date(set.now);
const system = `${chat.system}\n\nNow: ${now.toLocaleString('en-GB', { timeZone: set.zone, dateStyle: 'full', timeStyle: 'short' })} (${set.zone}).`;
const key = args['key-env'] ? process.env[args['key-env']] : undefined;
const MAX_CALLS = 6;

async function ask(messages) {
  const res = await fetch(`${args.url.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model: args.model, messages, tools, ...JSON.parse(args.extra) }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()).choices[0].message;
}

async function run(request) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: request.say }];
  const got = { calls: [], reply: '' };
  for (let i = 0; i < MAX_CALLS; i++) {
    const m = await ask(messages);
    got.reply = (m.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!m.tool_calls?.length) return got;
    messages.push({ role: 'assistant', content: m.content ?? '', tool_calls: m.tool_calls });
    for (const c of m.tool_calls) {
      let input;
      try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = c.function.arguments; }
      const call = { name: c.function.name, input };
      got.calls.push(call);
      let output = 'Nothing found.';
      if (c.function.name === 'propose_automation') {
        const read = draft('call', JSON.stringify({ input, now: now.getTime(), zone: set.zone, workflows: set.automations }));
        Object.assign(call, read);
        output = read.output;
        if (read.proposal) got.proposal = read.proposal;
      } else if (c.function.name === 'ask_user') {
        got.asked = true;
      }
      messages.push({ role: 'tool', tool_call_id: c.id, content: output });
    }
    if (got.proposal || got.asked) return got;
  }
  return got;
}

const only = args.only?.split(',');
const times = Number(args.times);
const todo = set.requests.filter((r) => !only || only.includes(r.id)).flatMap((r) => Array(times).fill(r));
const results = [];
async function worker() {
  for (let request; (request = todo.shift());) {
    const free = freemem() / 2 ** 30;
    if (free < Number(args['min-free'])) {
      if (todo.length) console.error(`Stopped: ${free.toFixed(1)} GB of memory free.`);
      todo.length = 0;
      process.exitCode = 3;
      return;
    }
    const started = Date.now();
    let got;
    try { got = await run(request); } catch (e) { got = { calls: [], reply: '', failed: String(e) }; }
    const wrong = got.failed ? `failed: ${got.failed}` : grade(request.want, got);
    const repairs = got.calls.filter((c) => c.error).length;
    results.push({ id: request.id, pass: !wrong, wrong, repairs, ms: Date.now() - started, ...got });
    console.log(`${wrong ? 'no ' : 'yes'} ${request.id}${wrong ? `: ${wrong}` : ''}${repairs ? ` (${repairs} refused calls)` : ''}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(args['at-once'])) }, worker));
const passed = results.filter((r) => r.pass).length;
console.log(`${passed} of ${results.length} right with ${args.model}`);
if (args.out) writeFileSync(args.out, `${JSON.stringify({ model: args.model, passed, of: results.length, results }, null, 2)}\n`);
