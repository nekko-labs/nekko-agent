// Public GitHub data only. Never forward cookies, credentials or visitor headers.
const feeds = ['latest.yml', 'latest-linux.yml', 'latest-mac.yml'];
function desktop(r) {
  return !r.draft && r.published_at && /^v\d+\.\d+\.\d+$/.test(r.tag_name) &&
    feeds.every(name => r.assets.some(a => a.name === name && a.state === 'uploaded' && a.size > 0));
}

function summary(r) {
  const changes = [];
  let total = 0;
  for (const line of (r.body || '').split(/\r?\n/)) {
    const match = /^\* (.+) by @[\w-]+ in https:\/\/github\.com\/nekko-labs\/nekko-agent\/pull\/(\d+)$/.exec(line);
    if (!match) continue;
    total += 1;
    if (changes.length < 3) changes.push({ title: match[1], pr: match[2] });
  }
  return { version: r.tag_name, date: r.published_at.slice(0, 10), nightly: r.prerelease, changes, total };
}

export function desktopFeed(latest, releases) {
  if (!desktop(latest) || latest.prerelease) throw new Error('Missing stable desktop release');
  // Promotion can race the list response. Always take Latest's copy of its notes.
  const others = releases.filter(r => desktop(r) && r.tag_name !== latest.tag_name);
  return {
    version: latest.tag_name,
    assets: Object.fromEntries(latest.assets.map(a => [a.name, a.browser_download_url])),
    builds: [latest, ...others.slice(0, 6)].map(summary)
      .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })),
  };
}

async function github(path) {
  const response = await fetch('https://api.github.com/repos/nekko-labs/nekko-agent/releases' + path, {
    headers: { 'User-Agent': 'nekkoagent.com' }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('GitHub returned ' + response.status);
  return response.json();
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  try {
    // A failed history lookup should never break installer downloads.
    const [latest, releases] = await Promise.all([github('/latest'), github('?per_page=15').catch(() => [])]);
    const feed = desktopFeed(latest, releases);
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=60');
    res.status(200).json(feed);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).end(); // Static links still go to GitHub Latest and release history.
  }
}
