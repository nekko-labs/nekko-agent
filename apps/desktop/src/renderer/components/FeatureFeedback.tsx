import React, { useEffect, useRef, useState } from 'react';
import { feedbackNote, telemetryChoice } from '@nekko-agent/shared';
import { useStore } from '../store.js';
import { trackRating, type Feature, type FeedbackSource } from '../usage.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { ThumbDownIcon, ThumbUpIcon } from '../icons.js';
import { GfCloseIcon } from '../gentleface-icons.js';
import './featureFeedback.css';

type Rating = 'up' | 'down';

/** The reasons offered after each thumb: fixed words, so a report can carry them. */
export const FEEDBACK_REASONS: Record<Rating, ReadonlyArray<{ id: string; label: string }>> = {
  up: [{ id: 'easy', label: 'Easy to use' }, { id: 'looks', label: 'Looks nice' }, { id: 'time', label: 'Saves me time' }],
  down: [{ id: 'hard', label: 'Hard to use' }, { id: 'looks_off', label: 'Doesn’t look right' }, { id: 'not_useful', label: 'Not useful to me' }],
};

const KEY = 'nekko.featureFeedback.v1';

/** The thumb each feature was given here, so the widget shows it next time. */
export function readRatings(): Partial<Record<Feature, Rating>> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => v === 'up' || v === 'down')) as Partial<Record<Feature, Rating>>;
  } catch {
    return {};
  }
}

function saveRating(feature: Feature, rating: Rating) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...readRatings(), [feature]: rating })); } catch { /* storage full or off */ }
}

const SENT_KEY = 'nekko.featureFeedback.sent.v1';

/** The features whose feedback was sent from here: their "Like this feature?" is not shown again. */
export function readSent(): Feature[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((f): f is Feature => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

function saveSent(feature: Feature) {
  try { localStorage.setItem(SENT_KEY, JSON.stringify([...new Set([...readSent(), feature])])); } catch { /* storage full or off */ }
}

type Stage = 'idle' | 'asking' | 'sending' | 'thanks' | 'leaving' | 'gone';

/**
 * "Like this feature?" with a thumb up and down, in a feature's bottom-right
 * corner. A thumb pops, then a few easy checkboxes and an optional note open
 * below it; Close keeps just the thumb, Send also sends the note through Send
 * feedback. Either way it says thanks. Usage reports get the thumb and the
 * ticked reasons (fixed words), never the note. Once a note is sent, the
 * thanks fades out and the line is gone for that feature. Send needs usage
 * reports on (the thumb and reasons go with them), so with reports off a
 * small line above Send says sending turns them on.
 */
export function FeatureFeedback({ feature, source, label, className = '' }: { feature: Feature; source: FeedbackSource; label: string; className?: string }) {
  const [rating, setRating] = useState<Rating | undefined>(() => readRatings()[feature]);
  const [stage, setStage] = useState<Stage>(() => readSent().includes(feature) ? 'gone' : 'idle');
  const [sent, setSent] = useState(false);
  const reportsOn = useStore((s) => s.settings?.telemetry?.enabled === true);
  const [popped, setPopped] = useState<Rating | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [note, setNote] = useState('');
  // A thumb given but not yet reported: reported on Close, Send, or leaving.
  const pending = useRef<{ rating: Rating; reasons: string[]; wrote: boolean } | null>(null);
  pending.current = stage === 'asking' && rating ? { rating, reasons, wrote: !!note.trim() } : pending.current;

  useEffect(() => () => {
    const p = pending.current;
    if (p) trackRating(feature, source, p.rating, p.reasons, p.wrote);
  }, [feature, source]);

  useEffect(() => {
    if (stage === 'thanks') {
      const t = setTimeout(() => setStage(sent ? 'leaving' : 'idle'), 2600);
      return () => clearTimeout(t);
    }
    if (stage === 'leaving') {
      const t = setTimeout(() => setStage('gone'), 240);
      return () => clearTimeout(t);
    }
  }, [stage, sent]);

  const pick = (r: Rating) => {
    if (r !== rating) setReasons([]);
    setRating(r);
    saveRating(feature, r);
    setPopped(r);
    setStage('asking');
  };
  const report = (sent: boolean) => {
    if (!rating) return;
    trackRating(feature, source, rating, reasons, sent && !!note.trim());
    pending.current = null;
  };
  const close = () => { report(false); setStage('thanks'); setNote(''); };
  const send = async () => {
    if (!rating) return;
    setStage('sending');
    const labels = FEEDBACK_REASONS[rating].filter((x) => reasons.includes(x.id)).map((x) => x.label);
    const summary = `${label}${labels.length ? `: ${labels.join(', ')}` : ''}`;
    try {
      // Sending turns usage reports on (the line above Send says so), so the thumb and reasons count.
      if (!reportsOn) useStore.setState({ settings: await window.nekko.updateSettings({ telemetry: telemetryChoice(true) }) });
      await window.nekko.feedbackSend(feedbackNote(rating === 'up' ? 'good' : 'improve', summary, note), false, [], { source, feature, details: { kind: rating === 'up' ? 'good' : 'improve', rating, ...(reasons.length && { reasons }) } });
      report(true);
      saveSent(feature);
      setSent(true);
      setNote('');
      setStage('thanks');
    } catch (e) {
      setStage('asking');
      useStore.getState().pushToast('error', `Could not send your feedback: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const toggle = (id: string) => setReasons((r) => r.includes(id) ? r.filter((x) => x !== id) : [...r, id]);
  const open = stage === 'asking' || stage === 'sending';
  if (stage === 'gone') return null;

  return <div className={`feature-feedback ${className}`} data-feature-feedback={feature} data-stage={stage}>
    <div className="feature-feedback__bar">
      {stage === 'thanks' || stage === 'leaving'
        ? <span className="feature-feedback__thanks" role="status"><span className="feature-feedback__tick" aria-hidden="true" />Thanks for your feedback!</span>
        : <span className="feature-feedback__ask">Like this feature?</span>}
      {(['up', 'down'] as const).map((r) => {
        const Icon = r === 'up' ? ThumbUpIcon : ThumbDownIcon;
        return <button key={r} type="button" className="feature-feedback__thumb" data-thumb={r} aria-pressed={rating === r}
          aria-label={r === 'up' ? `I like ${label}` : `I don’t like ${label}`} data-popped={popped === r || undefined}
          onAnimationEnd={(e) => { if (e.target === e.currentTarget) setPopped(null); }} onClick={() => pick(r)}>
          <Icon className="h-3.5 w-3.5" />
          {popped === r && r === 'up' && <span className="feature-feedback__burst" aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <i key={i} style={{ '--a': `${i * 60}deg` } as React.CSSProperties} />)}</span>}
        </button>;
      })}
    </div>
    {open && rating && <form className="feature-feedback__card" aria-label={`Feedback on ${label}`} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="feature-feedback__head">
        <p className="feature-feedback__title">{rating === 'up' ? 'Glad you like it. What works for you?' : 'Sorry about that. What isn’t working?'}</p>
        <button type="button" className="feature-feedback__close" aria-label="Close feedback" onClick={close}><GfCloseIcon className="h-3 w-3" /></button>
      </div>
      <div className="feature-feedback__reasons">
        {FEEDBACK_REASONS[rating].map((x) => <label key={x.id} className="feature-feedback__reason">
          <input type="checkbox" checked={reasons.includes(x.id)} onChange={() => toggle(x.id)} />{x.label}
        </label>)}
      </div>
      <textarea className="quiet-field feature-feedback__note" rows={2} placeholder="Anything else? (optional)" aria-label="Anything else? (optional)" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      {!reportsOn && <p className="feature-feedback__consent">
        Sending turns on usage reports. <button type="button" className="feature-feedback__link" onClick={() => openSettingsGroup('usage-reports')}>What’s in them</button>
      </p>}
      <div className="feature-feedback__actions">
        <button type="button" className="btn btn-ghost text-xs" onClick={close}>Close</button>
        <button type="submit" className="btn btn-primary text-xs" disabled={stage === 'sending'}>{stage === 'sending' ? 'Sending…' : 'Send'}</button>
      </div>
    </form>}
  </div>;
}
