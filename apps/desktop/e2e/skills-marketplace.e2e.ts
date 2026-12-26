// Journey: browse the Marketplace grid, then preview and install a skill from
// a GitHub link without losing a previously installed skill.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, scenarioTest } from './harness';
import { shots } from './paths';

const test = scenarioTest('skills-marketplace', { width: 1200, height: 860 });

test('the Marketplace previews and installs from a link and keeps installed skills', async ({ scenario }) => {
  const { page, app } = scenario;
  const out = join(shots, '..', 'skills-vaizer-shelf');
  mkdirSync(out, { recursive: true });

  // The first-visit guide covers the page; close it, as a user would.
  await page.getByRole('button', { name: 'Close Skills guide' }).click();
  // The rules line and its link to the full rules (decision 0188).
  await expect(page.getByText('Skills are written by their authors.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rules and removals' })).toBeVisible();
  const installedCard = page.getByRole('article', { name: 'nyaa', exact: true });
  await expect(installedCard.getByText('✓ installed', { exact: true })).toBeVisible();
  // The old shelf heading, Refresh and Browse are not on the grid.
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

  // Bring the saved install card into view.
  await installedCard.scrollIntoViewIfNeeded();
  await expect(page.getByText('Popular online', { exact: true })).toHaveCount(0);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
    writeFileSync(join(out, `skills-marketplace-${theme}.png`), Buffer.from(png, 'base64'));
  }
  // The indexed skill card, with no Load.
  await card.scrollIntoViewIfNeeded();
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG().toString('base64'));
    writeFileSync(join(out, `shelves-after-${theme}.png`), Buffer.from(png, 'base64'));
  }
  await test.step('Preview and explicitly install a skill from a GitHub link', async () => {
    const search = page.getByRole('radiogroup', { name: 'Search in' });
    await search.getByRole('radio', { name: 'Link', exact: true }).click();
    const link = page.getByRole('textbox', { name: 'Paste a GitHub link or owner/repo' });
    const preview = page.getByRole('button', { name: 'Preview', exact: true });
    await expect(preview).toBeDisabled();
    await link.fill('https://github.com/example/marketplace-fixture/tree/main/skills/release-notes');
    await preview.click();
    // One skill behind the link: its page opens in place of the list.
    await expect(page.getByRole('heading', { name: '/release-notes', exact: true })).toBeVisible();

    const useInChat = page.getByRole('button', { name: 'Use in chat' });
    await expect(useInChat).toHaveCount(0);
    await page.getByRole('button', { name: 'Read SKILL.md from GitHub' }).click();
    await expect(page.getByText('Summarize the changelog in three bullets.', { exact: true })).toBeVisible();
    const installSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Install', exact: true }) });
    // The target's name and hint share the same row.
    const nekkoTarget = installSection.getByText('Nekko Agent', { exact: true }).first().locator('..');
    await nekkoTarget.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(useInChat).toBeVisible();

    await page.getByRole('button', { name: '‹ Marketplace', exact: true }).click();
    await link.clear();
    await search.getByRole('radio', { name: 'GitHub', exact: true }).click();
    const linkedCard = page.getByRole('article', { name: 'release-notes', exact: true });
    await expect(linkedCard.getByText('✓ installed', { exact: true })).toBeVisible();
    await expect(linkedCard.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();

    await search.getByRole('radio', { name: 'Nekko Labs', exact: true }).click();
    await expect(installedCard.getByText('✓ installed', { exact: true })).toBeVisible();
  });
  expect(await scenario.tookFocus(), 'the e2e window must never take focus').toBe(false);
});
