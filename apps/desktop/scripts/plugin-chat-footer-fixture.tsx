// A chat-footer panel fixture (#5069): the real chat footer slot (PluginSlot),
// the real panel frame and bridge (ModFrame, bridge.ts, handlers.ts). Only the
// host's window.nekko is stood in: the chat store lives in localStorage here,
// where the app's engine keeps it in the plugin's data folder. Synthetic data
// only; no host, no credentials, no network.
(window as any).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };

const plugin = 'com.example.chatnotes';
const read = (chat: string): Record<string, unknown> => JSON.parse(localStorage.getItem(`fixture.chat:${plugin}:${chat}`) ?? '{}');
const write = (chat: string, data: Record<string, unknown>) => localStorage.setItem(`fixture.chat:${plugin}:${chat}`, JSON.stringify(data));
const stand = {
  pluginChatGet: async (_id: string, chat: string, key: string) => read(chat)[key] ?? null,
  pluginChatSet: async (_id: string, chat: string, key: string, value: unknown) => {
    const data = read(chat);
    if (value === null || value === undefined) delete data[key]; else data[key] = value;
    write(chat, data);
  },
  pluginChatDelete: async (_id: string, chat: string, key: string) => { const data = read(chat); delete data[key]; write(chat, data); },
  pluginChatKeys: async (_id: string, chat: string) => Object.keys(read(chat)).sort(),
};
(window as any).nekko = new Proxy(stand, {
  get: (target: any, key: string) => (key in target ? target[key] : String(key).startsWith('on') ? () => () => {} : async () => null),
});

Promise.all([
  import('react'),
  import('react-dom/client'),
  import('../src/renderer/mods/PluginSlot'),
  import('../src/renderer/store'),
]).then(([React, { createRoot }, { PluginSlot }, { useStore }]) => {
  const surface = {
    id: `${plugin}:notes`, kind: 'panel', label: 'Chat counter', slots: ['chat.footer'], platforms: ['desktop'], entry: 'ui/chat-counter.html',
    from: { plugin, name: 'Chat counter (fixture)', version: '0.0.0', level: 'mod', verified: false },
  };
  // The panel may run (no permissions needed for its chat store), and it is the one panel in the footer.
  useStore.setState({ pluginGrants: { [plugin]: [] }, pluginSurfaces: [surface] } as never);

  function Fixture() {
    const [chat, setChat] = React.useState('chatA');
    (window as any).fixture = { setChat };
    const box = { border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px', color: 'var(--ink-faint)', background: 'var(--surface)' };
    return (
      <main style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--paper)', color: 'var(--ink)', fontFamily: 'system-ui, sans-serif' }}>
        <header style={{ display: 'flex', gap: 8, padding: 12 }}>
          <button type="button" data-chat="chatA" onClick={() => setChat('chatA')} style={{ padding: '4px 10px' }}>Chat A</button>
          <button type="button" data-chat="chatB" onClick={() => setChat('chatB')} style={{ padding: '4px 10px' }}>Chat B</button>
        </header>
        <div style={{ flex: 1, padding: '0 16px', color: 'var(--ink-soft)', fontSize: 14 }}>Showing {chat === 'chatA' ? 'chat A' : 'chat B'}.</div>
        <div style={{ padding: '0 16px 8px' }}><div style={box}>Message box</div></div>
        <PluginSlot slot="chat.footer" height={160} className="shrink-0 px-4 pb-2" chatId={chat} />
      </main>
    );
  }
  createRoot(document.getElementById('root')!).render(<Fixture />);
});
