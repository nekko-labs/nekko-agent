// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ProgramChatQuestions, programChatsWaiting } from './ProgramChatQuestions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const question = (callId: string, askedAt: number) => ({ callId, askedAt, questions: [{ id: 'q1', question: 'Merge it now?', options: [{ label: 'Merge' }, { label: 'Wait' }] }] });
const approval = { call: { id: 'c_a', name: 'bash', input: { command: 'git push' } }, reason: 'Pushes to the remote', severity: 'medium', requestedAt: 5 };

let pending: Record<string, unknown> = {};
let fire: (e: unknown) => void = () => {};
let root: Root;
let host: HTMLElement;
const answerQuestion = vi.fn(async (id: string) => { delete pending[id]; return true; });
const approveTool = vi.fn(async (id: string) => { delete pending[id]; });

const mount = async () => { await act(async () => { root.render(<ProgramChatQuestions />); }); };
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim().startsWith(label));

beforeEach(() => {
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  pending = {};
  window.nekko = {
    pendingInput: async () => ({ ...pending }),
    onAgentEvent: (cb: typeof fire) => { fire = cb; return () => {}; },
    answerQuestion, approveTool,
  } as never;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe('questions from chats another program started (#6333)', () => {
  it('leaves out the chats the Agents list has, and puts the longest wait first', () => {
    const waits = programChatsWaiting({
      mine: { sessionId: 'mine', question: question('a', 1) },
      late: { sessionId: 'late', apiCreated: true, question: question('b', 9) },
      early: { sessionId: 'early', apiCreated: true, approval },
    } as never);
    expect(waits.map((w) => w.sessionId)).toEqual(['early', 'late']);
  });

  it('draws nothing when nothing waits, then names the chat that asks', async () => {
    await mount();
    expect(host.innerHTML).toBe('');
    pending = { bot: { sessionId: 'bot', apiCreated: true, title: '#6315 Review fixes', question: question('c_q', 1) } };
    await act(async () => fire({ type: 'question', sessionId: 'bot' }));
    expect(host.textContent).toContain('#6315 Review fixes');
    expect(host.textContent).toContain('Merge it now?');
  });

  it('sends the answer to that chat and then leaves', async () => {
    pending = { bot: { sessionId: 'bot', apiCreated: true, title: 'Bot', question: question('c_q', 1) } };
    await mount();
    await act(async () => host.querySelector<HTMLElement>('[role=radio], [role=option], [role=checkbox]')!.click());
    await act(async () => button('Send')!.click());
    expect(answerQuestion).toHaveBeenCalledWith('bot', 'c_q', [{ questionId: 'q1', labels: ['Merge'], note: undefined }]);
    expect(host.innerHTML).toBe('');
  });

  it('answers an approval', async () => {
    pending = { bot: { sessionId: 'bot', apiCreated: true, title: 'Bot', approval } };
    await mount();
    await act(async () => button('Deny')!.click());
    expect(approveTool.mock.calls[0]!.slice(0, 3)).toEqual(['bot', 'c_a', false]);
    expect(host.innerHTML).toBe('');
  });
});
