import './wall-polish-chrome';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useStore } from '../src/renderer/store';
import { WorkflowsView } from '../src/renderer/views/WorkflowsView';
import { DEFAULT_RUNNER_SETTINGS, IDLE_GITHUB_SETUP, type AuditLine, type GithubAccounts, type GithubSetupView, type HostView, type ImagePlan, type ImageView, type RunnerView } from '@nekko-agent/shared';
import '../src/renderer/styles.css';

// Synthetic RunnerViews only. This fixture never connects to a host, daemon or GitHub.
const NOW = Math.floor(Date.now() / 1000);
const GB = 1024;
const host: HostView = {
  ramMb: 36 * GB, cores: 12, recommendedMemoryMb: 20 * GB, runnerMemoryMb: 20 * GB, cpusPerVm: 4,
  onBattery: false, batteryPct: 100, networkId: 'gw:a4:83:e7:1c:22:9f', networkTrusted: true,
};
const unsampled: HostView = { ramMb: 0, cores: 0, recommendedMemoryMb: 0, runnerMemoryMb: 0, cpusPerVm: 0, onBattery: null, batteryPct: null, networkId: null, networkTrusted: false };
const audit = (ago: number, job: string, result: AuditLine['result'], seconds: number, reason: string[] = [], pr?: number): AuditLine => {
  const end = NOW - ago;
  const jobId = 9000 + ago;
  return {
    ts: end, runnerId: 'r1', repo: 'nekko-labs/nekko-agent', workflow: 'ios-native', job, result, seconds, reason,
    jobId, url: `https://github.com/nekko-labs/nekko-agent/actions/runs/${jobId}/job/${jobId}`,
    pr: pr ? { number: pr, url: `https://github.com/nekko-labs/nekko-agent/pull/${pr}` } : null,
    vm: `nekko-macbookpro-77cce2cf-${end}-1`,
    events: [
      { ts: end - seconds - 95, state: 'starting' }, { ts: end - seconds - 41, state: 'ready' }, { ts: end - seconds, state: 'running' },
      ...(result === 'finished' ? [] : [{ ts: end - 12, state: 'cleaning' as const }]),
    ],
  };
};
// A job log as GitHub returns it: timestamped lines, the failure at the end.
const JOB_LOG = Array.from({ length: 60 }, (_, i) => `2026-11-03T07:${String(10 + Math.floor(i / 6)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}.1234567Z ${
  i === 0 ? 'Current runner version: \'2.329.0\'' : i < 55 ? `[command]/usr/bin/xcodebuild -scheme NekkoAgent -destination 'platform=iOS Simulator' build (step ${i})` : i === 58 ? '##[error]Process completed with exit code 65.' : 'Testing failed: NekkoKitTests.CloudSyncTests'
}`).join('\n');
// The guest's console, as nekko-runner-boot.sh and the runner print it.
const VM_LOG = [
  '2026-11-03T07:04:12Z starting the GitHub Actions runner',
  '',
  '√ Connected to GitHub',
  '',
  'Current runner version: \'2.329.0\'',
  '2026-11-03 07:04:15Z: Listening for Jobs',
  '2026-11-03 07:04:17Z: Running job: iOS build',
  '2026-11-03 07:19:51Z: Job iOS build completed with result: Failed',
  '2026-11-03T07:19:52Z runner exited with 0',
  '2026-11-03T07:19:52Z shutting down',
].join('\n');
// The running VM's console: the runner's own lines, then the step output the boot script follows.
const LIVE_LOG = [
  '2026-11-06T06:11:02Z starting the GitHub Actions runner',
  '√ Connected to GitHub',
  '2026-11-06 06:11:05Z: Listening for Jobs',
  '2026-11-06 06:11:07Z: Running job: protocol-and-build',
  ...Array.from({ length: 24 }, (_, i) => `2026-11-06T06:${String(40 + Math.floor(i / 3)).padStart(2, '0')}:${String((i * 13) % 60).padStart(2, '0')}.5512345Z CompileSwift normal arm64 /Users/runner/work/nekko-agent/apps/ios/Sources/Protocol/Frame${i}.swift`),
  '2026-11-06T06:48:51.1234567Z ** BUILD SUCCEEDED **',
  '2026-11-06T06:48:52.0011223Z Testing started on iPhone 17 Pro',
].join('\n');
const PR = (number: number) => ({ number, url: `https://github.com/nekko-labs/nekko-agent/pull/${number}` });
const RUNNING_JOB = {
  repo: 'nekko-labs/nekko-agent', runId: 904, jobId: 9041, workflow: 'Native iOS', job: 'protocol-and-build',
  url: 'https://github.com/nekko-labs/nekko-agent/actions/runs/904/job/9041', pr: PR(904),
  steps: { done: 7, total: 12, current: 'Build and test iOS' },
};
const QUEUE = [
  { repo: 'nekko-labs/nekko-agent', runId: 907, jobId: 9071, workflow: 'Native iOS', job: 'protocol-and-build', url: 'https://github.com/nekko-labs/nekko-agent/actions/runs/907/job/9071', pr: PR(907), createdAt: new Date((NOW - 4 * 60) * 1000).toISOString(), declined: false, accepted: false },
  { repo: 'nekko-labs/nekko-agent', runId: 906, jobId: 9061, workflow: 'Desktop', job: 'macOS notarize', url: 'https://github.com/nekko-labs/nekko-agent/actions/runs/906/job/9061', pr: null, createdAt: new Date((NOW - 9 * 60) * 1000).toISOString(), declined: true, accepted: false },
];

const view = (over: Partial<RunnerView> = {}, settings: Partial<RunnerView['config']['settings']> = {}): RunnerView => ({
  config: {
    id: 'r1', scope: { kind: 'repo', owner: 'nekko-labs', repo: 'nekko-agent' }, label: 'nekko-cloud-mac',
    settings: { ...DEFAULT_RUNNER_SETTINGS, enabled: true, macosSlots: 2, trustedNetworks: ['gw:a4:83:e7:1c:22:9f'], ...settings },
  },
  state: 'ready', slots: [], reasons: [], available: 2, limit: null, awake: false, error: null,
  today: { jobs: 0, seconds: 0 }, host, repos: [], forkApprovalOpen: false, recent: [], suggestedSize: null, ...over,
});
const off = (over: Partial<RunnerView> = {}) => view({ state: 'off', reasons: ['off'], ...over }, { enabled: false, macosSlots: 1 });
// The daemon reports the missing image on a switched-off runner too.
const offNoImage = () => off({ error: 'No VM image yet.' });
const noImageYet = () => [view({ state: 'error', error: 'No VM image yet.' }, { macosSlots: 1 })];

const scenes: Record<string, () => Promise<RunnerView[]>> = {
  'first-visit': async () => [],
  running: async () => [view({
    state: 'running', awake: true, reasons: ['userActive'],
    slots: [{ state: 'running', vm: 'nekko-macbookpro-77cce2cf-1-1', job: RUNNING_JOB, since: NOW - 49 * 60, drainEndsAt: null }],
    queue: QUEUE, acceptWhy: [],
    today: { jobs: 14, seconds: 2 * 3600 + 38 * 60 },
    recent: [audit(25 * 60, 'iOS build', 'finished', 14 * 60, [], 903), audit(70 * 60, 'iOS build', 'finished', 17 * 60), audit(3 * 3600, 'iOS build', 'lost', 6 * 60, ['slept'], 899)],
  }, { priority: 'balanced' })],
  // Busy, but GitHub has not shown which job yet: the console's name, or nothing and the lookup's error.
  'job-name-from-console': async () => [view({
    state: 'running', awake: true, reasons: ['userActive'],
    slots: [{ state: 'running', vm: 'nekko-macbookpro-77cce2cf-1-1', job: null, jobName: 'protocol-and-build', since: NOW - 60, drainEndsAt: null }],
    queue: [], acceptWhy: [], today: { jobs: 1, seconds: 60 }, recent: [],
  }, { priority: 'balanced' })],
  'job-not-found': async () => [view({
    state: 'running', awake: true, reasons: ['userActive'],
    slots: [{ state: 'running', vm: 'nekko-macbookpro-77cce2cf-1-1', job: null, lookupError: 'GitHub refused the workflow runs (403: API rate limit exceeded)', since: NOW - 60, drainEndsAt: null }],
    queue: [], acceptWhy: [], today: { jobs: 1, seconds: 60 }, recent: [],
  }, { priority: 'balanced' })],
  'recent-job-open': async () => scenes.running(),
  'jobs-live-log': async () => scenes.running(),
  'jobs-cancel-confirm': async () => scenes.running(),
  // Idle on the defaults: no VM waits in memory, one is being saved to disk (#5757).
  'saving-vm-paused': async () => [view({ state: 'waiting', reasons: ['userBusy'], awake: false, slots: [{ state: 'saving', vm: 'nekko-macbookpro-77cce2cf-2-2', job: null, since: NOW - 4 * 60, drainEndsAt: null, pausedWhy: ['userBusy'] }] }, { priority: 'balanced' })],
  'saving-vm-stopped': async () => [view({ awake: false, slots: [], savedVm: { why: ['memoryWarning'], retryAt: NOW + 9 * 60 } }, { priority: 'balanced' })],
  'saving-vm': async () => [view({ awake: false, slots: [{ state: 'saving', vm: 'nekko-macbookpro-77cce2cf-2-2', job: null, since: NOW - 4 * 60, drainEndsAt: null }] }, { priority: 'balanced' })],
  waiting: async () => [view({
    state: 'waiting', reasons: ['onBattery', 'network', 'userActive'], available: 1, limit: 'memory',
    host: { ...host, onBattery: true, batteryPct: 62, networkId: 'gw:10:0c:6e:5b:01:aa', networkTrusted: false },
    today: { jobs: 3, seconds: 41 * 60 },
  })],
  error: async () => [view({ state: 'error', error: 'No VM image yet.', today: { jobs: 0, seconds: 0 } }, { macosSlots: 1 })],
  // The runner below a list of scheduled tasks, as the tab shows it once tasks exist.
  'with-tasks': async () => [view({ state: 'waiting', reasons: ['userActive'], available: 0, limit: 'memory', today: { jobs: 0, seconds: 0 } }, { macosSlots: 1 })],
  'off-no-vm-support': async () => [view({ state: 'off', error: 'VM support unavailable: the nekko-vm helper is not installed.', host: unsampled, reasons: ['off'] }, { enabled: false, macosSlots: 1 })],
  'settings-no-vm-support': async () => [view({ state: 'off', error: 'VM support unavailable: the nekko-vm helper is not installed.', host: unsampled, reasons: ['off'] }, { enabled: false, macosSlots: 1 })],
  unavailable: async () => { throw new Error('unknown channel runner:list'); },
  // A Windows PC: no runner engine yet, so macOS is greyed and Linux and Windows are coming (#2553).
  'windows-pc': async () => { throw new Error('unknown channel runner:list'); },
  'connect-step-1': async () => [],
  'connect-step-3': async () => [],
  'github-account': async () => [],
  'github-account-no-gh': async () => [],
  'github-account-no-gh-org': async () => [],
  'github-account-checking': async () => [],
  'github-free-org': async () => [],
  'github-waiting': async () => [],
  'github-confirm': async () => [],
  'github-confirm-public': async () => [],
  'github-handoff': async () => [],
  'github-fork': async () => [],
  'github-fork-on': async () => [],
  'github-fork-left-off': async () => [],
  'first-visit-connected': async () => [offNoImage()],
  'setup-plan': async () => [offNoImage()],
  'setup-no-xcode': async () => [offNoImage()],
  'setup-download': async () => noImageYet(),
  'setup-install': async () => noImageYet(),
  'setup-xcode-copy': async () => noImageYet(),
  'setup-simulator': async () => noImageYet(),
  'setup-refresh': async () => [view({})],
  'setup-waiting': async () => noImageYet(),
  'setup-cancel': async () => noImageYet(),
  'setup-failed': async () => noImageYet(),
  'setup-refused-macos': async () => noImageYet(),
  'setup-refused-helper': async () => noImageYet(),
  'setup-resume': async () => noImageYet(),
  'setup-rebuild': async () => [view({})],
  ready: async () => [view({})],
  // An image built before Nekko installed the job tools (#1845).
  'missing-tools': async () => [view({ today: { jobs: 3, seconds: 41 * 60 } })],
  'missing-tools-install': async () => [view({ today: { jobs: 3, seconds: 41 * 60 } })],
  'ready-left-off': async () => [off({ forkApprovalOpen: true })],
  'ready-second-runner': async () => [off()],
  'rebuild-cancelled': async () => [view({})],
  'connect-busy': async () => [],
  'image-retry': async () => [offNoImage()],
  'card-ready': async () => [view({ today: { jobs: 3, seconds: 41 * 60 } })],
  settings: async () => [view({ limit: 'memory', available: 1 })],
  'linux-slots': async () => [view({
    state: 'running', available: 2, linuxAvailable: 2,
    slots: [
      { guest: 'macos', state: 'running', job: { repo: 'nekko-labs/nekko-agent', runId: 904, jobId: 9041, workflow: 'ios-native', job: 'PR #904' }, since: NOW - 11 * 60, drainEndsAt: null },
      { guest: 'linux', state: 'running', job: { repo: 'nekko-labs/nekko-agent', runId: 905, jobId: 9051, workflow: 'ci', job: 'server tests' }, since: NOW - 3 * 60, drainEndsAt: null },
    ],
  }, { macosSlots: 2, linuxSlots: 3 })],
  'settings-linux': async () => [view({ available: 2, linuxAvailable: 2 }, { linuxSlots: 2 })],
  'settings-linux-building': async () => [view({ available: 2, linuxAvailable: 0, linuxError: 'No Linux image yet.' }, { linuxSlots: 2 })],
  'settings-save': async () => [view()],
  'settings-cloud': async () => [view({ cloudPickerError: 'The Nekko Cloud picker is part of Nekko Cloud Pro.' }, { cloudPicker: true })],
  'missing-logs': async () => [view({ recent: [{ ...audit(600, 'A job', 'finished', 3400), jobId: null, repo: null, workflow: null, job: null, url: null, vm: null }] })],
  'settings-bottom': async () => [view({ limit: 'memory', available: 1 })],
  'settings-suggested': async () => [view(
    { suggestedSize: { jobs: 6, cpus: 4, memoryMb: 8 * GB, reasons: ['The biggest job in the last 30 days used 5.4 GB at most.'] } },
    { memoryPerVmMb: 12 * GB },
  )],
  // Two jobs at 4 vCPUs and 10 GB swapped: the card suggests more memory (#2700).
  'size-notice': async () => [view(
    { today: { jobs: 2, seconds: 78 * 60 }, suggestedSize: { jobs: 2, cpus: 4, memoryMb: 14 * GB, reasons: ['The jobs swapped up to 4.7 GB.'] } },
    { memoryPerVmMb: 10 * GB },
  )],
  'settings-unsampled': async () => [view({ host: unsampled, state: 'waiting', reasons: ['hostStateUnknown'] })],
};

const image = (over: Partial<ImageView> = {}): ImageView => ({
  state: 'none', kind: null, stage: null, doneStages: [], detail: '', bytes: null, fraction: null, error: null, log: null, info: null, canResume: false, ...over,
});
const READY = image({ state: 'ready', info: { macos: '27.2', xcode: '27.2', actionsRunner: '2.330.0', built: '2026-11-01' } });
const NONE = image();
const NO_TOOLS = image({ state: 'ready', info: { ...READY.info!, missingTools: ['node', 'gh'] } });
const ADDING_TOOLS = image({ kind: 'tools', state: 'building', stage: 'tools', doneStages: ['check'], detail: 'Installing node, gh, jq, zstd and gtar', info: NO_TOOLS.info });
const toXcode: ImageView['doneStages'] = ['check', 'download', 'install'];
const download = image({ state: 'building', stage: 'download', doneStages: ['check'], bytes: [12_400_000_000, 25_600_000_000] });
const images: Record<string, ImageView | null> = {
  // A daemon with no builder: the card keeps its error line.
  error: null,
  'first-visit': NONE, 'connect-step-1': NONE, 'connect-step-3': NONE,
  'github-account': NONE, 'github-account-no-gh': NONE, 'github-account-no-gh-org': NONE, 'github-account-checking': NONE, 'github-free-org': NONE, 'github-waiting': NONE, 'github-confirm': NONE, 'github-confirm-public': NONE,
  'github-handoff': READY, 'github-fork': NONE, 'github-fork-on': NONE, 'github-fork-left-off': NONE,
  'first-visit-connected': NONE, 'setup-plan': NONE, 'setup-no-xcode': NONE,
  'setup-download': download, 'setup-cancel': download,
  'setup-install': image({ state: 'building', stage: 'install', doneStages: ['check', 'download'], fraction: 0.48 }),
  'setup-xcode-copy': image({ state: 'building', stage: 'xcode', doneStages: toXcode, detail: 'Copying Xcode', bytes: [3_100_000_000, 10_200_000_000], etaSecs: 725 }),
  'setup-simulator': image({ state: 'building', stage: 'xcode', doneStages: toXcode, detail: 'Downloading the iOS simulator', bytes: [2_110_000_000, 8_390_000_000], etaSecs: 1_250 }),
  'setup-refresh': image({ kind: 'refresh', state: 'building', stage: 'scripts', doneStages: ['check'], detail: 'Writing the new scripts into the copy', info: READY.info }),
  'setup-waiting': image({ state: 'waiting', stage: 'install', doneStages: ['check'], detail: 'Waiting for a free VM slot' }),
  'setup-failed': image({ state: 'failed', stage: 'xcode', doneStages: toXcode, error: 'This Mac has 18 GB free. Free up 42 GB, then try again.', log: 'runner image: Install took 240 s\nCannot copy Xcode: no space left on device', canResume: true }),
  'setup-refused-macos': image({ state: 'failed', stage: 'check', error: 'Update this Mac to macOS 27 to set it up here.', canResume: true }),
  'setup-refused-helper': image({ state: 'failed', stage: 'check', error: 'This copy of Nekko cannot build a VM on its own. Update Nekko, or bring your own image.', canResume: true }),
  'setup-resume': image({ stage: 'xcode', doneStages: toXcode, canResume: true }),
  'setup-rebuild': READY, ready: download, 'ready-left-off': download, 'ready-second-runner': download, 'card-ready': READY,
  'rebuild-cancelled': image({ ...download, info: READY.info }),
  'missing-tools': NO_TOOLS, 'missing-tools-install': NO_TOOLS, 'size-notice': READY, 'connect-busy': NONE, 'image-retry': NONE,
};
const plans: Record<string, ImagePlan> = { 'setup-no-xcode': { xcode: null, freeGb: 369.4, needsGb: 110, cachedMacos: false } };
const PLAN: ImagePlan = { xcode: '27.2', freeGb: 369.4, needsGb: 110, cachedMacos: false };

const signedIn: GithubAccounts = { login: 'ermish', accounts: [
  { login: 'nekko-labs', kind: 'org', canGroup: true },
  { login: 'free-org', kind: 'org', canGroup: false },
  { login: 'ermish', kind: 'user', canGroup: null },
] };
const app = (over: Partial<GithubSetupView>): GithubSetupView => ({
  ...IDLE_GITHUB_SETUP, step: 'confirm', owner: 'nekko-labs', kind: 'org', slug: 'nekko-runner-nekko-labs-3fa9', appId: 1048576, installationId: 58210934,
  repos: [{ name: 'nekko-labs/nekko-agent', private: true }, { name: 'nekko-labs/nekko-site', private: true }, { name: 'nekko-labs/models', private: true }], ...over,
});
const publicApp = app({ repos: [{ name: 'nekko-labs/nekko-agent', private: false }, { name: 'nekko-labs/nekko-site', private: true }] });
const github: Record<string, GithubSetupView> = {
  'github-waiting': app({ step: 'install', repos: [], installationId: null }),
  'github-confirm': app({}),
  'github-handoff': app({}),
  'connect-busy': app({}),
  'github-confirm-public': publicApp,
  'github-fork': publicApp,
  'github-fork-on': publicApp,
  'github-fork-left-off': publicApp,
};

let scene = 'first-visit';
let imageChanged: (v: ImageView) => void = () => {};
let runnersChanged: (v: RunnerView[]) => void = () => {};
let githubChanged: (v: GithubSetupView) => void = () => {};
let imageRefused = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settings = { providers: [], workspaceFolders: [], workspaces: [], monitors: {}, theme: 'dark', experimental: {}, agent: {}, ui: {}, connectors: [] };
const TASKS = [
  { id: 'w1', name: 'Summarize my GitHub notifications', category: 'Reporting', enabled: true, steps: [{ id: 's1', name: 'Summarize', kind: 'prompt', run: 'x' }], triggers: [{ id: 't1', kind: 'manual' }] },
  { id: 'w2', name: 'Nightly dependency check', category: 'Maintenance', enabled: true, steps: [{ id: 's1', name: 'Check', kind: 'shell', run: 'npm outdated' }], triggers: [{ id: 't1', kind: 'manual' }] },
] as any[];
const bridge: any = {
  listRunners: () => scenes[scene](),
  // `checking` never answers, so the sheet stays on its first frame.
  githubAccounts: () => (scene === 'github-account-checking' ? new Promise(() => {}) : Promise.resolve(scene.startsWith('github-account-no-gh') ? { login: null, accounts: [] } : signedIn)),
  githubStatus: async () => github[scene] ?? IDLE_GITHUB_SETUP,
  // A nameless start makes a pending app for the user's own account, as the daemon does.
  githubStart: async (req: { owner: string; kind: 'user' | 'org' }) => {
    githubChanged({ ...IDLE_GITHUB_SETUP, step: 'create', owner: req.owner || null, kind: req.kind });
    return { url: 'https://github.com/settings/apps/new' };
  },
  githubCancel: async () => { githubChanged(IDLE_GITHUB_SETUP); return IDLE_GITHUB_SETUP; },
  onGithubSetupChanged: (cb: (v: GithubSetupView) => void) => { githubChanged = cb; return () => {}; },
  openPath: async (url: string) => { (window as any).opened = [...((window as any).opened ?? []), url]; },
  connectRunner: async () => { if (scene === 'connect-busy') await sleep(1500); return off(); },
  setRunnerEnabled: async () => view({}),
  updateRunner: async (_id: string, patch: object) => {
    const test = (window as any).saveTest;
    test.calls += 1;
    test.patch = patch;
    await new Promise<void>((resolve, reject) => { test.resolve = resolve; test.reject = reject; });
    const kept = view({}, patch);
    runnersChanged([kept]);
    return kept;
  },
  runnerJobLog: async () => JOB_LOG,
  runnerVmLog: async () => VM_LOG,
  runnerLiveLog: async () => LIVE_LOG,
  runnerJob: async () => null,
  openPath: async () => {},
  imageStatus: async () => {
    // A daemon that is not ready for the first call, as at launch.
    if (scene === 'image-retry' && !imageRefused) { imageRefused = true; throw new Error('not yet'); }
    return scene in images ? images[scene] : READY;
  },
  cancelImage: async () => { imageChanged(READY); return READY; },
  // Installing the job tools starts at once, as the daemon does.
  buildImage: async (req: { kind: string }) => { if (req.kind !== 'tools') return null; imageChanged(ADDING_TOOLS); return ADDING_TOOLS; },
  imagePlan: async () => plans[scene] ?? PLAN,
  linuxImageStatus: async () => (scene === 'settings-linux-building'
    ? { state: 'building', stage: 'download', progress: 0.42, message: 'Downloading Ubuntu 24.04 (1 of 3)', proof: null }
    : { state: 'ready', stage: null, progress: null, message: null, proof: { distro: 'ubuntu-24.04', runner: '2.338.1', docker: '29.1.3-0ubuntu3~24.04.2' } }),
  onImageChanged: (cb: (v: ImageView) => void) => { imageChanged = cb; return () => {}; },
  onRunnersChanged: (cb: (v: RunnerView[]) => void) => { runnersChanged = cb; return () => {}; },
  setForkApproval: async () => ({ done: false, url: 'https://github.com/nekko-labs/nekko-agent/settings/actions' }),
  listWorkflows: async () => ({ workflows: scene === 'with-tasks' ? TASKS : [], runs: [] }),
  getAppInfo: async () => ({ version: '0.0.0-fixture', platform: 'darwin' }),
  // The connected computer, which decides the runner options.
  machineProfile: async () => (scene === 'windows-pc' ? { platform: 'win32', arch: 'x64' } : { platform: 'darwin', arch: 'arm64' }),
};
Object.assign(window, { nekko: new Proxy(bridge, { get(target, key: string) { if (key in target) return target[key]; if (key.startsWith('on')) return () => () => {}; return () => Promise.resolve(null); } }) });

function Fixture() {
  const [epoch, setEpoch] = useState(0);
  const show = (next: string) => {
    localStorage.clear();
    // CI runners is an Expert section; Simple mode hides the switch to it.
    localStorage.setItem('nekko.chatMode', 'expert');
    scene = next;
    (window as any).opened = [];
    (window as any).saveTest = { calls: 0 };
    useStore.setState({ view: 'workflows', providers: [], models: [], sessions: [], terminals: [], workspaces: [], settings, settingsLoaded: true, installedSkillDefs: [] } as any);
    setEpoch((e) => e + 1);
  };
  Object.assign(window, { integration: { show, finishBuild: () => imageChanged(READY), pushRunners: () => runnersChanged([offNoImage()]) } });
  return <div style={{ height: '100vh', overflow: 'auto' }} className="bg-paper" key={epoch} data-scene={scene}><WorkflowsView /></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
