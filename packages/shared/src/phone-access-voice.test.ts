import { describe, expect, it } from 'vitest';
import { phoneChannelAllowed, phoneChannelClass, phoneSessionView, redactPhoneResult, screenPhoneCall } from './phone-access.js';
import { IpcChannels } from './ipc.js';
import { PHONE_VOICE_POLICY } from './phone-access-voice.js';

/** Making a voice (a recording of a person), converting, narrating by path, and installing voice downloads stay on the computer. */
describe('phones and Voice Convert', () => {
  const computerOnly = [
    'voice:voiceMake', 'voice:voiceRename', 'voice:voiceDelete', 'voice:convertVoices', 'chat:convert',
    'voice:packInstall', 'voice:packCancel', 'voice:packRemove', 'voice:packs', 'voice:systemVoices',
    'chat:narrate', 'chat:voiceOver', 'chat:editRecording', 'chat:transcribe',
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

describe('phones and redoing a voice reply', () => {
  const one = { sessionId: 's_v', messageId: 'm1', part: 1, voiceId: 'kokoro:af_heart', text: 'Again.' };
  const redo = ['chat:narrateRedo', 'chat:narrateRedoAll', 'chat:narrateVersion', 'chat:voiceOverRedo', 'chat:voiceOverRedoAll', 'chat:voiceOverVersion'];

  it('needs a signed proof, like a voice turn', () => {
    for (const c of redo) {
      expect(phoneChannelAllowed(c), c).toBe(true);
      expect(phoneChannelClass(c), c).toBe('change');
    }
  });

  it('takes ids, a voice, a whole-percent speed, words and a version: never a fraction, a path or a voice to make', () => {
    expect(() => screenPhoneCall('chat:narrateRedo', [one])).not.toThrow();
    expect(() => screenPhoneCall('chat:narrateRedo', [{ ...one, voiceId: null }])).not.toThrow();
    expect(() => screenPhoneCall('chat:narrateVersion', [{ sessionId: 's_v', messageId: 'm1', part: 0, version: 2 }])).not.toThrow();
    expect(() => screenPhoneCall('chat:voiceOverRedo', [{ sessionId: 's_v', messageId: 'm1', line: 3 }])).not.toThrow();
    expect(() => screenPhoneCall('chat:voiceOverRedoAll', [{ sessionId: 's_v', messageId: 'm1', voiceId: 'Samantha' }])).not.toThrow();
    for (const percent of PHONE_VOICE_POLICY.speedPercents) {
      expect(() => screenPhoneCall('chat:narrateRedo', [{ ...one, speedPercent: percent }]), `${percent}`).not.toThrow();
      expect(() => screenPhoneCall('chat:voiceOverRedoAll', [{ sessionId: 's_v', messageId: 'm1', speedPercent: percent }]), `${percent}`).not.toThrow();
    }
    for (const bad of [{ ...one, speedPercent: 111 }, { ...one, speedPercent: 1.1 }, { ...one, speedPercent: '110' }, { ...one, speedPercent: null }, { ...one, speed: 1.25 }, { ...one, path: '/x' }, { ...one, sourcePath: '/x' }, { ...one, voiceId: '../x' }, { ...one, text: ' ' },
      { ...one, part: -1 }, { ...one, line: 1 }, { sessionId: 's_v', messageId: 'm1' }]) {
      expect(() => screenPhoneCall('chat:narrateRedo', [bad]), JSON.stringify(bad)).toThrow();
    }
    expect(() => screenPhoneCall('chat:voiceOverVersion', [{ sessionId: 's_v', messageId: 'm1', part: 0, version: 1 }])).toThrow();
    expect(() => screenPhoneCall('chat:narrateVersion', [{ sessionId: 's_v', messageId: 'm1', part: 0, version: 0 }])).toThrow();
    expect(() => screenPhoneCall('chat:narrateRedoAll', [{ sessionId: 's_v', messageId: 'm1', text: 'x' }])).toThrow();
    expect(() => screenPhoneCall('chat:narrateVersion', [{ sessionId: 's_v', messageId: 'm1', part: 0, version: 1, speedPercent: 100 }])).toThrow();
    expect(() => screenPhoneCall('chat:narrateRedo', [one, one])).toThrow();
  });

  it('answers with the reply as a phone reads one', () => {
    const out = redactPhoneResult('chat:voiceOverRedo', {
      id: 'm1', role: 'assistant', audio: [{ src: 'data:audio/mp4;base64,AAAA', mime: 'audio/mp4', name: 'a.m4a' }],
      voiceOver: { sourcePath: '/Users/me/v.mp4', path: '/Users/me/r.mp4', lines: [{ text: 'x', version: 1, versions: [{ n: 1, text: 'x', src: 'data:audio/mp4;base64,AAAA' }] }] },
    });
    expect(JSON.stringify(out)).not.toMatch(/base64|\/Users\/me/);
    expect((out as { voiceOver: { lines: { versions: unknown[] }[] } }).voiceOver.lines[0].versions).toEqual([{ n: 1, text: 'x' }]);
    expect(redactPhoneResult('chat:narrateRedo', null)).toBeNull();
  });
});

describe('phones and an earlier upload', () => {
  it('names a file by its name, never a path, and Narrate reads only text files', () => {
    const base = { sessionId: 's_v', task: 'edit' };
    expect(() => screenPhoneCall('chat:voiceTurn', [{ ...base, attachment: 'talk 2.m4a' }])).not.toThrow();
    for (const bad of ['../talk.m4a', 'a/b.m4a', 'a\\b.m4a', '/etc/passwd', '..', '.', '', 'x'.repeat(256)]) {
      expect(() => screenPhoneCall('chat:voiceTurn', [{ ...base, attachment: bad }]), bad).toThrow();
    }
    expect(() => screenPhoneCall('chat:voiceTurn', [{ sessionId: 's_v', task: 'narrate', attachment: 'notes.md' }])).not.toThrow();
    expect(() => screenPhoneCall('chat:voiceTurn', [{ sessionId: 's_v', task: 'narrate', attachment: 'talk.m4a' }])).toThrow();
    expect(() => screenPhoneCall('chat:voiceTurn', [{ sessionId: 's_v', task: 'narrate' }])).toThrow();
  });
});
