import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SecureRunField } from '@nekko-agent/shared';
import { commandParts, DRAFT_MS, fileNote, fromFileName, outcomeMessage, outputMessage, readDraft, saveDraft, textOnly, toBase64, toSend } from './secureRun.js';

const fields: SecureRunField[] = [{ kind: 'file', name: 'KEY', label: 'Key' }, { kind: 'text', name: 'ID', label: 'ID' }, { kind: 'secret', name: 'TOKEN', label: 'Token' }];

afterEach(() => vi.useRealTimers());

describe('the secure run card', () => {
  it('fills a field from the file name the pattern describes', () => {
    expect(fromFileName('AuthKey_*.p8', 'AuthKey_7K2Q9XM4RT.p8')).toBe('7K2Q9XM4RT');
    for (const name of ['AuthKey_.p8', 'key.p8', 'AuthKey_7K2Q.pem']) expect(fromFileName('AuthKey_*.p8', name)).toBeUndefined();
    expect(fromFileName('a*a', 'a')).toBeUndefined();
  });

  it('describes a file without its contents, and encodes any bytes', () => {
    expect(fileNote(new TextEncoder().encode('one\ntwo\r\nthree\n'))).toBe('3 lines, hidden');
    expect(fileNote(new Uint8Array(3000))).toBe('3 KB, hidden');
    expect(toBase64(new Uint8Array([0, 255, 10]))).toBe('AP8K');
  });

  it('shows a blank by its field and leaves other braces alone', () => {
    expect(commandParts('gh a --key {{KEY.path}} {{.Names}} {{NOPE}}', fields)).toEqual([
      { text: 'gh a --key ' }, { field: fields[0], path: true }, { text: ' {{.Names}} {{NOPE}}' },
    ]);
  });

  it('sends only what was entered, and keeps only text once sent', () => {
    const values = { KEY: { file: { name: 'k.p8', base64: 'AA==', note: '' } }, ID: { text: 'x' }, TOKEN: { text: '  ' } };
    expect(toSend(values)).toEqual({ KEY: { base64: 'AA==', fileName: 'k.p8' }, ID: { text: 'x' } });
    expect(textOnly(values, fields)).toEqual({ ID: { text: 'x' } });
  });

  it('forgets what was entered and never run', () => {
    vi.useFakeTimers();
    saveDraft('k', { TOKEN: { text: 'v' } });
    expect(readDraft('k')).toEqual({ TOKEN: { text: 'v' } });
    vi.advanceTimersByTime(DRAFT_MS + 1);
    expect(readDraft('k')).toEqual({});
  });

  it('tells the agent the outcome in the words the engine reads back', () => {
    // nekkod secure_run.rs `find` locks a card on these after a restart.
    expect(outcomeMessage('Set up push', { status: 'worked' })).toBe('Ran: Set up push. It worked.');
    expect(outcomeMessage('Set up push', { status: 'stopped' })).toBe('Stopped: Set up push.');
    expect(outcomeMessage('Set up push', { status: 'open' })).toBe('Skipped: Set up push.');
    expect(outcomeMessage('Set up push', { status: 'failed', exitCode: 1 })).toBe('Ran: Set up push. It failed with exit code 1.');
    expect(outcomeMessage('Set up push', { status: 'failed', exitCode: null })).toBe('Ran: Set up push. It failed.');
    expect(outputMessage('T', { status: 'failed', exitCode: 2, output: 'a ``` b' })).toBe('Ran: T. It failed with exit code 2.\n\n````text\na ``` b\n````');
  });
});
