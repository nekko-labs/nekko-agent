// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { readSaved, useFleet } from '../../fleet.js';
import { FIRST_VISITS, setAllSeen } from './firstVisits.js';

const visit = (id: string) => FIRST_VISITS.find((v) => v.id === id)!;

beforeEach(() => {
  localStorage.clear();
  useFleet.setState({ profile: null });
  useStore.setState({ settings: { voice: { enabled: true } } as unknown as AppSettings });
  const nekko = { updateSettings: async (patch: Partial<AppSettings>) => ({ ...useStore.getState().settings, ...patch }) };
  Object.assign(window, { nekko });
});

describe('First visits', () => {
  it('starts unseen, and each one is remembered and forgotten on its own', async () => {
    for (const v of FIRST_VISITS) {
      expect(v.seen(), v.id).toBe(false);
      await v.setSeen(true);
      expect(FIRST_VISITS.filter((x) => x.seen()).map((x) => x.id)).toEqual([v.id]);
      await v.setSeen(false);
      expect(v.seen(), v.id).toBe(false);
    }
  });

  it('resets them all and puts them back, keeping the settings around them', async () => {
    await setAllSeen(FIRST_VISITS, true);
    expect(FIRST_VISITS.every((v) => v.seen())).toBe(true);
    await setAllSeen(FIRST_VISITS, false);
    expect(FIRST_VISITS.some((v) => v.seen())).toBe(false);
    expect(useStore.getState().settings?.voice?.enabled).toBe(true);
  });

  it('keeps Fleet reset after a restart, with its computers still set up', async () => {
    const host = { model: 'm', tier: 'Quick', dedicated: false };
    localStorage.setItem('fleet:default', JSON.stringify({ hosts: { a: host } }));
    expect(visit('fleet').seen()).toBe(true);
    await visit('fleet').setSeen(false);
    expect(readSaved('default')).toMatchObject({ setupSeen: false, hosts: { a: host } });
  });

  it('lists every page that has a guide', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const guided = fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
      .flatMap((f) => [...fs.readFileSync(path.join(root, 'views', f), 'utf8').matchAll(/usePageIntro\('([^']+)'\)/g)].map((m) => m[1]));
    expect(guided.length).toBeGreaterThan(0);
    expect(FIRST_VISITS.map((v) => v.id)).toEqual(expect.arrayContaining([...guided, 'library']));
  });
});
