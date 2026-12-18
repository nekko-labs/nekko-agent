import { describe, expect, it } from 'vitest';
import { phoneChannelAllowed, phoneChannelClass, phoneSessionView, redactPhoneResult, screenPhoneCall } from './phone-access.js';
import { IpcChannels } from './ipc.js';

/** Making a voice (a recording of a person), converting, redoing a narration's parts, and installing voice downloads stay on the computer. */
describe('phones and Voice Convert', () => {
  const computerOnly = [
    'voice:voiceMake', 'voice:voiceRename', 'voice:voiceDelete', 'voice:convertVoices', 'chat:convert',
    'voice:packInstall', 'voice:packCancel', 'voice:packRemove', 'voice:packs', 'voice:systemVoices',
    'chat:narrate', 'chat:narrateRedo', 'chat:narrateVersion',
  ];

  it('refuses every voice-making, converting and download channel from a phone', () => {
    for (const c of computerOnly) {
      expect(phoneChannelAllowed(c), c).toBe(false);
      expect(() => screenPhoneCall(c, [{}]), c).toThrow();
    }
  });

  it('names the channels the daemon serves', () => {
    expect(IpcChannels.voiceMake).toBe('voice:voiceMake');
    expect(IpcChannels.chatConvert).toBe('chat:convert');
    expect(IpcChannels.voiceDelete).toBe('voice:voiceDelete');
    expect(IpcChannels.chatNarrateRedo).toBe('chat:narrateRedo');
    expect(IpcChannels.chatNarrateVersion).toBe('chat:narrateVersion');
  });
});

describe('phones and Voice turns', () => {
  const ok = { sessionId: 's_v', task: 'edit', params: { denoise: true } };

  it('runs a voice turn only with a signed proof, and reads voices and results as plain reads', () => {
    expect(phoneChannelClass('chat:voiceTurn')).toBe('change');
    expect(phoneChannelClass('voice:phoneOptions')).toBe('read');
    expect(phoneChannelClass('voice:resultFetch')).toBe('read');
  });

  it('never takes a path, a program or a recording in the request', () => {
    expect(() => screenPhoneCall('chat:voiceTurn', [ok])).not.toThrow();
    for (const bad of [{ ...ok, path: '/etc/passwd' }, { ...ok, params: { ffmpegPath: '/bin/sh' } }, { ...ok, params: { path: '/x' } },
      { ...ok, task: 'narrate' }, { ...ok, clip: 'data:audio/wav;base64,AAAA' }]) {
      expect(() => screenPhoneCall('chat:voiceTurn', [bad]), JSON.stringify(bad)).toThrow();
    }
    expect(() => screenPhoneCall('chat:voiceTurn', [ok, ok])).toThrow();
  });

  it('lets a phone choose the Voice mode and save its settings, nothing that names a file', () => {
    expect(() => screenPhoneCall('session:setOptions', ['s', { chatType: 'voice', voiceParams: { task: 'convert', voiceId: 'v_1' } }])).not.toThrow();
    expect(() => screenPhoneCall('session:setOptions', ['s', { voiceParams: { voiceId: '/etc/x' } }])).toThrow();
    expect(() => screenPhoneCall('session:setOptions', ['s', { chatType: 'podcast' }])).toThrow();
  });

  it('shows a reply without its recording data or where it was saved', () => {
    const view = phoneSessionView({ messages: [{ id: 'm', role: 'assistant', audio: [{ src: 'data:audio/mp4;base64,AAAA', mime: 'audio/mp4', name: 'a.m4a' }], voiceOver: { path: '/Users/me/v.mp4' } }] }) as { messages: Record<string, unknown>[] };
    expect(JSON.stringify(view)).not.toContain('base64');
    expect(JSON.stringify(view)).not.toContain('/Users/me');
    expect(view.messages[0].audio).toEqual([{ mime: 'audio/mp4', name: 'a.m4a', bytes: 3 }]);
  });

  it('hands out voices by id and name only', () => {
    const out = redactPhoneResult('voice:phoneOptions', { voices: [{ id: 'Samantha', name: 'Samantha', path: '/x' }], madeVoices: [{ id: 'v_1', name: 'Mum', consent: {} }], consent: [], packs: [] });
    expect(JSON.stringify(out)).not.toMatch(/consent|path|packs/);
  });
});
