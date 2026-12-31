import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { busyNow } from '../agentsBusy.js';
import { isScreenWindow } from '../displays.js';
import { GfIcon } from '../gentleface-icons.js';
import { reducedMotion } from '../motion.js';
import { useStore } from '../store.js';
import { tx, useTexts } from '../texts.js';
import {
  BUILD_DATE, LAUNCH_WINDOW_MS, lastPromptAt, markPrompted, missedLines, promptFor, readableInk, scenesOf,
  type MissedLine, type Scene,
} from '../updateMoments.js';
import { lineOf, whatsNewUrl } from '../whatsNew.js';
import { Modal } from './primitives/index.js';
import { useUpdater, type UpdaterState } from './UpdateBanner.js';
import './UpdateMoments.css';

/*
 * The big update screens: the full-page prompt and the very-old-version one,
 * which open only as the app starts; "What's new", which opens when someone
 * asks for it; and "You're all caught up" after an update
 * (spec/desktop/update-prompts.md).
 */

const SCENE_MS = 4200;
const ROLL_MS = 900;

/** `--moment-ink`: text on the theme's fill, readable whatever accent the person or a plugin chose. */
function useMomentInk(): React.CSSProperties {
  // Drawn again when the theme or the accent changes.
  useStore((s) => s.settings);
  useStore((s) => s.resolvedPreset);
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();

  return { '--moment-ink': readableInk(token('--cta'), token('--cta-ink'), [token('--paper'), token('--ink')]) } as React.CSSProperties;
}

/** The dialog every moment is drawn in. Focus rests on the dialog, so a key already on its way presses nothing. */
function Moment({ title, onClose, className, view, children }: { title: string; onClose: () => void; className: string; view: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const ink = useMomentInk();

  // The button that was pressed may be gone with the view it was in.
  useEffect(() => { body.current?.focus({ preventScroll: true }); }, [view]);

  return (
    <Modal title={title} onClose={onClose} closeOnScrimClick={false} initialFocus={body} zIndex={90} overlayClassName="moment-overlay" className={`moment ${className}`}>
      <div ref={body} tabIndex={-1} className="moment-body" style={ink} data-update-moment={view}>{children}</div>
    </Modal>
  );
}

function BigButton({ kind = 'quiet', ...rest }: { kind?: 'primary' | 'quiet' | 'plain' | 'on-fill' | 'plain-on-fill' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={`moment-btn moment-btn-${kind}`} />;
}

/** The words twice, in the ink and in the fill's ink, so the rising fill turns them as it passes. */
function Tide({ percent, children }: { percent: number; children: ReactNode }) {
  return (
    <>
      <div className="moment-layer" aria-hidden="true">{children}</div>
      <div className="moment-layer moment-tide" aria-hidden="true" style={{ clipPath: `inset(${100 - percent}% 0 0 0)` }}>{children}</div>
    </>
  );
}

function SceneWindow({ scene }: { scene: Scene }) {
  return (
    <div className="moment-window" aria-hidden="true">
      <p className="moment-window-name">{scene.name}</p>
      {scene.rows.map((row, i) => (
        <div key={i} className="moment-row" style={{ '--row': i } as React.CSSProperties}>
          <span className="moment-row-text"><b>{row.title}</b>{row.detail && <small>{row.detail}</small>}</span>
          <span className="moment-row-end">
            <i className="moment-row-action">{row.action}</i>
            <i className="moment-row-done"><GfIcon name="check-circle" />{row.done}</i>
          </span>
        </div>
      ))}
    </div>
  );
}

/** "Update to 0.13", or just "Update" within the same release line. */
const updateLabel = (running: string, target: string) => {
  const line = lineOf(target);

  return line && line !== lineOf(running) ? tx('Update to {version}', { version: line }) : tx('Update');
};

interface OfferProps { running: string; target: string; missed: MissedLine[]; onUpdate: () => void; onMissed: () => void; onClose: () => void }

function OfferButtons({ running, target, onUpdate, onMissed, onClose }: OfferProps) {
  return (
    <div className="moment-buttons">
      <BigButton kind="primary" onClick={onUpdate} data-testid="moment-update">{updateLabel(running, target)}</BigButton>
      <BigButton onClick={onMissed} data-testid="moment-missed">{tx("What's new")}</BigButton>
      <BigButton kind="plain" onClick={onClose} data-testid="moment-later">{tx('Not now')}</BigButton>
    </div>
  );
}

/** A few weeks behind: what they are missing, acted out one at a time. */
function SceneOffer({ scenes, ...offer }: OfferProps & { scenes: Scene[] }) {
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(() => scenes.length > 1 && !reducedMotion());

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      // Behind another window it holds, as the app's other motion does (appActivity.ts).
      if (!('appInactive' in document.documentElement.dataset)) setAt((i) => (i + 1) % scenes.length);
    }, SCENE_MS);

    return () => clearInterval(timer);
  }, [playing, scenes.length]);

  const scene = scenes[at] ?? scenes[0]!;

  return (
    <div className="moment-offer">
      <div key={at} className="moment-scene">
        <SceneWindow scene={scene} />
        <h3 className="moment-headline">{scene.headline}</h3>
      </div>
      {scenes.length > 1 && (
        <div className="moment-dots">
          {scenes.map((s, i) => (
            <button key={s.headline} type="button" aria-label={s.headline} aria-current={i === at} onClick={() => { setPlaying(false); setAt(i); }}><i /></button>
          ))}
        </div>
      )}
      <OfferButtons {...offer} />
      <p className="moment-fine">{tx('Your chats and settings stay put.')}</p>
    </div>
  );
}

/** A very old version, or nothing to act out: the version rolls up through what they missed. */
function RollOffer(offer: OfferProps) {
  const { running, target, missed } = offer;
  const rows = useMemo(() => (missed.length > 1
    ? missed.slice(0, 3).reverse().map((l) => ({ line: l.line, title: l.items[0]!.title }))
    : (missed[0]?.items ?? []).slice(0, 3).map((h) => ({ line: missed[0]!.line, title: h.title }))), [missed]);
  const [step, setStep] = useState(() => (reducedMotion() ? rows.length : 0));

  useEffect(() => {
    if (step >= rows.length) return;
    const timer = setTimeout(() => setStep(step + 1), ROLL_MS);

    return () => clearTimeout(timer);
  }, [step, rows.length]);

  const shown = step === 0 ? lineOf(running) : step >= rows.length ? lineOf(target) : rows[step - 1]!.line;

  return (
    <>
      <div className="moment-field"><Tide percent={rows.length ? (step / rows.length) * 100 : 100}><strong>{shown}</strong></Tide></div>
      <div className="moment-pad">
        <ul className="moment-missed">
          {rows.map((r, i) => <li key={i} data-on={i < step}>{missed.length > 1 && <span>{r.line}</span>}<b>{r.title}</b></li>)}
        </ul>
        <OfferButtons {...offer} />
      </div>
    </>
  );
}

/** From the press to the restart: the percentage, then "Ready". */
function Progress({ updater, target, onClose }: { updater: UpdaterState; target: string; onClose: () => void }) {
  const { stage, info } = updater;
  const line = lineOf(target) ?? target;
  const failed = stage === 'failed';
  const loading = stage === 'downloading' || stage === 'available';
  const percent = failed ? 0 : loading ? Math.max(0, Math.min(100, info?.percent ?? 0)) : 100;
  const says = failed ? tx('The update could not be downloaded.')
    : loading ? tx('Bringing you {version}', { version: line })
      : stage === 'waiting' ? tx('Restarting when your agents finish.')
        : `Nekko ${line}`;

  return (
    <div className="moment-progress" data-full={percent === 100} data-failed={failed}>
      <Tide percent={percent}>
        {loading ? <strong>{percent}<small>%</small></strong> : failed ? null : <strong className="moment-word">{tx('Ready')}</strong>}
      </Tide>
      <div className="moment-over">
        <p role="status">{says}</p>
        {loading && <BigButton onClick={onClose} data-testid="moment-keep">{tx('Keep working')}</BigButton>}
        {stage === 'downloaded' && <>
          <BigButton kind="on-fill" onClick={() => void updater.install()} data-testid="moment-restart">{tx('Restart')}</BigButton>
          <BigButton kind="plain-on-fill" onClick={onClose} data-testid="moment-later">{tx('Later')}</BigButton>
        </>}
        {stage === 'waiting' && <>
          <BigButton kind="on-fill" onClick={onClose}>{tx('Keep working')}</BigButton>
          <BigButton kind="plain-on-fill" onClick={updater.cancelInstall}>{tx('Cancel')}</BigButton>
        </>}
        {failed && <>
          <BigButton kind="primary" onClick={() => void updater.retry()}>{tx('Retry')}</BigButton>
          <BigButton kind="plain" onClick={onClose}>{tx('Close')}</BigButton>
        </>}
      </div>
    </div>
  );
}

/** The releases someone missed, or just got: the version, and up to five highlights of each. */
function MissedPanel({ lines, version, children }: { lines: MissedLine[]; version: string; children: ReactNode }) {
  const [picked, setPicked] = useState(lines[0]?.line);
  const now = lines.find((l) => l.line === picked) ?? lines[0]!;

  return (
    <div className="moment-panel">
      <div className="moment-panel-field" aria-hidden="true"><strong key={now.line}>{now.line}</strong></div>
      <div className="moment-panel-main">
        <div className="moment-panel-head">
          <h3>{tx("What's new")}</h3>
          {lines.length > 1 && (
            <div className="moment-tabs">
              {lines.map((l) => <button key={l.line} type="button" aria-pressed={l === now} onClick={() => setPicked(l.line)}>{l.line}</button>)}
            </div>
          )}
        </div>
        <ul key={now.line} className="moment-panel-list" tabIndex={0} aria-label={`Nekko ${now.line}`}>
          {now.items.map((h) => <li key={h.pr}><b>{h.title}</b><span>{h.detail}</span></li>)}
        </ul>
        <div className="moment-buttons">
          {children}
          <button type="button" className="moment-link" onClick={() => void window.nekko.openPath(whatsNewUrl(version))}>{tx('See every change')} ↗</button>
        </div>
      </div>
    </div>
  );
}

/** The first launch on a newer line: the arrival, and what it brought behind a press. */
export function CaughtUp({ version, lines, extra, onClose }: { version: string; lines: MissedLine[]; extra?: ReactNode; onClose: () => void }) {
  useTexts();
  const [showing, setShowing] = useState(false);

  if (showing) {
    return (
      <Moment title={tx("What's new")} onClose={onClose} className="moment-sheet" view="arrived-missed">
        <MissedPanel lines={lines} version={version}>
          <BigButton onClick={onClose} data-testid="moment-close">{tx('Close')}</BigButton>
          {extra}
        </MissedPanel>
      </Moment>
    );
  }

  return (
    <Moment title={tx("You're all caught up.")} onClose={onClose} className="moment-pop moment-arrived" view="arrived">
      <p>{tx("You're all caught up.")}</p>
      <strong aria-hidden="true">{lineOf(version)}</strong>
      <div className="moment-buttons">
        {lines.length > 0 && <BigButton kind="on-fill" onClick={() => setShowing(true)} data-testid="moment-missed">{tx("What's new")}</BigButton>}
        <BigButton kind="plain-on-fill" onClick={onClose} data-testid="moment-close">{tx('Close')}</BigButton>
      </div>
    </Moment>
  );
}

type Open = { prompt: 'old' | 'behind' | null; missed: boolean };

const launchedAt = Date.now();

/**
 * The offer's screens. `built` and `started` stand in for the build's date and
 * the app's start (tests).
 */
export function UpdateMoments({ built = BUILD_DATE, started = launchedAt }: { built?: string | null; started?: number } = {}) {
  useTexts();
  const updater = useUpdater();
  const { app, info, stage } = updater;
  const [open, setOpen] = useState<Open | null>(null);
  const [begun, setBegun] = useState(false);
  const settled = useRef(false);
  // A key or a click since the start: they are at work already.
  const touched = useRef(false);
  const missed = useMemo(() => (app ? missedLines(info?.highlights, app.version) : []), [app, info?.highlights]);
  const target = info?.version;
  const close = () => { setOpen(null); setBegun(false); };

  useEffect(() => {
    const onTouch = () => { touched.current = true; };
    const show = () => { setBegun(false); setOpen({ prompt: null, missed: true }); };
    window.addEventListener('keydown', onTouch, { capture: true, once: true });
    window.addEventListener('pointerdown', onTouch, { capture: true, once: true });
    window.addEventListener('nekko:missed-updates', show);

    return () => {
      window.removeEventListener('keydown', onTouch, { capture: true });
      window.removeEventListener('pointerdown', onTouch, { capture: true });
      window.removeEventListener('nekko:missed-updates', show);
    };
  }, []);

  // Once per launch, on the first offer: open, or leave it to the title bar until the next start.
  useEffect(() => {
    if (settled.current || !app || app.edition !== 'desktop' || isScreenWindow || stage !== 'available' || !target) return;

    settled.current = true;
    const now = Date.now();
    const tooLate = () => touched.current || Date.now() - started > LAUNCH_WINDOW_MS;
    const prompt = promptFor({ running: app.version, offered: target, built, released: info?.releaseDate, hasHighlights: missed.length > 0, lastPrompt: lastPromptAt(), now });
    if (!prompt || tooLate()) return;

    void busyNow().then((busy) => {
      if (busy || tooLate()) return;
      markPrompted(now);
      setOpen({ prompt, missed: false });
    });
  }, [app, stage, target, info?.releaseDate, missed, built, started]);

  // Looked again and there is nothing to offer, or it was installed some other way.
  const live = ['available', 'downloading', 'downloaded', 'waiting', 'installing'].includes(stage) || (begun && stage === 'failed');
  useEffect(() => { if (open && !live) { setOpen(null); setBegun(false); } }, [open, live]);

  if (!open || !live || !app || !target) return null;

  const update = () => {
    // From the title bar it stays there; from the prompt the download takes the page over.
    if (open.prompt) { setBegun(true); setOpen({ ...open, missed: false }); } else close();
    void updater.downloadOnly();
  };
  const offer: OfferProps = { running: app.version, target, missed, onUpdate: update, onMissed: () => setOpen({ ...open, missed: true }), onClose: close };
  const scenes = scenesOf(missed);
  const full = open.prompt === 'behind' && scenes.length > 0;

  if (open.missed && missed.length > 0) {
    return (
      <Moment title={tx("What's new")} onClose={close} className="moment-sheet" view="missed">
        <MissedPanel lines={missed} version={target}>
          <BigButton kind="primary" onClick={update} data-testid="moment-update">{updateLabel(app.version, target)}</BigButton>
          <BigButton kind="plain" onClick={() => (open.prompt ? setOpen({ ...open, missed: false }) : close())} data-testid="moment-back">{open.prompt ? tx('Back') : tx('Close')}</BigButton>
        </MissedPanel>
      </Moment>
    );
  }

  const loading = begun || stage !== 'available';

  return (
    <Moment title={updateLabel(app.version, target)} onClose={close} className={full && stage !== 'failed' ? 'moment-sheet' : 'moment-pop'} view={loading ? 'progress' : full ? 'behind' : 'old'}>
      {loading ? <Progress updater={updater} target={target} onClose={close} /> : full ? <SceneOffer {...offer} scenes={scenes} /> : <RollOffer {...offer} />}
    </Moment>
  );
}
