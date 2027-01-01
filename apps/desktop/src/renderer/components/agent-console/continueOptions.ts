import type { Session } from '@nekko-agent/shared';
import { useEffect, useMemo, useRef } from 'react';
import { getLiveRun } from '../../liveRuns.js';

/**
 * The composer's choices a turn runs with, and what each is called when a
 * stopped reply says what changed. Choices the app makes for itself while a
 * turn runs (tools allowed for this chat, known recipients) are left out: they
 * are not the user changing the composer.
 */
const OPTIONS: ReadonlyArray<readonly [string, ReadonlyArray<keyof Session>]> = [
  ['model', ['autoQuality', 'autoProviderSwitch', 'fusionPrimary']],
  ['effort', ['effort', 'thinking']],
  ['mode', ['mode', 'savedModeId', 'orchestrate', 'orchestrationMode', 'toolApproach', 'guidance']],
  ['tools', ['disabledTools', 'disabledMcpServers', 'disabledConnectors']],
  ['skills and prompts', ['approachSkills', 'savedPromptIds']],
  ['files and folders', ['attachedPaths', 'workspaceId', 'supportingWorkspaceIds', 'gitIsolation', 'executionMode']],
  ['memory', ['memory', 'readOtherChats']],
  ['privacy', ['offline', 'cloudOnly', 'privacy']],
];

export type ComposerOptions = Record<string, string>;

/** Unset, off and empty are the same choice, and the order of a list is not one. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? [...value].sort() : null;
  return value || null;
}

/** `providerId` and `modelId` are the pane's own pick, which a chat may not have saved yet. */
export function composerOptions(session: Session, providerId: string, modelId: string): ComposerOptions {
  const out: ComposerOptions = {};
  for (const [label, keys] of OPTIONS) {
    out[label] = JSON.stringify([...(label === 'model' ? [providerId, modelId] : []), ...keys.map((k) => plain(session[k]))]);
  }
  return out;
}

/** The choices that differ, by name, in the composer's order. */
export function changedOptions(before: ComposerOptions | undefined, now: ComposerOptions | null): string[] {
  if (!before || !now) return [];
  return OPTIONS.map(([label]) => label).filter((label) => before[label] !== now[label]);
}

/** What each chat's last turn ran with; `prompts` says which turn. Outlives the pane, which unmounts when another chat is shown. */
const turns = new Map<string, { prompts: number; options: ComposerOptions }>();

/**
 * What the user changed in the composer since the last turn began, for a
 * stopped reply's Continue. A chat opened after a restart has no record of
 * that, so there it counts from when the notice appeared.
 */
export function useChangedOptions(sessionId: string, session: Session | null, providerId: string | null, modelId: string | null, streaming: boolean, stopped: boolean): string[] {
  const options = useMemo(
    () => (session && session.id === sessionId && providerId && modelId ? composerOptions(session, providerId, modelId) : null),
    [session, sessionId, providerId, modelId],
  );
  const prompts = useMemo(() => session?.messages.filter((m) => m.role === 'user').length ?? 0, [session?.messages]);
  // A turn already running when the pane mounts did not begin here.
  const was = useRef<{ id: string; streaming: boolean } | null>(null);
  useEffect(() => {
    if (!options) return;
    const before = was.current?.id === sessionId ? was.current.streaming : !!getLiveRun(sessionId);
    was.current = { id: sessionId, streaming };
    const began = streaming && !before;
    if (began || ((streaming || stopped) && turns.get(sessionId)?.prompts !== prompts)) turns.set(sessionId, { prompts, options });
  }, [sessionId, options, prompts, streaming, stopped]);
  const turn = turns.get(sessionId);
  return stopped && turn?.prompts === prompts ? changedOptions(turn.options, options) : [];
}
