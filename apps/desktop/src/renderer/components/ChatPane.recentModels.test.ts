// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '@nekko-agent/shared';

class Observer { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', Observer);
vi.stubGlobal('IntersectionObserver', Observer);
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
const { recentModelKeys } = await import('./ChatPane.js');

const chat = (id: string, updatedAt: number, providerId?: string, modelId?: string) =>
  ({ id, title: id, createdAt: 1, updatedAt, providerId, modelId }) as SessionSummary;

describe('recentModelKeys', () => {
  it('lists each model once, by its newest chat, newest first', () => {
    expect(recentModelKeys([
      chat('a', 10, 'p', 'old'),
      chat('b', 50, 'p', 'new'),
      chat('c', 30, 'q', 'mid'),
      chat('d', 60, 'p', 'old'),
      chat('e', 99),
      chat('f', 98, 'p'),
    ])).toEqual(['p::old', 'p::new', 'q::mid']);
  });
});
