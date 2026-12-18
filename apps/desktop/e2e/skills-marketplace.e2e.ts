// Journey: the Skills page's Marketplace after the Vaizer shelf was removed
// (#5146). Shelves, the Refresh control, and an install from outside the catalog
// that still shows in Installed. Captures light and dark for the PR.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, scenarioTest } from './harness';
import { shots } from './paths';

const test = scenarioTest('skills-marketplace', { width: 1200, height: 860 });

test('the Marketplace has no Vaizer shelf and keeps installed skills', async ({ scenario }) => {
  const { page, app } = scenario;
  const out = join(shots, '..', 'skills-vaizer-shelf');
  mkdirSync(out, { recursive: true });

  // The first-visit guide covers the page; close it, as a user would.
  await page.getByRole('button', { name: 'Close Skills guide' }).click();
  // The grid of cards, with the GitHub link button in the header, and the installed skill's card.
  await expect(page.getByRole('button', { name: 'Install from GitHub link' })).toBeVisible();
  // The rules line and its link to the full rules (decision 0188).
  await expect(page.getByText('Skills are written by their authors.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rules and removals' })).toBeVisible();
  await expect(page.getByText('nyaa').first()).toBeVisible();
  // The shelf heading, its Refresh and its Browse link are gone.
  await expect(page.locator('p', { hasText: /^Vaizer$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Refresh/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Browse/ })).toHaveCount(0);

  // The default shelf shows its skills from the daily index on open: no Load button on it.
  const card = page.getByRole('article', { name: 'brainstorm' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('button', { name: '⤓ Load' })).toHaveCount(0);

  // The header, before the shelves are scrolled into view: the rules line (decision 0188).
  const topPng = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
  writeFileSync(join(out, 'skills-marketplace-top.png'), Buffer.from(topPng, 'base64'));

  // Bring the shelves into view: the Installed list and the shelves below it.
  await page.getByText('Nekko Labs', { exact: true }).first().scrollIntoViewIfNeeded();
  await expect(page.getByText('Popular online', { exact: true })).toHaveCount(0);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
    writeFileSync(join(out, `skills-marketplace-${theme}.png`), Buffer.from(png, 'base64'));
  }
  // The default shelf's card, with its skills and no Load.
  await card.scrollIntoViewIfNeeded();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
    writeFileSync(join(out, `shelves-after-${theme}.png`), Buffer.from(png, 'base64'));
  }
  expect(await scenario.tookFocus(), 'the e2e window must never take focus').toBe(false);
});
