import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { connectorOnPlatform, personalConnectors } from '@nekko-agent/shared';

// On a Mac's desktop shell.
vi.mock('../hostPlatform.js', () => ({ hostPlatform: 'darwin' }));
const { ConnectorGrid, canConnect } = await import('./ConnectorGrid.js');

describe('Apple Notes and Reminders', () => {
  it('are Mac only', () => {
    expect(connectorOnPlatform('applenotes', 'darwin')).toBe(true);
    expect(connectorOnPlatform('applereminders', 'win32')).toBe(false);
    expect(connectorOnPlatform('applenotes', undefined)).toBe(false);
    expect(connectorOnPlatform('linear', 'win32')).toBe(true);
  });

  it('are a notes app and a to-do app', () => {
    expect(personalConnectors('notes')).toContain('applenotes');
    expect(personalConnectors('todos')).toContain('applereminders');
  });

  it('show on a Mac with no key to paste', () => {
    const html = renderToStaticMarkup(<ConnectorGrid />);
    expect(html).toContain('data-connector="applenotes"');
    expect(html).toContain('data-connector="applereminders"');
    expect(canConnect('applenotes', '', {})).toBe(true);
    expect(canConnect('applereminders', '', {})).toBe(true);
  });
});
