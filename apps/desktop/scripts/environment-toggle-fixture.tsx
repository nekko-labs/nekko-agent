// The composer's Environment menu with synthetic folders and repositories only
// (no host or user data): a chat in one folder and a cloned repository, a
// second folder saved but not in it, and GitHub connected. The repository list
// answers after a delay so its loading state can be captured.
window.addEventListener('error', event => console.error(event.error?.stack || event.message));
const noop = () => () => {};
const chat: { workspaceId?: string; supportingWorkspaceIds: string[] } = { workspaceId: 'a', supportingWorkspaceIds: ['r'] };
const session = () => ({ id: 's', title: 'Fixture chat', messages: [], ...chat });
const repo = (fullName: string, description: string, priv = false) => ({
  provider: 'github', id: fullName, fullName, cloneUrl: `https://github.com/${fullName}.git`, webUrl: '', defaultBranch: 'main', private: priv, description, updatedAt: '',
});
(window as any).releaseRepos = () => {};
(window as any).nekko = new Proxy({
  setSessionWorkspace: async (_id: string, wid?: string) => { chat.workspaceId = wid; return session(); },
  setSessionSupportingWorkspaces: async (_id: string, ids: string[]) => { chat.supportingWorkspaceIds = ids.filter((x) => x !== chat.workspaceId); return session(); },
  getSession: async () => session(),
  listRepos: () => new Promise((resolve) => {
    (window as any).releaseRepos = () => resolve({
      repos: [repo('acme/web', 'The marketing site'), repo('acme/api', 'Billing and accounts API', true), repo('acme/mobile', 'iPhone and Android apps', true), repo('acme/design', 'Tokens and icons')],
      providers: [{ kind: 'github' }],
    });
  }),
}, { get(target, key: string) { return key in target ? target[key as keyof typeof target] : key.startsWith('on') ? noop : async () => null; } });

Promise.all([import('react'), import('react-dom/client'), import('../src/renderer/store'), import('../src/renderer/components/FolderPicker')]).then(async ([React, { createRoot }, { useStore }, { FolderPicker }]) => {
  await import('@fontsource-variable/geist');
  await import('@fontsource-variable/geist-mono');
  await import('../src/renderer/styles.css');
  const settings = {
    workspaces: [
      { id: 'a', name: 'acme-app', path: 'C:\\Users\\dev\\code\\acme-app', addedAt: 0 },
      { id: 'b', name: 'shared-ui', path: 'C:\\Users\\dev\\code\\shared-ui', addedAt: 0 },
      { id: 'r', name: 'web', path: 'C:\\Users\\dev\\nekko-repos\\acme\\web', addedAt: 0, repo: { provider: 'github', fullName: 'acme/web' } },
    ],
    connectors: [{ kind: 'github', connected: true, token: 'fixture' }],
    providers: [], showTips: false, theme: 'dark', themePreset: 'x-plum-dark',
  };
  useStore.setState({
    sessions: [session()], sessionsLoaded: true, settings,
    refreshSessions: async () => { useStore.setState({ sessions: [session()] } as any); },
    refreshSettings: async () => {}, setActiveProject: () => {},
  } as any);
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.preset = 'x-plum-dark';
  function Host() {
    const [s, setS] = React.useState<any>(session());
    return (
      <main style={{ height: '100vh', display: 'flex', alignItems: 'flex-end', padding: 16, background: 'var(--paper)', color: 'var(--ink)' }}>
        <div data-fixture-composer style={{ display: 'flex' }}><FolderPicker sessionId="s" session={s} onChange={setS} selectedSummary /></div>
      </main>
    );
  }
  createRoot(document.getElementById('root')!).render(<Host />);
});
