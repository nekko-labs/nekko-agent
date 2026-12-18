import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_CHAT_PARAMS, type Session, type VoiceChatParams, type VoiceTask } from '@nekko-agent/shared';
import { chatModeOf, chatModesFor, ChatModePicker } from './ChatModePicker.js';
import { suggestVoiceTask, VoiceConfigurations, VoiceTaskSettings, voiceParamsOf } from './VoiceConfigurations.js';

describe('chat modes', () => {
  it('reads an absent chatType as Chat and names every mode', () => {
    expect(chatModeOf({}).label).toBe('Chat');
    expect(chatModeOf({ chatType: 'image' }).label).toBe('Photo');
    expect(chatModeOf({ chatType: 'video' }).label).toBe('Video');
    expect(chatModeOf({ chatType: 'voice' }).label).toBe('Voice');
  });

  it('offers Voice only behind its experimental switch, but keeps it for a chat already in Voice', () => {
    expect(chatModesFor(false).map((m) => m.label)).toEqual(['Chat', 'Photo', 'Video']);
    expect(chatModesFor(true).map((m) => m.label)).toEqual(['Chat', 'Photo', 'Video', 'Voice']);
    expect(chatModesFor(false, 'voice').map((m) => m.label)).toContain('Voice');
  });

  it('draws the mode as one chip that opens a menu, never a listbox the model picker could be mistaken for', () => {
    const html = renderToStaticMarkup(<ChatModePicker session={{ id: 's', chatType: 'image' } as Session} onChange={() => {}} />);
    expect(html).toContain('data-chat-mode-trigger="image"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('aria-haspopup="listbox"');
    expect(html).toContain('Photo');
  });
});

describe('voice configurations', () => {
  it('suggests a task from what is attached', () => {
    expect(suggestVoiceTask([])).toBe('narrate');
    expect(suggestVoiceTask(['/docs/README.md'])).toBe('narrate');
    expect(suggestVoiceTask(['/clips/demo.MP4'])).toBe('voiceover');
    expect(suggestVoiceTask(['/audio/interview.wav'])).toBe('edit');
    // A video wins over a recording: the recording is likely its sound.
    expect(suggestVoiceTask(['/a/take.m4a', '/a/cut.mov'])).toBe('voiceover');
  });

  it('fills a chat\'s partial settings from the defaults', () => {
    expect(voiceParamsOf({ voiceParams: { task: 'edit' } })).toEqual({ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'edit' });
  });

  it('shows the task as the chip, with the word Configurations as its label', () => {
    const html = renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'voiceover' } } as Session} onChange={() => {}} />);
    expect(html).toContain('aria-label="Configurations: Voice over"');
    expect(html).toContain('data-configurations-trigger="voice"');
  });

  it('shows only the settings of the chosen task', () => {
    const settingsFor = (task: VoiceTask) => {
      const params: VoiceChatParams = { ...DEFAULT_VOICE_CHAT_PARAMS, task };
      return [...renderToStaticMarkup(<VoiceTaskSettings params={params} save={() => {}} />).matchAll(/data-voice-setting="([^"]+)"/g)].map((m) => m[1]);
    };
    expect(settingsFor('narrate')).toEqual(['Voice', 'Speed', 'Style', 'File type', 'Skip code blocks', 'Pause at headings']);
    expect(settingsFor('voiceover')).toEqual(['Script', 'Original sound', 'Subtitles', 'Speed', 'Style']);
    expect(settingsFor('edit')).toEqual(['Remove background noise', 'Remove ums and uhs', 'Shorten long pauses', 'Loudness', 'File type']);
    expect(settingsFor('convert')).toEqual(['Keep my pitch', 'File type']);
    expect(settingsFor('transcribe')).toEqual(['Name the speakers', 'Timestamps']);
  });
});
