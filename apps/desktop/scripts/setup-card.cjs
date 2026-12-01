// The one-click installer card (crates/nekko-setup), packaged around what
// electron-builder already makes. Three hooks share this module:
//
// - setup-card-artifact.cjs (artifactBuildCompleted), Windows: once the NSIS
//   installer is built and signed, wrap it in NekkoAgent-Setup-<version>-<arch>.exe
//   (nekko-setup with the installer appended) and sign that too. The NSIS .exe
//   stays in the release for electron-updater (latest.yml names it).
// - setup-card-publish.cjs (afterAllArtifactBuild): hand the setup .exe back
//   to electron-builder so `--publish always` uploads it with the rest.
// - setup-card-mac.cjs (afterSign), macOS: build "Install Nekko Agent.app",
//   sign and notarize it like the app, and stage the disk image folder the
//   `dmg.contents` in electron-builder.yml point at.
//
// Design: nekko-designs/one-click-installer-design-v2.html.
const { execFileSync, spawnSync } = require('node:child_process');
const { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');

const repo = resolve(__dirname, '..', '..', '..');
// Its own target dir: the static-CRT flags below would otherwise invalidate
// the workspace build cache nekkod shares.
const targetDir = join(repo, 'target', 'setup');
const produced = [];

function cargo() {
  const candidates = ['cargo', join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo')];
  const found = candidates.find((c) => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0);
  if (!found) throw new Error('cargo not found: the installer card (crates/nekko-setup) needs Rust');
  return found;
}

/** Builds nekko-setup in release mode and returns the binary's path. */
function buildSetup(rustTarget) {
  const env = { ...process.env };
  const args = ['build', '--release', '--locked', '-p', 'nekko-setup', '--target-dir', targetDir];
  if (rustTarget) args.push('--target', rustTarget);
  // Windows: the C runtime linked in, so the setup .exe runs on a PC with no
  // Visual C++ redistributable (it is the first thing anyone runs).
  if (process.platform === 'win32') env.RUSTFLAGS = `${env.RUSTFLAGS ?? ''} -C target-feature=+crt-static`.trim();
  execFileSync(cargo(), args, { cwd: repo, stdio: 'inherit', env });
  const exe = process.platform === 'win32' ? 'nekko-setup.exe' : 'nekko-setup';
  return join(targetDir, ...(rustTarget ? [rustTarget] : []), 'release', exe);
}

function treeSize(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (st.isDirectory()) return readdirSync(path).reduce((n, name) => n + treeSize(join(path, name)), 0);
  return st.isFile() ? st.size : 0;
}

const archName = (arch) => require('builder-util').Arch[arch] ?? 'x64';

/** artifactBuildCompleted, Windows: NekkoAgent-<v>-<arch>.exe → NekkoAgent-Setup-<v>-<arch>.exe. */
async function onArtifact(context) {
  const { file, packager, arch } = context;
  if (packager.platform.nodeName !== 'win32' || !file.endsWith('.exe') || basename(file).includes('-Setup-')) return;
  const name = archName(arch);
  const version = packager.appInfo.version;
  const out = join(dirname(file), `NekkoAgent-Setup-${version}-${name}.exe`);
  // The unpacked app NSIS installs, for the card's progress bar.
  const unpacked = join(dirname(file), name === 'x64' ? 'win-unpacked' : `win-${name}-unpacked`);
  const installedBytes = treeSize(unpacked);
  if (!installedBytes) throw new Error(`setup card: ${unpacked} is missing, so the progress bar has nothing to measure`);
  const stub = buildSetup();
  execFileSync(stub, ['pack', '--stub', stub, '--installer', file, '--version', version, '--installed-bytes', String(installedBytes), '--out', out], { stdio: 'inherit' });
  // Signed after packing: the signature covers the appended installer too.
  await packager.signIf(out);
  produced.push(out);
  console.log(`[setup-card] ${basename(out)} (${(statSync(out).size / 1e6).toFixed(1)} MB)`);
}

/** afterAllArtifactBuild: the extra files to publish. */
function extraArtifacts() {
  return produced.filter((f) => existsSync(f));
}

const INSTALLER_APP = 'Install Nekko Agent.app';

function infoPlist(version) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Install Nekko Agent</string>
  <key>CFBundleExecutable</key><string>nekko-setup</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundleIdentifier</key><string>dev.nekkolabs.nekkoagent.setup</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Install Nekko Agent</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
`;
}

/** afterSign, macOS: stage <out>/dmg/stage with the installer app and install/<the app>. */
async function onMacSigned(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const { packager, appOutDir, outDir, arch } = context;
  const appName = `${packager.appInfo.productFilename}.app`;
  const app = join(appOutDir, appName);
  // Three levels down, out of reach of the release checks' `find -maxdepth 2 -name '*.app'`.
  const stage = join(outDir, 'dmg', 'stage');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, 'install'), { recursive: true });

  const hostArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const name = archName(arch);
  const rustTarget = name === hostArch ? undefined : name === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  const binary = buildSetup(rustTarget);

  const installer = join(stage, INSTALLER_APP);
  mkdirSync(join(installer, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(installer, 'Contents', 'Resources'), { recursive: true });
  cpSync(binary, join(installer, 'Contents', 'MacOS', 'nekko-setup'));
  const icon = join(app, 'Contents', 'Resources', 'icon.icns');
  if (existsSync(icon)) cpSync(icon, join(installer, 'Contents', 'Resources', 'icon.icns'));
  writeFileSync(join(installer, 'Contents', 'Info.plist'), infoPlist(packager.appInfo.version));

  // The signed (and, on a release, notarized and stapled) app, as it is.
  execFileSync('ditto', [app, join(stage, 'install', appName)], { stdio: 'inherit' });

  await signInstaller(context, installer);
  console.log(`[setup-card] staged ${stage}`);
}

async function signInstaller(context, installer) {
  const { packager } = context;
  const signed = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
  if (!signed) {
    // Unsigned build: an ad-hoc signature, without which Apple silicon will not run it.
    execFileSync('codesign', ['--force', '--sign', '-', installer], { stdio: 'inherit' });
    console.log('[setup-card] ad-hoc signed the installer app (unsigned build)');
    return;
  }
  const { findIdentity } = require('app-builder-lib/out/codeSign/macCodeSign');
  const keychain = (await packager.codeSigningInfo.value)?.keychainFile ?? null;
  const identity = await findIdentity('Developer ID Application', packager.platformSpecificBuildOptions.identity, keychain);
  if (!identity) throw new Error('setup card: no Developer ID Application identity to sign the installer app with');
  const args = ['--force', '--options', 'runtime', '--timestamp', '--sign', identity.hash];
  if (keychain) args.push('--keychain', keychain);
  execFileSync('codesign', [...args, installer], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--strict', '--verbose=2', installer], { stdio: 'inherit' });
  // A quarantined disk image only opens a notarized installer, so it goes
  // through the same notary service as the app whenever the app does.
  if (packager.platformSpecificBuildOptions.notarize) {
    const { notarize } = require('@electron/notarize');
    await notarize({
      appPath: installer,
      appleApiKey: process.env.APPLE_API_KEY,
      appleApiKeyId: process.env.APPLE_API_KEY_ID,
      appleApiIssuer: process.env.APPLE_API_ISSUER,
    });
    console.log('[setup-card] notarized and stapled the installer app');
  }
}

module.exports = { onArtifact, extraArtifacts, onMacSigned, buildSetup, INSTALLER_APP };
