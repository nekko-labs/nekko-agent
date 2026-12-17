// Picks which Nekko Cloud services a merge to main deploys (deploy-cloud.yml,
// decision 0189). Reads the changed files on stdin, one per line, and prints a
// JSON array: [], ["api"], ["relay"] or both. The workflow's `push.paths` must
// list the same patterns; the test checks that.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The relay's list is narrow on purpose: packages/shared changes several times
// a day and every relay deploy briefly disconnects all computers and phones. The
// relay imports only brandEnv from shared; add a file here if it imports more.
export const SERVICES = {
  api: ['apps/nekko-agent-api/**'],
  relay: ['apps/relay-server/**', 'packages/shared/src/brand-env.ts', 'package-lock.json'],
};

// Never deployed on their own.
export const IGNORED = ['**/*.md', '**/*.test.ts'];

// The compare API lists at most 300 files, so a list that long may be cut.
export const LIST_LIMIT = 300;

// Only the pattern shapes GitHub's path filters and this file both use.
export function matches(file, pattern) {
  if (pattern.startsWith('**/*.')) return file.endsWith(pattern.slice(4));
  if (pattern.endsWith('/**')) return file.startsWith(pattern.slice(0, -2));
  if (pattern.includes('*')) throw new Error(`Unsupported pattern: ${pattern}`);
  return file === pattern;
}

export function servicesFor(files) {
  const all = Object.keys(SERVICES);
  if (files.length >= LIST_LIMIT) return all;

  const changed = files.filter(file => !IGNORED.some(pattern => matches(file, pattern)));
  return all.filter(service => changed.some(file => SERVICES[service].some(pattern => matches(file, pattern))));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = readFileSync(0, 'utf8').split('\n').map(line => line.trim()).filter(Boolean);
  console.log(JSON.stringify(servicesFor(files)));
}
