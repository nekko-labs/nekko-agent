import { useDownloadAction } from './useDownloadAction.js';
import { DownloadProgress } from './DownloadProgress.js';
import { useEffect, useState } from 'react';
import type {
  DecisionAnswer,
  DecisionCatalogEntry,
  DecisionPrecision,
  DecisionProvider,
  DecisionRequest,
  DecisionResponse,
  DecisionStatus,
  InstalledDecisionModel,
} from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { formatBytes } from '../runtimes/verdict.js';
import { StatusDot } from '../primitives/index.js';
import { FoldSub } from './FoldSub.js';
import { tx, useTexts } from '../../texts.js';

const EXAMPLE_STATE = 'Hi, I was charged twice for my March invoice and the second charge still has not been refunded after a week. Please fix this today.';
const EXAMPLE_QUESTIONS = JSON.stringify({
  department: { type: 'choice', instructions: 'Which team should handle this ticket?', criteria: { billing: 'Payments, refunds and invoices', technical: 'Bugs and outages', account: 'Login and profile' } },
  urgency: { type: 'score', instructions: 'How urgent is this ticket?', criteria: ['low', 'medium', 'high'] },
  refund: { type: 'noul', instructions: 'The customer is asking for money back.' },
}, null, 2);

/**
 * Decision models in Model Server: fetch and run Laya locally (in the engine
 * daemon, no Python), keep a TypeSafe key for the hosted Jev, and try either
 * on a state and a few typed questions. Both answer the same request shape,
 * so what is tried here is what an agent tool or the engine's
 * `/v1/decisions` endpoint gets.
 */
export function DecisionModels() {
  useTexts();
  const pushToast = useStore((s) => s.pushToast);
  const settings = useStore((s) => s.settings);
  const refreshSettings = useStore((s) => s.refreshSettings);
  const [catalog, setCatalog] = useState<DecisionCatalogEntry[]>([]);
  const [installed, setInstalled] = useState<InstalledDecisionModel[]>([]);
  const [status, setStatus] = useState<DecisionStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [folder, setFolder] = useState('');

  const refresh = async () => {
    const [c, m, s] = await Promise.all([
      window.nekko.decisionsCatalog().catch(() => []),
      window.nekko.decisionsModels().catch(() => []),
      window.nekko.decisionsStatus().catch(() => null),
    ]);
    setCatalog(c);
    setInstalled(m);
    setStatus(s);
    return m;
  };
  useEffect(() => { void refresh(); }, []);

  const act = async (id: string, run: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(id);
    const res = await run().catch((e: Error) => ({ ok: false, message: e.message }));
    setBusy(null);
    pushToast(res.ok ? 'success' : 'error', res.message);
    await refresh();
    return res;
  };

  const saveKey = async () => {
    await window.nekko.updateSettings({ typesafeApiKey: key.trim() || undefined });
    await refreshSettings();
    setKey('');
    await refresh();
    if (key.trim()) await act('typesafe', () => window.nekko.decisionsCheckTypesafe());
  };

  const folders = installed.filter((m) => m.external);
  const loadedName = status?.local.loaded ? (catalog.find((e) => e.id === status.local.model)?.name ?? installed.find((m) => m.id === status.local.model)?.name) : undefined;
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-soft" title={tx('Pick one option, score on a scale, or true or false, in one pass and without generating text. One is loaded at a time.')}>
        {tx('Answer typed questions about a text or JSON state with calibrated probabilities, for routing, triage and guardrails.')}
      </p>

      {catalog.length > 0 && <h4 className="mt-(--q-group) mb-(--q-heading) quiet-group-label">{tx('Run locally')}</h4>}
      {catalog.map((entry) => (
        <CatalogCard key={entry.id} entry={entry} have={installed.find((m) => m.id === entry.id)} status={status} busy={busy} act={act} refresh={refresh} />
      ))}
      {status && !status.local.available && <p className="py-(--q-tight) text-xs text-ink-faint">{status.local.reason}</p>}

      <div className="mt-(--q-group)">
        <FoldSub title={tx('Your own exports')} meta={folders.length ? (folders.length === 1 ? tx('1 folder') : tx('{n} folders', { n: folders.length })) : tx('An ONNX export of a Laya checkpoint')} data-decision-folders>
          <p className="text-xs text-ink-faint">{tx('A folder with the ONNX export, its tokenizer.json and rl_agent_config.json, read where it is. docs/decision-models.md has the recipe.')}</p>
          {folders.map((m) => (
            <FolderModel key={m.id} model={m} status={status} busy={busy} act={act} />
          ))}
          <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
            <input
              className="quiet-field min-w-0 flex-1 py-1 text-xs"
              aria-label={tx('Export folder')}
              placeholder={tx('Add an export folder, e.g. {path}', { path: 'C:\\models\\laya-en-onnx' })}
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <button
              className="btn btn-ghost py-1 text-xs"
              disabled={!folder.trim() || busy !== null}
              onClick={() => void act('folder', () => window.nekko.decisionsAddFolder(folder)).then((r) => { if (r.ok) setFolder(''); })}
            >
              {tx('Add folder')}
            </button>
          </div>
        </FoldSub>

        <FoldSub title="TypeSafe Jev" meta={status?.typesafe.configured ? tx('Hosted · key saved') : tx('Hosted · needs a key')} data-decision-typesafe>
          <p className="text-xs text-ink-faint">TypeSafe's hosted decision model, with the same questions and answers. Requests go to api.typesafe.ai with your key from console.typesafe.ai.</p>
          <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
            <input
              className="quiet-field min-w-0 flex-1 py-1 text-xs"
              type="password"
              autoComplete="off"
              aria-label={tx('TypeSafe API key')}
              placeholder={settings?.typesafeApiKey ? tx('A key is saved. Paste a new one to replace it.') : tx('TypeSafe API key')}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button className="btn btn-ghost py-1 text-xs" disabled={!key.trim()} onClick={() => void saveKey()}>{tx('Save key')}</button>
            {settings?.typesafeApiKey && !key.trim() && (
              <button className="btn btn-ghost py-1 text-xs text-ink-faint" onClick={() => void saveKey()}>{tx('Remove key')}</button>
            )}
            {status?.typesafe.configured && (
              <button className="btn btn-ghost py-1 text-xs" disabled={busy !== null} onClick={() => void act('typesafe', () => window.nekko.decisionsCheckTypesafe())}>{tx('Check key')}</button>
            )}
          </div>
        </FoldSub>

        <FoldSub title={tx('Try it')} meta={loadedName ? tx('{name} is loaded', { name: loadedName }) : status?.typesafe.configured ? tx('Jev is ready') : tx('Load a model first')} data-decision-try>
          <DecisionPlayground status={status} />
        </FoldSub>
      </div>
    </div>
  );
}

/** A state, some questions, and the answers with their probabilities. */
function DecisionPlayground({ status }: { status: DecisionStatus | null }) {
  const [provider, setProvider] = useState<DecisionProvider>('local');
  const [state, setState] = useState(EXAMPLE_STATE);
  const [questions, setQuestions] = useState(EXAMPLE_QUESTIONS);
  const [result, setResult] = useState<DecisionResponse | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const ready = provider === 'local' ? !!status?.local.loaded : !!status?.typesafe.configured;

  const run = async () => {
    setError('');
    let parsed: DecisionRequest['questions'];
    try {
      parsed = JSON.parse(questions);
    } catch (e) {
      setError(tx('The questions are not valid JSON: {message}', { message: (e as Error).message }));
      return;
    }
    let body: DecisionRequest['state'] = state;
    const trimmed = state.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { body = JSON.parse(trimmed); } catch { /* plain text that happens to start with a brace */ }
    }
    setRunning(true);
    try {
      setResult(await window.nekko.decisionsRun(provider, { state: body, questions: parsed }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="min-w-0 text-xs">
      <div role="radiogroup" aria-label={tx('Decision provider')} className="flex flex-wrap gap-1">
        {(['local', 'typesafe'] as const).map((p) => (
          <button key={p} type="button" role="radio" aria-checked={provider === p} className="quiet-tab" onClick={() => setProvider(p)}>
            {p === 'local' ? tx('Laya (local)') : 'Jev (TypeSafe)'}
          </button>
        ))}
      </div>
      <label className="mt-(--q-inline) block text-ink-faint">{tx('State')}<textarea className="quiet-field mt-(--q-tight) min-h-16 w-full text-xs" value={state} onChange={(e) => setState(e.target.value)} /></label>
      <label className="mt-(--q-inline) block text-ink-faint">{tx('Questions (JSON)')}<textarea className="quiet-field mt-(--q-tight) min-h-40 w-full font-mono text-xs" spellCheck={false} value={questions} onChange={(e) => setQuestions(e.target.value)} /></label>
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <button className="btn btn-primary py-1 text-xs" disabled={running || !ready} onClick={() => void run()}>{running ? tx('Deciding…') : tx('Decide')}</button>
        {!ready && <span className="text-ink-faint">{provider === 'local' ? tx('Load Laya above first.') : tx('Save a TypeSafe key above first.')}</span>}
        {result && <span className="text-ink-faint">{result.model} · {result.latencyMs} ms</span>}
      </div>
      {error && <p role="alert" className="mt-(--q-inline) text-danger-text">{error}</p>}
      {result && (
        <div className="mt-(--q-group) space-y-(--q-group)">
          {Object.entries(result.answers).map(([id, a]) => <AnswerCard key={id} id={id} answer={a} />)}
        </div>
      )}
    </div>
  );
}

function AnswerCard({ id, answer }: { id: string; answer: DecisionAnswer }) {
  if (answer.error) return <p className="text-ink-soft"><span className="font-mono">{id}</span>: {answer.error}</p>;
  const headline = answer.type === 'noul'
    ? tx('{n}% true', { n: Math.round((answer.noul ?? 0) * 100) })
    : answer.type === 'choice'
      ? answer.choice
      : `${answer.score?.toFixed(2)}${answer.legend && answer.score !== undefined ? ` (${answer.legend[String(Math.round(answer.score))] ?? ''})` : ''}`;
  const bars = answer.type === 'noul'
    ? [['true', answer.noul ?? 0], ['false', 1 - (answer.noul ?? 0)]] as const
    : Object.entries(answer.probabilities ?? {}).map(([k, p]) => [answer.legend?.[k] ?? k, p] as const);
  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-xs">{id}</span>
        <span className="text-ink-faint">{answer.type}</span>
        <span className="font-semibold">{headline}</span>
        {answer.confidence !== undefined && <span className="text-ink-faint">{tx('confidence {n}%', { n: Math.round(answer.confidence * 100) })}</span>}
      </div>
      <div className="mt-1 space-y-0.5">
        {bars.map(([label, p]) => (
          <div key={label} className="flex items-center gap-2">
            <span className="w-24 shrink-0 truncate text-ink-faint">{label}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-(--q-wash)">
              <div className="h-full rounded-full bg-info transition-[width] duration-(--dur-med)" style={{ width: `${Math.round(p * 100)}%` }} />
            </div>
            <span className="w-10 shrink-0 text-right tabular-nums text-ink-faint">{Math.round(p * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** An export folder the user added: load it, unload it, or forget it (its files stay). */
function FolderModel({ model, status, busy, act }: {
  model: InstalledDecisionModel;
  status: DecisionStatus | null;
  busy: string | null;
  act: (id: string, run: () => Promise<{ ok: boolean; message: string }>) => Promise<{ ok: boolean; message: string }>;
}) {
  const loaded = !!status?.local.loaded && !!status.local.dir && status.local.dir.replace(/[\/]+$/, '').toLowerCase() === model.dir.replace(/[\/]+$/, '').toLowerCase();
  const [precision, setPrecision] = useState<DecisionPrecision>(model.precisions[0]);
  return (
    <div className="py-(--q-inline)" data-decision-folder={model.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-medium">{model.name}</span>
        {loaded && <LoadedWord />}
        <span className="min-w-0 truncate text-xs text-ink-faint" title={model.dir}>{model.dir}</span>
      </div>
      {loaded && status?.local.ep && (
        <p className="mt-(--q-tight) text-xs text-ink-faint">
          {status.local.loadMs
            ? tx('Running {precision} on {ep}, loaded in {seconds} s', { precision: status.local.precision ?? '', ep: status.local.ep, seconds: (status.local.loadMs / 1000).toFixed(1) })
            : tx('Running {precision} on {ep}', { precision: status.local.precision ?? '', ep: status.local.ep })}
        </p>
      )}
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <select className="models-inline-select" aria-label={tx('Precision')} value={precision} onChange={(e) => setPrecision(e.target.value as DecisionPrecision)} disabled={loaded}>
          {model.precisions.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        {status?.local.available && !loaded && (
          <button className="btn btn-primary py-1 text-xs" disabled={busy !== null} onClick={() => void act(model.id, () => window.nekko.decisionsLoad(model.id, precision))}>
            {busy === model.id ? tx('Loading…') : tx('Load')}
          </button>
        )}
        {loaded && <button className="btn btn-ghost py-1 text-xs" disabled={busy !== null} onClick={() => void act(model.id, () => window.nekko.decisionsUnload())}>{tx('Unload')}</button>}
        <button className="btn btn-ghost py-1 text-xs text-ink-faint" disabled={busy !== null} onClick={() => void act(model.id, () => window.nekko.decisionsDelete(model.id))}>{tx('Remove from list')}</button>
      </div>
    </div>
  );
}

/** A loaded model's status: a dot and a word. */
function LoadedWord() {
  return <span className="inline-flex items-center gap-1 text-xs text-success-text"><StatusDot tone="success" size={6} />{tx('Loaded')}</span>;
}

/** One catalog model: its precisions, the download, and loading what is on disk. */
export function CatalogCard({ entry, have, status, busy, act, refresh }: {
  entry: DecisionCatalogEntry;
  have?: InstalledDecisionModel;
  status: DecisionStatus | null;
  busy: string | null;
  act: (id: string, run: () => Promise<{ ok: boolean; message: string }>) => Promise<{ ok: boolean; message: string }>;
  refresh: () => Promise<InstalledDecisionModel[]>;
}) {
  useTexts();
  const recommended = entry.variants.find((v) => v.recommended) ?? entry.variants[0];
  const [precision, setPrecision] = useState<DecisionPrecision>(recommended.precision);
  const download = useDownloadAction({ group: `decision:${entry.id}:${precision}` });
  const downloading = download.active;
  useEffect(() => {
    if (!downloading) { void refresh(); return; }
    const t = setInterval(() => {
      void refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [downloading, precision, entry.id]);
  const loaded = status?.local.loaded && status.local.model === entry.id;
  const variant = entry.variants.find((v) => v.precision === precision) ?? recommended;
  const bytes = variant.bytes + entry.shared.reduce((n, f) => n + f.bytes, 0);
  return (
    <div className="py-(--q-inline)" data-decision-model={entry.id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-medium" title={[entry.publisher, entry.license, entry.source].filter(Boolean).join(' · ')}>{entry.name}</span>
        {loaded && <LoadedWord />}
        {have && (
          <span className="text-xs text-ink-faint">
            {tx('On disk: {precisions}', { precisions: have.precisions.join(', ') })} · {formatBytes(have.sizeBytes)}
            {loaded && status?.local.ep && ` · ${status.local.loadMs
              ? tx('running {precision} on {ep}, loaded in {seconds} s', { precision: status.local.precision ?? '', ep: status.local.ep, seconds: (status.local.loadMs / 1000).toFixed(1) })
              : tx('running {precision} on {ep}', { precision: status.local.precision ?? '', ep: status.local.ep })}`}
          </span>
        )}
      </div>
      <p className="mt-(--q-tight) text-xs text-ink-soft">{entry.description}</p>
      {(!entry.unavailable || have) && <div className="mt-(--q-inline) flex flex-wrap items-center gap-2">
        <select className="models-inline-select" disabled={downloading} aria-label={tx('{name} precision', { name: entry.name })} value={precision} onChange={(e) => setPrecision(e.target.value as DecisionPrecision)}>
          {entry.variants.map((v) => (
            <option key={v.precision} value={v.precision}>{v.precision}{v.recommended ? ` ${tx('(recommended)')}` : ''} · {formatBytes(v.bytes)}</option>
          ))}
        </select>
        {!entry.unavailable && !have?.precisions.includes(precision) && (
          <button
            className={`btn ${have ? 'btn-ghost' : 'btn-primary'} py-1 text-xs`}
            disabled={busy !== null || downloading}
            onClick={() => void download.run(() => act(entry.id, () => window.nekko.decisionsDownload(entry.id, precision)))}
          >
            {downloading ? tx('Downloading…') : tx('Download {size}', { size: formatBytes(bytes) })}
          </button>
        )}
        {downloading && <DownloadProgress group={download.group} />}
        {have?.precisions.includes(precision) && status?.local.available && !loaded && (
          <button className="btn btn-primary py-1 text-xs" disabled={busy !== null} onClick={() => void act(entry.id, () => window.nekko.decisionsLoad(entry.id, precision))}>
            {busy === entry.id ? tx('Loading…') : tx('Load')}
          </button>
        )}
        {loaded && (
          <button className="btn btn-ghost py-1 text-xs" disabled={busy !== null} onClick={() => void act(entry.id, () => window.nekko.decisionsUnload())}>{tx('Unload')}</button>
        )}
        {have && (
          <button
            className="btn btn-ghost py-1 text-xs text-ink-faint"
            disabled={busy !== null}
            onClick={() => { if (window.confirm(`Delete ${entry.name} from disk?`)) void act(entry.id, () => window.nekko.decisionsDelete(entry.id)); }}
          >
            {tx('Delete')}
          </button>
        )}
      </div>}
      {entry.unavailable && !have && <p className="mt-(--q-tight) text-xs text-ink-faint">{entry.unavailable}</p>}
    </div>
  );
}
