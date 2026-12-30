// Offline only. Supply a reviewed Hypergate checkout. Never download code during install or build.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [checkout, mode] = process.argv.slice(2);
if (!checkout || !['--check', '--sync'].includes(mode)) throw Error('Usage: node scripts/sync-connector-directory.mjs <hypergate checkout> --check|--sync');
const target = new URL('../apps/cli/src/connector-directory.ts', import.meta.url);
const source = readFileSync(resolve(checkout, 'packages/core/src/connector-directory.ts'), 'utf8').replaceAll('\r\n', '\n');
if (mode === '--sync') writeFileSync(target, source);
if (readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== source) throw Error('Shared connector directory differs from Hypergate. Review changes before running --sync.');
console.log('Connector directory matches Hypergate.');
