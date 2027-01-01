// Companion to the browser speed contract. This fixture needs desktop Electron.
process.env.NEKKO_LAYOUT_SANDBOX = 'revisit-sandbox.cjs';
process.env.NEKKO_REVISIT_STRESS = '1';
process.env.NEKKO_TEST_LABEL = `automations-${process.pid}`;
await import('../../apps/desktop/scripts/layout-evidence-integration.cjs');
