import { describe, expect, it } from 'vitest';
import {
  buildMarketCards,
  collectionFacts,
  gainedFor,
  isNekkoCard,
  skillFileFacts,
  skillMarkdownFacts,
  trustLabel,
} from './skill-cards.js';
import type { MarketplaceSkill } from './skills-market.js';

/** Two catalog entries, as the bundled catalog would carry them. */
const CATALOG: MarketplaceSkill[] = ['alpha', 'beta'].map((name) => ({
  id: `catalog-${name}`, name, description: `${name} skill`, author: 'Nekko Labs', source: 'nekkolabs',
  tier: 'nekko-official', category: 'Delivery', template: 't', instructions: 'i',
}) as MarketplaceSkill);
import type { SkillSourceListing, RemoteSkill } from './skill-sources.js';
import type { SkillRanking } from './skill-ranking.js';

const remote = (name: string, files?: string[]): RemoteSkill => ({
  id: `gh-o-r-${name}`,
  name,
  description: `${name} skill`,
  repo: 'o/r',
  ref: 'main',
  path: `skills/${name}`,
  sourceUrl: `https://github.com/o/r/tree/main/skills/${name}`,
  license: 'MIT',
  files,
});

const shelf = (skills: RemoteSkill[], state: SkillSourceListing['state'] = 'live'): SkillSourceListing => ({
  source: { repo: 'o/r', label: 'Pdf kit' },
  skills,
  stars: 1200,
  license: 'MIT',
  state,
});

const none = () => undefined;

describe('file and script facts', () => {
  it('flags the files that run code, and counts the folder', () => {
    const f = skillFileFacts(['SKILL.md', 'scripts/merge.py', 'scripts/ocr.SH', 'reference.md']);
    expect(f.count).toBe(4);
    expect(f.scripts).toEqual(['scripts/merge.py', 'scripts/ocr.SH']);
  });

  it('shows no scripts for a folder without any', () => {
    expect(skillFileFacts(['SKILL.md'])).toEqual({ count: 1, scripts: [] });
  });

  it('reads allowed-tools and a network mention from SKILL.md', () => {
    const md = '---\nname: pdf\ndescription: Reads PDFs\nallowed-tools: Read, Grep, Bash(git log:*)\n---\nDownload it with curl from https://example.com first.';
    expect(skillMarkdownFacts(md)).toEqual({ tools: ['Read', 'Grep', 'Bash(git log:*)'], network: true });
  });

  it('reports no tools and no network when SKILL.md names neither', () => {
    expect(skillMarkdownFacts('---\nname: a\ndescription: b\n---\nJust write the summary.')).toEqual({ tools: [], network: false });
  });
});

describe('trust label', () => {
  it('credits Nekko Labs text, marks others third-party, and link-only when blocked', () => {
    expect(trustLabel({ author: 'Nekko Labs' })).toBe('Nekko Labs');
    expect(trustLabel({ author: 'someone', tier: 'nekko-official' })).toBe('Nekko Labs');
    expect(trustLabel({ author: 'someone' })).toBe('Third-party');
    expect(trustLabel({ author: 'someone', blocked: 'proprietary' })).toBe('Link only');
  });
});

describe('buildMarketCards', () => {
  const base = { catalog: CATALOG, resolve: none, extra: [], query: '' };

  it('shows the catalog as skill cards', () => {
    const cards = buildMarketCards({ ...base, listings: [] });
    expect(cards.filter((c) => c.kind === 'skill').length).toBe(CATALOG.length);
    expect(cards.every((c) => c.kind === 'skill')).toBe(true);
  });

  it('makes one card per repository with several skills, and keeps a one-skill repository as a skill card', () => {
    const cards = buildMarketCards({
      ...base,
      listings: [shelf([remote('a', ['SKILL.md']), remote('b')]), shelf([remote('solo')])],
    });
    const collections = cards.filter((c) => c.kind === 'collection');
    expect(collections.map((c) => c.repo)).toEqual(['o/r']);
    expect(collections[0]!.description).toContain('2 skills');
    expect(cards.some((c) => c.kind === 'skill' && c.title === 'solo')).toBe(true);
  });

  it("gives each of Nekko Labs' skills a card of its own, and tells them from the rest", () => {
    const mine = (name: string) => ({ ...remote(name), id: `gh-nl-${name}`, repo: 'nekko-labs/vaizer' });
    const ours = { ...shelf([mine('a'), mine('b')]), source: { repo: 'nekko-labs/vaizer' } };
    const cards = buildMarketCards({ ...base, catalog: [], listings: [ours, shelf([remote('c'), remote('d')])] });
    expect(cards.map((c) => c.kind)).toEqual(['skill', 'skill', 'collection']);
    expect(cards.map(isNekkoCard)).toEqual([true, true, false]);
  });

  it('shows a shelf that is not loaded yet as a collection, and leaves out an empty loaded shelf', () => {
    const notLoaded = buildMarketCards({ ...base, catalog: [], listings: [shelf([], 'none')] });
    expect(notLoaded.map((c) => c.kind)).toEqual(['collection']);
    const empty = buildMarketCards({ ...base, catalog: [], listings: [shelf([], 'live')] });
    expect(empty).toEqual([]);
  });

  it('filters by a collection skill name and keeps a skill once', () => {
    const shelves = [shelf([remote('pdf-merge'), remote('docx-write')])];
    const hits = buildMarketCards({ ...base, catalog: [], listings: shelves, query: 'docx' });
    expect(hits.map((c) => c.kind)).toEqual(['collection']);
    const dup = buildMarketCards({ ...base, catalog: CATALOG, listings: [], extra: [CATALOG[0]!], query: '' });
    expect(dup.filter((c) => c.key === `skill:${CATALOG[0]!.id}`).length).toBe(1);
  });
});

describe('gainedFor and collectionFacts', () => {
  const ranking: SkillRanking = {
    schema: 1,
    generatedAt: '2026-12-16T06:00:00Z',
    rankings: {
      week: [{ repo: 'O/R', url: 'https://github.com/O/R', description: null, stars: 900, gained: 12, license: 'MIT' }],
      month: [],
      year: [],
    },
  };

  it('finds the ranked repository for the period, ignoring case', () => {
    expect(gainedFor(ranking, 'week', 'o/r')?.gained).toBe(12);
    expect(gainedFor(ranking, 'month', 'o/r')).toBeUndefined();
    expect(gainedFor(null, 'week', 'o/r')).toBeUndefined();
  });

  it('totals a collection and reports unknown files until the folder is listed', () => {
    const known = collectionFacts(shelf([remote('a', ['SKILL.md', 'run.sh']), remote('b', ['SKILL.md'])]));
    expect(known).toEqual({ skills: 2, files: 3, scripts: 1, filesKnown: true });
    expect(collectionFacts(shelf([remote('a')])).filesKnown).toBe(false);
  });
});
