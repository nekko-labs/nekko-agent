export type VoiceEngine = 'apple' | 'whisper';

export interface VoiceSettings {
  enabled?: boolean;
  /** Which recognizer dictation runs on; unset means Apple's where it is supported, else Whisper. */
  engine?: VoiceEngine;
  modelPath?: string;
  runtimePath?: string;
  language?: string;
  deviceId?: string;
  /** 0–100; higher values detect quieter speech. */
  sensitivity?: number;
  silenceMs?: number;
  commandsEnabled?: boolean;
  threads?: number;
  idleSeconds?: number;
  /** The first-open voice video has been shown (closed any way). */
  introSeen?: boolean;
  /** The user's own words: how to write a name, and what it is misheard as. */
  words?: VoiceWord[];
  /** Picked-up names the user said no to; never offered again. */
  ignoredWords?: string[];
  /** Commands the user made: saying "Nekko, <say>" sends `text`. */
  commands?: VoiceCommand[];
  /** An ffmpeg of the user's own (any build, GPL included); unset finds one or uses the downloaded LGPL build. Never settable from a phone. */
  ffmpegPath?: string;
}
/** The languages live translation runs between, as Whisper codes (`LANGUAGES` in crates/nekko-js/src/interpret.rs). */
export const INTERPRET_LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'pl', 'ru', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko'] as const;
export type InterpretLanguage = (typeof INTERPRET_LANGUAGES)[number];
/** The two languages of a live translation (`Session.interpret`). */
export interface Interpret { a: InterpretLanguage; b: InterpretLanguage; }
export function interpretOk(v: unknown): v is Interpret {
  const known = INTERPRET_LANGUAGES as readonly unknown[];
  return only(v, ['a', 'b']) && known.includes(v.a) && known.includes(v.b) && v.a !== v.b;
}

export interface VoiceWord { text: string; heard?: string[]; }
export interface VoiceCommand { id: string; say: string; text: string; }
/** A name picked up from the user's projects or chats (`voice:words`); `chats` is how many it is in. */
export interface LearnedWord { text: string; from: 'project' | 'chats'; chats?: number; }
export const VOICE_LIMITS = { words: 200, ignoredWords: 500, commands: 100, word: 64, heard: 8, say: 60, text: 4000, id: 64 } as const;

/** A trimmed single line of 1 to `max` characters. */
const line = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && [...v].length <= max && v.trim() === v && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v);
const only = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));

/** Whether a `voice.<key>` list is one the app would write. The phone gate checks with it (phone.rs holds its twin). */
export function voiceListOk(key: 'words' | 'ignoredWords' | 'commands', value: unknown): boolean {
  if (!Array.isArray(value) || value.length > VOICE_LIMITS[key]) return false;
  const L = VOICE_LIMITS;
  if (key === 'ignoredWords') return value.every((w) => line(w, L.word));
  if (key === 'words')
    return value.every((w) => only(w, ['text', 'heard']) && line(w.text, L.word) && (w.heard === undefined || (Array.isArray(w.heard) && w.heard.length <= L.heard && w.heard.every((h) => line(h, L.word)))));
  return (
    value.every((c) => only(c, ['id', 'say', 'text']) && typeof c.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(c.id) && line(c.say, L.say) && typeof c.text === 'string' && c.text.trim() !== '' && [...c.text].length <= L.text) &&
    new Set(value.map((c) => (c as VoiceCommand).id)).size === value.length
  );
}

/** `installed`, `installing` and `error` speak for the active engine; `apple` and `whisper` for each. */
export interface VoiceStatus {
  installed: boolean;
  installing: boolean;
  progress: number;
  running: boolean;
  modelPath?: string;
  runtimePath?: string;
  error?: string;
  supported: boolean;
  engine: VoiceEngine;
  apple: { supported: boolean; installed: boolean; installing: boolean; locale?: string; reason?: string; error?: string };
  whisper: { installed: boolean; installing: boolean; progress: number; error?: string };
}
export interface VoicePermission { status: string; platform: string; }
