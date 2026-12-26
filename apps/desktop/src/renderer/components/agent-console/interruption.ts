import { CHATGPT_SIGN_IN_REQUIRED } from '../providers/chatGptSignIn.js';
import { isContextOverflowError, isUsageLimitFailure, lastReplyInterrupted, type AgentEvent, type ChatMessage, type ProviderConfig, type ProviderKind, type Session } from '@nekko-agent/shared';
import { accountIdentity, familyOf, identityLine } from '../../providerAccounts.js';
import type { ToastContext } from '../../store.js';
import { tx, msg } from '../../texts.js';

/** Only attribute a usage-limit error to the turn that reported it, never the current picker. */
export function usageLimitToastContext(
  error: Extract<AgentEvent, { type: 'error' }>, providers: ProviderConfig[], at = Date.now(),
): ToastContext | undefined {
  if (!isUsageLimitFailure(error.message)) return undefined;
  const providerId = error.providerId;
  const provider = providerId ? providers.find((p) => p.id === providerId) : undefined;
  if (!provider) return { at, providerId };
  const label = provider.kind === 'claude-code'
    ? `${familyOf(provider).name} · ${identityLine(accountIdentity(provider))}`
    : provider.label?.trim();
  return { at, providerId, label };
}

/**
 * The notice for a reply the chat found already cut off in its transcript: the
 * app was closed or the host restarted while it ran, so no `error` event ever
 * reached the pane (see `lastReplyInterrupted`).
 */
export const PERSISTED_INTERRUPTION = msg('This reply was interrupted before it finished.');

/**
 * `signInName` names who refused the sign-in ("Claude Code", "ChatGPT"), so a
 * signed-out notice says what to fix instead of repeating the raw error.
 */
export function describeInterruption(message: string, canContinue: boolean, signInName?: string, providerKind?: ProviderKind) {
  const paused = message === 'Stopped';
  const interrupted = message === PERSISTED_INTERRUPTION;
  const overflow = !paused && !interrupted && isContextOverflowError(message);
  const detail = paused
    ? tx('You stopped this reply.')
    : interrupted
      ? tx(PERSISTED_INTERRUPTION)
      : overflow
        ? tx("The conversation outgrew the model's context window. Nekko Agent compacts it and carries on by itself; this stays only if that could not happen.")
        : /^terminated\.?$/i.test(message.trim())
          ? tx('The response stream ended unexpectedly. The provider did not report a specific cause.')
          : message;
  // Nothing went wrong, so the way on is Continue rather than Retry.
  const continues = paused || interrupted;
  const authError = message === CHATGPT_SIGN_IN_REQUIRED || (providerKind === 'chatgpt'
    // Preserve notices saved by older builds for an actual 401, not prose from outages.
    ? /^chatgpt 401:/i.test(message)
    : isAuthError(message));
  const signInExpired = !paused && !interrupted && !overflow && authError;
  const reason = signInExpired ? signInExpiredReason(signInName) : detail;
  return {
    // A stop the user asked for, and a run the app's own restart cut off, are
    // not failures and do not wear the failure colour.
    paused: continues || overflow,
    continues,
    signInExpired,
    needsFolder: isFolderNeeded(message),
    reason,
    title: paused ? tx('Reply paused') : interrupted ? tx('Reply interrupted') : overflow ? tx('Out of context') : signInExpired ? tx('Sign-in expired') : tx('Reply failed'),
    detail: `${reason} ${continues
      ? canContinue ? tx('The work so far is saved; Continue picks up from here.') : tx('Nothing was written yet; Continue sends your message again.')
      : canContinue ? tx('The work so far is saved; Retry picks up from here.') : tx('No resumable progress was saved. Retry uses the saved conversation.')}`,
  };
}

/**
 * What "Ask parent to resume" sends the parent of a Claude Code subagent that
 * stopped: only the parent's Claude Code can wake it, so the subagent's own
 * chat never retries (it is a copy to watch).
 */
export function subagentResumeRequest(title: string | undefined, failure: string): string {
  const name = title?.trim() ? `The subagent "${title.trim()}"` : 'A subagent';
  return `${name} stopped before it finished: ${failure.trim()}\n\nResume it so it carries on from where it stopped.`;
}

/**
 * Whether a failed reply was refused for its credentials (an expired or revoked
 * sign-in, a bad key), which only signing in again fixes. Providers report it as
 * "<provider> 401: {...}" with codes like token_expired or invalid_api_key;
 * Claude Code as "Claude Code is not signed in ..." (its authentication_failed,
 * crates/nekko-harness/src/map.rs) or its own "Not logged in · Please run /login".
 */
export function isAuthError(message: string): boolean {
  return /\b401\b|unauthori[sz]ed|token_expired|invalid_api_key|authentication_(error|failed)|sign(ing)? in again|\bnot (signed|logged) in\b|please run \/login/i.test(message);
}

/** Whether a reply never started because its chat has no folder: agent apps, Claude's own included, run in one. */
export function isFolderNeeded(message: string): boolean {
  return /needs a workspace folder to run in/i.test(message);
}

/** What a signed-out notice says, in place of the provider's raw error. */
export function signInExpiredReason(name?: string): string {
  return tx('{name} is signed out, or its sign-in expired. Sign in again, then retry.', { name: name?.trim() || tx('This provider') });
}

/** Only retire an inferred transcript warning; real errors remain until dismissed. */
export function reconcileInterruptionNotice(notice: string | null, interrupted: boolean): string | null {
  return notice === PERSISTED_INTERRUPTION && !interrupted ? null : notice;
}


/** The saved failure of the turn that ended this transcript; anything newer retires it. */
export function savedTurnFailure(session: Pick<Session, 'messages' | 'turnFailure'>): string | null {
  const failure = session.turnFailure;
  return failure && failure.afterMessageId === session.messages.at(-1)?.id ? failure.message : null;
}

/** A held reply means the final transcript is still loading; the record is stale. */
export function shouldShowPersistedInterruption(history: ChatMessage[], streaming: boolean, awaitingTranscript: boolean, awaitingQuestion = false): boolean {
  return !streaming && !awaitingTranscript && !awaitingQuestion && lastReplyInterrupted(history);
}

/**
 * A usage limit's reset time for the Continue button: the time alone today,
 * with the weekday within a week, with the date after that.
 */
export function formatResetTime(at: number, now: number, locale?: string): string {
  const time = new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time;
  const day = at - now < 6 * 24 * 60 * 60_000
    ? new Date(at).toLocaleDateString(locale, { weekday: 'short' })
    : new Date(at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return `${day} ${time}`;
}
