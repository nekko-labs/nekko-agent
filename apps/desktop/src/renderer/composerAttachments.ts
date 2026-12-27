import { mediaKindOf, type AttachmentInspection, type ModelMediaSupport } from '@nekko-agent/shared';

/**
 * What the composer does with each file the user pastes, drops, or picks.
 *
 * Photos and videos the model can see ride along with the message as data
 * URLs. Anything else (a PDF, a markdown file, a spreadsheet, or a photo for a
 * model that cannot see) becomes a file attachment: on disk already when the
 * OS told us where it lives, otherwise imported into the app's data dir first.
 * Any file can be attached. What the selected model gets from it is worked out
 * when its chip is drawn (`attachmentReading`), so it follows a model switch.
 */
export type AttachmentPlan =
  | { kind: 'image'; file: File }
  | { kind: 'video'; file: File }
  | { kind: 'path'; path: string; note?: string }
  | { kind: 'import'; file: File };

/** Files the model reads as text; anything else is kept but flagged. */
const TEXTUAL = /\.(md|markdown|txt|csv|tsv|json|jsonc|ya?ml|toml|xml|html?|css|scss|less|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|ps1|bat|sql|ini|cfg|conf|env|log|diff|patch|tex|rst|org|svg)$/i;

/** A short reason a file's contents do not reach the model, or null when they do (a PDF's are checked by reading it). */
export function unreadableNote(name: string, type = ''): string | null {
  if (/\.(gdoc|gsheet|gslides|gdraw)$/i.test(name)) return 'Google Drive shortcut: export the document to share its contents';
  if (/\.(psd|pds|psb)$/i.test(name)) return 'Project file: not previewed';
  if (mediaKindOf(type || name)) return null;
  if (!name.includes('.') || TEXTUAL.test(name)) return null;
  if (isPdf(name) || type === 'application/pdf') return null;
  if (/\.(docx?|pptx?|xlsx?|odt|ods|odp|rtf|pages|numbers|key)$/i.test(name)) return `Office document: ${BY_PATH}`;
  if (/\.(zip|7z|rar|tar|gz|bz2|xz|dmg|iso|exe|msi|dll|so|dylib|bin|wasm|class|jar)$/i.test(name)) return `Binary: ${BY_PATH}`;
  if (/\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i.test(name) || type.startsWith('audio/')) return `Audio, not transcribed: ${BY_PATH}`;
  return null;
}

const BY_PATH = 'the agent gets its path and can inspect it with its tools';

export const isPdf = (name: string): boolean => /\.pdf$/i.test(name);

/** What a file chip says: a faint label, and whether the model gets the contents. */
export interface AttachmentReading {
  reads: boolean;
  label?: string;
  detail?: string;
}

/**
 * What the selected model gets from an attached file. `inspection` is the
 * PDF check, undefined until it answers. `opensFiles` is an engine that opens
 * photos and PDFs from their path itself (Claude Code). `ocr` is what the
 * installed OCR model read in a scan or photo, or that it is still reading.
 */
export function attachmentReading(path: string, opts: {
  support: ModelMediaSupport;
  inspection?: AttachmentInspection | null;
  opensFiles?: boolean;
  ocr?: AttachmentInspection | 'reading';
  note?: string;
}): AttachmentReading {
  const name = attachmentName(path);
  if (isPdf(name)) {
    const found = opts.inspection;
    if (!found) return { reads: true };
    if (found.state === 'unreadable') return { reads: false, label: "Can't read", detail: found.reason };
    const pages = `${found.pages} ${found.pages === 1 ? 'page' : 'pages'}`;
    if (found.state === 'text' || opts.opensFiles) return { reads: true, label: pages };
    if (opts.ocr) return recognizedReading(opts.ocr, pages, 'Read from pictures of the pages: check names, numbers and dates.');
    return { reads: false, label: 'Scan, no text', detail: `${pages} of pictures with no text to read. Install OCR from Models, or attach them as photos to a model that can see.` };
  }
  const media = mediaKindOf(name);
  if (media === 'image' && opts.opensFiles) return { reads: true };
  if (media === 'image' && opts.ocr) return recognizedReading(opts.ocr, 'Text only', 'This model gets the text in the photo, not the picture.');
  const detail = opts.note ?? (media === 'image'
    ? opts.support.image === 'no'
      ? "This model can't view photos. Pick a model with vision, then attach it again."
      : 'Attached as a file. Attach it again to send it as a photo.'
    : media === 'video'
      ? `Attached as a file: ${BY_PATH}`
      : unreadableNote(name) ?? undefined);
  return detail ? { reads: false, label: 'Not read', detail } : { reads: true };
}

function recognizedReading(ocr: AttachmentInspection | 'reading', label: string, detail: string): AttachmentReading {
  if (ocr === 'reading') return { reads: true, label: 'Reading…' };
  if (ocr.state === 'unreadable') return { reads: false, label: "Can't read", detail: ocr.reason };
  return ocr.state === 'text' ? { reads: true, label, detail } : { reads: false, label: 'No clear text' };
}

const HEIC_NAME = /\.hei[cf]$/i;
const HEIC_TYPE = /^image\/hei[cf](?:-sequence)?$/i;

export const isHeicPhoto = (file: Pick<File, 'name' | 'type'>): boolean =>
  HEIC_NAME.test(file.name) || HEIC_TYPE.test(file.type);

// Base64 and the JSON envelope must fit the daemon’s 25 MiB call limit.
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;
export const MAX_INLINE_CHARS = MAX_ATTACHMENT_BYTES / 3 * 4;
// To a chat on another computer the message is also encrypted, which adds a third again, and the whole frame must
// stay under the relay's 32 MiB: past this, a file is sent on its own.
export const MAX_REMOTE_INLINE_CHARS = 16 * 1024 * 1024;
export async function readComposerImage(
  file: File, read: (file: File) => Promise<string>, normalize?: (dataUrl: string) => Promise<string>,
): Promise<string> {
  if (!isHeicPhoto(file)) return read(file);
  if (!normalize) throw new Error('This computer cannot open HEIC photos. Export this photo as JPEG or PNG and try again.');
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('This HEIC photo is over 18 MB. Export it as a smaller JPEG and try again.');
  return normalize(await read(file));
}

/**
 * Decide, for one file, how it travels. `path` is where the OS says the file
 * lives ('' when it is a pasted blob with no home).
 */
export function planAttachment(file: File, path: string, support: ModelMediaSupport): AttachmentPlan {
  // Some systems label Photoshop projects as image/vnd.adobe.photoshop.
  // They are source files, not photos a vision model can consume.
  const kind = /\.(psd|pds|psb)$/i.test(file.name) ? null
    : isHeicPhoto(file) ? 'image' : mediaKindOf(file.type) ?? mediaKindOf(file.name);
  if (kind && path && file.size > MAX_ATTACHMENT_BYTES) {
    return { kind: 'path', path, note: 'Too large to preview: attached as a file' };
  }
  if (kind === 'image' && support.image !== 'no') return { kind: 'image', file };
  if (kind === 'video' && support.video !== 'no') return { kind: 'video', file };
  return path ? { kind: 'path', path } : { kind: 'import', file };
}

/** The basename of a path, for a chip. */
export function attachmentName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/**
 * The message a send carries when the user attached files and typed nothing,
 * so the transcript shows what was sent instead of an empty bubble.
 */
export function attachmentOnlyText(paths: string[]): string {
  return paths.length ? `Attached ${paths.map(attachmentName).join(', ')}` : '';
}

/**
 * A pasted blob rarely has a name (`image.png`, or nothing at all), so give it
 * one that says where it came from and when, keeping any real extension.
 */
export function pastedFileName(file: File, now = new Date()): string {
  const given = file.name && file.name !== 'blob' && !/^(image|clipboard-image)\.?\w*$/i.test(file.name) ? file.name : '';
  if (given) return given;
  const ext = file.type.split('/')[1]?.replace(/^x-/, '').split(';')[0] || (file.name.includes('.') ? file.name.split('.').pop()! : 'bin');
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `pasted-${stamp}.${ext === 'plain' ? 'txt' : ext === 'jpeg' ? 'jpg' : ext}`;
}
