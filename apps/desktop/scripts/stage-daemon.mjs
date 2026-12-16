// Build the engine daemon (nekkod) in release mode and stage it where
// electron-builder packs it (resources/bin -> <app>/resources/bin).
//
// The app has no engine without nekkod, so a missing cargo always fails.
// `--local` is for local runs (`npm run local`): a Visual C++ runtime that
// cannot be copied beside the daemon only warns, since this machine already
// has one. Packaging never passes it.
//
// Outside CI the release build is signed with the development identity
// (dev-signing.cjs), since a local app runs target/release/nekkod too.
//
// `--dev` is for `npm run dev`: it builds the `dev-daemon` profile (no LTO,
// incremental) and stages nothing. The development app picks the newest
// local build and on Windows copies it before running it (engine-process.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { copyVcRuntime } from '../../../scripts/vc-runtime.mjs';
import { signDevDaemon } from './dev-signing.cjs';

const local = process.argv.includes('--local');
const dev = process.argv.includes('--dev');
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const exe = process.platform === 'win32' ? 'nekkod.exe' : 'nekkod';

// No shell: cargo is a real executable on every platform, and on Windows a
// shell reads the system Path rather than the PATH this process was given.
const candidates = ['cargo', join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')];
const cargo = candidates.find((candidate) => spawnSync(candidate, ['--version'], { stdio: 'ignore' }).status === 0);
if (!cargo) {
  console.error('cargo not found: install Rust (https://rustup.rs) to build the engine daemon');
  process.exit(1);
}

// Apple's on-device speech recognizer, reached through a small Swift command
// staged beside nekkod (crates/nekkod/speech/nekko-speech.swift, served by
// crates/nekkod/src/voice.rs). macOS only; without swiftc the daemon reports
// Apple speech as unsupported and dictation falls back to Nekko Voice.
function stageSpeechHelper(dirs) {
  if (process.platform !== 'darwin') return;
  const source = join(repo, 'crates', 'nekkod', 'speech', 'nekko-speech.swift');
  const out = join(dirs[0], 'nekko-speech');
  const fresh = existsSync(out) && statSync(out).mtimeMs >= statSync(source).mtimeMs;
  if (!fresh) {
    const target = `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13`;
    const args = ['-O', '-target', target, '-framework', 'Speech', '-framework', 'AVFoundation', source, '-o', out];
    const built = spawnSync('xcrun', ['swiftc', ...args], { cwd: repo, stdio: 'inherit' });
    if (built.status !== 0) {
      console.warn('swiftc failed or is missing: Apple speech will be unavailable in this build');
      return;
    }
  }
  for (const dir of dirs.slice(1)) copyFileSync(out, join(dir, 'nekko-speech'));
  console.log(`staged nekko-speech -> ${dirs.join(', ')}`);
}

// The CI runner VM helper (crates/nekkod/vm/nekko-vm.swift, decision 0022),
// staged for dev and for packaging. It is the only binary with the
// virtualization entitlement, so it is ad-hoc signed here on its own; a release
// signs it again with the same file through scripts/sign-mac.cjs. Apple silicon
// only: macOS guests need it. Returns true when nekko-vm was staged.
function stageVmHelper(dirs) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return false;
  const source = join(repo, 'crates', 'nekkod', 'vm', 'nekko-vm.swift');
  const entitlements = join(repo, 'crates', 'nekkod', 'vm', 'nekko-vm.entitlements');
  const out = join(dirs[0], 'nekko-vm');
  const fresh = existsSync(out) && statSync(out).mtimeMs >= Math.max(statSync(source).mtimeMs, statSync(entitlements).mtimeMs);
  if (!fresh) {
    const args = ['-O', '-target', 'arm64-apple-macos14', '-framework', 'Virtualization', source, '-o', out];
    const built = spawnSync('xcrun', ['swiftc', ...args], { cwd: repo, stdio: 'inherit' });
    const signed = built.status === 0 && spawnSync('codesign', ['--force', '-s', '-', '--entitlements', entitlements, out], { stdio: 'inherit' }).status === 0;
    if (!signed) {
      rmSync(out, { force: true });
      console.warn('swiftc or codesign failed: CI runner VMs will be unavailable in this build');
      return false;
    }
  }
  const caps = spawnSync(out, ['capabilities'], { encoding: 'utf8' });
  if (!caps.stdout?.includes('"firstBoot":true')) {
    console.warn('nekko-vm was built without the macOS 27 SDK: this build cannot set up a runner image. Build with Xcode 27.');
  }
  for (const dir of dirs.slice(1)) copyFileSync(out, join(dir, 'nekko-vm'));
  // The guest scripts the image builder uploads (crates/nekkod/src/runner/image.rs).
  for (const dir of dirs) {
    mkdirSync(join(dir, 'runner-image'), { recursive: true });
    for (const name of ['provision.sh', 'nekko-runner-boot.sh', 'dev.nekkolabs.runner-boot.plist']) {
      copyFileSync(join(repo, 'scripts', 'runner-image', name), join(dir, 'runner-image', name));
    }
  }
  console.log(`staged nekko-vm -> ${dirs.join(', ')}`);
  return true;
}

if (dev) {
  execFileSync(cargo, ['build', '--profile', 'dev-daemon', '--locked', '-p', 'nekkod', '--features', 'dev-tools'], { cwd: repo, stdio: 'inherit' });
  // A stable signature, so the Keychain access list keeps its answer across rebuilds.
  signDevDaemon(join(repo, 'target', 'dev-daemon', exe));
  stageSpeechHelper([join(repo, 'target', 'dev-daemon')]);
  stageVmHelper([join(repo, 'target', 'dev-daemon')]);
  process.exit(0);
}

execFileSync(cargo, ['build', '--release', '--locked', '-p', 'nekkod'], { cwd: repo, stdio: 'inherit' });

const built = join(repo, 'target', 'release', exe);
if (!existsSync(built)) {
  console.error(`expected ${built} after the build`);
  process.exit(1);
}

// A macOS development checkout can run this build from target/release
// (findDaemon), so sign it like the dev build before staging the copy. CI
// packages leave signing to electron-builder (after-pack.cjs, sign-mac.cjs).
if (!process.env.CI) signDevDaemon(built);

const dest = join(here, '..', 'resources', 'bin');
mkdirSync(dest, { recursive: true });
copyFileSync(built, join(dest, exe));
console.log(`staged ${exe} -> ${join(dest, exe)}`);
stageSpeechHelper([dirname(built), dest]);
if (!stageVmHelper([dirname(built), dest]) && process.platform === 'darwin' && process.arch === 'arm64' && !local) {
  console.error('nekko-vm could not be built: packaged builds need it for CI runners');
  process.exit(1);
}

// The decision-model runtime (ONNX Runtime, statically linked into nekkod) loads the CUDA
// provider libraries from next to the executable on a Linux build with `--features cuda`. The
// ort-sys build script copies them into target/release; ship whichever are there.
//
// Not DirectML.dll: nekkod delay-loads it (crates/nekkod/build.rs) and only on a machine that
// runs a decision model, from Windows itself when it is new enough or from a copy the host
// downloads then. An older staging run may have left one here; it would be packed, so clear it.
rmSync(join(dest, 'DirectML.dll'), { force: true });
//
// PDFium (crates/nekko-docs/build.rs) sits there too: nekkod reads attached PDFs with it.
const sidecar = /^(lib)?(onnxruntime[^/\\]*|pdfium)\.(dll|so(\.\d+)*|dylib)$/;
for (const name of readdirSync(dirname(built))) {
  if (sidecar.test(name)) {
    copyFileSync(join(dirname(built), name), join(dest, name));
    console.log(`staged ${name}`);
  }
}

// Linux: the installer card the AppImage's first run hands over to
// (src/main/linuxSetup.ts, crates/nekko-setup). Windows and macOS ship it
// outside the app instead (scripts/setup-card.cjs).
if (process.platform === 'linux') {
  const { buildSetup } = createRequire(import.meta.url)('./setup-card.cjs');
  copyFileSync(buildSetup(), join(dest, 'nekko-setup'));
  console.log(`staged nekko-setup -> ${join(dest, 'nekko-setup')}`);
}

// The Visual C++ runtime nekkod imports, app-local, so a PC without the redistributable still
// starts it (scripts/vc-runtime.mjs). The host also copies these into llama.cpp builds.
if (process.platform === 'win32') {
  try {
    copyVcRuntime(dest);
  } catch (e) {
    if (!local) {
      console.error(e.message);
      process.exit(1);
    }
    console.warn(`${e.message}; this local build relies on the Visual C++ runtime Windows already has.`);
  }
}
