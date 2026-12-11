import type { AppSettings, SessionSummary } from '@nekko-agent/shared';

/*
 * The first chat's moment (spec/chat/first-prompt-intro.md). It replaced the
 * three-slide "Send your first prompt" modal: the new-chat screen greets the
 * person by name, offers three starters picked from what they said they will
 * do, and under them a dismissible coach line. Kept apart from the components
 * so the rules are unit-tested without React.
 */

type Gate = {
  cleanStart: boolean;
  settings: Pick<AppSettings, 'firstPromptIntroSeen' | 'showTips'> | null | undefined;
  sessions: Pick<SessionSummary, 'exchangeCount'>[];
  setupOpen?: boolean;
  /** Settings > Developer's First chat: shown whatever chats exist or were dismissed. */
  forced?: boolean;
};

/**
 * Whether the new-chat screen is someone's first chat: the greeting by name and
 * the starters. The chat list must have loaded (it is empty until then, and the
 * new chat itself is in it once it has), and no chat may have an exchange yet,
 * so people who already chatted never see it. It also waits for first-run setup
 * to close, so it never stacks on the wizard. Ends by itself at the first send.
 */
export function shouldShowFirstChat({ cleanStart, settings, sessions, setupOpen = false, forced = false }: Gate): boolean {
  if (!cleanStart || !settings || setupOpen) return false;
  if (forced) return true;
  return sessions.length > 0 && sessions.every((s) => !s.exchangeCount);
}

/**
 * Whether the coach line under the starters shows: the first chat, until the
 * person dismisses it or sends (both set `firstPromptIntroSeen`, the flag the
 * old modal used, so anyone who already closed that never sees the coach), and
 * only while contextual tips are on. Turning tips off keeps the greeting and
 * starters, which are the screen itself, and drops only the coach line.
 */
export function shouldShowFirstPromptIntro(gate: Gate): boolean {
  if (!shouldShowFirstChat(gate) || (!gate.forced && gate.settings?.firstPromptIntroSeen)) return false;
  return gate.settings?.showTips !== false;
}

export type StarterSet = 'code' | 'design' | 'write' | 'plan' | 'learn' | 'explore';

/** Three prompts per set, typed into the box as they are. */
export const STARTERS: Record<StarterSet, readonly [string, string, string]> = {
  code: ['Fix the failing login test', 'Explain this repo to me', 'Review my last pull request'],
  design: ['Turn this sketch into a page', 'Make an icon set', 'Critique my landing page'],
  write: ['Summarize this PDF', 'Outline a blog post', 'Find sources on a topic'],
  plan: ['Plan my week', 'Turn my notes into a doc', 'Build a budget spreadsheet'],
  learn: ['Explain recursion simply', 'Quiz me on my notes', 'Make a study plan'],
  explore: ['What can you do on my computer?', 'Tidy my Downloads folder', 'Plan my week'],
};

/** Setup's "What will we do together?" picks (several allowed, in the order picked) and the set each opens with. */
export const USE_STARTERS: Record<string, StarterSet> = {
  code: 'code', design: 'design', writing: 'write', research: 'write', work: 'plan', learn: 'learn', fun: 'explore', explore: 'explore',
};

/** The older single "What do you mostly do?" answer, for installs that predate the uses list. */
const WORK_STARTERS: Record<string, StarterSet> = {
  developer: 'code', designer: 'design', writer: 'write', business: 'plan', student: 'learn', exploring: 'explore',
};

/**
 * The starters for the first use picked, else the old single work answer, else
 * the explorer's. `uses` is setup's multi-select list (build 1 of onboarding v8
 * saves it; see `usesOf`).
 */
export function startersFor({ uses, workProfile }: { uses?: readonly string[] | null; workProfile?: string | null }): readonly [string, string, string] {
  const first = uses?.find((u) => USE_STARTERS[u]);
  return STARTERS[(first && USE_STARTERS[first]) || (workProfile && WORK_STARTERS[workProfile]) || 'explore'];
}

/**
 * The uses list as saved in settings. The field is read by name, not typed,
 * until setup's rewrite adds it to AppSettings; anything but a list of strings
 * counts as not set.
 */
export function usesOf(settings: object | null | undefined): string[] | undefined {
  const uses = (settings as { uses?: unknown } | null | undefined)?.uses;
  return Array.isArray(uses) && uses.every((u) => typeof u === 'string') ? uses : undefined;
}

/** The greeting on the first chat: by name when setup gave one. */
export function firstChatGreeting(userName?: string | null): string {
  const name = userName?.trim();
  return name ? `What should we work on, ${name}?` : 'What should we work on?';
}
