// @vitest-environment jsdom
// The official Notes plugin (plugins/notes): its data rules, and its panel run
// against an in-memory chat store the way the app's bridge would call it.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The repo root, found from wherever the suite runs (the package or the root).
const repoRoot = (() => {
  let dir = process.cwd();
  while (!existsSync(join(dir, 'plugins', 'notes', 'nekko.json'))) {
    const up = dirname(dir);
    if (up === dir) throw new Error('plugins/notes was not found above ' + process.cwd());
    dir = up;
  }
  return dir;
})();
const panelDir = join(repoRoot, 'plugins', 'notes', 'panel');
const read = (file: string) => readFileSync(join(panelDir, file), 'utf8');

type Note = { id: string; title: string; body: string };
type Core = {
  LIMITS: { notes: number; title: number; titleBytes: number; body: number; bodyBytes: number; pageBytes: number; chatBytes: number; keys: number; worstNoteBytes: number };
  SPACE_FULL: string;
  bytes: (text: string) => number;
  problem: (note: { title: string; body: string }) => string;
  paginate: (notes: Note[]) => Note[][];
  parse: (entries: { key: string; value: unknown }[]) => { notes: Note[]; stored: (string | null)[] };
  plan: (notes: Note[], stored: (string | null)[]) => { writes: { key: string; value: Note[] }[]; deletes: string[]; next: string[] };
  chatBytes: (stored: (string | null)[]) => number;
  nextNoteFits: (stored: (string | null)[]) => boolean;
  check: (notes: Note[], stored: (string | null)[]) => string;
  move: (notes: Note[], index: number, dir: number) => Note[] | null;
};

// The page loads notes-core.js as a plain script, which sets window.NotesCore.
function loadCore(): Core {
  new Function(read('notes-core.js'))();
  return (window as unknown as { NotesCore: Core }).NotesCore;
}
const core = loadCore();

const note = (n: number, body = ''): Note => ({ id: `n${n}`, title: `Note ${n}`, body });
const many = (count: number, body = '') => Array.from({ length: count }, (_, i) => note(i + 1, body));
// 2,730 Chinese characters are 8,190 bytes, just under the 8 KB body limit.
const CJK_AT_LIMIT = '漢'.repeat(2730);
// The page JSON the store sees for a list of notes (the same bytes the panel writes).
const pageBytes = (notes: Note[]) => new TextEncoder().encode(JSON.stringify(notes)).length;
// The stored pages the panel would write for these notes, keyed as the store holds them.
const storedFor = (notes: Note[]) => Object.fromEntries(core.paginate(notes).map((page, i) => [`notes-${i + 1}`, page]));

describe('Notes data rules', () => {
  it('keeps the limits the plugin promises', () => {
    expect(core.LIMITS).toMatchObject({
      notes: 200,
      title: 200,
      titleBytes: 800,
      body: 4000,
      bodyBytes: 8192,
      pageBytes: 48 * 1024,
      chatBytes: 1024 * 1024,
      keys: 100,
    });
  });

  it('refuses a missing or long title and a long text, with the counts', () => {
    expect(core.problem({ title: '   ', body: '' })).toBe('Give the note a title.');
    expect(core.problem({ title: 'x'.repeat(201), body: '' })).toBe('The title is 201 characters. The limit is 200.');
    expect(core.problem({ title: 'ok', body: 'y'.repeat(4001) })).toBe('The text is 4,001 characters. The limit is 4,000.');
    expect(core.problem({ title: 'ok', body: 'y'.repeat(4000) })).toBe('');
  });

  it('counts characters, not UTF-16 units, so an emoji is one character', () => {
    expect(core.problem({ title: '🙂'.repeat(200), body: '' })).toBe('');
    expect(core.problem({ title: '🙂'.repeat(201), body: '' })).toContain('201 characters');
  });

  it('accepts a Chinese text at the 8 KB byte limit, and refuses one byte more with the byte limit named', () => {
    expect(core.bytes(CJK_AT_LIMIT)).toBe(8190);
    expect(core.problem({ title: 'Long', body: CJK_AT_LIMIT })).toBe('');
    expect(core.problem({ title: 'Long', body: CJK_AT_LIMIT + 'ab' })).toBe('');
    // 2,731 characters are 8,193 bytes: under the 4,000-character limit, over the byte one.
    expect(core.problem({ title: 'Long', body: '漢'.repeat(2731) })).toBe(
      'The text is 8,193 bytes in UTF-8. The limit is 8,192 bytes.',
    );
  });

  it('a title of 200 characters is at most 800 bytes, so the character limit is reached first', () => {
    // Four bytes is the most a character takes, so the 800-byte limit never binds on its own.
    expect(core.bytes('🙂'.repeat(200))).toBe(800);
    expect(core.problem({ title: '🙂'.repeat(200), body: '' })).toBe('');
    expect(core.problem({ title: '🙂'.repeat(201), body: '' })).toContain('201 characters');
  });

  it('pages notes by bytes, not a fixed count: a page of ASCII text takes twelve notes', () => {
    // A 4,000-character ASCII note is about 4,040 bytes of JSON; twelve fit under 48 KB.
    const pages = core.paginate(many(30, 'a'.repeat(4000)));
    expect(pages.map((p) => p.length)).toEqual([12, 12, 6]);
  });

  it('splits Chinese pages by bytes: five notes of 8 KB text fill a page (a sixth would be 49,428 bytes)', () => {
    const notes = many(14, CJK_AT_LIMIT);
    const pages = core.paginate(notes);
    expect(pages.map((p) => p.length)).toEqual([5, 5, 4]);
    for (const page of pages) expect(pageBytes(page)).toBeLessThanOrEqual(48 * 1024);
  });

  it('keeps every page under 48 KB, so each stays under the 64 KB value limit', () => {
    const mixed = Array.from({ length: 200 }, (_, i) => note(i + 1, (i % 3 === 0 ? CJK_AT_LIMIT : 'é'.repeat(3000))));
    for (const page of core.paginate(mixed)) expect(pageBytes(page)).toBeLessThanOrEqual(48 * 1024);
  });

  it('a 200-note chat of small notes fits in one page and one key', () => {
    const notes = many(200, 'x'.repeat(100));
    expect(core.paginate(notes)).toHaveLength(1);
    expect(core.check(notes, [])).toBe('');
  });

  it('writes only the pages that changed, and drops the ones no longer used', () => {
    const first = core.plan(many(13, CJK_AT_LIMIT), []);
    expect(first.writes.map((w) => w.key)).toEqual(['notes-1', 'notes-2', 'notes-3']);
    expect(first.deletes).toEqual([]);

    const stored = first.next;
    const removed = core.plan(many(5, CJK_AT_LIMIT), stored);
    expect(removed.writes).toEqual([]);
    expect(removed.deletes).toEqual(['notes-2', 'notes-3']);
    expect(removed.next).toHaveLength(1);
  });

  it('a move across a page boundary rewrites both pages in order', () => {
    const notes = many(12, CJK_AT_LIMIT);
    const stored = core.plan(notes, []).next;
    const moved = core.move(notes, 5, -1);
    expect(moved).not.toBeNull();
    const plan = core.plan(moved as Note[], stored);
    expect(plan.writes.map((w) => w.key)).toEqual(['notes-1', 'notes-2']);
    expect(plan.deletes).toEqual([]);
  });

  it('reads pages back in order and ignores other keys', () => {
    const notes = many(14, CJK_AT_LIMIT);
    const pages = core.paginate(notes);
    const entries = [
      { key: 'notes-3', value: pages[2] },
      { key: 'notes-1', value: pages[0] },
      { key: 'notes-2', value: pages[1] },
      { key: 'other', value: 'x' },
    ];
    expect(core.parse(entries).notes.map((n) => n.id)).toEqual(notes.map((n) => n.id));
  });

  it('a 200-note chat of 8 KB texts is 1.6 MB, so the space runs out first and the panel stops adding', () => {
    const full = many(200, CJK_AT_LIMIT);
    // 200 such notes are 34 pages (under the 100-key limit) and far over the 1 MB a chat may hold.
    expect(core.paginate(full).length).toBeLessThan(100);
    expect(core.check(full, [])).toBe(core.SPACE_FULL);

    let fit = 0;
    while (fit < full.length && core.check(full.slice(0, fit + 1), []) === '') fit++;
    expect(fit).toBeGreaterThan(100);
    expect(fit).toBeLessThan(200);
    // With that many saved, a note of the largest allowed size would not fit, so Add is off.
    const stored = core.parse(Object.entries(storedFor(full.slice(0, fit))).map(([key, value]) => ({ key, value }))).stored;
    expect(core.chatBytes(stored)).toBeLessThanOrEqual(1024 * 1024);
    expect(core.nextNoteFits(stored)).toBe(false);
  });

  it('will not move a note past either end', () => {
    expect(core.move(many(3), 0, -1)).toBeNull();
    expect(core.move(many(3), 2, 1)).toBeNull();
  });
});

// The panel, run on the page the plugin ships, with a chat store held in memory.
type Store = Map<string, unknown>;

function mountPanel(opts: { chatId: string | null; store?: Store; failWrites?: boolean | { code?: string } }) {
  const store: Store = opts.store ?? new Map();
  const html = read('index.html');
  document.body.innerHTML = html.slice(html.indexOf('<main>'), html.indexOf('<script'));
  const chatStore = {
    keys: vi.fn(async () => [...store.keys()]),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      if (opts.failWrites) {
        const code = typeof opts.failWrites === 'object' ? opts.failWrites.code : undefined;
        throw Object.assign(new Error('chatStore.set failed'), code ? { code } : {});
      }
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  let onChat: ((id: string | null) => void) | null = null;
  (window as unknown as { nekkoBridge: unknown }).nekkoBridge = {
    ready: Promise.resolve({ mode: 'dark', vars: {} }),
    chatId: opts.chatId,
    chatStore,
    onChat: (fn: (id: string | null) => void) => {
      onChat = fn;
      return () => {};
    },
  };
  new Function(read('panel.js'))();
  return { store, chatStore, changeChat: (id: string | null) => onChat?.(id) };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const text = () => document.querySelector('main')?.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label);

async function addNote(title: string, body = '') {
  button('Add note')!.click();
  const t = document.getElementById('ed-title') as HTMLInputElement;
  const b = document.getElementById('ed-body') as HTMLTextAreaElement;
  t.value = title;
  t.dispatchEvent(new Event('input'));
  b.value = body;
  b.dispatchEvent(new Event('input'));
  (document.querySelector('form') as HTMLFormElement).requestSubmit();
  await settle();
}

describe('Notes panel', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as { nekkoBridge?: unknown }).nekkoBridge;
  });

  it('says notes are not kept in incognito chats, and offers no editing', async () => {
    mountPanel({ chatId: null });
    await settle();
    expect(text()).toContain('Notes are not kept in incognito chats.');
    expect(button('Add note')?.hidden).toBe(true);
  });

  it('adds notes to the chat, shows the count, and keeps them in the chat store', async () => {
    const { store } = mountPanel({ chatId: 'chatA' });
    await settle();
    expect(text()).toContain('No notes yet');
    await addNote('Milk', 'Two litres');
    await addNote('Bread');
    await addNote('Eggs');
    expect(text()).toContain('3 / 200');
    const saved = store.get('notes-1') as Note[];
    expect(saved.map((n) => n.title)).toEqual(['Milk', 'Bread', 'Eggs']);
    expect(saved[0].body).toBe('Two litres');
  });

  it('refuses a note with no title, with a message, and keeps the editor open', async () => {
    const { store } = mountPanel({ chatId: 'chatA' });
    await settle();
    await addNote('   ');
    expect(text()).toContain('Give the note a title.');
    expect(document.getElementById('ed-title')).not.toBeNull();
    expect(store.size).toBe(0);
  });

  it('stops at 200 notes per chat, in pages the store holds under its 100-key limit', async () => {
    const store: Store = new Map(Object.entries(storedFor(many(200))));
    expect(store.size).toBeLessThanOrEqual(100);
    mountPanel({ chatId: 'chatA', store });
    await settle();
    expect(text()).toContain('200 / 200');
    expect(text()).toContain('This chat has 200 notes, the most it can hold.');
    expect((button('Add note') as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves a Chinese text at the 8 KB byte limit', async () => {
    const { store } = mountPanel({ chatId: 'chatA' });
    await settle();
    await addNote('Long', CJK_AT_LIMIT);
    expect(text()).toContain('1 / 200');
    expect((store.get('notes-1') as Note[])[0].body).toBe(CJK_AT_LIMIT);
  });

  it('refuses a Chinese text one byte over the limit, naming the byte limit, and saves nothing', async () => {
    const { store } = mountPanel({ chatId: 'chatA' });
    await settle();
    await addNote('Long', '漢'.repeat(2731));
    expect(text()).toContain('The text is 8,193 bytes in UTF-8. The limit is 8,192 bytes.');
    expect(store.size).toBe(0);
    expect((document.getElementById('ed-title') as HTMLInputElement).value).toBe('Long');
  });

  it('shows the byte count beside the characters for non-ASCII text', async () => {
    mountPanel({ chatId: 'chatA' });
    await settle();
    button('Add note')!.click();
    const body = document.getElementById('ed-body') as HTMLTextAreaElement;
    body.value = '漢'.repeat(10);
    body.dispatchEvent(new Event('input'));
    expect(text()).toContain('10 / 4,000 · 30 / 8,192 bytes');
  });

  it('stops adding when a note of the largest size would not fit the chat space, and says how many it holds', async () => {
    // 200 notes of 8 KB texts do not fit in one chat's 1 MB; the store takes the ones that do.
    const fill = many(200, CJK_AT_LIMIT);
    let fit = 0;
    while (fit < fill.length && core.check(fill.slice(0, fit + 1), []) === '') fit++;
    const store: Store = new Map(Object.entries(storedFor(fill.slice(0, fit))));
    mountPanel({ chatId: 'chatA', store });
    await settle();
    expect(text()).toContain(`Space for this chat is full. It holds ${fit} notes.`);
    expect(text()).toContain(`${fit} / 200`);
    expect((button('Add note') as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves a note up and down, and saves the new order', async () => {
    const { store } = mountPanel({ chatId: 'chatA', store: new Map([['notes-1', many(3)]]) });
    await settle();
    (button('Move down: Note 1') as HTMLButtonElement).click();
    await settle();
    expect((store.get('notes-1') as Note[]).map((n) => n.id)).toEqual(['n2', 'n1', 'n3']);
    expect((button('Move up: Note 1') as HTMLButtonElement).disabled).toBe(false);
  });

  it('deletes only after a second press', async () => {
    const { store } = mountPanel({ chatId: 'chatA', store: new Map([['notes-1', many(2)]]) });
    await settle();
    (button('Edit: Note 1') as HTMLButtonElement).click();
    (button('Delete') as HTMLButtonElement).click();
    await settle();
    expect(store.get('notes-1')).toHaveLength(2);
    (button('Confirm delete') as HTMLButtonElement).click();
    await settle();
    expect((store.get('notes-1') as Note[]).map((n) => n.id)).toEqual(['n2']);
  });

  it('says so when a write is refused, leaves the store as it was, and keeps the note open', async () => {
    const { store } = mountPanel({ chatId: 'chatA', failWrites: true });
    await settle();
    await addNote('Milk');
    expect(text()).toContain("Couldn't save. This chat's notes space may be full, so the change was not kept.");
    expect(store.size).toBe(0);
    expect((document.getElementById('ed-title') as HTMLInputElement).value).toBe('Milk');
  });

  it.each([
    ['full', 'Space for this chat is full. Delete a note or start a new chat.'],
    ['too_large', 'This note is too large to save. Shorten the text.'],
    ['bad_key', "Couldn't save the note. Try again."],
    ['link', "Couldn't save the note. Try again."],
    ['other', "Couldn't save the note. Try again."],
    ['not_installed', 'Notes is off or was removed. Turn it on in Settings \u203a Plugins.'],
    ['something_new', "Couldn't save. This chat's notes space may be full, so the change was not kept."],
  ])('says what a refused write means for the code %s', async (code, message) => {
    const { store } = mountPanel({ chatId: 'chatA', failWrites: { code } });
    await settle();
    await addNote('Milk');
    expect(text()).toContain(message);
    expect(store.size).toBe(0);
  });

  it('keeps the generic message for a refused write with no code', async () => {
    mountPanel({ chatId: 'chatA', failWrites: {} });
    await settle();
    await addNote('Milk');
    expect(text()).toContain("Couldn't save. This chat's notes space may be full, so the change was not kept.");
  });

  it('shows the notes of the chat it moves to, and none in an incognito chat', async () => {
    const { changeChat } = mountPanel({ chatId: 'chatA', store: new Map([['notes-1', [note(1)]]]) });
    await settle();
    expect(text()).toContain('1 / 200');
    changeChat(null);
    await settle();
    expect(text()).toContain('Notes are not kept in incognito chats.');
    changeChat('chatA');
    await settle();
    expect(text()).toContain('1 / 200');
  });
});
