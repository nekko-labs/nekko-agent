// This gate must exercise the native driver, even in a benchmarking shell.
// The standalone runner still accepts the explicit Playwright comparison mode.
delete process.env.NEKKO_BENCH_DRIVER;
await import('../../../scripts/agent-browser-native-smoke.mjs');
