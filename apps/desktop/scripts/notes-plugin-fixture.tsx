// The Notes plugin's strip under a chat's message box (plugins/notes): the real
// chat footer slot (PluginSlot), the real panel frame and bridge (ModFrame,
// bridge.ts, handlers.ts), and the plugin's own page served from plugins/notes by
// notes-plugin-sandbox.cjs. Only the host's window.nekko is stood in: the chat
// store lives in localStorage here, where the app's engine keeps it in the
// plugin's data folder. Synthetic notes only; no host, no credentials, no network.
(window as any).nekkoChrome = { platform: 'darwin', titleBarHeight: 0 };

const plugin = 'nekko.notes';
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

// Chat A holds three notes; chat B is empty.
write('chatA', {
  'notes-1': [
    { id: 'n1', title: 'Buy oat milk', body: 'The unsweetened one, two cartons.' },
    { id: 'n2', title: 'Call the dentist', body: '' },
    { id: 'n3', title: 'Send the draft to Priya', body: 'Before Thursday. Mention the new appendix.' },
  ],
});

Promise.all([
  import('react'),
  import('react-dom/client'),
  import('../src/renderer/mods/PluginSlot'),
  import('../src/renderer/store'),
]).then(([React, { createRoot }, { PluginSlot }, { useStore }]) => {
  const surface = {
    id: `${plugin}:chat-notes`, kind: 'panel', label: 'Notes', slots: ['chat.footer'], platforms: ['desktop'], entry: 'panel/index.html',
    from: { plugin, name: 'Notes', version: '1.0.0', level: 'mod', verified: false },
  };
  // Notes asks for no permissions, and it is the one panel in the footer.
  useStore.setState({ pluginGrants: { [plugin]: [] }, pluginSurfaces: [surface] } as never);

  function Fixture() {
    const [chat, setChat] = React.useState('chatA');
    const [on, setOn] = React.useState(true);
    (window as any).fixture = { setChat, setOn };
    React.useEffect(() => {
      useStore.setState({ pluginSurfaces: on ? [surface] : [] } as never);
    }, [on]);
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
