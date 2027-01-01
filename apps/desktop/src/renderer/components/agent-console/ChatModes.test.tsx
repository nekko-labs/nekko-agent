import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_CHAT_PARAMS, type Session, type VoiceChatParams, type VoiceTask } from '@nekko-agent/shared';
import { pairedPreset, saveStageFields } from './photoStage.js';
import { chatModeOf, chatModesFor, ChatModePicker } from './ChatModePicker.js';
import { ConfigurationsChip, configurationsOpenOf, panelModeOf } from './ConfigurationsPanel.js';
import { isRecording, localeLanguage, mediaPathsOf, voiceLanguageOf, voicesForLanguage, RUNNABLE_VOICE_TASKS, suggestVoiceTask, VoiceConfigurations, VoiceTaskSettings, voiceParamsOf } from './VoiceConfigurations.js';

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

describe('the Configurations panel', () => {
  it('belongs to Voice, Photo and Video; Chat keeps its popover', () => {
    expect(panelModeOf(undefined)).toBeNull();
    expect(panelModeOf('multimodal')).toBeNull();
    expect(panelModeOf('voice')).toBe('voice');
    expect(panelModeOf('image')).toBe('photo');
    expect(panelModeOf('video')).toBe('video');
  });
  it('is open unless the chat was left folded, and starts folded in a short window', () => {
    expect(configurationsOpenOf({}, 800)).toBe(true);
    expect(configurationsOpenOf({}, 500)).toBe(false);
    expect(configurationsOpenOf({ configurationsOpen: false }, 800)).toBe(false);
    expect(configurationsOpenOf({ configurationsOpen: true }, 500)).toBe(true);
  });
  it('opens when the mode is switched to Voice, Photo or Video, and not for Chat', async () => {
    const calls: Array<Record<string, unknown>> = [];
    (globalThis as { window?: unknown }).window = { innerHeight: 800, nekko: { getSession: async () => ({}), engineModels: async () => [], setSessionOptions: async (_id: string, patch: Record<string, unknown>) => { calls.push(patch); return null; } } };
    const { choosePanelMode } = await import('./ChatModePicker.js');
    for (const type of ['voice', 'image', 'video', 'multimodal'] as const) await choosePanelMode('s', type).catch(() => {});
    expect(calls).toEqual([
      { chatType: 'voice', configurationsOpen: true },
      { chatType: 'image', configurationsOpen: true },
      { chatType: 'video', configurationsOpen: true },
      { chatType: 'multimodal' },
    ]);
    window.innerHeight = 480;
    Object.assign(window.nekko, {
      getSession: async () => ({ imageParams: { modelId: 'mine', width: 1024 } }),
      engineModels: async () => ['clip', 'other', 'mine'].map(id => ({ id, modality: 'image' })),
      engineImageCompanions: async (id: string) => ({ ready: true, defaults: { steps: 28, cfgScale: 4, width: 1024 }, capabilities: [id === 'clip' ? 'video' : 'create'] }),
    });
    await choosePanelMode('s', 'image', { chatType: 'video', imageParams: { modelId: 'mine', width: 1024 } } as Session);
    expect(calls.at(-1)).toEqual({ chatType: 'image', configurationsOpen: false });
    Object.assign(window.nekko, { getSession: async () => ({ imageParams: { modelId: 'clip', width: 576, videoFrames: 81, steps: 8, cfgScale: 1 } }) });
    await choosePanelMode('s', 'image', { chatType: 'video', imageParams: { modelId: 'clip', width: 1024 } } as Session);
    expect(calls.at(-1)).toMatchObject({ chatType: 'image', imageParams: { modelId: 'other', width: 576, videoFrames: 81, steps: 28, cfgScale: 4 } });
    await choosePanelMode('s', 'multimodal', { chatType: 'video' } as Session);
    await choosePanelMode('s', 'image', { chatType: 'multimodal' } as Session);
    expect(calls.at(-1)).toMatchObject({ chatType: 'image', imageParams: { modelId: 'other', width: 576, videoFrames: 81 } });
    Object.assign(window.nekko, { photoFields: async () => true });
    await choosePanelMode('s', 'image', { chatType: 'multimodal' } as Session);
    expect(calls.at(-1)).toMatchObject({ chatType: 'image', imageFields: { modelId: 'other', steps: 28, cfgScale: 4 } });
    expect(calls.at(-1)).not.toHaveProperty('imageParams');
    expect(calls.at(-1)?.imageFields).not.toHaveProperty('videoFrames');
    let modernOwner = false;
    Object.assign(window.nekko, { getSessionPage: async () => ({ photoFieldsSupported: modernOwner, imageParams: { modelId: 'clip', width: 576, videoFrames: 81 } }) });
    await saveStageFields('@older:s', { width: 768, height: 512 });
    expect(calls.at(-1)?.imageParams).toMatchObject({ modelId: 'clip', width: 768, height: 512 });
    expect(calls.at(-1)?.imageParams).not.toHaveProperty('videoFrames');
    await expect(saveStageFields('@older:s', { videoFrames: null })).rejects.toThrow('Update the paired computer');
    await choosePanelMode('@older:s', 'image', { chatType: 'video' } as Session);
    expect(calls.at(-1)).toEqual({ chatType: 'image', configurationsOpen: false });
    const preset = { id: 'v', name: 'Wide', mode: 'video' as const, params: { modelId: 'wan', width: 1024, height: 576 } };
    await pairedPreset('@older:s', preset);
    expect(calls.at(-1)).toEqual({ imageParams: preset.params });
    await pairedPreset('@older:s', { ...preset, params: { ...preset.params, videoFrames: 81 } });
    expect(calls.at(-1)).toEqual({ imageParams: preset.params });
    modernOwner = true;
    await pairedPreset('@newer:s', preset);
    expect(calls.at(-1)).toEqual({ imageFields: { ...preset.params, videoFrames: null } });
    await pairedPreset('@newer:s', { ...preset, params: { ...preset.params, videoFrames: 81 } });
    expect(calls.at(-1)).toEqual({ imageFields: { ...preset.params, videoFrames: 81 } });

    await saveStageFields('@newer:s', { width: 768, height: 512 });
    expect(calls.at(-1)).toEqual({ imageFields: { width: 768, height: 512 } });
    await Promise.all([
      choosePanelMode('s', 'image', { chatType: 'video', imageParams: { modelId: 'clip' } } as Session),
      choosePanelMode('s', 'multimodal'),
    ]);
    expect(calls.at(-1)).toMatchObject({ chatType: 'multimodal' });
    Object.assign(window.nekko, { engineModels: async () => [{ id: 'clip', modality: 'image' }] });
    await choosePanelMode('s', 'image', { chatType: 'video', imageParams: { modelId: 'clip' } } as Session);
    expect(calls.at(-1)).toMatchObject({ chatType: 'image', configurationsOpen: true });
    delete (globalThis as { window?: unknown }).window;
  });
  it('says the folded summary as persona and task, or model and shape', () => {
    const chip = (session: Partial<Session>) => renderToStaticMarkup(<ConfigurationsChip session={{ id: 's', ...session } as Session} open={false} onToggle={() => {}} />);
    expect(chip({ chatType: 'voice', voiceParams: { task: 'narrate' } })).toContain('System default · Narrate');
    expect(chip({ chatType: 'image', imageParams: { width: 1024, height: 576 } } as Partial<Session>)).toContain('16:9');
    expect(chip({ chatType: 'video', imageParams: { videoFrames: 81 } } as Partial<Session>)).toContain('· 5 s');
    expect(chip({ chatType: 'voice' })).toContain('aria-expanded="false"');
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

  it('offers four subtitle choices for a voice over, and reads the old on/off switch', () => {
    const html = renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'voiceover' }} save={() => {}} />);
    for (const label of ['Off', 'File', 'In the video (soft)', 'Burned in']) expect(html).toContain(label);
    expect(voiceParamsOf({ voiceParams: { subtitles: false as never } }).subtitles).toBe('off');
    expect(voiceParamsOf({ voiceParams: { subtitles: true as never } }).subtitles).toBe('soft');
    expect(voiceParamsOf({ voiceParams: { subtitles: 'burned' } }).subtitles).toBe('burned');
  });

  it('fills a chat\'s partial settings from the defaults', () => {
    expect(voiceParamsOf({ voiceParams: { task: 'edit' } })).toEqual({ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'edit' });
  });

  it('draws the task row and the voice as the panel\'s first rows, inside the message box', () => {
    const html = renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'voiceover' } } as Session} onChange={() => {}} />);
    expect(html).toContain('data-configurations-panel="voice"');
    expect(html.indexOf('aria-label="Task"')).toBeLessThan(html.indexOf('data-config-persona="voice"'));
    expect(html).toContain('Applies to this chat');
    // The voice lives in the persona row, not again among the settings.
    expect(html).not.toContain('data-voice-setting="Voice"');
    // Voice over runs now: no not-yet line, and a hint says what the typed words are for the chosen script.
    expect(html).not.toContain('data-voice-task-not-yet');
    expect(html).toContain('data-voiceover-hint');
    expect(html).toContain('what the voice over is about');
  });

  it('changes the hint with the Script setting', () => {
    const hint = (script: 'write' | 'mine' | 'translate') => renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'voiceover', script } } as Session} onChange={() => {}} />);
    expect(hint('mine')).toContain('Type the words to say');
    expect(hint('translate')).toContain('language to translate into');
    expect(hint('translate')).toContain('Translate to');
    expect(renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'edit' } } as Session} onChange={() => {}} />)).not.toContain('data-voiceover-hint');
  });

  it('runs Edit and says nothing is missing for it', () => {
    expect(RUNNABLE_VOICE_TASKS.has('edit')).toBe(true);
    expect(RUNNABLE_VOICE_TASKS.has('transcribe')).toBe(true);
    expect(isRecording('/a/take 3.M4A')).toBe(true);
    expect(isRecording('/a/clip.mp4')).toBe(true);
    expect(isRecording('/a/notes.md')).toBe(false);
    const html = renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'edit' } } as Session} onChange={() => {}} />);
    expect(html).not.toContain('data-voice-task-not-yet');
  });

  it('has no voice row at all for Edit and Transcribe', () => {
    for (const task of ['edit', 'transcribe'] as const) {
      const html = renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task } } as Session} onChange={() => {}} />);
      expect(html).not.toContain('data-config-persona');
    }
  });

  it('shows only the settings of the chosen task', () => {
    const settingsFor = (task: VoiceTask) => {
      const params: VoiceChatParams = { ...DEFAULT_VOICE_CHAT_PARAMS, task };
      return [...renderToStaticMarkup(<VoiceTaskSettings params={params} save={() => {}} />).matchAll(/data-voice-setting="([^"]+)"/g)].map((m) => m[1]);
    };
    expect(settingsFor('narrate')).toEqual(['Voice', 'Language', 'Speed', 'Style', 'File type', 'Skip code blocks', 'Pause at headings']);
    expect(settingsFor('voiceover')).toEqual(['Script', 'Language', 'Video speaks', 'Original sound', 'Subtitles', 'Speed', 'Style', 'Runs long']);
    expect(settingsFor('edit')).toEqual(['Remove background noise', 'Noise reduction', 'Cut low rumble', 'Remove ums and uhs', 'Shorten long pauses', 'Longest pause kept', 'Loudness', 'File type']);
    // A step that is off does not draw its own detail row.
    const off: VoiceChatParams = { ...DEFAULT_VOICE_CHAT_PARAMS, task: 'edit', denoise: false, shortenPauses: false };
    const rows = [...renderToStaticMarkup(<VoiceTaskSettings params={off} save={() => {}} />).matchAll(/data-voice-setting="([^"]+)"/g)].map((m) => m[1]);
    expect(rows).toEqual(['Remove background noise', 'Cut low rumble', 'Remove ums and uhs', 'Shorten long pauses', 'Loudness', 'File type']);
    // Removing ums is a switch now, on by default, and offers the speech models while they are missing.
    expect(renderToStaticMarkup(<VoiceTaskSettings params={off} save={() => {}} />)).not.toContain('data-voice-fillers-soon');
    expect(DEFAULT_VOICE_CHAT_PARAMS.removeFillers).toBe(true);
    const fillers = (removeFillers: boolean) => renderToStaticMarkup(<VoiceTaskSettings params={{ ...off, removeFillers }} save={() => {}} />);
    expect(fillers(true)).toMatch(/aria-label="Remove ums and uhs"[^>]*aria-checked="true"|aria-checked="true"[^>]*aria-label="Remove ums and uhs"/);
    expect(fillers(false)).toMatch(/aria-label="Remove ums and uhs"[^>]*aria-checked="false"|aria-checked="false"[^>]*aria-label="Remove ums and uhs"/);
    // OpenVoice keeps the original's rhythm and intonation, so there is no pitch switch.
    expect(settingsFor('convert')).toEqual(['File type']);
    expect(settingsFor('transcribe')).toEqual(['Name the speakers', 'Speakers', 'Timestamps', 'Language', 'Save as']);
  });

  it('runs Narrate and Transcribe, and offers the speaker count only while speakers are named', () => {
    expect([...RUNNABLE_VOICE_TASKS].sort()).toEqual(['convert', 'edit', 'narrate', 'transcribe', 'voiceover']);
    const rows = (speakers: boolean) => [...renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'transcribe', speakers }} save={() => {}} />).matchAll(/data-voice-setting="([^"]+)"/g)].map((m) => m[1]);
    expect(rows(false)).toEqual(['Name the speakers', 'Timestamps', 'Language', 'Save as']);
    const html = renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'transcribe' }} save={() => {}} />);
    expect(html).toContain('>Auto<');
    expect(html).toContain('data-transcribe-language');
    expect(DEFAULT_VOICE_CHAT_PARAMS).toMatchObject({ transcribeLanguage: 'auto', speakerCount: 0, transcriptFiles: 'both' });
  });

  it('offers the voices that speak the chosen language, and says why Kokoro is missing for another', () => {
    const voices = [
      { id: 'kokoro:af_heart', name: 'Heart', locale: 'en-US', sample: 'Warm', engine: 'kokoro' },
      { id: 'Samantha', name: 'Samantha', locale: 'en-US', sample: '', engine: 'system' },
      { id: 'Kyoko', name: 'Kyoko', locale: 'ja-JP', sample: '', engine: 'system' },
      { id: 'cmn', name: 'Mandarin', locale: 'cmn', sample: '', engine: 'system' },
    ] as never[];
    expect(voicesForLanguage(voices, null, true).voices).toHaveLength(4);
    expect(voicesForLanguage(voices, 'en', true).voices.map((v) => v.name)).toEqual(['Heart', 'Samantha']);
    const ja = voicesForLanguage(voices, 'ja', true);
    expect(ja.voices.map((v) => v.name)).toEqual(['Kyoko']);
    expect(ja.note).toContain('Kokoro voices are English only');
    expect(voicesForLanguage(voices, 'zh', true).voices.map((v) => v.name)).toEqual(['Mandarin']);
    expect(voicesForLanguage(voices, 'de', true).note).toContain('no German voice');
    expect(localeLanguage('ja_JP')).toBe('ja');
  });

  it('speaks the pick, and for Translate the target (English until picked)', () => {
    const lang = (task: VoiceTask, script: VoiceChatParams['script'], voiceLanguage: string) => voiceLanguageOf({ task, script, voiceLanguage });
    expect(lang('narrate', 'write', 'auto')).toBeNull();
    expect(lang('narrate', 'write', 'es')).toBe('es');
    expect(lang('voiceover', 'translate', 'auto')).toBe('en');
    expect(lang('voiceover', 'translate', 'fr')).toBe('fr');
    expect(lang('transcribe', 'write', 'fr')).toBeNull();
    expect(DEFAULT_VOICE_CHAT_PARAMS).toMatchObject({ voiceLanguage: 'auto', runsLong: 'ask' });
  });

  it('draws the Translate target and Runs long pickers', () => {
    const html = renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'voiceover', script: 'translate', voiceLanguage: 'fr' }} save={() => {}} />);
    expect(html).toContain('aria-label="Translate to"');
    expect(html).toMatch(/<option value="fr" selected="">French<\/option>/);
    for (const label of ['Ask me', 'Speed up', 'Trim', 'Let it run over']) expect(html).toContain(label);
    const mine = renderToStaticMarkup(<VoiceTaskSettings params={{ ...DEFAULT_VOICE_CHAT_PARAMS, task: 'voiceover', script: 'mine' }} save={() => {}} />);
    expect(mine).not.toContain('Video speaks');
  });

  it('finds the recordings and videos among the attachments', () => {
    expect(mediaPathsOf(['/a/README.md', '/a/Team sync.MP4', '/a/take.m4a', '/a/pic.png'])).toEqual(['/a/Team sync.MP4', '/a/take.m4a']);
  });

  it('shows no "not yet" note for Transcribe', () => {
    const html = renderToStaticMarkup(<VoiceConfigurations session={{ id: 's', chatType: 'voice', voiceParams: { task: 'transcribe' } } as Session} onChange={() => {}} />);
    expect(html).not.toContain('data-voice-task-not-yet');
  });
});
