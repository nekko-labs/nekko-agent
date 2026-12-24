import React, { useId } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { PeekNekkoArt } from './GreetingNekko.js';
import { tx, useTexts, msg } from '../texts.js';

export const SCHEDULED_DEMO_FPS = 30;
// 80px taller than the scene needs: the player's controls overlay the bottom, so they get their own strip
// instead of covering the caption.
export const SCHEDULED_DEMO_SIZE = { width: 960, height: 680 };
export const SCHEDULED_DEMO_SCENES = [
  { start: 0, seconds: 6, title: msg('Start with one small job'), caption: msg('Open Automations. Choose an idea, then make it yours.'), transcript: msg('Choose Watch a web page for updates under Shopping & web browsing. Enter the page URL and continue to the editor.') },
  { start: 180, seconds: 8, title: msg('Tell Nekko what to check'), caption: msg('Give it a target and clear instructions. This is only a draft.'), transcript: msg('For this example, read https://example.com/news, summarize important updates with source links, and do not publish anything. Creating a manual task does not run it.') },
  { start: 420, seconds: 7, title: msg('Review before you create'), caption: msg('Check the model, tools and access. Keep the first trigger manual.'), transcript: 'Choose an available model with web tools. Review project access and connected services. Instructions are not a security boundary: tool permissions control access.' },
  { start: 630, seconds: 7, title: msg('Try it by hand first'), caption: msg('Create the task, then choose Run. Open the run to follow its progress.'), transcript: msg('Create scheduled task saves the draft. Run starts it. This illustrative run uses synthetic data and its progress is sped up.') },
  { start: 840, seconds: 8, title: msg('Check what came back'), caption: msg('Read the output and follow the sources before you rely on it.'), transcript: msg('Inspect the run history and step output. The example report is synthetic, not a live web result. Edit the task and try again if it needs adjustment.') },
  { start: 1080, seconds: 6, title: msg('Then make it repeat'), caption: msg('Add a schedule only when ready. Keep Nekko running for it to fire.'), transcript: msg('Edit the task, add a schedule trigger, review its timing and save. Online sources need connectivity. Pause all automations stops active runs and prevents automatic starts; manual Run remains available.') },
] as const;
export const SCHEDULED_DEMO_FRAMES = 1260;
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
const ink = 'var(--ink)', soft = 'var(--ink-soft)', accent = 'var(--accent)';

function Row({ label, children, active = false }: { label: string; children: React.ReactNode; active?: boolean }) {
  return <div style={{ border: `1px solid ${active ? accent : 'var(--line)'}`, borderRadius: 12, padding: '14px 20px', background: active ? 'var(--accent-soft)' : 'var(--surface-2)', marginTop: 12 }}>
    <div data-demo-fit style={{ color: soft, fontSize: 17, lineHeight: '24px' }}>{label}</div>
    <div data-demo-fit style={{ fontSize: 25, lineHeight: '34px', fontWeight: 600, overflowWrap: 'anywhere' }}>{children}</div>
  </div>;
}
function Badge({ children }: { children: React.ReactNode }) {
  return <span style={{ color: accent, background: 'var(--accent-soft)', padding: '8px 16px', borderRadius: 9, fontSize: 21, fontWeight: 600 }}>{children}</span>;
}

/** Deterministic illustrated walkthrough, not a recording or an executing task. */
export function ScheduledTasksDemoVideo() {
  useTexts();
  const frame = useCurrentFrame();
  const index = SCHEDULED_DEMO_SCENES.reduce((current, s, i) => frame >= s.start ? i : current, 0);
  const scene = SCHEDULED_DEMO_SCENES[Math.max(0, index)];
  const local = frame - scene.start;
  const enter = interpolate(local, [0, 12], [0, 1], { ...clamp, easing: Easing.out(Easing.cubic) });
  const leave = index === SCHEDULED_DEMO_SCENES.length - 1 ? 1 : interpolate(local, [scene.seconds * SCHEDULED_DEMO_FPS - 8, scene.seconds * SCHEDULED_DEMO_FPS - 1], [1, 0], clamp);
  const progress = interpolate(local, [52, 112], [0, 1], clamp);
  const finished = local >= 112;
  return <AbsoluteFill data-scheduled-demo-frame={frame} style={{ background: 'var(--paper)', color: ink, fontFamily: 'var(--font-sans, system-ui, sans-serif)', overflow: 'hidden' }}>
    <AbsoluteFill style={{ background: 'var(--nekko-wash, transparent)', opacity: 0.65 }} />
    <div style={{ position: 'absolute', left: 36, right: 36, top: 26, display: 'flex', justifyContent: 'space-between', color: soft, fontSize: 18 }}>
      <span>{tx('NEKKO AGENT / SCHEDULED TASKS')}</span><span>{tx('Illustrated walkthrough · {n} / 6', { n: index + 1 })}</span>
    </div>
    <div style={{ position: 'absolute', left: 36, top: 64, right: 36, display: 'flex', gap: 8 }}>
      {SCHEDULED_DEMO_SCENES.map((s, i) => <div key={s.start} style={{ height: 4, flex: 1, borderRadius: 4, background: i <= index ? accent : 'var(--line)' }} />)}
    </div>
    <div style={{ position: 'absolute', top: 94, left: 44, right: 44, opacity: enter * leave, transform: `translateY(${(1 - enter) * 12}px)` }}>
      <h2 data-demo-fit style={{ margin: 0, fontSize: 38, lineHeight: '48px', letterSpacing: '-0.025em', fontWeight: 650 }}>{tx(scene.title)}</h2>
      <div style={{ position: 'relative', marginTop: 38, border: '1px solid var(--line)', borderRadius: 16, background: 'var(--surface)', padding: '20px 26px', height: 262, boxSizing: 'border-box' }}>
        <div style={{ position: 'absolute', right: 26, top: -62, transform: `translateY(${Math.sin(frame / 17) * 2}px)` }}>
          <PeekNekkoArt className="scheduled-demo-nekko" look={{ x: index === 0 ? -1 : 0, y: 1 }} face={index === 4 || (index === 3 && finished) ? 'smile' : undefined} />
        </div>
        <div data-demo-fit style={{ color: soft, fontSize: 17, lineHeight: '24px' }}>{tx('Watch a web page for updates')}</div>
        {index === 0 && <>
          <Row label={tx('Shopping & web browsing')} active>{tx('Watch a web page for updates')}</Row>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22 }}><span style={{ color: soft, fontSize: 22 }}>{tx('A useful report. No publishing.')}</span><Badge>{tx('Set this up →')}</Badge></div>
        </>}
        {index === 1 && <>
          <Row label={tx('Page URL')}>https://example.com/news</Row>
          <p data-demo-fit style={{ fontSize: 23, lineHeight: '32px', margin: '16px 0 0' }}>{tx('Summarize important updates with source links.')}<br />{tx('Do not publish anything.')}</p>
        </>}
        {index === 2 && <>
          <Row label={tx('Model & tools')} active>{tx('Choose a model with web tools')}</Row>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginTop: 20 }}><Badge>{tx('Manual trigger')}</Badge><span style={{ fontSize: 22, color: soft }}>{tx('Review access before saving.')}</span></div>
          <p style={{ margin: '16px 0 0', fontSize: 18, color: soft }}>Tool permissions control access, not the prompt.</p>
        </>}
        {index === 3 && <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22 }}><Badge>{local < 40 ? tx('Create scheduled task') : local < 52 ? tx('Run ▷') : finished ? tx('✓ Completed') : tx('Running…')}</Badge><span style={{ fontSize: 18, color: soft }}>{tx('Demo progress sped up')}</span></div>
          <Row label={tx('Read page → summarize → return report')} active>{finished ? tx('Report ready. Open the run.') : local < 52 ? tx('Saved. Nothing runs until you choose Run.') : tx('Nekko is working on your report…')}</Row>
          <div style={{ height: 6, marginTop: 22, borderRadius: 4, background: 'var(--line)', overflow: 'hidden' }}><div style={{ width: `${progress * 100}%`, height: '100%', background: accent }} /></div>
        </>}
        {index === 4 && <>
          <Row label={tx('Step output · synthetic example')} active>{tx('2 updates worth a look')}</Row>
          <p data-demo-fit style={{ fontSize: 23, lineHeight: '32px', margin: '14px 0 0' }}>{tx('New release notes and an updated guide.')}<br /><span style={{ color: accent }}>{tx('Sources: example.com/news')}</span></p>
          <p style={{ fontSize: 18, color: soft, margin: '10px 0 0' }}>{tx('No live page was checked for this demo.')}</p>
        </>}
        {index === 5 && <>
          <Row label={tx('Edit task → add a schedule trigger')} active>{tx('Example: every morning')}</Row>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginTop: 20 }}><Badge>{tx('Review timing & save')}</Badge><span style={{ fontSize: 21, color: soft }}>{tx('You choose when it runs.')}</span></div>
          <p style={{ fontSize: 18, color: soft, margin: '16px 0 0' }}>{tx('Pause all automations to stop automatic work.')}</p>
        </>}
      </div>
    </div>
    <div style={{ position: 'absolute', left: 44, right: 44, bottom: 156, borderTop: '1px solid var(--line)', paddingTop: 18 }}>
      <p data-demo-fit style={{ margin: 0, fontSize: 26, lineHeight: '35px', fontWeight: 500 }}>{tx(scene.caption)}</p>
    </div>
  </AbsoluteFill>;
}

/** No autoplay, looping, network embeds or persistent settings changes. */
export function ScheduledTasksDemo({ playerRef }: { playerRef?: React.Ref<PlayerRef> }) {
  useTexts();
  const title = useId();
  return <section aria-labelledby={title} data-scheduled-tasks-demo>
    <h2 id={title} className="mb-2 text-sm font-medium text-ink">{tx('See what you can automate')} <span className="font-normal text-xs text-ink-faint">{tx('42 seconds')}</span></h2>
    <div className="overflow-hidden rounded-lg border border-(--line)" role="group" aria-label={tx('Scheduled Tasks video player')}>
      <Player ref={playerRef} component={ScheduledTasksDemoVideo} durationInFrames={SCHEDULED_DEMO_FRAMES} fps={SCHEDULED_DEMO_FPS} compositionWidth={SCHEDULED_DEMO_SIZE.width} compositionHeight={SCHEDULED_DEMO_SIZE.height} style={{ width: '100%', aspectRatio: `${SCHEDULED_DEMO_SIZE.width} / ${SCHEDULED_DEMO_SIZE.height}` }} initialFrame={15} controls showVolumeControls={false} clickToPlay />
    </div>
    <details data-demo-transcript className="mt-2 text-xs leading-relaxed text-ink-faint">
      <summary className="cursor-pointer">{tx('Read the walkthrough transcript')}</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5">{SCHEDULED_DEMO_SCENES.map(s => <li key={s.start}><strong>{tx(s.title)}.</strong> {tx(s.caption)} {tx(s.transcript)}</li>)}</ol>
      <p className="mt-2">{tx('Illustrated with synthetic data. No task is created or run by watching this video. Keep Nekko running; online sources need connectivity.')}</p>
    </details>
  </section>;
}
