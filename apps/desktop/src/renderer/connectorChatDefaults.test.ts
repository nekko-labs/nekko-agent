import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, ConnectorChatDefault } from '@nekko-agent/shared';
import { addSnapshot, saveConnectorChatDefaults, snapshotOf } from './connectorChatDefaults.js';
import { useStore } from './store.js';

vi.hoisted(() => { vi.stubGlobal('window', {}); vi.stubGlobal('localStorage', { getItem: () => null }); });

const item = (id: string, origin: ConnectorChatDefault['origin'] = 'linear'): ConnectorChatDefault => ({ origin, id, label: id, body: id });

describe('chat default snapshots', () => {
  it('keeps only the declared resource fields and a valid excerpt of at most 1000 characters', () => {
    const body = 'a'.repeat(999) + '😺 and more text';
    const resource = { id: '1', title: ' Release ', body, url: 'https://example.test/path?token=private', token: 'secret' };
    expect(snapshotOf('github', resource)).toEqual({ origin: 'github', id: '1', label: 'Release', body: 'a'.repeat(999) });
    expect(snapshotOf('github', { ...resource, body: 'b'.repeat(1400) })?.body).toHaveLength(1000);
  });

  it('falls back to returned metadata and does not include Gmail message content', () => {
    expect(snapshotOf('gdrive', { id: '1', title: 'Release', subtitle: 'Document' })?.body).toBe('Document');
    expect(snapshotOf('discord', { id: '2', title: 'Community' })?.body).toBe('Community');
    expect(snapshotOf('gmail', { id: '1', title: 'Message 1', subtitle: 'Gmail', body: 'Raw email' })?.body).toBe('Gmail');
    expect(snapshotOf('linear', { id: '', title: 'Missing ID' })).toBeNull();
    expect(snapshotOf('linear', { id: '1', title: '  ' })).toBeNull();
  });

  it('deduplicates by connector and ID, and enforces a cap of five per connector', () => {
    const saved = ['1', '2', '3', '4', '5'].map((id) => item(id));
    expect(addSnapshot(saved, { ...item('1'), body: 'changed remotely' })).toBe(saved);
    expect(() => addSnapshot(saved, item('6'))).toThrow('Remove a saved snapshot');
    expect(addSnapshot(saved, item('1', 'github'))).toEqual([...saved, item('1', 'github')]);
  });
});

describe('settings updates', () => {
  const updateSettings = vi.fn(async (patch: Partial<AppSettings>) => ({ ...useStore.getState().settings, ...patch } as AppSettings));
  beforeEach(() => {
    updateSettings.mockClear();
    window.nekko = { updateSettings } as unknown as typeof window.nekko;
    useStore.setState({ settings: { connectors: [] } as unknown as AppSettings });
  });

  it('serializes adds and removal through the single app-wide settings key', async () => {
    const first = item('1');
    const second = item('2', 'jira');
    await Promise.all([
      saveConnectorChatDefaults((current) => addSnapshot(current, first)),
      saveConnectorChatDefaults((current) => addSnapshot(current, second)),
      saveConnectorChatDefaults((current) => current.filter((entry) => entry !== first)),
    ]);
    expect(updateSettings.mock.calls).toEqual([[{ connectorChatDefaults: [first] }], [{ connectorChatDefaults: [first, second] }], [{ connectorChatDefaults: [second] }]]);
    expect(useStore.getState().settings?.connectorChatDefaults).toEqual([second]);
  });

  it('recovers after a failed write without pretending the snapshot was saved', async () => {
    const first = item('1');
    updateSettings.mockRejectedValueOnce(Error('disk full'));
    await expect(saveConnectorChatDefaults((current) => addSnapshot(current, first))).rejects.toThrow('disk full');
    expect(useStore.getState().settings?.connectorChatDefaults).toBeUndefined();
    await saveConnectorChatDefaults((current) => addSnapshot(current, first));
    expect(useStore.getState().settings?.connectorChatDefaults).toEqual([first]);
  });
});
