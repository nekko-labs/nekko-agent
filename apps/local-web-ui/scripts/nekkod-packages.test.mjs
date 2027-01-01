import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PLATFORMS, packageName, writePackages } from './nekkod-packages.mjs';
import { nekkodPackageName } from 'nekko-agent/engine';

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('nekkod npm packages', () => {
  it('names packages the way the server resolves them', () => {
    for (const [key, p] of Object.entries(PLATFORMS)) expect(packageName(key)).toBe(nekkodPackageName(p.os, p.cpu));
  });

  it('writes one package per built platform, binary and sidecars only, with os/cpu set', () => {
    const root = mkdtempSync(join(tmpdir(), 'nekkod-pkgs-'));
    dirs.push(root);
    const bins = join(root, 'bins');
    mkdirSync(join(bins, 'win32-x64'), { recursive: true });
    mkdirSync(join(bins, 'linux-x64'), { recursive: true });
    // DirectML.dll is downloaded on demand, never packed; the C++ runtime ships app-local.
    for (const f of ['nekkod.exe', 'DirectML.dll', 'nekkod.pdb', 'msvcp140.dll', 'vcruntime140_1.dll']) writeFileSync(join(bins, 'win32-x64', f), 'x');
    for (const f of ['nekkod', 'nekkod.d', 'libonnxruntime.so.1', 'libpdfium.so', 'ONNXRUNTIME_LICENSE', 'PDFIUM_LICENSE']) writeFileSync(join(bins, 'linux-x64', f), 'x');

    const written = writePackages({ bins, out: join(root, 'out'), version: '1.2.3', log: () => {} });
    expect(written.map((w) => w.key)).toEqual(['win32-x64', 'linux-x64']);
    expect(readdirSync(join(root, 'out/win32-x64/bin')).sort()).toEqual(['msvcp140.dll', 'nekkod.exe', 'vcruntime140_1.dll']);
    expect(readdirSync(join(root, 'out/linux-x64/bin')).sort()).toEqual(['ONNXRUNTIME_LICENSE', 'PDFIUM_LICENSE', 'libonnxruntime.so.1', 'libpdfium.so', 'nekkod']);
    const pkg = JSON.parse(readFileSync(join(root, 'out/linux-x64/package.json'), 'utf8'));
    expect(pkg).toMatchObject({ name: '@nekko-labs/nekkod-linux-x64', version: '1.2.3', os: ['linux'], cpu: ['x64'], files: ['bin'] });
    if (process.platform !== 'win32') expect(statSync(join(root, 'out/linux-x64/bin/nekkod')).mode & 0o111).toBeTruthy();

    expect(() => writePackages({ bins, out: join(root, 'out2'), version: '1.2.3', requireAll: true, log: () => {} })).toThrow(/linux-arm64/);
  });
});
