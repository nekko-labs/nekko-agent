import { describe, expect, it } from 'vitest';
import { ASK_CANCELLED, ASK_UNATTENDED, formatAskAnswers, parseAskRequest } from '../../../../../../packages/shared/src/ask.js';
import type { ChatMessage } from '@nekko-agent/shared';
import { collectSessionPrUrls, extractPrUrls } from '../../../../../../packages/shared/src/pr.js';
import { activityRows, estimateRowHeight, fmtDateTime, fmtTime, toStreamBlocks, toTranscriptRows, transcriptBeforeLiveTurn, transcriptRowStamp, type Activity } from './transcript.js';
import { fmtElapsed } from './ActivityGroup.js';

const msg = (id: string, role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, createdAt: 0, ...extra,
});
const rows = (messages: ChatMessage[]) => toTranscriptRows(messages, extractPrUrls, collectSessionPrUrls);

describe('voices', () => {
  const call = { id: 'c', name: 'read_file', input: {} };
  const said = (content: string) => rows([
    msg('u', 'user', 'fix it'),
    msg('a1', 'assistant', content, { toolCalls: [call] }),
    msg('t', 'tool', '', { toolResult: { toolCallId: 'c', output: 'x' } }),
    msg('a2', 'assistant', 'Fixed.'),
  ]).filter((r) => r.kind === 'msg').slice(1);

  it('a progress note is working and the closing reply stands out', () => {
    expect(said('Reading the test first.').map((r) => r.kind === 'msg' && r.voice)).toEqual(['working', 'reply']);
  });

  it('a mid-turn message left for the reader is raised', () => {
    expect(said('Same timer in signup.\n\nShould I fix it too?').map((r) => r.kind === 'msg' && r.voice)).toEqual(['attention', 'reply']);
    expect(said('**Decision**: kept the timeout.')[0]).toMatchObject({ voice: 'attention' });
  });

  it('a reply with no steps before it has nothing to stand out from', () => {
    const r = rows([msg('u', 'user', 'hi'), msg('a', 'assistant', 'Hello.', { reasoning: 'A greeting.' })]);
    expect(r[1]).toMatchObject({ kind: 'msg' });
    expect(r[1].kind === 'msg' && r[1].voice).toBeUndefined();
  });

  it('a new prompt starts a turn with no work behind it', () => {
    const r = rows([
      msg('u', 'user', 'fix it'),
      msg('a1', 'assistant', '', { toolCalls: [call] }),
      msg('t', 'tool', '', { toolResult: { toolCallId: 'c', output: 'x' } }),
      msg('a2', 'assistant', 'Fixed.'),
      msg('u2', 'user', 'thanks'),
      msg('a3', 'assistant', 'Any time.'),
    ]);
    expect(r.at(-1)?.kind === 'msg' && r.at(-1)).toMatchObject({ message: { id: 'a3' } });
    expect((r.at(-1) as { voice?: string }).voice).toBeUndefined();
  });

  it('a PR card splitting the turn does not cost the reply its voice', () => {
    const url = 'https://github.com/o/r/pull/1';
    const r = rows([
      msg('u', 'user', 'open it'),
      msg('a1', 'assistant', '', { toolCalls: [{ id: 'c', name: 'bash', input: { command: 'gh pr create' } }] }),
      msg('t', 'tool', url, { toolResult: { toolCallId: 'c', output: url } }),
      msg('a2', 'assistant', 'Opened it.'),
    ]);
    expect(r.map((x) => x.kind)).toContain('prs');
    expect(r.at(-1)).toMatchObject({ kind: 'msg', voice: 'reply' });
  });

  it('a note does not repeat the reasoning its step already shows', () => {
    const r = rows([
      msg('u', 'user', 'fix it'),
      msg('a1', 'assistant', 'Reading.', { reasoning: 'Timing, probably.', toolCalls: [call] }),
      msg('t', 'tool', '', { toolResult: { toolCallId: 'c', output: 'x' } }),
      msg('a2', 'assistant', 'Fixed.'),
    ]);
    expect(r[1]).toMatchObject({ kind: 'activity', items: [{ kind: 'reasoning', text: 'Timing, probably.' }] });
    expect(r[2].kind === 'msg' && r[2].message.reasoning).toBeUndefined();
  });
});

describe('toTranscriptRows', () => {
  it('keeps an attachment-only reply but drops an empty reply', () => {
    const prompt = msg('u', 'user', 'Send the notes.');
    const reply = msg('a', 'assistant', '', { attachments: [{ name: 'notes.txt', text: 'Notes' }] });
    const empty = msg('empty', 'assistant', '');
    expect(rows([prompt, reply, empty])).toMatchObject([
      { kind: 'msg', message: prompt },
      { kind: 'msg', message: reply },
    ]);
  });

  it('lays a turn out as message, steps, answer', () => {
    const r = rows([
      msg('u', 'user', 'fix it'),
      msg('a1', 'assistant', '', { toolCalls: [{ id: 'c', name: 'read_file', input: {} }] }),
      msg('t', 'tool', 'contents', { toolResult: { toolCallId: 'c', output: 'contents' } }),
      msg('a2', 'assistant', 'Fixed.'),
    ]);
    expect(r.map((x) => x.kind)).toEqual(['msg', 'activity', 'msg']);
    expect(new Set(r.map((x) => x.key)).size).toBe(r.length);
  });

  it('keeps working steps close to the turn text, but not to the prompt', () => {
    const r = rows([
      msg('u', 'user', 'fix it'),
      msg('a1', 'assistant', '', { toolCalls: [{ id: 'c', name: 'read_file', input: {} }] }),
      msg('t', 'tool', 'contents', { toolResult: { toolCallId: 'c', output: 'contents' } }),
      msg('a2', 'assistant', 'Reading done.', { toolCalls: [{ id: 'd', name: 'read_file', input: {} }] }),
      msg('t2', 'tool', 'contents', { toolResult: { toolCallId: 'd', output: 'contents' } }),
      msg('a3', 'assistant', 'Fixed.'),
      msg('u2', 'user', 'thanks'),
    ]);
    expect(r.map((x) => [x.kind, x.gapAfter])).toEqual([
      ['msg', undefined], ['activity', 6], ['msg', 6], ['activity', 6], ['msg', undefined], ['msg', undefined],
    ]);
  });

  it('stops at the live turn\'s prompt while the run draws that turn', () => {
    // The daemon checkpoints the transcript after every tool result. Mid-turn
    // the persisted copy already holds the turn's narration and tool calls,
    // which the live run is drawing below the transcript; the transcript must
    // not draw them too.
    const turn = [
      msg('u0', 'user', 'earlier'),
      msg('a0', 'assistant', 'Earlier answer.'),
      msg('u', 'user', 'finish the PRs'),
      msg('a1', 'assistant', "I'll start by reading the guidance.", { toolCalls: [{ id: 'c1', name: 'read_file', input: {} }] }),
      msg('t1', 'tool', '', { toolResult: { toolCallId: 'c1', output: 'x' } }),
    ];
    expect(transcriptBeforeLiveTurn(turn).map((m) => m.id)).toEqual(['u0', 'a0', 'u']);
    // Nothing to cut when the prompt is already the tail (same array back), or there is no prompt.
    const tail = turn.slice(0, 3);
    expect(transcriptBeforeLiveTurn(tail)).toBe(tail);
    expect(transcriptBeforeLiveTurn([])).toEqual([]);
    const noPrompt = [msg('a9', 'assistant', 'only')];
    expect(transcriptBeforeLiveTurn(noPrompt)).toBe(noPrompt);
    const r = rows(transcriptBeforeLiveTurn(turn));
    expect(r.map((x) => x.kind)).toEqual(['msg', 'msg', 'msg']);
    expect(r.filter((x) => x.kind === 'msg' && x.message.role === 'assistant')).toHaveLength(1);
  });

  it('keeps the interrupted reply on retry, hiding only new checkpoints', () => {
    const saved = [msg('u', 'user', 'Fix it'), msg('a', 'assistant', 'Completed the first step.'), msg('t', 'tool', 'saved result')];
    expect(transcriptBeforeLiveTurn(saved, 't')).toBe(saved);
    const checkpoint = [...saved, msg('new', 'assistant', 'Continuing')];
    expect(transcriptBeforeLiveTurn(checkpoint, 't')).toEqual(saved);
    expect(transcriptBeforeLiveTurn(saved, 'compacted-away')).toBe(saved);
  });

  it('anchors discoveries including tool-only PRs instead of moving them after new messages', () => {
    const pr1 = 'https://github.com/o/r/pull/1';
    const pr2 = 'https://github.com/o/r/pull/2';
    const base = [msg('u', 'user', 'make PRs'), msg('a1', 'assistant', 'Opened ' + pr1, { toolCalls: [{ id: 'x', name: 'bash', input: { command: 'gh pr create' } }] }),
      msg('t', 'tool', '', { toolResult: { toolCallId: 'x', output: pr1 } }),
      msg('a-create2', 'assistant', '', { toolCalls: [{ id: 'y', name: 'bash', input: { command: 'gh pr create' } }] }),
      msg('t2', 'tool', '', { toolResult: { toolCallId: 'y', output: pr2 } })];
    const before = rows(base);
    const after = rows([...base, msg('u2', 'user', 'run the build'), msg('a2', 'assistant', 'Building.')]);
    expect(before.filter((r) => r.kind === 'prs').map((r) => r.urls)).toEqual([[pr1], [pr2]]);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.at(-1)).toMatchObject({ kind: 'msg', message: { id: 'a2' } });
  });

  it('keeps created and merged milestones separate, before later replies', () => {
    const url = 'https://github.com/o/r/pull/1';
    const messages = [msg('a', 'assistant', '', { createdAt: 90, toolCalls: [{ id: 'create', name: 'bash', input: { command: 'gh pr create' } }] }), msg('t', 'tool', url, { createdAt: 100, toolResult: { toolCallId: 'create', output: url } }), msg('merged', 'assistant', 'Merged.', { createdAt: 200 }), msg('u', 'user', 'Next task', { createdAt: 400 })];
    const prs = [{ url, state: 'merged', mergedAt: new Date(250).toISOString() }] as any;
    const result = toTranscriptRows(messages, extractPrUrls, collectSessionPrUrls, prs);
    expect(result.map((r) => r.kind === 'prs' ? r.event : r.kind === 'msg' ? r.message.id : r.kind)).toEqual(['activity', 'created', 'merged', 'merged', 'u']);
    expect(new Set(result.map((r) => r.key)).size).toBe(result.length);
  });

  it('anchors confirmed draft, ready and queue events, with stable repeated-event keys', () => {
    const url = 'https://github.com/o/r/pull/9';
    const steps = (id: string, command: string, output = '', isError = false) => [
      msg('call_' + id, 'assistant', '', { toolCalls: [{ id, name: 'bash', input: { command } }] }),
      msg('result_' + id, 'tool', output, { toolResult: { toolCallId: id, output, isError } }),
    ];
    const messages = [
      ...steps('create', 'gh pr create --fill', url),
      ...steps('draft', 'gh pr ready 9 --undo'),
      ...steps('ready', 'gh pr ready 9'),
      ...steps('draft2', 'gh pr ready 9 --undo'),
      ...steps('ready2', 'gh pr ready 9'),
      ...steps('queue', 'gh pr merge 9 --auto', '✓ Added pull request o/r#9 to the merge queue'),
    ];
    const cards = rows(messages).filter((row) => row.kind === 'prs');
    expect(cards.map((card) => card.event)).toEqual(['created', 'draft', 'ready', 'draft', 'ready', 'queued']);
    expect(cards.map((card) => card.live)).toEqual([true, false, false, false, false, false]);
    expect(new Set(cards.map((card) => card.key)).size).toBe(6);
    expect(rows([...messages, msg('later', 'assistant', 'Waiting for checks.')]).slice(0, -1)).toEqual(rows(messages));
    expect(rows([...messages, ...steps('failed', 'gh pr merge 9', 'merge denied', true)]).filter((row) => row.kind === 'prs')).toEqual(cards);
  });

  it('does not invent a creation milestone for an existing PR interaction', () => {
    const messages = [
      msg('call', 'assistant', '', { toolCalls: [{ id: 'c', name: 'bash', input: { command: 'gh pr ready 9 --undo --repo o/r' } }] }),
      msg('result', 'tool', '', { toolResult: { toolCallId: 'c', output: '' } }),
    ];
    expect(rows(messages).filter((row) => row.kind === 'prs')).toMatchObject([{ event: 'draft', urls: ['https://github.com/o/r/pull/9'], live: true }]);
  });

  it('does not duplicate an explicit merged milestone when live polling confirms it', () => {
    const url = 'https://github.com/o/r/pull/9';
    const messages = [
      msg('call', 'assistant', '', { toolCalls: [{ id: 'c', name: 'bash', input: { command: `gh pr merge ${url}` } }] }),
      msg('result', 'tool', '✓ Merged pull request o/r#9', { toolResult: { toolCallId: 'c', output: '✓ Merged pull request o/r#9' } }),
    ];
    const result = toTranscriptRows(messages, extractPrUrls, collectSessionPrUrls, [{ url, state: 'merged', mergedAt: new Date(100).toISOString() }] as any);
    expect(result.filter((row) => row.kind === 'prs')).toHaveLength(1);
    expect(result.at(-1)).toMatchObject({ event: 'merged' });
  });

  it('does not append phantom PR cards from reading test fixtures', () => {
    const r = rows([
      msg('a', 'assistant', '', { toolCalls: [{ id: 'read', name: 'read_file', input: {} }] }),
      msg('t', 'tool', '', { toolResult: { toolCallId: 'read', output: 'https://github.com/o/r/pull/1' } }),
      msg('done', 'assistant', 'Read the tests.'),
    ]);
    expect(r.map((x) => x.kind)).toEqual(['activity', 'msg']);
  });

  it('keeps keys stable as messages are appended', () => {
    const base = [msg('u', 'user', 'a'), msg('a', 'assistant', 'b')];
    const before = rows(base).map((x) => x.key);
    const after = rows([...base, msg('u2', 'user', 'c')]).map((x) => x.key);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it('gives duplicate ids their own keys', () => {
    const r = rows([msg('tmp', 'user', 'a'), msg('tmp', 'user', 'b')]);
    expect(r[0].key).not.toBe(r[1].key);
  });

  it('shows admitted strategy immediately after each prompt, including repeated strategies', () => {
    const direct = { tools: 'list', orchestration: 'direct', reason: 'not-needed' } as const;
    const coordinator = { tools: 'code', orchestration: 'coordinator', reason: 'requested', modelId: 'parent', subagentModelId: 'child' } as const;
    const r = rows([
      msg('old', 'user', 'Old chat'),
      msg('u1', 'user', 'Quick lookup', { turnStrategy: direct }),
      msg('a1', 'assistant', 'Found it'),
      msg('u2', 'user', 'Another lookup', { turnStrategy: { ...direct } }),
      msg('u3', 'user', 'Delegate', { turnStrategy: coordinator }),
    ]);
    expect(r.map(r => r.key)).toEqual(['m_old', 'm_u1', 'strategy_u1', 'm_a1', 'm_u2', 'strategy_u2', 'm_u3', 'strategy_u3']);
    expect(r.filter(r => r.kind === 'strategy').map(r => r.strategy)).toEqual([direct, direct, coordinator]);
  });

  it('skips an assistant message that would render nothing', () => {
    expect(rows([msg('u', 'user', 'hi'), msg('a', 'assistant', '')])).toHaveLength(1);
  });

  it('keeps an image-chat reply that is only a picture, and sizes it by its aspect', () => {
    const generated = { modelId: 'flux', width: 1024, height: 512, steps: 4, cfgScale: 1, seed: 7, ms: 4400 };
    const r = rows([msg('u', 'user', 'a cat'), msg('a', 'assistant', '', { images: ['data:image/png;base64,eA=='], generated })]);
    expect(r).toHaveLength(2);
    const tall = rows([msg('b', 'assistant', '', { images: ['x'], generated: { ...generated, height: 2048 } })])[0];
    expect(estimateRowHeight(tall, 800)).toBeGreaterThan(estimateRowHeight(r[1], 800));
  });
});

describe('persisted ask_user replies', () => {
  const call = { id: 'ask', name: 'ask_user', input: { questions: [
    { header: 'Scope', question: 'Which scope?', options: ['Module, literal', 'Everything'] },
    { header: 'Tests', question: 'Which tests?', options: ['Focused', 'All'] },
  ] } };
  const parsed = parseAskRequest(call.id, call.input, 1);
  if ('error' in parsed) throw new Error(parsed.error);
  const output = formatAskAnswers(parsed.request, [{ questionId: 'q1', labels: ['Module, literal'], note: 'Keep **this**\nexact note' }]);
  const asking = msg('asking', 'assistant', '', { toolCalls: [call], createdAt: 1 });
  const reply = (text = output, isError = false) => msg('result', 'tool', '', {
    createdAt: 2, toolResult: { toolCallId: call.id, output: text, isError },
  });
  const visible = (messages: ChatMessage[]) => rows(messages).filter((r) => r.kind === 'msg').map((r) => r.message);

  it('shows literal selections, notes and unanswered questions without the model wrapper', () => {
    const messages = [asking, reply(), msg('done', 'assistant', 'Done.')];
    const snapshot = JSON.stringify(messages);
    expect(visible(messages)[0]).toEqual({ id: 'result_ask_reply', role: 'user', createdAt: 2,
      content: 'Q: Which scope?\nA: Module, literal \u2014 Keep **this**\nexact note\n\nQ: Which tests?\nA: (not answered)' });
    expect(JSON.stringify(messages)).toBe(snapshot);
    expect(visible(messages)[0].content).not.toContain('Work to these answers');
  });

  it('does not invent an answer while pending or when a result is failed, malformed or orphaned', () => {
    expect(visible([asking])).toEqual([]);
    expect(visible([asking, reply(output, true)])).toEqual([]);
    expect(visible([asking, reply('Question 1 has no question text.')])).toEqual([]);
    expect(visible([asking, reply('The user answered:\n\nincomplete')])).toEqual([]);
    expect(visible([reply()])).toEqual([]);
    expect(visible([reply(), asking])).toEqual([]);
    expect(visible([asking, reply(), reply()])).toHaveLength(1);
    expect(visible([msg('bad', 'assistant', '', { toolCalls: [{ ...call, input: {} }] }), reply()])).toEqual([]);
    expect(visible([msg('other', 'assistant', '', { toolCalls: [{ ...call, name: 'bash' }] }), reply()])).toEqual([]);
  });

  it('classifies a long history by identity without scanning it for every row', () => {
    const real = msg('result_ask_reply', 'user', 'A persisted message with a colliding projection id');
    const messages = [asking, reply(), ...Array.from({ length: 1000 }, (_, i) => msg(`u${i}`, 'user', `Turn ${i}`)), real];
    messages.includes = () => { throw new Error('per-row history scan'); };
    const result = rows(messages).filter((r) => r.kind === 'msg');
    expect(result[0].displayOnly).toBe(true);
    expect(result.slice(1).every((r) => !r.displayOnly)).toBe(true);
    expect(result.at(-1)?.message).toBe(real);
  });

  it('shows skipped and unattended states without exposing instructions', () => {
    for (const [text, state] of [[ASK_CANCELLED, '(skipped / not answered)'], [ASK_UNATTENDED, '(not answered: unattended time limit)']]) {
      expect(visible([asking, reply(text)])[0].content).toBe(`Q: Which scope?\nA: ${state}\n\nQ: Which tests?\nA: ${state}`);
    }
  });

  it('splits activity at the result chronology, including streaming calls and later user turns', () => {
    const before = [msg('u', 'user', 'Start'), asking,
      msg('work', 'assistant', '', { toolCalls: [{ id: 'read', name: 'read_file', input: {} }] }),
      msg('read-result', 'tool', 'hidden', { toolResult: { toolCallId: 'read', output: 'hidden' } }), reply(),
      msg('stream', 'assistant', '', { toolCalls: [{ id: 'next', name: 'bash', input: {} }] })];
    const result = rows(before);
    expect(result.map((r) => r.kind === 'msg' ? r.message.id : r.kind)).toEqual(['u', 'activity', 'result_ask_reply', 'activity']);
    const later = rows([...before, msg('done', 'assistant', 'Done.'), msg('u2', 'user', 'Next')]);
    expect(later.slice(0, result.length)).toEqual(result);
    expect(later.filter((r) => r.kind === 'msg' && r.message.id === 'result_ask_reply')).toHaveLength(1);
  });

  it('retains call context across PR anchors and keeps real user messages intact, even duplicate ids', () => {
    const url = 'https://github.com/o/r/pull/8';
    const messages = [asking, msg('pr', 'assistant', '', { toolCalls: [{ id: 'pr-call', name: 'bash', input: {} }] }),
      msg('pr-result', 'tool', url, { toolResult: { toolCallId: 'pr-call', output: url } }), reply(),
      msg('same', 'user', 'Module, literal'), msg('same', 'user', 'Module, literal')];
    const result = toTranscriptRows(messages, extractPrUrls, () => [url]);
    expect(result.map((r) => r.kind)).toEqual(['activity', 'prs', 'msg', 'msg', 'msg']);
    expect(visible(messages).map((m) => m.content)).toEqual([
      output.slice('The user answered:\n\n'.length, -'\n\nWork to these answers. Do not ask again about anything settled here.'.length),
      'Module, literal', 'Module, literal',
    ]);
    expect(new Set(result.map((r) => r.key)).size).toBe(result.length);
  });
});

describe('estimateRowHeight', () => {
  it('grows with the text and shrinks with the width', () => {
    const [short] = rows([msg('a', 'assistant', 'one line')]);
    const [long] = rows([msg('b', 'assistant', 'word '.repeat(400))]);
    expect(estimateRowHeight(long, 600)).toBeGreaterThan(estimateRowHeight(short, 600));
    expect(estimateRowHeight(long, 400)).toBeGreaterThan(estimateRowHeight(long, 900));
  });
});

describe('message timestamps', () => {
  it('format exactly as the Date locale methods they replace', () => {
    for (const ts of [Date.UTC(2026, 0, 1, 9, 5), Date.UTC(2026, 8, 30, 23, 59, 58), 1]) {
      expect(fmtTime(ts)).toBe(new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      expect(fmtDateTime(ts)).toBe(new Date(ts).toLocaleString());
    }
    expect(fmtTime(0)).toBe('');
  });
});

describe('compaction rows', () => {
  const none = () => [];
  it('puts a divider row where the chat was compacted, after the turns it replaced', () => {
    const rows = toTranscriptRows([
      msg('u1', 'user', 'old'),
      msg('a1', 'assistant', 'old answer'),
      msg('c1', 'assistant', 'S1', { compaction: { summarized: 2 } }),
      msg('u2', 'user', 'new'),
      msg('c2', 'assistant', 'S2', { compaction: { summarized: 4 } }),
      msg('u3', 'user', 'newest'),
    ], none, none);
    expect(rows.map((r) => r.kind)).toEqual(['msg', 'msg', 'compaction', 'msg', 'compaction', 'msg']);
    const summaries = rows.filter((r) => r.kind === 'compaction');
    expect(summaries.map((r) => r.kind === 'compaction' && r.latest)).toEqual([false, true]);
    // The latest and earlier sections both start closed, even for a long summary.
    expect(estimateRowHeight(summaries[1], 600)).toBe(estimateRowHeight(summaries[0], 600));
    expect(estimateRowHeight(summaries[1], 320)).toBeGreaterThan(estimateRowHeight(summaries[1], 600));
  });
});

describe('step timing', () => {
  const at = new Date(2026, 9, 24, 15, 42).getTime();
  const messages = [
    { id: 'u', role: 'user', content: 'go', createdAt: at - 1000 },
    { id: 'a', role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'bash', input: {} }], createdAt: at },
    { id: 't', role: 'tool', content: '', toolResult: { toolCallId: 'c1', output: 'ok' }, createdAt: at + 1500 },
  ] as ChatMessage[];

  it('gives a persisted tool call its start and end', () => {
    const run = toStreamBlocks(messages).find((b) => b.type === 'activity');
    expect(run?.type === 'activity' && run.items[0]).toMatchObject({ startedAt: at, endedAt: at + 1500 });
  });

  it('stamps message and step rows with their time', () => {
    expect(rows(messages).map(transcriptRowStamp)).toEqual([fmtTime(at - 1000), fmtTime(at)]);
  });

  it('formats elapsed times compactly', () => {
    expect([400, 12_300, 125_000, 3_720_000].map(fmtElapsed)).toEqual(['0.4s', '12s', '2m 5s', '1h 2m']);
  });
});

describe('purpose groups (spec/chat/tool-calls-grouped-by-purpose.md)', () => {
  const tool = (id: string, name: string, input: Record<string, unknown>, extra: { failed?: boolean } = {}): Activity => ({ kind: 'tool', call: { id, name, input }, ...extra });
  const shape = (items: Activity[], pending?: string) => activityRows(items, pending).map((r) => (r.kind === 'group' ? `${r.purpose}:${r.steps.map((s) => s.index).join(',')}` : String(r.step.index)));

  it('folds only adjacent calls of one purpose, keeping each step\'s number', () => {
    expect(shape([
      tool('a', 'read_file', { path: 'AGENTS.md' }),
      tool('b', 'read_file', { path: 'CLAUDE.md' }),
      { kind: 'reasoning', text: 'So the parser is the place.', duration: 1 },
      tool('c', 'read_file', { path: 'src/parser.ts' }),
      tool('d', 'grep', { pattern: 'parse' }),
      tool('e', 'edit_file', { path: 'src/parser.ts' }),
      tool('f', 'bash', { command: 'npm test' }),
      tool('g', 'bash', { command: 'npx vitest run' }),
    ])).toEqual(['guidance:1,2', '3', 'explore:4,5', '6', 'check:7,8']);
  });

  it('folds a thought between same-purpose calls in with them', () => {
    expect(shape([
      tool('a', 'read_file', { path: 'a.ts' }),
      { kind: 'reasoning', text: 'Next file.', duration: 1 },
      tool('b', 'read_file', { path: 'b.ts' }),
    ])).toEqual(['explore:1,2,3']);
  });

  it('keeps the approval-pending call, questions and delegations out of groups', () => {
    expect(shape([
      tool('a', 'bash', { command: 'npm install' }),
      tool('b', 'bash', { command: 'node x.mjs' }),
      tool('c', 'bash', { command: 'rm -rf build' }),
    ], 'c')).toEqual(['run:1,2', '3']);
    expect(shape([
      tool('a', 'read_file', { path: 'a.ts' }),
      tool('q', 'ask_user', { questions: [] }),
      tool('b', 'read_file', { path: 'b.ts' }),
      tool('s', 'spawn_agent', { task: 'x' }),
      tool('t', 'spawn_agent', { task: 'y' }),
    ])).toEqual(['1', '2', '3', '4', '5']);
  });

  it('keeps a failed call in its group and marks it failed from the result', () => {
    const blocks = toStreamBlocks([
      msg('u', 'user', 'test it'),
      msg('a', 'assistant', '', { toolCalls: [{ id: 'x', name: 'bash', input: { command: 'npm test' } }, { id: 'y', name: 'bash', input: { command: 'npm run lint' } }] }),
      msg('t1', 'tool', 'ok', { toolResult: { toolCallId: 'x', output: 'ok' } }),
      msg('t2', 'tool', 'bad', { toolResult: { toolCallId: 'y', output: 'bad', isError: true } }),
    ]);
    const act = blocks.find((b) => b.type === 'activity');
    const items = act && act.type === 'activity' ? act.items : [];
    expect(items.map((it) => it.kind === 'tool' && !!it.failed)).toEqual([false, true]);
    const [group] = activityRows(items);
    expect(group.kind === 'group' && group.calls.filter((c) => c.failed).length).toBe(1);
  });

  it('streams new calls into the open group', () => {
    const items: Activity[] = [tool('a', 'read_file', { path: 'AGENTS.md' })];
    expect(shape(items)).toEqual(['1']);
    items.push(tool('b', 'read_file', { path: 'CLAUDE.md' }));
    expect(shape(items)).toEqual(['guidance:1,2']);
    items.push(tool('c', 'read_file', { path: 'docs/runbooks/landing-a-pr.md' }));
    expect(shape(items)).toEqual(['guidance:1,2,3']);
  });
});

describe('inline thought projection', () => {
  it('does not repeat the thought in a final answer that also called a tool', () => {
    const blocks = toStreamBlocks([msg('a', 'assistant', 'Finished', {
      reasoning: 'Check first', toolCalls: [{ id: 'c', name: 'read_file', input: {} }],
    })]);
    expect(blocks[0].type === 'activity' && blocks[0].items[0]).toMatchObject({ kind: 'reasoning', text: 'Check first' });
    expect(blocks[1].type === 'msg' && blocks[1].message.reasoning).toBeUndefined();
  });
});


describe('reconciled lifecycle reload and measurements', () => {
  it('preserves draft creation and auto-merge through JSON reload without no-op milestones', () => {
    const url = 'https://github.com/o/r/pull/9';
    const steps = [
      ['create', 'gh pr create --draft', url],
      ['ready', 'gh pr ready 9', '✓ Pull request o/r#9 is marked as "ready for review"'],
      ['noop', 'gh pr ready 9', '! Pull request o/r#9 is already "ready for review"'],
      ['auto', 'gh pr merge 9 --auto', '✓ Pull request o/r#9 will be automatically merged via squash when all requirements are met'],
      ['merge', 'gh pr merge 9', '✓ Merged pull request o/r#9 (Fix)'],
    ].flatMap(([id, command, output]) => [
      msg(id, 'assistant', '', { toolCalls: [{ id, name: 'Bash', input: { command } }] }),
      msg(id + '-result', 'tool', output, { toolResult: { toolCallId: id, output } }),
    ]);
    const cards = rows(steps).filter(r => r.kind === 'prs');
    expect(cards.map(r => r.event)).toEqual(['created-draft', 'ready', 'auto-merge', 'merged']);
    expect(cards.map(r => r.live)).toEqual([true, false, false, false]);
    expect(rows(JSON.parse(JSON.stringify(steps)))).toEqual(rows(steps));
    expect(estimateRowHeight(cards[0], 390)).toBeGreaterThan(estimateRowHeight(cards[1], 390));
    expect(new Set(cards.map(r => r.key)).size).toBe(4);
  });
});

it('attaches a saved diagnostic to the matching failure, not its successful sibling', () => {
  const calls = ['failed', 'ok'].map(id => ({ id, name: 'bash', input: {} }));
  const failure = { toolCallId: 'failed', isError: true, output: 'No such file' };
  const [block] = toStreamBlocks([
    msg('calls', 'assistant', '', { toolCalls: calls }),
    msg('success', 'tool', '', { toolResult: { toolCallId: 'ok', output: 'done' } }),
    msg('failure', 'tool', '', { toolResult: failure }),
  ]);
  expect(block).toMatchObject({ type: 'activity', items: [{ failed: true, result: failure }, { call: calls[1] }] });
  if (block.type === 'activity') expect(block.items[1]).not.toHaveProperty('result');
});

it('folds successful page narration but keeps errors and answers visible', () => {
  const lookup = (isError: boolean) => toStreamBlocks([
    msg('a', 'assistant', 'Checking', { toolCalls: [{ id: 'x', name: 'fetch_url', input: {} }] }),
    msg('t', 'tool', 'ok', { toolResult: { toolCallId: 'x', output: 'ok', isError } }),
    msg('b', 'assistant', 'Answer'),
  ]);
  expect(lookup(false)).toMatchObject([
    { type: 'activity', items: [{ kind: 'note', text: 'Checking' }, { kind: 'tool' }] },
    { type: 'msg', message: { content: 'Answer' } },
  ]);
  expect(lookup(true)[0]).toMatchObject({ type: 'msg', message: { content: 'Checking' } });
});
