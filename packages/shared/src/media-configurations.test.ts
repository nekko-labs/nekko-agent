import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_CHAT_PARAMS, DEFAULT_VOICE_CHAT_PARAMS, clipFrames } from './chat.js';
import { cleanConfigurationName, configParamsOf, defaultMediaConfiguration, defaultStartPatch, configPatch, matchMediaConfiguration, mediaConfigurations, newMediaConfigurationId, type MediaConfiguration } from './media-configurations.js';

const warm: MediaConfiguration = { id: 'warm', name: 'Warm read', mode: 'voice', params: { ...DEFAULT_VOICE_CHAT_PARAMS, voiceId: 'kokoro:bf_emma', speed: 0.9 } };
const wide: MediaConfiguration = { id: 'wide', name: 'Wide', mode: 'video', params: { modelId: 'wan', width: 1024, height: 576 } };
const settings = { mediaConfigurations: [warm, wide, { id: 'sq', name: 'Square', mode: 'photo' as const, params: { modelId: 'flux', width: 1024, height: 1024 } }] };

describe('saved configurations for Voice, Photo and Video', () => {
  it('lists a mode\'s own configurations only', () => {
    expect(mediaConfigurations(settings, 'voice').map((c) => c.id)).toEqual(['warm']);
    expect(mediaConfigurations(settings, 'video').map((c) => c.id)).toEqual(['wide']);
    expect(mediaConfigurations(undefined, 'photo')).toEqual([]);
  });

  it('saves the whole voice settings, a photo\'s sampling too, and a video\'s model and shape only', () => {
    expect(configParamsOf('voice', { voiceParams: { speed: 1.25 } })).toMatchObject({ task: 'narrate', speed: 1.25, format: 'mp3' });
    expect(configParamsOf('photo', { imageParams: { modelId: 'm', width: 512, height: 768, steps: 4, cfgScale: 1, seed: 7 } })).toEqual({ modelId: 'm', width: 512, height: 768, steps: 4, cfgScale: 1, seed: 7 });
    expect(configParamsOf('video', { imageParams: { modelId: 'm', width: 512, height: 768, steps: 4, cfgScale: 1, seed: 7 } })).toEqual({ modelId: 'm', width: 512, height: 768 });
    expect(configParamsOf('photo', {})).toEqual({ ...DEFAULT_IMAGE_CHAT_PARAMS });
  });

  it('applies to the chat: a voice configuration with no voice clears the chat\'s voice; video keeps the chat\'s sampling', () => {
    const none: MediaConfiguration = { id: 'n', name: 'N', mode: 'voice', params: { ...DEFAULT_VOICE_CHAT_PARAMS } };
    expect(configPatch(none, { voiceParams: { voiceId: 'Samantha', speed: 1.1 } }).voiceParams).toMatchObject({ speed: 1, task: 'narrate' });
    expect(configPatch(none, { voiceParams: { voiceId: 'Samantha' } }).voiceParams?.voiceId).toBeUndefined();
    expect(configPatch(warm, {}).voiceParams).toMatchObject({ voiceId: 'kokoro:bf_emma', speed: 0.9 });
    const patch = configPatch(wide, { imageParams: { modelId: 'x', width: 1, height: 1, steps: 9, cfgScale: 2, seed: 3 } });
    expect(patch.imageParams).toEqual({ modelId: 'wan', width: 1024, height: 576, steps: 9, cfgScale: 2, seed: 3, videoFrames: null });
    // A clip's length is saved with it, and one saved without a length does not keep the chat's.
    expect(configParamsOf('video', { imageParams: { modelId: 'm', videoFrames: clipFrames(5) } })).toMatchObject({ videoFrames: 81 });
    expect(configPatch(wide, { imageParams: { ...DEFAULT_IMAGE_CHAT_PARAMS, videoFrames: 81 } }).imageParams?.videoFrames).toBeNull();
  });

  it('names the saved configuration a chat equals, and none once it moves away', () => {
    const list = mediaConfigurations(settings, 'voice');
    expect(matchMediaConfiguration(list, 'voice', { voiceParams: { voiceId: 'kokoro:bf_emma', speed: 0.9 } })?.name).toBe('Warm read');
    expect(matchMediaConfiguration(list, 'voice', { voiceParams: { voiceId: 'kokoro:bf_emma', speed: 1 } })).toBeUndefined();
    const clips = mediaConfigurations(settings, 'video');
    // Sampling is not part of a video configuration, so changing it does not unname it.
    expect(matchMediaConfiguration(clips, 'video', { imageParams: { modelId: 'wan', width: 1024, height: 576, steps: 50, cfgScale: 9, seed: 2 } })?.id).toBe('wide');
    expect(matchMediaConfiguration(clips, 'video', { imageParams: { modelId: 'wan', width: 576, height: 1024, steps: 50, cfgScale: 9, seed: 2 } })).toBeUndefined();
  });

  it('makes unique ids and tidy names', () => {
    expect(newMediaConfigurationId('Warm read!', settings.mediaConfigurations)).toBe('warm-read');
    expect(newMediaConfigurationId('Warm', settings.mediaConfigurations)).toBe('warm-2');
    expect(newMediaConfigurationId('???', [])).toBe('configuration');
    expect(cleanConfigurationName('  a   b  ')).toBe('a b');
    expect(cleanConfigurationName('x'.repeat(80))).toHaveLength(40);
  });
});

describe('the default configuration for new chats', () => {
  const list = [
    { id: 'warm', name: 'Warm read', mode: 'voice' as const, params: { voiceId: 'kokoro:bf_emma', speed: 0.9 } },
    { id: 'wide', name: 'Wide clip', mode: 'video' as const, params: { modelId: 'wan', width: 1024, height: 576 } },
  ];
  const settings = { mediaConfigurations: list, defaultMediaConfigurations: { voice: 'warm', video: 'gone' } };

  it('is the starred configuration of the mode, and nothing when it was deleted', () => {
    expect(defaultMediaConfiguration(settings, 'voice')?.name).toBe('Warm read');
    expect(defaultMediaConfiguration(settings, 'video')).toBeUndefined();
    expect(defaultMediaConfiguration(settings, 'photo')).toBeUndefined();
    expect(defaultMediaConfiguration(null, 'voice')).toBeUndefined();
  });

  it('starts a chat with no settings of its own, and leaves one that has them alone', () => {
    expect(defaultStartPatch(settings, 'voice').voiceParams).toMatchObject({ voiceId: 'kokoro:bf_emma', speed: 0.9 });
    expect(defaultStartPatch(settings, 'voice', { voiceParams: { speed: 1.25 } })).toEqual({});
    expect(defaultStartPatch(settings, 'video')).toEqual({});
    expect(defaultStartPatch(settings, 'multimodal')).toEqual({});
    expect(defaultStartPatch(settings, undefined)).toEqual({});
  });

  it('a Photo or Video default only sets what its mode keeps', () => {
    const s = { mediaConfigurations: list, defaultMediaConfigurations: { video: 'wide' } };
    expect(defaultStartPatch(s, 'video').imageParams).toMatchObject({ modelId: 'wan', width: 1024, height: 576, steps: 28 });
  });
});
