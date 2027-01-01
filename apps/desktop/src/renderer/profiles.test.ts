import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { AppSettings, Profile, SessionSummary } from '@nekko-agent/shared';
import { activeProfile, centreSquare, DEFAULT_PROFILE, deleteProfileWords, moveChatsToProfile, profileOfChat, profileStatusLine, profilesOf, undoMove } from './profiles.js';
import { useStore } from './store.js';
import { PROFILE_CATS, PROFILE_CAT_TRAITS, profileCat } from './profileCats.js';
import { profileShortcutIndex } from './components/profiles/profileDraft.js';
import { ProfileMark } from './components/profiles/ProfileMark.js';

const work: Profile = { id: 'p_work', name: 'Work', color: 2, icon: { kind: 'cat', id: 'tabler' }, createdAt: 1 };
const chat = (id: string, extra: Partial<SessionSummary> = {}) => ({ id, title: id, createdAt: 0, updatedAt: 0, messageCount: 1, ...extra }) as SessionSummary;

describe('profiles', () => {
  it('an install with none has one implicit Personal profile', () => {
    expect(profilesOf({} as AppSettings)).toEqual([DEFAULT_PROFILE]);
  });

  it('a chat with no profile, or a deleted one, belongs to the first', () => {
    const list = [DEFAULT_PROFILE, work];
    expect(profileOfChat(list, undefined).id).toBe('p_personal');
    expect(profileOfChat(list, 'p_gone').id).toBe('p_personal');
    expect(profileOfChat(list, 'p_work').id).toBe('p_work');
    expect(activeProfile({ profiles: list, activeProfileId: 'p_gone' } as AppSettings).id).toBe('p_personal');
  });

  it('Delete profile says what goes, or where the chats go before profiles have folders', () => {
    const list = [DEFAULT_PROFILE, work];
    expect(deleteProfileWords(work, list, 3, true)).toBe('Delete Work? Its 3 chats, settings, saved notes, skills, sign-ins, keys and connectors go with it, and its MCP servers stop. This cannot be undone.');
    expect(deleteProfileWords(work, list, 0, true)).toMatch(/^Delete Work\? Its settings, saved notes/);
    expect(deleteProfileWords(work, list, 1, false)).toBe('Delete Work? Its chat moves to Personal.');
    expect(deleteProfileWords(work, list, 0, false)).toBe('Delete Work? It has no chats.');
  });

  it('says what a profile needs in words, counting top-level live chats only', () => {
    const chats = [chat('a'), chat('b'), chat('c', { parentSessionId: 'a' }), chat('d', { archivedAt: 1 })];
    expect(profileStatusLine(chats, new Set(['a', 'c', 'd']), { b: { approval: {} } as never })).toEqual({ text: '1 needs you · 1 working', needsYou: 1 });
    expect(profileStatusLine([], new Set(), {}).text).toBe('Idle');
  });

  it('Move to profile goes through the daemon, and Undo moves each chat back with what it dropped', async () => {
    const moved = { profileId: 'p_work', moved: [
      { id: 'a', from: 'p_personal', dropped: { workspaceId: 'w1' } },
      { id: 'b', from: 'p_personal', dropped: {} },
    ] };
    const moveSessions = vi.fn().mockResolvedValue(moved);
    vi.stubGlobal('window', { nekko: { moveSessions } });
    const refreshSessions = vi.fn(async () => {});
    const pushToast = vi.fn(() => 't');
    const prev = useStore.getState();
    useStore.setState({ refreshSessions, pushToast, settings: { profiles: [DEFAULT_PROFILE, work] } as AppSettings });
    try {
      expect(await moveChatsToProfile(['a'], 'p_work', { undo: true })).toEqual(moved);
      expect(moveSessions).toHaveBeenCalledWith(['a'], 'p_work');
      expect(refreshSessions).toHaveBeenCalled();
      const [kind, words, opts] = pushToast.mock.calls[0] as unknown as [string, string, { action: { label: string } }];
      expect([kind, words, opts.action.label]).toEqual(['info', 'Moved the chat to Work. Add its folders and connectors again there.', 'Undo']);
      await undoMove(moved);
      expect(moveSessions).toHaveBeenLastCalledWith(['a', 'b'], 'p_personal', { restore: { a: { workspaceId: 'w1' }, b: {} } });
      moveSessions.mockRejectedValueOnce(new Error('Stop the chat before moving it to another profile.'));
      expect(await moveChatsToProfile(['a'], 'p_work')).toBeNull();
      expect(pushToast).toHaveBeenLastCalledWith('error', 'Stop the chat before moving it to another profile.');
    } finally {
      useStore.setState({ refreshSessions: prev.refreshSessions, pushToast: prev.pushToast, settings: prev.settings });
      vi.unstubAllGlobals();
    }
  });

  it('crops the centred square of a picture', () => {
    expect(centreSquare(400, 200)).toEqual({ x: 100, y: 0, side: 200 });
    expect(centreSquare(120, 300)).toEqual({ x: 0, y: 90, side: 120 });
  });

  it('switches with a bare digit in the open window, never with a chord the wall owns', () => {
    const k = (o: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, key: '', ...o });
    expect(profileShortcutIndex(k({ key: '2' }))).toBe(1);
    expect(profileShortcutIndex(k({ key: '9' }))).toBe(8);
    expect(profileShortcutIndex(k({ ctrlKey: true, key: '2' }))).toBeNull();
    expect(profileShortcutIndex(k({ ctrlKey: true, shiftKey: true, key: '1' }))).toBeNull();
    expect(profileShortcutIndex(k({ key: '0' }))).toBeNull();
  });

  it('has 12 cats of its own, each with a name, a trait and something in the profile colour', () => {
    expect(PROFILE_CATS).toHaveLength(12);
    for (const key of ['id', 'name', 'trait'] as const) expect(new Set(PROFILE_CATS.map((c) => c[key])).size, key).toBe(12);
    for (const c of PROFILE_CATS) {
      expect(c.layers.some((l) => l.color === 'tint'), c.id).toBe(true);
      expect(PROFILE_CAT_TRAITS, c.id).toContain(c.trait);
    }
  });

  it('draws the cat an older icon became, and the first cat for an unknown one', () => {
    const old = PROFILE_CATS.flatMap((c) => c.was);
    expect(new Set(old).size).toBe(old.length);
    expect(old).toHaveLength(18);
    for (const c of PROFILE_CATS) for (const id of c.was) expect(profileCat(id)).toBe(c);
    expect(profileCat('from-a-newer-version')).toBe(PROFILE_CATS[0]);
  });

  it('keeps the drawing the same on desktop, iPhone and Android', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    execFileSync(process.execPath, [`${root}scripts/build-profile-cats.mjs`, '--check']);
  });

  it('draws only an image the app could have made', () => {
    const img = (dataUrl: string) => renderToStaticMarkup(React.createElement(ProfileMark, { profile: { ...work, icon: { kind: 'image', dataUrl } } }));
    expect(img('data:image/webp;base64,AAAA')).toContain('<img');
    expect(img('javascript:alert(1)')).not.toContain('<img');
    expect(img('data:image/svg+xml;base64,AAAA')).not.toContain('<img');
  });
});
