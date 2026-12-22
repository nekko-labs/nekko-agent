import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizeSession, type Session } from '@nekko-agent/shared';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});

const confirmation = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('./components/DeleteConfirmation.js', () => ({ confirmDeletion: confirmation }));
const stillWorking = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock('./components/SubagentsWorkingDialog.js', () => ({ showSubagentsWorking: stillWorking }));
const { useStore } = await import('./store.js');
const session: Session = { id: 's_test', title: 'Test chat', createdAt: 1, updatedAt: 1, messages: [{ id: 'm1', role: 'user', content: 'Fix the login bug', createdAt: 1 }] };
const draft: Session = { id: 's_draft', title: 'New chat', createdAt: 1, updatedAt: 1, messages: [] };
const drafts = vi.hoisted(() => ({ map: {} as Record<string, { text: string; images: string[]; videos: string[]; paths: string[]; savedAt: number }> }));
vi.mock('./composerDrafts.js', () => ({
  loadDraft: (id: string) => drafts.map[id] ?? null,
  clearDraft: (id: string) => { delete drafts.map[id]; },
}));

beforeEach(() => {
  useStore.setState({
    settings: { showTips: true, completionTipSeen: false } as never, archiveTipSessionId: null,
    sessions: [summarizeSession(session)], activeSessionId: session.id,
    workspaces: [{ id: 'ws_test', anchor: { kind: 'chat', refId: session.id }, root: { id: 'pane_test', kind: 'chat', refId: session.id }, activePaneId: 'pane_test' }],
    activeWorkspaceId: 'ws_test', toasts: [],
  });
  confirmation.mockResolvedValue(true);
  vi.useFakeTimers();
});

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

function engine(saved: Session | null, running: string[] = []) {
  window.nekko = {
    runningSessions: vi.fn().mockResolvedValue(running),
    pendingInput: vi.fn().mockResolvedValue({}),
    abortChat: vi.fn().mockResolvedValue(undefined),
    updateSettings: vi.fn().mockResolvedValue({ showTips: true, completionTipSeen: true }),
    setSessionOptions: vi.fn().mockResolvedValue(saved),
    listSessionSummaries: vi.fn().mockResolvedValue([summarizeSession(saved ?? session)]),
  } as unknown as typeof window.nekko;
}

describe('deleting an open chat', () => {
  it('does not call deletion APIs when confirmation is cancelled', async () => {
    engine(session);
    confirmation.mockResolvedValue(false);
    await useStore.getState().deleteChatForever(session.id);
    expect(window.nekko.abortChat).not.toHaveBeenCalled();
    expect(useStore.getState().workspaces).toHaveLength(1);
  });
  function deletion(fail = false) {
    window.nekko = {
      abortChat: vi.fn().mockResolvedValue(undefined),
      deleteSession: fail ? vi.fn().mockRejectedValue(new Error('disk error')) : vi.fn().mockResolvedValue(undefined),
      listSessionSummaries: vi.fn().mockResolvedValue(fail ? [summarizeSession(session)] : []),
    } as unknown as typeof window.nekko;
  }

  it('stops the run and removes the anchored workspace after successful deletion', async () => {
    deletion();
    await useStore.getState().deleteChatForever(session.id);
    expect(window.nekko.abortChat).toHaveBeenCalledWith(session.id);
    expect(window.nekko.deleteSession).toHaveBeenCalledWith(session.id);
    expect(vi.mocked(window.nekko.abortChat).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(window.nekko.deleteSession).mock.invocationCallOrder[0]);
    expect(useStore.getState().workspaces).toEqual([]);
    expect(useStore.getState().activeSessionId).toBeNull();
    expect(useStore.getState().sessions).toEqual([]);
  });

  it('removes only the deleted chat pane from another workspace', async () => {
    deletion();
    const terminal = { id: 'term-pane', kind: 'terminal' as const, refId: 'term-1' };
    useStore.setState({ workspaces: [{
      id: 'ws_other', anchor: { kind: 'terminal', refId: 'term-1' }, activePaneId: 'pane_test',
      root: { id: 'split', dir: 'row', sizes: [0.5, 0.5], children: [terminal, { id: 'pane_test', kind: 'chat', refId: session.id }] },
    }], activeWorkspaceId: 'ws_other' });
    await useStore.getState().deleteChatForever(session.id);
    expect(useStore.getState().workspaces[0]).toMatchObject({ root: terminal, activePaneId: terminal.id });
    expect(useStore.getState().activeWorkspaceId).toBe('ws_other');
  });

  it("names the sub-agents in the question and closes their windows with the parent's", async () => {
    deletion();
    const kid: Session = { id: 's_kid', title: 'Fix the build', parentSessionId: session.id, createdAt: 2, updatedAt: 2, messages: [] };
    const grandkid: Session = { ...kid, id: 's_grandkid', parentSessionId: kid.id };
    const other: Session = { ...session, id: 's_other' };
    const pane = (id: string) => ({ id: `pane_${id}`, kind: 'chat' as const, refId: id });
    useStore.setState({
      sessions: [session, kid, grandkid, other].map(summarizeSession),
      workspaces: [{ id: 'ws_kid', anchor: { kind: 'chat', refId: kid.id }, root: pane(kid.id), activePaneId: 'pane_s_kid' },
        { id: 'ws_other', anchor: { kind: 'chat', refId: other.id }, activePaneId: 'pane_s_other',
          root: { id: 'split', dir: 'row', sizes: [0.5, 0.5], children: [pane(other.id), pane(grandkid.id)] } }],
      activeWorkspaceId: 'ws_kid', activeSessionId: kid.id,
    });
    vi.mocked(window.nekko.listSessionSummaries).mockResolvedValue([summarizeSession(other)]);
    await useStore.getState().deleteChatForever(session.id);
    expect(confirmation).toHaveBeenLastCalledWith(expect.stringContaining('its 2 sub-agents'));
    expect(window.nekko.deleteSession).toHaveBeenCalledOnce();
    expect(useStore.getState().workspaces).toMatchObject([{ id: 'ws_other', root: pane(other.id) }]);
    expect(useStore.getState().activeSessionId).toBe(other.id);
  });

  it('preserves open panes and reports failed deletion', async () => {
    deletion(true);
    await useStore.getState().deleteChatForever(session.id);
    expect(useStore.getState().workspaces).toHaveLength(1);
    expect(useStore.getState().activeSessionId).toBe(session.id);
    expect(useStore.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: expect.stringContaining('disk error') });
  });

  it('Close only removes the pane and preserves the session', () => {
    engine(session);
    useStore.getState().closePane('pane_test');
    expect(useStore.getState().sessions).toHaveLength(1);
    expect(window.nekko.abortChat).not.toHaveBeenCalled();
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
  });
});

describe('restoring an archived chat', () => {
  it('opens one chat it restores, but a batch restore only returns it to the list', async () => {
    engine(session);
    useStore.setState({ workspaces: [], activeWorkspaceId: null, sessions: [summarizeSession({ ...session, archivedAt: 123 })] });
    await useStore.getState().restoreChat(session.id, false);
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith(session.id, { archivedAt: null });
    expect(useStore.getState().sessions[0].archivedAt).toBeUndefined();
    expect(useStore.getState().workspaces).toEqual([]);
    await useStore.getState().restoreChat(session.id);
    expect(useStore.getState().workspaces.some((ws) => allChatRefs(ws.root).includes(session.id))).toBe(true);
  });
});

function allChatRefs(node: unknown): string[] {
  const n = node as { kind?: string; refId?: string; children?: unknown[] };
  return n.children ? n.children.flatMap(allChatRefs) : n.kind === 'chat' && n.refId ? [n.refId] : [];
}

describe('archiving a workspace', () => {
  it('reserves the first tip across concurrent successful archives', async () => {
    engine({ ...session, archivedAt: 123 });
    let finish!: (settings: Awaited<ReturnType<typeof window.nekko.updateSettings>>) => void;
    vi.mocked(window.nekko.updateSettings).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = useStore.getState().archiveChat(session.id);
    await vi.waitFor(() => expect(window.nekko.updateSettings).toHaveBeenCalledOnce());
    await useStore.getState().archiveChat('s_other');
    expect(window.nekko.updateSettings).toHaveBeenCalledOnce();
    finish({ ...useStore.getState().settings!, showTips: true, completionTipSeen: true });
    await first;
    expect(useStore.getState().archiveTipSessionId).toBe(session.id);
  });
  it('keeps the tip eligible if saving the seen preference fails', async () => {
    engine({ ...session, archivedAt: 123 });
    vi.mocked(window.nekko.updateSettings).mockRejectedValueOnce(new Error('disk error'));
    await useStore.getState().archiveChat(session.id);
    expect(useStore.getState().archiveTipSessionId).toBeNull();
    expect(useStore.getState().settings?.completionTipSeen).toBe(false);
    expect(useStore.getState().toasts.at(-1)?.kind).toBe('success');
  });
  it.each([{ showTips: false }, { showTips: true, completionTipSeen: true }])('does not replay disabled or seen tips (%j)', async (settings) => {
    engine({ ...session, archivedAt: 123 });
    useStore.setState({ settings: settings as never });
    await useStore.getState().archiveChat(session.id);
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    expect(useStore.getState().archiveTipSessionId).toBeNull();
  });
  it('retains archived chats in the summaries used by Archived', async () => {
    engine({ ...session, archivedAt: 123 });
    await useStore.getState().archiveWorkspace('ws_test');
    expect(useStore.getState().workspaces).toEqual([]);
    expect(useStore.getState().sessions[0].archivedAt).toBe(123);
    expect(useStore.getState().archiveTipSessionId).toBe(session.id);
    expect(window.nekko.updateSettings).toHaveBeenCalledWith({ completionTipSeen: true });
    expect(useStore.getState().toasts.at(-1)?.kind).toBe('success');
  });

  it.each([session, null])('does not close or announce the archive when the engine did not save it (%j)', async (saved) => {
    engine(saved);
    await useStore.getState().archiveWorkspace('ws_test');
    expect(useStore.getState().workspaces).toHaveLength(1);
    expect(useStore.getState().archiveTipSessionId).toBeNull();
    expect(window.nekko.updateSettings).not.toHaveBeenCalled();
    expect(useStore.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: expect.stringContaining('engine did not save the archive') });
  });
});

describe('archiving a chat whose sub-agent is still working', () => {
  const kid: Session = { id: 's_kid', title: 'Fix the build', parentSessionId: session.id, createdAt: 2, updatedAt: 2, messages: [] };
  beforeEach(() => { stillWorking.mockReset().mockResolvedValue(null); });

  it('names the sub-agent in a popup and neither stops nor archives anything', async () => {
    engine({ ...session, archivedAt: 123 }, [kid.id]);
    useStore.setState({ sessions: [summarizeSession(session), summarizeSession(kid)] });
    await useStore.getState().archiveChat(session.id);
    expect(stillWorking).toHaveBeenCalledWith([expect.objectContaining({ id: kid.id, title: 'Fix the build' })]);
    expect(window.nekko.abortChat).not.toHaveBeenCalled();
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
    expect(useStore.getState().workspaces).toHaveLength(1);
  });

  it('archives once the sub-agent has finished', async () => {
    engine({ ...session, archivedAt: 123 });
    useStore.setState({ sessions: [summarizeSession(session), summarizeSession(kid)] });
    await useStore.getState().archiveChat(session.id);
    expect(stillWorking).not.toHaveBeenCalled();
    expect(window.nekko.setSessionOptions).toHaveBeenCalledWith(session.id, { archivedAt: expect.any(Number) });
  });

  it("closes a finished sub-agent's window with its parent, and leaves other chats open", async () => {
    const old: Session = { ...session, id: 's_old', title: 'Another chat' };
    engine({ ...session, archivedAt: 123 });
    vi.mocked(window.nekko.listSessionSummaries).mockResolvedValue([summarizeSession({ ...session, archivedAt: 123 }), summarizeSession(old)]);
    const pane = (id: string) => ({ id: `pane_${id}`, kind: 'chat' as const, refId: id });
    useStore.setState({
      sessions: [summarizeSession(session), summarizeSession(kid), summarizeSession(old)],
      workspaces: [{ id: 'ws_test', anchor: { kind: 'chat', refId: session.id }, activePaneId: 'pane_s_test',
        root: { id: 'split', dir: 'row', sizes: [0.5, 0.5], children: [pane(session.id), pane(kid.id)] } },
      { id: 'ws_old', anchor: { kind: 'chat', refId: old.id }, root: pane(old.id), activePaneId: 'pane_s_old' }],
      activeWorkspaceId: 'ws_test',
    });
    await useStore.getState().archiveChat(session.id);
    expect(useStore.getState().workspaces.map((w) => w.id)).toEqual(['ws_old']);
  });

  it('does not stop a chat that resumed before Mark done in Next up', async () => {
    engine(session, [session.id]);
    await useStore.getState().archiveChat(session.id, true);
    expect(window.nekko.abortChat).not.toHaveBeenCalled();
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
  });

  it('archives nothing when it cannot tell what is running', async () => {
    engine({ ...session, archivedAt: 123 });
    vi.mocked(window.nekko.runningSessions).mockRejectedValue(new Error('engine away'));
    await useStore.getState().archiveChat(session.id);
    expect(window.nekko.abortChat).not.toHaveBeenCalled();
    expect(useStore.getState().toasts.at(-1)).toMatchObject({ kind: 'error' });
  });
});

describe('archiving a draft chat', () => {
  beforeEach(() => {
    drafts.map = {};
    confirmation.mockClear();
    useStore.setState({
      sessions: [summarizeSession(draft)], activeSessionId: draft.id,
      workspaces: [{ id: 'ws_draft', anchor: { kind: 'chat', refId: draft.id }, root: { id: 'pane_draft', kind: 'chat', refId: draft.id }, activePaneId: 'pane_draft' }],
      activeWorkspaceId: 'ws_draft',
    });
    window.nekko = {
      abortChat: vi.fn().mockResolvedValue(undefined),
      setSessionOptions: vi.fn(),
      deleteSession: vi.fn().mockResolvedValue(undefined),
      listSessionSummaries: vi.fn().mockResolvedValue([]),
    } as unknown as typeof window.nekko;
  });

  it('only counts a chat nothing has been sent in, and never a subagent, task or training chat', async () => {
    const { isDraftChat } = await import('./store.js');
    const of = (s: Partial<Session>) => [summarizeSession({ ...draft, ...s })];
    expect(isDraftChat(of({}), draft.id)).toBe(true);
    expect(isDraftChat([summarizeSession(session)], session.id)).toBe(false);
    expect(isDraftChat(of({ archivedAt: 5 }), draft.id)).toBe(false);
    expect(isDraftChat(of({ parentSessionId: 'p' }), draft.id)).toBe(false);
    expect(isDraftChat(of({ taskId: 't' }), draft.id)).toBe(false);
    expect(isDraftChat(of({ trainingRunId: 'r' }), draft.id)).toBe(false);
    expect(isDraftChat(of({}), 'missing')).toBe(false);
  });

  it('deletes it without asking instead of archiving it', async () => {
    await useStore.getState().archiveChat(draft.id);
    expect(confirmation).not.toHaveBeenCalled();
    expect(window.nekko.setSessionOptions).not.toHaveBeenCalled();
    expect(window.nekko.deleteSession).toHaveBeenCalledWith(draft.id);
    expect(useStore.getState().workspaces).toEqual([]);
    expect(useStore.getState().sessions).toEqual([]);
  });

  it('asks first when unsent text is waiting in its composer, and keeps it on cancel', async () => {
    drafts.map[draft.id] = { text: 'half a prompt', images: [], videos: [], paths: [], savedAt: 1 };
    confirmation.mockResolvedValue(false);
    await useStore.getState().archiveChat(draft.id);
    expect(confirmation).toHaveBeenCalledOnce();
    expect(window.nekko.deleteSession).not.toHaveBeenCalled();
    expect(useStore.getState().workspaces).toHaveLength(1);
    expect(drafts.map[draft.id]?.text).toBe('half a prompt');
  });

  it('clears the parked composer text once the chat is deleted', async () => {
    drafts.map[draft.id] = { text: 'half a prompt', images: [], videos: [], paths: [], savedAt: 1 };
    await useStore.getState().archiveChat(draft.id);
    expect(window.nekko.deleteSession).toHaveBeenCalledWith(draft.id);
    expect(drafts.map[draft.id]).toBeUndefined();
  });
});
