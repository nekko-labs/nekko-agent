import { useEffect, useRef, useState } from 'react';
import { PictureProgress, useImageLabel } from './PictureResult.js';
import { stepShare } from './photoStage.js';

/**
 * The reply being made in an image chat: the picture's frame, filling in when
 * the model reports its steps, with the stage (loading the model, then the step)
 * and the time so far. A wide window draws the frame in its canvas instead
 * (`frame` null), and only the words stay here.
 */
export function ImageLiveTurn({ sessionId, streaming, frame, onStop }: { sessionId: string; streaming: boolean; frame: { ratio: number; photo?: string } | null; onStop?: () => void }) {
  const label = useImageLabel(sessionId, streaming);
  const [seconds, setSeconds] = useState(0);
  const started = useRef(Date.now());

  useEffect(() => {
    if (!streaming) return;
    started.current = Date.now();
    setSeconds(0);
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - started.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [streaming]);

  if (!streaming) return null;
  return (
    <div className="flex flex-col items-start gap-2 py-2">
      {/* Read out by stage, not at every step. */}
      <span className="sr-only" role="status">{label.split(' · ')[0]}</span>
      {frame && <PictureProgress share={stepShare(label)} photo={frame.photo} ratio={frame.ratio} className={frame.ratio >= 1 ? 'w-full max-w-[320px]' : 'h-[320px]'} />}
      <p className="flex min-h-7 items-center gap-3 text-xs text-ink-soft"><span aria-hidden="true">{label}</span><span className="tabular-nums text-ink-faint" aria-hidden="true">{seconds} s</span>
        {onStop && <button type="button" className="picture-act" onClick={onStop}>Stop</button>}</p>
    </div>
  );
}
