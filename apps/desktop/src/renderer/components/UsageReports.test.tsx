import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppSettings } from '@nekko-agent/shared';
import { UsageReportsSection } from './UsageReports.js';

const render = (telemetry: AppSettings['telemetry']) =>
  renderToStaticMarkup(<UsageReportsSection settings={{ telemetry } as AppSettings} update={() => {}} />);

describe('Settings > Help improve Nekko Agent', () => {
  it('shows the support code and the separate account link only while reports are on', () => {
    const on = render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(on).toContain('7F3A9-0C21B');
    expect(on).toContain('data-testid="link-account"');
    expect(on).toContain('Link reports to my Nekko Cloud account');

    const off = render({ enabled: false });
    expect(off).not.toContain('data-testid="support-code"');
    expect(off).not.toContain('data-testid="link-account"');
  });

  it('leaves the account link off unless it was chosen', () => {
    const toggle = (html: string) => /<[^>]*aria-label="Link reports to my Nekko Cloud account"[^>]*>/.exec(html)?.[0] ?? '';
    expect(toggle(render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b' }))).toContain('aria-checked="false"');
    expect(toggle(render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b', linkAccount: true }))).toContain('aria-checked="true"');
  });
});
