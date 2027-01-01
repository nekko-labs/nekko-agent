import { describe, expect, it } from 'vitest';
import { IpcChannels, phoneChannelClass } from '@nekko-agent/shared';
import { defaultImportPick, importButtonLabel, importedBlock, transcriptReadOnly, importPreviewLines, importBatchLine, importFailedLines, importOfferFor, importReceiptLines, importUndoneLine, runImport } from './importedChats.js';

const source = { provider: 'grok', externalId: 'c1', format: 'grok-export-2026-11', batchId: 'b1', importedAt: 1 };

describe('imported chats (#2259)', () => {
  it('says where an imported chat is from where its composer would be', () => {
    expect(importedBlock(source)).toBe('Imported from Grok. Read-only history');
    expect(importedBlock({ ...source, provider: 'chatgpt' })).toBe('Imported from ChatGPT. Read-only history');
    expect(importedBlock({ ...source, provider: 'claude' })).toBe('Imported from Claude. Read-only history');
  });

  it('keeps an imported transcript from offering edit, reset, split or delete', () => {
    expect(transcriptReadOnly(false, { imported: source })).toBe(true);
    expect(transcriptReadOnly(false, {})).toBe(false);
    expect(transcriptReadOnly(false, undefined)).toBe(false);
    expect(transcriptReadOnly(true, {})).toBe(true);
  });

  it('names an unknown provider as the export wrote it, never as markup', () => {
    expect(importedBlock({ ...source, provider: ' <b>Other</b> ' })).toBe('Imported from <b>Other</b>. Read-only history');
    expect(importedBlock({ ...source, provider: '' })).toBe('Imported. Read-only history');
  });
});

describe('the import receipt (#2259)', () => {
  const receipt = {
    provider: 'grok', batchId: 'b1', imported: 101, duplicates: 0, empty: 0, unreadable: 0,
    offBranchMessages: 0, otherSenderMessages: 0, missingAttachments: 0, noTextMessages: 0, rejectedEntries: 0,
    memoriesImported: 0, memoryDuplicates: 0,
  };

  it('says what came in and nothing else when nothing was left out', () => {
    expect(importReceiptLines(receipt)).toEqual(['101 chats imported from Grok.']);
    expect(importReceiptLines({ ...receipt, imported: 1 })).toEqual(['1 chat imported from Grok.']);
    expect(importReceiptLines({ ...receipt, provider: 'claude', imported: 360 })).toEqual(['360 chats imported from Claude.']);
  });

  it('names each thing that was left out, with its count', () => {
    const lines = importReceiptLines({
      ...receipt, imported: 3, duplicates: 2, offBranchMessages: 36, otherSenderMessages: 1, missingAttachments: 48, noTextMessages: 45, empty: 1, unreadable: 2, rejectedEntries: 4,
    });

    expect(lines).toEqual([
      '3 chats imported from Grok.',
      '2 were already here and were left as they are.',
      '36 messages on other branches of a chat were left out.',
      '1 system message was left out.',
      '48 attachments were not brought over.',
      '45 messages with no text were left out.',
      '1 empty chat was skipped.',
      '2 chats could not be read.',
      '4 files in the archive were refused.',
    ]);
  });

  it('says how many attachments kept their text, before what was left out', () => {
    const lines = importReceiptLines({ ...receipt, provider: 'claude', imported: 3, attachmentTexts: 51, missingAttachments: 353 });

    expect(lines).toEqual([
      '3 chats imported from Claude.',
      "51 attachments' text was kept on their messages.",
      '353 attachments were not brought over.',
    ]);
    expect(importReceiptLines({ ...receipt, attachmentTexts: 1 })[1]).toBe("1 attachment's text was kept on its message.");
  });

  it('says what a message with no text was, as far as each export tells (#4096)', () => {
    const noText = (provider: string, n: number) => importReceiptLines({ ...receipt, provider, noTextMessages: n })[1];

    expect(noText('chatgpt', 4090)).toBe('4090 messages with no text (reasoning and tool steps) were left out.');
    expect(noText('chatgpt', 1)).toBe('1 message with no text (reasoning or a tool step) was left out.');
    expect(noText('grok', 3)).toBe('3 messages with no text were left out.');
    expect(noText('claude', 1)).toBe('1 message with no text was left out.');
  });

  it('says so when the file held nothing new', () => {
    expect(importReceiptLines({ ...receipt, imported: 0, duplicates: 101 })).toEqual([
      'No new chats: all 101 were already here.',
    ]);
    expect(importReceiptLines({ ...receipt, imported: 0 })).toEqual(['No chats found in this export.']);
  });
});

describe('the import preview (#2259)', () => {
  const chat = (externalId: string, alreadyImported = false) => ({ externalId, title: externalId, createdAt: 1, updatedAt: 2, messages: 3, alreadyImported });
  const preview = { provider: 'grok', account: 'acct-1', chats: [chat('a'), chat('b', true), chat('c')], memories: [], memorySkipped: 0, empty: 0, unreadable: 0, repeated: 0, rejectedEntries: 0 };

  it('picks every chat that is not already here', () => {
    expect([...defaultImportPick(preview)]).toEqual(['a', 'c']);
  });

  it('says what the file holds before anything is written', () => {
    expect(importPreviewLines(preview)).toEqual(['3 chats in this Grok export.', '1 is already here.', 'They sync like your other chats.']);
    expect(importPreviewLines({ ...preview, chats: [chat('a')], empty: 2, unreadable: 1, repeated: 1, rejectedEntries: 4 })).toEqual([
      '1 chat in this Grok export.',
      '1 chat is listed twice in the file and shown once.',
      '2 empty chats will be skipped.',
      '1 chat could not be read.',
      '4 files in the archive were refused.',
      'They sync like your other chats.',
    ]);
    expect(importPreviewLines({ ...preview, chats: [] })).toEqual(['No chats found in this export.']);
  });

  it('names the ChatGPT account an export is from, and says when it is not the one signed in here (Q8)', () => {
    const chatgpt = { ...preview, provider: 'chatgpt', account: 'user-1', accountEmail: 'kai@example.com', accountAsk: false, accountMatch: 'same' as const, connectedAccounts: [] };

    expect(importPreviewLines(chatgpt)).toContain('From the ChatGPT account kai@example.com.');
    expect(importPreviewLines({ ...chatgpt, accountMatch: 'different' })).toContain('That is not the ChatGPT account signed in here.');
    expect(importPreviewLines({ ...chatgpt, accountMatch: null }).join(' ')).not.toContain('signed in here');
    expect(importPreviewLines({ ...chatgpt, accountEmail: null }).join(' ')).not.toContain('From the');
  });

  it('names the import button by how many chats are picked', () => {
    expect(importButtonLabel(3, 0)).toBe('Import 3 chats');
    expect(importButtonLabel(1, 0)).toBe('Import 1 chat');
    expect(importButtonLabel(0, 2)).toBe('Import 2 memory notes');
    expect(importButtonLabel(3, 1)).toBe('Import 3 chats and 1 memory note');
    expect(importButtonLabel(0, 0)).toBe('Pick something to import');
  });
});

describe('saved memory in an import (#2259)', () => {
  const entry = (externalId: string, alreadyImported = false) => ({ externalId, title: externalId, body: 'text', updatedAt: null, alreadyImported });
  const preview = { provider: 'claude', account: 'a', chats: [], memories: [entry('m1'), entry('m2', true)], memorySkipped: 1, empty: 0, unreadable: 0, repeated: 0, rejectedEntries: 0 };
  const receipt = {
    provider: 'claude', batchId: 'b1', imported: 0, duplicates: 0, empty: 0, unreadable: 0,
    offBranchMessages: 0, otherSenderMessages: 0, missingAttachments: 0, noTextMessages: 0, rejectedEntries: 0,
    memoriesImported: 2, memoryDuplicates: 0,
  };

  it('starts with no memory entry picked: a person reads one before it becomes memory', () => {
    expect([...defaultImportPick(preview)]).toEqual([]);
  });

  it('says what memory the file holds and that picking one makes it active', () => {
    expect(importPreviewLines(preview)).toEqual([
      '2 saved memory entries in this Claude export.',
      '1 is already here.',
      '1 empty or oversized entry will be skipped.',
      'Read an entry before you pick it: a picked entry becomes part of what Nekko remembers about you.',
    ]);
  });

  it('reports memory in the receipt, alone or with chats', () => {
    expect(importReceiptLines(receipt)).toEqual(['2 memory notes imported from Claude.']);
    expect(importReceiptLines({ ...receipt, memoriesImported: 1, memoryDuplicates: 1 })).toEqual([
      '1 memory note imported from Claude.',
      '1 memory note was already here and was left as it is.',
    ]);
    expect(importReceiptLines({ ...receipt, imported: 3, memoriesImported: 1 })).toEqual([
      '3 chats imported from Claude.',
      '1 memory note imported.',
    ]);
  });

  it('says what an undo removed and what it kept', () => {
    expect(importUndoneLine({ removed: 3, kept: 0, memoriesRemoved: 0, memoriesKept: 0 })).toBe('Import undone. 3 chats removed.');
    expect(importUndoneLine({ removed: 0, kept: 0, memoriesRemoved: 2, memoriesKept: 0 })).toBe('Import undone. 2 memory notes removed.');
    expect(importUndoneLine({ removed: 1, kept: 1, memoriesRemoved: 1, memoriesKept: 1 })).toBe('Import undone. 1 chat and 1 memory note removed. 1 chat and 1 memory note were kept because you changed them.');
    expect(importUndoneLine({ removed: 0, kept: 1, memoriesRemoved: 0, memoriesKept: 0 })).toBe('Import undone. 1 chat was kept because you changed it.');
    expect(importUndoneLine({ removed: 0, kept: 0, memoriesRemoved: 0, memoriesKept: 0 })).toBe('Nothing left to undo.');
  });
});

describe('who may import (#2259)', () => {
  it('keeps the import channels off a paired phone: an import reads a file on this computer', () => {
    for (const channel of [IpcChannels.sessionsPreviewImport, IpcChannels.sessionsImport, IpcChannels.sessionsUndoImport, IpcChannels.sessionsImportBatches]) {
      expect(phoneChannelClass(channel)).toBeNull();
    }
  });
});

describe('earlier imports (#2259)', () => {
  const batch = { batchId: 'b_1', provider: 'grok', importedAt: Date.UTC(2026, 10, 27, 12), chats: 101, memories: 0 };

  it('names an import by where it came from and what it brought', () => {
    const day = new Date(batch.importedAt).toLocaleDateString();

    expect(importBatchLine(batch)).toBe(`Grok · 101 chats · ${day}`);
    expect(importBatchLine({ ...batch, provider: 'claude', chats: 0, memories: 1 })).toBe(`Claude · 1 memory note · ${day}`);
    expect(importBatchLine({ ...batch, provider: 'claude', chats: 2, memories: 3 })).toBe(`Claude · 2 chats and 3 memory notes · ${day}`);
    expect(importBatchLine({ ...batch, provider: '', importedAt: 0 })).toBe('Import · 101 chats');
  });

  it('names an import that was cut short and rolled back (Q6)', () => {
    const day = new Date(batch.importedAt).toLocaleDateString();

    expect(importBatchLine({ ...batch, provider: 'chatgpt', chats: 0, interrupted: true, request: { path: '/x.zip' } })).toBe(`ChatGPT · stopped before it finished, nothing kept · ${day}`);
  });
});

describe('a failed import (#2259, Q6)', () => {
  it('says why and that nothing came in', () => {
    expect(importFailedLines('could not save the chat: disk full')).toEqual(['Import failed: could not save the chat: disk full', 'Nothing was imported.']);
  });
});

describe('the import offer once a provider is connected (#2259, Q5)', () => {
  it('offers chats from the assistant a person just connected, and nothing for the rest', () => {
    expect(importOfferFor('chatgpt')).toBe('ChatGPT');
    expect(importOfferFor('anthropic')).toBe('Claude');
    expect(importOfferFor('claude-code')).toBe('Claude');
    expect(importOfferFor('openrouter')).toBeNull();
    expect(importOfferFor('ollama')).toBeNull();
  });
});

describe('running an import from the screen (#2259, Q6)', () => {
  const request = { path: '/x.zip' };
  const receipt = { provider: 'grok', batchId: 'b_2_aa', imported: 1 } as never;

  it('reports an import that worked as worked, even when clearing the row it retried fails', async () => {
    const out = await runImport({
      importExport: async () => receipt,
      undoImport: async () => { throw new Error('locked'); },
    }, request, 'b_1_ff');

    expect(out).toEqual({ receipt, failure: null });
  });

  it('clears the interrupted row once its retry worked', async () => {
    const undone: string[] = [];
    await runImport({ importExport: async () => receipt, undoImport: async (id) => { undone.push(id); return {} as never; } }, request, 'b_1_ff');

    expect(undone).toEqual(['b_1_ff']);
  });

  it('keeps the request and the row it retries when it fails, so Retry under the error still clears that row', async () => {
    const out = await runImport({ importExport: async () => { throw new Error('gone'); }, undoImport: async () => ({}) as never }, request, 'b_1_ff');

    expect(out).toEqual({ receipt: null, failure: { message: 'gone', request, retrying: 'b_1_ff' } });
  });
});
