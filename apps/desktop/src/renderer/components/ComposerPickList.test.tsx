// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PickList } from './ComposerPickList.js';
import { togglePromptText } from '../composerSkills.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: Root | null = null;
const mount = (node: React.ReactElement) => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
};
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = null; root = null; });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-pick-row="${id}"]`)!;

/** A + menu section the way the composer holds it: the picks live outside, and the menu is open until Done. */
function Menu({ onDone }: { onDone: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState(true);
  if (!open) return <p data-closed>closed</p>;
  return (
    <PickList
      rows={['plan', 'review', 'tidy'].map((id) => ({ id, label: <span>/{id}</span>, checked: picked.includes(id) }))}
      onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
      onDone={() => { setOpen(false); onDone(); }}
    />
  );
}

describe('the + menu pick list', () => {
  it('toggles a row with a click and stays open, so several can be picked in one go', () => {
    const done = vi.fn();
    mount(<Menu onDone={done} />);
    act(() => { row('plan').click(); });
    act(() => { row('tidy').click(); });
    expect(row('plan').getAttribute('aria-checked')).toBe('true');
    expect(row('tidy').getAttribute('aria-checked')).toBe('true');
    expect(row('review').getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-closed]')).toBeNull();
    expect(done).not.toHaveBeenCalled();
  });

  it('unpicks a picked row with another click', () => {
    mount(<Menu onDone={() => {}} />);
    act(() => { row('plan').click(); });
    act(() => { row('plan').click(); });
    expect(row('plan').getAttribute('aria-checked')).toBe('false');
  });

  it('closes on Done, and only then', () => {
    const done = vi.fn();
    mount(<Menu onDone={done} />);
    act(() => { row('plan').click(); });
    act(() => { document.querySelector<HTMLElement>('[data-pick-done]')!.click(); });
    expect(done).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-closed]')).not.toBeNull();
  });

  it('shows each row as a checkbox a keyboard can reach', () => {
    mount(<Menu onDone={() => {}} />);
    const r = row('plan');
    expect(r.tagName).toBe('BUTTON');
    expect(r.getAttribute('role')).toBe('menuitemcheckbox');
  });
});

describe('saved prompts picked in the menu', () => {
  it('go into the box once each, in pick order, and come out when unpicked', () => {
    let draft = 'Review this';
    for (const body of ['Be brief.', 'Cite sources.']) draft = togglePromptText(draft, body);
    expect(draft).toBe('Review this\nBe brief.\nCite sources.');
    draft = togglePromptText(draft, 'Be brief.');
    expect(draft).toBe('Review this\nCite sources.');
    expect(togglePromptText(togglePromptText(draft, 'Cite sources.'), 'Cite sources.')).toBe(draft);
  });
});
