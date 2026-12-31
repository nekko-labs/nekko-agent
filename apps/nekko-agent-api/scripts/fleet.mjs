import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function healthyImage(machines) {
  const digests = new Set(machines.map(m => m.image_ref?.digest));
  const digest = machines[0]?.image_ref?.digest;
  if (machines.length < 2 || machines.some(m => m.state !== 'started' || m.cordoned ||
      !m.checks?.length || m.checks.some(c => c.status !== 'passing')) ||
      digests.size !== 1 || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new Error('Require two or more healthy, routable API machines on one image. Inspect Fly before continuing.');
  }
  return digest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const machines = JSON.parse(execFileSync('flyctl', ['machine', 'list', '-a', 'nekko-agent-api', '--json'], { encoding: 'utf8' }));
  const digest = healthyImage(machines);
  console.log('Healthy API image:', digest);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, 'Healthy API image: ' + digest + '\n');
  if (process.env.EXPECTED_DIGEST && digest !== process.env.EXPECTED_DIGEST) throw new Error('Rollback image mismatch');
}
