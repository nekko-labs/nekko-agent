/**
 * Saved Voice, Photo and Video configurations from a phone (spec/phone/voice-chats.md).
 *
 * A phone reads the computer's list in `settings:get` (`mediaConfigurations`, and
 * `defaultMediaConfigurations`, the starred one per mode) and applies one to a chat with
 * `mediaConfigurations:apply(chatId, configId)`. The computer builds the chat's settings
 * itself (a configuration may hold a fraction a signed request could not), through the same write
 * as `session:setOptions`, so applying adds no permission.
 *
 * A phone may also save, star (make the default of) and delete one, 2026-12-19 (the owner approved it), with
 * three channels that touch only the saved list: `mediaConfigurations:save(chatId, mode, name)` names the chat's
 * current settings for the mode, `:setDefault(mode, configId | null)` stars one (or clears the star) and
 * `:delete(configId)` removes one. Each is a signed Change call (`PHONE_CHANGE_CHANNELS`), and each answers with the
 * list as `settings:get` shows it. A phone never sends the settings to keep: the computer reads the chat's own. It
 * never renames one. `settings:update` from a phone stays limited to `PHONE_SETTINGS_KEYS`: the list is a profile
 * setting (`AppSettings.mediaConfigurations`) that syncs with the profile, and these channels are the only way in.
 *
 * The request's shape is checked here and in the Rust gate (`crates/nekko-remote/src/phone_media.rs`),
 * which agree through `tests/golden/phone-media.json`.
 */
import { PHONE_VOICE_POLICY } from './phone-access-voice.js';

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export const PHONE_MEDIA_CONFIGURATIONS = {
  applyChannel: 'mediaConfigurations:apply',
  /** Change class, signed: they write the saved list and nothing else. */
  changeChannels: ['mediaConfigurations:save', 'mediaConfigurations:setDefault', 'mediaConfigurations:delete'],
  modes: ['voice', 'photo', 'video'],
  chatIdChars: 128,
  /** An id as the computer makes one (`newMediaConfigurationId`): lowercase letters, digits and `-`. */
  idChars: 64,
  /** A name: trimmed and cut to this many characters on the computer. */
  nameChars: 40,
  perMode: 24,
  /** The settings of each mode a phone is shown (Video keeps its model, shape and length only). */
  imageKeys: { photo: ['modelId', 'width', 'height', 'steps', 'cfgScale', 'seed'], video: ['modelId', 'width', 'height', 'videoFrames'] },
  view: ['id', 'name', 'mode', 'params'],
} as const;

/** The name a person types: a title, so no control character or line break (the computer trims and tidies it). */
const NAME_BAD = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;

const modeOk = (v: unknown): v is string => (PHONE_MEDIA_CONFIGURATIONS.modes as readonly unknown[]).includes(v);

const idOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 &&
  v.length <= PHONE_MEDIA_CONFIGURATIONS.idChars && /^[a-z0-9][a-z0-9-]*$/.test(v);

/** `mediaConfigurations:apply(chatId, configId)`: the offending field, or null. */
export function phoneMediaApplyProblem(args: unknown[]): string | null {
  if (args.length > 2) return 'extra argument';
  if (typeof args[0] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args[0])) return 'chat id';
  if (!idOk(args[1])) return 'configuration id';
  return null;
}

/**
 * One configuration as a phone sees it, or null when it is not one. Its settings keep only the keys its mode
 * holds. A configuration whose settings the computer holds in a form a phone would not send (a fraction in Photo's
 * guidance, say) is still shown: the computer applies it, so nothing is rounded.
 */
function configurationView(entry: unknown): Obj | null {
  if (!object(entry) || !idOk(entry.id) || typeof entry.name !== 'string') return null;
  const mode = entry.mode;
  if (!(PHONE_MEDIA_CONFIGURATIONS.modes as readonly unknown[]).includes(mode)) return null;
  const name = entry.name.trim().slice(0, PHONE_MEDIA_CONFIGURATIONS.nameChars);
  if (!name || /[\u0000-\u001f\u007f]/.test(name)) return null;
  const src = object(entry.params) ? entry.params : {};
  const keys: readonly string[] = mode === 'voice' ? PHONE_VOICE_POLICY.paramKeys : PHONE_MEDIA_CONFIGURATIONS.imageKeys[mode as 'photo' | 'video'];
  const params: Obj = {};
  for (const key of keys) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) params[key] = v;
  }
  return { id: entry.id, name, mode, params };
}

/**
 * `settings:get` as a phone reads it: `mediaConfigurations` (at most `perMode` of each mode, in the order they
 * are kept) and `defaultMediaConfigurations` (a mode's starred id, when that configuration is in the list).
 */
export function phoneMediaConfigurationsView(settings: unknown): { mediaConfigurations: Obj[]; defaultMediaConfigurations: Obj } | null {
  // A computer that never saved one has neither key, and the phone reads that as none.
  if (!object(settings) || !('mediaConfigurations' in settings || 'defaultMediaConfigurations' in settings)) return null;
  const list = Array.isArray(settings.mediaConfigurations) ? settings.mediaConfigurations : [];
  const count: Record<string, number> = {};
  const mediaConfigurations: Obj[] = [];
  for (const entry of list) {
    const view = configurationView(entry);
    if (!view) continue;
    const mode = view.mode as string;
    count[mode] = (count[mode] ?? 0) + 1;
    if (count[mode] > PHONE_MEDIA_CONFIGURATIONS.perMode) continue;
    mediaConfigurations.push(view);
  }
  const stars = object(settings.defaultMediaConfigurations) ? settings.defaultMediaConfigurations : {};
  const defaults: Obj = {};
  for (const mode of PHONE_MEDIA_CONFIGURATIONS.modes) {
    const id = stars[mode];
    if (typeof id === 'string' && mediaConfigurations.some((c) => c.mode === mode && c.id === id)) defaults[mode] = id;
  }
  return { mediaConfigurations, defaultMediaConfigurations: defaults };
}

const chatIdOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);

/**
 * `mediaConfigurations:save(chatId, mode, name)`: the offending field, or null. The name is what the person typed:
 * at least one visible character, at most `nameChars` characters, no control character or line break. The chat's
 * settings are never in the request.
 */
export function phoneMediaSaveProblem(args: unknown[]): string | null {
  if (args.length > 3) return 'extra argument';
  if (!chatIdOk(args[0])) return 'chat id';
  if (!modeOk(args[1])) return 'mode';
  const name = args[2];
  if (typeof name !== 'string' || !name.trim() || name.length > PHONE_MEDIA_CONFIGURATIONS.nameChars || NAME_BAD.test(name)) return 'name';
  return null;
}

/** `mediaConfigurations:setDefault(mode, configId | null)`: null clears the mode's star. */
export function phoneMediaSetDefaultProblem(args: unknown[]): string | null {
  if (args.length > 2) return 'extra argument';
  if (!modeOk(args[0])) return 'mode';
  if (args[1] !== null && !idOk(args[1])) return 'configuration id';
  return null;
}

/** `mediaConfigurations:delete(configId)`. */
export function phoneMediaDeleteProblem(args: unknown[]): string | null {
  if (args.length > 1) return 'extra argument';
  if (!idOk(args[0])) return 'configuration id';
  return null;
}
