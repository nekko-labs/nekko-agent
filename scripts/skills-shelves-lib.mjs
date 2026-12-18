// Pure logic for the GitHub shelves in the skills index (scripts/skills-ranking.mjs
// writes skills-shelves.json next to skills-index.json). It mirrors what the daemon
// lists for a shelf (crates/nekkod/src/skill_sources.rs): the same skill ids, the
// same licence classification and the same blocked reason, so an installed skill
// matches its shelf entry. No network, no filesystem: the caller passes a client.
// See spec/chat/skills-marketplace-cards.md.

export const SHELVES_SCHEMA = 1;
// Skills listed per shelf, at most (the daemon's MAX_PER_SOURCE).
export const MAX_SKILLS_PER_SHELF = 200;
// The daemon's PROPRIETARY_REASON, word for word: the app shows it on a blocked skill.
export const PROPRIETARY_REASON =
  'Its license reserves all rights, so Nekko Agent links to it instead of installing a copy.';
const LICENSE_FILES = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'];
const NEKKO_LABS_OWNER = 'nekko-labs';

const OPEN_LICENSE =
  /\b(MIT License|Apache License|BSD|Mozilla Public License|GNU (?:Affero |Lesser )?General Public License|ISC License|The Unlicense|Creative Commons|CC0|CC BY)\b|Permission is hereby granted, free of charge/i;
const RESERVED = /all rights reserved/i;

/** `classifyLicenseText(text)`: `[label, proprietary]`, as the daemon classifies it. */
export function classifyLicenseText(text) {
  const open = OPEN_LICENSE.exec(text);
  if (open) {
    const t = open[0].toLowerCase();
    let label = 'CC';
    if (t.includes('apache')) label = 'Apache-2.0';
    else if (t.includes('mit') || t.startsWith('permission is hereby')) label = 'MIT';
    else if (t.includes('bsd')) label = 'BSD';
    else if (t.includes('mozilla')) label = 'MPL-2.0';
    else if (t.includes('general public')) label = 'GPL';
    else if (t.includes('isc')) label = 'ISC';
    else if (t.includes('unlicense')) label = 'Unlicense';
    return [label, false];
  }
  if (RESERVED.test(text)) return ['proprietary', true];
  return ['custom', false];
}

/**
 * The top-level `name` and `description` of a SKILL.md (the daemon's
 * parse_skill_markdown): plain and quoted scalars and `>` / `|` block scalars.
 */
export function parseSkillFrontMatter(raw) {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!fm) return { name: undefined, description: undefined };
  const lines = fm[1].split('\n');
  const fields = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        block.push(lines[++i].trim());
      }
      value = block.join(value.startsWith('>') ? ' ' : '\n').replace(/ +/g, ' ').trim();
    } else if (/^(['"]).*\1$/.test(value)) {
      value = value.slice(1, -1);
    }
    fields[kv[1].toLowerCase()] = value;
  }
  return { name: fields.name || undefined, description: fields.description || undefined };
}

/** `slugify(s)`: lowercase, runs of other characters joined by '-'. */
function slugify(s) {
  return s.toLowerCase().split(/[^a-z0-9]/).filter(Boolean).join('-');
}

/** `remoteSkillId(repo, path)`: `gh-<owner>-<repo>-<folder>`, `root` for a repository-root skill. */
export function remoteSkillId(repo, path) {
  const folder = path.split('/').filter(Boolean).pop() ?? '';
  const slug = slugify(folder) || 'root';
  return ['gh', slugify(repo.replace('/', '-')), slug].join('-');
}

/** Folders (relative to the repo) that hold a SKILL.md under `under`, as the daemon finds them. */
export function skillFolders(paths, under = '') {
  const scoped = under !== '';
  const prefix = `${under}/`;
  const inScope = (p) => !scoped || p === under || p.startsWith(prefix);
  return paths
    .filter((p) => (p === 'SKILL.md' || p.endsWith('/SKILL.md')) && inScope(p))
    .map((p) => stripSkillMd(p))
    .slice(0, MAX_SKILLS_PER_SHELF);
}

/** `p.replace(/\/?SKILL\.md$/, '')`. */
export function stripSkillMd(p) {
  if (!p.endsWith('SKILL.md')) return p;
  return p.slice(0, -'SKILL.md'.length).replace(/\/$/, '');
}

function validSkillName(s) {
  return /^[a-z0-9._-]+$/i.test(s);
}

// The files under a skill folder, relative to it (SKILL.md included), sorted and
// capped as the daemon caps them (MAX_FOLDER_FILES).
export const MAX_FOLDER_FILES = 200;
export function folderFiles(files, folder) {
  const dir = folder === '' ? '' : `${folder}/`;
  return [...files]
    .filter(f => f.startsWith(dir) && f.length > dir.length)
    .map(f => f.slice(dir.length))
    .sort()
    .slice(0, MAX_FOLDER_FILES);
}

// Whether a skill folder ships more than SKILL.md and its LICENSE file (scripts, references).
export function hasExtraFiles(files, folder) {
  if (folder === '') return false;
  const skillMd = `${folder}/SKILL.md`;
  const dir = `${folder}/`;
  return [...files].some(
    f => f !== skillMd && f.startsWith(dir) && !/\/LICENSE(\.txt|\.md)?$/.test(f),
  );
}

function folderFile(folder, file) {
  return folder === '' ? file : `${folder}/${file}`;
}

/**
 * One shelf, as the daemon lists it. `source` is an entry of scripts/skill-shelves.json.
 * `client` answers getRepo(repo) (null when missing), getTreePaths(repo, branch)
 * ({ paths } or null) and getRaw(repo, ref, path) (text or null). A missing
 * repository or tree throws, so the caller can keep the previous copy.
 */
export async function buildShelf({ source, client, log = () => {} }) {
  const meta = await client.getRepo(source.repo);
  if (!meta) throw new Error(`${source.repo}: repository not found`);
  const ref = source.ref || meta.default_branch || 'main';
  const tree = await client.getTreePaths(source.repo, ref);
  if (!tree) throw new Error(`${source.repo}: git tree not found`);
  const files = new Set(tree.paths);
  const repoLicense = meta.license?.spdx_id && meta.license.spdx_id !== 'NOASSERTION' ? meta.license.spdx_id : null;
  const under = source.path ?? '';
  const memo = new Map();

  async function folderLicense(folder) {
    const own = LICENSE_FILES.map((f) => folderFile(folder, f)).find((f) => files.has(f));
    if (!own) return { license: repoLicense ?? 'none declared', proprietary: false };
    if (memo.has(own)) return memo.get(own);
    const text = await client.getRaw(source.repo, ref, own);
    let res = { license: repoLicense ?? 'unknown', proprietary: false };
    if (text) {
      const [license, proprietary] = classifyLicenseText(text);
      res = { license, proprietary };
    }
    memo.set(own, res);
    return res;
  }

  const skills = [];
  for (const folder of skillFolders([...files].sort(), under)) {
    const md = await client.getRaw(source.repo, ref, folderFile(folder, 'SKILL.md'));
    if (!md) continue;
    const parsed = parseSkillFrontMatter(md);
    const name = parsed.name ?? (folder.split('/').pop() ?? '');
    if (!validSkillName(name)) {
      log(`skip ${source.repo}/${folder}: invalid skill name`);
      continue;
    }
    const { license, proprietary } = await folderLicense(folder);
    const skill = {
      id: remoteSkillId(source.repo, folder),
      name,
      description: parsed.description ?? '',
      path: folder,
      license,
      files: folderFiles(files, folder),
      extraFiles: hasExtraFiles(files, folder),
    };
    if (proprietary) skill.blocked = PROPRIETARY_REASON;
    skills.push(skill);
  }

  const shelf = { repo: source.repo, label: source.label ?? source.repo, ref, path: under };
  if (typeof meta.stargazers_count === 'number') shelf.stars = meta.stargazers_count;
  if (repoLicense) shelf.license = repoLicense;
  shelf.skills = skills;
  shelf.stale = false;
  return shelf;
}

/**
 * Every default shelf. A shelf that fails keeps its previous entry, marked
 * stale (or an empty stale entry when there was none). Returns the shelves
 * document as an object; the caller serialises it.
 */
export async function buildShelves({ sources, client, previous = null, generatedAt, log = () => {} }) {
  const before = new Map((previous?.shelves ?? []).map((s) => [`${s.repo}@${s.path ?? ''}`, s]));
  const shelves = [];
  let failed = 0;
  for (const source of sources) {
    try {
      shelves.push(await buildShelf({ source, client, log }));
    } catch (error) {
      failed++;
      log(`shelf ${source.repo}: ${error.message}; keeping the previous copy`);
      const old = before.get(`${source.repo}@${source.path ?? ''}`);
      shelves.push(
        old
          ? { ...old, stale: true }
          : { repo: source.repo, label: source.label ?? source.repo, ref: source.ref ?? null, path: source.path ?? '', skills: [], stale: true },
      );
    }
  }
  return { document: { schema: SHELVES_SCHEMA, generatedAt, shelves }, failed };
}
