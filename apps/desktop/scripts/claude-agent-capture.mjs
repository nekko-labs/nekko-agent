// Screenshots of the Claude Agent UI from claude-agent-fixture.tsx, in headless
// Chromium (no window on screen). Writes only to this worktree's ignored .shots.
//   node apps/desktop/scripts/claude-agent-capture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const require = createRequire(path.join(repo, 'package.json'));
const out = path.join(repo, '.shots/claude-agent');
fs.mkdirSync(out, { recursive: true });

await require('esbuild').build({
  entryPoints: [path.join(here, 'claude-agent-fixture.tsx')],
  bundle: true,
  jsx: 'automatic',
  conditions: ['style', 'browser', 'import', 'default'],
  format: 'iife',
  outfile: path.join(out, 'fixture.js'),
  nodePaths: [path.join(repo, 'node_modules')],
  alias: { '@nekko-agent/shared': path.join(repo, 'packages/shared/src/index.ts') },
  loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.wasm': 'file' },
});
const postcss = require('postcss');
const tailwind = require('@tailwindcss/postcss');
const css = await postcss([tailwind({ base: repo })]).process(fs.readFileSync(path.join(out, 'fixture.css'), 'utf8'), {
  from: path.join(out, 'fixture.css'),
});
fs.writeFileSync(path.join(out, 'styled.css'), css.css);

// One press on Install runs the sign-in by itself and lands on the account step, recorded as a GIF.
async function checkChain(page, theme) {
  await page.evaluate(() => window.integration.show('missing'));
  await page.waitForTimeout(250);
  const flow = page.locator('.claude-wizard');
  const ran = (method, command) => page.evaluate(([m, c]) => window.integration.calls.filter((x) => x.method === m && (!c || x.command === c)).length, [method, command]);
  const frames = [];
  const film = async (ms) => { for (const end = Date.now() + ms; Date.now() < end;) frames.push(await flow.screenshot()); };
  const until = async (what, done) => {
    const end = Date.now() + 5000;
    while (!(await done())) {
      if (Date.now() > end) throw new Error(`the workflow never reached: ${what}`);
      frames.push(await flow.screenshot());
    }
  };
  const signin = 'claude auth login --claudeai';
  const signins = await ran('runInTerminal', signin);
  const saves = await ran('saveProvider');
  await film(500);
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  await film(1500);
  if (await ran('runInTerminal', signin) !== signins) throw new Error('sign-in started before the install finished');
  await page.evaluate(() => window.integration.setCodeStatus('signedOut'));
  await until('sign-in, unpressed', async () => (await ran('runInTerminal', signin)) > signins);
  await film(1500);
  if (await ran('saveProvider') !== saves) throw new Error('connected before sign-in finished');
  await page.evaluate(() => window.integration.setCodeStatus('plan'));
  await until('the account step', async () => (await page.getByRole('button', { name: 'Use this account' }).count()) > 0);
  await film(800);
  if (await ran('saveProvider') !== saves) throw new Error('connected before the user picked the account');
  await page.getByRole('button', { name: 'Use this account' }).click();
  await until('connected', async () => (await ran('saveProvider')) > saves && (await page.getByText('Claude is connected').count()) > 0);
  await film(1500);
  require(path.join(here, 'evidence-gif.cjs'))(path.join(out, `chain-${theme}.gif`), frames.filter((_, i) => i % 2 === 0), 12);
  fs.writeFileSync(path.join(out, `chain-install-${theme}.png`), frames[0]);
  fs.writeFileSync(path.join(out, `chain-end-${theme}.png`), frames.at(-1));
}

const { chromium } = require('playwright-core');
const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const html = `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="styled.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>`;
    fs.writeFileSync(path.join(out, `index-${theme}.html`), html);
    const page = await browser.newPage({ viewport: { width: 880, height: 900 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto('file://' + path.join(out, `index-${theme}.html`).replaceAll('\\', '/'));
    for (const scene of ['choices', 'choose', 'checking', 'missing', 'signedOut', 'plan', 'apiKey', 'api', 'connected', 'another', 'confirm', 'blocked', 'sheet', 'schedule', 'notice', 'retired', 'limits', 'connect', 'planOff', 'planOn']) {
      await page.evaluate((s) => window.integration.show(s), scene);
      await page.waitForTimeout(800);
      if (scene === 'choose') {
        await page.getByRole('radio', { name: /^Claude subscription/ }).click();
        await page.getByRole('button', { name: 'Compare what each one can do' }).click();
        await page.waitForTimeout(400);
      }
      if (scene === 'missing') await page.getByRole('button', { name: 'Install', exact: true }).click();
      if (scene === 'signedOut') {
        await page.getByRole('button', { name: 'Sign in with Claude' }).click();
        await page.waitForTimeout(200);
        const ran = await page.evaluate(() => window.integration.calls.at(-1)?.command);
        if (ran !== 'claude auth login --claudeai') throw new Error(`sign-in ran ${ran}`);
        // Claude Code's auto-update can hide the binary for a check or two: the panel must hold.
        await page.evaluate(() => window.integration.setCodeStatus('missing'));
        await page.waitForTimeout(3300);
        if (await page.getByRole('button', { name: 'Install', exact: true }).count()) throw new Error('one missed check flipped the wizard to Install');
      }
      if (scene === 'api') {
        await page.getByRole('radio', { name: /^API key or cloud account/ }).click();
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.getByRole('button', { name: 'Continue' }).click();
        await page.waitForTimeout(400);
      }
      if (['another', 'confirm', 'blocked'].includes(scene)) {
        // The usual login is connected, so the next one signs in to ~/.claude-account-2 with no name to type.
        if (!(await page.getByText('~/.claude-account-2').count())) throw new Error('another account did not get a folder of its own');
      }
      await page.screenshot({ path: path.join(out, `${scene}-${theme}.png`), fullPage: true });
    }
    await checkChain(page, theme);
    if (errors.length) throw new Error(`page errors (${theme}): ${errors.join('; ')}`);
    await page.close();
  }
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
}
