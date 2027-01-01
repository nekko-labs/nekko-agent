import { expect, it } from 'vitest';
import { parseSystemPermissionAsk } from './system-permission.js';

it('reads what a prompt is about and ignores a shape it does not know', () => {
  expect(parseSystemPermissionAsk({ kind: 'control_app', phase: 'ask', app: 'Pages', reason: 'To export.' })).toEqual({ kind: 'control_app', phase: 'ask', app: 'Pages', reason: 'To export.' });
  expect(parseSystemPermissionAsk({ kind: 'control_app', phase: 'macos', app: 'Pages' })).toEqual({ kind: 'control_app', phase: 'macos', app: 'Pages' });
  for (const raw of [undefined, 'x', {}, { kind: 'camera', phase: 'ask', app: 'Pages' }, { kind: 'control_app', phase: 'later', app: 'Pages' }, { kind: 'control_app', phase: 'ask', app: '' }]) {
    expect(parseSystemPermissionAsk(raw)).toBeUndefined();
  }
});
