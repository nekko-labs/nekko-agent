// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SkillRankingShelf } from './SkillRankingShelf.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

const entry = { repo: 'o/a', url: 'https://github.com/o/a', description: 'Does A', stars: 1200, gained: 40, license: 'MIT' };
const ranking = { schema: 1, generatedAt: '2026-12-16T06:00:00Z', rankings: { week: [entry], month: [], year: [] } };

async function mount(node: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  return host;
}

describe('SkillRankingShelf', () => {
  it('asks the daemon once when the Marketplace opens, and shows the week shelf', async () => {
    const skillRanking = vi.fn(async () => ({ ranking, fetchedAt: Date.now(), stale: false }));
    window.nekko = { skillRanking, openPath: vi.fn(async () => {}) } as never;
    const host = await mount(<SkillRankingShelf onOpen={() => {}} enabled period="week" />);
    expect(skillRanking).toHaveBeenCalledTimes(1);
    expect(host.querySelector('article[aria-label="o/a"]')).toBeTruthy();
    expect(host.textContent).toContain('★ 1.2K+40 this week');
    expect(host.textContent).not.toContain('Showing the copy');
  });

  it('makes no call and shows no shelf while the switch is off', async () => {
    const skillRanking = vi.fn(async () => ({ ranking, fetchedAt: null, stale: false }));
    window.nekko = { skillRanking } as never;
    const host = await mount(<SkillRankingShelf onOpen={() => {}} enabled={false} period="week" />);
    expect(skillRanking).not.toHaveBeenCalled();
    expect(host.textContent).toBe('');
  });

  it('says it is showing an old copy, and never an error page, when the download failed', async () => {
    const stale = { ranking, fetchedAt: Date.UTC(2026, 11, 10), stale: true, reason: 'unreachable' };
    window.nekko = { skillRanking: vi.fn(async () => stale) } as never;
    const host = await mount(<SkillRankingShelf onOpen={() => {}} enabled period="week" />);
    expect(host.textContent).toContain('Showing the copy from');
    expect(host.textContent).toContain('could not be refreshed');
    expect(host.querySelector('article[aria-label="o/a"]')).toBeTruthy();
  });

  it('shows one plain line when there is no copy at all', async () => {
    window.nekko = { skillRanking: vi.fn(async () => ({ ranking: null, fetchedAt: null, stale: true, reason: 'bad-hash' })) } as never;
    const host = await mount(<SkillRankingShelf onOpen={() => {}} enabled period="week" />);
    expect(host.textContent).toContain('Trending is not available yet.');
    expect(host.querySelectorAll('article').length).toBe(0);
  });

  it('refuses a copy that is not schema 1 with the three periods, and shows no entries', async () => {
    const bad = { ranking: { schema: 2, rankings: { week: [entry], month: [], year: [] } }, fetchedAt: 1, stale: false };
    window.nekko = { skillRanking: vi.fn(async () => bad) } as never;
    const host = await mount(<SkillRankingShelf onOpen={() => {}} enabled period="week" />);
    expect(host.textContent).toContain('Trending is not available yet.');
    expect(host.querySelectorAll('article').length).toBe(0);
  });

  it('opens a repository from anywhere on its card, and GitHub only from its own button', async () => {
    const openPath = vi.fn(async () => {});
    const onOpen = vi.fn();
    window.nekko = { skillRanking: vi.fn(async () => ({ ranking, fetchedAt: 1, stale: false })), openPath } as never;
    const host = await mount(<SkillRankingShelf enabled period="week" onOpen={onOpen} />);
    act(() => host.querySelector<HTMLElement>('article button')!.click());
    expect(onOpen.mock.calls).toEqual([['o/a']]);
    expect(openPath).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLElement>('[aria-label="Open o/a on GitHub"]')!.click());
    expect(openPath).toHaveBeenCalledWith('https://github.com/o/a');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('says how many days the gain covers while the history is shorter than the period', async () => {
    const short = { ...ranking, rankings: { week: [], month: [{ ...entry, windowDays: 6 }], year: [] } };
    window.nekko = { skillRanking: vi.fn(async () => ({ ranking: short, fetchedAt: 1, stale: false })) } as never;
    const host = await mount(<SkillRankingShelf enabled period="month" onOpen={() => {}} />);
    expect(host.textContent).toContain('+40 in 6 days');
  });
});
