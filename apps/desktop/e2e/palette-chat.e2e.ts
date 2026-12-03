import { expect, scenarioTest } from './harness';

const test = scenarioTest('command-center');

test('global search opens the selected transcript on the Agents wall', async ({ scenario, shot }) => {
  const { page } = scenario;
  await expect(page.locator('[data-grid-cell="chat:existing"]')).toBeVisible();
  await page.evaluate(`(async () => {
    const i = window.integration;
    const existing = i.records()[0];
    const message = (id, role, content) => ({ id, role, content, createdAt: Date.now() });
    i.records().push(
      { ...existing, id: 'search-active', title: 'Orchard planning', messages: [
        message('prompt', 'user', 'Plan the orchard'),
        message('middle', 'assistant', 'Label the saplings with zirconium tags.'),
        message('last', 'assistant', 'The plan is ready.'),
      ] },
      { ...existing, id: 'search-archived', title: 'Meadow planning', archivedAt: Date.now(), messages: [
        message('archived', 'user', 'Record the meadow seed mix.'),
      ] },
    );
    await i.state().refreshSessions();
  })()`);

  const search = async (text: string, filter: string) => {
    await page.evaluate('window.integration.state().setPaletteOpen(true)');
    const input = page.getByRole('combobox', { name: 'Search everything' });
    await input.fill(text);
    await page.locator(`[data-palette-filter="${filter}"]`).click();
    return input;
  };
  const target = page.locator('[data-grid-cell="chat:search-active"]');

  await test.step('clicking a chat result shows the transcript, not the previous chat', async () => {
    const input = await search('orchard', 'chat');
    await page.locator('[data-palette-id="chat:search-active"]').click();
    await expect(input).toBeHidden();
    await shot('after-clicking-orchard-result');
    await expect(target).toHaveAttribute('data-wall-hero', 'true');
    await expect(target.getByText('Plan the orchard', { exact: true })).toBeVisible();
  });

  await test.step('clicking an archived result opens its read-only reader', async () => {
    await search('meadow', 'chat');
    await page.locator('[data-palette-id="chat:search-archived"]').click();
    await expect(page.getByRole('button', { name: 'Back to active agents' })).toBeVisible();
    await expect(page.getByText('Record the meadow seed mix.', { exact: true })).toBeVisible();
    await expect(page.locator('[data-wall-composer]')).toHaveCount(0);
  });

  await test.step('Enter on a message result returns to the chat with Find seeded', async () => {
    const input = await search('zirconium', 'message');
    await expect(page.locator('[data-palette-id="message:search-active"]')).toBeVisible();
    await input.press('Enter');
    await expect(target).toHaveAttribute('data-wall-hero', 'true');
    await expect(target.getByRole('textbox', { name: 'Find in chat' })).toHaveValue('zirconium');
  });
});
