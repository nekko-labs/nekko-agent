import React, { useEffect, useRef, useState } from 'react';
import {
  computerIdOf, MAX_CONFIGURATIONS_PER_MODE, cleanConfigurationName, defaultMediaConfiguration, configParamsOf, configPatch, matchMediaConfiguration, mediaConfigurations, newMediaConfigurationId,
  type MediaConfigMode, type MediaConfiguration, type Session,
} from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { CheckIcon, CloseIcon, StarIcon } from '../../icons.js';
import { pairedPreset, stageWrite } from './photoStage.js';
import { PhotoMenu } from './ImageModeControls.js';

/** The saved configuration this chat's settings equal, for the folded chip. */
export function useMatchedConfiguration(session: Session, mode: MediaConfigMode | null): MediaConfiguration | undefined {
  const settings = useStore((s) => s.settings);
  if (!mode) return undefined;
  return matchMediaConfiguration(mediaConfigurations(settings, mode), mode, session);
}

const saveList = async (list: MediaConfiguration[]) => {
  await window.nekko.updateSettings({ mediaConfigurations: list });
  await useStore.getState().refreshSettings();
};

/**
 * The panel footer's save action and list (spec/chat/chat-modes-and-configurations.md):
 * Save as configuration names the chat's settings for this mode, and the list
 * applies or deletes them. Per mode; applying sets the chat's params like
 * changing each by hand. Chat's own saved configurations live in its popover.
 */
export function SavedConfigurations({ mode, session, onChange, busy }: { mode: MediaConfigMode; session: Session; onChange: (s: Session) => void; busy?: boolean }) {
  const settings = useStore((s) => s.settings);
  const pushToast = useStore((s) => s.pushToast);
  const all = settings?.mediaConfigurations ?? [];
  const mine = mediaConfigurations(settings, mode);
  const active = matchMediaConfiguration(mine, mode, session);
  const starred = defaultMediaConfiguration(settings, mode)?.id;
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (naming) field.current?.focus(); }, [naming]);
  const fail = (e: unknown) => pushToast('error', e instanceof Error ? e.message : String(e));

  const save = async () => {
    const clean = cleanConfigurationName(name);
    if (!clean) return;
    if (mine.length >= MAX_CONFIGURATIONS_PER_MODE) { pushToast('info', `Keep up to ${MAX_CONFIGURATIONS_PER_MODE} configurations. Delete one to save another.`); return; }
    const config: MediaConfiguration = { id: newMediaConfigurationId(clean, all), name: clean, mode, params: configParamsOf(mode, session) };
    try {
      await saveList([config, ...all]);
      setNaming(false);
      setName('');
    } catch (e) { fail(e); }
  };
  const apply = async (c: MediaConfiguration) => {
    try {
      const next = await stageWrite(session.id, async () => {
        if (c.mode !== 'voice' && computerIdOf(session.id)) return pairedPreset(session.id, c);
        const saved = await window.nekko.getSession(session.id, { pictures: 'refs' });
        if (!saved) throw new Error('This chat could not be saved.');
        return window.nekko.setSessionOptions(session.id, configPatch(c, saved));
      });
      if (!next) throw new Error('This chat could not be saved.');
      onChange(next);
    } catch (e) { fail(e); }
  };
  const defaults = settings?.defaultMediaConfigurations ?? {};
  /** One default per mode: starring another moves it, starring the default again clears it. */
  const toggleDefault = async (id: string) => {
    const { [mode]: _was, ...others } = defaults;
    try {
      await window.nekko.updateSettings({ defaultMediaConfigurations: starred === id ? others : { ...others, [mode]: id } });
      await useStore.getState().refreshSettings();
    } catch (e) { fail(e); }
  };
  const remove = async (id: string) => {
    try {
      if (starred === id) {
        const { [mode]: _was, ...others } = defaults;
        await window.nekko.updateSettings({ defaultMediaConfigurations: others });
      }
      await saveList(all.filter((c) => c.id !== id));
    } catch (e) { fail(e); }
  };

  if (naming) {
    return (
      <form className="flex min-w-0 flex-1 items-center gap-2" data-config-save-form onSubmit={(e) => { e.preventDefault(); void save(); }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(false); setName(''); } }}>
        <input ref={field} className="quiet-field min-w-0 flex-1 py-0.5 text-2xs" aria-label="Configuration name" placeholder="Name this configuration" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="shrink-0 text-2xs text-accent hover:underline disabled:opacity-40" disabled={!cleanConfigurationName(name)}>Save</button>
        <button type="button" className="shrink-0 text-2xs text-ink-faint hover:underline" onClick={() => { setNaming(false); setName(''); }}>Cancel</button>
      </form>
    );
  }
  return (
    <span className="ml-auto flex shrink-0 items-center gap-3" data-saved-configurations={mode}>
      {mine.length > 0 && (
        <PhotoMenu
          label="Saved configurations"
          role="dialog"
          width={280}
          disabled={busy}
          className="text-2xs text-ink-faint hover:text-ink"
          triggerProps={{ 'data-saved-configurations-trigger': true }}
          trigger={<>{active ? active.name : `Saved · ${mine.length}`} <span className="ctl-caret">▾</span></>}
        >
          {(close) => <ul className="flex flex-col" data-saved-configurations-list>
            {mine.map((c) => (
              <li key={c.id} className="flex items-center gap-1" data-saved-configuration={c.id}>
                <button type="button" className="photo-menu-row quiet-row min-w-0 flex-1" aria-pressed={active?.id === c.id} onClick={() => { close(); void apply(c); }}>
                  <span className="min-w-0 break-words text-xs">{c.name}</span>
                  {active?.id === c.id && <CheckIcon className="ml-auto h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                </button>
                <button type="button" className={`grid h-6 w-6 shrink-0 place-items-center rounded hover:text-ink ${starred === c.id ? 'text-accent' : 'text-ink-faint'}`} aria-pressed={starred === c.id} data-config-default={c.id}
                  aria-label={starred === c.id ? `Stop starting new ${mode} chats with ${c.name}` : `Start new ${mode} chats with ${c.name}`}
                  title={starred === c.id ? 'Default for new chats' : 'Make default for new chats'} onClick={() => void toggleDefault(c.id)}>
                  <StarIcon className="h-3 w-3" filled={starred === c.id} />
                </button>
                <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-faint hover:text-ink" aria-label={`Delete ${c.name}`} title="Delete" onClick={() => void remove(c.id)}>
                  <CloseIcon className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>}
        </PhotoMenu>
      )}
      <button type="button" className="text-2xs text-ink-faint hover:text-ink" disabled={busy} data-save-configuration onClick={() => setNaming(true)}>Save as configuration</button>
    </span>
  );
}
