// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStore } from '../store';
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
const initial = useStore.getState();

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
afterEach(() => { act(() => root.unmount()); host.remove(); useStore.setState(initial, true); vi.clearAllMocks(); });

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

  it.each(['pickFolder', 'connectRepo'] as const)('completes %s on the waiting chat before answering', async (kind) => {
    const folder = { id: 'added', path: '/projects/added', name: 'added' };
    const repo = { provider: 'github', fullName: 'org/added', cloneUrl: 'https://github.com/org/added.git', webUrl: '', description: '' };
    const getSession = vi.fn(async () => ({ id: 'bot', workspaceId: 'main', supportingWorkspaceIds: ['keep'] }));
    const pickFolder = vi.fn(async () => folder.path);
    const cloneRepo = vi.fn(async () => ({ folderId: folder.id, path: folder.path }));
    const listRepos = vi.fn(async () => ({ repos: [repo], providers: [{ kind: 'github' }] }));
    const setSessionWorkspace = vi.fn(async () => null);
    const setSessionSupportingWorkspaces = vi.fn(async () => ({ id: 'bot', workspaceId: 'main', supportingWorkspaceIds: ['keep', folder.id] }));
    Object.assign(window.nekko, {
      getSession, pickFolder, cloneRepo, listRepos, setSessionWorkspace, setSessionSupportingWorkspaces,
      addWorkspaceByPath: async () => [folder],
    });
    useStore.setState({
      settings: { workspaces: [folder], connectors: [{ kind: 'github', connected: true }], repoCloneDir: '/projects' },
      setActiveProject: () => {}, refreshSessions: async () => {}, refreshSettings: async () => {},
    } as never);
    pending = { bot: { sessionId: 'bot', apiCreated: true, question: {
      callId: 'c_q', askedAt: 1, questions: [{ id: 'q1', question: 'What should I use?', options: [{ label: 'Add it', action: { kind } }] }],
    } } };
    await mount();
    await act(async () => button('Add it')!.click());
    expect(answerQuestion).not.toHaveBeenCalled();
    await act(async () => button(kind === 'pickFolder' ? 'Choose folder' : 'Choose repository')!.click());
    if (kind === 'connectRepo') {
      await act(async () => { await vi.waitFor(() => expect(listRepos).toHaveBeenCalled()); });
      expect(answerQuestion).not.toHaveBeenCalled();
      await act(async () => button(repo.fullName)!.click());
      expect(cloneRepo).toHaveBeenCalledWith(expect.objectContaining({ fullName: repo.fullName }), { sessionId: 'bot' });
    } else {
      expect(pickFolder).toHaveBeenCalledOnce();
    }
    expect(getSession).toHaveBeenCalledWith('bot', { pictures: 'refs' });
    expect(setSessionWorkspace).toHaveBeenCalledWith('bot', 'main');
    expect(setSessionSupportingWorkspaces).toHaveBeenCalledWith('bot', ['keep', folder.id]);
    expect(setSessionSupportingWorkspaces).toHaveBeenCalledBefore(answerQuestion);
    expect(answerQuestion).toHaveBeenCalledWith('bot', 'c_q', [{ questionId: 'q1', labels: ['Add it'], note: expect.stringContaining(folder.path) }]);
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
