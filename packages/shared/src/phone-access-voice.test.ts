import { describe, expect, it } from 'vitest';
import { phoneChannelAllowed, screenPhoneCall } from './phone-access.js';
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
