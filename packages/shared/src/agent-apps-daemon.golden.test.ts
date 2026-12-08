import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acpAgentApps } from './agent-apps.js';

/**
 * The daemon starts an ACP app from its own table (`crates/nekko-acp/src/catalog.rs`),
 * never from a command in a provider's settings (decision 0132). This keeps the
 * table and the catalog the UI reads from drifting apart.
 */
const rust = readFileSync(new URL('../../../crates/nekko-acp/src/catalog.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

interface Row {
  id: string;
  name: string;
  bin: string;
  command: string[];
  preview: boolean;
  unattended: string;
}

function rows(): Row[] {
  const out: Row[] = [];
  const re = /app!\("([^"]+)", "([^"]+)", "([^"]+)", \[([^\]]+)\], preview: (true|false), (\w+)\)/g;
  for (const m of rust.matchAll(re)) {
    out.push({
      id: m[1],
      name: m[2],
      bin: m[3],
      command: [...m[4].matchAll(/"([^"]+)"/g)].map((a) => a[1]),
      preview: m[5] === 'true',
      unattended: m[6],
    });
  }
  return out;
}

describe('the daemon\'s ACP app table', () => {
  it('lists every ACP app of the catalog, in order, with the same launch command', () => {
    const table = rows();
    const apps = acpAgentApps();
    expect(table.map((r) => r.id)).toEqual(apps.map((a) => a.id));
    for (const row of table) {
      const app = apps.find((a) => a.id === row.id)!;
      if (app.chat.kind !== 'acp') throw new Error('unreachable');
      expect(row.command, row.id).toEqual([...app.chat.command]);
      expect(row.name, row.id).toBe(app.name);
      expect(row.bin, row.id).toBe(app.bin);
      expect(row.preview, row.id).toBe(app.preview === true);
    }
  });

  it('refuses unattended turns for the apps billed on a consumer plan', () => {
    const refused = rows().filter((r) => r.unattended === 'Refused').map((r) => r.id);
    expect(refused).toEqual(['codex', 'copilot', 'antigravity']);
  });
});
