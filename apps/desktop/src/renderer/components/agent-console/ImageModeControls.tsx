import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CLIP_SECONDS,
  DEFAULT_IMAGE_CHAT_PARAMS,
  clipFrames,
  clipSeconds,
  type ImageChatParams,
  type ImageCompanionStatus,
  type LocalModel,
  type Session,
} from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { useModelCatalogVersion } from '../../modelCatalog.js';
import { CheckIcon, CloseIcon, PlusIcon } from '../../icons.js';
import { EASE_OUT } from '../../easing.js';
import { reducedMotionQuery } from '../../motion.js';
import { QuietTabs } from '../primitives/Quiet.js';
import { ConfigPanelFrame } from './ConfigPanelFrame.js';
import { SavedConfigurations } from './SavedConfigurations.js';
import { formatBytes } from '../runtimes/verdict.js';
import { ensureRecommendedOffload } from './imageOffload.js';
import { pickerPlacement } from './pickerPlacement.js';
import { MAX_EDIT_PHOTOS, photoSize } from './photoEdit.js';
import { computerIdOf } from '@nekko-agent/shared';
import { stageOwner, DETAILS, PHOTO_SHAPES, detailOf, clipShapeFrom, editChoice, readPictureModels, saveStageFields, stageWrite, stepsFor } from './photoStage.js';
import './photoStart.css';
import './photoStage.css';

export const IMAGE_SIZES = ['512x512', '768x768', '1024x1024', '576x1024', '768x1024', '1024x768', '1024x576', '1344x768', '768x1344'];
export function imageSizeLabel(size: string): string {
  const [w, h] = size.split('x').map(Number);
  if (!(w > 0 && h > 0)) return size;
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const d = gcd(w, h);
  return `${w / d}:${h / d} · ${w}×${h}`;
}
/** Shapes named for where the picture goes, most used first (the introduction's "Designed for your destination"). */
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
const ratioOf = (size: string) => imageSizeLabel(size).split(' · ')[0];

/** The shape itself, drawn at its ratio inside a 16px box. */
export function ShapeGlyph({ size }: { size: string }) {
  const [w, h] = size.split('x').map(Number);
  const scale = 14 / Math.max(w || 1, h || 1);
  return (
    <span className="photo-shape-glyph" aria-hidden="true">
      <span style={{ width: Math.max(6, Math.round((w || 1) * scale)), height: Math.max(6, Math.round((h || 1) * scale)) }} />
    </span>
  );
}

/**
 * A trigger in the composer row and the one floating surface it opens,
 * portalled out of the composer's clipping and placed like the model picker.
 * Escape and a press outside close it and hand focus back to the trigger.
 */
export function PhotoMenu({ trigger, label, role = 'listbox', width = 320, disabled, triggerProps, className = 'ctl-menu', children }: {
  trigger: React.ReactNode;
  label: string;
  role?: 'listbox' | 'dialog' | 'menu';
  width?: number;
  disabled?: boolean;
  triggerProps?: Record<string, unknown>;
  className?: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = (focus = true) => { setOpen(false); if (focus) button.current?.focus(); };

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => { if (button.current) setPlace(pickerPlacement(button.current.getBoundingClientRect(), window.innerWidth, window.innerHeight, width)); };
    position();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => { window.removeEventListener('resize', position); document.removeEventListener('scroll', position, true); };
  }, [open, width]);

  useEffect(() => {
    if (!open) return;
    // The chosen row (or the first) takes focus, so arrows and Enter work at once.
    (pop.current?.querySelector<HTMLElement>('[aria-selected="true"], [aria-checked="true"], input, [role="option"], [role="menuitemradio"]'))?.focus();
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!button.current?.contains(t) && !pop.current?.contains(t)) close(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey, true); };
  }, [open]);

  const onListKey = (e: React.KeyboardEvent) => {
    if (role === 'dialog' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const rows = [...(pop.current?.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled), [role="menuitemradio"]:not(:disabled)') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
    e.preventDefault();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`${className} max-w-full`}
        aria-haspopup={role}
        aria-expanded={open}
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        {...triggerProps}
      >
        {trigger}
      </button>
      {open && createPortal(
        <div ref={pop} role={role} aria-label={label} className="photo-menu quiet-popover fixed z-50 flex flex-col overflow-y-auto p-2" style={place} onKeyDown={onListKey}>
          {children(() => close())}
        </div>,
        document.body,
      )}
    </>
  );
}

export function OptionRow({ selected, onPick, children, ...rest }: { selected: boolean; onPick: () => void; children: React.ReactNode } & Record<string, unknown>) {
  return (
    <button type="button" role="option" aria-selected={selected} className="photo-menu-row quiet-row" onClick={onPick} {...rest}>
      {children}
      {selected && <CheckIcon className="ml-auto h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
    </button>
  );
}

/** The picture model's name, for the folded Configurations chip. */
export function usePictureModelName(modelId: string | undefined): string | undefined {
  const [name, setName] = useState<string | undefined>();
  const catalog = useModelCatalogVersion();
  useEffect(() => {
    let live = true;
    if (!modelId) { setName(undefined); return; }
    window.nekko.engineModels().then((ms) => { if (live) setName(ms.find((m) => m.id === modelId)?.name); }).catch(() => {});
    return () => { live = false; };
  }, [modelId, catalog]);
  return name;
}

const capabilityLine = (status: ImageCompanionStatus | null | undefined) => {
  const can = status?.capabilities ?? [];
  if (can.includes('create') && can.includes('edit')) return 'Makes and edits pictures';
  if (can.includes('edit')) return 'Edits photos';
  if (can.includes('create')) return 'Makes pictures';
  return can.includes('video') ? 'Makes clips from words or a photo' : '';
};

/** Words that start a request; the person finishes them. */
const STARTERS = {
  photo: [
    { label: 'Remove', text: 'Remove ' },
    { label: 'Background', text: 'Change the background to ' },
    { label: 'Light', text: 'Change the light to ' },
    { label: 'Style', text: 'Turn it into the style of ' },
  ],
  video: [
    { label: 'Slow zoom', text: 'The camera slowly zooms in on ' },
    { label: 'Pan', text: 'The camera pans slowly from left to right across ' },
    { label: 'Only the sky', text: 'Only the sky moves; everything else stays still.' },
  ],
} as const;

/** The model a chat last used in each mode, so going to Video and back does not lose Photo's pick. Until the app quits. */
const lastModel = new Map<string, string>();

/** What the box holds for the stage, and what the stage can do to it. */
export interface StagePhotos {
  photos: readonly string[];
  /** Whether the stage is drawing its photos: false while setup stands in for it, and once it is gone. */
  onShown?: (shown: number) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  /** Put this photo first: an edit takes the first one's shape. */
  onFirst: (index: number) => void;
  onPreview: (src: string) => void;
  /** Start the draft with these words. */
  onStarter: (text: string) => void;
  /** Nothing here can edit: open the offer of a model that can. */
  onGetEditModel: () => void;
}

/** The frame fits this box at the picture's shape. */
const EASEL = { width: 212, height: 164 };
const fit = (width: number, height: number, max: { width: number; height: number }) => {
  const scale = Math.min(max.width / width, max.height / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
};

/**
 * The stage: Photo's and Video's Configurations, inside the message box. On the
 * left the picture to be, in its shape: empty for a new one, the photo for an
 * edit, with sheets behind it for a clip's length. On the right the few choices
 * that fit it, with how it samples behind More. Each change is saved on the
 * chat, so it survives switching tabs and is what the next prompt runs with.
 * Picking a model adopts its family's tuned steps and CFG (FLUX.2 klein wants 4
 * and 1, SD3.5 28 and 4.5).
 */
export function ImageModeControls({ session, onChange, busy, kind = 'photo', stage, onFold }: { session: Session; onChange: (s: Session) => void; busy: boolean; kind?: 'photo' | 'video'; stage?: StagePhotos; onFold?: () => void }) {
  const pushToast = useStore((s) => s.pushToast);
  const setView = useStore((s) => s.setView);
  const params: ImageChatParams = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...session.imageParams };
  const paired = !!computerIdOf(session.id);
  const [lengthOwner, setLengthOwner] = useState<string>();
  useEffect(() => {
    let live = true;
    setLengthOwner(undefined);
    if (paired && kind === 'video') {
      void stageOwner(session.id).then(owner => {
        if (live && owner?.photoFieldsSupported) setLengthOwner(session.id);
      }).catch(() => {});
    }
    return () => { live = false; };
  }, [paired, kind, session.id]);
  const photo = stage?.photos[0];
  const [library, setLibrary] = useState<{ kind: 'photo' | 'video'; models: LocalModel[]; statuses: Record<string, ImageCompanionStatus | null> } | null>(null);
  const [runtime, setRuntime] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [more, setMore] = useState(false);
  /** The photo the offer of a model that edits was turned down for. */
  const [notNow, setNotNow] = useState<string>();

  // The settings as they are now, not as they were when a photo began to load: each change touches only its own fields.
  const latest = useRef(session);
  latest.current = session;
  const saves = useRef(0);
  const save = (change: Partial<ImageChatParams> | { imageShape: { width: number; height: number } }) => {
    const measuredShape = 'imageShape' in change ? change.imageShape : undefined;
    const patch = 'imageShape' in change ? change.imageShape : change;
    const before = latest.current;
    const imageParams = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...before.imageParams, ...patch };
    const mine = ++saves.current;
    const show = (s: Session) => { latest.current = s; onChange(s); };
    // Shown at once, so the slider and the frame follow the hand; the saved chat follows, unless a newer change is on its way.
    show({ ...before, imageParams });
    const write = async () => {
      const saved = await saveStageFields(session.id, patch, measuredShape);
      if (saved && Object.entries(patch).some(([key, value]) =>
        (saved.imageParams?.[key as keyof ImageChatParams] ?? null) !== (value ?? null))) {
        throw new Error('The computer did not save these picture settings. Check for an update and try again.');
      }
      return saved;
    };
    return (measuredShape ? write() : stageWrite(session.id, write)).then((s) => {
      if (!s) throw new Error('This chat could not be saved.');
      if (mine === saves.current) show(s);
      if (measuredShape && (s.imageParams?.width !== measuredShape.width || s.imageParams.height !== measuredShape.height)) return false;
      return true;
    }).catch((e: Error) => { if (mine === saves.current) show(before); pushToast('error', e.message); });
  };

  // Read again when a download lands or a model is deleted, so an open chat lists a new model.
  const catalog = useModelCatalogVersion();
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    readPictureModels().then(({ models, statuses }) => { if (live) setLibrary({ kind, models, statuses }); })
      .catch(() => { if (live) setLibrary((cur) => cur ?? { kind, models: [], statuses: {} }); });
    window.nekko.engineStatus().then((s) => { if (live) setRuntime(!!s.diffusionInstall?.binPath); }).catch(() => {});
    return () => { live = false; };
  }, [catalog, kind, reads]);
  const statuses = library?.statuses ?? {};
  // Video lists the models that make clips; Photo every model that does more than that.
  const listed = library?.kind === kind ? library.models.filter((m) => {
    const can = statuses[m.id]?.capabilities ?? [];
    if (kind === 'photo' && m.id === params.modelId) return true;
    return kind === 'video' ? can.includes('video') : !can.includes('video') || can.includes('create') || can.includes('edit');
  }) : null;

  const choose = async (modelId: string) => {
    // A model that only fits with CPU offload gets it before its first load.
    const model = listed?.find((m) => m.id === modelId);
    if (model) await ensureRecommendedOffload(model).catch(() => false);
    const defaults = statuses[modelId]?.defaults;
    await save({ modelId, ...(defaults ? { steps: defaults.steps, cfgScale: defaults.cfgScale } : {}) });
  };
  // A new chat starts on the first model rather than on nothing, and a mode comes back to the model it had.
  useEffect(() => {
    if (paired || !listed?.length) return;
    const mine = `${session.id}:${kind}`;
    if (params.modelId && listed.some((m) => m.id === params.modelId)) { lastModel.set(mine, params.modelId); return; }
    void choose(listed.find((m) => m.id === lastModel.get(mine))?.id ?? listed[0].id);
  }, [library, kind, params.modelId]);

  const onShown = stage?.onShown;
  const needsModel = !!listed && !listed.length;
  const editing = kind === 'photo' && !!photo;
  const choice = editing && library ? editChoice(params.modelId, library.models, statuses) : null;
  const allVisible = editing && !more && !(choice?.kind === 'none' && notNow !== photo);
  const visible = needsModel || !photo ? 0 : allVisible ? stage?.photos.length ?? 0 : 1;
  useLayoutEffect(() => {
    onShown?.(visible);
    return () => onShown?.(0);
  }, [onShown, visible]);

  const companions = (params.modelId && statuses[params.modelId]) || null;
  useEffect(() => setFetching(false), [params.modelId]);
  useEffect(() => {
    if (!fetching || !params.modelId) return;
    const t = setInterval(() => {
      void window.nekko.engineImageCompanions(params.modelId as string).then(async (c) => {
        if (c?.ready) { setFetching(false); setReads((n) => n + 1); return; }
        const relevant = (await window.nekko.engineDownloads()).filter((job) => job.target === params.modelId && job.id.startsWith('image-companions:'));
        if (relevant.length && !relevant.some((job) => ['queued', 'downloading', 'verifying'].includes(job.state))) {
          setFetching(false);
          pushToast('error', 'Image setup did not finish. Open Model Server > Downloads for details, then retry.');
        }
      }).catch(() => setFetching(false));
    }, 3000);
    return () => clearInterval(t);
  }, [fetching, params.modelId]);
  const fetchCompanions = async () => {
    if (!params.modelId) return;
    const res = await window.nekko.engineDownloadImageCompanions(params.modelId).catch((e: Error) => ({ ok: false, message: e.message }));
    pushToast(res.ok ? 'info' : 'error', res.message);
    if (res.ok) setFetching(true);
  };

  // The photo's own size: an edit keeps its shape, and a clip starts in the nearest one offered.
  const [own, setOwn] = useState<{ src: string; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!photo) { setOwn(null); return; }
    let live = true;
    const measure = async () => {
      const size = await photoSize(photo);
      if (!live) return;
      setOwn({ src: photo, ...size });
      const shape = kind === 'video' ? clipShapeFrom(session.id, photo, size) : null;
      if (shape && await save({ imageShape: shape })) clipShapeFrom(session.id, photo, size, true);
    };
    void (kind === 'video' ? stageWrite(session.id, measure) : measure()).catch(() => {});
    return () => { live = false; };
  }, [photo, kind, session.id]);

  if (needsModel) {
    return (
      <ConfigPanelFrame kind={kind} busy={busy} onFold={onFold}>
        <div className="config-setup" data-photo-setup-card>
          <span className="config-setup-title">{kind === 'video' ? 'No video model yet' : 'No picture model yet'}</span>
          <p className="config-note">{kind === 'video' ? 'A video model makes clips from words or a photo, on this computer. Send stays off until one is ready.' : 'A picture model makes and edits pictures on this computer. Send stays off until one is ready.'}</p>
          <button type="button" className="photo-menu-link m-0" onClick={() => setView('modelserver')}>Get one in Model Server</button>
        </div>
      </ConfigPanelFrame>
    );
  }

  const size = `${params.width}x${params.height}`;
  const shape = PHOTO_SHAPES.find((s) => s.size === size);
  const current = listed?.find((m) => m.id === params.modelId);

  const modelName = (choice?.kind === 'switched' ? choice.model.name : current?.name) ?? (listed ? 'Choose a model' : 'Loading…');
  // The menu offers what can do the job at hand.
  const offered = editing && choice?.kind !== 'none' ? (listed ?? []).filter((m) => statuses[m.id]?.capabilities?.some((c) => c !== 'create')) : listed ?? [];
  const seconds = clipSeconds(params.videoFrames);
  const framed = editing && own?.src === photo ? own : params;
  const box = fit(framed.width, framed.height, kind === 'video' ? { ...EASEL, width: 184 } : EASEL);
  const starters = photo && choice?.kind !== 'none' && (
    <div className="stage-row" data-stage-starters>
      {STARTERS[kind].map((s) => <button key={s.label} type="button" className="config-shape" disabled={busy} title={s.text.trim()} onClick={() => stage?.onStarter(s.text)}>{s.label}</button>)}
    </div>
  );
  const shapes = (
    <div className="stage-row" data-config-shape={size} data-size={size}>
      <span>Shape</span>
      <div role="radiogroup" aria-label="Shape" className="config-shapes">
        {!shape && (
          <button type="button" role="radio" aria-checked className="config-shape" data-photo-shape-option={size} title={`Custom · ${size.replace('x', '×')}, kept from before`}>
            <ShapeGlyph size={size} />Custom · {size.replace('x', '×')}
          </button>
        )}
        {PHOTO_SHAPES.map((s) => (
          <button key={s.size} type="button" role="radio" aria-checked={s.size === size} aria-label={`${s.label}, ${ratioOf(s.size)}`} disabled={busy} className="config-shape stage-shape" data-photo-shape-option={s.size} title={`${s.label} ${ratioOf(s.size)}: ${s.uses}`}
            onClick={() => { const [width, height] = s.size.split('x').map(Number); if (s.size !== size) void save({ width, height }); }}>
            <ShapeGlyph size={s.size} />
          </button>
        ))}
      </div>
    </div>
  );
  const modelRow = (
    <div className="stage-row">
      <span>Model</span>
      <PhotoMenu
        label="Image model"
        disabled={busy || !listed}
        width={340}
        className="stage-model"
        triggerProps={{ 'data-photo-model-trigger': true, 'data-config-persona': kind }}
        trigger={<><span className="min-w-0 truncate">{modelName}</span><span className="ctl-caret shrink-0">▾</span></>}
      >
        {(close) => <>
          {offered.map((m) => (
            <OptionRow key={m.id} selected={m.id === (choice?.kind === 'switched' ? choice.model.id : params.modelId)} onPick={() => { close(); if (m.id !== params.modelId) void choose(m.id); }} data-photo-model-option={m.id}>
              <span className="flex min-w-0 flex-col items-start">
                <span className="truncate text-xs font-medium">{m.name}</span>
                <span className="text-2xs text-ink-faint">{[capabilityLine(statuses[m.id]), formatBytes(m.sizeBytes)].filter(Boolean).join(' · ')}</span>
              </span>
            </OptionRow>
          ))}
          <button type="button" className="photo-menu-link" onClick={() => { close(); setView('modelserver'); }}>{kind === 'video' ? 'More video models' : 'More picture models'}</button>
        </>}
      </PhotoMenu>
    </div>
  );
  const saved = <SavedConfigurations mode={kind} session={session} onChange={onChange} busy={busy} />;
  const moreButton = <button type="button" className="stage-more" data-photo-advanced aria-expanded={false} disabled={busy} onClick={() => setMore(true)}>More ›</button>;
  const setup = !runtime ? (
    <button className="ctl-toggle self-start whitespace-nowrap text-[var(--warning)]" onClick={() => setView('modelserver')} title="Image models run in stable-diffusion.cpp">
      Finish photo setup in Models
    </button>
  ) : companions && !companions.ready && choice?.kind !== 'switched' ? (
    <button
      className="ctl-toggle self-start whitespace-nowrap text-[var(--warning)]"
      disabled={fetching}
      onClick={() => void fetchCompanions()}
      title={`${companions.label} needs ${companions.files.filter((f) => !f.path).map((f) => f.role).join(', ')}`}
    >
      {fetching ? 'Downloading setup files…' : `Finish image setup · Download ${gb(companions.missingBytes)}`}
    </button>
  ) : null;
  const num = (label: string, value: number, patch: (n: number) => Partial<ImageChatParams>, opts: { min: number; max: number; step?: number; width: string }) => (
    <NumField label={label} value={value} disabled={busy} {...opts} onCommit={(n) => void save(patch(n))} />
  );

  let rail: React.ReactNode;
  if (more && kind === 'photo') {
    rail = <div className="stage-rail" key="more" data-photo-more>
      <div className="stage-row"><button type="button" className="stage-more" autoFocus onClick={() => setMore(false)}>‹ Back</button></div>
      <p className="config-note">More steps take longer; guidance sets how closely it follows your words. Seed −1 gives a fresh variation.</p>
      <div className="stage-row flex-wrap">
        {/* An edit on another model runs at that model's own steps and guidance. */}
        {choice?.kind !== 'switched' && <>
          {num('Steps', params.steps, (steps) => ({ steps }), { min: 1, max: 100, width: 'w-12' })}
          {num('Guidance', params.cfgScale, (cfgScale) => ({ cfgScale }), { min: 0, max: 30, step: 0.5, width: 'w-12' })}
        </>}
        {num('Seed', params.seed, (seed) => ({ seed }), { min: -1, max: 2 ** 31 - 1, width: 'w-24' })}
      </div>
      <div className="stage-row">
        {companions && <button type="button" className="stage-more" disabled={busy} onClick={() => void save({ ...companions.defaults, seed: -1 })}>Restore defaults</button>}
        {saved}
      </div>
    </div>;
  } else if (choice?.kind === 'none' && notNow !== photo) {
    rail = <div className="stage-rail" key="none" data-stage-no-edit>
      <p className="stage-say">{current?.name ?? 'This model'} makes new pictures but can't change one.</p>
      <p className="config-note">Your photo and words are kept.</p>
      <div className="stage-row">
        <button type="button" className="btn btn-primary py-1 text-xs" onClick={stage?.onGetEditModel}>Get a model that edits</button>
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => setNotNow(photo)}>Not now</button>
      </div>
    </div>;
  } else {
    rail = <div className="stage-rail" key={kind}>
      {starters}
      {kind === 'video' && (
        <label className="stage-row" data-clip-length={seconds}>
          <span>Length</span>
          <input type="range" className="stage-length" min={CLIP_SECONDS[0]} max={CLIP_SECONDS[CLIP_SECONDS.length - 1]} step={1} value={seconds} disabled={busy || (paired && lengthOwner !== session.id)} aria-label="Clip length in seconds" aria-valuetext={`${seconds} seconds`}
            onChange={(e) => void save({ videoFrames: Number(e.target.value) === 2 ? null : clipFrames(Number(e.target.value)) })} />
          <span className="tabular-nums">{seconds} s</span>
        </label>
      )}
      {!editing && shapes}
      {kind === 'photo' && (
        <div className="stage-row">
          <span>Detail</span>
          <QuietTabs role="radiogroup" label="Detail" value={detailOf(params.steps, companions?.defaults.steps ?? DEFAULT_IMAGE_CHAT_PARAMS.steps)}
            items={DETAILS.map((d) => ({ value: d.value, label: d.label, disabled: busy, title: `${stepsFor(d.value, companions?.defaults.steps ?? DEFAULT_IMAGE_CHAT_PARAMS.steps)} steps` }))}
            onChange={(d) => void save({ steps: stepsFor(d, companions?.defaults.steps ?? DEFAULT_IMAGE_CHAT_PARAMS.steps) })} />
        </div>
      )}
      {modelRow}
      {choice?.kind === 'switched' && <p className="stage-switched" role="status" data-stage-switched>Switched for this photo. {current?.name ?? 'The other model'} only makes new ones.</p>}
      {editing && stage ? (
        <div className="stage-row" data-stage-photos>
          <span>Photos</span>
          {stage.photos.map((src, i) => (
            <button key={`${src.slice(0, 24)}-${i}`} type="button" className="stage-thumb" aria-pressed={i === 0} title={i === 0 ? 'The edit takes this photo\'s shape' : 'Make this the first photo'} aria-label={`Photo ${i + 1}`} onClick={() => stage.onFirst(i)}><img src={src} alt="" /></button>
          ))}
          {stage.photos.length < MAX_EDIT_PHOTOS && <button type="button" className="stage-add" onClick={stage.onAdd} title="Add a photo to use in the edit" aria-label="Add another photo"><PlusIcon className="h-3.5 w-3.5" /></button>}
          {moreButton}
        </div>
      ) : kind === 'photo' ? <div className="stage-row">{moreButton}</div> : <div className="stage-row">{saved}</div>}
      {setup}
    </div>;
  }

  return (
    <ConfigPanelFrame kind={kind} busy={busy} onFold={onFold} bare>
      <div className="photo-stage" data-stage={kind}>
        <div className="stage-easel">
          {kind === 'video' && [4, 3, 2, 1].map((n) => (
            <span key={n} className="stage-sheet" data-on={n <= Math.max(1, seconds - 1) || undefined} style={{ width: box.width, height: box.height, '--n': n } as React.CSSProperties} aria-hidden="true" />
          ))}
          <StageFrame width={box.width} height={box.height}>
            {photo ? <>
              <button type="button" className="stage-photo" onClick={() => stage?.onPreview(photo)} title="Click to preview" aria-label="Preview the photo"><img src={photo} alt="" /></button>
              <button type="button" className="stage-remove" onClick={() => stage?.onRemove(0)} disabled={busy} title="Remove the photo" aria-label="Remove the photo"><CloseIcon className="h-3 w-3" /></button>
            </> : (
              <button type="button" className="stage-empty" onClick={stage?.onAdd} title={kind === 'video' ? 'Add a photo to start from' : 'Add a photo to edit'}>
                <span className="stage-ratio">{ratioOf(size)}</span>{shape?.label ?? 'Custom'}
              </button>
            )}
          </StageFrame>
        </div>
        {rail}
      </div>
    </ConfigPanelFrame>
  );
}

/** The frame, turning into its next shape rather than jumping to it. */
function StageFrame({ width, height, children }: { width: number; height: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef({ width, height });
  useLayoutEffect(() => {
    const from = was.current;
    was.current = { width, height };
    if ((from.width === width && from.height === height) || !ref.current?.animate || reducedMotionQuery().matches) return;
    ref.current.animate([{ scale: `${from.width / width} ${from.height / height}` }, { scale: '1' }], { duration: 200, easing: EASE_OUT });
  }, [width, height]);
  return <div ref={ref} className="stage-frame" style={{ width, height }} data-stage-frame>{children}</div>;
}

/** A number the user types freely; only a valid value is saved, and a bad one snaps back on blur. */
function NumField({ label, value, min, max, step = 1, width, disabled, onCommit }: { label: string; value: number; min: number; max: number; step?: number; width: string; disabled: boolean; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const valid = (t: string) => { const n = Number(t); return t.trim() !== '' && Number.isFinite(n) && n >= min && n <= max && (step !== 1 || Number.isInteger(n)) ? n : null; };
  return (
    <label className="ctl-menu shrink-0" title={label}>
      <span className="ctl-menu-label">{label}</span>
      <input
        type="number"
        aria-label={label}
        className={`${width} bg-transparent text-ink outline-hidden`}
        min={min}
        max={max}
        step={step}
        value={text}
        disabled={disabled}
        onChange={(e) => { setText(e.target.value); const n = valid(e.target.value); if (n !== null && n !== value) onCommit(n); }}
        onBlur={() => { if (valid(text) === null) setText(String(value)); }}
      />
    </label>
  );
}
