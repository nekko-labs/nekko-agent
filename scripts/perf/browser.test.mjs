import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { assertPortFree, selectPage } from './lib/browser.mjs';

test('a page counts only with this launch marker and a local websocket on our port', () => {
  const marker = 'data:text/html,nekko-perf-unique';
  const page = { type: 'page', url: marker, webSocketDebuggerUrl: 'ws://127.0.0.1:9591/devtools/page/abc' };
  assert.equal(selectPage([page], marker, 9591), page);
  assert.equal(selectPage([{ ...page, url: 'about:blank' }], marker, 9591), null);
  assert.equal(selectPage([{ ...page, type: 'service_worker' }], marker, 9591), null);
  assert.equal(selectPage([page], marker, 9598), null);
  assert.equal(selectPage([{ ...page, webSocketDebuggerUrl: 'ws://example.com:9591/devtools/page/abc' }], marker, 9591), null);
  assert.equal(selectPage([{ ...page, webSocketDebuggerUrl: 'not a url' }], marker, 9591), null);
  assert.equal(selectPage(null, marker, 9591), null);
});

test('an occupied port fails before launch and leaves its listener alone', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await assert.rejects(assertPortFree(port), { code: 'EADDRINUSE' });
    assert.equal(server.listening, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  await assertPortFree(port);
});
