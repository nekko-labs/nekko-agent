// The one renderer entry the end-to-end suite builds. Each scenario installs a
// synthetic window.nekko and mounts real renderer views; none reaches a host,
// daemon or network.
function load(name: string): Promise<unknown> {
  // An explicit switch: the name from the URL only ever picks a fixed import.
  switch (name) {
    case 'command-center': return import('../scripts/command-center-fixture');
    case 'chat-finder': return import('./scenarios/chat-finder');
    case 'model-picker': return import('./scenarios/model-picker');
    case 'config-panel': return import('./scenarios/config-panel');
    case 'whats-new': return import('./scenarios/whats-new');
    case 'update-prompts': return import('./scenarios/update-prompts');
    case 'skills-marketplace': return import('./scenarios/skills-marketplace');
    // The same Marketplace with its default shelf in the state a fresh install had before the
    // daily index: waiting for Load (the "before" capture of the shelves change).
    case 'skills-marketplace-load':
      (window as unknown as { __shelfMode?: string }).__shelfMode = 'load';
      return import('./scenarios/skills-marketplace');
    default: return Promise.reject(new Error(`Unknown e2e scenario "${name}"`));
  }
}

load(new URLSearchParams(location.search).get('scenario') ?? '').catch((error) => {
  document.body.dataset.e2eError = String(error);
  throw error;
});
