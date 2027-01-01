// Notes' data and limits, apart from the page so they can be tested on their own.
// A chat's notes are kept in byte-sized pages under the keys notes-1, notes-2, ... in
// the chat store. Each page is a JSON array of { id, title, body }, and a page closes
// when the next note would take it over 48 KB of JSON. Loaded with a plain script;
// it sets window.NotesCore.
(function (root) {
  'use strict';

  var LIMITS = {
    notes: 200,
    title: 200, // characters
    titleBytes: 800, // UTF-8 bytes
    body: 4000, // characters
    bodyBytes: 8192, // UTF-8 bytes (8 KB)
    pageBytes: 49152, // JSON bytes of one page (48 KB)
    valueBytes: 65536, // the chat store's limit for one value (64 KB)
    chatBytes: 1048576, // the chat store's limit for one chat's file (1 MB)
    keys: 100, // the chat store's limit for keys in one chat
    // The most one note can take as JSON: 6 bytes for each escaped control character,
    // over the most characters a title and a text may have, plus its id and keys.
    worstNoteBytes: 6 * (4000 + 200) + 256,
  };
  var KEY = /^notes-([1-9][0-9]*)$/;
  var SPACE_FULL = 'Space for this chat is full.';
  var encoder = new TextEncoder();

  function chars(text) {
    return Array.from(text).length;
  }

  function bytes(text) {
    return encoder.encode(text).length;
  }

  function fmt(n) {
    return n.toLocaleString('en-US');
  }

  // The first problem with a note being saved, or '' when it is fine. Both the
  // character and the byte limit apply; whichever is reached first refuses.
  function problem(note) {
    var title = String(note.title || '').trim();
    if (!title) return 'Give the note a title.';
    if (chars(title) > LIMITS.title) {
      return 'The title is ' + chars(title) + ' characters. The limit is ' + LIMITS.title + '.';
    }
    if (bytes(title) > LIMITS.titleBytes) {
      return 'The title is ' + fmt(bytes(title)) + ' bytes in UTF-8. The limit is ' + fmt(LIMITS.titleBytes) + ' bytes.';
    }
    var body = String(note.body || '');
    if (chars(body) > LIMITS.body) {
      return 'The text is ' + fmt(chars(body)) + ' characters. The limit is ' + fmt(LIMITS.body) + '.';
    }
    if (bytes(body) > LIMITS.bodyBytes) {
      return 'The text is ' + fmt(bytes(body)) + ' bytes in UTF-8. The limit is ' + fmt(LIMITS.bodyBytes) + ' bytes.';
    }
    return '';
  }

  // Notes packed in order: a page closes when the next note would take its JSON
  // over LIMITS.pageBytes. The JSON array is '[' + items.join(',') + ']', so the
  // size is counted as it grows.
  function paginate(notes) {
    var pages = [];
    var page = [];
    var size = 2; // "[]"
    for (var i = 0; i < notes.length; i++) {
      var item = bytes(JSON.stringify(notes[i]));
      if (page.length && size + 1 + item > LIMITS.pageBytes) {
        pages.push(page);
        page = [];
        size = 2;
      }
      size += (page.length ? 1 : 0) + item;
      page.push(notes[i]);
    }
    if (page.length) pages.push(page);
    return pages;
  }

  // Reads the chat's stored pages: entries is [{ key, value }] in any order.
  // Returns the notes in order, and the stored JSON per page (index n is notes-(n+1)).
  function parse(entries) {
    var pages = [];
    for (var i = 0; i < entries.length; i++) {
      var m = KEY.exec(entries[i].key);
      if (!m) continue;
      pages[Number(m[1]) - 1] = JSON.stringify(Array.isArray(entries[i].value) ? entries[i].value : []);
    }
    var notes = [];
    for (var p = 0; p < pages.length; p++) {
      var list = pages[p] ? JSON.parse(pages[p]) : [];
      for (var j = 0; j < list.length; j++) {
        var n = list[j];
        if (n && typeof n.id === 'string' && typeof n.title === 'string' && typeof n.body === 'string') notes.push(n);
      }
    }
    return { notes: notes, stored: pages };
  }

  // What saving `notes` must write, given what is stored now (`stored`, as from parse).
  // Writes come first, in page order, then the deletes of pages no longer used.
  function plan(notes, stored) {
    var pages = paginate(notes);
    var writes = [];
    var deletes = [];
    var next = [];
    var count = Math.max(pages.length, stored.length);
    for (var i = 0; i < count; i++) {
      var want = i < pages.length ? JSON.stringify(pages[i]) : null;
      next.push(want);
      if (want === (stored[i] === undefined ? null : stored[i])) continue;
      if (want === null) deletes.push('notes-' + (i + 1));
      else writes.push({ key: 'notes-' + (i + 1), value: pages[i] });
    }
    return { writes: writes, deletes: deletes, next: next.filter(function (p) { return p !== null; }) };
  }

  // The bytes of the chat's file for these stored pages (index n is notes-(n+1), null when absent).
  function chatBytes(stored) {
    var parts = [];
    for (var i = 0; i < stored.length; i++) {
      if (stored[i] !== undefined && stored[i] !== null) parts.push(JSON.stringify('notes-' + (i + 1)) + ':' + stored[i]);
    }
    return bytes('{' + parts.join(',') + '}');
  }

  // Whether a note of the largest allowed size would still fit in the chat's space.
  // The panel stops offering Add when it would not.
  function nextNoteFits(stored) {
    return chatBytes(stored) + LIMITS.worstNoteBytes <= LIMITS.chatBytes;
  }

  // Whether saving `notes` (over what is stored) would be refused by the chat store:
  // '' when it fits, SPACE_FULL when the chat's space or key count runs out, or the
  // message for a page over the value limit. Writes are replayed in order, as the
  // store sees them, so a write that goes over the chat's space is caught.
  function check(notes, stored) {
    var pages = paginate(notes);
    if (pages.length > LIMITS.keys) return SPACE_FULL;
    var pl = plan(notes, stored);
    var current = [];
    for (var i = 0; i < stored.length; i++) current[i] = stored[i] === undefined ? null : stored[i];
    for (var w = 0; w < pl.writes.length; w++) {
      var text = JSON.stringify(pl.writes[w].value);
      if (bytes(text) > LIMITS.valueBytes) return 'This note makes its page too large to save. Shorten it.';
      current[Number(KEY.exec(pl.writes[w].key)[1]) - 1] = text;
      if (chatBytes(current) > LIMITS.chatBytes) return SPACE_FULL;
    }
    return '';
  }

  // The notes with the one at `index` moved up (dir -1) or down (dir 1), or null
  // when it can't move that way.
  function move(notes, index, dir) {
    var to = index + dir;
    if (index < 0 || index >= notes.length || to < 0 || to >= notes.length) return null;
    var copy = notes.slice();
    var moved = copy[index];
    copy[index] = copy[to];
    copy[to] = moved;
    return copy;
  }

  root.NotesCore = {
    LIMITS: LIMITS,
    SPACE_FULL: SPACE_FULL,
    chars: chars,
    bytes: bytes,
    problem: problem,
    paginate: paginate,
    parse: parse,
    plan: plan,
    chatBytes: chatBytes,
    nextNoteFits: nextNoteFits,
    check: check,
    move: move,
  };
})(typeof window !== 'undefined' ? window : globalThis);
