import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { SystemPermissionAsk } from '@nekko-agent/shared';
import { ApprovalBar } from './ApprovalBar.js';

const render = (ask: Partial<SystemPermissionAsk>, input: Record<string, unknown> = { command: 'osascript -e x' }) => renderToStaticMarkup(
  <ApprovalBar docked approval={{ call: { id: 'c1', name: 'bash', input }, reason: 'r', severity: 'medium', systemPermission: { kind: 'control_app', phase: 'ask', app: 'Pages', ...ask } }} onDecide={vi.fn()} />,
);

it('asks for one app, says it covers every chat, and never offers to allow all', () => {
  const html = render({});
  expect(html).toContain('Let Nekko Agent control Pages?');
  expect(html).toContain('on hold until you answer');
  expect(html).toContain('This covers every chat');
  expect(html).toContain('Show command');
  expect(html).toContain('>Allow<');
  expect(html).not.toContain('Allow all');
});

it('shows the agent’s own reason and no command when it asked ahead', () => {
  const html = render({ reason: 'To export the contract as a PDF.' }, { app: 'Pages' });
  expect(html).toContain('To export the contract as a PDF.');
  expect(html).not.toContain('Show command');
});

it('leaves the yes to macOS while its window is up', () => {
  const html = render({ phase: 'macos' });
  expect(html).toContain('Answer the macOS window');
  expect(html).toContain('Not now');
  expect(html).not.toContain('>Allow<');
});

it('offers System Settings once macOS will not ask again', () => {
  for (const phase of ['off', 'settings'] as const) expect(render({ phase })).toContain('>Open System Settings<');
});
