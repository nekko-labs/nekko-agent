// Journey: the Marketplace's default shelf before the daily skills index, as a
// fresh install showed it: the shelf waits for Load. The "before" capture for the
// shelves change; the same journey with the index is in skills-marketplace.e2e.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, scenarioTest } from './harness';
import { shots } from './paths';

const test = scenarioTest('skills-marketplace-load', { width: 1200, height: 860 });

test('before the index, a default shelf waits for Load', async ({ scenario }) => {
  const { page, app } = scenario;
  const out = join(shots, '..', 'skills-shelves');
  mkdirSync(out, { recursive: true });

  await page.getByRole('button', { name: 'Close Skills guide' }).click();
  await expect(page.getByRole('button', { name: '⤓ Load' })).toHaveCount(1);
  await expect(page.getByText('brainstorm', { exact: true })).toHaveCount(0);

  await page.getByText('Superpowers', { exact: true }).first().scrollIntoViewIfNeeded();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
    writeFileSync(join(out, `shelves-before-${theme}.png`), Buffer.from(png, 'base64'));
  }
  expect(await scenario.tookFocus(), 'the e2e window must never take focus').toBe(false);
});
