/*
 * How much of a reply's working steps a chat shows (spec chat/smart-working-steps).
 *
 * Smart, the default, decides per chat: work on a project (a git repository,
 * files the agent changed, a pull request, or a folder the person keeps coming
 * back to) shows its steps as Simple or Detailed always has. A conversation
 * (research, questions, "how much storage am I using?") folds them, so the one
 * status line under the conversation says what is happening.
 */

export type WorkingSteps = 'smart' | 'show' | 'fold';

export const WORKING_STEPS: ReadonlyArray<{ id: WorkingSteps; label: string; detail: string }> = [
  { id: 'smart', label: 'Smart', detail: 'Show the steps when the agent works on a project: a repository, changed files or a pull request. Fold them in conversations, research and questions.' },
  { id: 'show', label: 'Always show', detail: 'Every chat shows its steps, as Simple or Detailed decides.' },
  { id: 'fold', label: 'Always fold', detail: 'Every chat folds its steps behind one summary line. Open it to see them.' },
];

export const DEFAULT_WORKING_STEPS: WorkingSteps = 'smart';

export function parseWorkingSteps(raw: unknown): WorkingSteps {
  return raw === 'show' || raw === 'fold' || raw === 'smart' ? raw : DEFAULT_WORKING_STEPS;
}

/** What a chat knows about the work it is doing. */
export interface ProjectSignals {
  /** The chat's folder is inside a git repository. */
  repo?: boolean;
  /** Files this chat has changed. */
  changedFiles?: number;
  /** Pull requests this chat has opened or touched. */
  prs?: number;
  /** Repositories set up in this chat's sandbox. */
  sandboxRepos?: number;
  /** Other chats in the same folder: a folder worked on again and again is a project. */
  folderChats?: number;
}

/** Chats in one folder, counting this one, before it counts as consistently worked on. */
export const PROJECT_FOLDER_CHATS = 3;

/** Whether a chat is work on a project rather than a conversation. */
export function isProjectChat(s: ProjectSignals): boolean {
  return !!s.repo || (s.changedFiles ?? 0) > 0 || (s.prs ?? 0) > 0 || (s.sandboxRepos ?? 0) > 0
    || (s.folderChats ?? 0) >= PROJECT_FOLDER_CHATS;
}

/** Whether a chat's steps start folded. */
export function stepsFolded(choice: WorkingSteps, project: boolean): boolean {
  return choice === 'fold' || (choice === 'smart' && !project);
}
