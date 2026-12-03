const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_EDGE = 2048;
const MAX_OUTPUT_EDGE = 64;
const MAX_DATA_URL_CHARS = 24_000;
const PNG_TYPE = 'image/png';
const PNG_DATA_PREFIX = 'data:image/png;base64,';
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const IHDR = 0x49484452;
const IEND = 0x49454e44;
const PIXEL_CHUNKS = new Set([0x504c5445, 0x74524e53, 0x49444154]); // PLTE, tRNS, IDAT
const invalidPng = () => new Error('Choose a readable PNG for the project icon.');

/** Keep the default image's pixel chunks, not profiles, text, or animation frames. */
function staticPng(buffer: ArrayBuffer): { blob: Blob; width: number; height: number } {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 33 || !PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)
    || view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) throw invalidPng();
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height || width > MAX_INPUT_EDGE || height > MAX_INPUT_EDGE) {
    throw new Error('The PNG must be between 1 and 2048 pixels on each side.');
  }

  // Compact in place; the browser only sees the bounded static PNG, even if
  // the original contains compressed metadata, APNG frames or trailing data.
  let write = 33;
  for (let read = 33; read + 12 <= bytes.length;) {
    const length = view.getUint32(read);
    const type = view.getUint32(read + 4);
    const end = read + 12 + length;
    if (end > bytes.length || type === IHDR) throw invalidPng();
    if (type === IEND) {
      if (length !== 0) throw invalidPng();
      bytes.copyWithin(write, read, end);
      return { blob: new Blob([bytes.subarray(0, write + 12)], { type: PNG_TYPE }), width, height };
    }
    if (PIXEL_CHUNKS.has(type)) {
      bytes.copyWithin(write, read, end);
      write += end - read;
    } else if (!(bytes[read + 4]! & 0x20)) {
      throw invalidPng(); // Unknown critical chunk; don't guess how to draw it.
    }
    read = end;
  }
  throw invalidPng();
}

/** Normalize selected PNG bytes locally. Rejects invalid, unreadable or oversized input. */
export async function normalizeProjectIcon(file: Blob): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error('Choose a PNG no larger than 2 MiB.');
  const { blob, width, height } = staticPng(await file.arrayBuffer().catch(() => { throw invalidPng(); }));
  const bitmap = await createImageBitmap(blob).catch(() => { throw invalidPng(); });
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw invalidPng();
    const scale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the project icon.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL(PNG_TYPE);
    if (!dataUrl.startsWith(PNG_DATA_PREFIX) || dataUrl.length <= PNG_DATA_PREFIX.length) {
      throw new Error('Could not encode the project icon as PNG.');
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) throw new Error('The normalized PNG is too large for a project icon.');
    return dataUrl;
  } finally {
    bitmap.close();
  }
}

/** Call directly from a user gesture. Only dismissal resolves to null; failures reject. */
export async function chooseProjectIcon(): Promise<string | null> {
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.png,image/png';
    const finish = (file: File | null) => {
      input.removeEventListener('change', changed);
      input.removeEventListener('cancel', cancelled);
      resolve(file);
    };
    const changed = () => finish(input.files?.[0] ?? null);
    const cancelled = () => finish(null);
    input.addEventListener('change', changed);
    input.addEventListener('cancel', cancelled);
    input.click();
  });
  return file ? normalizeProjectIcon(file) : null;
}
