/** Removes HTML tags until none are left: taking one out can join the text around it into another. */
function withoutTags(text: string): string {
  let before: string;
  do {
    before = text;
    text = text.replace(/<\/?[a-z][^>\n]*>/gi, '');
  } while (text !== before);
  return text;
}

/** What a reply sounds like: its words, without code, link addresses or Markdown marks. */
export function speakable(markdown: string): string {
  const words = markdown
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[^\n]*(?=\n|$)|$)/gm, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<?https?:\/\/[^\s>)]+>?/g, 'link');
  return withoutTags(words)
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, '')
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/[ \t]*\|[ \t]*/g, ', ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S(?:[^*_\n]*\S)?)[*_](?=\W|$)/gm, '$1$2')
    .replace(/^[, \t]+|[, \t]+$/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Lines, and sentences of a long line: one long utterance can stall some system voices. */
export function speechParts(text: string, max = 240): string[] {
  const parts: string[] = [];
  for (const line of text.split('\n')) {
    let part = '';
    for (const sentence of line.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? []) {
      if (part && part.length + sentence.length > max) { parts.push(part.trim()); part = ''; }
      part += sentence;
    }
    if (part.trim()) parts.push(part.trim());
  }
  return parts;
}

/** The computer's own voices. A voice that is not local would send the reply to a server, so it is never used. */
async function localVoices(speech: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const read = () => speech.getVoices().filter((v) => v.localService);
  if (read().length) return read();
  // The list loads on first use.
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); speech.removeEventListener('voiceschanged', done); resolve(); };
    const timer = setTimeout(done, 2000);
    speech.addEventListener('voiceschanged', done);
  });
  return read();
}

export function pickVoice<V extends Pick<SpeechSynthesisVoice, 'lang' | 'default'>>(voices: readonly V[], language: string): V | undefined {
  const base = (l: string) => l.toLowerCase().split(/[-_]/)[0];
  const same = voices.filter((v) => base(v.lang) === base(language));
  const pool = same.length ? same : voices;
  return pool.find((v) => v.default) ?? pool[0];
}

/** Reads a reply aloud on this computer. Resolves when it is read, or at once when `signal` aborts. */
export async function speakLocally(markdown: string, signal: AbortSignal, language?: string): Promise<void> {
  const parts = speechParts(speakable(markdown));
  const speech = window.speechSynthesis;
  const voice = speech && pickVoice(await localVoices(speech), language && language !== 'auto' ? language : navigator.language);
  if (!voice) throw new Error('Talk stopped: this computer has no voice to read replies with.');
  const cancel = () => speech.cancel();
  signal.addEventListener('abort', cancel);
  try {
    for (const part of parts) {
      if (signal.aborted) return;
      await new Promise<void>((resolve, reject) => {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.onend = () => resolve();
        utterance.onerror = () => (signal.aborted ? resolve() : reject(new Error('Talk stopped: the reply could not be read aloud.')));
        // Some system voices never report a cancel.
        signal.addEventListener('abort', () => resolve(), { once: true });
        speech.speak(utterance);
      });
    }
  } finally { signal.removeEventListener('abort', cancel); }
}
