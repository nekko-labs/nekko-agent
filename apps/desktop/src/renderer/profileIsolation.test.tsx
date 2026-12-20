import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { Profile, ToolResult } from '@nekko-agent/shared';
import { continueInProfile, refusedAction } from './profiles.js';
import { useStore } from './store.js';
import { OtherProfileRowView } from './components/profiles/OtherProfileRow.js';
import { namesList } from './components/profiles/SharedFoldersPrompt.js';
import { FolderPickerMenu } from './components/FolderPicker.js';

const work: Profile = { id: 'p_work', name: 'Work', color: 2, icon: { kind: 'cat', id: 'tabler' }, createdAt: 1 };
const refused: ToolResult = {
  toolCallId: 't1',
  output: 'Could not read `D:/work/plan.md`: it is outside what this chat may use.',
  isError: true,
  otherProfile: { profileId: 'p_work', root: 'D:/work' },
};

describe('profile isolation in the chat', () => {
  it('reads what the refused call tried from the words the model got', () => {
    expect(refusedAction(refused.output)).toEqual({ verb: 'read', path: 'D:/work/plan.md' });
    expect(refusedAction('Could not delete `C:/x`: part of it is outside what this chat may use.')).toEqual({ verb: 'delete', path: 'C:/x' });
    expect(refusedAction('Error: something else')).toBeNull();
  });

  it('the refusal row names the profile, which the model never reads, and offers only Continue', () => {
    const html = renderToStaticMarkup(<OtherProfileRowView result={refused} profile={work} onContinue={() => {}} />);
    expect(html).toContain('data-other-profile-row="p_work"');
    expect(html).toMatch(/Could not read <code[^>]*>D:\/work\/plan\.md<\/code>\. That folder is in your <span[^>]*>Work<\/span> profile\./);
    expect(html).toContain('Continue in Work');
    expect(html).not.toMatch(/Allow|Approve/);
    expect(refused.output).not.toContain('Work');
  });

  it('a deleted profile is "another profile", with nothing to continue in', () => {
    const html = renderToStaticMarkup(<OtherProfileRowView result={refused} />);
    expect(html).toContain('That folder is in another profile.');
    expect(html).not.toContain('Continue in');
    expect(renderToStaticMarkup(<OtherProfileRowView result={{ ...refused, otherProfile: undefined }} profile={work} />)).toBe('');
  });

  it('Continue in Work forks the request: a new Work chat with the last message unsent, the chat left as it was', async () => {
    const getSession = vi.fn().mockResolvedValue({ id: 's1', messages: [
      { id: 'm1', role: 'user', content: 'first' },
      { id: 'm2', role: 'assistant', content: 'ok' },
      { id: 'm3', role: 'user', content: 'Summarise D:/work/plan.md' },
    ] });
    const createSession = vi.fn().mockResolvedValue({ id: 'new1' });
    const moveSessions = vi.fn().mockResolvedValue({ profileId: 'p_work', moved: [] });
    vi.stubGlobal('window', { nekko: { getSession, createSession, moveSessions } });
    const prev = useStore.getState();
    const refreshSessions = vi.fn(async () => {});
    const seedComposer = vi.fn();
    const showNewChat = vi.fn();
    useStore.setState({ refreshSessions, seedComposer, showNewChat });
    try {
      expect(await continueInProfile('s1', 'p_work')).toBe('new1');
      expect(createSession).toHaveBeenCalledWith();
      expect(moveSessions).toHaveBeenCalledTimes(1);
      expect(moveSessions).toHaveBeenCalledWith(['new1'], 'p_work');
      expect(seedComposer).toHaveBeenCalledWith('new1', 'Summarise D:/work/plan.md', []);
      expect(showNewChat).toHaveBeenCalledWith('new1');
    } finally {
      useStore.setState({ refreshSessions: prev.refreshSessions, seedComposer: prev.seedComposer, showNewChat: prev.showNewChat });
      vi.unstubAllGlobals();
    }
  });

  it('a chat of another profile picks among its folders but adds none from here', () => {
    const folders = [{ id: 'w1', name: 'site', path: 'D:/site', addedAt: 1 }];
    const theirs = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={null} onToggle={() => {}} onClear={() => {}} addHint="To add a folder, switch to Work. Folders are kept per profile." />);
    expect(theirs).toContain('D:/site');
    expect(theirs).not.toContain('Add folder');
    expect(theirs).not.toContain('Revoke access');
    expect(theirs).toContain('switch to Work');
    const own = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={null} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} />);
    expect(own).toContain('Add folder');
    expect(own).toContain('Revoke access to site');
  });

  it('lists names in plain words', () => {
    expect(namesList(['Work'])).toBe('Work');
    expect(namesList(['Work', 'Home'])).toBe('Work and Home');
    expect(namesList(['Work', 'Home', 'Kallarity'])).toBe('Work, Home and Kallarity');
  });
});
