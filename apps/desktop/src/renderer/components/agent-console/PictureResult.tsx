import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { AgentEvent } from '@nekko-agent/shared';
import { stepShare, type PictureVersion } from './photoStage.js';
import './photoStage.css';

/** What a picture in a Photo chat offers. The pane builds it once; a reply reads its own version by message id. */
export interface PictureActions {
  versions: ReadonlyMap<string, PictureVersion>;
  /** `from` is the element the picture moves from, back to the stage. */
  onEdit: (v: PictureVersion, from: Element | null) => void;
  onAnimate: (v: PictureVersion, from: Element | null) => void;
  onAgain: (v: PictureVersion) => void;
  onSave: (v: PictureVersion) => void;
  /** A run is going, or the chat cannot be written to: only Save and Compare work. */
  busy: boolean;
  /** The canvas beside the chat has the picture large: the reply shows it small and chooses it. */
  openIn?: { id: string | null; choose: (id: string) => void };
}
export const Pictures = createContext<PictureActions | null>(null);
export const usePictures = () => useContext(Pictures);

const pictureOf = (e: React.MouseEvent) => e.currentTarget.closest('[data-picture]')?.querySelector('[data-picture-image]') ?? null;

export function PictureActionRow({ version, actions, comparing, onCompare }: { version: PictureVersion; actions: PictureActions; comparing: boolean; onCompare: (on: boolean) => void }) {
  const clip = !!version.meta?.video;
  return (
    <div className="picture-acts" data-picture-actions>
      {!clip && version.firstSource && <button type="button" className="picture-act" aria-pressed={comparing} onClick={() => onCompare(!comparing)} title="Drag across the picture to see what changed">Compare</button>}
      {!clip && <button type="button" className="picture-act" disabled={actions.busy} onClick={(e) => actions.onEdit(version, pictureOf(e))} data-edit-image title="Put this picture on the stage, then say what to change">Edit</button>}
      {!clip && <button type="button" className="picture-act" disabled={actions.busy} onClick={(e) => actions.onAnimate(version, pictureOf(e))} title="Make a clip that starts from this picture">Animate</button>}
      <button type="button" className="picture-act" disabled={actions.busy || version.missingSource} onClick={() => actions.onAgain(version)} title={version.missingSource ? 'Again needs all source photos on this computer.' : 'The same words and settings, another try'}>Again</button>
      <button type="button" className="picture-act" onClick={() => actions.onSave(version)}>Save</button>
    </div>
  );
}

/** The picture over the one it came from; the pointer (or the arrow keys) moves the line between them. */
export function PictureCompare({ before, after, style, className = '' }: { before: string; after: string; style?: React.CSSProperties; className?: string }) {
  const [at, setAt] = useState(50);
  return (
    <div className={`picture-compare ${className}`} style={{ ...style, '--p': `${at}%` } as React.CSSProperties} data-picture-compare data-picture-image>
      <img src={after} alt="After" />
      <img src={before} alt="Before" />
      <span aria-hidden="true" />
      <input type="range" min={0} max={100} value={at} aria-label="Before and after" aria-valuetext={`${at}% before`} onChange={(e) => setAt(Number(e.target.value))} />
    </div>
  );
}

const COLUMNS = 14;
/** A very tall picture stretches its cells rather than adding thousands. */
const MAX_ROWS = 56;
/** The order cells light in: scattered, and the same on every render. */
const scatter = (i: number) => { const x = Math.sin(i * 12.9898 + 4.1414) * 43758.5453; return x - Math.floor(x); };

/** The frame while its picture is made: cells fill as steps are reported, and breathe when none are (a still picture's
 * engine reports none). An edit fills over the photo it changes. */
export function PictureProgress({ share, photo, ratio, className = '' }: { share: number | null; photo?: string; ratio: number; className?: string }) {
  const count = COLUMNS * Math.min(MAX_ROWS, Math.max(4, Math.round(COLUMNS / ratio)));
  const cells = useMemo(() => Array.from({ length: count }, (_, i) => ({ at: scatter(i), o: 0.12 + scatter(i + 999) * 0.4 })), [count]);
  return (
    <div className={`picture-live ${className}`} style={{ aspectRatio: String(ratio) }} data-live-picture>
      {photo && <img src={photo} alt="" />}
      <div className="picture-cells" data-waiting={share === null || undefined} style={{ gridTemplateColumns: `repeat(${COLUMNS}, 1fr)` }} aria-hidden="true">
        {cells.map((c, i) => <i key={i} data-on={c.at < (share ?? 0.5) || undefined} style={{ '--o': c.o } as React.CSSProperties} />)}
      </div>
    </div>
  );
}

/** The turn's progress label, from the daemon. */
export function useImageLabel(sessionId: string, streaming: boolean): string {
  const [label, setLabel] = useState('Generating the image');
  useEffect(() => window.nekko.onAgentEvent((e: AgentEvent) => {
    if (e.sessionId === sessionId && e.type === 'image_status') setLabel(e.label);
  }), [sessionId]);
  useEffect(() => { if (streaming) setLabel('Generating the image'); }, [streaming]);
  return label;
}

/** A wide window's picture, large beside the chat: the one being made, else the chosen or the newest. */
export function PictureCanvas({ sessionId, versions, chosen, live, actions, onChoose, onPreview, onMenu }: {
  sessionId: string;
  versions: readonly PictureVersion[];
  chosen: string | null;
  live: { ratio: number; photo?: string } | null;
  actions: PictureActions;
  onChoose: (id: string) => void;
  onPreview: (src: string) => void;
  onMenu: (e: React.MouseEvent, src: string) => void;
}) {
  const label = useImageLabel(sessionId, !!live);
  const [comparing, setComparing] = useState(false);
  const version = versions.find((v) => v.id === chosen) ?? versions[versions.length - 1];
  useEffect(() => setComparing(false), [version?.id]);
  const ratio = live ? live.ratio : version?.meta ? version.meta.width / version.meta.height : 1;
  return (
    <aside className="picture-canvas" aria-label="Picture" data-picture-canvas data-picture>
      <div className="picture-canvas-view">
        <div className="picture-canvas-fit" style={{ '--ratio': ratio } as React.CSSProperties}>
          {live ? <PictureProgress share={stepShare(label)} photo={live.photo} ratio={ratio} />
            : version && (comparing && version.firstSource
              ? <PictureCompare before={version.firstSource} after={version.src} className="h-full" />
              : <img key={version.id} className="fade-in" src={version.src} alt={version.prompt || 'Generated picture'} data-picture-image onClick={() => onPreview(version.src)} onContextMenu={(e) => onMenu(e, version.src)} title="Click to preview · right-click to copy or save" />)}
        </div>
      </div>
      {!live && version && <PictureActionRow version={version} actions={actions} comparing={comparing} onCompare={setComparing} />}
      {versions.length > 1 && (
        <div className="picture-strip" role="group" aria-label="Pictures in this chat">
          {versions.map((v, i) => (
            <button key={v.id} type="button" aria-current={!live && v.id === version?.id} aria-label={`Picture ${i + 1}: ${v.prompt}`} title={v.prompt} disabled={!!live} onClick={() => onChoose(v.id)}><img src={v.src} alt="" loading="lazy" decoding="async" /></button>
          ))}
        </div>
      )}
    </aside>
  );
}
