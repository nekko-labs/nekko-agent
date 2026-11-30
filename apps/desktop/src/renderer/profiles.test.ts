import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { AppSettings, Profile, SessionSummary } from '@nekko-agent/shared';
import { activeProfile, addProfilePatch, centreSquare, DEFAULT_PROFILE, deleteProfilePatch, moveChatsToProfile, profileOfChat, profileStatusLine, profilesOf } from './profiles.js';
import { PROFILE_CATS } from './profileCats.js';
import { profileShortcutIndex } from './components/profiles/ProfileSwitcher.js';
import { ProfileMark } from './components/profiles/ProfileMark.js';

const work: Profile = { id: 'p_work', name: 'Work', color: 2, icon: { kind: 'cat', id: 'tabler' }, createdAt: 1 };
const chat = (id: string, extra: Partial<SessionSummary> = {}) => ({ id, title: id, createdAt: 0, updatedAt: 0, messageCount: 1, ...extra }) as SessionSummary;

describe('profiles', () => {
  it('an install with none has one implicit Personal profile, and adding one writes it out', () => {
    expect(profilesOf({} as AppSettings)).toEqual([DEFAULT_PROFILE]);
    expect(addProfilePatch({} as AppSettings, work).profiles).toEqual([DEFAULT_PROFILE, work]);
  });

  it('a chat with no profile, or a deleted one, belongs to the first', () => {
    const list = [DEFAULT_PROFILE, work];
    expect(profileOfChat(list, undefined).id).toBe('p_personal');
    expect(profileOfChat(list, 'p_gone').id).toBe('p_personal');
    expect(profileOfChat(list, 'p_work').id).toBe('p_work');
    expect(activeProfile({ profiles: list, activeProfileId: 'p_gone' } as AppSettings).id).toBe('p_personal');
  });

  it('the last profile cannot be deleted, and deleting the active one moves the active', () => {
    expect(deleteProfilePatch({} as AppSettings, 'p_personal')).toBeNull();
    const s = { profiles: [DEFAULT_PROFILE, work], activeProfileId: 'p_work' } as AppSettings;
    expect(deleteProfilePatch(s, 'p_work')).toEqual({ profiles: [DEFAULT_PROFILE], activeProfileId: 'p_personal' });
    expect(deleteProfilePatch(s, 'p_personal')).toEqual({ profiles: [work] });
  });

  it('says what a profile needs in words, counting top-level live chats only', () => {
    const chats = [chat('a'), chat('b'), chat('c', { parentSessionId: 'a' }), chat('d', { archivedAt: 1 })];
    expect(profileStatusLine(chats, new Set(['a', 'c', 'd']), { b: { approval: {} } as never })).toEqual({ text: '1 needs you · 1 working', needsYou: 1 });
    expect(profileStatusLine([], new Set(), {}).text).toBe('Idle');
  });

  it('Move to profile takes the sub-agents along', async () => {
    const setSessionOptions = vi.fn().mockResolvedValue({});
    vi.stubGlobal('window', { nekko: { setSessionOptions } });
    await moveChatsToProfile(['a'], 'p_work', [chat('a'), chat('b', { parentSessionId: 'a' }), chat('c', { parentSessionId: 'b' }), chat('x')]);
    expect(setSessionOptions.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b', 'c']);
    expect(setSessionOptions).toHaveBeenCalledWith('a', { profileId: 'p_work' }, { chatOnly: true });
    vi.unstubAllGlobals();
  });

  it('crops the centred square of a picture', () => {
    expect(centreSquare(400, 200)).toEqual({ x: 100, y: 0, side: 200 });
    expect(centreSquare(120, 300)).toEqual({ x: 0, y: 90, side: 120 });
  });

  it('switches on Ctrl/Cmd+Shift+digit only, leaving Ctrl+digit to the wall', () => {
    const k = (o: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, code: '', ...o });
    expect(profileShortcutIndex(k({ ctrlKey: true, shiftKey: true, code: 'Digit2' }))).toBe(1);
    expect(profileShortcutIndex(k({ metaKey: true, shiftKey: true, code: 'Digit9' }))).toBe(8);
    expect(profileShortcutIndex(k({ ctrlKey: true, code: 'Digit2' }))).toBeNull();
    expect(profileShortcutIndex(k({ ctrlKey: true, shiftKey: true, code: 'Digit0' }))).toBeNull();
  });

  it('bundles 18 distinct single-colour cats', () => {
    expect(PROFILE_CATS).toHaveLength(18);
    expect(new Set(PROFILE_CATS.map((c) => c.id)).size).toBe(18);
    for (const c of PROFILE_CATS) expect(c.body).not.toMatch(/<script|on\w+=|#[0-9a-f]{3,6}\b/i);
  });

  it('draws only an image the app could have made', () => {
    const img = (dataUrl: string) => renderToStaticMarkup(React.createElement(ProfileMark, { profile: { ...work, icon: { kind: 'image', dataUrl } } }));
    expect(img('data:image/webp;base64,AAAA')).toContain('<img');
    expect(img('javascript:alert(1)')).not.toContain('<img');
    expect(img('data:image/svg+xml;base64,AAAA')).not.toContain('<img');
  });
});
