import { useEffect } from 'react';
import type { AppSettings, ComputerStatus } from '@nekko-agent/shared';
import { useStore } from './store.js';

/**
 * The favorites and the default model of another computer on this account.
 * They live in that computer's settings, so every device of the account that
 * manages its models sees and changes the same ones.
 */
export type ModelChoices = Partial<Pick<AppSettings, 'favoriteModels' | 'defaultProviderId' | 'defaultModelId'>>;

const keep = (id: string, reply: unknown): ModelChoices => {
  const { favoriteModels, defaultProviderId, defaultModelId } = (reply ?? {}) as ModelChoices;
  const choices = { favoriteModels, defaultProviderId, defaultModelId };
  useStore.setState((s) => ({ computerChoices: { ...s.computerChoices, [id]: choices } }));
  return choices;
};

export const readComputerChoices = async (id: string) => keep(id, await window.nekko.computerModels(id, 'settings:get'));
export const saveComputerChoices = async (id: string, patch: ModelChoices) => keep(id, await window.nekko.computerModels(id, 'settings:update', [patch]));

/** Whether its models can be managed from here now: the same account, and it is on. */
export const managesModels = (c: ComputerStatus | undefined): c is ComputerStatus & { owner: true } => !!c?.owner && c.state === 'online';

/** That computer's choices, read again whenever `on` turns true; undefined until they are here. */
export function useComputerChoices(id: string | null, on = true): ModelChoices | undefined {
  // Nothing shows on a failure: the caller keeps what it had.
  useEffect(() => { if (id && on) void readComputerChoices(id).catch(() => {}); }, [id, on]);
  return useStore((s) => (id ? s.computerChoices[id] : undefined));
}

/** The same choices with ids as a chat here names them (`@computer:provider`). */
export function qualifyChoices(id: string, c: ModelChoices): ModelChoices {
  return {
    favoriteModels: c.favoriteModels?.map((key) => `@${id}:${key}`),
    defaultProviderId: c.defaultProviderId && `@${id}:${c.defaultProviderId}`,
    defaultModelId: c.defaultModelId,
  };
}

/** An id or favorite of `@computer:…` as that computer names it. */
export const unqualify = (id: string, key: string): string => (key.startsWith(`@${id}:`) ? key.slice(id.length + 2) : key);
