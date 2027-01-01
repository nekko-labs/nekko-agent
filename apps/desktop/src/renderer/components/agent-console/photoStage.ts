import { computerIdOf, DEFAULT_IMAGE_CHAT_PARAMS } from '@nekko-agent/shared';
import type { MediaConfiguration, ChatMessage, GeneratedImageMeta, ImageChatParams, ImageCompanionStatus, LocalModel } from '@nekko-agent/shared';
import { EASE_OUT } from '../../easing.js';
import { reducedMotionQuery } from '../../motion.js';
import { missingPicture } from './PictureNotHere.js';

/** The Photo and Video stage's rules, apart from how it draws (spec/chat/chat-modes-and-configurations.md, The stage). */

/** How fine a picture is drawn, as a share of the steps its model was tuned for. */
export const DETAILS = [
  { value: 'quick', label: 'Quick', share: 0.5 },
  { value: 'standard', label: 'Standard', share: 1 },
  { value: 'fine', label: 'Fine', share: 1.5 },
] as const;
export type Detail = (typeof DETAILS)[number]['value'];

export const stepsFor = (detail: Detail, base: number): number =>
  Math.min(100, Math.max(1, Math.round(base * DETAILS.find((d) => d.value === detail)!.share)));

/** The detail these steps amount to on a model tuned for `base`, or null for a number typed by hand. */
export const detailOf = (steps: number, base: number): Detail | null =>
  (['standard', 'quick', 'fine'] as const).find((d) => stepsFor(d, base) === steps) ?? null;

export type EditChoice =
  /** The chat's own model changes photos (or, for a clip model, starts from one). */
  | { kind: 'own' }
  /** It cannot, and this one, ready on this computer, can. */
  | { kind: 'switched'; model: LocalModel; status: ImageCompanionStatus }
  | { kind: 'none' };

/** Which model an edit runs on, so a photo is never ignored by a model that only makes new pictures. */
export function editChoice(modelId: string | undefined, models: LocalModel[], statuses: Record<string, ImageCompanionStatus | null>): EditChoice {
  const can = (id: string | undefined, what: 'edit' | 'video') => !!id && !!statuses[id]?.capabilities?.includes(what);
  if (can(modelId, 'edit') || can(modelId, 'video')) return { kind: 'own' };
  const model = models.find((m) => m.modality === 'image' && can(m.id, 'edit') && statuses[m.id]!.ready);
  return model ? { kind: 'switched', model, status: statuses[model.id]! } : { kind: 'none' };
}

/** The settings an edit on another model runs with: the same detail, at that model's own steps and guidance. */
export function switchedParams(params: ImageChatParams, own: ImageCompanionStatus | null, to: { model: LocalModel; status: ImageCompanionStatus }): ImageChatParams & { modelId: string } {
  const detail = (own && detailOf(params.steps, own.defaults.steps)) || 'standard';
  return { ...params, modelId: to.model.id, steps: stepsFor(detail, to.status.defaults.steps), cfgScale: to.status.defaults.cfgScale };
}

/** The picture models on this computer and what each can do. */
export async function readPictureModels(): Promise<{ models: LocalModel[]; statuses: Record<string, ImageCompanionStatus | null> }> {
  const models = (await window.nekko.engineModels()).filter((m) => m.modality === 'image');
  const statuses = Object.fromEntries(await Promise.all(
    models.map(async (m) => [m.id, await window.nekko.engineImageCompanions(m.id).catch(() => null)] as const),
  ));
  return { models, statuses };
}

/** The offered shape closest to a photo's, so a clip that starts from it is not squeezed. */
export function nearestShape<T extends { size: string }>(shapes: readonly T[], photo: { width: number; height: number }): T {
  const off = (s: T) => { const [w, h] = s.size.split('x').map(Number); return Math.abs(Math.log((w / h) / (photo.width / photo.height))); };
  return shapes.reduce((best, s) => (off(s) < off(best) ? s : best));
}

export const PHOTO_SHAPES = [
  { size: '1024x1024', label: 'Square', uses: 'Icons, profile pictures, posts' },
  { size: '1024x576', label: 'Wide', uses: 'YouTube thumbnails, backgrounds' },
  { size: '576x1024', label: 'Tall', uses: 'Phone wallpapers, stories' },
  { size: '1024x768', label: 'Landscape', uses: 'Photos, slides' },
  { size: '768x1024', label: 'Portrait', uses: 'Posters, prints' },
];

/** The photo a clip's shape was last taken from, so unfolding the stage does not undo a shape picked after. */
const shapedFor = new Map<string, string>();
/** The shape a clip takes from a photo of this size, the first time a chat's box holds that photo. */
export function clipShapeFrom(sessionId: string, photo: string, size: { width: number; height: number }, committed = false): { width: number; height: number } | null {
  // Keep a compact fingerprint, never the photo data URL itself.
  let hash = 2166136261;
  for (let i = 0; i < photo.length; i++) hash = Math.imul(hash ^ photo.charCodeAt(i), 16777619);
  const fingerprint = photo.length + ':' + hash;
  if (shapedFor.get(sessionId) === fingerprint) return null;
  if (committed) shapedFor.set(sessionId, fingerprint);
  const [width, height] = nearestShape(PHOTO_SHAPES, size).size.split('x').map(Number);
  return { width, height };
}

/** The size Again asks for: a picture's own, and for a clip the shape it was asked in, because the engine sets a clip's pixels itself (832×480). */
export function againSize(meta: GeneratedImageMeta): { width: number; height: number } {
  if (!meta.video) return { width: meta.width, height: meta.height };
  const size = meta.video.requested;
  if (size && size.width > 0 && size.height > 0) return { width: size.width, height: size.height };
  const [width, height] = nearestShape(PHOTO_SHAPES, meta).size.split('x').map(Number);
  return { width, height };
}

export interface PictureVersion {
  /** `pictureId` of its reply and its place there. */
  id: string;
  src: string;
  prompt: string;
  /** The photos the reply was made from; the first is what it is compared with. */
  from: string[];
  missingSource?: boolean;
  firstSource?: string;
  meta?: GeneratedImageMeta;
}

/** One picture's id: a reply can hold several. */
export const pictureId = (messageId: string, index: number) => (index ? `${messageId}#${index}` : messageId);

/** Every picture this chat made, in order, with the words and photos it came from. */
export function pictureVersions(messages: readonly ChatMessage[]): PictureVersion[] {
  const out: PictureVersion[] = [];
  let asked: ChatMessage | undefined;
  for (const m of messages) {
    if (m.role === 'user') asked = m;
    if (m.role !== 'assistant' || !m.generated) continue;
    const first = asked?.images?.[0];
    const firstSource = first && !missingPicture(first) ? first : undefined;
    const from = (asked?.images ?? []).filter((p) => !missingPicture(p));
    const prompt = typeof asked?.content === 'string' ? asked.content : '';
    m.images?.forEach((src, i) => { if (!missingPicture(src)) out.push({ id: pictureId(m.id, i), src, prompt, from, firstSource, missingSource: from.length !== (asked?.images?.length ?? 0), meta: m.generated }); });
  }
  return out;
}

/** `step 7 of 28` in a progress label, as a share; null while the model loads. */
export function stepShare(label: string): number | null {
  const m = /step (\d+) of (\d+)/.exec(label);
  return m && Number(m[2]) > 0 ? Math.min(1, Number(m[1]) / Number(m[2])) : null;
}

/** The last picture's own time with this model, in words: what the next one will roughly take. */
export function lastPictureTime(messages: readonly ChatMessage[], modelId: string | undefined): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const result = messages[i].generated;
    if (result && !result.video && result.modelId === modelId) return result.ms > 0 ? result.ms / 1000 : null;
  }
  return null;
}

const FLIGHT_MS = 280;

export interface Flight { node: HTMLElement; rect: DOMRect }

/** A copy of a picture or frame where it is now, or null when nothing should move. */
export function captureFlight(el: Element | null | undefined): Flight | null {
  if (!el || document.hidden || reducedMotionQuery().matches || typeof el.animate !== 'function') return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? { node: el.cloneNode(true) as HTMLElement, rect } : null;
}

/**
 * Move the copy to where the picture lives next (docs/design-system.md, Motion):
 * from the stage to the reply on Send, and back on Edit and Animate. `find` is
 * asked each frame until the new place is drawn; when it never is, the copy just goes.
 */
export function playFlight(flight: Flight | null, find: () => Element | null): void {
  if (!flight) return;
  const { node, rect } = flight;
  node.removeAttribute('id');
  node.setAttribute('aria-hidden', 'true');
  node.inert = true;
  Object.assign(node.style, {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
    maxWidth: 'none', margin: '0', zIndex: '60', pointerEvents: 'none', animation: 'none', transformOrigin: 'top left',
  });
  document.body.append(node);
  const started = performance.now();
  const look = () => {
    const target = find();
    const to = target?.getBoundingClientRect();
    if (!target || !to || to.width === 0) {
      if (performance.now() - started < 500) requestAnimationFrame(look); else node.remove();
      return;
    }
    target.animate([{ opacity: 0 }, { opacity: 0 }], FLIGHT_MS);
    const move = node.animate([
      { transform: 'none' },
      { transform: `translate(${to.left - rect.left}px, ${to.top - rect.top}px) scale(${to.width / rect.width}, ${to.height / rect.height})` },
    ], { duration: FLIGHT_MS, easing: EASE_OUT, fill: 'forwards' });
    const done = () => node.remove();
    move.finished.then(done, done);
  };
  requestAnimationFrame(look);
}

// Serialize full settings snapshots for each chat, including across stage remounts.
const pending = new Map<string, Promise<void>>();
export function stageWrite<T>(id: string, write: () => Promise<T>): Promise<T> {
  const result = (pending.get(id) ?? Promise.resolve()).then(write);
  const tail = result.then(() => {}, () => {});
  pending.set(id, tail);
  void tail.then(() => { if (pending.get(id) === tail) pending.delete(id); });
  return result;
}

/** A later slider choice can queue while an earlier one is saving. */
export async function awaitStage(id: string): Promise<void> {
  while (pending.has(id)) await pending.get(id);
}

/** The owning computer answers page reads. Old hosts do not advertise field patches. */
export async function stageOwner(id: string) {
  if (!computerIdOf(id)) return null;
  const page = await window.nekko.getSessionPage(id, null, 1);
  if (!page || page.savedCopy) throw new Error('Connect to the computer that owns this chat.');
  return page as typeof page & { photoFieldsSupported?: boolean };
}

export async function stageSettings(id: string) {
  return await stageOwner(id) ?? (window.nekko.photoSettings?.(id) ?? window.nekko.getSession(id, { pictures: 'refs' }));
}

/** Only legacy hosts require a whole settings object. Read it at the front of the write queue. */
export async function saveStageFields(id: string, patch: Partial<ImageChatParams>, shape?: { width: number; height: number }) {
  const owner = await stageOwner(id);
  if (owner ? owner.photoFieldsSupported === true : await window.nekko.photoFields?.()) {
    return window.nekko.setSessionOptions(id, shape ? { imageShape: shape } : { imageFields: patch });
  }
  const current = owner ?? await window.nekko.getSession(id, { pictures: 'refs' });
  if (!current) throw new Error('This chat could not be saved.');
  const imageParams = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...current.imageParams, ...patch };
  if (owner) {
    if ('videoFrames' in patch) throw new Error('Update the paired computer to change clip length.');
    delete imageParams.videoFrames;
  }
  return window.nekko.setSessionOptions(id, { imageParams });
}

/** Apply a preset without carrying the viewer's sampling defaults to a paired host. */
export async function pairedPreset(id: string, config: MediaConfiguration) {
  const owner = await stageOwner(id);
  if (!owner) throw new Error('Expected a paired chat.');
  const fields: Partial<ImageChatParams> = { ...(config.params as Partial<ImageChatParams>) };
  if (config.mode === 'video') fields.videoFrames ??= null;
  if (owner.photoFieldsSupported) return window.nekko.setSessionOptions(id, { imageFields: fields });
  const imageParams = { ...owner.imageParams, ...fields };
  delete imageParams.videoFrames;
  return window.nekko.setSessionOptions(id, { imageParams: imageParams as ImageChatParams });
}
