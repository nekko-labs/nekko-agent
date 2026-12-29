// Journey: being asked to update. The full-page prompt and the very-old-version
// one, at the app's start only; "What's new"; the download; a restart that waits
// for running agents; and the title bar, which is all there is mid-session.
import { expect, scenarioTest } from './harness';

const test = scenarioTest('update-prompts', { width: 1180, height: 800 });
const RECENT = '2026-12-20';
const WEEKS_AGO = '2026-12-01';

test('update prompts', async ({ scenario, shot }) => {
  const { page } = scenario;
  const call = <T,>(name: string, ...args: unknown[]): Promise<T> => page.evaluate(([n, a]) => (window as any).integration[n as string](...(a as unknown[])), [name, args] as const);
  const launch = (v: string, built: string, opts = {}) => call('launch', v, built, opts);
  const moment = page.locator('[data-update-moment]');
  const on = (view: string) => expect(moment).toHaveAttribute('data-update-moment', view);
  const button = (id: string) => page.getByTestId(id);
  const calls = () => page.evaluate(() => [...(window as any).integration.calls]);
  const settle = () => page.waitForTimeout(400);
  const landed = () => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect!.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));

  await test.step('weeks behind: the full page opens at the start, and a stray key presses nothing', async () => {
    await launch('0.11.1000', WEEKS_AGO);
    await on('behind');
    await expect(moment).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await on('behind');
    expect(await calls()).toEqual([]);
    await landed(); await shot('behind');
  });

  await test.step('it shows behind another window too, where the app pauses its motion', async () => {
    await page.evaluate(() => { document.documentElement.dataset.appInactive = ''; });
    await launch('0.11.1000', WEEKS_AGO);
    await on('behind');
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.moment, .moment-scene')].map((e) => getComputedStyle(e).opacity))).toEqual(['1', '1']);
    await page.evaluate(() => { delete document.documentElement.dataset.appInactive; });
  });

  await test.step("What's new lists the missed release, and Back returns", async () => {
    await button('moment-missed').click();
    await on('missed');
    await expect(moment).toContainText('Next up');
    await landed(); await shot('missed');
    await page.getByRole('button', { name: 'See every change' }).click();
    expect(await calls()).toEqual(['https://nekkoagent.com/whatsnew#0.12']);
    await button('moment-back').click();
    await on('behind');
  });

  await test.step('Update downloads, then asks for the restart', async () => {
    await button('moment-update').click();
    await on('progress');
    await call('percent', 61);
    await expect(moment).toContainText('61%');
    await landed(); await shot('downloading');
    await page.evaluate(() => (window as any).finish());
    await expect(button('moment-restart')).toBeVisible();
    await landed(); await shot('ready');
    expect(await calls()).not.toContain('install');
  });

  await test.step('the restart waits for running agents, can be called off, then happens by itself', async () => {
    await call('running', ['agent-1']);
    await button('moment-restart').click();
    await expect(moment).toContainText('Restarting when your agents finish.');
    await shot('waiting');
    await moment.getByRole('button', { name: 'Keep working' }).click();
    await expect(moment).toHaveCount(0);
    await expect(page.locator('[data-fixture-titlebar]')).toContainText('Waiting for agents');
    await shot('bar-waiting');
    await button('update-cancel').click();
    await call('running', []);
    await settle();
    expect(await calls()).not.toContain('install');
    await call('running', ['agent-2']);
    await shot('bar-ready');
    await button('update-restart').click();
    await settle();
    expect(await calls()).not.toContain('install');
    await call('running', []);
    await expect.poll(calls).toContain('install');
  });

  await test.step('Not now leaves the title bar, and the prompt stays away for a week', async () => {
    await launch('0.11.1000', WEEKS_AGO);
    await on('behind');
    await button('moment-later').click();
    await expect(moment).toHaveCount(0);
    await expect(button('update-start')).toBeVisible();
    await shot('bar-offer');
    await launch('0.11.1000', WEEKS_AGO, { keep: true });
    await expect(button('update-start')).toBeVisible();
    await settle();
    await expect(moment).toHaveCount(0);
  });

  await test.step('from the title bar: the panel opens when asked, and the download stays in the bar', async () => {
    await button('update-missed').click();
    await on('missed');
    await button('moment-update').click();
    await expect(moment).toHaveCount(0);
    await call('percent', 40);
    await expect(page.locator('[data-fixture-titlebar]')).toContainText('40%');
    await shot('bar-downloading');
  });

  await test.step('two release lines behind: the version rolls up through what was missed', async () => {
    await launch('0.9.5', RECENT);
    await on('old');
    await expect(moment.locator('li[data-on="true"]')).toHaveCount(3, { timeout: 6000 });
    await landed(); await shot('old');
    await button('moment-missed').click();
    await page.getByRole('button', { name: '0.10', exact: true }).click();
    await expect(moment.getByRole('list')).toHaveAccessibleName('Nekko 0.10');
    await landed(); await shot('old-missed');
    await button('moment-back').click();
    await button('moment-update').click();
    await page.evaluate(() => (window as any).fail());
    await expect(moment).toContainText('could not be downloaded');
    await shot('failed');
    await page.keyboard.press('Escape');
    await expect(moment).toHaveCount(0);
  });

  await test.step('it never interrupts: recent, busy, typing or nothing to show', async () => {
    for (const [v, built, opts] of [
      ['0.11.1000', RECENT, {}],
      ['0.11.1000', WEEKS_AGO, { busy: ['agent-1'] }],
      ['0.11.1000', WEEKS_AGO, { offer: { highlights: undefined } }],
    ] as const) {
      await launch(v, built, opts);
      await expect(button('update-start')).toBeVisible();
      await settle();
      await expect(moment).toHaveCount(0);
    }
    await expect(button('update-missed'), 'nothing to show, no button').toHaveCount(0);
  });

  await test.step('checks off: the title bar says how old the build is', async () => {
    await launch('0.11.1000', '2026-01-05', { checks: false });
    const bar = page.locator('[data-fixture-titlebar]');
    await expect(bar).toContainText('7 weeks old');
    await expect(moment).toHaveCount(0);
    await shot('bar-old');
    await button('update-check').click();
    await expect(button('update-start')).toBeVisible();
    await expect(moment).toHaveCount(0);
  });

  await test.step('every theme people can pick keeps the big type readable', async () => {
    await launch('0.11.1000', WEEKS_AGO);
    await on('behind');
    await button('moment-missed').click();
    for (const id of ['x-plum', 'nebula', 'terminal', 'nord', 'ember', 'x-forest', 'x-blueberry', 'autumn', 'winter']) for (const mode of ['dark', 'light']) {
      await call('theme', id.startsWith('x-') ? `${id}-${mode === 'dark' ? 'dark' : 'white'}` : id, mode);
      await page.waitForTimeout(250);
      const ratio = await page.evaluate(() => {
        const cv = document.createElement('canvas').getContext('2d')!;
        const lum = (c: string) => { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const [r, g, b] = [...cv.getImageData(0, 0, 1, 1).data].map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
        return ['.moment-panel-field', '.moment-btn-primary'].map((s) => { const c = getComputedStyle(document.querySelector(s)!); const [x, y] = [lum(c.color), lum(c.backgroundColor)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); });
      });
      expect(Math.min(...ratio), `${id} ${mode}`).toBeGreaterThanOrEqual(4.5);
      if (['terminal', 'winter'].includes(id)) await shot(`theme-${id}-${mode}`);
    }
  });

  await test.step('a small window scrolls nothing sideways', async () => {
    await scenario.resize(480, 640);
    for (const [v, view] of [['0.11.1000', 'behind'], ['0.9.5', 'old']] as const) {
      await launch(v, WEEKS_AGO);
      await on(view);
      const wide = await page.evaluate(() => [...document.querySelectorAll('.moment, .moment-body, .moment-buttons')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
      expect(wide).toEqual([]);
      await expect(button('moment-update')).toBeInViewport();
      await landed(); await shot(`small-${view}`);
      await button('moment-missed').click();
      await landed(); await shot(`small-${view}-missed`);
      await expect(button('moment-update')).toBeInViewport();
    }
  });
});
