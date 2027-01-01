import { beforeEach, describe, expect, it, vi } from 'vitest';
import { marketToSkillDef, SKILLS, summarizeSession, type MarketplaceSkill, type Session } from '@nekko-agent/shared';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1280, addEventListener() {} };
});
const { useStore } = await import('./store.js');

const existing: Session = { id: 'chat_1', title: 'Chat', createdAt: 1, updatedAt: 1, messages: [], providerId: 'p', modelId: 'm' };
const created: Session = { ...existing, id: 'chat_new' };
const skill = marketToSkillDef({
  id: 'test-changelog', name: 'changelog', description: 'Write a changelog.', author: 'Nekko Labs', source: 'github',
  tier: 'community', category: 'Delivery', template: 'Write a changelog.', instructions: 'Write a changelog.',
} as MarketplaceSkill);

beforeEach(() => {
  window.nekko = {
    createSession: vi.fn().mockResolvedValue(created),
    listSessions: vi.fn().mockResolvedValue([]),
  } as unknown as typeof window.nekko;
  useStore.setState({
    sessions: [],
    activeSessionId: null,
    activeProjectId: null,
    activeSkillsBySession: {},
    draftBySession: {},
    composerInbox: null,
    view: 'skills',
  });
});

describe('Use in chat attaches a skill chip', () => {
  it('arms the skill on the active chat and keeps its draft', async () => {
    useStore.setState({ sessions: [summarizeSession(existing)], activeSessionId: existing.id, draftBySession: { [existing.id]: 'half-typed idea' } });
    const open = vi.spyOn(useStore.getState(), 'openChatPane').mockImplementation(() => {});
    try {
      await useStore.getState().attachSkillToChat(skill);
      expect(useStore.getState().activeSkillsBySession[existing.id]).toEqual([skill]);
      // No text routed to the composer: the draft stays exactly as typed.
      expect(useStore.getState().composerInbox).toBeNull();
      expect(useStore.getState().draftBySession[existing.id]).toBe('half-typed idea');
      expect(useStore.getState().view).toBe('command');
      expect(open).toHaveBeenCalledWith(existing.id);
      expect(window.nekko.createSession).not.toHaveBeenCalled();
    } finally { open.mockRestore(); }
  });

  it('opens a new chat first when there is no usable one', async () => {
    const open = vi.spyOn(useStore.getState(), 'openChatPane').mockImplementation(() => {});
    const refresh = vi.spyOn(useStore.getState(), 'refreshSessions').mockResolvedValue(undefined);
    try {
      await useStore.getState().attachSkillToChat(skill);
      expect(window.nekko.createSession).toHaveBeenCalled();
      expect(useStore.getState().activeSessionId).toBe(created.id);
      expect(useStore.getState().activeSkillsBySession[created.id]).toEqual([skill]);
      expect(useStore.getState().composerInbox).toBeNull();
    } finally { open.mockRestore(); refresh.mockRestore(); }
  });

  it('adds a second skill to the first instead of replacing it, and never twice', async () => {
    useStore.setState({ sessions: [summarizeSession(existing)], activeSessionId: existing.id });
    const other = { ...skill, id: 'other', name: 'other' };
    const open = vi.spyOn(useStore.getState(), 'openChatPane').mockImplementation(() => {});
    try {
      await useStore.getState().attachSkillToChat(skill);
      await useStore.getState().attachSkillToChat(other);
      await useStore.getState().attachSkillToChat(skill);
      expect(useStore.getState().activeSkillsBySession[existing.id]).toEqual([skill, other]);
      useStore.getState().removeActiveSkill(existing.id, skill.name);
      expect(useStore.getState().activeSkillsBySession[existing.id]).toEqual([other]);
    } finally { open.mockRestore(); }
  });

  it('routes the goal skill as /goal text, since it has no chip', async () => {
    useStore.setState({ sessions: [summarizeSession(existing)], activeSessionId: existing.id });
    const goal = SKILLS.find((s) => s.kind === 'goal')!;
    const open = vi.spyOn(useStore.getState(), 'openChatPane').mockImplementation(() => {});
    try {
      await useStore.getState().attachSkillToChat(goal);
      expect(useStore.getState().activeSkillsBySession[existing.id]).toBeUndefined();
      expect(useStore.getState().composerInbox).toEqual({ sessionId: existing.id, text: goal.template, run: false });
    } finally { open.mockRestore(); }
  });
});
