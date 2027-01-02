#!/usr/bin/env node
// Nothing is released unless the full CI run (ci.yml: every OS, started by the
// nightly schedule or by hand) passed on the exact commit. A PR's own run does
// not count: it skips Windows and macOS.
//
//   node scripts/release-tested.mjs newest [--wait <minutes>]
//       prints the newest commit on main that passed, for nightly-release.yml;
//       waits for a full run already going on main first
//   node scripts/release-tested.mjs check --tag <tag> [--start] [--wait <minutes>]
//       fails unless the tag's commit passed; --start runs the full CI on the
//       tag when nothing has tested it yet (release.yml, a tag pushed by hand)
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FULL = new Set(['schedule', 'workflow_dispatch']);

/** What the full runs say about one commit: passed, running, failed or untested. */
export function verdict(runs) {
  const full = runs.filter((r) => FULL.has(r.event)).sort((a, b) => b.id - a.id);
  const passed = full.find((r) => r.conclusion === 'success');
  if (passed) return { state: 'passed', run: passed };
  const running = full.find((r) => r.status !== 'completed');
  if (running) return { state: 'running', run: running };
  // A cancelled run tested nothing.
  const failed = full.find((r) => r.conclusion !== 'cancelled');
  return failed ? { state: 'failed', run: failed } : { state: 'untested', run: null };
}

/** The newest commit on main that passed, and a newer full run still going. */
export function newestTested(runs) {
  const full = runs.filter((r) => FULL.has(r.event) && r.head_branch === 'main').sort((a, b) => b.id - a.id);
  const at = full.findIndex((r) => r.conclusion === 'success');
  const newer = at < 0 ? full : full.slice(0, at);
  return { sha: at < 0 ? null : full[at].head_sha, running: newer.find((r) => r.status !== 'completed') ?? null };
}

const repo = process.env.GITHUB_REPOSITORY ?? 'nekko-labs/nekko-agent';
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const api = (path) => JSON.parse(gh('api', path));
const RUNS = `repos/${repo}/actions/workflows/ci.yml/runs`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (line) => {
  console.error(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};

async function newest(until) {
  for (;;) {
    const runs = [...FULL].flatMap((event) => api(`${RUNS}?branch=main&event=${event}&per_page=50`).workflow_runs);
    const { sha, running } = newestTested(runs);
    if (running && Date.now() < until) {
      console.error(`Waiting for the full run on main: ${running.html_url}`);
      await sleep(60_000);
      continue;
    }
    if (!sha) throw new Error('No commit on main has passed a full CI run lately.');
    say(`Newest commit on main that passed every test: ${sha}`);
    return sha;
  }
}

async function check(tag, { start, until }) {
  const { sha } = api(`repos/${repo}/commits/${encodeURIComponent(tag)}`);
  let started = false;
  for (;;) {
    const { state, run } = verdict(api(`${RUNS}?head_sha=${sha}&per_page=100`).workflow_runs);
    if (state === 'passed') return say(`${tag} (${sha}) passed every test: ${run.html_url}`);
    if (state === 'failed') throw new Error(`${tag} (${sha}) failed its tests, so it is not released: ${run.html_url}`);
    if (Date.now() >= until) throw new Error(`${tag} (${sha}) has no passing full CI run, so it is not released.`);
    if (state === 'untested' && start && !started) {
      gh('workflow', 'run', 'ci.yml', '-R', repo, '--ref', tag);
      started = true;
      say(`${tag} had no full CI run; started one.`);
    }
    console.error(`${tag}: ${state}${run ? ` ${run.html_url}` : ''}`);
    await sleep(60_000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2);
  const value = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const until = Date.now() + Number(value('--wait') ?? 0) * 60_000;
  try {
    if (command === 'newest') console.log(await newest(until));
    else if (command === 'check' && value('--tag')) await check(value('--tag'), { start: rest.includes('--start'), until });
    else throw new Error('Usage: release-tested.mjs newest | check --tag <tag> [--start] [--wait <minutes>]');
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exit(1);
  }
}
