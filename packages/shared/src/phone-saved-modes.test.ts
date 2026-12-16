import { describe, expect, it } from 'vitest';
import {
  PHONE_AGENT_CHANNELS,
  PHONE_CHANGE_CHANNELS,
  PHONE_MODE_PROOF,
  PHONE_SETTINGS_KEYS,
  PHONE_SETTINGS_VIEW,
  phoneChannelAllowed,
  phoneChannelClass,
  phoneAccessPolicy,
  redactPhoneResult,
  screenPhoneCall,
} from './phone-access.js';
import { STARTER_MODES } from './saved-modes.js';

const refusal = (channel: string, args: unknown[]) => {
  try {
    screenPhoneCall(channel, args);
  } catch (e) {
    return `${(e as { code: string }).code}: ${(e as { detail: string }).detail}`;
  }
  return null;
};
const checked = (channel: string, args: unknown[]) => screenPhoneCall(channel, args).callArgs;

describe('saved modes from a phone', () => {
  it('lists both channels as agent class, the Change switch, and no settings write for the list', () => {
    for (const c of ['savedModes:apply', 'savedModes:edit']) {
      expect(phoneChannelAllowed(c)).toBe(true);
      expect(phoneChannelClass(c)).toBe('agent');
      expect(PHONE_AGENT_CHANNELS).toContain(c);
      expect(PHONE_CHANGE_CHANNELS).not.toContain(c);
      // The computer decides their proof, not the generic mode-raise rule (step-up stays as it was).
      expect(PHONE_MODE_PROOF.channels).not.toContain(c);
    }
    expect(PHONE_SETTINGS_KEYS).not.toContain('savedModes');
    expect(refusal('settings:update', [{ savedModes: [] }])).toBe('setting-denied: savedModes');
    expect(refusal('settings:update', [{ defaultSavedModeId: 'x' }])).toBe('setting-denied: defaultSavedModeId');
    expect(PHONE_SETTINGS_VIEW).toEqual(expect.arrayContaining(['savedModes', 'defaultSavedModeId']));
    expect(phoneAccessPolicy().savedModes.starters).toEqual(STARTER_MODES);
  });

  it('checks an apply to a chat id and a mode id and nothing else', () => {
    expect(checked('savedModes:apply', ['s1', 'fusion'])).toEqual(['s1', 'fusion']);
    expect(refusal('savedModes:apply', ['s1'])).toBe('value-invalid: mode id');
    expect(refusal('savedModes:apply', ['', 'fusion'])).toBe('value-invalid: chat id');
    expect(refusal('savedModes:apply', ['s1', 'a b'])).toBe('value-invalid: mode id');
    expect(refusal('savedModes:apply', ['s1', 'fusion', { proven: true }])).toBe('option-denied: extra argument');
  });

  it('checks each edit kind, trims the name and refuses unknown kinds, keys and names', () => {
    expect(checked('savedModes:edit', [{ kind: 'rename', modeId: 'a', name: ' Hi ' }])).toEqual([{ kind: 'rename', modeId: 'a', name: 'Hi' }]);
    expect(checked('savedModes:edit', [{ kind: 'saveFromChat', chatId: 's1', name: 'N', star: true }])).toEqual([{ kind: 'saveFromChat', chatId: 's1', name: 'N', star: true }]);
    expect(checked('savedModes:edit', [{ kind: 'saveFromChat', chatId: 's1', name: 'N' }])).toEqual([{ kind: 'saveFromChat', chatId: 's1', name: 'N' }]);
    expect(checked('savedModes:edit', [{ kind: 'star', modeId: null }])).toEqual([{ kind: 'star', modeId: null }]);
    for (const kind of ['updateFromChat', 'duplicate', 'delete']) {
      const op = { kind, modeId: 'a', ...(kind === 'updateFromChat' ? { chatId: 's1' } : {}) };
      expect(checked('savedModes:edit', [op])).toEqual([op]);
    }
    expect(refusal('savedModes:edit', [{ kind: 'star' }])).toBe('value-invalid: mode id');
    expect(refusal('savedModes:edit', [{ kind: 'delete', modeId: null }])).toBe('value-invalid: mode id');
    expect(refusal('savedModes:edit', [{ kind: 'wipe' }])).toBe('value-invalid: kind');
    expect(refusal('savedModes:edit', [{}])).toBe('value-invalid: kind');
    expect(refusal('savedModes:edit', [])).toBe('value-invalid: saved mode edit');
    expect(refusal('savedModes:edit', [{}, {}])).toBe('option-denied: extra argument');
    expect(refusal('savedModes:edit', [{ kind: 'delete', modeId: 'a', force: true }])).toBe('option-denied: force');
    expect(refusal('savedModes:edit', [{ kind: 'rename', modeId: 'a', name: '' }])).toBe('value-invalid: name');
    expect(refusal('savedModes:edit', [{ kind: 'rename', modeId: 'a', name: 'x'.repeat(33) }])).toBe('value-invalid: name');
    expect(refusal('savedModes:edit', [{ kind: 'rename', modeId: 'a', name: 'a\u0007b' }])).toBe('value-invalid: name');
    expect(refusal('savedModes:edit', [{ kind: 'saveFromChat', chatId: 's1', name: 'N', star: 'yes' }])).toBe('value-invalid: star');
    expect(refusal('savedModes:edit', [{ kind: 'saveFromChat', chatId: 's1', name: 'N', modeId: 'a' }])).toBe('option-denied: modeId');
  });

  it('gives a phone the effective list and the star in settings, and the narrowed list after an edit', () => {
    const unset = redactPhoneResult('settings:get', { theme: 'dark' }) as { savedModes: { id: string }[]; defaultSavedModeId?: string };
    expect(unset.savedModes.map((m) => m.id)).toEqual(STARTER_MODES.map((m) => m.id));
    expect(unset.defaultSavedModeId).toBeUndefined();
    const stored = {
      savedModes: [{ id: 'mine', name: 'Mine', icon: 'bolt', extra: 1, options: { mode: 'yolo', workMode: 'design', secretPath: '/x', effort: 'high' } }, { id: 7 }, 'junk'],
      defaultSavedModeId: 'mine',
    };
    const view = { savedModes: [{ id: 'mine', name: 'Mine', icon: 'bolt', options: { effort: 'high', mode: 'yolo' } }], defaultSavedModeId: 'mine' };
    expect(redactPhoneResult('settings:get', stored)).toMatchObject(view);
    expect(redactPhoneResult('settings:update', stored)).toMatchObject(view);
    expect(redactPhoneResult('savedModes:edit', { ...stored, defaultSavedModeId: null })).toEqual({ savedModes: view.savedModes });
    expect((redactPhoneResult('settings:get', { savedModes: [] }) as { savedModes: unknown[] }).savedModes).toEqual([]);
  });

  it('shows a chat its mode: savedModeId stays in the chat view, with the apply notes', () => {
    const chat = { id: 's1', savedModeId: 'fusion', needsComputer: 'sandbox', skipped: ['offline'], messages: [] };
    expect(redactPhoneResult('session:get', chat)).toMatchObject({ savedModeId: 'fusion' });
    expect(redactPhoneResult('savedModes:apply', chat)).toMatchObject({ savedModeId: 'fusion', needsComputer: 'sandbox', skipped: ['offline'] });
  });
});
