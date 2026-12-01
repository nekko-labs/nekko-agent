// Real EngineUpdateStatus with synthetic finished jobs, no engine or external effects.
(window as any).nekko = { engineCancelDownload: async () => {}, engineDismissDownload: async () => {} };
Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/components/engine/EngineUpdateStatus')]).then(async ([React, { createRoot }, { EngineUpdateStatus }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  document.body.style.background = 'var(--paper)';
  const job = (id: string, label: string, state: string, message?: string) => ({ id, label, state, message, receivedBytes: 0, totalBytes: 0 });
  const runtimeJobs = [job('a', 'llama.cpp b12658 (cuda)', 'done'), job('b', 'llama.cpp b12658 (vulkan)', 'failed', 'Checksum did not match.'), job('c', 'llama.cpp b12658 (cpu)', 'cancelled')] as any;
  createRoot(document.getElementById('root')!).render(
    React.createElement('div', { style: { padding: 24, width: 460 } }, React.createElement(EngineUpdateStatus, { download: { active: false, runtimeJobs }, onChanged: () => {} })),
  );
  (window as any).engineFixtureReady = true;
});
