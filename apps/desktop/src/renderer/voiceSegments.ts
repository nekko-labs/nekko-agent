// Whisper writes non-speech as bracketed or parenthesised tags ("[BLANK_AUDIO]", "[Music]",
// "(keyboard clicking)"), the same rule the Android app applies; none of them are words.
const ANNOTATION = /\[[^\]\n]{1,40}]|\([^)\n]{1,40}\)/g;
export const onlyAnnotations = (text: string) => !text.replace(ANNOTATION, '').trim();

// The engine transcribes one recording at a time (nekkod refuses a second while one runs),
// so segments are transcribed one after another and applied strictly in push order.
// A failed transcription is reported and skipped; a failed apply is skipped. Neither blocks the ones after it.
export function createSegmentQueue(transcribe: (wav: number[]) => Promise<string>, apply: (text: string) => unknown, onError: (error: unknown) => void = () => {}) {
  let transcribing: Promise<unknown> = Promise.resolve();
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  return {
    /** `failed` hears of this segment's own failure as soon as it happens, `onError` in its turn. */
    push(wav: number[], failed?: (error: unknown) => void) {
      waiting++;
      const result = transcribing.then(() => transcribe(wav));
      transcribing = result.catch(e => { failed?.(e); });
      tail = tail.then(async () => {
        let text: string;
        try { text = (await result).trim(); } catch (e) { onError(e); return; }
        if (text && !onlyAnnotations(text)) await apply(text);
      }).catch(() => {}).finally(() => { waiting--; });
    },
    /** Segments whose words have not been applied yet. */
    waiting: () => waiting,
    /** Every segment pushed so far has its words, or failed; they may not be applied yet. */
    transcribed: () => transcribing,
    drain: () => tail,
  };
}
