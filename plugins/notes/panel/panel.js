// The Notes strip under the message box. It keeps no state of its own beyond what
// it draws: each change is computed from the stored notes, written to the chat's
// store, and only then shown. nekko-bridge.js and notes-core.js load first.
const bridge = window.nekkoBridge;
const core = window.NotesCore;
const LIMITS = core.LIMITS;
const $ = (id) => document.getElementById(id);

const state = {
  chat: null, // the chat this strip sits under; null in an incognito chat
  notes: [],
  stored: [],
  loaded: false,
  loadFailed: false,
  editing: null, // { id, title, body } while a note is open for editing (id null: a new note)
  confirming: false, // the Delete button was pressed once
  message: '',
  error: false,
};
let queue = Promise.resolve();
let counter = 0;

// Every change and reload runs in order, so two quick clicks never overlap.
function run(task) {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

function newId() {
  return Date.now().toString(36) + '-' + (++counter).toString(36) + Math.random().toString(36).slice(2, 6);
}

// Builds an element. Text goes in as textContent, never as HTML.
function el(tag, props, children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'text') node.textContent = value;
    else if (key === 'on') for (const [name, fn] of Object.entries(value)) node.addEventListener(name, fn);
    else if (key === 'value') node.value = value;
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children || []) node.append(child);
  return node;
}

function say(text, error) {
  state.message = text || '';
  state.error = !!error;
}

// Why no more notes can be added, or '' while there is room.
function fullMessage() {
  if (state.editing) return '';
  if (state.notes.length >= LIMITS.notes) return `This chat has ${LIMITS.notes} notes, the most it can hold.`;
  return core.nextNoteFits(state.stored) ? '' : spaceMessage();
}

function spaceMessage() {
  return `${core.SPACE_FULL} It holds ${state.notes.length} notes.`;
}

// "N / limit" in characters, with the UTF-8 bytes beside it when they differ (non-ASCII text).
function counts(text, charLimit, byteLimit) {
  const c = core.chars(text);
  const b = core.bytes(text);
  return `${c} / ${charLimit.toLocaleString('en-US')}` + (b === c ? '' : ` · ${b.toLocaleString('en-US')} / ${byteLimit.toLocaleString('en-US')} bytes`);
}

function render() {
  const incognito = state.chat === null;
  const full = state.notes.length >= LIMITS.notes || !core.nextNoteFits(state.stored);
  $('add').hidden = incognito || !!state.editing || !state.loaded;
  $('add').disabled = full;
  $('count').textContent = incognito || !state.loaded ? '' : `${state.notes.length} / ${LIMITS.notes}`;
  const message = state.message || (state.loaded ? fullMessage() : '');
  $('message').hidden = !message;
  $('message').textContent = message;
  $('message').className = 'message' + (state.message && state.error ? ' error' : '');

  const view = $('view');
  if (incognito) return view.replaceChildren(el('p', { class: 'empty', text: 'Notes are not kept in incognito chats.' }));
  if (!state.loaded) {
    return view.replaceChildren(el('p', { class: 'empty', text: state.loadFailed ? "Couldn't load this chat's notes." : 'Loading…' }));
  }
  if (state.editing) return view.replaceChildren(editor());
  if (!state.notes.length) {
    return view.replaceChildren(el('p', { class: 'empty', text: 'No notes yet. Add one to keep it with this chat.' }));
  }
  view.replaceChildren(el('ol', {}, state.notes.map((note, i) => row(note, i))));
}

function row(note, i) {
  const last = state.notes.length - 1;
  return el('li', {}, [
    el('button', { class: 'title', type: 'button', title: note.title, text: note.title, on: { click: () => edit(note) } }),
    el('button', { type: 'button', 'aria-label': `Move up: ${note.title}`, disabled: i === 0, text: '↑', on: { click: () => reorder(note.id, -1) } }),
    el('button', { type: 'button', 'aria-label': `Move down: ${note.title}`, disabled: i === last, text: '↓', on: { click: () => reorder(note.id, 1) } }),
    el('button', { type: 'button', 'aria-label': `Edit: ${note.title}`, text: 'Edit', on: { click: () => edit(note) } }),
  ]);
}

function editor() {
  const e = state.editing;
  const title = el('input', { id: 'ed-title', type: 'text', 'aria-label': 'Title', placeholder: 'Title', autocomplete: 'off', value: e.title });
  const body = el('textarea', { id: 'ed-body', rows: '3', 'aria-label': 'Text', placeholder: 'Text (optional)', value: e.body });
  const titleCount = el('span', { class: 'hint', text: counts(e.title, LIMITS.title, LIMITS.titleBytes) });
  const bodyCount = el('span', { class: 'hint', text: counts(e.body, LIMITS.body, LIMITS.bodyBytes) });
  title.addEventListener('input', () => {
    e.title = title.value;
    titleCount.textContent = counts(e.title, LIMITS.title, LIMITS.titleBytes);
  });
  body.addEventListener('input', () => {
    e.body = body.value;
    bodyCount.textContent = counts(e.body, LIMITS.body, LIMITS.bodyBytes);
  });
  const deleteButton = e.id === null ? null : el('button', {
    type: 'button',
    class: 'danger',
    text: state.confirming ? 'Confirm delete' : 'Delete',
    on: { click: () => remove(e.id) },
  });
  return el('form', { on: { submit: (ev) => { ev.preventDefault(); submit(); } } }, [
    el('label', {}, [el('span', {}, [el('span', { text: 'Title' }), ' ', titleCount]), title]),
    el('label', {}, [el('span', {}, [el('span', { text: 'Text' }), ' ', bodyCount]), body]),
    el('div', { class: 'actions' }, [
      el('button', { type: 'submit', class: 'primary', text: 'Save' }),
      el('button', { type: 'button', text: 'Cancel', on: { click: cancel } }),
      el('span', { class: 'spacer' }),
      deleteButton,
    ].filter(Boolean)),
  ]);
}

// Loads the chat's notes from the store. A quiet reload (after a refused save)
// keeps what is on screen and any note being edited.
function load(fresh) {
  const chat = state.chat;
  return run(async () => {
    if (state.chat !== chat) return;
    if (fresh) {
      state.loaded = false;
      state.loadFailed = false;
      state.editing = null;
      state.confirming = false;
      say('');
    }
    await fetchNotes(chat);
    render();
  });
}

// Reads the stored notes. Runs inside a queued task (never through run itself).
async function fetchNotes(chat) {
  if (chat === null) return;
  try {
    const keys = (await bridge.chatStore.keys()).filter((key) => /^notes-[1-9][0-9]*$/.test(key));
    const entries = [];
    for (const key of keys) entries.push({ key, value: await bridge.chatStore.get(key) });
    if (state.chat !== chat) return;
    const parsed = core.parse(entries);
    state.notes = parsed.notes;
    state.stored = parsed.stored;
    state.loaded = true;
    state.loadFailed = false;
  } catch {
    if (state.chat !== chat) return;
    state.loadFailed = !state.loaded;
  }
}

// What a refused write says, by the code the bridge puts on the error.
function saveFailure(code) {
  switch (code) {
    case 'full':
      return 'Space for this chat is full. Delete a note or start a new chat.';
    case 'too_large':
      return 'This note is too large to save. Shorten the text.';
    case 'bad_key':
    case 'link':
    case 'other':
      return "Couldn't save the note. Try again.";
    case 'not_installed':
      return 'Notes is off or was removed. Turn it on in Settings \u203a Plugins.';
    default:
      return "Couldn't save. This chat's notes space may be full, so the change was not kept.";
  }
}

// Applies a change to the notes as they are when it runs. `change` returns
// { next } to save, { error } to refuse, or {} for nothing to do. `done` runs
// once the change is saved, before the strip is drawn.
function change(apply, done) {
  const chat = state.chat;
  return run(async () => {
    if (state.chat !== chat || !state.loaded) return false;
    const result = apply(state.notes);
    if (result.error) {
      say(result.error, true);
      render();
      return false;
    }
    if (!result.next) return true;
    const refused = core.check(result.next, state.stored);
    if (refused) {
      say(refused === core.SPACE_FULL ? spaceMessage() : refused, true);
      render();
      return false;
    }
    const plan = core.plan(result.next, state.stored);
    try {
      for (const write of plan.writes) await bridge.chatStore.set(write.key, write.value);
      for (const key of plan.deletes) await bridge.chatStore.delete(key);
    } catch (err) {
      say(saveFailure(err && err.code), true);
      await fetchNotes(chat);
      render();
      return false;
    }
    if (state.chat !== chat) return false;
    state.notes = result.next;
    state.stored = plan.next;
    if (done) done();
    say('');
    render();
    return true;
  });
}

function edit(note) {
  state.editing = { id: note.id, title: note.title, body: note.body };
  state.confirming = false;
  say('');
  render();
  $('ed-title')?.focus();
}

function startAdd() {
  if (fullMessage()) return render();
  state.editing = { id: null, title: '', body: '' };
  state.confirming = false;
  say('');
  render();
  $('ed-title')?.focus();
}

function cancel() {
  state.editing = null;
  state.confirming = false;
  say('');
  render();
}

function submit() {
  const e = state.editing;
  if (!e) return;
  const bad = core.problem(e);
  if (bad) {
    say(bad, true);
    return render();
  }
  const note = { id: e.id || newId(), title: e.title.trim(), body: e.body };
  change(
    (notes) => {
      if (e.id === null && notes.length >= LIMITS.notes) return { error: `This chat has ${LIMITS.notes} notes, the most it can hold.` };
      return { next: e.id === null ? notes.concat([note]) : notes.map((n) => (n.id === e.id ? note : n)) };
    },
    () => {
      state.editing = null;
      state.confirming = false;
    },
  );
}

function remove(id) {
  if (!state.confirming) {
    state.confirming = true;
    return render();
  }
  change(
    (notes) => ({ next: notes.filter((n) => n.id !== id) }),
    () => {
      state.editing = null;
      state.confirming = false;
    },
  );
}

function reorder(id, dir) {
  change((notes) => {
    const index = notes.findIndex((n) => n.id === id);
    const next = core.move(notes, index, dir);
    return next ? { next } : {};
  });
}

$('add').addEventListener('click', startAdd);

bridge.ready.then(() => {
  state.chat = bridge.chatId;
  bridge.onChat((chatId) => {
    state.chat = chatId;
    load(true);
  });
  load(true);
});
