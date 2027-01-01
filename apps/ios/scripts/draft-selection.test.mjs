// Wiring checks only; CompactChatPathTests exercises the native path values.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const view = name => readFileSync(new URL('../App/Views/' + name + '.swift', import.meta.url), 'utf8');

test('Draft-group rows open their session; New opens the separate composer', () => {
  const chats = view('ChatsView');
  assert.match(chats, /if let draft \{\s+Button\(action: newChat\)/);
  assert.ok(chats.split('private func chatRow(')[1].split('ChatRow(summary:')[0].includes('NavigationLink(value: Route.chat(s.id))'));
  assert.ok(chats.split('private func newChat()')[1].split('private func rename')[0].includes('open(.newChat)'));
});

test('narrowing uses the compact pane path rather than only a session ID', () => {
  const fold = view('RootView').split('if old == .regular && new == .compact {')[1].split('} else if')[0];
  assert.ok(fold.includes('path = panes.compactPath'), fold);
});
