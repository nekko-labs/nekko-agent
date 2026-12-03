// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseProjectIcon, normalizeProjectIcon } from './projectIconPicker.js';

const PNG_PREFIX = 'data:image/png;base64,';
const encoded = `${PNG_PREFIX}cGl4ZWxz`;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const chunk = (name: string, data: Buffer = Buffer.alloc(0)) => {
  // The browser decoder is stubbed here; these fixtures exercise the chunk framing, not CRCs or zlib.
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(name, 4, 'ascii');
  data.copy(bytes, 8);
  return bytes;
};
const png = (width = 1, height = 1, extras: Buffer[] = [], tail: Buffer = Buffer.alloc(0)) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 3; // Indexed color, with palette and transparency chunks.
  return Buffer.concat([
    signature, chunk('IHDR', header), chunk('PLTE', Buffer.from([0, 0, 0])),
    chunk('tRNS', Buffer.from([128])), ...extras, chunk('IDAT'), chunk('IEND'), tail,
  ]);
};
const source = (width = 1, height = 1) => new Blob([new Uint8Array(png(width, height))]);

const close = vi.fn();
const drawImage = vi.fn();
const decode = vi.fn<(blob: Blob) => Promise<Pick<ImageBitmap, 'width' | 'height' | 'close'>>>();
const decoded = (width: number, height: number) => ({ width, height, close });

beforeEach(() => {
  decode.mockReset().mockResolvedValue(decoded(1, 1));
  close.mockClear();
  drawImage.mockClear();
  vi.stubGlobal('createImageBitmap', decode);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(encoded);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('normalizeProjectIcon', () => {
  it('rejects more than 2 MiB before reading or decoding', async () => {
    const file = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]);
    const read = vi.spyOn(file, 'arrayBuffer');
    await expect(normalizeProjectIcon(file)).rejects.toThrow('2 MiB');
    expect(read).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it.each([
    ['fake PNG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['truncated header', png().subarray(0, 32)],
    ['missing IEND', png().subarray(0, -12)],
    ['oversized chunk length', png(1, 1, [Buffer.from([255, 255, 255, 255, 116, 69, 88, 116])])],
  ])('rejects %s before image decoding even when labeled PNG', async (_, bytes) => {
    await expect(normalizeProjectIcon(new Blob([new Uint8Array(bytes)], { type: 'image/png' })))
      .rejects.toThrow('readable PNG');
    expect(decode).not.toHaveBeenCalled();
  });

  it.each([[2049, 1], [1, 2049], [0, 64], [64, 0], [0xffffffff, 1]])(
    'rejects %i×%i before decoding', async (width, height) => {
      await expect(normalizeProjectIcon(source(width, height))).rejects.toThrow('2048 pixels');
      expect(decode).not.toHaveBeenCalled();
    },
  );

  it('passes only static pixel chunks to the decoder, independent of MIME or file name', async () => {
    const extras = ['tEXt', 'iCCP', 'acTL', 'fcTL', 'fdAT'].map((name) => chunk(name, Buffer.from('private')));
    const file = new File([new Uint8Array(png(1, 1, extras, Buffer.from('trailing data')))], 'wrong.txt', { type: 'text/plain' });
    expect(await normalizeProjectIcon(file)).toBe(encoded);
    const [[clean]] = decode.mock.calls;
    expect(clean.type).toBe('image/png');
    expect(Buffer.from(await clean.arrayBuffer())).toEqual(png());
  });

  it.each([[2048, 1024, 64, 32], [1024, 2048, 32, 64], [1, 2048, 1, 64], [16, 8, 16, 8]])(
    'draws %i×%i as %i×%i and returns only the canvas PNG', async (width, height, outWidth, outHeight) => {
      const bitmap = decoded(width, height);
      decode.mockResolvedValueOnce(bitmap);
      const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
        expect([this.width, this.height]).toEqual([outWidth, outHeight]);
        return encoded;
      });
      expect(await normalizeProjectIcon(source(width, height))).toBe(encoded);
      expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, outWidth, outHeight);
      expect(encode).toHaveBeenCalledWith('image/png');
      expect(close).toHaveBeenCalledOnce();
    },
  );

  it('rejects decoder failures and dimension mismatches', async () => {
    decode.mockRejectedValueOnce(new Error('decode failed')).mockResolvedValueOnce(decoded(100, 1));
    await expect(normalizeProjectIcon(source())).rejects.toThrow('readable PNG');
    await expect(normalizeProjectIcon(source())).rejects.toThrow('readable PNG');
    expect(drawImage).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['data:,', 'data:image/jpeg;base64,YWJj', PNG_PREFIX])('rejects invalid canvas output %s', async (url) => {
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue(url);
    await expect(normalizeProjectIcon(source())).rejects.toThrow('encode');
    expect(close).toHaveBeenCalledOnce();
  });

  it('enforces the 24,000-character cap on the entire data URL', async () => {
    const limit = PNG_PREFIX + 'A'.repeat(24_000 - PNG_PREFIX.length);
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValueOnce(limit).mockReturnValueOnce(limit + 'A');
    await expect(normalizeProjectIcon(source())).resolves.toBe(limit);
    await expect(normalizeProjectIcon(source())).rejects.toThrow('too large');
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('chooseProjectIcon', () => {
  function openPicker() {
    let input!: HTMLInputElement;
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      input = this;
    });
    const result = chooseProjectIcon();
    expect(click).toHaveBeenCalledOnce(); // Before the calling click handler yields its user gesture.
    expect(input.type).toBe('file');
    expect(input.accept).toBe('.png,image/png');
    expect(input.multiple).toBe(false);
    return { input, result };
  }

  it.each(['cancel', 'change'])('resolves null on %s with no file, without decoding', async (event) => {
    const { input, result } = openPicker();
    input.dispatchEvent(new Event(event));
    await expect(result).resolves.toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });

  it.each([true, false])('returns the normalized selection or rejects it (valid: %s)', async (valid) => {
    const { input, result } = openPicker();
    const bytes = valid ? new Uint8Array(png()) : new Uint8Array([1, 2, 3]);
    const file = new File([bytes], 'icon.png');
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    if (valid) await expect(result).resolves.toBe(encoded);
    else await expect(result).rejects.toThrow('readable PNG');
  });
});
