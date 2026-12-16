// Talks to Nekko from a plugin's frame. The app sends a port once the page has
// loaded; every call goes through it as { id, method, params } and comes back
// as { id, result } or { id, error }. The app's look arrives the same way and
// is set as CSS variables on the page (--paper, --ink, --accent, ...).
// A chat.footer panel also gets the chat it sits under: window.nekkoBridge.chatId
// (null when there is none) and window.nekkoBridge.chatStore, its own data per chat.
// Load it with a plain <script src="nekko-bridge.js"> before your own scripts:
// it sets window.nekkoBridge.
(() => {
  let port = null;
  let nextId = 1;
  const pending = new Map();
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));
  const themeListeners = new Set();
  // Only a chat.footer panel's handshake carries chatId, so chatPanel tells it apart.
  let chatPanel = false;
  let chatId = null;
  const chatListeners = new Set();

  function setChat(next) {
    if (next === chatId) return;
    chatId = next;
    for (const listener of chatListeners) listener(chatId);
  }

  function call(method, params) {
    return ready.then(
      () =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          port.postMessage({ id, method, params });
        }),
    );
  }

  // The chat store answers for the chat the panel sits under, so it needs a chat.footer panel with a chat open.
  async function chatCall(method, params) {
    await ready;
    if (!chatPanel) throw new Error("chatStore works only in a chat.footer panel");
    if (chatId === null) throw new Error("this panel has no chat (incognito, or none open)");
    return call(method, params);
  }

  function applyTheme(theme) {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.theme = theme.mode;
    for (const [name, value] of Object.entries(theme.vars ?? {})) root.style.setProperty(name, value);
    for (const listener of themeListeners) listener(theme);
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (port || !data || data.type !== "nekko-bridge" || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = (message) => {
      const reply = message.data;
      if (reply?.type === "theme") return applyTheme(reply.theme);
      if (reply?.type === "chat") return setChat(reply.chatId ?? null);
      const waiting = pending.get(reply?.id);
      if (!waiting) return;
      pending.delete(reply.id);
      if (reply.error) waiting.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
      else waiting.resolve(reply.result);
    };
    if ("chatId" in data) {
      chatPanel = true;
      chatId = data.chatId ?? null;
    }
    applyTheme(data.theme);
    markReady(data.theme);
  });

  window.nekkoBridge = {
    /** Resolves with the app's look once Nekko has connected. */
    ready,
    /** Calls a bridge method, like "ui.toast" or "chats.list". Rejects when it is refused or fails. */
    call,
    /** Runs `listener` whenever the app's look changes. */
    onTheme(listener) {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    /** The chat this panel sits under (chat.footer only): its id, or null when there is none. Updates when the chat changes. */
    get chatId() {
      return chatId;
    },
    /** Runs `listener(chatId)` whenever the chat changes (chat.footer only). */
    onChat(listener) {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
    /** The panel's own data for its chat (chat.footer only). Setting null deletes the key. */
    chatStore: {
      get: (key) => chatCall("chatStore.get", { key }),
      set: (key, value) => chatCall("chatStore.set", { key, value: value ?? null }),
      delete: (key) => chatCall("chatStore.delete", { key }),
      keys: () => chatCall("chatStore.keys", {}),
    },
  };
})();
