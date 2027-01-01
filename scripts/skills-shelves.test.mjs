import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  PROPRIETARY_REASON,
  buildShelf,
  buildShelves,
  classifyLicenseText,
  parseSkillFrontMatter,
  remoteSkillId,
  skillFolders,
} from './skills-shelves-lib.mjs';
import { createGitHubClient, runShelves } from './skills-ranking.mjs';

// Fixture client: in-memory answers, no network. Counts every call.
function fixtureClient({ repos = {}, trees = {}, raw = {} } = {}) {
  const calls = { getRepo: 0, getTreePaths: 0, getRaw: 0 };
  return {
    calls,
    async getRepo(name) {
      calls.getRepo++;
      return repos[name] ?? null;
    },
    async getTreePaths(name) {
      calls.getTreePaths++;
      return trees[name] ? { paths: trees[name] } : null;
    },
    async getRaw(name, ref, path) {
      calls.getRaw++;
      return raw[`${name}:${path}`] ?? null;
    },
  };
}

const md = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n\nDo the thing.\n`;

test('licence text is classified as the daemon does', () => {
  assert.deepEqual(classifyLicenseText('Apache License\nVersion 2.0'), ['Apache-2.0', false]);
  assert.deepEqual(classifyLicenseText('Permission is hereby granted, free of charge, to any'), ['MIT', false]);
  assert.deepEqual(classifyLicenseText('the mit license'), ['MIT', false]);
  assert.deepEqual(classifyLicenseText('GNU Lesser General Public License'), ['GPL', false]);
  assert.deepEqual(classifyLicenseText('CC0 1.0'), ['CC', false]);
  assert.deepEqual(classifyLicenseText('(c) Anthropic. All Rights Reserved.'), ['proprietary', true]);
  assert.deepEqual(classifyLicenseText('Do what you like.'), ['custom', false]);
});

test('front matter gives name and description: plain, quoted and folded scalars', () => {
  assert.deepEqual(parseSkillFrontMatter(md('review', 'Reviews code')), { name: 'review', description: 'Reviews code' });
  assert.deepEqual(parseSkillFrontMatter('---\nname: "quoted"\ndescription: \'single\'\n---\nbody'), {
    name: 'quoted',
    description: 'single',
  });
  assert.deepEqual(parseSkillFrontMatter('---\nname: a\ndescription: >\n  one\n  two\n---\n'), { name: 'a', description: 'one two' });
  assert.deepEqual(parseSkillFrontMatter('# no front matter'), { name: undefined, description: undefined });
});

test('skill ids match the daemon remote_skill_id', () => {
  assert.equal(remoteSkillId('obra/superpowers', 'skills/brainstorming'), 'gh-obra-superpowers-brainstorming');
  assert.equal(remoteSkillId('nekko-labs/vaizer', 'plugins/vaizer/skills/Code Review'), 'gh-nekko-labs-vaizer-code-review');
  assert.equal(remoteSkillId('o/r', ''), 'gh-o-r-root');
});

test('only SKILL.md folders under the shelf folder are listed, and the folder cap holds', () => {
  const paths = ['skills/a/SKILL.md', 'skills/a/scripts/x.sh', 'other/b/SKILL.md', 'SKILL.md', 'skills/c/SKILL.md'];
  assert.deepEqual(skillFolders(paths, 'skills'), ['skills/a', 'skills/c']);
  assert.deepEqual(skillFolders(paths), ['skills/a', 'other/b', '', 'skills/c']);
});

test('a shelf lists its skills with the daemon licence rules and blocked reason', async () => {
  const client = fixtureClient({
    repos: {
      'o/shelf': { full_name: 'o/shelf', default_branch: 'trunk', stargazers_count: 4200, license: { spdx_id: 'MIT' } },
    },
    trees: {
      'o/shelf': [
        'skills/a/SKILL.md',
        'skills/a/LICENSE',
        'skills/a/scripts/run.sh',
        'skills/b/SKILL.md',
        'skills/c/SKILL.md',
        'skills/d/SKILL.md',
        'other/e/SKILL.md',
      ],
    },
    raw: {
      'o/shelf:skills/a/SKILL.md': md('alpha', 'First skill'),
      'o/shelf:skills/a/LICENSE': 'All Rights Reserved. Do not copy.',
      'o/shelf:skills/b/SKILL.md': md('beta', 'Second skill'),
      'o/shelf:skills/c/SKILL.md': md('Bad Name!', 'Invalid name'),
      'o/shelf:other/e/SKILL.md': md('out', 'Outside the folder'),
    },
  });
  const shelf = await buildShelf({ source: { repo: 'o/shelf', label: 'Shelf', path: 'skills' }, client });
  assert.deepEqual(shelf, {
    repo: 'o/shelf',
    label: 'Shelf',
    ref: 'trunk',
    path: 'skills',
    stars: 4200,
    license: 'MIT',
    stale: false,
    skills: [
      // d has no SKILL.md in the raw host: skipped. c has an invalid name: skipped.
      {
        id: 'gh-o-shelf-a',
        name: 'alpha',
        description: 'First skill',
        path: 'skills/a',
        license: 'proprietary',
        files: ['LICENSE', 'SKILL.md', 'scripts/run.sh'],
        extraFiles: true,
        blocked: PROPRIETARY_REASON,
      },
      { id: 'gh-o-shelf-b', name: 'beta', description: 'Second skill', path: 'skills/b', license: 'MIT', files: ['SKILL.md'], extraFiles: false },
    ],
  });
});

test('a shelf that cannot be read keeps its previous copy, marked stale', async () => {
  const old = {
    repo: 'o/gone',
    label: 'Gone',
    ref: 'main',
    path: 'skills',
    skills: [{ id: 'gh-o-gone-kept', name: 'kept', description: 'Last good copy', path: 'skills/kept', license: 'MIT' }],
    stale: false,
  };
  const sources = [{ repo: 'o/gone', label: 'Gone', path: 'skills' }, { repo: 'o/new', label: 'New', path: 'skills' }];
  const client = fixtureClient({
    repos: { 'o/new': { full_name: 'o/new', default_branch: 'main', license: null } },
    trees: { 'o/new': [] },
  });
  const logs = [];
  const { document, failed } = await buildShelves({
    sources,
    client,
    previous: { schema: 1, shelves: [old] },
    generatedAt: '2026-12-18T04:00:00Z',
    log: m => logs.push(m),
  });
  assert.equal(failed, 1);
  assert.equal(document.schema, 1);
  assert.equal(document.generatedAt, '2026-12-18T04:00:00Z');
  assert.deepEqual(document.shelves[0], { ...old, stale: true });
  assert.equal(document.shelves[1].repo, 'o/new');
  assert.equal(document.shelves[1].stale, false);
  assert.match(logs.join('\n'), /o\/gone: repository not found; keeping the previous copy/);
});

test('a shelf that fails with no previous copy is listed empty and stale, not dropped', async () => {
  const { document, failed } = await buildShelves({
    sources: [{ repo: 'o/none', label: 'None', path: 'skills' }],
    client: fixtureClient(),
  });
  assert.equal(failed, 1);
  assert.deepEqual(document.shelves, [{ repo: 'o/none', label: 'None', ref: null, path: 'skills', skills: [], stale: true }]);
});

test('each shelf costs one repository call and one tree call, whatever it holds', async () => {
  const sources = [1, 2, 3, 4].map(i => ({ repo: `o/s${i}`, label: `S${i}`, path: 'skills' }));
  const repos = Object.fromEntries(sources.map(s => [s.repo, { full_name: s.repo, default_branch: 'main', license: null }]));
  const trees = Object.fromEntries(sources.map(s => [s.repo, ['skills/x/SKILL.md', 'skills/y/SKILL.md']]));
  const raw = Object.fromEntries(sources.flatMap(s => [[`${s.repo}:skills/x/SKILL.md`, md('x', 'X')], [`${s.repo}:skills/y/SKILL.md`, md('y', 'Y')]]));
  const client = fixtureClient({ repos, trees, raw });
  const { failed } = await buildShelves({ sources, client, generatedAt: 'now' });
  assert.equal(failed, 0);
  assert.equal(client.calls.getRepo, 4);
  assert.equal(client.calls.getTreePaths, 4);
});

test('the shelves file is written with a sidecar hash of its exact bytes', async () => {
  const out = await runShelves({ client: fixtureClient(), generatedAt: '2026-12-18T04:00:00Z' });
  const listed = JSON.parse(readFileSync(new URL('./skill-shelves.json', import.meta.url), 'utf8')).length;
  assert.equal(out.count, listed);
  assert.equal(out.failed, listed);
  assert.equal(out.shelvesShaText, `${createHash('sha256').update(out.shelvesText, 'utf8').digest('hex')}\n`);
  const parsed = JSON.parse(out.shelvesText);
  assert.equal(parsed.schema, 1);
  assert.ok(parsed.shelves.every(s => s.stale === true && s.skills.length === 0));
});

test('the GitHub client reads a raw file, counts it against the budget, and treats 404 as absent', async () => {
  const seen = [];
  const client = createGitHubClient({
    fetchImpl: async url => {
      seen.push(url);
      if (url.endsWith('/missing.md')) return new Response('', { status: 404 });
      return new Response('---\nname: x\n---\n', { status: 200 });
    },
    maxCalls: 2,
  });
  assert.equal(await client.getRaw('o/r', 'main', 'skills/x/SKILL.md'), '---\nname: x\n---\n');
  assert.equal(seen[0], 'https://raw.githubusercontent.com/o/r/main/skills/x/SKILL.md');
  assert.equal(await client.getRaw('o/r', 'main', 'missing.md'), null);
  await assert.rejects(client.getRaw('o/r', 'main', 'again.md'), /call budget of 2/);
});
