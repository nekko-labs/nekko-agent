import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function posthogConfig(root) {
  const source = readFileSync(join(root, 'crates', 'nekkod', 'src', 'telemetry.rs'), 'utf8');
  const constant = (name) => {
    const match = source.match(new RegExp(`const ${name}: &str = \"([^\"]+)\";`));
    if (!match) throw new Error(`telemetry.rs is missing public analytics constant ${name}`);
    return match[1];
  };
  const projectToken = constant('PROJECT_KEY');
  const parsed = new URL(constant('HOST'));
  if (!projectToken.startsWith('phc_')) throw new Error('telemetry PROJECT_KEY must be a public PostHog project token');
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('telemetry HOST must be an HTTPS origin without credentials');
  return { projectToken, apiHost: parsed.origin };
}
