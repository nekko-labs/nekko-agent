import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export async function probe(path, request = fetch) {
  const start = Date.now();
  try {
    const res = await request('https://nekko-agent-api.fly.dev' + path, {
      signal: AbortSignal.timeout(6500), redirect: 'error', cache: 'no-store',
    });
    const ok = res.status === 200 && (await res.json()).ok === true;
    return { path, status: res.status, ok, ms: Date.now() - start };
  } catch {
    return { path, ok: false, ms: Date.now() - start };
  }
}

export async function check(paths, request = fetch, pause = sleep) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const results = await Promise.all(paths.map(path => probe(path, request)));
    console.log(JSON.stringify({ at: new Date(), attempt, results }));
    if (results.every(r => r.ok)) return true;
    if (attempt < 3) await pause(5000);
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = ['/healthz'];
  if (!process.argv.includes('--legacy')) paths.push('/readyz');
  if (!await check(paths)) process.exitCode = 1;
}
