import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function pin(path, declaration) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const version = source.match(new RegExp(`${declaration} = "(\\d+\\.\\d+\\.\\d+)"`))?.[1];
  assert.ok(version, `Expected a pinned stable Codex version in ${path}`);
  return version;
}

test('ChatGPT catalog pins agree across desktop and phones and meet the known Astra gate', () => {
  const desktop = pin('crates/nekko-agent/src/providers/chatgpt.rs', 'CODEX_CLIENT_VERSION: &str');
  assert.equal(pin('apps/ios/Protocol/Sources/NekkoKit/PhoneProviders.swift', 'codexClientVersion'), desktop, 'iOS pin');
  assert.equal(pin('apps/android/protocol/src/main/kotlin/com/nekko/protocol/PhoneProviders.kt', 'CODEX_CLIENT_VERSION'), desktop, 'Android pin');

  // OpenAI Codex models-manager/models.json: gpt-6.3-astra minimal_client_version.
  const floor = '0.177.0';
  const [major, minor, patch] = desktop.split('.').map(Number);
  const [minMajor, minMinor, minPatch] = floor.split('.').map(Number);
  assert.ok(major > minMajor || (major === minMajor && (minor > minMinor || (minor === minMinor && patch >= minPatch))),
    `Catalog pin ${desktop} must meet the upstream gate ${floor}`);
});
