import React, { useCallback, useEffect, useRef, useState } from 'react';
import { parseSystemPermissionAsk, parseWebTaskAsk, type AgentEvent, type PendingInput } from '@nekko-agent/shared';
import { environmentActions } from '../environmentActions.js';
import { useStore } from '../store.js';
import { tx } from '../texts.js';
import { ApprovalBar } from './agent-console/ApprovalBar.js';
import { decideApproval, decideWebTask, type ApprovalScope } from './agent-console/approval-decision.js';
import { SecretBox } from './agent-console/SecretBox.js';
import type { WebTaskChoice } from './agent-console/WebTaskCard.js';
import { Group } from './primitives/index.js';
import { QuestionCard } from './QuestionCard.js';

const CHANGES = new Set<AgentEvent['type']>([
  'question', 'question_resolved', 'tool_approval_required', 'approval_resolved', 'secret_request', 'secret_resolved', 'tool_result', 'done', 'error',
]);

const askedAt = (w: PendingInput) => w.question?.askedAt ?? w.approval?.requestedAt ?? w.secret?.requestedAt ?? 0;

/** Chats another program started that wait on a person, the longest wait first. */
export function programChatsWaiting(pending: Record<string, PendingInput>): PendingInput[] {
  return Object.values(pending)
    .filter((w) => w.apiCreated === true && (w.question || w.approval || w.secret))
    .sort((a, b) => askedAt(a) - askedAt(b));
}

/**
 * What chats started by another program (a pull request bot on the API
 * server) ask, answered here because no chat list shows them (#6333).
 * Nothing waiting draws nothing.
 */
export function ProgramChatQuestions({ className = '' }: { className?: string }) {
  const [waits, setWaits] = useState<PendingInput[]>([]);
  const reading = useRef(0);
  const read = useCallback(async () => {
    const turn = ++reading.current;
    const pending = await window.nekko.pendingInput().catch(() => null);
    // A failed read keeps what is on screen; a later read wins over an earlier one.
    if (pending && turn === reading.current) setWaits(programChatsWaiting(pending));
  }, []);

  useEffect(() => {
    const refresh = () => { void read(); };
    refresh();
    const off = window.nekko.onAgentEvent((e) => { if (CHANGES.has(e.type)) refresh(); });
    window.addEventListener('focus', refresh);
    return () => { reading.current++; off(); window.removeEventListener('focus', refresh); };
  }, [read]);

  if (!waits.length) return null;
  return (
    <Group title={tx('Waiting for your answer')} meta={tx('From chats another program started')} className={className} data-program-questions>
      <ul className="space-y-4">
        {waits.map((w) => (
          <li key={w.sessionId} data-program-question={w.sessionId}>
            <p className="mb-1 truncate text-sm" title={w.title}>{w.title?.trim() || tx('Untitled chat')}</p>
            <Ask wait={w} onAnswered={read} />
          </li>
        ))}
      </ul>
    </Group>
  );
}

function Ask({ wait, onAnswered }: { wait: PendingInput; onAnswered: () => Promise<void> }) {
  const { sessionId, question, approval, secret } = wait;

  const approve = async (ok: boolean, scope: ApprovalScope = 'once') => {
    if (!approval) return;
    const { name, id } = approval.call;
    // "Always allow this tool" adds to the chat's list, so it needs the list as it is now.
    const allowed = ok && scope === 'tool' ? (await window.nekko.getSession(sessionId))?.allowedMcpTools : undefined;
    const saved = await decideApproval(window.nekko, sessionId, id, ok, scope, { name, allowed });
    if (saved.settings) useStore.setState({ settings: saved.settings });
    await onAnswered();
  };
  const webTask = parseWebTaskAsk(approval?.webTask);
  const chooseWebTask = async (choice: WebTaskChoice) => {
    if (!approval || !webTask) return;
    const saved = await decideWebTask(window.nekko, sessionId, approval.call.id, choice, webTask, useStore.getState().settings?.webTaskDownloads);
    if (saved.settings) useStore.setState({ settings: saved.settings });
    await onAnswered();
  };
  const provide = async (callId: string, value: string | null) => {
    const ok = await window.nekko.provideSecret(sessionId, callId, value);
    await onAnswered();
    return ok;
  };

  return (
    <div className="space-y-2">
      {question && (
        <QuestionCard
          key={question.callId}
          request={question}
          actions={environmentActions(sessionId, async () => {
            // These chats are not in the session list. Read their current folders before each add.
            const chat = await window.nekko.getSession(sessionId, { pictures: 'refs' });
            if (!chat) throw new Error(tx('Could not open this chat.'));
            return chat;
          })}
          onAnswer={async (answers) => { await window.nekko.answerQuestion(sessionId, question.callId, answers); await onAnswered(); }}
          onSkip={async () => { await window.nekko.answerQuestion(sessionId, question.callId, []); await onAnswered(); }}
        />
      )}
      {approval && (
        <ApprovalBar
          docked
          approval={{ call: approval.call, reason: approval.reason, severity: approval.severity, webTask, systemPermission: parseSystemPermissionAsk(approval.systemPermission) }}
          onDecide={approve}
          onChooseWebTask={chooseWebTask}
        />
      )}
      {secret && <SecretBox key={secret.callId} request={secret} onProvide={(v) => provide(secret.callId, v)} onSkip={() => provide(secret.callId, null)} />}
    </div>
  );
}
