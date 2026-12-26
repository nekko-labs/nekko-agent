import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServiceManagementView, phoneManagementPatch } from './ServiceManagement.js';

const props = { status: { agentRunning: true, modelRunning: false, modelAvailable: false }, version: '1.2.3', confirming: false,
  busy: false, error: '', notice: '', manageFromPhone: false, onManageFromPhone: vi.fn(), onAsk: vi.fn(), onCancel: vi.fn(), onRestart: vi.fn() };

describe('service management', () => {
  it('writes only the independent phone opt-in', () => {
    expect(phoneManagementPatch(true)).toEqual({ manageServiceFromPhone: true });
    expect(phoneManagementPatch(false)).toEqual({ manageServiceFromPhone: false });
    const tree = ServiceManagementView({ ...props, supported: true });
    const elements: React.ReactElement<Record<string, any>>[] = [];
    const walk = (node: React.ReactNode) => React.Children.forEach(node, child => { if (React.isValidElement<Record<string, any>>(child)) { elements.push(child); walk(child.props.children); } });
    walk(tree);
    elements.find(e => e.props.title === 'Manage service from phone')!.props.control.props.onChange(true);
    expect(props.onManageFromPhone).toHaveBeenCalledWith(true);
  });
  it('explains Local Web UI limitations and offers no restart', () => {
    const html = renderToStaticMarkup(<ServiceManagementView {...props} supported={false} />);
    expect(html).toContain('not supported from the Local Web UI');
    expect(html).not.toContain('Restart service</button>');
  });
  it('allows local restart with phone opt-in off and requires confirmation', () => {
    const initial = renderToStaticMarkup(<ServiceManagementView {...props} supported status={null} />);
    expect(initial).toContain('Restart service');
    expect(initial).not.toContain('Confirm restart');
    expect(renderToStaticMarkup(<ServiceManagementView {...props} supported confirming />)).toContain('Your computer will not restart');
  });
  it('leaves updating to the Updates panel', () => {
    expect(renderToStaticMarkup(<ServiceManagementView {...props} supported />)).not.toMatch(/Check for updates|Install update/);
  });
});
