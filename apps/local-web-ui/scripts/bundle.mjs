// Produce a self-contained, publishable `nekko-agent` package under cli-dist/:
//   - index.mjs : the server and every package it uses, bundled by esbuild
//   - web/      : the built renderer (the UI), with THIRD_PARTY_NOTICES.txt
//   - package.json : name "nekko-agent", bin aliases, and the engine as an optional dependency
// Run after building the renderer (npm run build -w @nekko-agent/desktop).
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, packageName } from './nekkod-packages.mjs';
import { main as thirdParty } from '../../../scripts/third-party.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '..');
const repoRoot = resolve(serverDir, '../..');

/** The server as one file that needs nothing but Node: every package it uses is inside. */
export function bundleServer(outfile, version) {
  // The embedded CLI reads its version from `../package.json` beside its own
  // module, which inside this single-file bundle would be the consumer's
  // node_modules/package.json (and crash at startup). Inline it instead.
  const inlineCliVersion = {
    name: 'inline-cli-version',
    setup(b) {
      b.onLoad({ filter: /[\\/]apps[\\/]cli[\\/]dist[\\/]version\.js$/ }, () => ({
        contents: `export const VERSION = ${JSON.stringify(version)};`,
        loader: 'js',
      }));
    },
  };
  return build({
    entryPoints: [join(serverDir, 'src/index.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    plugins: [inlineCliVersion],
    metafile: true,
    // A real `require` for the CommonJS modules inlined into this ESM file
    // (Fastify and others require Node built-ins at load).
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __nekkoCreateRequire } from 'node:module';\nconst require = __nekkoCreateRequire(import.meta.url);" },
    logLevel: 'warning',
  });
}

async function main() {
  const out = join(serverDir, 'cli-dist');
  const renderer = join(repoRoot, 'apps/desktop/out/renderer');
  if (!existsSync(join(renderer, 'index.html'))) {
    console.error('Build the renderer first: npm run build -w @nekko-agent/desktop');
    process.exit(1);
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const version = JSON.parse(readFileSync(join(serverDir, 'package.json'), 'utf8')).version;
  await bundleServer(join(out, 'index.mjs'), version);

  // The bundled packages' licenses travel with them.
  if (thirdParty(['notices', '--no-crates'], repoRoot) !== 0) process.exit(1);
  cpSync(renderer, join(out, 'web'), { recursive: true });

  // The engine daemon. Published installs get it from this platform's
  // @nekko-labs/nekkod-* optional dependency (same version, built and published
  // by the release workflow). --with-local-nekkod also copies this checkout's
  // cargo build into bin/, where the server looks next, to try a packed tarball
  // without publishing anything.
  const files = ['index.mjs', 'web'];
  if (process.argv.includes('--with-local-nekkod')) {
    const exe = process.platform === 'win32' ? 'nekkod.exe' : 'nekkod';
    const built = join(repoRoot, 'target/release', exe);
    if (!existsSync(built)) {
      console.error(`--with-local-nekkod: no ${built}; run cargo build -p nekkod --release --locked first`);
      process.exit(1);
    }
    mkdirSync(join(out, 'bin'), { recursive: true });
    for (const name of readdirSync(dirname(built))) {
      if (name === exe || /^(DirectML\.dll|(lib)?onnxruntime[^/\\]*\.(dll|so(\.\d+)*|dylib))$/.test(name)) cpSync(join(dirname(built), name), join(out, 'bin', name));
    }
    files.push('bin');
  }
  const pkg = {
    // `nekko-agent` is the thin CLI (apps/cli); this bundle is the self-hosted
    // Local Web UI, a different artifact, so it publishes under its own name.
    name: 'nekko-agent-local-web-ui',
    version,
    description: 'Nekko Agent in your browser: the self-hosted Local Web UI plus CLI and MCP server. Run with `npx nekko-agent-local-web-ui`.',
    homepage: 'https://nekkoagent.com',
    repository: { type: 'git', url: 'git+https://github.com/nekko-labs/nekko-agent.git', directory: 'apps/local-web-ui' },
    keywords: ['nekko', 'nekko-agent', 'local-ai', 'local-llm', 'self-hosted', 'mcp-server', 'ai-agent', 'coding-agent'],
    license: 'MIT',
    type: 'module',
    bin: { 'nekko-agent-local-web-ui': 'index.mjs' },
    files,
    engines: { node: '>=22.12.0' },
    optionalDependencies: Object.fromEntries(Object.keys(PLATFORMS).map((key) => [packageName(key), version])),
  };
  writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2));
  cpSync(join(serverDir, 'README.md'), join(out, 'README.md'));

  console.log(`\n✓ Bundled publishable package → ${out}`);
  console.log('  Test:  cd cli-dist && node index.mjs');
  console.log('  Publish:  cd cli-dist && npm publish');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
