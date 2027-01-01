const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { signatureState, unsignedFiles, signUnsigned } = require('./sign-windows-files.cjs');

/** The headers of a Windows program file, with or without a certificate table. */
function program({ signed, bits = 64 }) {
  const bytes = Buffer.alloc(1024);
  bytes.write('MZ', 0, 'latin1');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write('PE\0\0', 0x80, 'latin1');
  const optional = 0x80 + 24;
  bytes.writeUInt16LE(bits === 64 ? 0x20b : 0x10b, optional);
  const directories = optional + (bits === 64 ? 112 : 96);
  bytes.writeUInt32LE(16, directories - 4);
  if (signed) {
    bytes.writeUInt32LE(900, directories + 32);
    bytes.writeUInt32LE(100, directories + 36);
  }
  return bytes;
}

async function withApp(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-windows-'));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), bytes);
    }
    await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const app = {
  'NekkoAgent.exe': program({ signed: false }),
  'ffmpeg.dll': program({ signed: false }),
  'd3dcompiler_47.dll': program({ signed: true }),
  'resources/bin/pdfium.dll': program({ signed: false }),
  'resources/bin/old.dll': program({ signed: false, bits: 32 }),
  'resources/bin/msvcp140.dll': program({ signed: true, bits: 32 }),
  'resources/app.asar': Buffer.from('MZ is how this text happens to start, and it is not a program file at all, just text.'),
  'LICENSE.txt': Buffer.from('short'),
};

test('reads whether 64-bit and 32-bit program files are signed', () => withApp(app, (dir) => {
  const state = (name) => signatureState(path.join(dir, name));
  assert.deepEqual(state('ffmpeg.dll'), { signed: false });
  assert.deepEqual(state('d3dcompiler_47.dll'), { signed: true });
  assert.deepEqual(state('resources/bin/old.dll'), { signed: false });
  assert.deepEqual(state('resources/bin/msvcp140.dll'), { signed: true });
  assert.equal(state('resources/app.asar'), null);
  assert.equal(state('LICENSE.txt'), null);
}));

test('signs every unsigned library, and leaves signed ones and the .exe files alone', () => withApp(app, async (dir) => {
  const signed = [];
  await signUnsigned({ appOutDir: dir, packager: { signIf: async (file) => signed.push(path.relative(dir, file).replaceAll('\\', '/')) } });
  assert.deepEqual(signed.sort(), ['ffmpeg.dll', 'resources/bin/old.dll', 'resources/bin/pdfium.dll']);
}));

test('a signing failure stops the build', () => withApp(app, (dir) =>
  assert.rejects(signUnsigned({ appOutDir: dir, packager: { signIf: async () => { throw new Error('no answer from Azure'); } } }), /no answer from Azure/)));

test('the release check names what is unsigned and fails, and passes once nothing is', () => withApp(app, (dir) => {
  const check = () => spawnSync(process.execPath, [path.join(__dirname, 'sign-windows-files.cjs'), dir], { encoding: 'utf8' });
  const before = check();
  assert.equal(before.status, 1);
  assert.match(before.stderr, /Not signed: .*pdfium\.dll/);
  assert.doesNotMatch(before.stderr, /d3dcompiler/);
  for (const file of unsignedFiles(dir)) fs.writeFileSync(file, program({ signed: true }));
  assert.equal(check().status, 0);
}));

test('after-pack signs them on Windows', () => {
  const hook = fs.readFileSync(path.join(__dirname, 'after-pack.cjs'), 'utf8');
  assert.match(hook, /electronPlatformName === 'win32'\) await require\('\.\/sign-windows-files\.cjs'\)\.signUnsigned\(context\)/);
});
