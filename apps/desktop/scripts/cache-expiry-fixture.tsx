// The real prompt-cache chip, expired note and earlier-expiry divider (#5222)
// in each of their states, beside a stand-in reply and composer row. No bridge,
// engine or network: the components read only the props given here.
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/components/CacheExpiry')]).then(async ([React, { createRoot }, { CacheChip, CacheExpiredNote, CacheGapDivider }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const h = React.createElement;
  const now = Date.now();
  const model = 'claude-sonnet-4-5';
  const cache = (leftMs: number) => ({ providerId: 'claude', modelId: model, touchedAt: now + leftMs - 5 * 60_000, expiresAt: now + leftMs });
  const reply = h('div', { className: 'msg-ai text-sm text-ink' }, 'Done. The retry now backs off for 2, 4 and 8 seconds, and the test covers a server that never answers.');
  const prompt = (text: string) => h('div', { className: 'ml-auto w-fit max-w-[80%] rounded-2xl px-3 py-2 text-sm text-ink', style: { background: 'var(--surface-2)' } }, text);
  const row = (chip: React.ReactNode) => h('div', { className: 'composer-foot-row flex min-w-0 items-center gap-2 px-2 pb-2' },
    h('span', { className: 'lifted-chip flex h-7 items-center rounded-full px-3 text-xs text-ink-soft' }, 'nekko-agent'),
    h('div', { className: 'ml-auto flex items-center gap-2' }, chip, h('span', { className: 'flex h-6 items-center px-2 text-2xs tabular-nums text-ink-soft' }, '48.2k / 200k')));
  const frame = (label: string, ...children: React.ReactNode[]) => h('section', { className: 'flex min-w-0 flex-col gap-4 p-5', 'data-frame': label },
    h('p', { className: 'text-xs font-medium text-ink-faint' }, label), ...children);
  const noop = () => {};
  createRoot(document.getElementById('root')!).render(h('div', { className: 'grid grid-cols-1 gap-2 md:grid-cols-2', style: { background: 'var(--paper)', minHeight: '100%' } },
    frame('Warm: the chip counts down', reply, row(h(CacheChip, { cache: cache(222_000), tokens: 48_200 }))),
    frame('Last minute: warning tone', reply, row(h(CacheChip, { cache: cache(41_000), tokens: 48_200 }))),
    frame('Expired, long chat: suggests a new chat', reply, h(CacheExpiredNote, { cache: cache(-7 * 60_000), tokens: 48_200, conversationTokens: 41_000, onNewChat: noop, onSummarize: noop }), row(null)),
    frame('Expired, short chat: no suggestion', reply, h(CacheExpiredNote, { cache: cache(-7 * 60_000), tokens: 6_400, conversationTokens: 3_100, onNewChat: noop, onSummarize: noop }), row(null)),
    frame('Earlier expiry, kept in the transcript', reply, h(CacheGapDivider, { idleMs: 23 * 60_000 }), prompt('Now add the same backoff to the upload path.')),
  ));
  (window as any).cacheFixtureReady = true;
});
