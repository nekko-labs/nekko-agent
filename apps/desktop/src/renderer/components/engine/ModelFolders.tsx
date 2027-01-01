import { useCallback, useEffect, useState } from 'react';
import type { LocalModel, ModelFolder, ModelFolderReport, ModelFolderStatus, ModelFolderSuggestion } from '@nekko-agent/shared';
import { MODEL_FOLDER_PROVIDERS } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { Toggle } from '../primitives/index.js';
import { MiddleTruncate } from '../primitives/MiddleTruncate.js';
import { ChevronIcon, CloseIcon, PlusIcon } from '../../icons.js';
import { formatBytes } from '../runtimes/verdict.js';
import { tx, useTexts } from '../../texts.js';

/**
 * Where the library looks for models, folded above the list.
 *
 * The premise is that a GGUF is a GGUF whoever downloaded it. A machine that has
 * already pulled Qwen through Ollama or LM Studio has the weights; making
 * someone download them again to run them here would be a worse product for a
 * simpler implementation.
 *
 * So the list starts populated: every known layout on this machine that has
 * models in it is already a row. A row is the folder's name, its path and what
 * it holds; it opens to the models the library found in it. Every folder but
 * the one downloads land in can be switched off or removed, and a folder
 * nobody guessed can be added by path.
 */

/** A path as compared: forward slashes, no trailing slash, case folded (Windows and macOS paths ignore case). */
function norm(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** The models the library found in one folder: under its path, and not under a deeper folder of the list. */
export function modelsInFolder<T extends Pick<LocalModel, 'path'>>(folder: Pick<ModelFolder, 'path'>, folders: Pick<ModelFolder, 'path'>[], models: T[]): T[] {
  const root = norm(folder.path);
  if (!root) return [];
  const deeper = folders.map((f) => norm(f.path)).filter((p) => p !== root && p.startsWith(`${root}/`));
  const under = (path: string, dir: string) => path.startsWith(`${dir}/`);
  return models.filter((m) => {
    const p = norm(m.path);
    return under(p, root) && !deeper.some((d) => under(p, d));
  });
}

export function ModelFolders({ models, onChanged }: { models: LocalModel[]; onChanged: () => void }) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const [report, setReport] = useState<ModelFolderReport | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');

  const refresh = useCallback(async () => {
    setReport(await window.nekko.engineFolders().catch(() => null));
  }, []);

  // A download or an import changes what a folder holds.
  useEffect(() => {
    void refresh();
  }, [refresh, models.length]);

  /** Persist the list, then reconcile both this section and the library under it. */
  const save = async (folders: ModelFolder[]) => {
    setBusy(true);
    const next = await window.nekko.engineFoldersSave(folders).catch((e: Error) => {
      pushToast('error', e.message);
      return null;
    });
    setBusy(false);
    if (next) setReport(next);
    onChanged();
  };

  const folders = report?.folders ?? [];
  const extra = folders.filter((f) => !f.primary);
  const asFolders = (list: ModelFolderStatus[]): ModelFolder[] =>
    list.map(({ id, path, provider, enabled, custom }) => ({ id, path, provider, enabled, custom }));
  const patch = (id: string, change: Partial<ModelFolder>) => save(asFolders(extra).map((f) => (f.id === id ? { ...f, ...change } : f)));
  const add = (folder: ModelFolder) => save([...asFolders(extra), folder]);

  const addTyped = () => {
    const path = newPath.trim();
    if (!path) return;
    if (folders.some((f) => norm(f.path) === norm(path))) {
      pushToast('info', tx('That folder is already in the list.'));
      return;
    }
    void add({ id: `dir-${Date.now().toString(36)}`, path, enabled: true, custom: true });
    setNewPath('');
    setAdding(false);
  };

  const scanned = folders.filter((f) => f.enabled && f.exists);
  const summary = report
    ? [
        scanned.length === 1 ? tx('1 folder') : tx('{n} folders', { n: scanned.length }),
        report.suggestions.length ? tx('{n} more found', { n: report.suggestions.length }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <section data-model-folders className="min-w-0">
      <button
        type="button"
        className="-mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-lg px-2 py-(--q-inline) text-left transition-colors duration-(--dur-fast) hover:bg-(--q-wash)"
        aria-expanded={open}
        aria-controls="model-folders-list"
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronIcon
          className={`h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-(--dur-med) motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
          aria-hidden="true"
        />
        <span className="text-sm font-medium">{tx('Model folders')}</span>
        {summary && <span className="text-xs text-ink-faint">{summary}</span>}
      </button>

      {open && (
        <div id="model-folders-list" className="models-open-in mt-(--q-tight) pl-5">
          {!report && <p className="text-xs text-ink-faint">{tx('Reading folders…')}</p>}
          <div>
            {folders.map((folder) => (
              <FolderRow
                key={folder.id}
                folder={folder}
                models={modelsInFolder(folder, folders, models)}
                busy={busy}
                onToggle={(enabled) => patch(folder.id, { enabled })}
                onRemove={() => save(asFolders(extra).filter((f) => f.id !== folder.id))}
              />
            ))}
          </div>

          {adding ? (
            <div className="mt-(--q-inline) flex gap-2">
              <input
                className="quiet-field flex-1 font-mono text-xs"
                aria-label={tx('Folder path')}
                placeholder="D:\models"
                value={newPath}
                spellCheck={false}
                autoFocus
                onChange={(e) => setNewPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addTyped();
                  if (e.key === 'Escape') setAdding(false);
                }}
              />
              <button className="btn btn-ghost py-1 text-xs" onClick={addTyped} disabled={!newPath.trim() || busy}>
                {tx('Add')}
              </button>
            </div>
          ) : (
            <button className="btn btn-ghost mt-(--q-inline) gap-1 py-1 text-xs" data-icon-hover onClick={() => setAdding(true)} disabled={busy}>
              <PlusIcon className="h-3.5 w-3.5" /> {tx('Add a folder')}
            </button>
          )}

          {report && report.suggestions.length > 0 && (
            <div className="mt-(--q-group)">
              <h4 className="quiet-group-label">{tx('Also on this machine')}</h4>
              <div className="mt-(--q-heading)">
                {report.suggestions.map((s) => (
                  <SuggestionRow key={s.path} suggestion={s} busy={busy} onAdd={() => add(folderFor(s))} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** A suggestion, as the row the list would gain if it were accepted. */
function folderFor(s: ModelFolderSuggestion): ModelFolder {
  return { id: s.provider, path: s.path, provider: s.provider, enabled: true };
}

function countText(models: number, sizeBytes: number): string {
  return `${models === 1 ? tx('1 model') : tx('{n} models', { n: models })}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`;
}

function FolderRow({
  folder,
  models,
  busy,
  onToggle,
  onRemove,
}: {
  folder: ModelFolderStatus;
  models: LocalModel[];
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const meta = folder.provider ? MODEL_FOLDER_PROVIDERS[folder.provider] : undefined;
  const label = folder.primary ? 'Nekko Agent' : (meta?.label ?? tx('Custom folder'));
  const off = !folder.enabled;
  const state = !folder.exists ? tx('Not on disk') : off ? tx('Off') : countText(folder.modelCount, folder.sizeBytes);

  return (
    <div data-model-folder={folder.id}>
      <div className="-mx-2 flex min-w-0 items-center gap-2 rounded-lg pr-1 transition-colors duration-(--dur-fast) hover:bg-(--q-wash)">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-(--q-inline) text-left"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          title={meta?.hint}
        >
          <ChevronIcon
            className={`h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-(--dur-med) motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            <span className={`block text-sm font-medium ${off ? 'text-ink-faint' : ''}`}>
              {label}
              {folder.primary && <span className="ml-2 text-2xs font-normal text-ink-faint">{tx('Downloads go here')}</span>}
            </span>
            <span className="mt-(--q-tight) flex min-w-0 font-mono text-2xs text-ink-faint"><MiddleTruncate text={folder.path} tail={28} /></span>
          </span>
          <span className={`shrink-0 text-xs ${folder.exists ? 'text-ink-faint' : 'text-warning-text'}`} data-folder-state>
            {state}
          </span>
        </button>
        {!folder.primary && (
          <>
            <Toggle value={!off} disabled={busy} onChange={onToggle} label={tx('Scan {name}', { name: label })} title={off ? tx('Scan this folder again') : tx('Keep the row, stop scanning it')} />
            <button className="btn btn-ghost shrink-0 px-2 py-1 text-ink-faint hover:text-ink" title={tx('Remove this folder from the list')} aria-label={tx('Remove {name}', { name: label })} disabled={busy} onClick={onRemove}>
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
      {open && (
        <ul className="models-open-in mb-(--q-inline) pl-7" aria-label={tx('Models in {name}', { name: label })}>
          {models.map((m) => (
            <li key={m.id} className="flex min-w-0 items-baseline gap-2 py-1 text-xs" data-folder-model={m.id}>
              <MiddleTruncate text={m.name} tail={20} className="flex-1" />
              {m.quantization && <span className="shrink-0 text-ink-faint">{m.quantization}</span>}
              <span className="shrink-0 tabular-nums text-ink-faint">{formatBytes(m.sizeBytes)}</span>
            </li>
          ))}
          {!models.length && (
            <li className="py-1 text-xs text-ink-faint">
              {folder.error ?? (!folder.exists ? tx('This folder is not on disk.') : off ? tx('Switched off, so not scanned.') : tx('No models found here.'))}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function SuggestionRow({ suggestion, busy, onAdd }: { suggestion: ModelFolderSuggestion; busy: boolean; onAdd: () => void }) {
  const meta = MODEL_FOLDER_PROVIDERS[suggestion.provider];
  return (
    <div className="-mx-2 flex min-w-0 items-center gap-2 rounded-lg px-2 py-(--q-inline) transition-colors duration-(--dur-fast) hover:bg-(--q-wash)">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{meta.label}</span>
        <span className="mt-(--q-tight) flex min-w-0 font-mono text-2xs text-ink-faint"><MiddleTruncate text={suggestion.path} tail={28} /></span>
      </span>
      <span className="shrink-0 text-xs text-ink-faint">{countText(suggestion.modelCount, suggestion.sizeBytes)}</span>
      <button className="btn btn-ghost shrink-0 py-1 text-xs" onClick={onAdd} disabled={busy}>
        {tx('Add')}
      </button>
    </div>
  );
}
