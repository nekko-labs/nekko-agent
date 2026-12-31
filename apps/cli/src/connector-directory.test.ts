import { CONNECTOR_CATALOG } from '@nekko-agent/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { connectors, searchConnectors } from './connector-directory.js';
import * as lib from './lib.js';
import { runCli } from './run.js';

afterEach(() => vi.restoreAllMocks());

it('lists each native account once, with the correct name', () => {
  expect(connectors.flatMap(r => r.native ? [r.native] : []).sort()).toEqual(CONNECTOR_CATALOG.map(c => c.kind).sort());
  for (const { kind, label } of CONNECTOR_CATALOG) expect(connectors.find(r => r.native === kind)?.name).toBe(label);
});

it('finds actions offline without opening a profile, and provides the same results as MCP', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const client = vi.spyOn(lib, 'getClient').mockImplementation(() => { throw new Error('unexpected connection'); });
  await runCli(['connectors', 'search', 'create', 'dashboard', '--json']);
  const result = JSON.parse(log.mock.calls[0][0]);
  expect(result).toEqual(searchConnectors({ query: 'create dashboard' }));
  expect(result.results[0].registry).toBe('com.posthog/mcp');
  await expect(runCli(['connectors', 'search', '--offset', '-1'])).rejects.toMatchObject({ exitCode: 2 });
  expect(client).not.toHaveBeenCalled();
});
