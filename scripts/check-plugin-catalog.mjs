#!/usr/bin/env node
// Nekko's official plugin catalog (#4338): every file a release in
// plugins/index.json lists must be the bytes at its pinned commit, and the
// safety list must read. Runs on every PR in CI's scope job (cheap: it fetches
// only the pinned commits). The full check, with the engine's own catalog
// reader, is `cargo test -p nekko-plugins --test official_catalog`.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const git = (args, opts = {}) => execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024, ...opts });
const problems = [];
const index = JSON.parse(readFileSync('plugins/index.json', 'utf8'));
if (index.catalogVersion !== 1 || index.owner !== 'nekko-labs') problems.push('plugins/index.json: catalogVersion 1, owner nekko-labs');

let checked = 0;
for (const plugin of index.plugins ?? []) {
  const folder = plugin.source?.path ?? '';
  for (const release of plugin.releases ?? []) {
    const { commit } = release;
    if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
      problems.push(`${plugin.id} ${release.version}: "${commit}" is not a full commit id`);
      continue;
    }
    try {
      git(['cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
    } catch {
      git(['fetch', '--quiet', '--depth=1', 'origin', commit], { stdio: 'inherit' });
    }
    for (const file of release.files ?? []) {
      const spec = `${commit}:${folder ? `${folder}/` : ''}${file.path}`;
      let bytes;
      try {
        bytes = git(['show', spec], { stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        problems.push(`${plugin.id} ${release.version}: ${spec} does not exist`);
        continue;
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== file.sha256 || bytes.length !== file.size) problems.push(`${plugin.id} ${release.version}: ${spec} is not the listed bytes`);
      checked++;
    }
  }
}

const kill = JSON.parse(readFileSync('plugins/kill-list.json', 'utf8'));
if (kill.version !== 1 || Number.isNaN(Date.parse(kill.generatedAt)) || !Array.isArray(kill.plugins)) {
  problems.push('plugins/kill-list.json: needs version 1, a generatedAt date and a plugins list');
} else if (Date.parse(kill.generatedAt) > Date.now() + 24 * 60 * 60 * 1000) {
  problems.push('plugins/kill-list.json: generatedAt is more than a day ahead; Nekko Agent would refuse it');
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Plugin catalog: ${checked} pinned file(s) match their commits; the safety list reads.`);
