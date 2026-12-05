import type { ConnectorChatDefault, ConnectorKind, ConnectorResource } from '@nekko-agent/shared';
import { useStore } from './store.js';

export const CONNECTOR_DEFAULT_LIMIT = 5;
export const CONNECTOR_EXCERPT_LIMIT = 1000;

function excerpt(text: string, limit: number): string {
  // A cap in UTF-16 code units that also leaves a valid Unicode string.
  return text.trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '').trimEnd();
}

/** Browse without a query: Slack lists channels, not message matches. Gmail is metadata only. */
export function snapshotOf(origin: ConnectorKind, resource: ConnectorResource): ConnectorChatDefault | null {
  if (typeof resource.id !== 'string' || !resource.id.trim() || typeof resource.title !== 'string') return null;
  const label = excerpt(resource.title, 160);
  if (!label) return null;
  const text = origin === 'gmail' ? '' : resource.body?.trim();
  const body = excerpt(text || resource.subtitle || label, CONNECTOR_EXCERPT_LIMIT) || label;
  return { origin, id: resource.id, label, body };
}

export function sameSnapshot(a: ConnectorChatDefault, b: ConnectorChatDefault): boolean {
  return a.origin === b.origin && a.id === b.id;
}

export function addSnapshot(current: ConnectorChatDefault[], snapshot: ConnectorChatDefault): ConnectorChatDefault[] {
  if (current.some((item) => sameSnapshot(item, snapshot))) return current;
  if (current.filter((item) => item.origin === snapshot.origin).length >= CONNECTOR_DEFAULT_LIMIT) {
    throw Error('Remove a saved snapshot before adding another.');
  }
  return [...current, snapshot];
}

// The settings key is one array. Serialize writes across cards (and Undo), and
// always compute the next value from the latest persisted settings in this window.
let pendingWrite: Promise<unknown> = Promise.resolve();
export function saveConnectorChatDefaults(edit: (current: ConnectorChatDefault[]) => ConnectorChatDefault[]): Promise<void> {
  const saved = pendingWrite.then(async () => {
    const current = useStore.getState().settings?.connectorChatDefaults ?? [];
    const next = edit(current);
    if (next === current) return;
    const settings = await window.nekko.updateSettings({ connectorChatDefaults: next });
    useStore.setState({ settings });
  });
  pendingWrite = saved.catch(() => {});
  return saved;
}
