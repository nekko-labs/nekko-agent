import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { withBind } from './lanKey.js';
import { SettingsAutosave } from './settingsAutosave.js';
import type { EngineInstall, EngineSettings } from '@nekko-agent/shared';
import { ENGINE_BACKEND_LABELS, ENGINE_PORT_DEFAULT, OVERLOAD_RESERVE_MB_DEFAULT, engineBaseUrl } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { Toggle } from '../primitives/index.js';
import { tx, useTexts } from '../../texts.js';

/**
 * The server tab: what every other local model server puts in its own app.
 *
 * Two of these settings can expose the machine, so they are written as decisions
 * rather than as toggles with clever labels. Binding to the network says plainly
 * that anything on it can then use the models, and the key field says what it is
 * for. The defaults are the safe ones and stay that way unless someone changes
 * them deliberately.
 */

export function EngineServerSettings({
  settings,
  install,
  running,
  onChanged,
}: {
  settings: EngineSettings;
  install: EngineInstall;
  running: boolean;
  onChanged: () => void;
}) {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const [autosave] = useState(() => new SettingsAutosave(settings, patch => window.nekko.engineSettingsSave(patch), () => changed.current()));
  const { draft, status: saveStatus, error } = useSyncExternalStore(autosave.subscribe, autosave.getSnapshot);
  const setDraft = (next: EngineSettings) => autosave.edit(next);
  // On unless turned off; the reserve defaults to 500 MB.
  const guardOn = draft.overloadGuard !== false;
  const reserveMB = draft.overloadReserveMB ?? OVERLOAD_RESERVE_MB_DEFAULT;
  useEffect(() => { autosave.reconcile(settings); }, [autosave, settings]);
  useEffect(() => () => autosave.dispose(), [autosave]);

  const removeEngine = async () => {
    if (!window.confirm('Remove the downloaded engine? Your models are not touched.')) return;
    const res = await window.nekko.engineUninstall();
    pushToast(res.ok ? 'success' : 'error', res.message);
    onChanged();
  };

  return (
    <div className="space-y-4" onBlurCapture={() => { void autosave.flush(); }}>
      {/* The endpoint, always legible: running or not, this is what apps point
          at — the server simply is not listening until a model loads. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}>
        <span
          className="h-2 w-2 rounded-full"
          style={{ background: running ? 'var(--success)' : 'var(--ink-faint)' }}
          title={running ? tx('Listening') : tx('Not listening')}
        />
        <code className="font-mono text-xs">{engineBaseUrl(draft)}</code>
        <span className="text-2xs text-ink-faint">
          {running ? tx('listening now') : tx('not listening — starts when a model loads')}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3">
        <Field label={tx('Port')} hint={tx('Default {port}. The address other apps point at.', { port: ENGINE_PORT_DEFAULT })}>
          <input
            type="number"
            className="input w-28 py-1 text-xs"
            min={1024}
            max={65535}
            value={draft.port}
            onChange={(e) => setDraft({ ...draft, port: Number(e.target.value) })}
          />
        </Field>

        <Field
          label={tx('Reachable from')}
          hint={
            draft.bind === 'lan'
              ? 'Anything on your network with the key below can use these models. The engine will not listen without one.'
              : 'Only this computer. The safe default.'
          }
        >
          <select
            className="input w-64 py-1 text-xs"
            value={draft.bind}
            onChange={(e) => setDraft(withBind(draft, e.target.value as EngineSettings['bind']))}
          >
            <option value="local">{tx('This computer only')}</option>
            <option value="lan">{tx('This computer and my network')}</option>
          </select>
        </Field>

        <Field label={tx('API key')} hint="Required as a Bearer token when set. Leave empty on a loopback-only server; one is generated when you pick your network.">
          <input
            type="password"
            className="input w-64 py-1 font-mono text-xs"
            value={draft.apiKey ?? ''}
            placeholder="none"
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
          />
        </Field>

        <Field label={tx('Browser origins (CORS)')} hint="Comma-separated origins allowed to call it from a web page. Empty blocks browsers.">
          <input
            className="input w-64 py-1 font-mono text-xs"
            value={draft.corsOrigins ?? ''}
            placeholder="none"
            onChange={(e) => setDraft({ ...draft, corsOrigins: e.target.value })}
          />
        </Field>

        <Field label={tx('Models resident at once')} hint={tx('Loading past this evicts whichever model was used least recently.')}>
          <input
            type="number"
            className="input w-20 py-1 text-xs"
            min={1}
            max={8}
            value={draft.maxLoaded}
            onChange={(e) => setDraft({ ...draft, maxLoaded: Number(e.target.value) })}
          />
        </Field>

        <Field label={tx('Unload when idle')} hint={tx('Seconds without a request before a model is evicted. 0 keeps models loaded.')}>
          <input
            type="number"
            className="input w-24 py-1 text-xs"
            min={0}
            max={86_400}
            step={60}
            value={draft.idleTtlSeconds}
            onChange={(e) => setDraft({ ...draft, idleTtlSeconds: Number(e.target.value) })}
          />
        </Field>

        <Field label={tx('Let connected computers use these models')} hint="Off, computers connected to this one can't run your local models. They can still run agents here, and this setting can only be changed on this computer.">
          <Toggle value={draft.shareWithComputers !== false} onChange={(v) => setDraft({ ...draft, shareWithComputers: v })} label={tx('Let connected computers use these models')} />
        </Field>

        <Field label={tx('Connected devices choose model settings')} hint="On, a connected computer or phone can set context, temperature and how a model loads. Off, this server's saved settings are used, and they can only be changed here.">
          <Toggle value={draft.clientModelSettings !== false} onChange={(v) => setDraft({ ...draft, clientModelSettings: v })} label={tx('Connected devices choose model settings')} />
        </Field>

        <Field label={tx('Load on demand')} hint={tx('A request for a model that is not loaded loads it, the way LM Studio does.')}>
          <Toggle value={draft.jitLoad} onChange={(v) => setDraft({ ...draft, jitLoad: v })} label={tx('Load on demand')} />
        </Field>

        <Field
          label={tx('Overload protection')}
          hint={`Stops a load before it leaves less than ${reserveMB} MB of graphics or system memory free, and releases what it took, so the computer does not freeze.`}
        >
          <Toggle value={guardOn} onChange={(v) => setDraft({ ...draft, overloadGuard: v })} label={tx('Overload protection')} />
        </Field>

        {guardOn && (
          <Field label={tx('Keep free')} hint="Megabytes overload protection keeps free in graphics and system memory.">
            <input
              type="number"
              className="input w-24 py-1 text-xs"
              min={128}
              max={16_384}
              step={128}
              value={reserveMB}
              aria-label={tx('Megabytes to keep free')}
              onChange={(e) => setDraft({ ...draft, overloadReserveMB: Number(e.target.value) })}
            />
          </Field>
        )}
      </div>

      <p className="text-2xs text-ink-faint">
        {(settings.autoload?.length ?? 0) > 0
          ? (settings.autoload!.length === 1 ? tx('1 model marked "on start" load with the engine.') : tx('{n} models marked "on start" load with the engine.', { n: settings.autoload!.length }))
          : tx('No models are marked "on start"; mark them in the Models tab.')}
      </p>

      <div>
        <label className="text-xs">{tx('Where downloads are kept')}</label>
        <input
          className="input mt-1 w-full font-mono text-xs"
          value={draft.modelsDir ?? ''}
          placeholder="~/.nekko-agent/models/{type}"
          spellCheck={false}
          onChange={(e) => setDraft({ ...draft, modelsDir: e.target.value })}
        />
        <p className="mt-0.5 text-2xs text-ink-faint">
          {tx('The one folder Nekko Agent writes to. To read models out of folders another app fills — Ollama, LM Studio, a Hugging Face cache — use {folders}. Files are never moved.')
            .split('{folders}').flatMap((part, i) => (i ? [<strong key="folders">{tx('Folders')}</strong>, part] : [part]))}
        </p>
      </div>

      <p role="status" className="text-2xs text-ink-faint">
        {error ?? (saveStatus === 'saving' ? tx('Saving…') : saveStatus === 'pending' ? tx('Changes save automatically.') : tx('All changes saved.'))}
        {saveStatus === 'error' && <button className="ml-2 underline" onClick={() => void autosave.flush()}>{tx('Retry')}</button>}
      </p>

      <div className="border-t pt-3" style={{ borderColor: 'var(--line)' }}>
        <p className="text-xs text-ink-faint">
          {tx('Engine: {version}', { version: install.version ?? tx('unknown build') })}
          {install.backend ? ` · ${ENGINE_BACKEND_LABELS[install.backend]}` : ''}
          {install.source === 'external' ? ` · ${tx('yours, not managed by Nekko Agent')}` : ''}
        </p>
        {install.binPath && <p className="mt-0.5 truncate font-mono text-2xs text-ink-faint">{install.binPath}</p>}
        {install.source === 'managed' && (
          <button className="mt-2 text-xs text-ink-faint hover:text-ink" onClick={removeEngine}>
            {tx('Remove the downloaded engine')}
          </button>
        )}
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label className="text-xs">{label}</label>
        {children}
      </div>
      <p className="mt-0.5 text-2xs text-ink-faint">{hint}</p>
    </div>
  );
}
