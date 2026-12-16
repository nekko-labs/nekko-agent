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
  LIMITS: { notes: number; title: number; body: number; perPage: number; pageBytes: number };
  problem: (note: { title: string; body: string }) => string;
  fits: (notes: Note[], encoder: TextEncoder) => string;
  paginate: (notes: Note[]) => Note[][];
  parse: (entries: { key: string; value: unknown }[]) => { notes: Note[]; stored: (string | null)[] };
  plan: (notes: Note[], stored: (string | null)[]) => { writes: { key: string; value: Note[] }[]; deletes: string[]; next: string[] };
  move: (notes: Note[], index: number, dir: number) => Note[] | null;
};

// The page loads notes-core.js as a plain script, which sets window.NotesCore.
function loadCore(): Core {
  new Function(read('notes-core.js'))();
  return (window as unknown as { NotesCore: Core }).NotesCore;
}
const core = loadCore();

const note = (n: number, body = ''): Note => ({ id: `n${n}`, title: `Note ${n}`, body });
const many = (count: number) => Array.from({ length: count }, (_, i) => note(i + 1));

describe('Notes data rules', () => {
  it('keeps the limits the plugin promises', () => {
    expect(core.LIMITS).toMatchObject({ notes: 200, title: 200, body: 4000, perPage: 10 });
  });

  it('refuses a missing or long title and a long text, with the counts', () => {
    expect(core.problem({ title: '   ', body: '' })).toBe('Give the note a title.');
    expect(core.problem({ title: 'x'.repeat(201), body: '' })).toBe('The title is 201 characters. The limit is 200.');
    expect(core.problem({ title: 'ok', body: 'y'.repeat(4001) })).toBe('The text is 4001 characters. The limit is 4,000.');
    expect(core.problem({ title: 'ok', body: 'y'.repeat(4000) })).toBe('');
  });

  it('counts characters, not UTF-16 units, so an emoji is one character', () => {
    expect(core.problem({ title: '🙂'.repeat(200), body: '' })).toBe('');
    expect(core.problem({ title: '🙂'.repeat(201), body: '' })).toContain('201 characters');
  });

  it('pages notes ten to a key', () => {
    const pages = core.paginate(many(23));
    expect(pages.map((p) => p.length)).toEqual([10, 10, 3]);
  });

  it('flags a page whose text is too large for the 64 KB value limit', () => {
    // Ten notes of 4,000 Chinese characters are 120 KB in UTF-8; ten of ASCII are 40 KB.
    const cjk = Array.from({ length: 10 }, (_, i) => note(i + 1, '漢'.repeat(4000)));
    expect(core.fits(cjk, new TextEncoder())).toMatch(/too large to save/);
    const ascii = Array.from({ length: 10 }, (_, i) => note(i + 1, 'a'.repeat(4000)));
    expect(core.fits(ascii, new TextEncoder())).toBe('');
  });

  it('writes only the pages that changed, and drops the ones no longer used', () => {
    const first = core.plan(many(11), []);
    expect(first.writes.map((w) => w.key)).toEqual(['notes-1', 'notes-2']);
    expect(first.deletes).toEqual([]);

    const stored = first.next;
    const removed = core.plan(many(10), stored);
    expect(removed.writes).toEqual([]);
    expect(removed.deletes).toEqual(['notes-2']);
    expect(removed.next).toHaveLength(1);
  });

  it('a move across a page boundary rewrites both pages in order', () => {
    const notes = many(12);
    const stored = core.plan(notes, []).next;
    const moved = core.move(notes, 10, -1);
    expect(moved).not.toBeNull();
    const plan = core.plan(moved as Note[], stored);
    expect(plan.writes.map((w) => w.key)).toEqual(['notes-1', 'notes-2']);
    expect(plan.deletes).toEqual([]);
  });

  it('reads pages back in order and ignores other keys', () => {
    const notes = many(12);
    const entries = [
      { key: 'notes-2', value: notes.slice(10) },
      { key: 'notes-1', value: notes.slice(0, 10) },
      { key: 'other', value: 'x' },
    ];
    expect(core.parse(entries).notes.map((n) => n.id)).toEqual(notes.map((n) => n.id));
  });

  it('will not move a note past either end', () => {
    expect(core.move(many(3), 0, -1)).toBeNull();
    expect(core.move(many(3), 2, 1)).toBeNull();
  });
});

// The panel, run on the page the plugin ships, with a chat store held in memory.
type Store = Map<string, unknown>;

function mountPanel(opts: { chatId: string | null; store?: Store; failWrites?: boolean }) {
  const store: Store = opts.store ?? new Map();
  const html = read('index.html');
  document.body.innerHTML = html.slice(html.indexOf('<main>'), html.indexOf('<script'));
  const chatStore = {
    keys: vi.fn(async () => [...store.keys()]),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      if (opts.failWrites) throw new Error('chatStore.set failed');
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

  it('stops at 200 notes per chat', async () => {
    const store: Store = new Map([
      ['notes-1', many(10)], ['notes-2', many(10)], ['notes-3', many(10)], ['notes-4', many(10)], ['notes-5', many(10)],
      ['notes-6', many(10)], ['notes-7', many(10)], ['notes-8', many(10)], ['notes-9', many(10)], ['notes-10', many(10)],
      ['notes-11', many(10)], ['notes-12', many(10)], ['notes-13', many(10)], ['notes-14', many(10)], ['notes-15', many(10)],
      ['notes-16', many(10)], ['notes-17', many(10)], ['notes-18', many(10)], ['notes-19', many(10)], ['notes-20', many(10)],
    ]);
    mountPanel({ chatId: 'chatA', store });
    await settle();
    expect(text()).toContain('200 / 200');
    expect(text()).toContain('This chat has 200 notes, the most it can hold.');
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
