const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, useProfile } = require('./evidence-runtime.cjs');
const gif = require('./evidence-gif.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const js = value => JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const baseline = process.env.NEKKO_FIRST_DRAFT_BASELINE === '1';
const report = { baseline, errors: [], runs: [] };
useProfile(app, out);
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1200, height: 720, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async code => { for (let i = 0; i < 100; i++) { const result = await run(code); if (result) return result; await sleep(50); } throw Error('Timed out: ' + code); };
  const editor = '.composer [role="combobox"]';
  const send = '[data-composer-action="send"]';
  const draft = 'Summarize the project notes.';
  const shot = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  const capture = async name => fs.writeFileSync(path.join(out, name + '.png'), await shot());
  win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') report.errors.push(message); });
  try {
    for (const width of [1200, 420]) {
      win.setContentSize(width, 720);
      await win.loadFile(path.join(out, 'index.html'));
      await wait('!!window.layoutFixture');
      await run(`(async () => {
        const f = layoutFixture;
        f.bridge.listProviders = async () => [];
        f.bridge.listModels = async () => [];
        f.bridge.listModelsStatus = async () => ({ models: [] });
        f.creates = 0;
        f.bridge.createSession = async () => {
          f.creates++;
          const made = { id: 'new-without-model', title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(), messages: [], chatType: 'multimodal' };
          f.records.push(made);
          return made;
        };
        f.hostDraft = { revision: '', draft: null };
        f.bridge.getComposerDraft = async () => f.hostDraft;
        f.bridge.setComposerDraft = async (_id, expected, draft) => {
          if (expected !== f.hostDraft.revision) throw Error('draft conflict');
          f.hostDraft = { revision: String(Number(expected) + 1), draft };
          return { revision: f.hostDraft.revision };
        };
        f.sends = 0;
        f.bridge.sendChat = async () => { f.sends++; };
        f.store.setState({ providers: [], models: [], activeModelId: null, activeProviderId: null });
        await f.store.getState().newChat();
      })()`);
      await sleep(500);
      const { created, creates } = await run('({ created: layoutFixture.store.getState().activeSessionId, creates: layoutFixture.creates })');
      await capture('unavailable-' + width + (baseline ? '-before' : '-after'));
      const result = { width, created, creates, viewport: await run('[innerWidth, innerHeight]'), background: { visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable(), bounds: win.getBounds() } };
      report.runs.push(result);
      assert(!result.background.visible && !result.background.focused && !result.background.focusable);
      assert.deepEqual(result.viewport, [width, 720]);
      if (!baseline) {
        assert.equal(created, 'new-without-model');
        assert.equal(creates, 1);
        await wait(`document.querySelector(${js(editor)})?.isContentEditable`);
        await run(`document.querySelector(${js(editor)}).focus()`);
        await win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('Input.insertText', { text: draft });
        await wait(`!!document.querySelector(${js(send + ":enabled")})`);
        await run(`document.querySelector(${js(send)}).click()`);
        await wait(`layoutFixture.hostDraft.draft?.text === ${js(draft)}`);
        result.kept = await run(`document.querySelector(${js(editor)}).textContent`);
        assert.equal(result.kept, draft);
        assert.equal(await run('layoutFixture.sends'), 0, 'Missing model must not dispatch');
        await capture('draft-kept-' + width);
        // Recover its saved model slot, then make the host refuse admission
        // once. No real provider, account or daemon is used in this window.
        await run(`(() => {
          const f = layoutFixture;
          const provider = { id: 'recovered', kind: 'openai', enabled: true, label: 'Fixture provider' };
          const model = { id: 'fixture-model', providerId: provider.id, name: 'Fixture model' };
          const chat = f.records.find(s => s.id === 'new-without-model');
          Object.assign(chat, { providerId: provider.id, modelId: model.id });
          f.bridge.listProviders = async () => [provider];
          f.bridge.listModels = async () => [model];
          f.bridge.listModelsStatus = async () => ({ models: [model] });
          f.store.setState({ providers: [provider], models: [model] });
          window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id: chat.id, session: { ...chat } } }));
          f.attempts = [];
          f.bridge.sendChat = async opts => {
            const attempt = f.attempts.push(opts);
            await new Promise(resolve => { f.settle = resolve; });
            if (attempt === 1) {
              f.emitAgent({ sessionId: chat.id, type: 'error', message: 'Provider not configured or disabled.' });
              return;
            }
            chat.messages = [{ id: 'u1', role: 'user', content: opts.text, createdAt: Date.now() }];
            chat.clientMessageIds = [opts.clientMessageId];
            f.emitAgent({ sessionId: chat.id, type: 'session_meta', turnStarted: true });
            await new Promise(resolve => { f.finish = resolve; });
            chat.messages = [...chat.messages, { id: 'r1', role: 'assistant', content: 'The project notes are ready.', createdAt: Date.now() }];
            f.emitAgent({ sessionId: chat.id, type: 'done' });
          };
        })()`);
        const press = `document.querySelector(${js(send)}).click()`;
        await run(press);
        await wait('layoutFixture.attempts.length === 1');
        await run('layoutFixture.settle()');
        await wait(`!!document.querySelector(${js(send + ':enabled')})`);
        result.refused = await run(`document.querySelector(${js(editor)}).textContent`);
        assert.equal(result.refused, draft);
        assert.equal(await run('document.querySelectorAll(".msg-user").length'), 0);
        await capture('refused-kept-' + width);
        await run(`(() => { ${press}; ${press}; })()`);
        await wait('layoutFixture.attempts.length === 2');
        const frames = [await shot()];
        await run('layoutFixture.settle()');
        if (width === 1200) for (let i = 0; i < 6; i++) { await sleep(35); frames.push(await shot()); }
        await wait('document.querySelectorAll(".msg-user").length === 1 && !!layoutFixture.finish');
        await run('layoutFixture.finish()');
        await wait('document.body.textContent.includes("The project notes are ready.") && layoutFixture.hostDraft.draft === null');
        result.delivery = await run(`(() => {
          const f = layoutFixture;
          const chat = f.records.find(s => s.id === 'new-without-model');
          return { text: chat.messages[0]?.content, prompts: chat.messages.filter(m => m.role === 'user').length,
            attempts: f.attempts.length, sameId: !!f.attempts[0].clientMessageId && f.attempts[0].clientMessageId === f.attempts[1].clientMessageId, creates: f.creates };
        })()`);
        assert.deepEqual(result.delivery, { text: draft, prompts: 1, attempts: 2, sameId: true, creates: 1 });
        await capture('retry-' + width);
        if (width === 1200) gif(path.join(out, 'first-draft-retry.gif'), [...frames, await shot()], [50, ...Array(6).fill(5), 80]);
        win.webContents.debugger.detach();
      } else {
        assert.equal(creates, 0);
        assert.equal(await run('layoutFixture.store.getState().view'), 'models');
      }
    }
    win.destroy(); app.exit(0);
  } catch (error) { console.error(error); report.failure = error.message; win.destroy(); app.exit(1); }
  finally { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); }
});
