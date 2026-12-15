import { describe, expect, it, vi } from 'vitest';
import { attachmentName, attachmentOnlyText, attachmentReading, pastedFileName, planAttachment, readComposerImage, unreadableNote } from './composerAttachments.js';

const sighted = { image: 'yes', video: 'yes' } as const;
const blind = { image: 'no', video: 'no' } as const;
const unsure = { image: 'unknown', video: 'unknown' } as const;

describe('planAttachment', () => {
  it('carries photos and videos inline when the model can see them', () => {
    const png = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    const mp4 = new File([new Uint8Array([1])], 'clip.mp4', { type: 'video/mp4' });
    expect(planAttachment(png, '', sighted)).toEqual({ kind: 'image', file: png });
    expect(planAttachment(mp4, '', sighted)).toEqual({ kind: 'video', file: mp4 });
    // Unknown support lets the attachment through rather than blocking the user.
    expect(planAttachment(png, '', unsure).kind).toBe('image');
  });

  it.each(['Brief.docx', 'Notes.gdoc', 'Design.pds', 'layers.psd', 'unknown.custom', 'Makefile'])('retains %s by path or imports the original file', (name) => {
    const file = new File(['content'], name, { type: name.endsWith('.psd') ? 'image/vnd.adobe.photoshop' : '' });
    expect(planAttachment(file, `/files/${name}`, sighted)).toMatchObject({ kind: 'path', path: `/files/${name}` });
    expect(planAttachment(file, '', sighted)).toMatchObject({ kind: 'import', file });
  });

  it('keeps oversized media on disk and recognizes generic video types', () => {
    const file = new File([], 'clip.mp4', { type: 'application/octet-stream' });
    expect(planAttachment(file, '/clip.mp4', sighted).kind).toBe('video');
    Object.defineProperty(file, 'size', { value: 2 ** 30 });
    expect(planAttachment(file, '/clip.mp4', sighted)).toMatchObject({ kind: 'path', note: expect.stringContaining('Too large') });
    expect(unreadableNote('Notes.GDOC')).toContain('shortcut');
  });

  it('keeps a photo as a file when the model is text-only', () => {
    const png = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    expect(planAttachment(png, 'C:/shots/shot.png', blind)).toEqual({ kind: 'path', path: 'C:/shots/shot.png' });
    expect(planAttachment(png, '', blind)).toEqual({ kind: 'import', file: png });
  });

  it('attaches other files by path when the OS says where they live, else imports them', () => {
    const md = new File(['# hi'], 'notes.md', { type: 'text/markdown' });
    expect(planAttachment(md, '/home/p/notes.md', sighted)).toEqual({ kind: 'path', path: '/home/p/notes.md' });
    const pdf = new File([new Uint8Array([1])], 'paper.pdf', { type: 'application/pdf' });
    expect(planAttachment(pdf, '', sighted)).toEqual({ kind: 'import', file: pdf });
  });
});

describe('unreadableNote', () => {
  it('flags what the model will not read, and stays quiet for text', () => {
    expect(unreadableNote('a.md')).toBeNull();
    expect(unreadableNote('Makefile')).toBeNull();
    expect(unreadableNote('a.pdf')).toBeNull();
    expect(unreadableNote('a.docx')).toContain('Office');
    expect(unreadableNote('a.zip')).toContain('Binary');
    expect(unreadableNote('a.mp3')).toContain('Audio');
    expect(unreadableNote('a.png', 'image/png')).toBeNull();
  });
});

describe('attachmentReading', () => {
  it('says how many pages of a PDF are read, and when there is nothing to read', () => {
    const pdf = (inspection: Parameters<typeof attachmentReading>[1]['inspection'], opensFiles = false) => attachmentReading('C:/q/見積書.pdf', { support: blind, inspection, opensFiles });
    expect(pdf(undefined)).toEqual({ reads: true });
    expect(pdf({ state: 'text', pages: 2 })).toEqual({ reads: true, label: '2 pages' });
    expect(pdf({ state: 'scan', pages: 1 })).toMatchObject({ reads: false, label: 'Scan, no text' });
    // Claude Code opens the file itself, pictures included.
    expect(pdf({ state: 'scan', pages: 1 }, true)).toEqual({ reads: true, label: '1 page' });
    expect(pdf({ state: 'unreadable', reason: 'This PDF needs a password.' })).toMatchObject({ reads: false, detail: 'This PDF needs a password.' });
  });

  it('follows the selected model for a photo, and any other file is still attached', () => {
    expect(attachmentReading('/a/shot.png', { support: blind }).detail).toContain("can't view photos");
    expect(attachmentReading('/a/shot.png', { support: sighted }).detail).toContain('Attach it again');
    expect(attachmentReading('/a/shot.png', { support: blind, opensFiles: true })).toEqual({ reads: true });
    expect(attachmentReading('/a/notes.md', { support: blind })).toEqual({ reads: true });
    expect(attachmentReading('/a/setup.exe', { support: sighted })).toMatchObject({ reads: false, label: 'Not read', detail: expect.stringContaining('inspect it') });
    expect(attachmentReading('/a/clip.mp4', { support: sighted, note: 'Too large to preview' }).detail).toBe('Too large to preview');
  });
});

describe('attachmentReading with OCR installed', () => {
  const read = (path: string, ocr: Parameters<typeof attachmentReading>[1]['ocr']) =>
    attachmentReading(path, { support: blind, inspection: { state: 'scan', pages: 2 }, ocr });
  it('says a scan is being read, then its pages, and a photo gives its text only', () => {
    expect(read('/a/scan.pdf', 'reading')).toEqual({ reads: true, label: 'Reading…' });
    expect(read('/a/scan.pdf', { state: 'text', pages: 2 })).toMatchObject({ reads: true, label: '2 pages', detail: expect.stringContaining('check names') });
    expect(read('/a/shot.png', { state: 'text', pages: 1 })).toMatchObject({ reads: true, label: 'Text only' });
    expect(read('/a/cat.jpg', { state: 'scan', pages: 1 })).toEqual({ reads: false, label: 'No clear text' });
    expect(read('/a/shot.png', { state: 'unreadable', reason: 'Too slow' })).toEqual({ reads: false, label: "Can't read", detail: 'Too slow' });
  });
});

describe('names', () => {
  it('names a nameless paste by time and type, and keeps a real name', () => {
    const at = new Date('2026-10-13T10:20:30.000Z');
    expect(pastedFileName(new File([''], 'image.png', { type: 'image/png' }), at)).toBe('pasted-2026-10-13T10-20-30.png');
    expect(pastedFileName(new File([''], '', { type: 'image/jpeg' }), at)).toBe('pasted-2026-10-13T10-20-30.jpg');
    expect(pastedFileName(new File([''], 'report.pdf', { type: 'application/pdf' }), at)).toBe('report.pdf');
    expect(attachmentName('C:\\a\\b\\c.txt')).toBe('c.txt');
    expect(attachmentName('/x/y.md')).toBe('y.md');
  });
});

describe('attachmentOnlyText', () => {
  it('names the files a message carries when nothing was typed', () => {
    expect(attachmentOnlyText(['/Users/a/text-A6CD-1.txt', 'C:\\notes\\plan.md'])).toBe('Attached text-A6CD-1.txt, plan.md');
    expect(attachmentOnlyText([])).toBe('');
  });
});


describe('readComposerImage', () => {
  it.each([
    ['camera.HEIC', 'application/octet-stream'], ['photo.HEIF', ''], ['blob', 'image/heic'],
  ])('converts %s (%s) before it can enter the preview and outgoing draft', async (name, type) => {
    const file = new File(['photo'], name, { type });
    const read = vi.fn().mockResolvedValue('original data URL');
    const normalize = vi.fn().mockResolvedValue('data:image/jpeg;base64,jpeg');
    expect(planAttachment(file, '', sighted).kind).toBe('image');
    expect(planAttachment(file, '', blind).kind).toBe('import');
    await expect(readComposerImage(file, read, normalize)).resolves.toBe('data:image/jpeg;base64,jpeg');
    expect(normalize).toHaveBeenCalledWith('original data URL');
  });

  it('passes other photos through and surfaces missing or failing HEIC conversion', async () => {
    const jpeg = new File(['jpeg'], 'photo.jpg', { type: 'image/jpeg' });
    const heic = new File(['bad'], 'photo.heic', { type: 'image/heic' });
    const read = vi.fn().mockResolvedValue('original data URL');
    const normalize = vi.fn().mockRejectedValue(new Error('Invalid photo'));
    await expect(readComposerImage(jpeg, read, normalize)).resolves.toBe('original data URL');
    expect(normalize).not.toHaveBeenCalled();
    await expect(readComposerImage(heic, read)).rejects.toThrow('Export this photo as JPEG or PNG');
    await expect(readComposerImage(heic, read, normalize)).rejects.toThrow('Invalid photo');
  });
});
