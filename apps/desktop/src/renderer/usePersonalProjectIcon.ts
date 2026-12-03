import { useEffect, useSyncExternalStore } from 'react';
import type { NekkoApi, PersonalProjectIcons, PersonalProjectIconScope } from '@nekko-agent/shared';

type Api = Pick<NekkoApi, 'cloudStatus' | 'onCloudStatus' | 'getPersonalProjectIcons' | 'setPersonalProjectIcon' | 'getWorkspaceProjectKey'>;
type View = { scope: PersonalProjectIconScope | null; icons: PersonalProjectIcons['icons'] | null };
const empty: View = { scope: null, icons: null };

/** One account-scoped subscription per window, not one cloud request per row. */
export function createPersonalProjectIconStore(getApi: () => Api | undefined) {
  let view = empty;
  let run = 0;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: View) => {
    view = next;
    for (const listener of listeners) listener();
  };
  const watch = () => {
    const api = getApi();
    if (!api?.getPersonalProjectIcons) return undefined;
    const owner = ++run;
    let statusEvents = 0;
    const install = (scope: PersonalProjectIconScope | null) => {
      if (run !== owner) return;
      const before = view.scope;
      if ((!before && !scope) || (before?.accountId === scope?.accountId && before?.version === scope?.version)) return;
      // On sign-out/account switch immediately hide the previous account's icons.
      publish({ scope, icons: before?.accountId === scope?.accountId ? view.icons : null });
      if (!scope) return;
      void api.getPersonalProjectIcons().then((next) => {
        if (run === owner && next && view.scope === scope && next.accountId === scope.accountId && next.version >= scope.version) {
          publish({ scope: next, icons: next.icons });
        }
      }).catch(() => { /* Repo icon remains available while the daemon is unreachable. */ });
    };
    const off = api.onCloudStatus?.((status) => { statusEvents++; install(status.projectIcons ?? null); });
    void api.cloudStatus?.().then((status) => {
      if (!statusEvents) install(status.projectIcons ?? null);
    }).catch(() => {});
    return () => { ++run; off?.(); view = empty; };
  };
  return {
    read: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) stop = watch();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { stop?.(); stop = undefined; }
      };
    },
    async save(account: string, projectKey: string, dataUrl: string | null) {
      const api = getApi();
      if (!api?.setPersonalProjectIcon || view.scope?.accountId !== account) throw new Error('The Nekko Cloud account changed. Try again.');
      const owner = run;
      const next = await api.setPersonalProjectIcon(account, projectKey, dataUrl);
      if (run === owner && view.scope?.accountId === account && next.accountId === account && next.version >= view.scope.version) {
        publish({ scope: next, icons: next.icons });
      }
    },
  };
}

const api = () => typeof window === 'undefined' ? undefined : window.nekko;
const store = createPersonalProjectIconStore(api);
const keys = new Map<string, string | null>();
const pendingKeys = new Set<string>();
const keyListeners = new Set<() => void>();
const subscribeKeys = (listener: () => void) => {
  keyListeners.add(listener);
  return () => { keyListeners.delete(listener); };
};
const readEmpty = () => empty;
const readNoKey = () => undefined;

/** A saved local folder can resolve its key lazily. A remote row passes only its retained key. */
export function usePersonalProjectIcon(projectKey?: string | null, localWorkspaceId?: string) {
  const state = useSyncExternalStore(store.subscribe, store.read, readEmpty);
  const localKey = useSyncExternalStore(subscribeKeys, () => localWorkspaceId ? keys.get(localWorkspaceId) : undefined, readNoKey);
  useEffect(() => {
    if (projectKey || !localWorkspaceId || !state.scope || keys.has(localWorkspaceId) || pendingKeys.has(localWorkspaceId)) return;
    const bridge = api();
    if (!bridge?.getWorkspaceProjectKey) return;
    pendingKeys.add(localWorkspaceId);
    void bridge.getWorkspaceProjectKey(localWorkspaceId).then((key) => {
      if (key) keys.set(localWorkspaceId, key);
      for (const listener of keyListeners) listener();
    }).catch(() => {}).finally(() => { pendingKeys.delete(localWorkspaceId); });
  }, [projectKey, localWorkspaceId, state.scope?.accountId]);
  const key = projectKey ?? localKey;
  const account = state.scope?.accountId;
  return {
    projectKey: key ?? null,
    dataUrl: key && state.icons && Object.hasOwn(state.icons, key) ? state.icons[key] : null,
    accountId: account ?? null,
    signedIn: !!account,
    canEdit: !!(account && key),
    /** Pass a normalized PNG, or null to go back to the repo icon/pattern. */
    setIcon: async (pngDataUrl: string | null) => {
      if (!account || !key) throw new Error('Sign in and select a project to set a personal icon.');
      await store.save(account, key, pngDataUrl);
    },
  };
}
