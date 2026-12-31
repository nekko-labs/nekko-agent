/**
 * Saved configurations for Voice, Photo and Video: a name on the settings a
 * mode's Configurations panel keeps per chat (`voiceParams`, `imageParams`).
 * Chat has its own (saved-modes.ts). A configuration is only a shortcut for
 * settings that already exist per chat; applying one is the same as setting
 * each by hand, and it adds no permission. They are scoped per mode, live in
 * the profile's settings (`mediaConfigurations`) and sync with it.
 * See spec/chat/chat-modes-and-configurations.md.
 */
import { DEFAULT_IMAGE_CHAT_PARAMS, DEFAULT_VOICE_CHAT_PARAMS, type ImageChatParams, type VoiceChatParams } from './chat.js';

export type MediaConfigMode = 'voice' | 'photo' | 'video';

export interface MediaConfiguration {
  id: string;
  name: string;
  mode: MediaConfigMode;
  /** `VoiceChatParams` for voice, `ImageChatParams` for photo and video (video keeps its model, shape and length only). */
  params: Partial<VoiceChatParams> | Partial<ImageChatParams>;
}

/** What holds a mode's settings: a chat, or a configuration shaped like one. */
export interface ParamHolder { voiceParams?: Partial<VoiceChatParams>; imageParams?: Partial<ImageChatParams> }

export const MAX_CONFIGURATIONS_PER_MODE = 24;

/** The image settings each mode saves. Video's panel holds a model, a shape and a length; Photo's adds how it samples. */
const IMAGE_KEYS: Record<'photo' | 'video', ReadonlyArray<keyof ImageChatParams>> = {
  photo: ['modelId', 'width', 'height', 'steps', 'cfgScale', 'seed'],
  video: ['modelId', 'width', 'height', 'videoFrames'],
};

/** A chat's settings for `mode`, in the form a configuration keeps (defaults filled in, undefined dropped). */
export function configParamsOf(mode: MediaConfigMode, session: ParamHolder): MediaConfiguration['params'] {
  if (mode === 'voice') {
    const all: Record<string, unknown> = { ...DEFAULT_VOICE_CHAT_PARAMS, ...session.voiceParams };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Partial<VoiceChatParams>;
  }
  const all = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...session.imageParams } as Record<string, unknown>;
  return Object.fromEntries(IMAGE_KEYS[mode].filter((k) => all[k] !== undefined).map((k) => [k, all[k]])) as Partial<ImageChatParams>;
}

/** The session patch that applies a configuration: video leaves how the chat samples as it is. */
export function configPatch(config: MediaConfiguration, session: ParamHolder): { voiceParams?: Partial<VoiceChatParams>; imageParams?: ImageChatParams } {
  if (config.mode === 'voice') {
    // A configuration with no voice means the default voice, so the chat's own voice does not linger.
    const own: VoiceChatParams = { ...DEFAULT_VOICE_CHAT_PARAMS, ...session.voiceParams };
    delete own.voiceId;
    return { voiceParams: { ...own, ...(config.params as Partial<VoiceChatParams>) } };
  }
  const own: ImageChatParams = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...session.imageParams };
  // A clip configuration with no length means the usual one, so the chat's own does not linger.
  if (config.mode === 'video') delete own.videoFrames;
  return { imageParams: { ...own, ...(config.params as Partial<ImageChatParams>) } };
}

const same = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
};

/** The configurations of `mode` in the user's list, in the order they keep. */
export function mediaConfigurations(settings: { mediaConfigurations?: MediaConfiguration[] } | null | undefined, mode: MediaConfigMode): MediaConfiguration[] {
  return (settings?.mediaConfigurations ?? []).filter((c) => c.mode === mode);
}

/** The saved configuration a chat's settings equal, if any (the folded chip names it). */
export function matchMediaConfiguration(list: readonly MediaConfiguration[], mode: MediaConfigMode, session: ParamHolder): MediaConfiguration | undefined {
  const now = configParamsOf(mode, session) as Record<string, unknown>;
  return list.find((c) => c.mode === mode && same(now, configParamsOf(mode, c.mode === 'voice' ? { voiceParams: c.params as Partial<VoiceChatParams> } : { imageParams: c.params as Partial<ImageChatParams> }) as Record<string, unknown>));
}

export function newMediaConfigurationId(name: string, list: readonly MediaConfiguration[]): string {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'configuration';
  let id = base, n = 2;
  while (list.some((c) => c.id === id)) id = `${base}-${n++}`;
  return id;
}

/** The name a person typed, trimmed and cut to a readable length. */
export const cleanConfigurationName = (name: string): string => name.trim().replace(/\s+/g, ' ').slice(0, 40);

/** The configuration starred as `mode`'s default, when it is still in the list. */
export function defaultMediaConfiguration(
  settings: { mediaConfigurations?: MediaConfiguration[]; defaultMediaConfigurations?: Partial<Record<MediaConfigMode, string>> } | null | undefined,
  mode: MediaConfigMode,
): MediaConfiguration | undefined {
  const id = settings?.defaultMediaConfigurations?.[mode];
  return id ? mediaConfigurations(settings, mode).find((c) => c.id === id) : undefined;
}

/** What a chat that has no settings of its own for `chatType` starts with: its mode's starred configuration, else nothing. */
export function defaultStartPatch(
  settings: Parameters<typeof defaultMediaConfiguration>[0],
  chatType: 'voice' | 'image' | 'video' | string | undefined,
  session: ParamHolder = {},
): ReturnType<typeof configPatch> {
  const mode: MediaConfigMode | null = chatType === 'voice' ? 'voice' : chatType === 'image' ? 'photo' : chatType === 'video' ? 'video' : null;
  if (!mode) return {};
  // A chat that already has its own settings for the mode keeps them.
  if (mode === 'voice' ? session.voiceParams : session.imageParams) return {};
  const config = defaultMediaConfiguration(settings, mode);
  return config ? configPatch(config, session) : {};
}
