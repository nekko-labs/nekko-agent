import { SIMPLE_ITEMS, everyPieceOn, pieceOn, type SimpleChoices, type WorkProfile } from '@nekko-agent/shared';

/** How much a reply shows: a starting point for Settings > Customize > What shows. */
export type DetailLevel = 'minimal' | 'regular' | 'detailed';

export interface ProfileCard {
  id: WorkProfile;
  title: string;
  desc: string;
  level: DetailLevel;
}

/** Setup's "What do you mostly do?" cards. A card only seeds the detail level (and with it, monitors). */
export const PROFILES: readonly ProfileCard[] = [
  { id: 'developer', title: 'Developer', desc: 'Code, terminals, pull requests', level: 'detailed' },
  { id: 'designer', title: 'Designer', desc: 'Interfaces, prototypes, assets', level: 'regular' },
  { id: 'writer', title: 'Writer or researcher', desc: 'Drafts, sources, summaries', level: 'regular' },
  { id: 'business', title: 'Product or business', desc: 'Plans, docs, spreadsheets', level: 'regular' },
  { id: 'student', title: 'Student', desc: 'Learning, notes, projects', level: 'regular' },
  { id: 'exploring', title: 'Just exploring', desc: 'Show me what you can do', level: 'minimal' },
];

export const LEVELS: ReadonlyArray<{ id: DetailLevel; title: string; desc: string }> = [
  { id: 'minimal', title: 'Minimal', desc: 'The answer, with fewer extras and no reply stats.' },
  { id: 'regular', title: 'Regular', desc: 'The answer, plus a tidy summary of what I did.' },
  { id: 'detailed', title: 'Detailed', desc: 'Tool steps, available reasoning and reply stats.' },
];

export const levelForProfile = (profile?: WorkProfile | null): DetailLevel =>
  PROFILES.find((p) => p.id === profile)?.level ?? 'regular';

/** Detailed opens the Monitors panel by default; the other levels keep it closed. */
export const monitorsDefault = (level: DetailLevel) => level === 'detailed';

/**
 * What Minimal hides on top of the defaults: the Changes chip and the usage
 * ring leave the screen.
 */
export const MINIMAL_HIDES = ['changes', 'context'] as const;

// The status bar is not a detail level: Detailed leaves it as it was.
const DESKTOP = SIMPLE_ITEMS.filter((i) => i.platforms.includes('desktop') && i.id !== 'statusbar');

/**
 * The What shows choices a level stands for. Regular is the defaults, Minimal
 * hides a little more, Detailed turns every piece on. Each replaces the whole
 * set, so moving between levels never leaves a choice stuck.
 */
export function levelChoices(level: DetailLevel): SimpleChoices {
  if (level === 'regular') return {};
  if (level === 'minimal') return Object.fromEntries(MINIMAL_HIDES.map((id) => [id, 'hide']));
  return everyPieceOn('desktop');
}

/** What the setup wizard's email field accepts, matching Nekko Cloud's own check. */
export const validEmail = (email: string) => {
  const e = email.trim();
  return e.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
};

/** The level the saved choices amount to, for a step opened a second time. */
export function currentLevel(choices: SimpleChoices): DetailLevel {
  if (DESKTOP.every((i) => pieceOn(i.id, choices))) return 'detailed';
  return MINIMAL_HIDES.every((id) => choices[id] === 'hide') ? 'minimal' : 'regular';
}
