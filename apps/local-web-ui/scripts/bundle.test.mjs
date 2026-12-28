import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { bundleServer } from './bundle.mjs';

it('the published server needs no package but the engine', async () => {
  // Outside the repo, so a missing package cannot resolve from its node_modules.
  const dir = mkdtempSync(join(tmpdir(), 'nekko-web-bundle-'));
  try {
    const outfile = join(dir, 'index.mjs');
    const { metafile } = await bundleServer(outfile, '9.8.7');
    const imports = Object.values(metafile.outputs).flatMap((o) => o.imports).filter((i) => i.external).map((i) => i.path);
    expect(imports.filter((path) => !builtinModules.includes(path.replace(/^node:/, '').split('/')[0]))).toEqual([]);
    // It loads every bundled module, and says the version it was published as.
    expect(execFileSync(process.execPath, [outfile, '--version'], { encoding: 'utf8' }).trim()).toBe('9.8.7');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
