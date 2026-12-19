/**
 * What a paired phone may do in a Voice chat: run a voice turn (Narrate,
 * Voice over, Edit, Convert, Transcribe) on the computer, change the chat's
 * voice settings, list the voices it may pick and fetch a result.
 *
 * A phone never names a path. A recording or video arrives through
 * `attachment:upload`, which attaches it to the chat, and the computer reads
 * the newest file in that chat's own attachments folder. A phone may use a
 * voice that already exists (Convert), but never makes or deletes one, never
 * installs or removes a voice download and never sets ffmpeg: consent and
 * downloads happen on the computer (decision: spec/phone/voice-chats.md).
 */

export const PHONE_VOICE_POLICY = {
  requestKeys: ['sessionId', 'task', 'prompt', 'params', 'attachment'],
  tasks: ['narrate', 'voiceover', 'edit', 'convert', 'transcribe'],
  /** `VoiceChatParams`, in the order the panel draws them. Anything else is refused. */
  paramKeys: [
    'task', 'voiceId', 'speed', 'style', 'format', 'skipCode', 'pauseAtHeadings', 'script', 'originalSound',
    'subtitles', 'runsLong', 'voiceLanguage', 'denoise', 'removeFillers', 'shortenPauses', 'loudness', 'noiseStrength', 'maxPause', 'highPass',
    'keepPitch', 'speakers', 'timestamps', 'transcribeLanguage', 'speakerCount', 'transcriptFiles',
  ],
  switchKeys: [
    'skipCode', 'pauseAtHeadings', 'subtitles', 'denoise', 'removeFillers', 'shortenPauses', 'highPass', 'keepPitch',
    'speakers', 'timestamps',
  ],
  enums: {
    style: ['neutral', 'warm', 'bright', 'calm'],
    format: ['mp3', 'wav', 'm4a'],
    script: ['write', 'mine', 'translate'],
    originalSound: ['lower', 'mute', 'keep'],
    loudness: ['podcast', 'video', 'none'],
    noiseStrength: ['light', 'medium', 'strong'],
    transcriptFiles: ['both', 'txt', 'srt'],
    /** Voice over's Runs long: ask in the reply, speed the line up, shorten its words, or let it run over. */
    runsLong: ['ask', 'speed', 'trim', 'over'],
  },
  speed: [0.5, 2],
  maxPause: [0.25, 5],
  speakerCount: [0, 6],
  /** A Whisper language code (`de`, `pt-BR`), or `auto`: `transcribeLanguage` (and Voice over's Video speaks) and `voiceLanguage`. */
  languagePattern: '^(auto|[a-z]{2,3}(-[A-Za-z]{2,4})?)$',
  voiceIdChars: 100,
  /** A file already attached to the chat, by its name (never a path): at most this long. */
  attachmentChars: 255,
  /** Narrate reads an attached file of these types aloud when nothing is typed (the desktop's `SCRIPT_FILE`). */
  scriptExtensions: ['txt', 'md', 'markdown', 'mdx', 'text', 'rst'],
  /**
   * Redo and version channels (Change class, signed): the fields each takes. A signed request carries no
   * fractions, so a redo that reads again carries its speed as `speedPercent`, a whole number from
   * `speedPercents` (the desktop's speeds times 100); the computer turns it back into a speed. Absent keeps the
   * part's own speed. A version switch reads nothing again, so it takes none. No path, no voice making.
   */
  redoChannels: {
    'chat:narrateRedo': ['sessionId', 'messageId', 'part', 'voiceId', 'speedPercent', 'text'],
    'chat:narrateRedoAll': ['sessionId', 'messageId', 'voiceId', 'speedPercent'],
    'chat:narrateVersion': ['sessionId', 'messageId', 'part', 'version'],
    'chat:voiceOverRedo': ['sessionId', 'messageId', 'line', 'voiceId', 'speedPercent', 'text'],
    'chat:voiceOverRedoAll': ['sessionId', 'messageId', 'voiceId', 'speedPercent'],
    'chat:voiceOverVersion': ['sessionId', 'messageId', 'line', 'version'],
    // Ask me's one-tap fixes for lines that run long: the lines it listed, or just `lines` (0-based).
    'chat:voiceOverFit': ['sessionId', 'messageId', 'fix', 'lines'],
  },
  /** `chat:voiceOverFit`'s fixes: shorten the words, speed the line up, or let it run over. */
  fitFixes: ['trim', 'speed', 'over'],
  /** The speeds a redo may ask for, as whole percents: the desktop's 0.8, 0.9, 1, 1.1 and 1.25 times 100. */
  speedPercents: [80, 90, 100, 110, 125],
  /** A part or line index, a version number, and the words of one redone part or line. */
  redoIndex: 1999,
  redoVersion: 999,
  redoTextChars: 8000,
  /** The typed script or brief: the same cap as the computer's own turns. */
  promptChars: 40000,
  sessionIdChars: 128,
  /** `voice:phoneOptions`: at most this many voices of each kind. */
  voices: 300,
  voiceView: ['engine', 'id', 'locale', 'name', 'sample'],
  madeVoiceView: ['id', 'name'],
  readyKeys: ['convert', 'enabled', 'ffmpeg', 'kokoro', 'transcribe'],
  /** `voice:resultFetch(chatId, messageId, kind, index, offset)`: one piece of a result file. */
  resultKinds: ['audio', 'saved', 'transcript', 'voiceOver'],
  resultChunkBytes: 3 * 1024 * 1024,
  resultMaxBytes: 200_000_000,
  resultView: ['chunk', 'done', 'mime', 'name', 'offset', 'total'],
} as const;

/** The redo and version channels, in the order of `PHONE_VOICE_POLICY.redoChannels`. */
export const PHONE_VOICE_REDO_CHANNELS: readonly string[] = Object.keys(PHONE_VOICE_POLICY.redoChannels);

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A voice id: a Kokoro id, a computer voice's name or a voice made on the computer. Never a path or a flag. */
export function phoneVoiceId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= PHONE_VOICE_POLICY.voiceIdChars && v.trim() === v &&
    !/[\\/\x00-\x1f\x7f]/.test(v) && !v.startsWith('-') && v !== '.' && v !== '..';
}

/** A file name in the chat's own attachments (never a path): no separator, control character or dot name. */
export function phoneAttachmentName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= PHONE_VOICE_POLICY.attachmentChars && v.trim() === v &&
    !/[\\/\x00-\x1f\x7f]/.test(v) && v !== '.' && v !== '..';
}

/** Whether `name` is a text or Markdown file Narrate can read aloud. */
export function phoneScriptFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && (PHONE_VOICE_POLICY.scriptExtensions as readonly string[]).includes(name.slice(dot + 1).toLowerCase());
}

/** Return the offending field, or null. Settings are partial: a missing field keeps the chat's. */
export function phoneVoiceParamsProblem(value: unknown): string | null {
  const p = PHONE_VOICE_POLICY;
  if (!object(value)) return 'voiceParams';
  for (const key of Object.keys(value)) if (!(p.paramKeys as readonly string[]).includes(key)) return key;
  if ('task' in value && !(p.tasks as readonly unknown[]).includes(value.task)) return 'task';
  if ('voiceId' in value && !phoneVoiceId(value.voiceId)) return 'voiceId';
  for (const key of p.switchKeys) if (key in value && typeof value[key] !== 'boolean') return key;
  for (const [key, allowed] of Object.entries(p.enums)) {
    if (key in value && !(allowed as readonly unknown[]).includes(value[key])) return key;
  }
  for (const key of ['speed', 'maxPause'] as const) {
    if (!(key in value)) continue;
    const n = value[key];
    const [min, max] = p[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return key;
  }
  if ('speakerCount' in value) {
    const n = value.speakerCount;
    const [min, max] = p.speakerCount;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max || n === 1) return 'speakerCount';
  }
  for (const key of ['transcribeLanguage', 'voiceLanguage'] as const) {
    if (key in value && !(typeof value[key] === 'string' && new RegExp(p.languagePattern).test(value[key] as string))) return key;
  }
  return null;
}

/** `chat:voiceTurn`: exactly one request object. No path, no recording and no output location in it. */
export function phoneVoiceRequestProblem(value: unknown): string | null {
  const p = PHONE_VOICE_POLICY;
  if (!object(value)) return 'voice request';
  for (const key of Object.keys(value)) if (!(p.requestKeys as readonly string[]).includes(key)) return key;
  if (typeof value.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.sessionId)) return 'sessionId';
  if (!(p.tasks as readonly unknown[]).includes(value.task)) return 'task';
  if ('prompt' in value) {
    // Narrate reads it, so it needs words; the other tasks take a brief or none.
    if (typeof value.prompt !== 'string' || value.prompt.length > p.promptChars) return 'prompt';
  }
  if ('attachment' in value && !phoneAttachmentName(value.attachment)) return 'attachment';
  if (value.task === 'narrate') {
    // Narrate reads the typed words, or, with none, an attached text or Markdown file named by its name.
    const typed = typeof value.prompt === 'string' && !!value.prompt.trim();
    if ('attachment' in value && !phoneScriptFile(value.attachment as string)) return 'attachment';
    if (!typed && !('attachment' in value)) return 'prompt';
  }
  // Optional: a phone leaves it out and the turn uses the chat's saved settings (a signed request cannot carry
  // a fraction such as speed 1.25, so the phone saves settings with `session:setOptions` first).
  if (!('params' in value)) return null;
  const problem = phoneVoiceParamsProblem(value.params);
  if (problem) return problem;
  const params = value.params as Obj;
  if ('task' in params && params.task !== value.task) return 'task';
  return null;
}

/**
 * A redo or version channel's one request object (Change class, signed). Only the fields in
 * `PHONE_VOICE_POLICY.redoChannels[channel]`: a voice to use again (`null` is the default voice, absent keeps the
 * part's own), a speed as a whole percent from `speedPercents` (a signed request has no fractions), edited words,
 * and which part or line and version. Never a path or a voice to make.
 */
export function phoneVoiceRedoProblem(channel: string, args: unknown[]): string | null {
  const p = PHONE_VOICE_POLICY;
  const fields = (p.redoChannels as Record<string, readonly string[]>)[channel];
  if (!fields) return 'channel';
  if (args.length !== 1) return 'redo request';
  const value = args[0];
  if (!object(value)) return 'redo request';
  for (const key of Object.keys(value)) if (!fields.includes(key)) return key;
  if (typeof value.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.sessionId)) return 'sessionId';
  if (typeof value.messageId !== 'string' || !value.messageId || value.messageId.length > 128) return 'messageId';
  for (const key of ['part', 'line'] as const) {
    if (!fields.includes(key)) continue;
    const n = value[key];
    if (!Number.isSafeInteger(n) || (n as number) < 0 || (n as number) > p.redoIndex) return key;
  }
  if (fields.includes('version')) {
    const n = value.version;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > p.redoVersion) return 'version';
  }
  if ('voiceId' in value && value.voiceId !== null && !phoneVoiceId(value.voiceId)) return 'voiceId';
  if ('speedPercent' in value && !(p.speedPercents as readonly unknown[]).includes(value.speedPercent)) return 'speedPercent';
  if ('text' in value && (typeof value.text !== 'string' || !value.text.trim() || value.text.length > p.redoTextChars)) return 'text';
  if (fields.includes('fix') && !(p.fitFixes as readonly unknown[]).includes(value.fix)) return 'fix';
  if ('lines' in value) {
    // Distinct line indexes, at least one: absent means every line the reply listed.
    const lines = value.lines;
    if (!Array.isArray(lines) || !lines.length || lines.length > p.redoIndex + 1 || new Set(lines).size !== lines.length ||
      !lines.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= p.redoIndex)) return 'lines';
  }
  return null;
}

/** `voice:resultFetch` arguments: a message of a chat, which of its files and where to continue. */
export function phoneVoiceFetchProblem(args: unknown[]): string | null {
  const p = PHONE_VOICE_POLICY;
  if (args.length !== 5) return 'result arguments';
  const [chat, message, kind, index, offset] = args;
  if (typeof chat !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(chat)) return 'chat id';
  if (typeof message !== 'string' || !message || message.length > 128) return 'message id';
  if (!(p.resultKinds as readonly unknown[]).includes(kind)) return 'kind';
  if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) > 31) return 'file index';
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > p.resultMaxBytes) return 'offset';
  return null;
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);

/**
 * `voice:phoneOptions` as a phone receives it: the voices a chat may pick
 * (the computer's, Kokoro, and ones made on the computer, named only), and
 * which tasks are ready. No consent statements, clips, folders or pack state.
 */
export function phoneVoiceOptionsView(result: unknown): Obj {
  const p = PHONE_VOICE_POLICY;
  const src = object(result) ? result : {};
  const voices = (Array.isArray(src.voices) ? src.voices : []).filter(object).slice(0, p.voices).flatMap((v) => {
    if (!phoneVoiceId(v.id)) return [];
    const out: Obj = { id: v.id, name: text(v.name, 120) ?? v.id, locale: text(v.locale, 40) ?? '', engine: v.engine === 'kokoro' ? 'kokoro' : 'system' };
    const sample = text(v.sample, 200);
    if (sample) out.sample = sample;
    return [out];
  });
  const made = (Array.isArray(src.madeVoices) ? src.madeVoices : []).filter(object).slice(0, p.voices).flatMap((v) =>
    phoneVoiceId(v.id) ? [{ id: v.id, name: text(v.name, 120) ?? v.id }] : []);
  const ready = object(src.ready) ? src.ready : {};
  return {
    voices,
    madeVoices: made,
    ready: Object.fromEntries(p.readyKeys.map((k) => [k, ready[k] === true])),
  };
}

/** One piece of a result file: bytes in base64, where it started and the file's whole size. */
export function phoneVoiceFetchView(result: unknown): Obj | null {
  const p = PHONE_VOICE_POLICY;
  if (!object(result)) return null;
  const max = Math.ceil(p.resultChunkBytes / 3) * 4;
  if (typeof result.chunk !== 'string' || result.chunk.length > max || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.chunk)) return null;
  if (!Number.isSafeInteger(result.total) || !Number.isSafeInteger(result.offset)) return null;
  return {
    name: text(result.name, 255) ?? 'result',
    mime: text(result.mime, 100) ?? 'application/octet-stream',
    total: result.total,
    offset: result.offset,
    chunk: result.chunk,
    done: result.done === true,
  };
}

const bytesOf = (src: unknown): number => {
  if (typeof src !== 'string') return 0;
  const at = src.indexOf(',');
  const b64 = at < 0 ? '' : src.slice(at + 1);
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
};

const fileView = (f: unknown): unknown => {
  if (!object(f)) return f;
  const { src, ...rest } = f;
  return { ...rest, bytes: typeof f.bytes === 'number' ? f.bytes : bytesOf(src) };
};

/** A part or line without its versions' recordings (`src`): the phone fetches audio, never takes. */
const withoutTakes = (item: unknown): unknown => {
  if (!object(item) || !Array.isArray(item.versions)) return item;
  return { ...item, versions: item.versions.map((v) => (object(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'src')) : v)) };
};

/**
 * A voice reply's files as the phone gets them in `session:get`: each
 * recording and download without its data (`src`), with its size, so the
 * phone shows a player and fetches the file in pieces with `voice:resultFetch`.
 * A long narration's per-part recordings are dropped too.
 */
export function phoneVoiceMessage(m: Obj): Obj {
  const out: Obj = { ...m };
  if (Array.isArray(m.audio)) out.audio = m.audio.map(fileView);
  if (object(m.transcript) && Array.isArray(m.transcript.files)) out.transcript = { ...m.transcript, files: m.transcript.files.map(fileView) };
  if (object(m.voiceOver)) {
    // Where a big result was saved stays on the computer: the phone learns only that there is one (`saved`).
    // Neither where the result was saved nor the video it was made from (`sourcePath`) leaves the computer.
    const { path, sourcePath: _sourcePath, ...rest } = m.voiceOver;
    out.voiceOver = {
      ...rest,
      ...(Array.isArray(rest.files) ? { files: rest.files.map(fileView) } : {}),
      ...(Array.isArray(rest.lines) ? { lines: rest.lines.map(withoutTakes) } : {}),
      ...(typeof path === 'string' && path ? { saved: true } : {}),
    };
  }
  if (object(m.spoken)) {
    let convert = m.spoken.convert;
    if (object(convert)) {
      const { path, ...rest } = convert;
      convert = { ...rest, ...(typeof path === 'string' && path ? { saved: true } : {}) };
    }
    out.spoken = {
      ...m.spoken,
      ...(convert === undefined ? {} : { convert }),
      ...(Array.isArray(m.spoken.parts) ? { parts: m.spoken.parts.map((part) => {
        if (!object(part) || !Array.isArray(part.versions)) return part;
        return withoutTakes(part);
      }) } : {}),
    };
  }
  return out;
}
