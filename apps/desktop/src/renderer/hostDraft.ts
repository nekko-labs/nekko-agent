import type { ComposerDraft } from '@nekko-agent/shared';
import { clearDraft, loadDraft, saveDraft } from './composerDrafts.js';

export type LiveDraft = ComposerDraft & { paths: string[] };
const empty: LiveDraft = { text: '', images: [], videos: [], paths: [] };
const debounceMs = 400;
const mounted = new Map<string, HostDraft>();
const seeds = new Map<string, { revision: string; draft: ComposerDraft }>();

const sameList = (a: string[], b: string[]) => a === b || (a.length === b.length && a.every((item, i) => item === b[i]));
function same(a: ComposerDraft | null, b: ComposerDraft | null): boolean {
  return a === b || (!!a && !!b && a.text === b.text && sameList(a.images, b.images) && sameList(a.videos, b.videos));
}
function portable({ text, images, videos }: LiveDraft, localFrames: boolean): ComposerDraft | null {
  // Local references aren't portable. The host validates the data URLs and its own size limits.
  const pictures = localFrames ? [] : images.filter((src) => src.startsWith('data:image/'));
  const clips = videos.filter((src) => src.startsWith('data:video/'));
  return text || pictures.length || clips.length ? { text, images: pictures, videos: clips } : null;
}

/** The latest editable composer, including device-local paths. No parked fallback. */
export function liveDraft(id: string): LiveDraft | undefined {
  const entry = mounted.get(id);
  return entry?.apply ? entry.current : undefined;
}

/** Run on has already CAS-written this draft on the destination. Keep its full media until mount. */
export function seedHostDraft(id: string, revision: string, draft: ComposerDraft): void {
  const entry = mounted.get(id);
  if (entry) entry.seed(revision, draft);
  else seeds.set(id, { revision, draft });
}

/** Freeze source writes before Run on reads/clears its revision. Finish only on a successful handoff. */
export async function pauseHostDraft(id: string): Promise<{ resume: () => void; finish: () => void }> {
  const entry = mounted.get(id);
  if (entry) {
    entry.paused = true;
    await entry.pending;
  }
  return {
    resume: () => {
      if (!entry) return;
      entry.paused = false;
      entry.refresh();
      entry.flush();
      entry.release();
    },
    finish: () => {
      clearDraft(id);
      seeds.delete(id);
      if (!entry) return;
      entry.finished = true;
      entry.release();
    },
  };
}

/** Park a refused send even if its composer remounted while admission was pending. */
export function restoreHostDraft(id: string, draft: LiveDraft): void {
  const entry = mounted.get(id);
  if (!entry) { saveDraft(id, draft); return; }
  if (entry.paused || entry.finished) return;
  entry.update(draft);
  entry.apply?.(draft);
  entry.flush();
}

export function hasLocalFrames(id: string): boolean {
  return mounted.get(id)?.localFrames ?? !!loadDraft(id)?.localFrames;
}

export function attachHostDraft(id: string, apply: (draft: LiveDraft) => void): HostDraft {
  const entry = mounted.get(id) ?? new HostDraft(id);
  mounted.set(id, entry);
  entry.apply = apply;
  apply(entry.current);
  return entry;
}

/** One serial lane per chat, shared across composer remounts with work still in flight. */
class HostDraft {
  current: LiveDraft;
  apply?: (draft: LiveDraft) => void;
  paused = false;
  finished = false;
  pending?: Promise<void>;
  private revision?: string;
  private firstSendId?: string;
  private photoSend = false;
  private video = false;
  localFrames = false;

  // Keep the restriction across mode changes until the frames are removed.
  videoDraft(video: boolean): void {
    this.video = video;
    if (video && this.current.images.length) this.localFrames = true;
  }
  private dirty: boolean;
  private checked = false;
  private allowed?: boolean;
  private timer?: ReturnType<typeof setTimeout>;
  private reading = false;
  private wantRead = false;
  private wantWrite = false;
  // A send may clear the editor before the first host read. Only clear a host
  // draft we actually sent, never adopt an unseen revision for a deletion.
  private sent?: ComposerDraft;
  // Draft sync was off (incognito or Sync off, often from a mode switch). The
  // host dropped its copy then, so the editor's words win over that empty one.
  private rejoin = false;

  constructor(private readonly id: string) {
    const parked = loadDraft(id);
    this.current = parked ? { text: parked.text, images: parked.images, videos: parked.videos, paths: parked.paths } : empty;
    this.revision = parked?.sync?.revision;
    this.firstSendId = parked?.firstSendId;
    this.photoSend = !!parked?.photoSend;
    this.localFrames = !!parked?.localFrames;
    this.dirty = parked?.sync?.dirty ?? false;
  }

  seed(revision: string, draft: ComposerDraft): void {
    if (!this.allowed || this.pending) {
      seeds.set(this.id, { revision, draft });
      return;
    }
    this.accept(revision, draft);
    this.wantWrite = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.park();
  }

  /** `read` false leaves the host read to the caller's own `refresh()`; a draft already handed over still lands now. */
  allowedOnHost(allowed: boolean | undefined, read = true): void {
    if (allowed === this.allowed) return;
    this.allowed = allowed;
    this.checked = false;
    if (allowed === false) {
      seeds.delete(this.id);
      this.revision = undefined;
      this.sent = undefined;
      this.dirty = false;
      this.wantRead = this.wantWrite = false;
      this.rejoin = true;
      this.park();
    }
    if (!allowed) return;
    if (read) this.refresh();
    else if (!this.pending) this.takeSeed();
  }

  update(next: LiveDraft, sent?: LiveDraft): void {
    const changed = !same(this.current, next);
    if (!changed && sameList(this.current.paths, next.paths) && !sent) return;
    if (changed || !sameList(this.current.paths, next.paths) || sent) this.firstSendId = undefined;
    this.localFrames = !!next.images.length && (this.video || this.localFrames);
    this.current = next;
    if ((changed || sent) && this.allowed !== false) this.dirty = true;
    if (sent && this.allowed !== false) this.sent = portable(sent, this.video || this.localFrames) ?? undefined;
    clearTimeout(this.timer);
    if (!this.finished) this.timer = setTimeout(() => this.flush(), debounceMs);
  }

  /** Remember the same ID when retrying this unchanged draft after a lost answer. */
  prepareFirstSend(draft: LiveDraft, id: string, photo = false): string {
    if (this.paused || this.finished || !same(this.current, draft) || !sameList(this.current.paths, draft.paths)) return id;
    if (!this.firstSendId || this.photoSend !== photo) this.firstSendId = id;
    this.photoSend = photo;
    this.flush();
    return this.firstSendId;
  }

  private checkingReceipt = false;
  async checkPhotoReceipt(read: () => Promise<readonly string[] | undefined>): Promise<void> {
    if (!this.photoSend || !this.firstSendId || this.checkingReceipt || this.paused || this.finished) return;
    this.checkingReceipt = true;
    try { this.confirmFirstSend(await read()); }
    finally { this.checkingReceipt = false; }
  }

  /** The engine took this draft. Never clear newer text or another host revision. */
  confirmFirstSend(receipts: readonly string[] | undefined): boolean {
    const entry = mounted.get(this.id) ?? this;
    if (entry.paused || entry.finished || !entry.firstSendId || !receipts?.includes(entry.firstSendId)) return false;
    if (!entry.apply && loadDraft(this.id)?.firstSendId !== entry.firstSendId) return false;
    const next = entry.photoSend ? { ...entry.current, text: '', images: [] } : empty;
    entry.update(next, entry.current);
    entry.apply?.(next);
    // A detached composer can still have a host copy to clear. Keep the same
    // lane available if a different pane mounts while its write is pending.
    mounted.set(this.id, entry);
    entry.flush();
    entry.release();
    return true;
  }

  refresh(): void {
    if (!this.allowed || this.paused || this.finished || this.reading) return;
    this.wantRead = true;
    this.pump();
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.park();
    if (!this.allowed || this.paused || this.finished || !this.dirty) return;
    this.wantWrite = true;
    this.pump();
  }

  detach(apply: (draft: LiveDraft) => void): void {
    if (this.apply !== apply) return;
    this.apply = undefined;
    this.flush();
    this.release();
  }

  release(): void {
    if (!this.apply && !this.pending && (!this.paused || this.finished) && mounted.get(this.id) === this) mounted.delete(this.id);
  }

  private park(): void {
    if (!this.finished && !this.paused) saveDraft(this.id, this.current, this.allowed === false ? null : { revision: this.revision, dirty: this.dirty }, this.firstSendId, !!this.firstSendId && this.photoSend, this.localFrames);
  }

  private accept(revision: string, draft: ComposerDraft | null): void {
    this.revision = revision;
    this.dirty = false;
    this.sent = undefined;
    const next = { ...(draft ?? empty), paths: this.current.paths };
    if (this.localFrames) next.images = this.current.images;
    if (this.video && next.images.length) this.localFrames = true;
    if (!same(this.current, next)) {
      this.firstSendId = undefined;
      this.current = next;
      this.apply?.(next);
    }
  }

  private takeSeed(): void {
    const seed = seeds.get(this.id);
    if (!seed) return;
    seeds.delete(this.id);
    this.accept(seed.revision, seed.draft);
  }

  private pump(): void {
    if (this.pending || !this.allowed || this.paused || this.finished) return;
    this.pending = this.work().finally(() => {
      this.pending = undefined;
      if (this.wantRead || this.wantWrite) this.pump();
      this.release();
    });
  }

  private async work(): Promise<void> {
    while (this.allowed && !this.paused && !this.finished && (this.wantRead || this.wantWrite)) {
      const read = this.wantRead || !this.checked;
      let write = this.wantWrite;
      this.wantRead = this.wantWrite = false;
      try {
        if (read) {
          this.takeSeed();
          this.reading = true;
          const host = await window.nekko.getComposerDraft(this.id);
          this.reading = false;
          if (!this.allowed || this.paused || this.finished) return;
          this.checked = true;
          const rejoin = this.rejoin;
          this.rejoin = false;
          const draft = portable(this.current, this.localFrames);
          if (same(host.draft, draft)) {
            this.revision = host.revision;
            this.dirty = false;
            this.sent = undefined;
          } else if (rejoin && host.draft === null) {
            // Sync was off and the host emptied its copy: write the editor's words back.
            this.revision = host.revision;
            this.dirty = true;
            write = true;
          } else if (!this.dirty && (host.revision !== '' || this.revision !== undefined)) {
            this.accept(host.revision, host.draft);
          } else if (host.revision === this.revision || host.revision === '' && this.revision === undefined || this.revision === undefined && this.sent && same(this.sent, host.draft)) {
            // Migrate legacy drafts and retry parked writes on focus, but
            // leave freshly typed edits to their existing debounce.
            write ||= this.timer === undefined;
            this.revision = host.revision;
            this.dirty = true;
          } else {
            // Dirty since the known revision, but another device changed it.
            // Keep the local copy without rebasing the write onto their revision.
            this.checked = false;
            this.park();
            continue;
          }
          this.park();
          write ||= this.wantWrite;
          this.wantWrite = false;
        }
        if (!write || !this.dirty || this.revision === undefined) continue;
        const draft = portable(this.current, this.localFrames);
        const { revision } = await window.nekko.setComposerDraft(this.id, this.revision, draft);
        if (!this.allowed || this.finished) return;
        this.revision = revision;
        this.dirty = !same(draft, portable(this.current, this.localFrames));
        this.sent = undefined;
        this.park();
      } catch {
        // Conflict or unavailable host: don't retry against a new revision.
        // Keep the local copy and recheck on the next focus/edit/flush only.
        this.reading = false;
        this.checked = false;
        this.park();
      }
    }
  }
}
