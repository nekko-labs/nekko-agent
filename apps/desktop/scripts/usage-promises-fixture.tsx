import React from 'react';
import { createRoot } from 'react-dom/client';
import { UsageReportsSection } from '../src/renderer/components/UsageReports.js';
import '../src/renderer/styles.css';

// Settings > General > Help improve Nekko Agent, reports on, with the promises
// it shows (the onboarding step shows the same list). Synthetic bridge only.
// Run: NEKKO_LAYOUT_FIXTURE=usage-promises-fixture.tsx NEKKO_LAYOUT_SANDBOX=usage-promises-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs

const bridge: Record<string, unknown> = {
  telemetryStatus: async () => ({ configured: true }),
  cloudStatus: async () => ({ signedIn: false }),
};
Object.assign(window, {
  nekko: new Proxy(bridge, { get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => null) }),
});
const settings = { telemetry: { enabled: true, installId: '7f3a90c2-1b4d-4e5f-8a9b-0c1d2e3f4a5b', terms: 2 } } as never;
createRoot(document.getElementById('root')!).render(
  <main className="bg-paper min-h-screen p-6 text-ink" style={{ maxWidth: 760 }} data-usage-promises>
    <UsageReportsSection settings={settings} update={() => {}} />
  </main>,
);
