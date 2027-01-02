// Journey: the Configurations panel. One column of the usual settings, panels to
// its right that can be kept open, and the same panels one at a time when narrow.
import { expect, scenarioTest } from './harness';

const test = scenarioTest('config-panel', { width: 1440, height: 900 });

test('configurations panel', async ({ scenario, shot }) => {
  const { page } = scenario;
  const theme = (t: string) => page.evaluate((v) => { document.documentElement.dataset.theme = v; }, t);
  const dark = async (name: string) => { await theme('dark'); await shot(name); await theme('light'); };
  const session = () => page.evaluate(() => (window as any).integration.session());
  const calls = (name: string) => page.evaluate((n) => (window as any).integration.calls.filter((c: unknown[]) => c[0] === n), name);
  const panel = page.locator('[data-mode-panel]');
  const button = page.locator('button[aria-haspopup="dialog"]').first();
  const row = (id: string) => panel.locator(`[data-cfg-row="${id}"]`);
  const pane = (id: string) => panel.locator(`[data-cfg-pane="${id}"]`);
  const places = () => panel.locator('[data-run-on-choice]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.runOnChoice));
  const width = () => panel.evaluate((e) => Math.round(e.getBoundingClientRect().width));

  await theme('light');
  // It opens in its place: nothing slides across the window while it folds out.
  const lefts = await page.evaluate(async () => {
    const b = document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!;
    b.click();
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) { await new Promise(requestAnimationFrame); const p = document.querySelector('[data-mode-panel]'); if (p) seen.push(Math.round(parseFloat(getComputedStyle(p).left) - b.getBoundingClientRect().left)); }
    return [...new Set(seen)];
  });
  expect(lefts).toEqual([0]);
  await expect(panel).toBeVisible();

  await test.step('the usual settings are one column, this computer first', async () => {
    expect(await places()).toEqual(['here', 'studio', 'laptop', 'rack', 'mini', 'fleet', 'sandbox']);
    await expect(panel.locator('[data-run-on-choice="here"]')).toHaveAttribute('aria-checked', 'true');
    await expect(panel.locator('[data-cfg-column]')).toHaveCount(0);
    await shot('main-light');
    await dark('main-dark');
  });

  await test.step('a change applies at once, and one that fails says so', async () => {
    const incognito = panel.getByRole('switch', { name: 'Incognito' });
    await incognito.click();
    await expect(incognito).toHaveAttribute('aria-checked', 'true');
    await expect(panel.locator('[data-cfg-saved-state="ok"] [data-draw]')).toHaveCount(1);
    await page.evaluate(() => (window as any).integration.fail(true));
    await incognito.click();
    await expect(panel.locator('[data-cfg-saved-state="failed"]')).toHaveText('The last change was not saved.');
    await expect(incognito).toHaveAttribute('aria-checked', 'true');
    await shot('not-saved');
    await page.evaluate(() => (window as any).integration.fail(false));
    await incognito.click();
    await expect(panel.locator('[data-cfg-saved-state="ok"]')).toHaveText('Changes applied');
  });

  await test.step('a click on the approval level already chosen changes nothing', async () => {
    const before = [(await calls('options')).length, (await calls('settings')).length];
    await panel.locator('[data-chat-mode="guardrails"]').click();
    await page.waitForTimeout(200);
    expect([(await calls('options')).length, (await calls('settings')).length]).toEqual(before);
  });

  await test.step('computers can be moved, unpinned and pinned', async () => {
    const from = (await panel.locator('[data-run-on-choice="rack"]').boundingBox())!;
    const to = (await panel.locator('[data-run-on-choice="studio"]').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 4, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await shot('dragging');
    await page.mouse.up();
    await expect.poll(places).toEqual(['here', 'rack', 'studio', 'laptop', 'mini', 'fleet', 'sandbox']);
    // The drop is not a choice.
    await expect(panel.locator('[data-run-on-choice="here"]')).toHaveAttribute('aria-checked', 'true');
    await panel.locator('[data-run-on-choice="mini"]').click({ button: 'right', force: true });
    await expect(page.locator('.context-menu')).toBeVisible();
    await shot('place-menu');
    await page.locator('.context-menu').getByText('Unpin').click();
    await expect.poll(places).not.toContain('mini');
    await panel.locator('[data-cfg-computers]').click();
    await shot('computers');
    await pane('runon').locator('[data-place-folders="studio"]').click();
    await expect(pane('runon').locator('[data-place-folder]')).toHaveText(['website', 'infra']);
    await shot('computer-folders');
    await pane('runon').locator('[data-cfg-pane-close]').click();
  });

  await test.step('folders: found by name, added, and grouped by place', async () => {
    await row('folders').click();
    await shot('folders-light');
    await dark('folders-dark');
    const find = pane('folders').getByRole('textbox');
    await find.fill('led');
    await pane('folders').locator('[data-folder="ledger"] .cfg-hit').click();
    await expect(pane('folders').locator('[data-folder="ledger"]')).toHaveAttribute('data-connected', 'true');
    await shot('folders-found');
    await find.fill('');
    await expect.poll(async () => JSON.stringify(await session())).toContain('ledger');
    await pane('folders').locator('[data-folder-place="~/code"]').click();
    await shot('folders-place');
    await pane('dir:~/code').locator('[data-cfg-pane-close]').click();
  });

  await test.step('a panel can stay open beside the others', async () => {
    await pane('folders').locator('[data-cfg-keep]').click();
    await expect(row('folders')).toHaveCount(0);
    await row('workspace').click();
    await expect(pane('folders')).toBeVisible();
    await expect(pane('workspace')).toBeVisible();
    await shot('kept-open');
    await pane('folders').locator('[data-cfg-keep]').click();
    await row('approach').click();
    await shot('approach');
  });

  await test.step('tools say what they do, and an added one asks before it goes', async () => {
    await row('access').click();
    await panel.locator('[data-mode-fly="tools"]').click();
    await shot('tools-light');
    await panel.locator('[data-tool-name*="draw_chart"] button').first().click();
    await expect(panel.locator('[data-tool-detail]')).toContainText('Draws a line, bar or scatter chart');
    await shot('tool-light');
    await dark('tool-dark');
    await panel.locator('[data-tool-detail] [data-remove-plugin]').click();
    await shot('tool-remove');
    expect(await calls('removePlugin')).toHaveLength(0);
    await panel.locator('.cfg-ask button').filter({ hasText: 'Remove' }).click();
    await expect.poll(async () => (await calls('removePlugin')).length).toBe(1);
    await expect(panel.locator('[data-tool-name*="draw_chart"]')).toHaveCount(0);
  });

  await test.step('apps say how they connect', async () => {
    await panel.locator('[data-cfg-pane="tools"] [data-cfg-pane-close]').click();
    await panel.locator('[data-mode-fly="apps"]').click();
    await expect(panel.locator('[data-app="mcp:status"]')).toContainText('Not connected');
    await shot('apps');
    await panel.locator('[data-app="mcp:status"] button').first().click();
    await expect(panel.locator('[data-app-detail]')).toContainText('No answer from status.example.com');
    await shot('app');
  });

  await test.step('an app lists the tools it brought when it connected, and each opens its details', async () => {
    await panel.locator('[data-cfg-back]').last().click();
    await panel.locator('[data-app="mcp:notes"] button').first().click();
    await expect(panel.locator('[data-app-detail] [data-tool-name="mcp__notes__tidy"]')).toBeVisible();
    await panel.locator('[data-app-detail] [data-tool-name="mcp__notes__add"] button').first().click();
    await expect(panel.locator('[data-tool-detail]')).toContainText('Team notes');
    await expect(panel.locator('[data-tool-detail]')).toContainText('Asks you first');
    await panel.locator('[data-cfg-back]').last().click();
    await expect(panel.locator('[data-app-detail="mcp:notes"]')).toBeVisible();
  });

  await test.step('the repository shortcut waits for the reply, and never browses for another profile', async () => {
    const act = (name: string, arg?: unknown) => page.evaluate(([n, a]) => (window as any).integration[n as string](a), [name, arg]);
    await act('repos');
    await expect(pane('repos')).toBeVisible();
    await act('busy', true);
    await expect(pane('repos')).toHaveCount(0);
    await act('repos');
    await expect(pane('folders')).toContainText('once the reply finishes');
    await expect(pane('repos')).toHaveCount(0);
    await act('busy', false);
    await expect(pane('folders')).not.toContainText('once the reply finishes');
    await expect(pane('repos')).toHaveCount(0);
    await page.evaluate(() => (window as any).host.profile('work'));
    await act('repos');
    await expect(pane('folders')).toContainText('switch to Work');
    await expect(pane('repos')).toHaveCount(0);
    await page.evaluate(() => (window as any).host.profile(null));
    await pane('folders').locator('[data-cfg-pane-close]').click();
  });

  await test.step('a chat on another computer removes nothing from this one', async () => {
    await page.evaluate(() => (window as any).host.become('@studio:chat'));
    const asked = (await calls('mcpStatus')).length;
    await row('access').click();
    await panel.locator('[data-mode-fly="apps"]').click();
    await expect(pane('apps')).toContainText('open Nekko on Studio');
    await expect(pane('apps').locator('[data-connect-app], [data-add-mcp]')).toHaveCount(0);
    await shot('apps-elsewhere');
    await panel.locator('[data-app="mcp:notes"] button').first().click();
    await expect(panel.locator('[data-app-detail]')).toContainText('open Nekko on Studio');
    await expect(panel.locator('[data-remove-app]')).toHaveCount(0);
    expect(await calls('mcpStatus')).toHaveLength(asked);
    await page.evaluate(() => (window as any).host.become('chat'));
    await expect(panel.locator('[data-remove-app]')).toHaveCount(1);
  });

  await test.step('a narrow window shows one panel at a time, with a way back', async () => {
    await scenario.resize(390, 800);
    await expect(panel.locator('[data-app-detail]')).toBeVisible();
    await expect(panel.locator('[data-cfg-main]')).toHaveCount(0);
    await expect.poll(width).toBeLessThanOrEqual(390 - 16);
    await shot('narrow-app');
    for (let i = 0; i < 3; i++) await panel.locator('[data-cfg-back]').click();
    await expect(panel.locator('[data-cfg-main]')).toBeVisible();
    await shot('narrow-main');
    await dark('narrow-dark');
    await scenario.resize(1440, 900);
  });

  await test.step('Escape steps back, then folds the panel into its button', async () => {
    await row('workspace').click();
    await page.keyboard.press('Escape');
    await expect(pane('workspace')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    // It remembers what was unpinned.
    await button.click();
    expect(await places()).toEqual(['here', 'rack', 'studio', 'laptop', 'fleet', 'sandbox']);
    await panel.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(panel).toHaveCount(0);
  });
});
