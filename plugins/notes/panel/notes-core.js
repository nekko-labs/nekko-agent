// Notes' data and limits, apart from the page so they can be tested on their own.
// A chat's notes are kept in pages of ten under the keys notes-1, notes-2, ... in
// the chat store (at most 20 keys for 200 notes). Each page is a JSON array of
// { id, title, body }. Loaded with a plain script; it sets window.NotesCore.
(function (root) {
  'use strict';

  var LIMITS = { notes: 200, title: 200, body: 4000, perPage: 10, pageBytes: 60000 };
  var KEY = /^notes-([1-9][0-9]*)$/;

  function chars(text) {
    return Array.from(text).length;
  }

  // The first problem with a note being saved, or '' when it is fine.
  function problem(note) {
    var title = String(note.title || '').trim();
    if (!title) return 'Give the note a title.';
    if (chars(title) > LIMITS.title) {
      return 'The title is ' + chars(title) + ' characters. The limit is ' + LIMITS.title + '.';
    }
    var body = String(note.body || '');
    if (chars(body) > LIMITS.body) {
      return 'The text is ' + chars(body) + ' characters. The limit is ' + LIMITS.body.toLocaleString('en-US') + '.';
    }
    return '';
  }

  function paginate(notes) {
    var pages = [];
    for (var i = 0; i < notes.length; i += LIMITS.perPage) pages.push(notes.slice(i, i + LIMITS.perPage));
    return pages;
  }

  function json(page) {
    return JSON.stringify(page);
  }

  // A page must stay under the store's 64 KB value limit, so long text in other
  // scripts (three bytes a character) can fill a page sooner than ten notes.
  function fits(notes, encoder) {
    var pages = paginate(notes);
    for (var i = 0; i < pages.length; i++) {
      if (encoder.encode(json(pages[i])).length > LIMITS.pageBytes) {
        return 'This note makes its page too large to save. Shorten it.';
      }
    }
    return '';
  }

  // Reads the chat's stored pages: entries is [{ key, value }] in any order.
  // Returns the notes in order, and the stored JSON per page (index n is notes-(n+1)).
  function parse(entries) {
    var pages = [];
    for (var i = 0; i < entries.length; i++) {
      var m = KEY.exec(entries[i].key);
      if (!m) continue;
      pages[Number(m[1]) - 1] = json(Array.isArray(entries[i].value) ? entries[i].value : []);
    }
    var notes = [];
    for (var p = 0; p < pages.length; p++) {
      var list = pages[p] ? JSON.parse(pages[p]) : [];
      for (var j = 0; j < list.length; j++) {
        var n = list[j];
        if (n && typeof n.id === 'string' && typeof n.title === 'string' && typeof n.body === 'string') notes.push(n);
      }
    }
    return { notes: notes, stored: pages.map(function (page) { return page === undefined ? null : page; }) };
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
      var want = i < pages.length ? json(pages[i]) : null;
      next.push(want);
      if (want === (stored[i] === undefined ? null : stored[i])) continue;
      if (want === null) deletes.push('notes-' + (i + 1));
      else writes.push({ key: 'notes-' + (i + 1), value: pages[i] });
    }
    return { writes: writes, deletes: deletes, next: next.filter(function (p) { return p !== null; }) };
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
    chars: chars,
    problem: problem,
    fits: fits,
    paginate: paginate,
    parse: parse,
    plan: plan,
    move: move,
  };
})(typeof window !== 'undefined' ? window : globalThis);
