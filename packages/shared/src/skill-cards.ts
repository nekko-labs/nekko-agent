/**
 * The Marketplace card grid (#5151): one card per skill, and one card per
 * GitHub repository that holds several skills (a collection). Also the facts a
 * skill or collection page shows before anything is installed (#5153): the
 * files in the folder, which of them are scripts, what the SKILL.md names as
 * tools, and whether it refers to the network. Facts come from the folder
 * listing and the SKILL.md text; nothing here runs a skill or fetches anything.
 */

import type { MarketplaceSkill } from './skills-market.js';
import { NEKKO_LABS_OWNER, remoteToMarketSkill, matchRemoteSkill, type SkillSourceListing } from './skill-sources.js';
import type { RankedSkillRepo, RankingPeriod, SkillRanking } from './skill-ranking.js';
import { parseSkillMarkdown } from './skill-markdown.js';

/** Files that run code when a skill is used. Highlighted on the page, never judged. */
const SCRIPT_FILE = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1)$/i;

/** The one trust label a card shows: who wrote the text, or that it is link-only. */
export type TrustLabel = 'Nekko Labs' | 'Third-party' | 'Link only';

export function trustLabel(s: Pick<MarketplaceSkill, 'author' | 'tier' | 'blocked'>): TrustLabel {
  if (s.blocked) return 'Link only';
  return s.author === 'Nekko Labs' || s.tier === 'nekko-official' ? 'Nekko Labs' : 'Third-party';
}

export interface SkillFileFacts {
  count: number;
  scripts: string[];
}

/** What a folder ships: how many files, and which of them are scripts. */
export function skillFileFacts(files: readonly string[]): SkillFileFacts {
  return { count: files.length, scripts: files.filter((f) => SCRIPT_FILE.test(f)) };
}

export interface SkillMarkdownFacts {
  /** Tools named by the frontmatter `allowed-tools` field. */
  tools: string[];
  /** The instructions mention a URL or a download command. A hint, not a verdict. */
  network: boolean;
}

/** What a SKILL.md names: its `allowed-tools`, and any URL or download command in its text. */
export function skillMarkdownFacts(raw: string): SkillMarkdownFacts {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  const allowed = fm ? /^allowed-tools:[ \t]*(.*)$/m.exec(fm[1])?.[1] ?? '' : '';
  const tools = allowed
    .split(/,\s*/)
    .map((t) => t.trim().replace(/^["'[]+|["'\]]+$/g, ''))
    .filter(Boolean);
  const body = parseSkillMarkdown(raw).body;
  return { tools, network: /https?:\/\/|\bcurl\b|\bwget\b|\bfetch\(/i.test(body) };
}

/** A card in the grid: a single skill, or a repository of skills (a collection). */
export interface MarketCard {
  /** Stable key: `skill:<id>` or `shelf:<owner/repo>` (lowercase). */
  key: string;
  kind: 'skill' | 'collection';
  title: string;
  description: string;
  author: string;
  label: TrustLabel;
  /** The skill, for a skill card. */
  skill?: MarketplaceSkill;
  /** The repository listing, for a collection card. */
  listing?: SkillSourceListing;
  /** `owner/repo` on GitHub, when there is one. */
  repo?: string;
  url?: string;
  stars?: number;
  license?: string;
}

export interface BuildCardsInput {
  /** The built-in catalog (NEKKO_SKILLS). */
  catalog: MarketplaceSkill[];
  /** Every configured GitHub shelf, in order. */
  listings: SkillSourceListing[];
  /** Resolves a skill id to its best copy (installed snapshot, shelf, or search). */
  resolve: (id: string) => MarketplaceSkill | undefined;
  /** Installed skills, and skills found by URL or search, so they stay on the grid. */
  extra: MarketplaceSkill[];
  query: string;
}

function skillCard(skill: MarketplaceSkill): MarketCard {
  return {
    key: `skill:${skill.id}`,
    kind: 'skill',
    title: skill.name,
    description: skill.description,
    author: skill.author,
    label: trustLabel(skill),
    skill,
    repo: skill.remote?.repo,
    url: skill.url,
    stars: skill.stars,
    license: skill.license,
  };
}

function shelfCard(listing: SkillSourceListing): MarketCard {
  const repo = listing.source.repo;
  const owner = repo.split('/')[0] ?? repo;
  const official = owner.toLowerCase() === NEKKO_LABS_OWNER;
  return {
    key: `shelf:${repo.toLowerCase()}`,
    kind: 'collection',
    title: listing.source.label ?? repo,
    description: listing.skills.length
      ? `A collection of ${listing.skills.length} skill${listing.skills.length === 1 ? '' : 's'} from ${repo}.`
      : `Skills from ${repo}. Load them to see what it holds.`,
    author: official ? 'Nekko Labs' : owner,
    label: official ? 'Nekko Labs' : 'Third-party',
    listing,
    repo,
    url: `https://github.com/${repo}`,
    stars: listing.stars,
    license: listing.license,
  };
}

/** Whether a card matches the search text (name, description, author, and a collection's skill names). */
export function cardMatches(card: MarketCard, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hit = (s: string) => s.toLowerCase().includes(q);
  if (hit(card.title) || hit(card.description) || hit(card.author)) return true;
  return !!card.listing && card.listing.skills.some((r) => matchRemoteSkill(r, query));
}

/** Whether Nekko Labs publishes what a card shows. */
export const isNekkoCard = (card: MarketCard): boolean => card.label === 'Nekko Labs';

/**
 * The grid: skills installed from outside the catalog first, then the built-in
 * catalog, then one card per GitHub shelf (a shelf with one skill shows that
 * skill; a shelf not loaded yet shows as a collection). Nekko Labs' own shelf
 * gives a card for each of its skills. Empty shelves are left out. A skill
 * appears once.
 */
export function buildMarketCards(input: BuildCardsInput): MarketCard[] {
  const seen = new Set<string>();
  const out: MarketCard[] = [];
  const add = (card: MarketCard, id?: string) => {
    if (id) {
      if (seen.has(id)) return;
      seen.add(id);
    }
    if (cardMatches(card, input.query)) out.push(card);
  };

  const shelfIds = new Set(input.listings.flatMap((l) => l.skills.map((r) => r.id)));
  const catalogIds = new Set(input.catalog.map((s) => s.id));
  for (const s of input.extra) if (!catalogIds.has(s.id) && !shelfIds.has(s.id)) add(skillCard(s), s.id);
  for (const s of input.catalog) add(skillCard(s), s.id);
  for (const l of input.listings) {
    // A loaded shelf (or a default shelf) that holds no skills is left out; one that could not be read still shows.
    if ((l.state === 'live' || l.state === 'index') && l.skills.length === 0) continue;
    const ours = l.source.repo.toLowerCase().startsWith(`${NEKKO_LABS_OWNER}/`);
    if (l.state !== 'none' && l.skills.length > 0 && (ours || l.skills.length === 1)) {
      for (const r of l.skills) add(skillCard(input.resolve(r.id) ?? remoteToMarketSkill(r)), r.id);
    } else {
      add(shelfCard(l));
    }
  }
  return out;
}

/** The ranking row for a repository in the chosen period, if it is ranked. */
export function gainedFor(ranking: SkillRanking | null | undefined, period: RankingPeriod, repo: string | undefined): RankedSkillRepo | undefined {
  if (!ranking || !repo) return undefined;
  const want = repo.toLowerCase();
  return ranking.rankings[period].find((e) => e.repo.toLowerCase() === want);
}

/** A collection's totals for its page: skills, files, and scripts across them. */
export function collectionFacts(listing: SkillSourceListing): { skills: number; files: number; scripts: number; filesKnown: boolean } {
  let files = 0;
  let scripts = 0;
  let filesKnown = listing.skills.length > 0;
  for (const r of listing.skills) {
    if (!r.files) {
      filesKnown = false;
      continue;
    }
    const f = skillFileFacts(r.files);
    files += f.count;
    scripts += f.scripts.length;
  }
  return { skills: listing.skills.length, files, scripts, filesKnown };
}
