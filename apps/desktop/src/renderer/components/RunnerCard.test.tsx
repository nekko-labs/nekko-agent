import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_RUNNER_SETTINGS, type ImageView, type RunnerView } from '@nekko-agent/shared';

vi.mock('./primitives/index.js', async (original) => ({
  ...await original<typeof import('./primitives/index.js')>(),
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
}));

import { RunnerCard } from './RunnerCard.js';

(globalThis as unknown as { window: unknown }).window = { nekko: { setRunnerEnabled: () => Promise.reject(new Error('unused')) } };

const now = 1_800_000_000;
const view = (over: Partial<RunnerView> = {}): RunnerView => ({
  config: {
    id: 'r1',
    scope: { kind: 'repo', owner: 'nekko-labs', repo: 'nekko-agent' },
    label: 'nekko-cloud-mac',
    settings: { ...DEFAULT_RUNNER_SETTINGS, enabled: true, macosSlots: 2 },
  },
  state: 'running',
  slots: [{ state: 'running', job: { repo: 'nekko-labs/nekko-agent', runId: 1, jobId: 2, workflow: 'ios-native', job: 'PR #904' }, since: now - 360, drainEndsAt: null }],
  reasons: ['userActive'],
  available: 2,
  limit: null,
  awake: true,
  error: null,
  today: { jobs: 14, seconds: 7800 },
  repos: [], forkApprovalOpen: false, suggestedSize: null,
  host: { ramMb: 32768, cores: 10, recommendedMemoryMb: 16384, runnerMemoryMb: 16384, cpusPerVm: 4, onBattery: false, batteryPct: 100, networkId: 'home', networkTrusted: true },
  recent: [
    { ts: now - 600, runnerId: 'r1', repo: 'nekko-labs/nekko-agent', workflow: 'mobile', job: 'iOS build', result: 'finished', seconds: 660, reason: [] },
    { ts: now - 1800, runnerId: 'r1', repo: 'nekko-labs/nekko-agent', workflow: 'ci', job: 'darwin daemon', result: 'stopped', seconds: 120, reason: ['userBusy'] },
  ],
  ...over,
});
const render = (v: RunnerView, image: ImageView | null = null, onAddTools?: () => Promise<void>, compact = false) => renderToStaticMarkup(<RunnerCard view={v} now={now} image={image} compact={compact} onSettings={() => {}} onAddTools={onAddTools} beginReply={() => () => {}} />);
const image = (over: Partial<ImageView> = {}): ImageView => ({
  state: 'none', kind: null, stage: null, doneStages: [], detail: '', bytes: null, fraction: null, error: null, log: null, info: null, canResume: false, ...over,
});
const noImage = view({ state: 'error', error: 'No VM image yet.', slots: [] });

describe('RunnerCard', () => {
  it('names ready and starting VMs and offers their live logs before they have a job', () => {
    const html = render(view({ slots: [
      { state: 'ready', vm: 'ready-mac', job: null, since: now, drainEndsAt: null },
      { state: 'starting', vm: 'booting-mac', job: null, since: now, drainEndsAt: null },
    ], recent: [] }));
    for (const name of ['ready-mac', 'booting-mac']) expect(html).toContain(`data-runner-vm="${name}"`);
    expect(html.match(/>Live log</g)).toHaveLength(2);
    expect(html).not.toContain('data-running-job');
  });

  it('says why it has no saved VM, in the panel too, and only then', () => {
    const idle = { state: 'ready' as const, slots: [], recent: [], reasons: [] };
    for (const compact of [false, true]) {
      expect(render(view({ ...idle, savedVm: { why: ['job'], retryAt: now - 1 } }), null, undefined, compact)).toContain('Stopped making a saved VM (a job came first). Next try when this Mac is free.');
      expect(render(view({ ...idle, savedVm: null }), null, undefined, compact)).not.toContain('data-saved-vm');
    }
  });

  it('does not invent VM names or log actions for empty slots', () => {
    const html = render(view({ slots: [], recent: [] }));
    expect(html).not.toContain('data-runner-vm');
    expect(html).not.toContain('>Live log<');
  });

  it('a running runner reads as quiet rows', () => {
    const html = render(view());
    for (const s of [
      '>nekko-labs/nekko-agent</h3>', 'title="This Mac · GitHub · nekko-labs/nekko-agent', 'Slot 2 · macOS', 'Waiting: you&#x27;re using the Mac',
      '8 GB, 4 cores per VM', 'On AC', 'Trusted · home', 'Today 14 jobs · 2 h 10 min', 'role="switch" aria-checked="true" aria-label="Runner on for nekko-labs/nekko-agent"',
      'data-runner-card="r1"', 'aria-label="Runner settings for nekko-labs/nekko-agent"', 'ci · darwin daemon · stopped after 2 min',
    ]) expect(html).toContain(s);
    // Quiet surfaces: no card border, no badge pill, no tracked caps.
    expect(html).not.toMatch(/rounded-xl border|rounded-full px-2|uppercase|tracking-wide|btn-outline/);
  });

  it('says a running job once: under In progress, not again on its slot', () => {
    const html = render(view());
    expect(html).not.toContain('Slot 1 · macOS');
    expect(html.match(/ios-native · PR #904/g)).toHaveLength(1);
    expect(html).toContain('Working on ios-native · PR #904');
  });

  it('the Automations panel shows a compact runner', () => {
    const html = render(view({ slots: [
      { state: 'running', vm: 'busy-mac', job: { repo: 'nekko-labs/nekko-agent', runId: 1, jobId: 2, workflow: 'ios-native', job: 'PR #904' }, since: now - 360, drainEndsAt: null },
      { state: 'ready', vm: 'ready-mac', job: null, since: now, drainEndsAt: null },
      { state: 'starting', vm: 'new-mac', job: null, since: now, drainEndsAt: null },
    ], reasons: ['onBattery', 'network'], state: 'waiting', config: { ...view().config, settings: { ...view().config.settings, macosSlots: 3 } } }), image({ state: 'ready' }), undefined, true);
    expect(html).toContain('data-compact="true"');
    // An idle VM is a count beside the state, not a row; a VM that is starting is a row, without its name.
    expect(html).toContain('Waiting · 1 idle');
    expect(html).not.toContain('data-runner-vm="ready-mac"');
    expect(html).toContain('data-runner-vm="new-mac"');
    expect(html).toContain('Starting a VM');
    expect(html).toContain('data-running-job="busy-mac"');
    for (const label of ['In progress', 'Queued', 'Slots', 'Working on', '<code']) expect(html).not.toContain(label);
    // Completed jobs wait behind one closed row.
    expect(html).toContain('Completed · 2 jobs');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-recent-job');
    expect(html).toContain('This Mac is on battery, below what this mode allows.');
    for (const gone of ['data-runner-facts', 'Connect to a workflow', 'data-runner-reasons']) expect(html).not.toContain(gone);
    // An idle slot without a VM says nothing the panel needs.
    expect(render(view({ slots: [] }), null, undefined, true)).not.toContain('data-runner-slots');
  });

  it('groups jobs as queued, in progress and completed', () => {
    const html = render(view({
      queue: [{ repo: 'nekko-labs/nekko-agent', runId: 9, jobId: 90, workflow: 'ci', job: 'lint', createdAt: new Date((now - 180) * 1000).toISOString(), declined: false, accepted: false }],
    }));
    const at = (s: string) => html.indexOf(s);
    expect(at('Queued · 1')).toBeGreaterThan(-1);
    expect(at('Queued · 1')).toBeLessThan(at('In progress · 1'));
    expect(at('In progress · 1')).toBeLessThan(at('Completed'));
    expect(html).toContain('waiting 3 min');
    // An empty job list says so even before the first completed job.
    expect(render(view({ slots: [], recent: [] }))).toContain('No pending jobs');
  });

  it('a running job says how far it has got, with a real percent', () => {
    const job = { repo: 'nekko-labs/nekko-agent', runId: 1, jobId: 2, workflow: 'Native iOS', job: 'protocol-and-build', url: 'https://github.com/x/1', steps: { done: 6, total: 12, current: 'Build iOS' } };
    const html = render(view({ slots: [{ state: 'running', vm: 'nekko-mac1-1', job, since: now - 2940, drainEndsAt: null }] }));
    expect(html).toContain('Working on <a');
    expect(html).toContain('Native iOS · protocol-and-build</a>');
    expect(html).toContain('Step 7 of 12: Build iOS · 50%');
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="50"/);
    for (const b of ['>Live log<', '>Re-run<', '>Cancel<']) expect(html).toContain(b);
  });

  it('a job not found yet reads as a sentence, takes the console name, and says why a lookup failed (#3830)', () => {
    const unknown = (over = {}) => view({ slots: [{ state: 'running', vm: 'busy-mac', job: null, since: now - 60, drainEndsAt: null, ...over }] });
    const plain = render(unknown());
    expect(plain).toContain('Working on a job');
    expect(plain).not.toContain('A job');
    expect(plain).not.toContain('data-lookup-error');
    // The panel has no prefix, so its placeholder stands alone.
    expect(render(unknown(), null, undefined, true)).toContain('A job');
    expect(render(unknown({ jobName: 'protocol-and-build' }))).toContain('Working on protocol-and-build');
    const failed = render(unknown({ lookupError: 'GitHub refused the jobs (403: API rate limit exceeded)' }));
    expect(failed).toContain('data-lookup-error');
    expect(failed).toContain('look up this job: GitHub refused the jobs (403: API rate limit exceeded)');
  });

  it('a running job without steps shows no made-up bar', () => {
    const html = render(view());
    expect(html).toContain('ios-native · PR #904');
    expect(html).not.toContain('role="progressbar"');
  });

  it('a queued job can be started now or skipped, and either undone', () => {
    const q = { repo: 'o/r', runId: 9, jobId: 90, workflow: 'ci', job: 'lint', createdAt: null };
    const fresh = render(view({ queue: [{ ...q, declined: false, accepted: false }] }));
    expect(fresh).toContain('>Start now<');
    expect(fresh).toContain('>Skip<');
    // A decision waiting on you: never hidden until hover.
    expect(fresh).not.toMatch(/quiet-row-action[^"]*"[^>]*>(Start now|Skip)</);
    const declined = render(view({ queue: [{ ...q, declined: true, accepted: false }] }));
    expect(declined).toContain('Skipped: this Mac starts no VM for it');
    expect(declined).toContain('>Undo<');
    expect(render(view({ queue: [{ ...q, declined: false, accepted: true }] }))).toContain('Starting: a VM starts for it now');
    // A hard limit Runner first keeps: Start now is off, with the reason.
    const hot = render(view({ acceptWhy: ['thermalCritical'], queue: [{ ...q, declined: false, accepted: false }] }));
    expect(hot).toMatch(/disabled=""[^>]*title="[^"]*hot[^"]*"|title="[^"]*hot[^"]*"[^>]*disabled=""/i);
  });

  it('shows an empty pending list regardless of history, without repeating the last job', () => {
    for (const compact of [false, true]) {
      for (const recent of [[], view().recent]) {
        const html = render(view({ state: 'waiting', slots: [], recent }), null, undefined, compact);
        expect(html).toContain('No pending jobs');
        expect(html).not.toContain('Last job');
        expect(html).not.toMatch(/>Waiting</);
        expect(html).toMatch(/<button class="btn btn-ghost px-1.5!" aria-label="Runner settings[^]*?role="switch"/);
      }
      expect(render(view(), null, undefined, compact)).not.toContain('No pending jobs');
    }
  });

  it('error_card_shows_the_daemons_sentence', () => {
    const html = render(view({ state: 'error', error: 'No VM image yet.', slots: [] }));
    expect(html).toMatch(/role="alert"[^>]*>[^<]*No VM image yet\./);
    expect(html).toContain('>Open settings</button>');
  });

  it('an off runner still shows the daemon error', () => {
    const html = render(view({ state: 'off', error: 'VM support unavailable: the nekko-vm helper is not installed.', slots: [] }));
    expect(html).toMatch(/role="alert"[^>]*>[^<]*VM support unavailable: the nekko-vm helper is not installed\./);
  });

  it('an unsampled host with an error reads Unavailable', () => {
    const zero = { ramMb: 0, cores: 0, recommendedMemoryMb: 0, runnerMemoryMb: 0, cpusPerVm: 0, onBattery: null, batteryPct: null, networkId: null, networkTrusted: false };
    const html = render(view({ state: 'off', host: zero, error: 'VM support unavailable: the nekko-vm helper is not installed.' }));
    expect(html).toContain('VM size unavailable');
    expect(html).not.toContain('not known yet');
  });

  it('rounds the battery percent', () => {
    expect(render(view({ host: { ...view().host, onBattery: true, batteryPct: 61.6 } }))).toContain('On battery, 62%');
    // An unread charge is not an empty battery.
    const unread = render(view({ host: { ...view().host, onBattery: true, batteryPct: null } }));
    expect(unread).toContain('On battery<');
    expect(unread).not.toContain('On battery, 0%');
  });

  it('waiting_card_lists_every_reason', () => {
    const html = render(view({ state: 'waiting', slots: [], reasons: ['onBattery', 'network'] }));
    expect(html).toContain('This Mac is on battery, below what this mode allows.');
    expect(html).toContain('This network is not one you trust. Add it in runner settings.');
  });

  // Zeros mean "not sampled" or "no VM support"; the latter already shows the error banner.
  it('says the VM size is not known before the first sample', () => {
    const html = render(view({ host: { ramMb: 0, cores: 0, recommendedMemoryMb: 0, runnerMemoryMb: 0, cpusPerVm: 0, onBattery: null, batteryPct: null, networkId: null, networkTrusted: false } }));
    expect(html).not.toContain('0 cores');
    expect(html).toContain('VM size not known yet');
    expect(html).not.toContain('VM support unavailable');
  });

  it('after 2 jobs, a different suggested size shows on the card with Apply and Not now (#2700)', () => {
    const settings = { ...DEFAULT_RUNNER_SETTINGS, enabled: true, macosSlots: 1, memoryPerVmMb: 10240 };
    const at = (suggestedSize: RunnerView['suggestedSize']) => render(view({ config: { ...view().config, settings }, host: { ...view().host, cpusPerVm: 6 }, suggestedSize }));
    const html = at({ jobs: 2, cpus: 6, memoryMb: 14336, reasons: ['The jobs swapped.'] });
    expect(html).toContain('Your last 2 jobs suggest 6 vCPUs, 14 GB per VM (now 6 vCPUs, 10 GB).');
    expect(html).toContain('data-size-notice="6x14336"');
    expect(html).toContain('>Apply<');
    expect(html).toContain('>Not now<');
    // Too few jobs, or a size that already fits: nothing on the card.
    expect(at({ jobs: 1, cpus: 6, memoryMb: 14336, reasons: [] })).not.toContain('data-size-notice');
    expect(at({ jobs: 3, cpus: 6, memoryMb: 10240, reasons: [] })).not.toContain('data-size-notice');
  });

  it('no_em_dash_in_markup', () => {
    expect(render(view())).not.toContain('\u2014');
  });

  it('a_runner_with_no_image_offers_setup_instead_of_the_error_line', () => {
    const html = render(noImage, image());
    expect(html).toContain('Set up this Mac');
    expect(html).not.toContain('No VM image yet.');
    expect(html).not.toContain('Connect to a workflow');
    // With the line gone, nothing may still point at an error.
    expect(html).not.toContain('error above');
    expect(html).not.toContain('>Error<');
    expect(html).toContain('data-hover-tip="Waiting');
    // Any other error still shows, and a daemon with no builder keeps the line.
    expect(render(view({ state: 'error', error: 'GitHub refused this app key.' }), image())).toContain('GitHub refused this app key.');
    expect(render(noImage)).toContain('No VM image yet.');
  });

  it('an_off_runner_with_no_image_stays_off', () => {
    // The daemon sends `No VM image yet.` for a switched-off runner too, which is every runner after Confirm.
    const html = render(view({ state: 'off', error: 'No VM image yet.', slots: [], reasons: ['off'] }), image());
    expect(html).toContain('>Off<');
    expect(html).not.toContain('>Waiting<');
    expect(html).not.toContain('No VM image yet.');
  });

  it('a_build_shows_its_stage_and_bar', () => {
    const html = render(noImage, image({ state: 'building', stage: 'download', doneStages: ['check'], bytes: [12_400_000_000, 25_600_000_000] }));
    expect(html).toContain('Download the macOS image: 12.4 of 25.6 GB');
    expect(html).toContain('width:48.4375%');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('Details');
    expect(html).not.toContain('No VM image yet.');
  });

  it('a_waiting_build_gives_its_reason', () => {
    expect(render(noImage, image({ state: 'waiting', stage: 'install', detail: 'Waiting for power: plug this Mac in' }))).toContain('Install the macOS VM: Waiting for power: plug this Mac in');
  });

  it('a_failed_build_says_why_and_a_paused_one_resumes', () => {
    expect(render(noImage, image({ state: 'failed', stage: 'xcode', error: 'This Mac has 18 GB free.' }))).toMatch(/role="alert"[^>]*>Setup stopped: This Mac has 18 GB free\./);
    expect(render(noImage, image({ canResume: true, stage: 'xcode' }))).toContain('Resume setup');
  });

  it('an_image_without_job_tools_says_so_and_offers_to_install_them', () => {
    const info = { macos: '27.2', xcode: 'Xcode 27.2', actionsRunner: '2.338.1', built: '2026-11-01', missingTools: ['node', 'gh'] };
    const html = render(view(), image({ state: 'ready', info }), async () => {});
    expect(html).toContain('data-missing-tools="node gh"');
    expect(html).toContain("node and gh are missing from this Mac&#x27;s runner image. Jobs that need them will fail.");
    expect(html).toMatch(/<button[^>]*>Install them<\/button>/);
    expect(html).not.toContain('—');
    // Nothing missing, or a build under way, shows no notice.
    expect(render(view(), image({ state: 'ready', info: { ...info, missingTools: [] } }), async () => {})).not.toContain('data-missing-tools');
    expect(render(view(), image({ state: 'building', kind: 'tools', stage: 'tools', info }), async () => {})).not.toContain('data-missing-tools');
    expect(render(view(), image({ state: 'ready', info: { ...info, missingTools: ['gh'] } }), async () => {})).toMatch(/<button[^>]*>Install it<\/button>/);
  });

  it('a_ready_image_offers_the_workflow_and_no_setup', () => {
    const html = render(view(), image({ state: 'ready' }));
    expect(html).toContain('Connect to a workflow');
    expect(html).not.toContain('Set up this Mac');
    expect(render(view())).not.toContain('Connect to a workflow');
  });
});
