import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { posthogConfig } from './posthog-config.mjs';

// Count entry packages, not their automatically installed native dependencies.
const packages = ['nekko-agent', 'nekko-agent-local-web-ui'];
const root = fileURLToPath(new URL('../', import.meta.url));

export function dailyEvent(name, day, downloads) {
  if (!Number.isSafeInteger(downloads) || downloads < 0) throw new Error(`Invalid downloads for ${name} ${day}`);
  // Stable UUIDv5 in the URL namespace so retrying a batch keeps the same event identity.
  const bytes = createHash('sha1').update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'))
    .update(`https://api.npmjs.org/downloads/point/${day}/${name}`).digest();
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const uuid = [0, 4, 6, 8, 10].map((start, i) => bytes.toString('hex', start, [4, 6, 8, 10, 16][i])).join('-');
  return {
    uuid, event: 'npm_downloads_daily', timestamp: `${day}T00:00:00.000Z`,
    properties: {
      distinct_id: `npm:${name}`, package_name: name, downloads,
      $process_person_profile: false, $geoip_disable: true,
    },
  };
}

export async function collect(now = Date.now(), request = fetch) {
  // Leave yesterday to settle. Overlap a week to recover missed scheduled runs.
  const days = Array.from({ length: 7 }, (_, i) => new Date(now - (8 - i) * 86400000).toISOString().slice(0, 10));
  const range = `${days[0]}:${days.at(-1)}`;
  const events = [];
  for (const name of packages) {
    const res = await request(`https://api.npmjs.org/downloads/range/${range}/${name}`, { signal: AbortSignal.timeout(20000) });
    if (res.status === 404 && name === 'nekko-agent-local-web-ui') {
      console.warn(`No npm stats yet for ${name}`);
      continue;
    }
    if (!res.ok) throw new Error(`${name}: npm HTTP ${res.status}`);
    const data = await res.json();
    if (data.package !== name || data.downloads?.length !== days.length || days.some((day, i) => data.downloads[i]?.day !== day)) {
      throw new Error(`Unexpected npm response for ${name} ${range}`);
    }
    for (const { day, downloads } of data.downloads) events.push(dailyEvent(name, day, downloads));
  }
  return events;
}

export async function send(batch, request = fetch) {
  const { projectToken, apiHost } = posthogConfig(root);
  const response = await request(`${apiHost}/batch/`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ api_key: projectToken, historical_migration: true, batch }),
  });
  if (!response.ok || ![1, 'Ok'].includes((await response.json()).status)) throw new Error(`PostHog batch failed: HTTP ${response.status}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const batch = await collect();
  for (const { timestamp, properties } of batch) console.log(timestamp.slice(0, 10), properties.package_name, properties.downloads);
  if (process.argv.includes('--send')) {
    await send(batch);
    console.log(`PostHog accepted ${batch.length} daily totals`);
  }
}
