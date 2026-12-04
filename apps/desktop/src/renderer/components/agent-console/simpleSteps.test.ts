import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityGroup, closesWhenSettled } from './ActivityGroup.js';
import type { Activity } from './transcript.js';

const mode = vi.hoisted(() => ({ thinking: false, folded: false }));
vi.mock('../../simpleMode.js', () => ({ useShown: () => mode.thinking, useStepsFolded: () => mode.folded }));
const tool: Activity = { kind: 'tool', call: { id: 'c', name: 'read_file', input: { path: 'README.md' } }, result: { toolCallId: 'c', output: 'Contents' } };
const thought: Activity = { kind: 'reasoning', text: 'Check the documentation first.', duration: null };
const render = (items: Activity[]) => renderToStaticMarkup(createElement(ActivityGroup, { items }));

beforeEach(() => { mode.thinking = false; mode.folded = false; });
describe('Simple activity disclosure', () => {
  it('uses the purpose summary and caret instead of a generic step count', () => {
    const html = render([thought, tool]);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('▸');
    expect(html).toContain('Read guidance');
    expect(html).not.toContain('Show steps');
    expect(html).not.toContain('Took 1 step');
    expect(html).not.toContain('Check the documentation first.');
  });
  it('omits reasoning-only groups entirely', () => {
    expect(render([thought])).toBe('');
  });
  it('retains reasoning in Expert', () => {
    mode.thinking = true;
    expect(render([thought, tool])).toContain('Check the documentation first.');
  });
  it('keeps a folded chat closed and its reasoning out of sight, even while the reply runs', () => {
    mode.thinking = true; mode.folded = true;
    const html = renderToStaticMarkup(createElement(ActivityGroup, { items: [thought, tool], streaming: true, turnRunning: true }));
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Check the documentation first.');
  });
});

describe('a command row that opened by itself', () => {
  it('closes when its command ends', () => expect(closesWhenSettled(true, false, false)).toBe(true));
  it('stays open when the user opened or closed it themselves', () => expect(closesWhenSettled(true, false, true)).toBe(false));
  it('does nothing while the command runs or for a row that was never live', () => {
    expect(closesWhenSettled(true, true, false)).toBe(false);
    expect(closesWhenSettled(false, false, false)).toBe(false);
  });
});
