#!/usr/bin/env node
// Daily skills ranking. Finds GitHub repositories that hold skill collections
// (SKILL.md inside a folder), snapshots their stars, and writes the ranking the
// Marketplace reads from the data branch `data/skills-index`.
//
//   node scripts/skills-ranking.mjs <outDir>             # live (GITHUB_TOKEN)
//   node scripts/skills-ranking.mjs <outDir> --dry-run   # fixture data, no network
//
// Writes into <outDir>: skills-index.json, skills-index.json.sha256 and
// history.json (read first, so earlier snapshots are kept).
//
// Discovery: code search `filename:SKILL.md` plus repository search
// `topic:agent-skills`, at most 5 pages each.
//
// Filters (the values live in FILTERS in scripts/skills-ranking-lib.mjs):
//   - created at least 30 days ago: a brand-new repo has no trend yet
//   - at least 20 stars: smaller moves are noise
//   - an SPDX licence, not NOASSERTION or none: we show and install the text
//   - not archived: an archived repo's ranking would go stale
//   - not in EXCLUSIONS (empty): collections taken down at their author's request
//   - a SKILL.md inside a folder, checked with the git trees API (not a clone):
//     the issue's definition of a skill collection
//
// Limits: at most MAX_CALLS GitHub requests per run (SKILLS_RANKING_MAX_CALLS,
// default 2000). Rate-limited responses (403/429) are retried after the reset
// or Retry-After, up to 3 times, waiting at most 15 minutes each time. A run
// that runs out of calls or finds no repositories fails and publishes nothing.
//
// Gains: see rankGains in the lib. The app reads only skills-index.json; each
// entry carries windowDays, the real window used, which is shorter than the
// nominal window when the history is still young.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildIndex,
  hasSkillFolder,
  metadataVerdict,
  pruneHistory,
  sha256Hex,
  stableStringify,
  upsertSnapshot,
} from './skills-ranking-lib.mjs';

export const DEFAULT_MAX_CALLS = 2000;
const MAX_SEARCH_PAGES = 5;
const MAX_RETRIES = 3;
const MAX_WAIT_MS = 15 * 60_000;
const API = 'https://api.github.com';
const DRY_RUN_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'skills-ranking-dry-run.json');

export function createGitHubClient({
  token,
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now(),
  maxCalls = DEFAULT_MAX_CALLS,
  log = message => console.error(message),
}) {
  let calls = 0;

  function retryDelay(res) {
    const retryAfter = res.headers.get('retry-after');
    if (retryAfter) return Number(retryAfter) * 1000 + 1000;
    if (res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (reset) return Math.max(0, reset * 1000 - now()) + 1000;
    }
    return null;
  }

  async function request(path) {
    for (let attempt = 0; ; attempt++) {
      if (calls >= maxCalls) throw new Error(`call budget of ${maxCalls} GitHub requests used up`);
      calls++;
      const res = await fetchImpl(`${API}${path}`, {
        headers: {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'nekko-skills-ranking',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });
      if (res.status === 200) return res.json();
      if (res.status === 404) return null;
      if ((res.status === 403 || res.status === 429) && attempt < MAX_RETRIES) {
        const wait = retryDelay(res);
        if (wait !== null) {
          if (wait > MAX_WAIT_MS) throw new Error(`rate limited for ${Math.round(wait / 1000)} s on ${path}`);
          log(`rate limited on ${path}, waiting ${Math.round(wait / 1000)} s`);
          await sleep(wait);
          continue;
        }
      }
      throw new Error(`GitHub ${res.status} for ${path}`);
    }
  }

  return {
    async searchCandidates() {
      const names = new Set();
      const searches = [
        ['/search/code', 'filename:SKILL.md'],
        ['/search/repositories', 'topic:agent-skills'],
      ];
      for (const [endpoint, query] of searches) {
        for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
          const data = await request(`${endpoint}?q=${encodeURIComponent(query)}&per_page=100&page=${page}`);
          const items = data?.items ?? [];
          for (const item of items) {
            const name = endpoint === '/search/code' ? item.repository?.full_name : item.full_name;
            if (name) names.add(name);
          }
          if (items.length < 100) break;
        }
      }
      return [...names].sort();
    },
    getRepo: name => request(`/repos/${name}`),
    async getTreePaths(name, branch) {
      const data = await request(`/repos/${name}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      if (!data) return null;
      return {
        paths: (data.tree ?? []).filter(entry => entry.type === 'blob').map(entry => entry.path),
        truncated: Boolean(data.truncated),
      };
    },
  };
}

// The fixture client answers the same three calls from a JSON file, so the
// whole pipeline runs without the network.
export function createFixtureClient(fixture) {
  return {
    async searchCandidates() {
      return [...fixture.candidates].sort();
    },
    async getRepo(name) {
      return fixture.repos[name] ?? null;
    },
    async getTreePaths(name) {
      return fixture.trees[name] ?? null;
    },
  };
}

// Discovery, filters, snapshot and ranking. Returns the three output texts;
// it writes nothing.
export async function runPipeline({ client, today, generatedAt, history, log = () => {} }) {
  const names = await client.searchCandidates();
  if (!names.length) throw new Error('discovery found no candidate repositories; nothing published');

  const snapshot = {};
  const meta = {};
  for (const name of names) {
    const repo = await client.getRepo(name);
    if (!repo) continue;
    const reason = metadataVerdict(repo, today);
    if (reason) {
      log(`skip ${repo.full_name}: ${reason}`);
      continue;
    }
    const tree = await client.getTreePaths(repo.full_name, repo.default_branch);
    if (!hasSkillFolder(tree?.paths ?? [])) {
      log(`skip ${repo.full_name}: no SKILL.md in a folder`);
      continue;
    }
    snapshot[repo.full_name] = repo.stargazers_count;
    meta[repo.full_name] = {
      description: repo.description ?? null,
      license: repo.license.spdx_id,
      stars: repo.stargazers_count,
    };
  }
  if (!Object.keys(snapshot).length) throw new Error('no repository passed the filters; nothing published');

  const nextHistory = pruneHistory(upsertSnapshot(history, today, snapshot), today);
  const index = buildIndex({ snapshots: nextHistory.snapshots, today, meta, generatedAt });
  const indexText = stableStringify(index);
  return {
    eligible: Object.keys(snapshot).length,
    indexText,
    shaText: `${sha256Hex(indexText)}\n`,
    historyText: stableStringify(nextHistory),
  };
}

async function readHistory(path) {
  if (!existsSync(path)) return { schema: 1, snapshots: {} };
  const history = JSON.parse(await readFile(path, 'utf8'));
  if (history.schema !== 1) throw new Error(`${path}: unknown history schema ${history.schema}`);
  return history;
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const outDir = argv.find(arg => !arg.startsWith('--'));
  if (!outDir) throw new Error('usage: node scripts/skills-ranking.mjs <outDir> [--dry-run]');
  await mkdir(outDir, { recursive: true });

  let client;
  let today;
  let history;
  if (dryRun) {
    const fixture = JSON.parse(await readFile(DRY_RUN_FIXTURE, 'utf8'));
    client = createFixtureClient(fixture);
    today = fixture.today;
    history = fixture.history;
  } else {
    client = createGitHubClient({
      token: process.env.GITHUB_TOKEN,
      maxCalls: Number(process.env.SKILLS_RANKING_MAX_CALLS) || DEFAULT_MAX_CALLS,
    });
    today = new Date().toISOString().slice(0, 10);
    history = await readHistory(join(outDir, 'history.json'));
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`bad date ${today}`);

  const result = await runPipeline({
    client,
    today,
    generatedAt: new Date().toISOString(),
    history,
    log: message => console.error(message),
  });
  await writeFile(join(outDir, 'skills-index.json'), result.indexText);
  await writeFile(join(outDir, 'skills-index.json.sha256'), result.shaText);
  await writeFile(join(outDir, 'history.json'), result.historyText);
  console.log(`${dryRun ? 'dry run: ' : ''}${result.eligible} eligible repositories written to ${outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
