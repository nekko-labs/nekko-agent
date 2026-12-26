import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LANGUAGES } from './languages.js';
import { setShellLanguage, tx } from './shellTexts.js';
import { decideNotification } from './notificationPolicy.js';
import { billingNotificationFor } from './billingNotifications.js';

const here = import.meta.dirname;
const others = LANGUAGES.map((l) => l.code).filter((c) => c !== 'en');
const textsOf = (lang: string) => JSON.parse(readFileSync(join(here, 'shellLocales', `${lang}.json`), 'utf8')) as Record<string, string>;
const blanks = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();

/** Every text passed to `tx` or marked with `msg` outside the page. */
const used = new Set<string>();
for (const dir of ['.', 'main']) {
  for (const file of readdirSync(join(here, dir))) {
    if (!file.endsWith('.ts') || file.includes('.test.') || file === 'shellTexts.ts') continue;
    const source = readFileSync(join(here, dir, file), 'utf8');
    for (const m of source.matchAll(/\b(?:tx|msg)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g)) used.add((m[1] ?? m[2]).replace(/\\(['"\\])/g, '$1'));
  }
}

afterEach(() => setShellLanguage('en'));

describe('the words of the tray, the menus and notifications (#3464)', () => {
  it.each(others)('%s has every text, with the same blanks, and no others', (lang) => {
    const texts = textsOf(lang);
    expect(used.size).toBeGreaterThan(40);
    expect(Object.keys(texts).sort()).toEqual([...used].sort());
    expect(Object.entries(texts).filter(([en, t]) => !t.trim() || blanks(en) !== blanks(t)).map(([en]) => en)).toEqual([]);
  });

  it('says a notice in the language in use, and leaves what people and models wrote alone', async () => {
    const event = { type: 'limit_reset', sessionId: 's1', continuing: true } as const;
    const ctx = { enabled: true, windowHidden: true, visibleSessionId: null, titleOf: () => 'Fix {chat} login' };
    expect(decideNotification(event, ctx)?.title).toBe('Usage limit reset');
    await setShellLanguage('de');
    const de = textsOf('de');
    expect(decideNotification(event, ctx)).toMatchObject({ title: de['Usage limit reset'], body: de['{chat}: continuing where it stopped.'].replace('{chat}', 'Fix {chat} login') });
    expect(billingNotificationFor('trial-ending')?.title).toBe(de['Your trial ends tomorrow']);
  });

  it('keeps the last language asked for when two changes overlap', async () => {
    await Promise.all([setShellLanguage('de'), setShellLanguage('ja')]);
    expect(tx('Approval needed')).toBe(textsOf('ja')['Approval needed']);
  });
});
