import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
vi.mock('../store.js', async (original) => {
  const actual = await original<typeof import('../store.js')>();
  return { ...actual, useStore: Object.assign((selector: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()), actual.useStore) };
});
import { useStore } from '../store.js';
import { FolderPicker, FolderPickerMenu } from './FolderPicker.js';

const folders = [
  { id: 'a', name: 'nekko-agent', path: '/code/nekko-agent', addedAt: 0 },
  { id: 'b', name: 'hypergate', path: '/code/hypergate', addedAt: 0 },
];

describe('composer folder picker', () => {
  it('names the primary folder, or says there is none', () => {
    const prev = useStore.getState();
    useStore.setState({ settings: { ...prev.settings, workspaces: folders } as any, sessions: [{ id: 's', workspaceId: 'a' } as any] });
    try {
      const out = renderToStaticMarkup(<FolderPicker sessionId="s" session={null} onChange={() => {}} />);
      expect(out).toContain('>nekko-agent<');
      expect(out).toContain('class="ctl-menu lifted-chip max-w-[220px]"');
      expect(out).toContain('title="/code/nekko-agent"');
      expect(renderToStaticMarkup(<FolderPicker sessionId="other" session={null} onChange={() => {}} />)).toContain('>No folder<');
      expect(renderToStaticMarkup(<FolderPicker sessionId="s" session={null} disabled onChange={() => {}} />)).toContain('disabled=""');
    } finally { useStore.setState({ settings: prev.settings, sessions: prev.sessions }); }
  });

  it('summarizes primary and supporting folders without duplicating the primary', () => {
    const prev = useStore.getState();
    useStore.setState({ settings: { ...prev.settings, workspaces: folders } as any, sessions: [{ id: 's', workspaceId: 'a', supportingWorkspaceIds: ['a', 'b', 'gone'] } as any] });
    try {
      const html = renderToStaticMarkup(<FolderPicker sessionId="s" session={null} selectedSummary onChange={() => {}} />);
      expect(html).toContain('Environment: nekko-agent, hypergate');
      expect(html).toContain('>nekko-agent, hypergate<');
      expect(html).toContain('/code/hypergate');
      expect(html).not.toContain('gone');
    } finally { useStore.setState({ settings: prev.settings, sessions: prev.sessions }); }
  });

  it('names supporting folders as such once the primary is cleared (#2403)', () => {
    const prev = useStore.getState();
    useStore.setState({ settings: { ...prev.settings, workspaces: folders } as any, sessions: [{ id: 's', supportingWorkspaceIds: ['a'] } as any] });
    try {
      const plain = renderToStaticMarkup(<FolderPicker sessionId="s" session={null} onChange={() => {}} />);
      expect(plain).toContain('>Supporting: nekko-agent<');
      expect(plain).toContain('Primary folder: none');
      const summary = renderToStaticMarkup(<FolderPicker sessionId="s" session={null} selectedSummary onChange={() => {}} />);
      expect(summary).toContain('Environment: Supporting: nekko-agent');
      expect(summary).not.toContain('>No folder<');
    } finally { useStore.setState({ settings: prev.settings, sessions: prev.sessions }); }
  });

  it('says clearing the primary keeps the folders, and "No folder" only when there are none (#2403)', () => {
    const menu = (chat: React.ComponentProps<typeof FolderPickerMenu>['chat']) => renderToStaticMarkup(
      <FolderPickerMenu folders={folders} chat={chat} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} />);
    for (const chat of [{ workspaceId: 'a' }, { supportingWorkspaceIds: ['b'] }]) {
      const out = menu(chat);
      expect(out).toContain('>No main folder<');
      expect(out).toContain('Keep the folders as supporting only');
      expect(out).not.toContain('>No folder<');
    }
    for (const chat of [null, {}, { supportingWorkspaceIds: ['gone'] }]) {
      const out = menu(chat);
      expect(out).toContain('>No folder<');
      expect(out).toContain('No working directory');
    }
  });

  it('lists a folder saved twice (any case or trailing slash) once', () => {
    const prev = useStore.getState();
    const dupes = [...folders, { id: 'c', name: 'code', path: 'C:\\Users\\p\\code', addedAt: 0 }, { id: 'd', name: 'code', path: 'c:\\users\\p\\code\\', addedAt: 0 }];
    useStore.setState({ settings: { ...prev.settings, workspaces: dupes } as any, sessions: [{ id: 's', workspaceId: 'c' } as any] });
    try {
      const out = renderToStaticMarkup(<FolderPicker sessionId="s" session={null} onChange={() => {}} />);
      expect(out).toContain('>code<');
    } finally { useStore.setState({ settings: prev.settings, sessions: prev.sessions }); }
  });

  // Source pin, pending a composer e2e journey: the revoke handler lives in the
  // open (portalled) menu's click path, which a server render never reaches.
  it('keeps the menu open when a folder is revoked (source pin)', async () => {
    const source = (await import('node:fs')).readFileSync(new URL('./FolderPicker.tsx', import.meta.url), 'utf8');
    const remove = source.match(/const remove = [^]*?\n {2}\};/)?.[0] ?? '';
    expect(remove).toContain('removeWorkspace');
    expect(remove).not.toMatch(/setOpen\(\s*false\s*\)/);
    expect(remove).not.toMatch(/\brun\(/);
  });

  it('checks every folder in the chat and marks the main one', () => {
    const out = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={{ workspaceId: 'a', supportingWorkspaceIds: ['b'] }} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} />);
    // Folder rows are toggles, plus the unchecked "No main folder" row.
    expect(out.match(/role="menuitemcheckbox" aria-checked="true"/g)).toHaveLength(2);
    expect(out).toContain('>main<');
    expect(out).toContain('Add folder…');
    // No star toggle unless the host wires one.
    expect(out).not.toContain('aria-pressed');
  });

  it('lists a sandbox chat\'s sandbox repositories, removable before the sandbox is set up (#2561)', () => {
    const repos = [{ provider: 'github' as const, fullName: 'acme/billing', cloneUrl: '', webUrl: '' }];
    const menu = (onRemoveSandboxRepo?: () => void) => renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={{ workspaceId: 'a' }} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}}
      onAddRepo={() => {}} reposConnected sandboxRepos={repos} onRemoveSandboxRepo={onRemoveSandboxRepo} />);
    const out = menu(() => {});
    expect(out).toContain('acme/billing');
    expect(out).toContain('In the sandbox');
    expect(out).toContain('aria-label="Remove acme/billing from this chat"');
    // Once the sandbox is made its repositories are fixed.
    expect(menu()).not.toContain('Remove acme/billing');
  });

  it('toggles folders in and out, separately from saved-access revocation', () => {
    const out = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={{ workspaceId: 'a' }} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} />);
    expect(out).toMatch(/aria-checked="true" title="\/code\/nekko-agent\nClick to remove from this chat"/);
    expect(out).toMatch(/aria-checked="false" title="\/code\/hypergate\nClick to add to this chat"/);
    // Saved access is revoked from a folder that is not in the chat; one in it is taken out first.
    expect(out).toContain('aria-label="Revoke access to hypergate"');
    expect(out).toContain('Revoke saved folder access, not delete files');
    expect(out).not.toContain('Revoke access to nekko-agent');
    // A single folder is plainly the main one: no tag to say so.
    expect(out).not.toContain('>main<');
  });

  it('offers to make a supporting folder the main one', () => {
    const out = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={{ workspaceId: 'a', supportingWorkspaceIds: ['b'] }} onToggle={() => {}} onMakeMain={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} />);
    expect(out).toContain('aria-label="Make hypergate the main folder"');
    expect(out).not.toContain('aria-label="Make nekko-agent the main folder"');
  });

  // Source pin, pending a composer e2e journey: toggling, adding and clearing
  // run from the open (portalled) menu, which a server render never reaches.
  it('keeps the menu open while folders and repositories are toggled (source pin)', async () => {
    const source = (await import('node:fs')).readFileSync(new URL('./FolderPicker.tsx', import.meta.url), 'utf8');
    const handlers = source.match(/const queue = [^]*?\n {2}const remove = /)?.[0] ?? '';
    expect(handlers).toContain('const toggle =');
    expect(handlers).toContain('const toggleRepo =');
    const closes = handlers.match(/setOpen\(\s*false\s*\)/g) ?? [];
    // Only "Connect repositories" leaves the menu, for the Connectors view.
    expect(closes).toHaveLength(1);
    expect(handlers).toMatch(/const connectRepos = \(\) => \{ setOpen\(false\)/);
  });

  it('stars the default folders new chats start with', () => {
    const out = renderToStaticMarkup(<FolderPickerMenu folders={folders} chat={null} defaults={['b']} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} onToggleDefault={() => {}} />);
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out).toContain('aria-label="Stop starting new chats in hypergate"');
    expect(out).toContain('aria-label="Start new chats in nekko-agent"');
  });
});

describe('environment menu (#2404)', () => {
  const repo = { id: 'r', name: 'app', path: '/home/me/nekko-repos/me/app', addedAt: 0, repo: { provider: 'github' as const, fullName: 'me/app' } };
  const menu = (extra: Partial<React.ComponentProps<typeof FolderPickerMenu>>) => renderToStaticMarkup(
    <FolderPickerMenu folders={[...folders, repo]} chat={{ workspaceId: 'r' }} onToggle={() => {}} onClear={() => {}} onAdd={() => {}} onRemove={() => {}} {...extra} />);

  it('lists what is in the chat first, folders and repositories together with the main one on top (#5849)', () => {
    const out = menu({ chat: { workspaceId: 'r', supportingWorkspaceIds: ['b'] }, reposConnected: true, onAddRepo: () => {}, onToggleDefault: () => {} });
    const at = (text: string) => out.indexOf(text);
    expect(at('>In this chat<')).toBeLessThan(at('>me/app<'));
    expect(at('>me/app<')).toBeLessThan(at('>hypergate<'));
    expect(at('>hypergate<')).toBeLessThan(at('>Folders<'));
    expect(at('>nekko-agent<')).toBeGreaterThan(at('>Folders<'));
    expect(out).toContain('Starred ones are connected in every new chat.');
    // With nothing in the chat, that place says so.
    const none = menu({ chat: null });
    expect(none.indexOf('>No folder<')).toBeLessThan(none.indexOf('>Folders<'));
  });

  it('splits local folders from repositories and offers to add a repository when a provider is connected', () => {
    const out = menu({ chat: { workspaceId: 'a' }, reposConnected: true, onAddRepo: () => {}, onConnectRepos: () => {} });
    expect(out.indexOf('>Folders<')).toBeLessThan(out.indexOf('>hypergate<'));
    expect(out.indexOf('>Repositories<')).toBeGreaterThan(out.indexOf('Add folder…'));
    expect(out.indexOf('>me/app<')).toBeGreaterThan(out.indexOf('>Repositories<'));
    expect(out).toContain('Add repository…');
    expect(out).not.toContain('Connect repositories');
    // A repository can be removed from the chat like any folder.
    expect(menu({})).toMatch(/aria-checked="true" title="\/home\/me\/nekko-repos\/me\/app/);
  });

  it('offers to connect repositories when no git provider is connected', () => {
    const out = menu({ reposConnected: false, onAddRepo: () => {}, onConnectRepos: () => {} });
    expect(out).toContain('Connect repositories');
    expect(out).not.toContain('Add repository…');
  });

  it('keeps the plain folder list when the host offers no repositories', () => {
    const out = menu({});
    expect(out).not.toContain('>Repositories<');
    expect(out).toContain('>me/app<');
  });
});

describe('the folders in Configurations (#5849)', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: `folder-${id}`, path: `/code/${id}`, addedAt: 0 }));
  const repo = { id: 'r', name: 'app', path: '/repos/me/app', addedAt: 0, repo: { provider: 'github' as const, fullName: 'me/app', webUrl: '' } };
  const show = (session: object, disabled = false) => {
    const prev = useStore.getState();
    useStore.setState({ settings: { ...prev.settings, workspaces: [...many, repo] } as any, sessions: [{ id: 's', ...session } as any] });
    try { return renderToStaticMarkup(<FolderPicker sessionId="s" session={null} selectedSummary inModePanel disabled={disabled} onChange={() => {}} />); }
    finally { useStore.setState({ settings: prev.settings, sessions: prev.sessions }); }
  };
  it('names each one, the main first, with a way out of the chat', () => {
    const out = show({ workspaceId: 'r', supportingWorkspaceIds: ['a'] });
    expect(out.indexOf('>me/app<')).toBeLessThan(out.indexOf('>folder-a<'));
    expect(out).toContain('>main<');
    expect(out).toContain('aria-label="Remove me/app from this chat"');
    expect(out).toContain('>Add or change<');
    expect(show({ workspaceId: 'a' }, true)).not.toContain('Remove folder-a from this chat');
  });
  it('says how many more there are, and that there are none', () => {
    const out = show({ workspaceId: 'a', supportingWorkspaceIds: ['b', 'c', 'd', 'e', 'f'] });
    expect(out).toContain('>and 2 more<');
    expect(out).not.toContain('>folder-e<');
    expect(show({})).toContain('>No folder<');
  });
});

describe('nextDefaultFolders', () => {
  it('stars by appending, unstars by removing, and drops folders that are gone', async () => {
    const { nextDefaultFolders } = await import('../defaultFolders.js');
    expect(nextDefaultFolders(undefined, 'a', folders)).toEqual(['a']);
    expect(nextDefaultFolders(['a'], 'b', folders)).toEqual(['a', 'b']);
    expect(nextDefaultFolders(['a', 'b'], 'a', folders)).toEqual(['b']);
    expect(nextDefaultFolders(['gone', 'a', 'a'], 'b', folders)).toEqual(['a', 'b']);
  });
});
