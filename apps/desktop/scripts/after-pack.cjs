// electron-builder afterPack hook.
//
// Ad-hoc signing is the *fallback* for unsigned builds. An unsigned arm64 app
// won't launch at all ("app is damaged"), so a local `npm run dist` with no
// certificate still needs a signature of some kind to be testable.
//
// When a real Developer ID certificate is present (CSC_LINK, set by the
// release workflow from the org signing secrets), electron-builder does the
// signing itself — properly, with the hardened runtime and entitlements, and
// then notarizes. Ad-hoc signing here would just be overwritten, and `--deep`
// is the wrong tool besides, so skip it.
//
// The unsigned path signs with no entitlements (nekko-vm aside), so the main
// executable's restricted ones and the provisioning profile never apply: a
// local build without CSC_LINK still launches, with no Touch ID passkeys.
//
// It also stages the disk image's "Install Nekko Agent.app" on that unsigned
// path (setup-card.cjs); a signed build does that in afterSign.
//
// On Windows it signs the program files electron-builder leaves unsigned
// (sign-windows-files.cjs). No-op on Linux.
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { vmEntitlements } = require('./sign-mac.cjs');
const { devSigningIdentity } = require('./dev-signing.cjs');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'win32') await require('./sign-windows-files.cjs').signUnsigned(context);
  if (context.electronPlatformName !== 'darwin') return;

  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    console.log('[after-pack] Developer ID cert present, leaving signing to electron-builder');
    return;
  }

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = join(context.appOutDir, appName);
  // The development identity when this Mac has one (dev-signing.cjs): the
  // Keychain then keeps its access-list answer from one local build to the
  // next (each rebuild still asks once for the partition list: dev-signing.cjs).
  const identity = devSigningIdentity() ?? '-';
  try {
    execFileSync('codesign', ['--deep', '--force', '--sign', identity, appPath], { stdio: 'inherit' });
    // --deep re-signed nekko-vm without its entitlement, which Virtualization
    // needs: sign it again with its own file, then reseal the app around it.
    const vm = join(appPath, 'Contents', 'Resources', 'bin', 'nekko-vm');
    if (existsSync(vm)) {
      execFileSync('codesign', ['--force', '--sign', identity, '--entitlements', vmEntitlements, vm], { stdio: 'inherit' });
      execFileSync('codesign', ['--force', '--sign', identity, appPath], { stdio: 'inherit' });
    }
    console.log(identity === '-' ? `[after-pack] ad-hoc signed ${appName} (unsigned build)` : `[after-pack] signed ${appName} with "${identity}" (development build)`);
  } catch (e) {
    console.warn(`[after-pack] ad-hoc signing failed (continuing): ${e.message}`);
  }
  // electron-builder fires afterSign only when it signed, so an unsigned build
  // stages the disk image's installer app (setup-card.cjs) here instead.
  await require('./setup-card.cjs').onMacSigned(context);
};
