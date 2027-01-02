import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { VoiceSettings } from './VoiceSettings.js';
import { useStore } from '../store.js';
import { voiceListener, type VoiceTarget } from '../voiceActions.js';
import { voiceTalk, type TalkPhase, type TalkSend } from '../voiceTalk.js';
import { GfAudioLinesIcon } from '../gentleface-icons.js';

const VoiceIntro = lazy(() => import('./VoiceIntro.js'));

const TALK_STATUS: Record<TalkPhase, string> = {
  starting: 'Checking local speech…',
  listening: 'Listening…',
  waiting: 'Waiting for the reply…',
  speaking: 'Reading the reply…',
};

/**
 * The composer's two voice options: the always-on microphone (dictation), and
 * Talk, a spoken conversation. One capture serves the whole app
 * (voiceActions.ts, voiceTalk.ts); every mounted composer registers here so
 * each dictated segment lands in the chat that is focused when it finishes.
 * Talk takes Send's place while the box is empty (`offerTalk`).
 */
export function DictationButton({ offerTalk = false, onTalk, ...props }: VoiceTarget & { offerTalk?: boolean; onTalk?: TalkSend }) {
  const { sessionId } = props;
  const target = useRef(props);
  target.current = props;
  const talkSend = useRef(onTalk);
  talkSend.current = onTalk;
  const voice = useStore(s => s.settings?.voice);
  useStore(s => s.activeSessionId);
  const snap = useSyncExternalStore(voiceListener.subscribe, voiceListener.snapshot, voiceListener.snapshot);
  const talk = useSyncExternalStore(voiceTalk.subscribe, voiceTalk.snapshot, voiceTalk.snapshot);
  // Which button the setup popover or the intro video is for.
  const [setup, setSetup] = useState(false);
  const [intro, setIntro] = useState<'dictate' | 'talk' | null>(null);
  useEffect(() => voiceListener.register(sessionId, () => target.current), [sessionId]);
  // Talk belongs to the chat on screen: leaving it ends the conversation.
  useEffect(() => () => voiceTalk.stop(sessionId), [sessionId]);
  // Choosing an engine in the setup popover is the whole setup: close it. (Voice-off stops listening in voiceActions.)
  useEffect(() => { if (voice?.enabled && setup) setSetup(false); }, [voice?.enabled, setup]);
  const listen = async () => { voiceTalk.stop(); if (await voiceListener.start(sessionId) === 'setup') setSetup(true); };
  const converse = async () => {
    if (await voiceTalk.start(sessionId, async (text) => (await talkSend.current?.(text)) ?? false) === 'setup') setSetup(true);
  };
  const toggle = async () => {
    if (snap.listening) { void voiceListener.stop(); return; }
    // The first tap shows the video; its Turn on starts listening, Not now does not.
    if (!voice?.introSeen) { setIntro('dictate'); return; }
    await listen();
  };
  const talking = talk.sessionId === sessionId ? talk.phase : null;
  // Only one composer shows the strip and any confirm: the one text would land in.
  const shown = voiceListener.displaySessionId() === sessionId;
  const pending = shown ? snap.pending : null;
  const busy = snap.busy === 'starting' ? 'Checking local speech…' : snap.busy === 'transcribing' ? 'Transcribing locally…' : '';
  const island = !!talking || (shown && (snap.listening || !!busy));
  const metered = talking ? talking === 'listening' : true;
  const error = talk.errorFor === sessionId ? { text: talk.error, dismiss: voiceTalk.dismissError }
    : shown && snap.error ? { text: snap.error, dismiss: voiceListener.dismissError } : null;
  return <>
    <div className={`voice-island ${island ? 'is-open' : ''}`} data-voice-island>
      {island && <div role="status" className="voice-island-status" data-voice-strip data-talk={talking ?? undefined}>
        {metered && <span className="voice-island-meter" aria-hidden="true">
          <span className="block h-full w-full origin-left rounded-full bg-(--danger) transition-transform duration-100" style={{ transform: `scaleX(${Math.max(0, Math.min(1, talking ? talk.level : snap.level))})` }} />
        </span>}
        <span className="min-w-0 truncate">{talking ? TALK_STATUS[talking] : busy || (snap.heard ? `Heard: ${snap.heard}` : 'Listening locally… Say ‘Nekko…’ for commands.')}</span>
      </div>}
      {talking ? (
        <button type="button" className="action-target composer-bar-button grid shrink-0 place-items-center rounded-full text-(--danger)"
          onClick={() => voiceTalk.stop(sessionId)} aria-pressed="true" aria-label="Stop talking" title="End the conversation. A reply already on its way still arrives in the chat.">
          <GfAudioLinesIcon className="h-[17px] w-[17px]" />
        </button>
      ) : (
        <button type="button" className={`action-target composer-bar-button grid shrink-0 place-items-center rounded-full hover:bg-surface-2 disabled:opacity-40 ${snap.listening ? 'text-(--danger)' : 'text-ink-soft'}`}
          onClick={() => void toggle()} disabled={snap.busy === 'starting' || voiceListener.sendWaiting()} aria-pressed={snap.listening}
          aria-label={snap.listening ? 'Stop listening' : 'Start listening'} title="Dictate: always-on local dictation · Say ‘Nekko…’ for app commands">
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
          </svg>
        </button>
      )}
      {intro && <Suspense fallback={null}><VoiceIntro onClose={() => setIntro(null)} onTurnOn={() => void (intro === 'talk' ? converse() : listen())} /></Suspense>}
      {setup && <div className="absolute bottom-full right-0 z-40 mb-2 w-80 rounded-xl border border-line bg-surface p-3 shadow-(--shadow-float)"><VoiceSettings compact /><button className="mt-2 text-xs" onClick={() => setSetup(false)}>Close setup</button></div>}
      {(pending || error) && <div className="absolute bottom-full right-0 z-40 mb-2 w-72 rounded-xl border border-line bg-surface p-3 shadow-(--shadow-float)">
        {pending && <div>
          <p className="text-xs">{pending.message}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {pending.kind === 'confirm'
              ? <button className="btn btn-primary py-1! text-xs!" onClick={() => void voiceListener.answer({ kind: 'yes' })}>Confirm</button>
              : pending.kind === 'choose' && pending.options.map((option, i) => <button key={i} className="btn btn-outline max-w-full truncate py-1! text-xs!" onClick={() => void voiceListener.answer({ kind: 'pick', n: (i + 1) as 1 | 2 | 3 })}>{i + 1}. {option.label}</button>)}
            <button className="btn btn-outline py-1! text-xs!" onClick={() => void voiceListener.answer({ kind: 'no' })}>Cancel</button>
          </div>
        </div>}
        {error && <><p role="alert" className="mt-1 text-xs text-(--danger)">{error.text}</p><button className="mt-2 text-xs text-ink-soft" onClick={error.dismiss}>Dismiss</button></>}
      </div>}
    </div>
    {offerTalk && !talking && (
      <button type="button" data-composer-action="talk" className="composer-swap action-target composer-bar-button grid shrink-0 place-items-center rounded-full text-ink-soft hover:bg-surface-2"
        onClick={() => { if (!voice?.introSeen) setIntro('talk'); else void converse(); }}
        aria-label="Talk" title="Talk: say it, and hear the reply read aloud">
        <GfAudioLinesIcon className="h-[17px] w-[17px]" />
      </button>
    )}
  </>;
}
