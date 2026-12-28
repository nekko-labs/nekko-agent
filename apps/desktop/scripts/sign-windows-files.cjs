// Signs the Windows program files electron-builder leaves alone.
//
// electron-builder signs the .exe files. Electron's own libraries (ffmpeg.dll,
// vulkan-1.dll, ...) and pdfium.dll arrive unsigned, and the Microsoft Store
// refuses an app with any unsigned program file in it. `win.signExts` cannot
// do this: its exclusions never apply to a file ".dll" already matched, so it
// would sign over Microsoft's signature on msvcp140.dll and the others. This
// goes by what each file carries instead, so a library a later Electron adds
// is covered too.
//
// after-pack.cjs calls signUnsigned; the release's "Verify the signed
// installer" step runs this file to list what is still unsigned:
//   node sign-windows-files.cjs <folder>
const { closeSync, openSync, readdirSync, readSync } = require('node:fs');
const { join } = require('node:path');

/** Whether a file carries a signature: null when it is not a Windows program file. */
function signatureState(file) {
  const fd = openSync(file, 'r');
  try {
    const read = (length, position) => {
      const bytes = Buffer.alloc(length);
      return readSync(fd, bytes, 0, length, position) === length ? bytes : null;
    };
    const dos = read(64, 0);
    if (!dos || dos.toString('latin1', 0, 2) !== 'MZ') return null;
    const pe = dos.readUInt32LE(0x3c);
    // Signature, file header, then the optional header, whose magic says where
    // its data directories start: 96 bytes in for 32-bit, 112 for 64-bit.
    const head = read(26, pe);
    if (!head || head.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const optional = pe + 24;
    const directories = optional + (head.readUInt16LE(24) === 0x20b ? 112 : 96);
    // The count sits just before them; the certificate table is the fifth entry.
    const count = read(4, directories - 4);
    const table = read(8, directories + 4 * 8);
    if (!count || !table || count.readUInt32LE(0) < 5) return { signed: false };
    return { signed: table.readUInt32LE(0) > 0 && table.readUInt32LE(4) > 0 };
  } finally {
    closeSync(fd);
  }
}

/** Every Windows program file under a folder that carries no signature. */
function unsignedFiles(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => signatureState(file)?.signed === false)
    .sort();
}

/**
 * afterPack, Windows: sign each unsigned library with the same call
 * electron-builder signs the .exe files with. Those stay its own: it still
 * edits NekkoAgent.exe after this hook, which would break a signature. A build
 * with no certificate signs nothing here, as everywhere else.
 */
async function signUnsigned(context) {
  for (const file of unsignedFiles(context.appOutDir)) {
    if (!file.toLowerCase().endsWith('.exe')) await context.packager.signIf(file);
  }
}

module.exports = { signatureState, unsignedFiles, signUnsigned };

if (require.main === module) {
  const folder = process.argv[2];
  if (!folder) throw new Error('usage: node sign-windows-files.cjs <folder>');
  const unsigned = unsignedFiles(folder);
  for (const file of unsigned) console.error(`Not signed: ${file}`);
  process.exitCode = unsigned.length ? 1 : 0;
}
