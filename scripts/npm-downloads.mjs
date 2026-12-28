import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { posthogConfig } from './posthog-config.mjs';

// The packages a person installs. Only these count as downloads.
const packages = ['nekko-agent', 'nekko-agent-local-web-ui'];
// npm fetches one of these per install, the one for that computer. Mirrors and
// scanners fetch all four, so near-equal counts mean a spike was not people.
const engines = ['linux-x64', 'linux-arm64', 'win32-x64', 'darwin-arm64'];
const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86400000;

/** One anonymous event. A stable UUIDv5 (URL namespace) keeps its identity when a batch is retried. */
function npmEvent(event, url, timestamp, name, properties) {
  const bytes = createHash('sha1').update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')).update(url).digest();
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const uuid = [0, 4, 6, 8, 10].map((start, i) => bytes.toString('hex', start, [4, 6, 8, 10, 16][i])).join('-');
  return {
    uuid, event, timestamp,
    properties: { distinct_id: `npm:${name}`, package_name: name, ...properties, $process_person_profile: false, $geoip_disable: true },
  };
}

export function dailyEvent(name, day, downloads, platform) {
  if (!Number.isSafeInteger(downloads) || downloads < 0) throw new Error(`Invalid downloads for ${name} ${day}`);
  // Engines get their own event, so summing npm_downloads_daily never counts one install twice.
  return npmEvent(platform ? 'npm_engine_downloads_daily' : 'npm_downloads_daily', `https://api.npmjs.org/downloads/point/${day}/${name}`,
    `${day}T00:00:00.000Z`, name, { downloads, ...(platform && { platform }) });
}

async function downloads(name, days, request, platform) {
  const range = `${days[0]}:${days.at(-1)}`;
  const res = await request(`https://api.npmjs.org/downloads/range/${range}/${name}`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404 && name !== 'nekko-agent') {
    console.warn(`No npm stats yet for ${name}`);
    return [];
  }
  if (!res.ok) throw new Error(`${name}: npm HTTP ${res.status}`);
  const data = await res.json();
  if (data.package !== name || data.downloads?.length !== days.length || days.some((day, i) => data.downloads[i]?.day !== day)) {
    throw new Error(`Unexpected npm response for ${name} ${range}`);
  }
  return data.downloads.map(({ day, downloads }) => dailyEvent(name, day, downloads, platform));
}

/** Each version published since the first day: every publish draws a wave of automatic downloads. */
async function publishes(name, since, request) {
  const res = await request(`https://registry.npmjs.org/${name}`, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`${name}: npm registry HTTP ${res.status}`);
  const { time, versions } = await res.json();
  if (!time || !versions) throw new Error(`Unexpected npm registry response for ${name}`);
  return Object.keys(versions).filter((version) => time[version] >= since)
    .map((version) => npmEvent('npm_version_published', `https://registry.npmjs.org/${name}/${version}`, time[version], name, { version }));
}

export async function collect(now = Date.now(), request = fetch, count = 7) {
  // Leave yesterday to settle. Overlap a week to recover missed scheduled runs.
  const days = Array.from({ length: count }, (_, i) => new Date(now - (count + 1 - i) * DAY).toISOString().slice(0, 10));
  return (await Promise.all([
    ...packages.map((name) => downloads(name, days, request)),
    ...engines.map((platform) => downloads(`@nekko-labs/nekkod-${platform}`, days, request, platform)),
    ...packages.map((name) => publishes(name, days[0], request)),
  ])).flat();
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
  // `--days=90` backfills; the daily run keeps the default week.
  const count = Number(process.argv.find((arg) => arg.startsWith('--days='))?.slice(7) || 7);
  if (!Number.isInteger(count) || count < 1 || count > 365) throw new Error('--days must be 1 to 365');
  const batch = await collect(Date.now(), fetch, count);
  for (const { timestamp, properties } of batch) console.log(timestamp.slice(0, 10), properties.package_name, properties.downloads ?? `published ${properties.version}`);
  if (process.argv.includes('--send')) {
    await send(batch);
    console.log(`PostHog accepted ${batch.length} npm events`);
  }
}
