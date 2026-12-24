import type { ChatType, ModelInfo, SessionSummary } from '@nekko-agent/shared';
import { computerBlock } from './ComputerChip.js';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isArchived } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { stableSelector } from '../selectStable.js';
import { AUTO_MODEL_ID } from '@nekko-agent/shared';
import { ModelPicker } from './agent-console/ModelPicker.js';
import { EffortSlider } from './ChatMetrics.js';
import { CheckIcon, ChevronIcon } from '../icons.js';
import './AgentWindowPicker.css';
import { shownNow } from '../simpleMode.js';
import { tx, useTexts } from '../texts.js';

/** No refId means create; refId means open an existing session or terminal. */
export type AgentWindowSelection = {
  kind: 'chat' | 'terminal';
  refId?: string;
  chatType?: ChatType;
  providerId?: string;
  modelId?: string;
  /** Folders for a new chat: the first is its primary working folder, the rest supporting. */
  workspaceIds?: string[];
  /** Run it on this connected computer instead of this one. */
  computerId?: string;
};

export interface AgentWindowPickerProps {
  onAdd: (selection: AgentWindowSelection) => Promise<void>;
  onClose: () => void;
}

type Category = 'chat' | 'media' | 'terminal';

/** The saved default folders that still exist, in their saved order (the first is primary). */
export function defaultFolderIds(saved: string[] | undefined, folders: { id: string }[]): string[] {
  return (saved ?? []).filter((id, i, all) => all.indexOf(id) === i && folders.some((f) => f.id === id));
}

function CatIcon({ kind }: { kind: Category }) {
  return (
    <svg className="agent-window-picker__cat" viewBox="0 0 80 80" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 43V17l17 10a35 35 0 0 1 16 0l17-10v26c0 16-11 24-25 24S15 59 15 43Z" fill="var(--surface-2)" />
      <path d="M27 40v3m26-3v3M36 49l4 3 4-3m-4 3v5m-18-9-10-2m10 8-10 2m46-8 10-2m-10 8 10 2" />
      {kind === 'chat' && <><path d="M48 58h25v13H61l-7 5v-5h-6Z" fill="var(--surface)" /><path d="M54 64h13" /></>}
      {kind === 'media' && <><rect x="47" y="56" width="27" height="20" rx="3" fill="var(--surface)" /><circle cx="66" cy="62" r="2" /><path d="m50 73 8-9 6 6 4-4 4 7" /></>}
      {kind === 'terminal' && <><rect x="46" y="56" width="29" height="20" rx="3" fill="var(--surface)" /><path d="m52 62 4 4-4 4m9 0h7" /></>}
    </svg>
  );
}

export function windowDropdownPosition(anchor: Pick<DOMRect, 'left' | 'bottom'>, width: number, height: number) {
  const margin = 8;
  const dropdownWidth = Math.min(640, Math.max(0, width - margin * 2));
  const top = Math.max(margin, Math.min(anchor.bottom + 8, height - 120));
  return { left: Math.max(margin, Math.min(anchor.left, width - dropdownWidth - margin)), top, width: dropdownWidth, maxHeight: Math.max(0, height - top - margin) };
}

/** Portalled so titlebar and wall overflow cannot clip the detailed picker. */
export function AgentWindowDropdown({ anchorRef, onAdd, onClose }: AgentWindowPickerProps & { anchorRef: React.RefObject<HTMLButtonElement | null> }) {
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ReturnType<typeof windowDropdownPosition> | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      if (anchor) setPosition(windowDropdownPosition(anchor.getBoundingClientRect(), window.innerWidth, window.innerHeight));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchorRef]);
  useEffect(() => {
    const dismiss = () => {
      if (popup.current?.querySelector('[aria-busy="true"]')) return;
      onClose();
    };
    const down = (event: PointerEvent) => {
      if (!popup.current?.contains(event.target as Node) && !anchorRef.current?.contains(event.target as Node)) dismiss();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); dismiss(); }
    };
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', down); window.removeEventListener('keydown', key); };
  }, [anchorRef, onClose]);
  return createPortal(
    <div ref={popup} id="wall-window-picker" className="agent-window-dropdown" role="dialog" aria-label={tx('Add a window')} style={position ?? { visibility: 'hidden' }}>
      <AgentWindowPicker onAdd={onAdd} onClose={onClose} terminal={shownNow('terminal')} />
    </div>, document.body,
  );
}

const unarchived = stableSelector((s: { sessions: SessionSummary[] }) => s.sessions.filter((c) => !isArchived(c)));

/** Detailed surface: the host owns data loading and creation. */
export function AgentWindowPicker({ onAdd, onClose, terminal = true }: AgentWindowPickerProps & { terminal?: boolean }) {
  useTexts();
  const availableSessions = useStore(unarchived);
  const terminals = useStore((s) => s.terminals);
  const providers = useStore((s) => s.providers);
  const models = useStore((s) => s.models);
  const activeProviderId = useStore((s) => s.activeProviderId);
  const activeModelId = useStore((s) => s.activeModelId);
  const settings = useStore((s) => s.settings);
  const activeProjectId = useStore((s) => s.activeProjectId);
  const [category, setCategory] = useState<Category | null>(null);
  const [choice, setChoice] = useState<{ providerId: string; modelId: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The model list is closed once a model is chosen; the chosen model reads
  // back in the row above it, so the pick is visible rather than buried.
  const [modelListOpen, setModelListOpen] = useState(false);
  const [pickedFolders, setPickedFolders] = useState<string[] | null>(null);
  const computers = useStore((s) => s.computers);
  const showComputers = computers.length > 0 && shownNow('computers', { computers: true });
  const catalogs = useStore((s) => s.computerCatalogs);
  const [runOn, setRunOn] = useState<string | null>(null);
  // That computer's first model, so starting there is still one click.
  const [remoteModels, setRemoteModels] = useState<ModelInfo[]>([]);
  const remoteProviders = useMemo(() => (runOn ? catalogs[runOn]?.providers ?? [] : []).filter((p) => p.enabled), [runOn, catalogs]);
  useEffect(() => {
    const first = remoteProviders[0];
    if (!first) return setRemoteModels([]);
    let live = true;
    void window.nekko.listModels(first.id).then((list) => {
      if (!live) return;
      setRemoteModels(list);
      if (list[0]) setChoice({ providerId: first.id, modelId: list[0].id });
    }).catch(() => live && setRemoteModels([]));
    return () => { live = false; };
  }, [remoteProviders]);
  const chooseComputer = (id: string | null) => {
    setRunOn(id);
    // Another computer's models and folders mean nothing here, and the other way round.
    setChoice(null);
    setPickedFolders(null);
    setRemoteModels([]);
  };
  const adding = useRef(false);
  const surface = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    surface.current?.querySelector<HTMLButtonElement>('.agent-window-picker__option')?.focus({ preventScroll: true });
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  const enabledProviders = useMemo(() => (runOn ? remoteProviders : providers.filter((p) => p.enabled)), [runOn, remoteProviders, providers]);
  const folders = (runOn ? catalogs[runOn]?.workspaces : settings?.workspaces) ?? [];

  // Defaults, so a new chat is one click: the saved default model, else the
  // model already active, else the active provider's first; and the current
  // project folder, else the first folder.
  const activeProviderEnabled = enabledProviders.some((p) => p.id === activeProviderId);
  const activeProviderModel = activeModelId ?? models.find((m) => m.providerId === activeProviderId)?.id;
  const defaultModel = settings?.defaultProviderId && settings.defaultModelId && enabledProviders.some((p) => p.id === settings.defaultProviderId)
    ? { providerId: settings.defaultProviderId, modelId: settings.defaultModelId }
    : activeProviderEnabled && activeProviderModel
      ? { providerId: activeProviderId, modelId: activeProviderModel }
      : null;
  const model = choice ?? (runOn ? null : defaultModel);
  const modelName = model?.modelId === AUTO_MODEL_ID ? 'Fusion' : (runOn ? remoteModels : models).find((m) => m.id === model?.modelId && m.providerId === model?.providerId)?.name ?? model?.modelId;
  const providerLabel = enabledProviders.find((p) => p.id === model?.providerId)?.label;
  const savedDefaults = runOn ? [] : defaultFolderIds(settings?.defaultWorkspaceIds, folders);
  const fallbackFolder = folders.find((f) => f.id === activeProjectId) ?? folders[0];
  const initialFolders = savedDefaults.length ? savedDefaults : fallbackFolder ? [fallbackFolder.id] : [];
  const chosenFolders = (pickedFolders ?? initialFolders).filter((id) => folders.some((f) => f.id === id));
  const toggleFolder = (id: string) => setPickedFolders(chosenFolders.includes(id) ? chosenFolders.filter((x) => x !== id) : [...chosenFolders, id]);
  const isDefaultSelection = savedDefaults.length > 0 && savedDefaults.join('\n') === chosenFolders.join('\n');
  const saveDefaultFolders = (ids: string[]) => {
    void window.nekko.updateSettings({ defaultWorkspaceIds: ids })
      .then(() => useStore.getState().refreshSettings())
      .catch((e) => useStore.getState().pushToast('error', String(e)));
  };
  const start = () => {
    if (!model) return;
    void add({ kind: 'chat', chatType: 'multimodal', ...(model.providerId ? { providerId: model.providerId } : {}), modelId: model.modelId, workspaceIds: chosenFolders, ...(runOn ? { computerId: runOn } : {}) });
  };

  const add = async (selection: AgentWindowSelection) => {
    if (adding.current) return;
    adding.current = true;
    setPending(true);
    setError(null);
    try {
      await onAdd(selection);
      // The host decides whether successful addition dismisses this surface.
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      adding.current = false;
      setPending(false);
    }
  };

  return (
    <section ref={surface} className="agent-window-picker" aria-label={tx('Add agent window')} aria-busy={pending} onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!adding.current) onClose();
      }
    }}>
      <header className="agent-window-picker__header">
        <div>
          <h2>{category ? { chat: tx('Chat'), media: tx('Media'), terminal: tx('Terminal') }[category] : tx('Add a window')}</h2>
          <p>{category ? tx('Create something new or pick up where you left off.') : tx('Choose how you want to work.')}</p>
        </div>
        <button type="button" onClick={onClose} disabled={pending} aria-label={tx('Close window picker')}>{tx('Close')}</button>
      </header>
      {category && <button type="button" className="agent-window-picker__back" disabled={pending} onClick={() => { setCategory(null); setError(null); }}>{tx('← All window types')}</button>}
      {!category && (
        <div className="agent-window-picker__options agent-window-picker__categories" role="group" aria-label={tx('Window types')}>
          {(terminal ? ['chat', 'media', 'terminal'] as const : ['chat', 'media'] as const).map((kind) => (
            <button type="button" className="agent-window-picker__option" key={kind} onClick={() => setCategory(kind)}>
              <CatIcon kind={kind} />
              <strong>{{ chat: tx('Chat'), media: tx('Media'), terminal: tx('Terminal') }[kind]}</strong>
              <span>{{ chat: 'Choose a model or open a conversation', media: 'Generate images · video planned', terminal: 'Start a shell or open a terminal' }[kind]}</span>
            </button>
          ))}
        </div>
      )}
      {category === 'chat' && (
        <div className="agent-window-picker__steps">
          {showComputers && (
            <section className="agent-window-picker__step" aria-labelledby="awp-step-computer">
              <h3 id="awp-step-computer">{tx('Run on')}</h3>
              <div className="agent-window-picker__folders" role="radiogroup" aria-labelledby="awp-step-computer">
                <button type="button" role="radio" aria-checked={!runOn} disabled={pending} onClick={() => chooseComputer(null)}>
                  <span className="agent-window-picker__check" data-on={!runOn || undefined}>{!runOn && <CheckIcon className="h-3 w-3" />}</span>
                  <span className="agent-window-picker__folder-text"><strong>{tx('This computer')}</strong></span>
                </button>
                {computers.map((c) => (
                  <button type="button" key={c.id} role="radio" aria-checked={runOn === c.id} disabled={pending || c.state !== 'online' || !c.change} title={computerBlock(c) ?? undefined} onClick={() => chooseComputer(c.id)}>
                    <span className="agent-window-picker__check" data-on={runOn === c.id || undefined}>{runOn === c.id && <CheckIcon className="h-3 w-3" />}</span>
                    <span className="agent-window-picker__folder-text"><strong>{c.name}</strong>{computerBlock(c) && <span>{computerBlock(c)}</span>}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="agent-window-picker__step" aria-labelledby="awp-step-model">
            <h3 id="awp-step-model"><span className="agent-window-picker__step-num">1</span>{tx('Model and effort')}</h3>
            <button type="button" className="agent-window-picker__summary" disabled={pending} aria-expanded={modelListOpen} aria-controls="awp-model-list" onClick={() => setModelListOpen((o) => !o)}>
              <span className="agent-window-picker__summary-text">
                <strong>{modelName ?? tx('Choose a model')}</strong>
                {providerLabel && <span>{providerLabel}</span>}
              </span>
              <span className="agent-window-picker__summary-action">{modelListOpen ? tx('Done') : tx('Change')}<ChevronIcon className={`h-3.5 w-3.5 ${modelListOpen ? 'rotate-90' : ''}`} /></span>
            </button>
            {modelListOpen && (
              <fieldset id="awp-model-list" className="agent-window-picker__models" disabled={pending}>
                <legend className="agent-window-picker__sr-only">{tx('Choose a chat model')}</legend>
                <ModelPicker expanded readOnly open providers={enabledProviders} providerId={model?.providerId ?? (runOn ? remoteProviders[0]?.id ?? null : activeProviderId)} models={runOn ? remoteModels : !model || model.providerId === activeProviderId ? models : []} modelId={model?.modelId ?? null} needsChoice={!model} onOpenChange={() => {}} onProvider={() => {}} onModel={(providerId, modelId) => { setChoice({ providerId, modelId }); useStore.getState().rememberModel(providerId, modelId); setModelListOpen(false); }} />
              </fieldset>
            )}
            <EffortSlider modelId={model?.modelId} />
          </section>
          <section className="agent-window-picker__step" aria-labelledby="awp-step-folders">
            <h3 id="awp-step-folders"><span className="agent-window-picker__step-num">2</span>{tx('Folders')}</h3>
            {folders.length === 0 ? <p>{tx('No folders yet. The chat starts without a working folder; add one later from the composer.')}</p> : (
              <div className="agent-window-picker__folders" role="group" aria-label={tx('Folders this chat can use')}>
                {folders.map((folder) => {
                  const on = chosenFolders.includes(folder.id);
                  return (
                    <button type="button" key={folder.id} role="checkbox" aria-checked={on} disabled={pending} title={folder.path} onClick={() => toggleFolder(folder.id)}>
                      <span className="agent-window-picker__check" data-on={on || undefined}>{on && <CheckIcon className="h-3 w-3" />}</span>
                      <span className="agent-window-picker__folder-text"><strong>{folder.name}</strong><span>{folder.path}</span></span>
                      {chosenFolders[0] === folder.id && <span className="agent-window-picker__badge">{tx('Primary')}</span>}
                      {savedDefaults.includes(folder.id) && <span className="agent-window-picker__badge agent-window-picker__badge--default">{tx('Default')}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {folders.length > 0 && (
              <div className="agent-window-picker__default-row">
                {isDefaultSelection
                  ? <span className="agent-window-picker__default-note"><CheckIcon className="h-3 w-3" />{savedDefaults.length === 1 ? tx('Your default folder') : tx('Your default folders')}</span>
                  : chosenFolders.length > 0 && <button type="button" className="agent-window-picker__link" disabled={pending} onClick={() => saveDefaultFolders(chosenFolders)} title={tx('New agents start with these folders checked')}>
                      {chosenFolders.length === 1 ? tx('Set this folder as default') : tx('Set these {n} folders as default', { n: chosenFolders.length })}
                    </button>}
                {savedDefaults.length > 0 && <button type="button" className="agent-window-picker__link agent-window-picker__link--quiet" disabled={pending} onClick={() => saveDefaultFolders([])} title={tx("Go back to starting with the current project's folder")}>{tx('Clear default')}</button>}
              </div>
            )}
          </section>
          <details className="agent-window-picker__step agent-window-picker__existing">
            <summary><span className="agent-window-picker__step-num">3</span>{tx('Open an existing chat instead')} <span className="agent-window-picker__optional">{tx('Optional')}</span></summary>
            <div className="agent-window-picker__list">
              {availableSessions.length === 0 && <p>{tx('No existing chats.')}</p>}
              {availableSessions.map((session) => <button type="button" key={session.id} disabled={pending} onClick={() => void add({ kind: 'chat', refId: session.id, chatType: session.chatType ?? 'multimodal' })}><strong>{session.title || tx('Untitled chat')}</strong><span>{session.chatType === 'image' ? tx('Photo') : session.chatType === 'video' ? tx('Video') : tx('Chat')}</span></button>)}
            </div>
          </details>
          <button type="button" className="agent-window-picker__primary" disabled={pending || !model} onClick={start}>{tx('Start')}</button>
        </div>
      )}
      {category === 'media' && (
        <div className="agent-window-picker__options">
          <button type="button" className="agent-window-picker__option" disabled={pending} onClick={() => void add({ kind: 'chat', chatType: 'image' })}><CatIcon kind="media" /><strong>{tx('Photo')}</strong><span>{tx('Generate images with a local image model.')}</span></button>
          <button type="button" className="agent-window-picker__option" disabled={pending} onClick={() => void add({ kind: 'chat', chatType: 'video' })}><CatIcon kind="media" /><strong>{tx('Video')}</strong><span>{tx('Plan stories and edit footage with approved tools. Direct video generation is not connected.')}</span></button>
        </div>
      )}
      {category === 'terminal' && (
        <div className="agent-window-picker__columns">
          <section className="agent-window-picker__column"><h3>{tx('New terminal')}</h3><p>{tx('Start a new shell session.')}</p><button type="button" className="agent-window-picker__primary" disabled={pending} onClick={() => void add({ kind: 'terminal' })}>{tx('Create terminal')}</button></section>
          <section className="agent-window-picker__column" aria-label={tx('Existing terminals')}><h3>{tx('Existing terminals')}</h3><div className="agent-window-picker__list">
            {terminals.length === 0 && <p>{tx('No existing terminals.')}</p>}
            {terminals.map((terminal) => <button type="button" key={terminal.id} disabled={pending} onClick={() => void add({ kind: 'terminal', refId: terminal.id })}><strong>{terminal.title || tx('Untitled terminal')}</strong><span>{terminal.running ? tx('Running') : tx('Exited')} · {terminal.cwd}</span></button>)}
          </div></section>
        </div>
      )}
      {pending && <p role="status">{tx('Adding window…')}</p>}
      {error !== null && <p className="agent-window-picker__error" role="alert">{tx('Could not add window: {error}', { error: error || tx('Unknown error') })}</p>}
    </section>
  );
}
