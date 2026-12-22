// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useStore } from '../store';
import { LibraryTab } from './SkillsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** Opens the first skill with its card and the drawer at these places in the window; the scrolls it asked for. */
async function open(cardBottom: number, drawerTop: number) {
  useStore.setState({ installedSkillDefs: [] } as never);
  // jsdom has no SVG animation clock; the workflow drawing pauses its own.
  Object.assign(SVGElement.prototype, { pauseAnimations() {}, unpauseAnimations() {}, setCurrentTime() {} });
  const scrolls: unknown[] = [];
  Element.prototype.scrollIntoView = (o) => { scrolls.push((o as ScrollIntoViewOptions).block); };
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { f(0); return 0; });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: this.hasAttribute('data-skill-drawer') ? drawerTop : 0, bottom: cardBottom } as DOMRect;
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<LibraryTab />); });
  await act(async () => { host.querySelector<HTMLElement>('[data-skill-card]')!.click(); });
  return { scrolls, drawer: host.querySelector('[data-skill-drawer]')! };
}

describe("a skill's details on Plugins › Installed (#5557)", () => {
  it('stay at the bottom of the window, however long the page is', async () => {
    const { drawer } = await open(100, 300);
    expect(drawer.className.split(' ')).toEqual(expect.arrayContaining(['sticky', 'bottom-0', 'max-h-[58vh]']));
  });

  it('move the chosen card up only when they would cover it', async () => {
    expect((await open(100, 300)).scrolls).toEqual(['nearest']);
    act(() => root?.unmount());
    expect((await open(400, 300)).scrolls).toEqual(['nearest', 'start']);
  });
});
