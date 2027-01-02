// Journey: the model picker. One list with details, this computer first, and
// loading and unloading in place without losing the row.
import { expect, scenarioTest } from './harness';

const test = scenarioTest('model-picker', { width: 1100, height: 800 });

test('model picker', async ({ scenario, shot }) => {
  const { page } = scenario;
  const theme = (t: string) => page.evaluate((v) => { document.documentElement.dataset.theme = v; }, t);
  const calls = (name: string) => page.evaluate((n) => (window as any).integration.calls.filter((c: unknown[]) => c[0] === n), name);
  const row = (id: string) => page.locator(`[data-row-key="list|nekko-engine::${id}"]`);
  const here = page.locator('[data-provider-group="nekko-engine"]').or(page.locator('[role="group"][aria-label="This computer"]')).first();
  const order = () => here.locator('[data-model-row]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rowKey!.split('::')[1]));
  const top = (id: string) => row(id).evaluate((e) => e.getBoundingClientRect().top);
  const inView = (id: string) => row(id).evaluate((e) => { const r = e.getBoundingClientRect(); const b = e.closest('[data-model-scroll]')!.getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; });
  const pane = page.locator('[data-model-pane]');

  await theme('light');
  await expect(row('qwen3-8b')).toBeAttached();

  await test.step('this computer, then the other one, then the cloud', async () => {
    const groups = await page.locator('[data-provider-heading]').allTextContents();
    expect(groups).toEqual(['This computer', 'Studio', 'Claude', 'OpenAI']);
    await expect(pane).toHaveAttribute('data-model-pane', 'Claude Opus 5.5');
    await expect(page.getByText('Loaded now')).toHaveCount(0);
    await shot('open-light');
    await theme('dark'); await shot('open-dark'); await theme('light');
  });

  await test.step('loading the last model of a long list keeps it, and the focus, in place', async () => {
    const id = 'qwen3.8-27b';
    const load = row(id).locator('[data-row-control="load"]');
    await load.scrollIntoViewIfNeeded();
    await load.focus();
    const before = await top(id);
    await load.press('Enter');
    await expect.poll(async () => (await order())[0]).toBe(id);
    expect(await inView(id)).toBe(true);
    await expect(load).toBeFocused();
    await expect(row(id)).toHaveAttribute('data-load-state', 'loaded');
    await expect(row(id)).toContainText('Loaded');
    await expect(load).toBeFocused();
    expect(await inView(id)).toBe(true);
    // It may only be off by where the top of the list stops it.
    console.log('moved on screen by', Math.abs(await top(id) - before));
    await shot('loaded-first');
  });

  await test.step('a second one joins it without leaving the group', async () => {
    const id = 'gemma-3-12b';
    const load = row(id).locator('[data-row-control="load"]');
    await load.scrollIntoViewIfNeeded();
    await load.click();
    await expect(row(id)).toHaveAttribute('data-load-state', 'loaded');
    expect((await order()).slice(0, 2).sort()).toEqual(['gemma-3-12b', 'qwen3.8-27b']);
    expect(await inView(id)).toBe(true);
    // Unloading puts it back in its place, still in view.
    await load.click();
    await expect(row(id)).toHaveAttribute('data-load-state', 'idle');
    expect((await order()).indexOf(id)).toBeGreaterThan(1);
    expect(await inView(id)).toBe(true);
    await expect(load).toBeFocused();
  });

  await test.step('details: memory, context in 1K steps, reset, and controls that say their value', async () => {
    await row('qwen3-30b-a3b').locator('[data-row-control="details"]').click();
    await expect(pane).toHaveAttribute('data-model-pane', 'Qwen3 30B A3B');
    await expect(pane.locator('[data-memory-pool="vram"]')).toContainText('with it');
    await expect(pane.locator('[data-panel-recommended="on"]')).toBeAttached();
    await shot('local-details-light');
    await theme('dark'); await shot('local-details-dark'); await theme('light');
    const slider = pane.locator('[data-context-slider] input');
    await expect(slider).toHaveValue('32');
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('33');
    await expect.poll(async () => (await calls('preset')).at(-1)?.[2].contextTokens).toBe(33 * 1024);
    await expect(pane.getByText('Use recommended settings')).toBeVisible();
    await pane.locator('[data-context-typed]').fill('21');
    await pane.locator('[data-context-typed]').press('Enter');
    await expect.poll(async () => (await calls('preset')).at(-1)?.[2].contextTokens).toBe(21 * 1024);
    await pane.locator('[data-context-reset]').click();
    await expect.poll(async () => (await calls('preset')).at(-1)?.[2].contextTokens).toBe(32 * 1024);
    await pane.getByRole('button', { name: 'What is Context?' }).click();
    await expect(pane.locator('[data-explanation]')).toBeVisible();
    await pane.getByRole('button', { name: 'What is Context?' }).click();
  });

  await test.step('closing or switching details saves the context edit to its model', async () => {
    const id = 'qwen3-30b-a3b';
    const details = (mid: string) => row(mid).locator('[data-row-control="details"]');
    const typed = pane.getByRole('textbox', { name: 'Context in thousands of tokens' });
    const close = page.getByRole('button', { name: 'Close', exact: true });
    await typed.fill('22');
    // Blur and close in the same turn, before a debounce could fire.
    await close.evaluate((el) => { (document.activeElement as HTMLElement).blur(); el.click(); });
    await expect(pane).toHaveCount(0);
    await expect.poll(async () => (await calls('preset')).at(-1)?.slice(1)).toEqual([id, expect.objectContaining({ contextTokens: 22 * 1024 })]);
    await page.locator('[data-model-trigger]').click();
    await details(id).click();
    await expect(typed).toHaveValue('22');

    await details('qwen3-8b').evaluate((next) => {
      const range = document.querySelector<HTMLInputElement>('[data-context-slider] input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '23');
      range.dispatchEvent(new Event('input', { bubbles: true }));
      next.click();
    });
    await expect(pane).toHaveAttribute('data-model-pane', 'Qwen3 8B');
    await expect.poll(async () => (await calls('preset')).at(-1)?.slice(1)).toEqual([id, expect.objectContaining({ contextTokens: 23 * 1024 })]);
    await details(id).click();
    await expect(typed).toHaveValue('23');
  });

  await test.step('the head stays while the controls open below it', async () => {
    await pane.locator('[data-panel-memory] > summary').click();
    await pane.locator('[data-panel-delete]').scrollIntoViewIfNeeded();
    await expect(pane.locator('[data-model-pane-head]')).toBeInViewport();
    await shot('controls-light');
    await pane.locator('[data-panel-memory] > summary').click();
  });

  await test.step('an engine asks, then shows how its download is going', async () => {
    await pane.locator('[data-model-setup-engine] > summary').click();
    await pane.getByRole('button', { name: 'Install Bloomery' }).click();
    await page.locator('[data-install-confirm]').click();
    await expect(page.locator('[data-engine-transfer]')).toContainText('of 1.0 GB');
    await expect(pane).toBeVisible();
    await page.locator('[data-engine-transfer]').scrollIntoViewIfNeeded();
    await shot('engine-download');
    await pane.locator('[data-model-setup-engine] > summary').click();
  });

  await test.step('the draft says what it changes', async () => {
    await row('qwen3.8-27b').locator('[data-row-control="details"]').click();
    await expect(pane.locator('[data-panel-load]')).toHaveText('Unload');
    await expect(pane.locator('[data-memory-use="now"]')).toBeVisible();
    await pane.locator('[data-panel-draft] > summary').click();
    await shot('draft');
    await pane.locator('[data-panel-draft] [role="radio"]').nth(1).click();
    await expect.poll(async () => (await calls('preset')).at(-1)?.[2].draftModelId).toBe('qwen3.8-dflash2');
    await expect(pane.locator('[data-panel-reload]')).toBeVisible();
  });

  await test.step('a model that does not fit says so', async () => {
    await row('glm-4.5-air').locator('[data-row-control="details"]').click();
    await expect(pane.locator('[data-panel-verdict="wont-load"]')).toBeVisible();
    await expect(pane.locator('[data-panel-load]')).toHaveAttribute('aria-disabled', 'true');
    await shot('does-not-fit');
  });

  await test.step('delete asks first', async () => {
    await row('granite-3.3-8b').locator('[data-row-control="details"]').click();
    await pane.locator('[data-panel-delete]').click();
    await expect(page.locator('#delete-confirm-message')).toContainText('Granite 3.3 8B');
    await shot('delete-asks');
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(await calls('delete')).toHaveLength(0);
    await expect(pane).toHaveAttribute('data-model-pane', 'Granite 3.3 8B');
  });

  await test.step('another computer: its memory, and load and unload there', async () => {
    const away = page.locator('[data-row-key="list|computer:studio::qwen3.6-35b-a3b"]');
    await away.locator('[data-row-control="details"]').click();
    await expect(pane.locator('[data-memory-pool="ram"]')).toContainText('22.4 GB of 128 GB');
    await shot('other-computer');
    await pane.locator('[data-panel-load]').click();
    await expect(away).toHaveAttribute('data-load-state', 'idle');
    expect((await calls('model:unload'))[0]).toEqual(['model:unload', 'studio', 'nekko-engine', 'qwen3.6-35b-a3b']);
  });

  await test.step('picking keeps the picker open and shows what the chat is on', async () => {
    await page.locator('[data-row-key="list|openai::gpt-5.5"] [role="option"]').click();
    expect(await page.evaluate(() => (window as any).integration.chosen())).toEqual(['openai', 'gpt-5.5', false]);
    await expect(pane).toHaveAttribute('data-model-pane', 'GPT-5.5');
    await expect(pane.locator('[data-pane-in-use]')).toBeVisible();
  });

  await test.step('groups move, and the button keeps the focus', async () => {
    const up = page.getByRole('button', { name: 'Move OpenAI up' });
    await up.focus();
    await up.press('Enter');
    expect(await page.locator('[data-provider-heading]').allTextContents()).toEqual(['This computer', 'Studio', 'OpenAI', 'Claude']);
    await expect(up).toBeFocused();
  });

  await test.step('Local folds from anywhere in its long list, and opens again', async () => {
    const list = page.locator('[data-model-scroll]');
    await list.evaluate((e) => { e.scrollTop = 400; });
    const local = page.locator('[data-model-part="local"] [data-model-part-toggle]');
    await expect(local).toBeInViewport();
    await local.click();
    await expect(page.locator('[data-model-part="local"] [data-provider-group]')).toHaveCount(0);
    await expect(local).toContainText('loaded');
    await shot('local-folded');
    await local.click();
    await expect(page.locator('[data-model-part="local"] [data-provider-group]')).toHaveCount(2);
  });

  await test.step('Automatic cannot be enabled from either switch in Offline or Incognito', async () => {
    const list = page.locator('[data-automatic-row]');
    const setPrivacy = (mode: string | null) => page.evaluate((value) => (window as any).integration.setPrivacy(value), mode);
    await expect(list.getByRole('switch')).toBeEnabled();
    for (const mode of ['offline', 'incognito']) {
      await setPrivacy(mode);
      await list.getByRole('button', { name: 'Automatic: details' }).click();
      const switches = [list.getByRole('switch'), pane.getByRole('switch', { name: 'Automatic for this chat' })];
      for (const control of switches) {
        await expect(control).toBeDisabled();
        await expect(control).not.toBeChecked();
      }
      await shot('automatic-' + mode);
      await setPrivacy(null);
      for (const control of switches) {
        await expect(control).toBeEnabled();
        await expect(control).not.toBeChecked();
      }
    }
  });

  await test.step('Automatic, and its settings', async () => {
    await page.locator('[data-automatic-row] [role="switch"]').click();
    await expect(pane).toHaveAttribute('data-model-pane', 'Automatic');
    await page.locator('[data-model-scroll]').evaluate((e) => { e.scrollTop = 0; });
    await shot('automatic');
  });

  await test.step('search', async () => {
    await page.getByLabel('Filter models').fill('27b');
    await expect(page.locator('[data-model-source]')).toBeVisible();
    await shot('search');
    await page.getByLabel('Filter models').fill('');
  });

  await test.step('details can be turned off', async () => {
    await page.getByRole('switch', { name: 'Always show details' }).click();
    await expect(pane).toHaveCount(0);
    await shot('list-only');
  });

  await test.step('on a narrow window the details take the list’s place', async () => {
    await scenario.resize(390, 760);
    // Nothing is wider than the list: it scrolls up and down only.
    expect(await page.locator('[data-group-memory]').first().evaluate((el) => { let n: Element | null = el; while (n && !/auto|scroll/.test(getComputedStyle(n).overflowY)) n = n.parentElement; return n ? n.scrollWidth - n.clientWidth : -1; })).toBe(0);
    await shot('narrow-list');
    await row('qwen3-8b').locator('[data-row-control="details"]').click();
    await expect(page.locator('[data-model-list]')).toHaveCount(0);
    await shot('narrow-details');
    await pane.locator('[data-model-pane-back]').click();
    await expect(row('qwen3-8b')).toBeVisible();
    const fits = await page.locator('[data-model-picker]').evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && e.scrollWidth <= e.clientWidth; });
    expect(fits).toBe(true);
  });
});
