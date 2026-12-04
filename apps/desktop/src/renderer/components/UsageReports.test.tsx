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

  it('asks people who agreed to the older terms to accept the updated reports, and nobody else', () => {
    const id = '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b';
    expect(render({ enabled: true, installId: id })).toContain('data-testid="telemetry-terms"');
    expect(render({ enabled: true, installId: id })).toContain('Accept the updated reports');
    expect(render({ enabled: true, installId: id, terms: 2 })).not.toContain('data-testid="telemetry-terms"');
    expect(render({ enabled: false })).not.toContain('data-testid="telemetry-terms"');
  });

  it('never calls the reports anonymous, and says they never hold your content', () => {
    const html = render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b', terms: 2 });
    expect(html).not.toMatch(/anonymous/i);
    expect(html).toContain('Never your chats, prompts, files, folder names or model replies.');
  });

  it('leaves the account link off unless it was chosen', () => {
    const toggle = (html: string) => /<[^>]*aria-label="Link reports to my Nekko Cloud account"[^>]*>/.exec(html)?.[0] ?? '';
    expect(toggle(render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b' }))).toContain('aria-checked="false"');
    expect(toggle(render({ enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b', linkAccount: true }))).toContain('aria-checked="true"');
  });
});
