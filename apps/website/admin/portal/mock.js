/**
 * Sample data for the admin portal, answering the same paths as Nekko Cloud.
 * It backs the interactive demo and the design canvas, and the "sample fleet"
 * preview in the real portal. Everything here is invented: no real customer,
 * price or person. The shapes are the API contract (spec/platform/admin-portal-api.md).
 *
 *   const mock = createMock();
 *   await mock.api('/v1/staff/monitors');
 *   mock.sim.tick();   // people sit down and leave, work shifts
 */

const DAY = 86400e3, HOUR = 3600e3, MIN = 60e3;

function rngFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = str => { let x = 2166136261; for (const c of str) x = Math.imul(x ^ c.charCodeAt(0), 16777619); return x >>> 0; };
const pick = (r, list) => list[Math.floor(r() * list.length)];
const round = (v, step = 1) => Math.round(v / step) * step;

const FIRST = ['Aiko', 'Ben', 'Carla', 'Daichi', 'Elena', 'Farid', 'Grete', 'Haruto', 'Ines', 'Jonas', 'Keiko', 'Lukas', 'Mina', 'Noah', 'Olga', 'Pablo', 'Rin', 'Sofia', 'Takumi', 'Uma', 'Viktor', 'Wen', 'Yuki', 'Zara', 'Anders', 'Bea', 'Chidi', 'Dana', 'Emil', 'Freya'];
const LAST = ['Abe', 'Bauer', 'Costa', 'Dubois', 'Endo', 'Fischer', 'Garcia', 'Hoffmann', 'Ito', 'Jensen', 'Kato', 'Lindqvist', 'Mori', 'Nakamura', 'Okafor', 'Petrov', 'Quinn', 'Rossi', 'Sato', 'Tanaka', 'Ueda', 'Vogel', 'Weber', 'Yamada', 'Ziegler'];
const person = r => `${pick(r, FIRST)} ${pick(r, LAST)}`;
const emailOf = (name, domain) => `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@${domain}`;

export const PLAN_LABEL = {free: 'Free', pro: 'Pro', teams: 'Teams', enterprise: 'Enterprise'};

// Sample seat prices in cents. Sample data only: real prices live in the billing provider.
const SEAT_PRICE = {teams: 3000, enterprise: 6000};

const ORGS = [
  {id: 'org-acme', name: 'Acme Robotics', plan: 'enterprise', seats: 1250, assigned: 1184, domain: 'acme-robotics.example', fleet: 'large', since: '2026-03-02', payment: 'invoice'},
  {id: 'org-nekko', name: 'Nekko Labs', plan: 'teams', seats: 6, assigned: 4, domain: 'nekkolabs.com', fleet: 'small', since: '2026-06-11', payment: 'card'},
  {id: 'org-kiln', name: 'Studio Kiln', plan: 'teams', seats: 14, assigned: 12, domain: 'studiokiln.example', fleet: 'medium', since: '2026-08-19', payment: 'card'},
  {id: 'org-halcyon', name: 'Halcyon Freight', plan: 'enterprise', seats: 320, assigned: 301, domain: 'halcyonfreight.example', fleet: 'medium', since: '2026-05-21', payment: 'invoice'},
  {id: 'org-tide', name: 'Tidewater Health', plan: 'enterprise', seats: 540, assigned: 388, domain: 'tidewater.example', fleet: 'medium', since: '2026-07-07', payment: 'invoice'},
  {id: 'org-bright', name: 'Brightline Games', plan: 'teams', seats: 38, assigned: 38, domain: 'brightline.example', fleet: 'medium', since: '2026-09-30', payment: 'card'},
  {id: 'org-orchard', name: 'Orchard Analytics', plan: 'teams', seats: 22, assigned: 17, domain: 'orchard.example', fleet: 'small', since: '2026-10-12', payment: 'card'},
  {id: 'org-kumo', name: 'Kumo Logistics', plan: 'teams', seats: 9, assigned: 9, domain: 'kumo.example', fleet: 'small', since: '2026-11-03', payment: 'card'},
  {id: 'org-lantern', name: 'Lantern Bio', plan: 'teams', seats: 16, assigned: 11, domain: 'lanternbio.example', fleet: 'small', since: '2026-10-28', payment: 'card'},
  {id: 'org-fjord', name: 'Fjord Systems', plan: 'teams', seats: 5, assigned: 5, domain: 'fjord.example', fleet: 'none', since: '2026-11-24', payment: 'card'},
];

const POOLS_LARGE = [
  {id: 'pool-cloud-us', name: 'Cloud VMs · us-east', kind: 'vm', count: 1100, policyId: 'pol-servers', region: 'us-east', capacity: 'always-on'},
  {id: 'pool-spot-us', name: 'Spot VMs · us-east', kind: 'spot', count: 500, policyId: 'pol-spot', region: 'us-east', capacity: 'spot'},
  {id: 'pool-cloud-eu', name: 'Cloud VMs · eu-west', kind: 'vm', count: 900, policyId: 'pol-servers', region: 'eu-west', capacity: 'always-on'},
  {id: 'pool-gpu-dc', name: 'GPU servers · Osaka', kind: 'server', count: 320, policyId: 'pol-servers', region: 'osaka', capacity: 'always-on'},
  {id: 'pool-ws-tokyo', name: 'Workstations · Tokyo', kind: 'workstation', count: 840, policyId: 'pol-shared', region: 'tokyo', capacity: 'desktop', tz: 9},
  {id: 'pool-ws-berlin', name: 'Workstations · Berlin', kind: 'workstation', count: 420, policyId: 'pol-shared', region: 'berlin', capacity: 'desktop', tz: 1},
  {id: 'pool-laptops', name: 'Laptops', kind: 'laptop', count: 120, policyId: 'pol-laptops', region: 'mixed', capacity: 'desktop', tz: 9},
];
const POOLS_MEDIUM = [
  {id: 'pool-cloud', name: 'Cloud VMs', kind: 'vm', count: 14, policyId: 'pol-servers', region: 'us-east', capacity: 'always-on'},
  {id: 'pool-studio', name: 'Studio workstations', kind: 'workstation', count: 36, policyId: 'pol-shared', region: 'office', capacity: 'desktop', tz: 9},
  {id: 'pool-rack', name: 'Rack', kind: 'server', count: 4, policyId: 'pol-servers', region: 'office', capacity: 'always-on'},
];
const POOLS_SMALL = [
  {id: 'pool-office', name: 'Office machines', kind: 'workstation', count: 6, policyId: 'pol-shared', region: 'office', capacity: 'desktop', tz: 9},
  {id: 'pool-cloud', name: 'Cloud VMs', kind: 'vm', count: 3, policyId: 'pol-servers', region: 'us-east', capacity: 'always-on'},
];

const KIND = {
  vm: {label: 'Cloud VM', os: 'Ubuntu 24.04', gpus: ['None', 'None', 'NVIDIA L4', 'NVIDIA A10G'], ram: [16, 32, 64], cores: [8, 16, 32]},
  spot: {label: 'Spot VM', os: 'Ubuntu 24.04', gpus: ['NVIDIA L4', 'NVIDIA A10G', 'NVIDIA L40S'], ram: [32, 64], cores: [8, 16]},
  server: {label: 'GPU server', os: 'Ubuntu 24.04', gpus: ['4x NVIDIA L40S', '8x NVIDIA H100', '4x NVIDIA RTX 6000 Ada'], ram: [256, 512], cores: [48, 64, 96]},
  workstation: {label: 'Workstation', os: 'Windows 11', gpus: ['NVIDIA RTX 5080', 'NVIDIA RTX 5090', 'NVIDIA RTX 4090', 'Apple M4 Max'], ram: [64, 128], cores: [16, 24, 32]},
  laptop: {label: 'Laptop', os: 'macOS 26', gpus: ['Apple M4 Pro', 'Apple M5 Pro', 'Apple M4 Max'], ram: [36, 48, 64], cores: [12, 14, 16]},
};
const VRAM = {'None': 0, 'NVIDIA L4': 24, 'NVIDIA A10G': 24, 'NVIDIA L40S': 48, '4x NVIDIA L40S': 192, '8x NVIDIA H100': 640, '4x NVIDIA RTX 6000 Ada': 192, 'NVIDIA RTX 5080': 16, 'NVIDIA RTX 5090': 32, 'NVIDIA RTX 4090': 24, 'Apple M4 Max': 48, 'Apple M4 Pro': 24, 'Apple M5 Pro': 32};

export const DEFAULT_POLICIES = () => [
  {
    id: 'pol-servers', name: 'Always-on servers', detail: 'Machines nobody sits at.', builtIn: true,
    limits: {cpu: 100, gpu: 100, memory: 90},
    whenActive: {mode: 'keep'},
    schedule: {workHours: null},
    power: {onBattery: 'run', minBattery: 0},
    owner: {snooze: false, maxSnoozeHours: 0, optOut: false},
    work: {preemptibleOnly: false, minRuntimeSec: 0},
  },
  {
    id: 'pol-shared', name: 'Shared workstations', detail: 'A person uses the machine; the fleet uses what is left.', builtIn: true,
    limits: {cpu: 40, gpu: 60, memory: 50},
    whenActive: {mode: 'yield', reduceTo: 0, inputIdleSec: 60, busyCpuPct: 25, gpuApps: true, pauseWithinMs: 100, freeGpuWithinSec: 5, moveAfterMin: 10, resumeAfterMin: 5},
    schedule: {workHours: {from: 9, to: 18, days: [1, 2, 3, 4, 5]}, offHoursLimit: 90},
    power: {onBattery: 'pause', minBattery: 0},
    owner: {snooze: true, maxSnoozeHours: 4, optOut: false},
    work: {preemptibleOnly: true, minRuntimeSec: 120},
  },
  {
    id: 'pol-laptops', name: 'Laptops', detail: 'Only when plugged in and idle.', builtIn: true,
    limits: {cpu: 30, gpu: 30, memory: 30},
    whenActive: {mode: 'yield', reduceTo: 0, inputIdleSec: 180, busyCpuPct: 25, gpuApps: true, pauseWithinMs: 100, freeGpuWithinSec: 5, moveAfterMin: 2, resumeAfterMin: 15},
    schedule: {workHours: null},
    power: {onBattery: 'pause', minBattery: 90},
    owner: {snooze: true, maxSnoozeHours: 24, optOut: true},
    work: {preemptibleOnly: true, minRuntimeSec: 60},
  },
  {
    id: 'pol-spot', name: 'Spot VMs', detail: 'Cheap capacity the cloud can take back.', builtIn: true,
    limits: {cpu: 100, gpu: 100, memory: 90},
    whenActive: {mode: 'keep'},
    schedule: {workHours: null},
    power: {onBattery: 'run', minBattery: 0},
    owner: {snooze: false, maxSnoozeHours: 0, optOut: false},
    work: {preemptibleOnly: true, minRuntimeSec: 0},
  },
];

export const DEFAULT_ROUTING = () => ({
  mode: 'local-first',
  rules: [
    {id: 'r1', name: 'Work marked private stays on our machines', when: 'label:private', to: 'local-only', on: true, hits24h: 16420},
    {id: 'r2', name: 'Code review and tests run locally', when: 'kind:review, kind:test', to: 'local-first', on: true, hits24h: 61890},
    {id: 'r3', name: 'Planning and long reasoning use a cloud model', when: 'kind:plan', to: 'cloud', on: true, hits24h: 31010},
    {id: 'r4', name: 'Everything else: local first, then cloud', when: 'any', to: 'local-first', on: true, hits24h: 73080},
  ],
  fallback: {afterQueueSec: 30, onLocalFailure: true, whenBudgetCapped: 'local-only'},
  localModels: ['qwen3-coder 32B', 'gemma-4 27B', 'llama-4 70B'],
  cloudModels: ['Claude Fable 5.2', 'Claude Sonnet 5.5', 'GPT-6'],
});

export function createMock(opts = {}) {
  const NOW = opts.now ?? Date.parse('2026-12-08T00:30:00Z'); // Tuesday 09:30 in Tokyo
  const iso = ms => new Date(ms).toISOString();
  const ago = ms => iso(NOW - ms);
  const latency = opts.latency ?? 0;
  const account = {id: 'user-philip', email: 'philip@nekkolabs.com', name: 'Philip', plan: 'pro', staff: true, role: 'admin'};
  const staff = [
    {id: 'user-philip', email: 'philip@nekkolabs.com', name: 'Philip', role: 'admin'},
    {id: 'user-davide', email: 'davide@nekkolabs.com', name: 'Davide', role: 'staff'},
    {id: 'user-travis', email: 'travis@nekkolabs.com', name: 'Travis', role: 'staff'},
    {id: 'user-matt', email: 'matt@nekkolabs.com', name: 'Matt', role: 'staff'},
  ];
  const fleets = new Map();   // orgId -> {pools, machines, policies, routing, tokens}
  const orgState = new Map(); // orgId -> people, budgets, billing

  // ------------------------------------------------------------------ fleet
  function hourAt(tz) { return ((new Date(NOW).getUTCHours() + tz) % 24 + 24) % 24 + new Date(NOW).getUTCMinutes() / 60; }
  function isWorkHour(pool) { const hr = hourAt(pool.tz ?? 0); return hr >= 9 && hr < 18; }

  function buildFleet(org) {
    if (fleets.has(org.id)) return fleets.get(org.id);
    const r = rngFrom(hash(org.id));
    const template = org.fleet === 'large' ? POOLS_LARGE : org.fleet === 'medium' ? POOLS_MEDIUM : org.fleet === 'small' ? POOLS_SMALL : [];
    const scale = org.id === 'org-acme' || org.fleet !== 'medium' ? 1 : 0.6 + (hash(org.id) % 100) / 60;
    const pools = template.map(p => ({...p, count: Math.max(2, Math.round(p.count * scale))}));
    const policies = DEFAULT_POLICIES();
    const machines = [];
    for (const pool of pools) {
      const kind = KIND[pool.kind];
      const policy = policies.find(p => p.id === pool.policyId);
      const desktop = pool.capacity === 'desktop';
      const work = desktop && isWorkHour(pool);
      const prefix = {vm: 'vm', spot: 'spot', server: 'gpu', workstation: 'ws', laptop: 'lt'}[pool.kind];
      for (let i = 0; i < pool.count; i++) {
        const gpu = pick(r, kind.gpus);
        const owner = desktop ? person(r) : null;
        const roll = r();
        let state = 'online';
        if (roll < (desktop ? (work ? 0.06 : 0.34) : 0.012)) state = 'offline';
        else if (roll > 0.994) state = 'fault';
        else if (roll > 0.986) state = 'draining';
        else if (desktop && roll > 0.975) state = 'paused';
        const m = {
          id: `${pool.id.replace('pool-', '')}-${String(i + 1).padStart(4, '0')}`,
          name: `${prefix}-${pool.region.slice(0, 3)}-${String(i + 1).padStart(4, '0')}`,
          kind: pool.kind, poolId: pool.id, policyId: pool.policyId, state,
          presence: 'idle', owner, ownerEmail: owner ? emailOf(owner, org.domain) : null,
          os: pool.kind === 'workstation' && gpu.startsWith('Apple') ? 'macOS 26' : kind.os,
          cores: pick(r, kind.cores), gpu, vramGb: VRAM[gpu] ?? 0, ramGb: pick(r, kind.ram),
          agent: r() < 0.9 ? '0.11.2' : r() < 0.6 ? '0.11.1' : '0.10.4',
          region: pool.region, labels: [pool.capacity, ...(r() < 0.12 ? ['private-ok'] : []), ...(VRAM[gpu] >= 48 ? ['big-gpu'] : [])],
          lastSeenAt: null, limit: 1, person: 0, fleet: 0, tasks: 0, snoozedUntil: null, sample: r(),
        };
        settle(m, policy, pool, r);
        machines.push(m);
      }
    }
    const tokens = [{id: 'tok-1', label: 'Tokyo workstation image', poolId: pools.find(p => p.kind === 'workstation')?.id ?? pools[0]?.id, createdAt: ago(40 * DAY), expiresAt: iso(NOW + 50 * DAY), uses: 812, maxUses: 1000, createdBy: 'it-admin'}];
    const f = {pools, policies, machines, routing: DEFAULT_ROUTING(), tokens, events: []};
    fleets.set(org.id, f);
    return f;
  }

  /** Works out what a machine is doing from its policy and who is at it. */
  function settle(m, policy, pool, r) {
    const desktop = pool.capacity === 'desktop';
    const work = desktop && isWorkHour(pool);
    const sched = policy.schedule?.workHours;
    const cap = (sched && !work ? policy.schedule.offHoursLimit : policy.limits.cpu) / 100;
    m.limit = cap;
    if (m.state === 'offline') { m.presence = 'offline'; m.person = 0; m.fleet = 0; m.tasks = 0; m.lastSeenAt = ago((0.5 + r() * 30) * HOUR); return; }
    m.lastSeenAt = ago(r() * 40e3);
    if (m.state === 'fault') { m.presence = 'idle'; m.person = 0; m.fleet = 0; m.tasks = 0; return; }
    const atDesk = desktop && r() < (work ? 0.62 : 0.05);
    if (m.snoozedUntil && Date.parse(m.snoozedUntil) < NOW) m.snoozedUntil = null;
    if (atDesk) {
      m.person = round(0.18 + r() * 0.5, 0.01);
      if (policy.whenActive.mode === 'yield') { m.presence = r() < 0.08 ? 'yielding' : 'person'; m.fleet = m.presence === 'yielding' ? round(r() * 0.1, 0.01) : 0; }
      else { m.presence = 'person'; m.fleet = round(Math.min(cap, 1 - m.person) * r(), 0.01); }
      m.tasks = m.fleet > 0 ? 1 : 0;
    } else if (m.state === 'paused' || m.state === 'draining') {
      m.person = 0; m.presence = 'idle'; m.fleet = m.state === 'draining' ? round(r() * 0.3, 0.01) : 0; m.tasks = m.fleet > 0 ? 1 : 0;
    } else {
      m.person = 0;
      const busy = r() < (desktop ? 0.82 : 0.9);
      m.presence = busy ? 'busy' : 'idle';
      m.fleet = busy ? round(cap * (0.55 + r() * 0.45), 0.01) : 0;
      m.tasks = busy ? Math.max(1, Math.round(m.fleet * (pool.kind === 'server' ? 14 : 3))) : 0;
    }
  }

  const TONE = {busy: 'ok', idle: 'idle', person: 'info', yielding: 'info', offline: 'off'};
  function machineView(m) {
    return {
      id: m.id, name: m.name, kind: m.kind, kindLabel: KIND[m.kind].label, poolId: m.poolId, policyId: m.policyId,
      state: m.state, presence: m.presence, owner: m.owner, os: m.os, cores: m.cores, gpu: m.gpu, vramGb: m.vramGb, ramGb: m.ramGb,
      agent: m.agent, region: m.region, labels: m.labels, lastSeenAt: m.lastSeenAt,
      alloc: {limit: m.limit, fleet: m.fleet, person: m.person}, tasks: m.tasks, snoozedUntil: m.snoozedUntil,
    };
  }

  function fleetSummary(org) {
    const f = buildFleet(org);
    const counts = {total: f.machines.length, online: 0, offline: 0, busy: 0, idle: 0, person: 0, yielding: 0, draining: 0, paused: 0, fault: 0, outdated: 0};
    const cap = {cores: 0, allowed: 0, fleet: 0, person: 0, gpus: 0, vramGb: 0};
    const pools = new Map(f.pools.map(p => [p.id, {id: p.id, name: p.name, kind: p.kind, capacity: p.capacity, region: p.region, policyId: p.policyId, policyName: f.policies.find(x => x.id === p.policyId)?.name, total: 0, online: 0, busy: 0, person: 0, idle: 0, offline: 0, attention: 0, tasks: 0, allowed: 0, used: 0, cells: []}]));
    let tasks = 0;
    for (const m of f.machines) {
      const p = pools.get(m.poolId);
      p.total++;
      const cell = m.state === 'fault' ? 5 : m.state === 'offline' ? 0 : m.state === 'paused' || m.state === 'draining' ? 4 : m.presence === 'person' || m.presence === 'yielding' ? 3 : m.presence === 'busy' ? 2 : 1;
      p.cells.push(cell);
      if (m.state === 'offline') { counts.offline++; p.offline++; continue; }
      counts.online++; p.online++;
      if (m.state === 'fault') { counts.fault++; p.attention++; }
      if (m.state === 'draining') counts.draining++;
      if (m.state === 'paused') counts.paused++;
      if (m.agent !== '0.11.2') counts.outdated++;
      if (m.presence === 'busy') { counts.busy++; p.busy++; }
      else if (m.presence === 'person') { counts.person++; p.person++; }
      else if (m.presence === 'yielding') { counts.yielding++; counts.person++; p.person++; }
      else { counts.idle++; p.idle++; }
      cap.cores += m.cores; cap.allowed += m.cores * (m.presence === 'person' || m.presence === 'yielding' ? 0 : m.limit); cap.fleet += m.cores * m.fleet; cap.person += m.cores * m.person;
      cap.vramGb += m.vramGb; if (m.vramGb) cap.gpus++;
      p.allowed += m.cores * m.limit; p.used += m.cores * m.fleet; p.tasks += m.tasks; tasks += m.tasks;
    }
    const r = rngFrom(hash(org.id) + 7);
    const big = counts.total > 500;
    const hours = Array.from({length: 24}, (_, i) => `${String((new Date(NOW).getUTCHours() + 9 - 23 + i + 48) % 24).padStart(2, '0')}:00`);
    const wave = (i, base, amp, phase) => base + amp * Math.sin(((i + phase) / 24) * Math.PI * 2);
    const localSeries = hours.map((_, i) => round(wave(i, 0.72, 0.1, 5) + (r() - 0.5) * 0.03, 0.001));
    const queued = Math.round(tasks * 0.035);
    const done24 = Math.round(tasks * (big ? 13.4 : 9.1));
    const localShare = localSeries.at(-1);
    return {
      generatedAt: iso(NOW), telemetry: counts.total ? 'ok' : 'none',
      counts,
      capacity: {cores: cap.cores, gpus: cap.gpus, vramGb: cap.vramGb, allowedPct: cap.allowed / (cap.cores || 1), fleetPct: cap.fleet / (cap.cores || 1), personPct: cap.person / (cap.cores || 1)},
      tasks: {running: tasks, queued, failed1h: Math.round(tasks * 0.004), done24h: done24, medianWaitSec: big ? 4.2 : 1.6, p95WaitSec: big ? 27 : 9},
      routing: {localShare, cloudShare: 1 - localShare, hours, local: localSeries, cloud: localSeries.map(v => round(1 - v, 0.001)),
        reasons: [
          {key: 'capability', label: 'Needs a cloud model', share: 0.17, tone: 'accent'},
          {key: 'queue', label: 'Local queue over 30 s', share: 0.07, tone: 'accent2'},
          {key: 'yield', label: 'Moved when a person sat down', share: 0.03, tone: 'info'},
          {key: 'failure', label: 'Retry after a local failure', share: 0.02, tone: 'warn'},
        ],
        avoided: {amount: Math.round(done24 * localShare * 2), basis: 'Local tasks priced at the cloud model the router would have picked. An estimate.'}},
      yields: {lastHour: Math.round(counts.person * 0.31), last24h: Math.round(counts.total * 0.74), medianPauseMs: 84, medianFreeGpuSec: 3.1, moved24h: Math.round(counts.total * 0.21), lostMinutes24h: Math.round(counts.total * 0.9)},
      pools: [...pools.values()].map(p => ({...p, utilization: p.used / (p.allowed || 1)})),
      attention: [
        counts.fault ? {tone: 'bad', title: `${counts.fault} machines report a fault`, query: 'state:fault'} : null,
        counts.outdated ? {tone: 'warn', title: `${counts.outdated} machines run an older Nekko Agent`, query: 'agent:old'} : null,
        counts.draining ? {tone: 'info', title: `${counts.draining} machines are draining`, query: 'state:draining'} : null,
      ].filter(Boolean),
    };
  }

  /** key:value filters. Different keys AND, several values of one key OR. Bare words search names and owners. */
  function filterMachines(f, q) {
    const terms = (q || '').trim().split(/\s+/).filter(Boolean);
    const filters = new Map(); const words = [];
    for (const t of terms) {
      const i = t.indexOf(':');
      if (i > 0) { const k = t.slice(0, i).toLowerCase(); (filters.get(k) || filters.set(k, []).get(k)).push(...t.slice(i + 1).toLowerCase().split(',')); }
      else words.push(t.toLowerCase());
    }
    const poolName = new Map(f.pools.map(p => [p.id, p.name.toLowerCase()]));
    return f.machines.filter(m => {
      for (const w of words) if (!(m.name.includes(w) || (m.owner || '').toLowerCase().includes(w) || m.gpu.toLowerCase().includes(w))) return false;
      for (const [k, vals] of filters) {
        const ok = vals.some(v => {
          switch (k) {
            case 'state': return m.state === v || (v === 'attention' && (m.state === 'fault' || m.agent !== '0.11.2'));
            case 'presence': case 'is': return m.presence === v || (v === 'person' && m.presence === 'yielding');
            case 'kind': return m.kind === v;
            case 'pool': return m.poolId === v || m.poolId === `pool-${v}` || poolName.get(m.poolId).includes(v);
            case 'policy': return m.policyId === v || m.policyId === `pol-${v}`;
            case 'label': return m.labels.includes(v);
            case 'region': return m.region === v;
            case 'owner': return (m.owner || '').toLowerCase().includes(v);
            case 'gpu': return v === 'none' ? !m.vramGb : m.gpu.toLowerCase().includes(v);
            case 'agent': return v === 'old' ? m.agent !== '0.11.2' : m.agent === v;
            case 'os': return m.os.toLowerCase().includes(v);
            default: return true;
          }
        });
        if (!ok) return false;
      }
      return true;
    });
  }

  function machineDetail(org, id) {
    const f = buildFleet(org);
    const m = f.machines.find(x => x.id === id);
    if (!m) throw httpError(404, 'not-found');
    const pool = f.pools.find(p => p.id === m.poolId);
    const policy = f.policies.find(p => p.id === m.policyId);
    const r = rngFrom(hash(m.id));
    const desktop = pool.capacity === 'desktop';
    const hourNow = hourAt(pool.tz ?? 0);
    const timeline = Array.from({length: 96}, (_, i) => {
      const hr = ((hourNow - 24 + (i + 1) * 0.25) % 24 + 24) % 24;
      const work = desktop && hr >= 9 && hr < 18;
      const lunch = hr >= 12 && hr < 13;
      if (m.state === 'offline' && i > 96 - 8) return {person: 0, fleet: 0, offline: true};
      if (desktop && (hr >= 23 || hr < 6) && r() < 0.25) return {person: 0, fleet: 0, offline: true};
      const at = work && !lunch && r() < 0.78;
      const cap = (policy.schedule?.workHours && !work ? policy.schedule.offHoursLimit : policy.limits.cpu) / 100;
      return at ? {person: round(0.2 + r() * 0.5, 0.01), fleet: policy.whenActive.mode === 'yield' ? 0 : round(cap * r() * 0.5, 0.01)} : {person: 0, fleet: round(cap * (0.5 + r() * 0.5), 0.01)};
    });
    const settings = [
      ['Fleet may use, while nobody is at it', `${Math.round(m.limit * 100)}% of the processor`, policy.schedule?.workHours ? `${policy.name}: ${isWorkHour(pool) ? 'work hours' : 'off hours'}` : policy.name],
      ['When a person is active', policy.whenActive.mode === 'yield' ? 'Step aside' : policy.whenActive.mode === 'reduce' ? `Drop to ${policy.whenActive.reduceTo}%` : 'Keep working', policy.name],
      policy.whenActive.mode !== 'keep' ? ['Come back after', `${policy.whenActive.resumeAfterMin} min with no input`, policy.name] : null,
      ['On battery', policy.power.onBattery === 'pause' ? 'Pause' : 'Keep working', policy.name],
      ['Owner may snooze', policy.owner.snooze ? `Up to ${policy.owner.maxSnoozeHours} hr` : 'No', 'Organization default'],
      ['Work it accepts', policy.work.preemptibleOnly ? 'Only work that can be interrupted' : 'Any', policy.name],
    ].filter(Boolean).map(([setting, value, source]) => ({setting, value, source}));
    const ev = (min, tone, text) => ({at: ago(min * MIN), tone, text});
    const events = m.state === 'offline'
      ? [ev(Math.round((NOW - Date.parse(m.lastSeenAt)) / MIN), 'off', 'Went offline'), ev(900, 'ok', 'Finished 14 tasks overnight')]
      : desktop
        ? [m.presence === 'person' ? ev(6, 'info', `${m.owner.split(' ')[0]} became active. Fleet work paused in 80 ms, graphics memory freed in 2.9 s.`) : ev(18, 'ok', 'Nobody active for 5 min. Fleet work resumed.'),
          ev(16, 'info', '2 tasks moved to GPU servers · Osaka after waiting 10 min'), ev(552, 'ok', 'Off hours began. Limit raised to 90%.'), ev(980, 'info', 'Snoozed by owner for 2 hr'), ev(1440, 'ok', 'Updated Nekko Agent to 0.11.2')]
        : [ev(3, 'ok', `Started ${Math.max(1, m.tasks)} tasks`), ev(64, 'ok', 'Updated Nekko Agent to 0.11.2'), ev(410, 'warn', 'Restarted after a kernel update')];
    return {
      machine: machineView(m), pool: {id: pool.id, name: pool.name, capacity: pool.capacity}, policy: {id: policy.id, name: policy.name},
      effective: {evaluatedAt: ago(20e3), settings},
      timeline: {stepMinutes: 15, cells: timeline},
      availability: desktop ? {reliableUntil: iso(NOW + (isWorkHour(pool) ? 0.5 : 6.5) * HOUR), basis: 'From when this machine was idle on the last 20 weekdays.'} : null,
      work: m.tasks ? Array.from({length: Math.min(4, m.tasks)}, (_, i) => ({id: `task-${hash(m.id + i) % 99999}`, kind: pick(r, ['Code review', 'Test run', 'Refactor', 'Document summary', 'Embedding batch']), model: pick(r, DEFAULT_ROUTING().localModels), startedAt: ago((1 + r() * 20) * MIN), canMove: true})) : [],
      events,
    };
  }

  // ------------------------------------------------------------- org state
  function buildOrg(org) {
    if (orgState.has(org.id)) return orgState.get(org.id);
    const r = rngFrom(hash(org.id) + 99);
    const teamNames = org.plan === 'enterprise' ? ['Platform', 'Robotics software', 'Perception', 'Simulation', 'IT', 'Data', 'Research'] : ['Engineering', 'Design', 'Operations'];
    const teams = teamNames.map((name, i) => ({id: `team-${i + 1}`, name}));
    const shown = Math.min(org.assigned, 48);
    const members = [];
    const ownName = org.id === 'org-nekko' ? ['Philip', 'Davide', 'Travis', 'Matt'] : null;
    for (let i = 0; i < shown; i++) {
      const name = ownName ? ownName[i] : person(r);
      const role = i === 0 ? 'owner' : i < 3 && !ownName ? 'admin' : i === 3 && org.plan === 'enterprise' ? 'billing' : 'member';
      const idle = r() < 0.12;
      const spend = Math.round((idle ? 0 : 400 + r() * 9000) * (org.plan === 'enterprise' ? 1.6 : 1));
      members.push({
        userId: `u-${org.id}-${i}`, name, email: ownName ? `${name.toLowerCase()}@${org.domain}` : emailOf(name, org.domain), role,
        seat: r() < 0.08 && role === 'member' ? 'viewer' : 'full', teamId: pick(r, teams).id,
        lastActiveAt: idle ? ago((31 + r() * 60) * DAY) : ago(r() * 3 * DAY), spend, limit: r() < 0.15 ? 10000 : null,
        status: 'active', sso: org.plan === 'enterprise', machines: Math.round(r() * 2),
      });
    }
    const seatPrice = SEAT_PRICE[org.plan];
    const full = org.assigned - Math.round(org.assigned * 0.06);
    const usage = usageFor(org, r);
    const spent = usage.cloudCost.reduce((a, b) => a + b, 0);
    const dayOfMonth = new Date(NOW).getUTCDate(), daysInMonth = 31;
    const forecast = Math.round((spent / dayOfMonth) * daysInMonth);
    const limit = round(forecast * (org.id === 'org-acme' ? 0.94 : 1.35), 50000);
    const teamSpend = teams.map((t, i) => ({...t, share: [0.31, 0.24, 0.16, 0.11, 0.08, 0.06, 0.04][i] ?? 0.3}));
    const st = {
      teams,
      people: {
        seats: {purchased: org.seats, assigned: org.assigned, pending: org.plan === 'enterprise' ? 12 : 1, viewers: org.assigned - full, price: seatPrice, minimum: org.plan === 'enterprise' ? 250 : 2},
        members,
        totalMembers: org.assigned,
        invites: [{id: 'inv-1', email: `new.hire@${org.domain}`, role: 'member', seat: 'full', createdAt: ago(2 * DAY), expiresAt: iso(NOW + 12 * DAY), invitedBy: members[0].name}],
        requests: org.plan === 'enterprise' ? [{id: 'sr-1', name: 'Rin Vogel', email: `rin.vogel@${org.domain}`, kind: 'seat', note: 'Contractor on the perception team until March', createdAt: ago(5 * HOUR)}] : [],
        approval: org.plan === 'enterprise' ? 'manual' : 'manual',
        unused: {count: members.filter(m => Date.parse(m.lastActiveAt) < NOW - 30 * DAY).length * Math.max(1, Math.round(org.assigned / shown)), days: 30},
      },
      billing: {
        plan: org.plan, planLabel: PLAN_LABEL[org.plan], interval: org.plan === 'enterprise' ? 'year' : 'month', status: org.id === 'org-lantern' ? 'past_due' : 'active', currency: 'USD',
        seats: {purchased: org.seats, assigned: org.assigned, price: seatPrice, minimum: org.plan === 'enterprise' ? 250 : 2},
        next: {date: iso(Date.parse('2027-01-01T00:00:00Z')), amount: org.seats * seatPrice * (org.plan === 'enterprise' ? 0 : 1) + spent, lines: [
          org.plan === 'enterprise' ? {label: `${org.seats} seats, billed yearly`, amount: 0, note: 'Paid through 1 Mar 2027'} : {label: `${org.seats} seats at ${money(seatPrice)}`, amount: org.seats * seatPrice},
          {label: 'Cloud model usage so far this month', amount: Math.round(spent * 0.82)},
          {label: 'Cloud machine hours so far this month', amount: Math.round(spent * 0.18)},
        ]},
        method: org.payment === 'invoice' ? {kind: 'invoice', terms: 'Net 30', po: `PO-${4400 + (hash(org.id) % 500)}`, contact: `ap@${org.domain}`} : {kind: 'card', brand: 'Visa', last4: String(1000 + (hash(org.id) % 8999)), exp: '08/28'},
        details: {name: org.name, email: `billing@${org.domain}`, taxId: org.plan === 'enterprise' ? 'T' + (1000000000000 + (hash(org.id) % 899999999999)) : '', address: org.id === 'org-acme' ? '2-4-1 Marunouchi, Chiyoda, Tokyo' : '', country: org.id === 'org-acme' ? 'JP' : 'US'},
        contract: org.plan === 'enterprise' ? {start: org.since, renews: '2027-03-01', term: '12 months', trueUp: 'Seats above the contract are added at the next quarter.'} : null,
        credits: org.plan === 'enterprise' ? {balance: 1200000, expires: '2027-03-01', covers: 'Cloud usage only, not seats.'} : null,
        invoices: Array.from({length: 6}, (_, i) => {
          const d = new Date(Date.UTC(2026, 11 - i, 1));
          const amount = Math.round((org.plan === 'enterprise' ? spent * 2.4 : org.seats * seatPrice + spent * 2.4) * (0.82 + r() * 0.3));
          return {id: `in-${org.id}-${i}`, number: `NK-${d.getUTCFullYear()}-${String(4100 - i * 37 + (hash(org.id) % 30)).padStart(5, '0')}`, date: d.toISOString(), amount, status: i === 0 && org.payment === 'invoice' ? 'open' : i === 0 && org.id === 'org-lantern' ? 'past_due' : 'paid', dueDate: new Date(d.getTime() + 30 * DAY).toISOString()};
        }),
      },
      budgets: {
        currency: 'USD', period: {start: '2026-12-01', end: '2026-12-31', daysLeft: daysInMonth - dayOfMonth},
        enforcement: {lagSeconds: 60, covers: ['Cloud model usage', 'Cloud machine hours'], excludes: ['Seats, which are on the invoice', 'Models on your own machines, which cost nothing here']},
        org: {limit, spent, forecast, thresholds: [50, 75, 90, 100], mode: 'hard', atCap: 'local'},
        teams: teamSpend.map((t, i) => ({id: t.id, name: t.name, members: Math.max(1, Math.round(org.assigned * t.share)), limit: i < 4 ? round(limit * t.share * 1.15, 10000) : null, spent: Math.round(spent * t.share), mode: i === 0 ? 'hard' : 'alert'})),
        members: members.slice().sort((a, b) => b.spend - a.spend).slice(0, 8).map(m => ({userId: m.userId, name: m.name, email: m.email, teamId: m.teamId, limit: m.limit ?? 12000, spent: m.spend, own: m.limit != null})),
        memberDefault: {limit: 12000, mode: 'hard', atCap: 'ask'},
        requests: [{id: 'br-1', userId: members[5]?.userId, name: members[5]?.name ?? 'Member', amount: 5000, reason: 'Migration week: long refactors on the planner model', createdAt: ago(3 * HOUR)}].filter(x => x.userId && org.plan === 'enterprise'),
        notify: {roles: ['owner', 'billing'], emails: [`finops@${org.domain}`], webhook: org.plan === 'enterprise'},
        history: [
          {at: ago(2 * DAY), actor: members[0].name, change: 'Organization limit', from: money(round(limit * 0.8, 50000)), to: money(limit)},
          {at: ago(9 * DAY), actor: members[1]?.name ?? members[0].name, change: `${teams[0].name} limit: stop at the limit`, from: 'Alert only', to: 'Stop'},
          {at: ago(21 * DAY), actor: members[0].name, change: 'At the limit', from: 'Stop cloud work', to: 'Switch to our own machines'},
        ],
      },
      usage,
      security: {
        sso: org.plan === 'enterprise' ? {state: 'on', provider: 'Okta', enforced: true} : {state: 'off'},
        scim: org.plan === 'enterprise' ? {state: 'on', lastSyncAt: ago(22 * MIN), groups: 7} : {state: 'off'},
        domains: [{name: org.domain, verified: true, autoJoin: org.plan === 'enterprise'}],
        policies: {models: org.plan === 'enterprise' ? 'Approved list (5 models)' : 'Any model', dataRule: org.plan === 'enterprise' ? 'Work marked private never leaves our machines' : 'None', retention: '90 days'},
        available: org.plan === 'enterprise',
      },
      activity: [
        {at: ago(40 * MIN), actor: members[1]?.name ?? members[0].name, text: 'Moved 62 machines to Workstations · Tokyo'},
        {at: ago(3 * HOUR), actor: members[0].name, text: 'Raised the organization spending limit'},
        {at: ago(26 * HOUR), actor: 'SCIM', text: 'Removed 3 people who left the directory'},
        {at: ago(2 * DAY), actor: members[0].name, text: 'Changed Shared workstations: come back after 5 min'},
        {at: ago(4 * DAY), actor: members[2]?.name ?? members[0].name, text: 'Created an enrollment token for 1,000 machines'},
      ],
    };
    orgState.set(org.id, st);
    return st;
  }

  function usageFor(org, r) {
    const days = Array.from({length: 30}, (_, i) => iso(NOW - (29 - i) * DAY).slice(0, 10));
    const base = org.assigned * (org.plan === 'enterprise' ? 5200 : 2100) / 30;
    const weekend = d => [0, 6].includes(new Date(d).getUTCDay());
    const cloudCost = days.map(d => Math.round(base * (weekend(d) ? 0.35 : 0.85 + r() * 0.4)));
    const big = org.fleet === 'large';
    const localTasks = days.map(d => Math.round(org.assigned * (big ? 104 : 38) * (weekend(d) ? 0.5 : 0.9 + r() * 0.25)));
    const cloudTasks = localTasks.map(v => Math.round(v * (0.3 + r() * 0.16)));
    return {
      currency: 'USD', days, cloudCost, localTasks, cloudTasks,
      byModel: [
        {model: 'Claude Fable 5.2', where: 'cloud', share: 0.46}, {model: 'Claude Sonnet 5.5', where: 'cloud', share: 0.31}, {model: 'GPT-6', where: 'cloud', share: 0.14}, {model: 'Cloud machine hours', where: 'cloud', share: 0.09},
      ].map(x => ({...x, cost: Math.round(cloudCost.reduce((a, b) => a + b, 0) * x.share)})),
      localModels: [{model: 'qwen3-coder 32B', tasks: 0.52}, {model: 'gemma-4 27B', tasks: 0.31}, {model: 'llama-4 70B', tasks: 0.17}],
    };
  }

  function money(cents) { return new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: cents % 100 ? 2 : 0}).format(cents / 100); }

  // --------------------------------------------------------------- staff
  function customers() {
    const r = rngFrom(4242);
    const rows = ORGS.map(o => {
      const st = buildOrg(o);
      const seatsMrr = o.seats * SEAT_PRICE[o.plan];
      const usageRev = st.budgets.org.spent * 2.4;
      const mrr = Math.round(seatsMrr + usageRev);
      const costRate = {'org-bright': 1.18, 'org-kumo': 0.92, 'org-acme': 0.41, 'org-nekko': 0.3}[o.id] ?? 0.34 + r() * 0.3;
      const cost = Math.round(mrr * costRate);
      const factors = [];
      if (o.id === 'org-lantern') factors.push('Payment failed twice');
      if (o.id === 'org-tide') factors.push('152 seats unused for 30 days');
      if (o.id === 'org-orchard') factors.push('Usage down 46% in 30 days');
      if (o.id === 'org-bright') factors.push('Costs more than it pays');
      const tooNew = Date.parse(o.since) > NOW - 45 * DAY;
      return {
        id: o.id, kind: 'org', name: o.name, plan: o.plan, seats: {assigned: o.assigned, purchased: o.seats}, mrr, cost, margin: (mrr - cost) / mrr,
        costTrend: {'org-bright': 0.62, 'org-kumo': 0.31}[o.id] ?? round((r() - 0.45) * 0.3, 0.01),
        machines: buildFleet(o).machines.length, payment: o.id === 'org-lantern' ? 'past_due' : o.payment === 'invoice' ? 'invoice' : 'ok',
        health: {band: factors.length ? (o.id === 'org-lantern' || o.id === 'org-orchard' ? 'risk' : 'watch') : tooNew ? 'new' : 'good', factors},
        lastActiveAt: ago(r() * 5 * HOUR), since: o.since, owner: st.people.members[0].email,
      };
    });
    const people = [['Mika Sørensen', 'pro', 2000, 240], ['Dev Anand', 'pro', 2000, 3120], ['Lea Brandt', 'pro', 2000, 610], ['Tomas Vidal', 'pro', 2000, 1880], ['June Park', 'free', 0, 90], ['Ravi Menon', 'pro', 2000, 420]].map(([name, plan, mrr, cost], i) => ({
      id: `acct-${i}`, kind: 'person', name, plan, seats: null, mrr, cost, margin: mrr ? (mrr - cost) / mrr : null, costTrend: i === 1 ? 0.8 : 0.04,
      machines: 1 + (i % 3), payment: 'ok', health: {band: i === 1 ? 'watch' : 'good', factors: i === 1 ? ['Costs more than it pays'] : []}, lastActiveAt: ago((1 + i) * HOUR), since: '2026-10-0' + (i + 1), owner: emailOf(name.normalize('NFD').replace(/[^a-zA-Z ]/g, ''), 'example.com'),
    }));
    const all = [...rows, ...people];
    const mrr = all.reduce((a, x) => a + x.mrr, 0), cost = all.reduce((a, x) => a + x.cost, 0);
    return {currency: 'USD', rows: all, totals: {mrr, cost, margin: (mrr - cost) / mrr, belowCost: all.filter(x => x.mrr && x.cost > x.mrr).length, individuals: {count: 412, paying: 96, mrr: 96 * 2000}}};
  }

  function revenue() {
    const months = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const s = {
      new: [412000, 688000, 934000, 1210000, 1483000, 620000],
      expansion: [80000, 214000, 392000, 566000, 871000, 344000],
      reactivation: [0, 12000, 24000, 18000, 42000, 20000],
      contraction: [-22000, -48000, -96000, -131000, -164000, -58000],
      churn: [-40000, -66000, -118000, -172000, -206000, -76000],
    };
    let mrr = 3180000; const line = [];
    for (let i = 0; i < months.length; i++) { mrr += s.new[i] + s.expansion[i] + s.reactivation[i] + s.contraction[i] + s.churn[i]; line.push(mrr); }
    const c = customers();
    return {
      currency: 'USD', asOf: iso(NOW), mrr: line.at(-1), arr: line.at(-1) * 12, nrr: 1.12, grr: 0.94,
      movements: {new: s.new.at(-1), expansion: s.expansion.at(-1), reactivation: s.reactivation.at(-1), contraction: s.contraction.at(-1), churn: s.churn.at(-1)},
      months, series: {...s, mrr: line},
      plans: [
        {plan: 'enterprise', label: 'Enterprise', customers: 3, mrr: c.rows.filter(x => x.plan === 'enterprise').reduce((a, x) => a + x.mrr, 0)},
        {plan: 'teams', label: 'Teams', customers: 7, mrr: c.rows.filter(x => x.plan === 'teams').reduce((a, x) => a + x.mrr, 0)},
        {plan: 'pro', label: 'Pro (individuals)', customers: 96, mrr: 96 * 2000},
      ],
      trials: {active: 41, endingThisWeek: 9, conversion: 0.31, conversionPrev: 0.27},
      failed: [
        {id: 'fp-1', customerId: 'org-lantern', name: 'Lantern Bio', plan: 'teams', amount: 86400, attempts: 2, maxAttempts: 4, nextRetryAt: iso(NOW + 26 * HOUR), failedAt: ago(4 * DAY), reason: 'Card declined: insufficient funds'},
        {id: 'fp-2', customerId: 'acct-3', name: 'Tomas Vidal', plan: 'pro', amount: 2000, attempts: 1, maxAttempts: 4, nextRetryAt: iso(NOW + 50 * HOUR), failedAt: ago(1 * DAY), reason: 'Card expired'},
        {id: 'fp-3', customerId: 'acct-5', name: 'Ravi Menon', plan: 'pro', amount: 2000, attempts: 3, maxAttempts: 4, nextRetryAt: iso(NOW + 8 * HOUR), failedAt: ago(9 * DAY), reason: 'Bank asked for authentication'},
      ],
      recovery: {rate: 0.58, recovered30d: 214000, atRisk: 90400},
      disputes: {open: [{id: 'dp-1', name: 'June Park', amount: 2000, reason: 'Did not recognise the charge', dueAt: iso(NOW + 6 * DAY), kind: 'dispute'}], count: 1, earlyWarnings: 1, payments: 311, ratio: 2 / 311, visaLimit: 0.005, visaMinCount: 5},
      refunds30d: {count: 3, amount: 6000},
      invoicesDue: [{id: 'org-acme', name: 'Acme Robotics', amount: 2184000, dueAt: iso(NOW + 23 * DAY)}, {id: 'org-halcyon', name: 'Halcyon Freight', amount: 611000, dueAt: iso(NOW + 2 * DAY)}],
    };
  }

  function monitors() {
    const rev = revenue(), c = customers();
    const d = (text, good) => ({text, good});
    const series = (n, base, drift, seed) => { const r = rngFrom(seed); let v = base; return Array.from({length: n}, () => (v = Math.max(0, v + drift + (r() - 0.45) * base * 0.25))); };
    return {
      generatedAt: iso(NOW), currency: 'USD',
      attention: [
        {id: 'a1', tone: 'bad', title: 'Lantern Bio: payment failed twice', detail: '$864 at risk. Next try tomorrow.', to: 'ops/revenue'},
        {id: 'a2', tone: 'bad', title: 'Privacy request due in 3 days', detail: 'An erasure request from 5 Nov is still in review.', to: 'ops/feedback'},
        {id: 'a3', tone: 'warn', title: '2 customers cost more than they pay', detail: 'Brightline Games and one Pro account.', to: 'ops/customers'},
        {id: 'a4', tone: 'warn', title: '6 feedback notes have nobody on them', detail: 'The oldest came in 19 hr ago.', to: 'ops/feedback'},
        {id: 'a5', tone: 'info', title: 'Hacker News: 4 new mentions in an hour', detail: 'A Show HN thread about local agents names us.', to: 'ops/social'},
        {id: 'a6', tone: 'info', title: 'Halcyon Freight invoice is due in 2 days', detail: '$6,110, net 30.', to: 'ops/revenue'},
      ],
      groups: [
        {key: 'growth', title: 'Growth', to: 'ops/signups', monitors: [
          {key: 'signups', label: 'Waitlist signups, 7 days', value: 184, unit: 'count', delta: d('+22% on the week before', true), series: series(14, 20, 0.6, 1)},
          {key: 'pending', label: 'Unconfirmed after a day', value: 11, unit: 'count', tone: 'warn', sub: 'of 195 this week'},
          {key: 'accounts', label: 'New accounts, 7 days', value: 63, unit: 'count', delta: d('+9', true), series: series(14, 7, 0.2, 2)},
          {key: 'activation', label: 'Ran a first task within a day', value: 0.64, unit: 'pct', delta: d('+4 points', true), series: series(14, 0.6, 0.004, 3)},
          {key: 'ttfv', label: 'Median time to first task', value: 540, unit: 'dur', delta: d('2 min faster', true)},
          {key: 'stuck', label: 'Stuck in setup', value: 7, unit: 'count', sub: 'signed in, no task in 3 days'},
        ]},
        {key: 'revenue', title: 'Revenue', to: 'ops/revenue', monitors: [
          {key: 'mrr', label: 'Monthly recurring revenue', value: rev.mrr, unit: 'money', delta: d('+$8,500 this month', true), series: rev.series.mrr},
          {key: 'nrr', label: 'Net revenue retention', value: rev.nrr, unit: 'pct', delta: d('+2 points', true)},
          {key: 'trial', label: 'Trials that became paid', value: rev.trials.conversion, unit: 'pct', delta: d('+4 points', true), sub: `${rev.trials.endingThisWeek} trials end this week`},
          {key: 'failed', label: 'Failed payments', value: rev.failed.length, unit: 'count', tone: 'bad', sub: `${money(rev.recovery.atRisk)} at risk`},
          {key: 'recovery', label: 'Failed payments recovered', value: rev.recovery.rate, unit: 'pct', sub: 'last 30 days'},
          {key: 'disputes', label: 'Disputes and fraud warnings', value: 2, unit: 'count', tone: 'warn', sub: '0.64% of 311 payments. Visa acts at 0.5% with 5.'},
        ]},
        {key: 'customers', title: 'Customers and cost', to: 'ops/customers', monitors: [
          {key: 'orgs', label: 'Paying organizations', value: 10, unit: 'count', delta: d('+2 this month', true)},
          {key: 'seats', label: 'Seats in use', value: c.rows.reduce((a, x) => a + (x.seats?.assigned || 0), 0), unit: 'count', sub: `of ${c.rows.reduce((a, x) => a + (x.seats?.purchased || 0), 0).toLocaleString('en-US')} bought`},
          {key: 'margin', label: 'Margin after model and machine cost', value: c.totals.margin, unit: 'pct', delta: d('-3 points', false), series: series(14, 0.6, -0.003, 5)},
          {key: 'below', label: 'Customers below cost', value: c.totals.belowCost, unit: 'count', tone: 'warn'},
          {key: 'risk', label: 'At risk', value: c.rows.filter(x => x.health.band === 'risk').length, unit: 'count', tone: 'bad', sub: 'failed payment or usage falling'},
          {key: 'machines', label: 'Machines in customer fleets', value: c.rows.reduce((a, x) => a + x.machines, 0), unit: 'count', delta: d('+310 this week', true)},
        ]},
        {key: 'support', title: 'Support and community', to: 'ops/feedback', monitors: [
          {key: 'open', label: 'Feedback open', value: 23, unit: 'count', series: series(14, 20, 0.2, 6)},
          {key: 'unassigned', label: 'With nobody on it', value: 6, unit: 'count', tone: 'warn'},
          {key: 'frt', label: 'Median first reply', value: 3.4 * 3600, unit: 'dur', sub: 'target: within a working day'},
          {key: 'privacy', label: 'Privacy requests open', value: 2, unit: 'count', tone: 'bad', sub: 'nearest is due in 3 days'},
          {key: 'mentions', label: 'Mentions, 24 hr', value: 37, unit: 'count', delta: d('2.3 times a normal day', null), series: series(14, 14, 0.9, 7)},
          {key: 'unanswered', label: 'Questions without a reply', value: 5, unit: 'count', tone: 'warn'},
        ]},
        {key: 'health', title: 'Service health', to: 'ops/health', monitors: [
          {key: 'availability', label: 'Availability, 30 days', value: 0.99962, unit: 'pct2', sub: '27 of 43 min error budget left'},
          {key: 'errors', label: 'Server errors', value: 0.0011, unit: 'pct2', series: series(14, 0.001, 0, 8)},
          {key: 'p95', label: 'Slowest 5% of requests', value: 412, unit: 'ms', delta: d('-38 ms', true)},
          {key: 'jobs', label: 'Background jobs failing', value: 0, unit: 'count'},
          {key: 'bounce', label: 'Email bounces, 7 days', value: 0.012, unit: 'pct', sub: '14 of 1,170. Resend limit is 4%.'},
          {key: 'complaints', label: 'Spam complaints, 7 days', value: 0.0009, unit: 'pct2', tone: 'warn', sub: '1 of 1,170. Resend limit is 0.08%.'},
        ]},
      ],
    };
  }

  const SOURCES = [
    {key: 'hn', name: 'Hacker News', mark: 'HN', state: 'on', detail: 'Stories and comments, every 5 min', found24h: 14},
    {key: 'github', name: 'GitHub', mark: 'GH', state: 'on', detail: 'Issues and discussions that name us, every 15 min', found24h: 6},
    {key: 'devto', name: 'DEV', mark: 'DV', state: 'on', detail: 'Articles by tag and search, hourly', found24h: 2},
    {key: 'stackoverflow', name: 'Stack Overflow', mark: 'SO', state: 'on', detail: 'Questions, hourly (300 requests a day without a key)', found24h: 1},
    {key: 'lobsters', name: 'Lobsters', mark: 'LB', state: 'on', detail: 'Tag feeds, hourly', found24h: 1},
    {key: 'bluesky', name: 'Bluesky', mark: 'BS', state: 'needs-key', detail: 'Search needs an app password', found24h: 0},
    {key: 'mastodon', name: 'Mastodon', mark: 'MA', state: 'on', detail: 'Hashtag timelines on two servers', found24h: 3},
    {key: 'appstore', name: 'App Store reviews', mark: 'AS', state: 'on', detail: 'Public review feed, daily', found24h: 2},
    {key: 'play', name: 'Google Play reviews', mark: 'GP', state: 'needs-key', detail: 'Returns only the last 7 days, so it must run weekly at least', found24h: 0},
    {key: 'youtube', name: 'YouTube', mark: 'YT', state: 'off', detail: 'About 100 searches a day on the free quota', found24h: 0},
    {key: 'reddit', name: 'Reddit', mark: 'RD', state: 'vendor', detail: 'No feed or free API since November 2026. Comes through a monitoring service.', found24h: 5},
    {key: 'x', name: 'X', mark: 'X', state: 'vendor', detail: 'Paid per post read. Comes through a monitoring service.', found24h: 3},
  ];
  const mentions = [
    ['hn', 'tptacek_fan', 'Show HN: I ran a 40-machine agent fleet from idle office PCs', 'We tried Nekko Agent for routing between the office workstations and Claude. The yield-when-someone-sits-down thing actually works, my designers did not notice.', 14, 'high', 'positive', ['praise', 'fleet'], 'Nekko Agent', {points: 212, comments: 88}, 'new'],
    ['hn', 'kestrel9', 'Ask HN: local-first coding agents that are not a toy?', 'Is Nekko Agent any good for teams? The pricing page does not say what happens when a spend limit is hit.', 52, 'high', 'question', ['pricing', 'buy-intent'], 'Nekko Agent', {points: 31, comments: 19}, 'new'],
    ['github', 'mbrandt', 'nekkod crashes when the GPU is released during a tool call', 'After the fleet pauses work on my machine, nekkod 0.11.1 exits with a CUDA error if a tool call is mid-flight.', 95, 'high', 'negative', ['bug'], 'nekkod', {comments: 4}, 'new'],
    ['reddit', 'u/quietkernel', 'Anyone using Nekko Agent with a home lab?', 'Considering it for 3 boxes with 4090s. Does the model server share VRAM properly between the agent and my own stuff?', 130, 'medium', 'question', ['setup'], 'Nekko Agent', {points: 46, comments: 23}, 'new'],
    ['x', '@mayatomlin', '', 'the nekko agent secret-agent cat leaning on the window edge is the best mascot in dev tools, do not argue', 171, 'low', 'positive', ['brand'], 'nekko agent', {likes: 340, reposts: 41}, 'replied'],
    ['devto', 'ines_codes', 'Routing agent tasks between local models and the cloud', 'A walkthrough comparing three routers. Nekko Agent was the only one that showed why a task went to the cloud.', 260, 'medium', 'positive', ['article'], 'Nekko Agent', {reactions: 77, comments: 9}, 'saved'],
    ['mastodon', '@haru@fosstodon.example', '', 'Nekko Agent budget page says "alert only" vs "stop" in plain words. More billing UIs should.', 300, 'medium', 'positive', ['praise', 'billing'], '#nekkoagent', {boosts: 22}, 'new'],
    ['appstore', 'Reviewer in Japan', '3 stars: good, but pairing is confusing', 'The iPhone app is fast. Took me three tries to connect my computer without the QR code.', 420, 'medium', 'negative', ['ux'], 'App Store', {rating: 3}, 'new'],
    ['hn', 'drob', 'Comment on: The economics of AI coding tools', 'Tools like Cursor and Nekko Agent will have to show per-seat cost against revenue or the margins will eat them.', 610, 'low', 'neutral', ['competitor'], 'Nekko Agent', {points: 12}, 'ignored'],
    ['stackoverflow', 'lena-v', 'How to enroll many machines into a Nekko fleet from an image?', 'I have an enrollment token. Is there a silent install flag for Windows so the agent joins the pool on first boot?', 700, 'high', 'question', ['setup', 'fleet'], 'nekko-agent', {score: 3, answers: 0}, 'new'],
    ['lobsters', 'cyanide_c', 'Cycle scavenging is back, for LLMs', 'Good overview of HTCondor-style policies in modern agent fleets, with a section on Nekko.', 1300, 'medium', 'neutral', ['article'], 'Nekko', {points: 40}, 'saved'],
    ['github', 'opkalla-dev', 'Feature: per-team budgets in the fleet API', 'We would like to read team budgets from the API to show them in our internal portal.', 1500, 'high', 'neutral', ['feature-request'], 'nekko-agent', {comments: 2}, 'replied'],
  ].map(([source, author, title, text, minAgo, relevance, sentiment, tags, keyword, reach, status], i) => ({
    id: `m-${i + 1}`, source, author, title, text, url: `https://example.com/${source}/${i + 1}`, at: ago(minAgo * MIN), relevance, sentiment, tags, keyword, reach, status,
    assignee: status === 'replied' ? 'Davide' : null, note: '', competitor: tags.includes('competitor'),
  }));
  const keywords = [
    {id: 'k1', term: 'Nekko Agent', kind: 'brand', requires: [], excludes: [], matches7d: 61},
    {id: 'k2', term: 'nekkod', kind: 'brand', requires: [], excludes: [], matches7d: 12},
    {id: 'k3', term: 'Nekko', kind: 'brand', requires: ['agent', 'fleet', 'local model', 'AI'], excludes: ['neko atsume', 'anime'], matches7d: 23},
    {id: 'k4', term: 'local-first coding agent', kind: 'topic', requires: [], excludes: [], matches7d: 34},
    {id: 'k5', term: 'idle GPU fleet', kind: 'topic', requires: [], excludes: ['mining'], matches7d: 9},
  ];
  const posts = [
    {id: 'p1', platform: 'x', text: 'Fleet management is coming to Nekko Agent: thousands of machines, one place to decide how much each may be used.', at: ago(2 * DAY), url: 'https://example.com/x/1', metrics: {impressions: 48200, likes: 912, reposts: 204, replies: 61, clicks: 1340}, followers: 86},
    {id: 'p2', platform: 'bluesky', text: 'Your workstation, your rules. The fleet steps aside the moment you touch the keyboard.', at: ago(3 * DAY), url: 'https://example.com/bsky/1', metrics: {likes: 318, reposts: 77, replies: 24, quotes: 9}, followers: 31},
    {id: 'p3', platform: 'hn', text: 'Show HN: Nekko Agent 0.11, local and cloud models behind one router', at: ago(9 * DAY), url: 'https://example.com/hn/1', metrics: {points: 486, comments: 211}, followers: null},
    {id: 'p4', platform: 'youtube', text: 'Nekko Agent in 3 minutes', at: ago(15 * DAY), url: 'https://example.com/yt/1', metrics: {views: 12800, likes: 640, comments: 58}, followers: 120},
    {id: 'p5', platform: 'linkedin', text: 'Why we show "alert only" and "stop" as two different budget settings.', at: ago(6 * DAY), url: 'https://example.com/li/1', metrics: null, followers: null, note: 'LinkedIn gives numbers only to approved apps. Add them by hand.'},
  ];

  function socialSummary() {
    const r = rngFrom(31);
    const days = Array.from({length: 14}, (_, i) => iso(NOW - (13 - i) * DAY).slice(0, 10));
    const mk = (base, last) => days.map((_, i) => Math.round(base * (0.6 + r() * 0.8)) + (i === 13 ? last : 0));
    return {
      days, series: [{key: 'hn', label: 'Hacker News', tone: 'accent', values: mk(4, 10)}, {key: 'github', label: 'GitHub', tone: 'accent2', values: mk(3, 3)}, {key: 'social', label: 'Reddit, X, Bluesky, Mastodon', tone: 'info', values: mk(5, 6)}, {key: 'other', label: 'Articles and reviews', tone: 'idle', values: mk(2, 2)}],
      sentiment: {positive: 0.46, neutral: 0.3, question: 0.14, negative: 0.1},
      counts: {new: mentions.filter(m => m.status === 'new').length, questions: mentions.filter(m => m.sentiment === 'question' && m.status === 'new').length, high: mentions.filter(m => m.relevance === 'high' && m.status === 'new').length},
      medianReplyMinutes: 96,
      spike: {source: 'Hacker News', factor: 2.3, since: ago(70 * MIN)},
    };
  }

  function health() {
    return {
      generatedAt: iso(NOW),
      slo: {target: 0.999, availability: 0.99962, budgetMinutes: 43, budgetLeftMinutes: 27, burn1h: 0.4, burn6h: 0.7, pageAt1h: 14.4, pageAt6h: 6},
      services: [
        {key: 'api', name: 'Nekko Cloud API', state: 'ok', p95: 412, errorRate: 0.0011, detail: 'One machine in iad, 38% memory'},
        {key: 'relay', name: 'Relay', state: 'ok', p95: 61, errorRate: 0.0002, detail: '1,912 devices connected'},
        {key: 'db', name: 'Database', state: 'ok', p95: 23, errorRate: 0, detail: '7 of 20 connections in use'},
        {key: 'machines', name: 'Cloud machines', state: 'warn', p95: null, errorRate: 0.021, detail: '2 of 96 starts failed in the last day'},
        {key: 'site', name: 'nekkoagent.com', state: 'ok', p95: 180, errorRate: 0, detail: 'Last deploy 3 hr ago'},
      ],
      jobs: [
        {key: 'confirm-retry', name: 'Signup confirmation retry', state: 'ok', lastRunAt: ago(31 * MIN), every: 'hourly', detail: '0 waiting'},
        {key: 'retention', name: 'Signup retention sweep', state: 'ok', lastRunAt: ago(2.2 * HOUR), every: '6 hr', detail: 'Removed 3 expired rows'},
        {key: 'newsletter', name: 'Newsletter queue', state: 'ok', lastRunAt: ago(1 * MIN), every: 'minute', detail: 'Idle'},
        {key: 'social', name: 'Social monitor', state: 'ok', lastRunAt: ago(4 * MIN), every: '5 min', detail: '9 of 12 sources on'},
        {key: 'fleet-rollup', name: 'Fleet rollups', state: 'ok', lastRunAt: ago(40e3), every: 'minute', detail: '5,410 machines in 9 fleets'},
        {key: 'auth-deletions', name: 'Deleted-account cleanup', state: 'warn', lastRunAt: ago(50 * MIN), every: 'hourly', detail: '1 sign-in record still to delete'},
      ],
      email: {sent: 1170, bounces: 14, bounceRate: 14 / 1170, complaints: 1, complaintRate: 1 / 1170, limits: {bounce: 0.04, complaint: 0.0008}, provider: 'Resend'},
      webhooks: {received24h: 412, failed24h: 0, oldestUnprocessedSec: 0},
      incidents: [
        {id: 'i1', at: ago(8 * DAY), title: 'API ran out of memory and restarted', minutes: 12, state: 'closed'},
        {id: 'i2', at: ago(19 * DAY), title: 'Relay refused new devices during a deploy', minutes: 4, state: 'closed'},
      ],
      expiries: [{name: 'mcp.hypergate.app certificate', at: iso(NOW + 61 * DAY), tone: 'ok'}, {name: 'Apple push key', at: iso(NOW + 19 * DAY), tone: 'warn'}, {name: 'nekkoagent.com domain', at: iso(NOW + 233 * DAY), tone: 'ok'}],
      providers: [{name: 'Fly.io', state: 'ok'}, {name: 'Neon', state: 'ok'}, {name: 'Supabase Auth', state: 'ok'}, {name: 'Stripe', state: 'ok'}, {name: 'Resend', state: 'ok'}, {name: 'Anthropic API', state: 'warn', detail: 'Elevated errors on one model'}],
    };
  }

  // ------------------------------------------------- older sections (legacy)
  // These answer in the shapes the real staff API answers (apps/nekko-agent-api/src/team-dashboard.ts,
  // spec/platform/team-dashboard-api.md): field names, nesting and "<timestamp>:<id>" cursors included.
  const legacy = (() => {
    const cursorOf = (ts, id) => `${ts}:${id}`;
    const fromCursor = c => { const i = c ? c.lastIndexOf(':') : -1; return i > 0 ? [c.slice(0, i), c.slice(i + 1)] : null; };
    /** Newest first by `key`, then id; the same paging the API does with its cursor and limit. */
    const pageOf = (rows, q, key = 'created_at') => {
      const sorted = rows.slice().sort((a, b) => (a[key] < b[key] ? 1 : a[key] > b[key] ? -1 : a.id < b.id ? 1 : -1));
      const limit = Math.max(1, Math.min(100, Number(q.get('limit')) || 50));
      const c = fromCursor(q.get('cursor'));
      const rest = c ? sorted.filter(x => x[key] < c[0] || (x[key] === c[0] && x.id < c[1])) : sorted;
      const rowsOut = rest.slice(0, limit), last = rowsOut[rowsOut.length - 1];
      return {rows: rowsOut, nextCursor: rest.length > limit && last ? cursorOf(last[key], last.id) : null};
    };
    const prefix = (value, q) => !q || String(value).toLowerCase().startsWith(q.toLowerCase());

    const signups = (() => {
      const r = rngFrom(11);
      return Array.from({length: 18}, (_, i) => {
        const name = person(r), status = pick(r, ['confirmed', 'confirmed', 'confirmed', 'pending', 'invited', 'joined']);
        return {id: `s-${String(i).padStart(2, '0')}`, email: emailOf(name, pick(r, ['example.com', 'mail.example', 'studio.example'])), name, list: 'beta', status, source: pick(r, ['/', '/pricing', '/docs/fleet', '/download', '/beta']), marketing_opt_in: r() < 0.4, early_access: r() < 0.2, confirmed_at: status === 'pending' ? null : ago(i * 5 * HOUR), invited_at: ['invited', 'joined'].includes(status) ? ago(i * 3 * HOUR) : null, created_at: ago((i * 5 + r() * 4) * HOUR)};
      });
    })();
    const users = (() => {
      const r = rngFrom(12);
      return Array.from({length: 14}, (_, i) => {
        const name = person(r), email = emailOf(name, 'example.com');
        const u = {id: `usr-${String(i).padStart(2, '0')}`, email, plan: pick(r, ['free', 'free', 'pro', 'pro', 'trial', 'team']), created_at: ago((3 + i * 2) * DAY), last_seen_at: ago(r() * 4 * DAY), devices_count: 1 + Math.floor(r() * 3)};
        if (i % 5 !== 4) u.country = pick(r, ['JP', 'US', 'DE', 'GB', 'FR', 'CA']);
        return u;
      });
    })();
    const feedbackNotes = ['The model picker hides my local models after I sign in to Nekko Cloud.', 'Love the fleet idea. Can my office PCs join without admin rights?', 'Budget alert email arrived a day late for me.', 'Please add a way to pause fleet work from the tray icon.', 'iPhone app lost its connection twice on the train.', 'The onboarding cat is delightful. More of this.', 'Pro trial ended without a reminder?', 'Dark theme: the usage chart is hard to read.'];
    const feedback = (() => {
      const r = rngFrom(13);
      return feedbackNotes.map((message, i) => ({
        id: `f-${i}`, received_on: ago(i * 9 * HOUR).slice(0, 10), message,
        app_info: {app: pick(r, ['desktop', 'ios', 'android', 'web']), version: '0.11.2', os: pick(r, ['Windows', 'macOS', 'iOS']), osVersion: '15.1'},
        status: ['new', 'new', 'triaged', 'new', 'replied', 'closed', 'new', 'triaged'][i],
        assignee_id: i % 3 === 2 ? 'user-davide' : null, internal_notes: i === 2 ? 'Checked the mail log. It was queued for 20 minutes.' : null,
        contact_email: i === 1 ? 'reader@example.com' : null,
        screenshots: i === 0 ? [{position: 0, type: 'image/png'}, {position: 1, type: 'image/png'}] : [],
        replies: i === 4 ? [{id: 'fr-0', sent_to: 'rider@example.com', sent_by: 'davide@nekkolabs.com', subject: 'Re: your feedback', sent_at: ago(5 * HOUR)}] : [],
      }));
    })();
    const feedbackRow = f => ({id: f.id, received_on: f.received_on, app: f.app_info?.app ?? null, app_version: f.app_info?.version ?? null, message_preview: f.message.slice(0, 60), status: f.status, assignee_id: f.assignee_id, has_screenshots: f.screenshots.length > 0});
    const contacts = [['Ines Costa', 'creator', 'active', 'Send the fleet demo build'], ['The Local Stack (newsletter)', 'press', 'active', 'Reply about the launch date'], ['Opkalla', 'partner', 'active', 'Pilot review on the 15th'], ['Kei Mori', 'creator', 'paused', 'Back in January']]
      .map(([name, type, status, next_step], i) => ({id: `oc-${i}`, name, email: emailOf(name.replace(/\(.*\)/, ''), 'example.com'), type, status, last_contact_at: ago((2 + i * 5) * DAY), next_step, notes: '', created_at: ago((40 - i) * DAY)}));
    const contactRow = ({notes, ...c}) => c;
    const letters = [
      {id: 'n-1', subject: 'Fleet management is here', status: 'draft', body_md: '## Fleet management\n\nThousands of machines, one place to decide how much each may be used.\n\n- Budgets that say what they stop\n- Machines that step aside for people', scheduled_at: null, total_count: null, sent_count: 0, failed_count: 0, created_by: 'philip@nekkolabs.com', created_at: ago(1 * DAY), started_at: null, finished_at: null},
      {id: 'n-0', subject: 'Nekko Agent 0.11: one router for local and cloud', status: 'sent', body_md: 'Release notes.', scheduled_at: null, total_count: 1832, sent_count: 1829, failed_count: 3, created_by: 'philip@nekkolabs.com', created_at: ago(12 * DAY), started_at: ago(12 * DAY), finished_at: ago(12 * DAY - 8 * MIN)},
    ];
    const letterRow = ({body_md, scheduled_at, started_at, ...n}) => n;
    const audit = [['view_user', 'user'], ['set_feedback_status', 'feedback'], ['export_signups', null], ['send_invite', null], ['setting_change', null], ['view_org', 'org'], ['view_audit_log', null]]
      .map(([action, target_kind], i) => ({id: String(7 - i), actor_email: staff[i % 4].email, action, target_kind, target_id: target_kind ? `${target_kind}-${i}` : null, detail: action === 'export_signups' ? {rows: 212} : {}, created_at: ago((i * 47 + 5) * MIN)}));
    return {
      overview: {waitlistSignups: {today: 31, days7: 184, days30: 702}, accountsCreated: {today: 9, days7: 63, days30: 211}, feedbackOpen: 23, privacyCasesOpen: 2, trends: {waitlistSignups: {days7: 'up', days30: 'up'}, accountsCreated: {days7: 'up', days30: 'flat'}}},
      signups, users, feedback, contacts, letters, audit, feedbackRow, contactRow, letterRow, pageOf, prefix,
      prefs: {events: {waitlist_signup: true, account_created: true, feedback_received: true, privacy_case_filed: true, newsletter_finished: false, payment_failed: true, budget_capped: true, mention_spike: true, fleet_fault: false}, emailDigest: true},
      defaults: {events: {waitlist_signup: true, account_created: true, feedback_received: true, privacy_case_filed: true, newsletter_finished: true}, emailDigest: true},
      devices: [{id: 'push-0', label: 'fcm.googleapis.com', created_at: ago(9 * DAY)}],
      members: staff.map((s, i) => ({id: s.id, email: s.email, role: s.role, created_at: ago((30 - i) * DAY)})),
    };
  })();

  // --------------------------------------------------------------- router
  function httpError(status, code) { const e = new Error(code); e.status = status; e.code = code; return e; }
  const orgById = id => { const o = ORGS.find(x => x.id === id); if (!o) throw httpError(404, 'not-found'); return o; };
  const orgView = o => ({id: o.id, name: o.name, plan: o.plan, planLabel: PLAN_LABEL[o.plan], role: o.id === 'org-nekko' ? 'owner' : 'staff', memberCount: o.assigned, createdAt: o.since});

  const routes = [
    ['GET', /^\/v1\/auth\/me$/, () => ({account})],
    ['GET', /^\/v1\/staff\/overview$/, () => legacy.overview],
    ['GET', /^\/v1\/staff\/monitors$/, () => monitors()],
    ['GET', /^\/v1\/staff\/revenue$/, () => revenue()],
    ['GET', /^\/v1\/staff\/customers$/, () => customers()],
    ['GET', /^\/v1\/staff\/health$/, () => health()],
    ['GET', /^\/v1\/staff\/social\/mentions$/, (m, q) => {
      let rows = mentions.slice();
      const status = q.get('status') || 'new';
      if (status !== 'all') rows = rows.filter(x => x.status === status);
      if (q.get('source')) rows = rows.filter(x => x.source === q.get('source'));
      if (q.get('relevance')) rows = rows.filter(x => x.relevance === q.get('relevance'));
      const counts = {all: mentions.length}; for (const x of mentions) counts[x.status] = (counts[x.status] || 0) + 1;
      return {rows, counts, nextCursor: null};
    }],
    ['PATCH', /^\/v1\/staff\/social\/mentions\/([^/]+)$/, (m, q, body) => { const x = mentions.find(y => y.id === m[1]); if (!x) throw httpError(404, 'not-found'); Object.assign(x, body); return x; }],
    ['POST', /^\/v1\/staff\/social\/mentions\/([^/]+)\/feedback$/, m => { const x = mentions.find(y => y.id === m[1]); x.status = 'saved'; return {feedbackId: 'f-new'}; }],
    ['GET', /^\/v1\/staff\/social\/summary$/, () => socialSummary()],
    ['GET', /^\/v1\/staff\/social\/sources$/, () => ({sources: SOURCES.map(s => ({...s, lastRunAt: s.state === 'on' ? ago(4 * MIN) : null}))})],
    ['GET', /^\/v1\/staff\/social\/keywords$/, () => ({keywords})],
    ['POST', /^\/v1\/staff\/social\/keywords$/, (m, q, body) => { const k = {id: `k${keywords.length + 1}`, requires: [], excludes: [], matches7d: 0, kind: 'topic', ...body}; keywords.push(k); return k; }],
    ['DELETE', /^\/v1\/staff\/social\/keywords\/([^/]+)$/, m => { const i = keywords.findIndex(k => k.id === m[1]); if (i >= 0) keywords.splice(i, 1); return null; }],
    ['GET', /^\/v1\/staff\/social\/posts$/, () => ({posts})],
    ['GET', /^\/v1\/staff\/features$/, () => ({features: {billing: 'team', 'cloud-relay': 'team', 'ci-fleet': 'off', 'admin-portal': 'team', 'fleet-management': 'team'}, available: ['billing', 'cloud-relay', 'ci-fleet', 'admin-portal', 'fleet-management']})],
    ['PUT', /^\/v1\/staff\/features\/([^/]+)$/, (m, q, body) => ({key: m[1], state: body.state})],
    ['GET', /^\/v1\/staff\/me$/, () => ({id: account.id, email: account.email, role: account.role})],

    ['GET', /^\/v1\/staff\/signups$/, (m, q) => {
      let rows = legacy.signups.filter(x => x.list === (q.get('list') || 'beta'));
      const total = rows.length;
      if (q.get('status')) rows = rows.filter(x => x.status === q.get('status'));
      if (q.get('marketing') === 'true') rows = rows.filter(x => x.marketing_opt_in);
      if (q.get('earlyAccess') === 'true') rows = rows.filter(x => x.early_access);
      if (q.get('q')) rows = rows.filter(x => legacy.prefix(x.email, q.get('q')));
      return {...legacy.pageOf(rows, q), total};
    }],
    ['POST', /^\/v1\/staff\/signups\/invite$/, (m, q, body) => {
      if (!Array.isArray(body.ids) || !body.ids.length) throw httpError(400, 'no-ids');
      let invited = 0;
      for (const id of body.ids) { const x = legacy.signups.find(s => s.id === id); if (x && x.status === 'confirmed') { x.status = 'invited'; x.invited_at = iso(NOW); invited++; } }
      return {invited, skipped: body.ids.length - invited, errors: []};
    }],

    ['GET', /^\/v1\/staff\/users$/, (m, q) => {
      let rows = legacy.users;
      if (q.get('plan')) rows = rows.filter(x => x.plan === q.get('plan'));
      if (q.get('q')) rows = rows.filter(x => legacy.prefix(x.email, q.get('q')));
      return {...legacy.pageOf(rows, q), total: legacy.users.length};
    }],
    ['GET', /^\/v1\/staff\/users\/([^/]+)$/, m => {
      const u = legacy.users.find(x => x.id === m[1]); if (!u) throw httpError(404, 'not-found');
      const invited = legacy.signups.some(s => s.email === u.email && s.status === 'invited');
      return {...u, has_pending_invite: invited || u.id === 'usr-01', audit: [{action: 'view_user', actor: account.email, at: ago(2 * HOUR)}]};
    }],
    ['POST', /^\/v1\/staff\/users\/([^/]+)\/resend-invite$/, m => {
      if (!legacy.users.some(x => x.id === m[1])) throw httpError(404, 'not-found');
      return {sent: true};
    }],

    ['GET', /^\/v1\/staff\/feedback$/, (m, q) => {
      let rows = legacy.feedback;
      if (q.get('status')) rows = rows.filter(x => x.status === q.get('status'));
      if (q.get('assignee') === 'me') rows = rows.filter(x => x.assignee_id === account.id);
      else if (q.get('assignee') === 'unassigned') rows = rows.filter(x => !x.assignee_id);
      else if (q.get('assignee')) rows = rows.filter(x => x.assignee_id === q.get('assignee'));
      const out = legacy.pageOf(rows, q, 'received_on');
      return {rows: out.rows.map(legacy.feedbackRow), nextCursor: out.nextCursor, total: legacy.feedback.length};
    }],
    ['GET', /^\/v1\/staff\/feedback\/([^/]+)\/screenshots\/(\d+)\/url$/, m => {
      const f = legacy.feedback.find(x => x.id === m[1]);
      if (!f?.screenshots.some(s => s.position === Number(m[2]))) throw httpError(404, 'not-found');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#e8e0e6"/><text x="160" y="105" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#52525e">Sample screenshot ${Number(m[2]) + 1}</text></svg>`;
      return {url: 'data:image/svg+xml,' + encodeURIComponent(svg), expiresAt: iso(NOW + 5 * MIN)};
    }],
    ['GET', /^\/v1\/staff\/feedback\/([^/]+)$/, m => { const f = legacy.feedback.find(x => x.id === m[1]); if (!f) throw httpError(404, 'not-found'); return f; }],
    ['PATCH', /^\/v1\/staff\/feedback\/([^/]+)$/, (m, q, body) => {
      const f = legacy.feedback.find(x => x.id === m[1]); if (!f) throw httpError(404, 'not-found');
      if (body.status !== undefined && !['new', 'triaged', 'replied', 'closed'].includes(body.status)) throw httpError(400, 'invalid-status');
      for (const k of ['status', 'assignee_id', 'internal_notes', 'contact_email']) if (body[k] !== undefined) f[k] = body[k];
      return {};
    }],
    ['POST', /^\/v1\/staff\/feedback\/([^/]+)\/reply$/, (m, q, body) => {
      const f = legacy.feedback.find(x => x.id === m[1]); if (!f) throw httpError(404, 'not-found');
      if (!body.to || !String(body.to).includes('@')) throw httpError(400, 'invalid-email');
      if (!String(body.body || '').trim()) throw httpError(400, 'empty-body');
      f.replies.push({id: `fr-${f.replies.length + 1}`, sent_to: body.to, sent_by: account.email, subject: body.subject || 'Re: your feedback', sent_at: iso(NOW)});
      f.status = 'replied';
      return {sent: true};
    }],

    ['GET', /^\/v1\/staff\/outreach\/contacts$/, (m, q) => {
      let rows = legacy.contacts;
      if (q.get('type')) rows = rows.filter(x => x.type === q.get('type'));
      if (q.get('status')) rows = rows.filter(x => x.status === q.get('status'));
      if (q.get('q')) rows = rows.filter(x => x.name.toLowerCase().includes(q.get('q').toLowerCase()) || legacy.prefix(x.email, q.get('q')));
      const out = legacy.pageOf(rows, q);
      return {rows: out.rows.map(legacy.contactRow), nextCursor: out.nextCursor, total: legacy.contacts.length};
    }],
    ['POST', /^\/v1\/staff\/outreach\/contacts$/, (m, q, body) => {
      if (!String(body.name || '').trim()) throw httpError(400, 'name-required');
      if (!String(body.email || '').includes('@')) throw httpError(400, 'invalid-email');
      if (!['creator', 'press', 'partner', 'customer'].includes(body.type)) throw httpError(400, 'invalid-type');
      if (legacy.contacts.some(c => c.email.toLowerCase() === body.email.toLowerCase() && c.type === body.type)) throw httpError(409, 'duplicate');
      const c = {id: `oc-${legacy.contacts.length}`, name: body.name.trim(), email: body.email, type: body.type, status: ['active', 'paused', 'done'].includes(body.status) ? body.status : 'active', last_contact_at: body.last_contact_at || null, next_step: body.next_step || null, notes: body.notes || '', created_at: iso(NOW)};
      legacy.contacts.push(c);
      return legacy.contactRow(c);
    }],
    ['POST', /^\/v1\/staff\/outreach\/contacts\/import$/, (m, q, body) => {
      const lines = String(body.file || '').split(/\r?\n/).filter(l => l.trim());
      if (!lines.length) throw httpError(400, String(body.file || '') ? 'empty-file' : 'file-required');
      const head = lines[0].split(',').map(h => h.trim().toLowerCase());
      let imported = 0; const errors = [];
      lines.slice(1).forEach((line, i) => {
        const cells = line.split(','), get = k => (cells[head.indexOf(k)] || '').trim();
        if (!get('email').includes('@')) { errors.push({row: i + 2, reason: 'invalid email'}); return; }
        legacy.contacts.push({id: `oc-${legacy.contacts.length}`, name: get('name') || get('email'), email: get('email'), type: get('type') || 'partner', status: get('status') || 'active', last_contact_at: null, next_step: null, notes: '', created_at: iso(NOW)});
        imported++;
      });
      return {imported, skipped: 0, errors};
    }],
    ['PATCH', /^\/v1\/staff\/outreach\/contacts\/([^/]+)$/, (m, q, body) => {
      const c = legacy.contacts.find(x => x.id === m[1]); if (!c) throw httpError(404, 'not-found');
      for (const k of ['name', 'email', 'type', 'status', 'notes', 'last_contact_at', 'next_step']) if (body[k] !== undefined) c[k] = body[k];
      return legacy.contactRow(c);
    }],
    ['DELETE', /^\/v1\/staff\/outreach\/contacts\/([^/]+)$/, m => {
      const i = legacy.contacts.findIndex(x => x.id === m[1]); if (i < 0) throw httpError(404, 'not-found');
      legacy.contacts.splice(i, 1); return null;
    }],

    ['GET', /^\/v1\/staff\/newsletters$/, (m, q) => {
      let rows = legacy.letters;
      if (q.get('status')) rows = rows.filter(x => x.status === q.get('status'));
      const out = legacy.pageOf(rows, q);
      return {rows: out.rows.map(legacy.letterRow), nextCursor: out.nextCursor};
    }],
    ['POST', /^\/v1\/staff\/newsletters$/, (m, q, body) => {
      if (!String(body.subject || '').trim()) throw httpError(400, 'subject-required');
      if (!String(body.body_md || '').trim()) throw httpError(400, 'body-required');
      const n = {id: `n-${legacy.letters.length + 1}`, subject: body.subject.trim(), status: 'draft', body_md: body.body_md, scheduled_at: null, total_count: null, sent_count: 0, failed_count: 0, created_by: account.email, created_at: iso(NOW), started_at: null, finished_at: null};
      legacy.letters.push(n);
      return {id: n.id, status: n.status, subject: n.subject, body_md: n.body_md, created_at: n.created_at};
    }],
    ['GET', /^\/v1\/staff\/newsletters\/audience-count$/, () => ({count: 1840})],
    ['GET', /^\/v1\/staff\/newsletters\/([^/]+)$/, m => { const n = legacy.letters.find(x => x.id === m[1]); if (!n) throw httpError(404, 'not-found'); return n; }],
    ['PATCH', /^\/v1\/staff\/newsletters\/([^/]+)$/, (m, q, body) => {
      const n = legacy.letters.find(x => x.id === m[1]); if (!n) throw httpError(404, 'not-found');
      if (n.status !== 'draft') throw httpError(409, 'not-draft');
      if (body.subject !== undefined) n.subject = String(body.subject).trim();
      if (body.body_md !== undefined) n.body_md = String(body.body_md);
      return n;
    }],
    ['POST', /^\/v1\/staff\/newsletters\/([^/]+)\/test-send$/, m => {
      const n = legacy.letters.find(x => x.id === m[1]); if (!n) throw httpError(404, 'not-found');
      if (n.status !== 'draft') throw httpError(409, 'not-draft');
      return {sent: true, to: account.email};
    }],
    ['POST', /^\/v1\/staff\/newsletters\/([^/]+)\/send$/, m => {
      const n = legacy.letters.find(x => x.id === m[1]); if (!n) throw httpError(404, 'not-found');
      if (account.role !== 'admin') throw httpError(403, 'admin-required');
      if (n.status !== 'draft') throw httpError(409, 'not-draft');
      n.status = 'sending'; n.total_count = 1840; n.started_at = iso(NOW);
      return {id: n.id, status: n.status, total_count: n.total_count};
    }],

    ['GET', /^\/v1\/staff\/notifications\/prefs$/, () => legacy.prefs],
    ['PUT', /^\/v1\/staff\/notifications\/prefs$/, (m, q, body) => {
      if (body.events && typeof body.events === 'object') legacy.prefs.events = body.events;
      legacy.prefs.emailDigest = body.emailDigest !== undefined ? !!body.emailDigest : true;
      return legacy.prefs;
    }],
    ['GET', /^\/v1\/staff\/notifications\/defaults$/, () => legacy.defaults],
    ['PUT', /^\/v1\/staff\/notifications\/defaults$/, (m, q, body) => {
      if (body.events && typeof body.events === 'object') legacy.defaults.events = body.events;
      legacy.defaults.emailDigest = body.emailDigest !== undefined ? !!body.emailDigest : true;
      return legacy.defaults;
    }],
    ['GET', /^\/v1\/staff\/push\/vapid-public-key$/, () => { throw httpError(503, 'not-configured'); }],
    ['GET', /^\/v1\/staff\/push\/subscriptions$/, () => ({subscriptions: legacy.devices})],
    ['DELETE', /^\/v1\/staff\/push\/subscriptions\/([^/]+)$/, m => {
      const i = legacy.devices.findIndex(x => x.id === m[1]); if (i < 0) throw httpError(404, 'not-found');
      legacy.devices.splice(i, 1); return null;
    }],

    ['GET', /^\/v1\/staff\/members$/, () => ({members: legacy.members})],
    ['PATCH', /^\/v1\/staff\/members\/([^/]+)$/, (m, q, body) => {
      const x = legacy.members.find(y => y.id === m[1]); if (!x) throw httpError(404, 'not-found');
      if (!['staff', 'admin'].includes(body.role)) throw httpError(400, 'invalid-role');
      if (x.id === account.id && body.role !== 'admin') throw httpError(409, 'cannot-demote-self');
      x.role = body.role; return {id: x.id, role: x.role};
    }],
    ['GET', /^\/v1\/staff\/audit$/, (m, q) => {
      let rows = legacy.audit;
      if (q.get('action')) rows = rows.filter(x => x.action === q.get('action'));
      if (q.get('targetKind')) rows = rows.filter(x => x.target_kind === q.get('targetKind'));
      const limit = Math.max(1, Math.min(100, Number(q.get('limit')) || 50));
      if (q.get('cursor')) rows = rows.filter(x => Number(x.id) < Number(q.get('cursor')));
      const page = rows.slice(0, limit);
      return {rows: page, nextCursor: rows.length > limit ? page[page.length - 1].id : null};
    }],

    ['GET', /^\/v1\/orgs$/, () => ({orgs: ORGS.map(orgView), invites: []})],
    ['POST', /^\/v1\/orgs$/, (m, q, body) => { const o = {id: `org-${hash(String(body.name)) % 99999}`, name: String(body.name), plan: 'teams', seats: 5, assigned: 1, domain: 'example.com', fleet: 'none', since: iso(NOW).slice(0, 10), payment: 'card'}; ORGS.push(o); return {...orgView(o), role: 'owner'}; }],
    ['POST', /^\/v1\/staff\/orgs$/, (m, q, body) => { const o = {id: `org-${hash(String(body.name)) % 99999}`, name: String(body.name), plan: body.plan || 'teams', seats: body.seats || 5, assigned: 1, domain: String(body.ownerEmail || 'owner@example.com').split('@')[1], fleet: 'none', since: iso(NOW).slice(0, 10), payment: body.method === 'invoice' ? 'invoice' : 'card'}; ORGS.push(o); return {org: orgView(o)}; }],
    ['PUT', /^\/v1\/staff\/orgs\/([^/]+)\/plan$/, (m, q, body) => { const st = buildOrg(orgById(m[1])); if (body.seats) { st.billing.seats.purchased = body.seats; st.people.seats.purchased = body.seats; } if (body.seatPriceCents != null) { st.billing.seats.price = body.seatPriceCents; st.people.seats.price = body.seatPriceCents; } return {ok: true}; }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/console$/, m => {
      const o = orgById(m[1]), st = buildOrg(o), fs = fleetSummary(o), b = st.budgets;
      const alerts = [
        b.org.forecast > b.org.limit ? {tone: 'warn', title: 'On course to reach the spending limit before the month ends', detail: `Forecast ${money(b.org.forecast)} against a limit of ${money(b.org.limit)}.`, to: 'budgets'} : null,
        st.billing.status === 'past_due' ? {tone: 'bad', title: 'The last payment did not go through', detail: 'Update the card to keep cloud models on.', to: 'billing'} : null,
        st.people.requests.length ? {tone: 'info', title: `${st.people.requests.length} person is waiting for a seat`, detail: st.people.requests[0].name, to: 'people'} : null,
        b.requests.length ? {tone: 'info', title: `${b.requests[0].name} asked for a higher limit`, detail: b.requests[0].reason, to: 'budgets'} : null,
        st.people.unused.count ? {tone: 'info', title: `${st.people.unused.count} seats have not been used in 30 days`, detail: `Reclaiming them saves ${money(st.people.unused.count * st.people.seats.price)} a month.`, to: 'people'} : null,
        ...fs.attention.map(a => ({tone: a.tone, title: a.title, detail: 'In the fleet.', to: 'fleet/machines', query: a.query})),
      ].filter(Boolean);
      return {org: orgView(o), viewer: {role: orgView(o).role, staff: true}, seats: st.people.seats, spend: {currency: 'USD', spent: b.org.spent, limit: b.org.limit, forecast: b.org.forecast, mode: b.org.mode, daysLeft: b.period.daysLeft}, billing: {status: st.billing.status, planLabel: st.billing.planLabel, next: st.billing.next.date, method: st.billing.method.kind}, fleet: {counts: fs.counts, capacity: fs.capacity, tasks: fs.tasks, localShare: fs.routing.localShare, telemetry: fs.telemetry}, alerts, activity: st.activity};
    }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/people$/, m => { const st = buildOrg(orgById(m[1])); return {...st.people, teams: st.teams}; }],
    ['PATCH', /^\/v1\/orgs\/([^/]+)\/people\/([^/]+)$/, (m, q, body) => { const st = buildOrg(orgById(m[1])); const p = st.people.members.find(x => x.userId === m[2]); if (!p) throw httpError(404, 'not-found'); if (body.role === 'member' && p.role === 'owner' && st.people.members.filter(x => x.role === 'owner').length === 1) throw httpError(409, 'last-owner'); Object.assign(p, body); return p; }],
    ['DELETE', /^\/v1\/orgs\/([^/]+)\/members\/([^/]+)$/, m => { const st = buildOrg(orgById(m[1])); const i = st.people.members.findIndex(x => x.userId === m[2]); if (i >= 0) { st.people.members.splice(i, 1); st.people.seats.assigned--; } return {rotateKey: true}; }],
    ['POST', /^\/v1\/orgs\/([^/]+)\/invites$/, (m, q, body) => { const st = buildOrg(orgById(m[1])); const inv = {id: `inv-${Date.now()}`, email: body.email, role: body.role || 'member', seat: body.seat || 'full', createdAt: iso(NOW), expiresAt: iso(NOW + 14 * DAY), invitedBy: account.name}; st.people.invites.unshift(inv); st.people.seats.pending++; return inv; }],
    ['DELETE', /^\/v1\/orgs\/([^/]+)\/invites\/([^/]+)$/, m => { const st = buildOrg(orgById(m[1])); st.people.invites = st.people.invites.filter(x => x.id !== m[2]); return null; }],
    ['POST', /^\/v1\/orgs\/([^/]+)\/seat-requests\/([^/]+)$/, (m, q, body) => { const st = buildOrg(orgById(m[1])); st.people.requests = st.people.requests.filter(x => x.id !== m[2]); if (body.decision === 'approve') st.people.seats.assigned++; return {ok: true}; }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/billing$/, m => buildOrg(orgById(m[1])).billing],
    ['PUT', /^\/v1\/orgs\/([^/]+)\/billing\/details$/, (m, q, body) => Object.assign(buildOrg(orgById(m[1])).billing.details, body)],
    ['POST', /^\/v1\/orgs\/([^/]+)\/billing\/seats$/, (m, q, body) => {
      const st = buildOrg(orgById(m[1])), b = st.billing, delta = body.seats - b.seats.purchased;
      if (body.seats < Math.max(b.seats.minimum, b.seats.assigned)) throw httpError(409, 'seats-in-use');
      const daysLeft = st.budgets.period.daysLeft, proration = Math.round(delta > 0 ? (delta * b.seats.price * daysLeft) / 31 : 0);
      const preview = {seats: body.seats, delta, dueNow: proration, nextInvoice: body.seats * b.seats.price, note: delta > 0 ? `${delta} seats for the ${daysLeft} days left this month.` : 'Fewer seats take effect on the next invoice. Nothing is refunded for this month.'};
      if (!body.confirm) return {preview};
      b.seats.purchased = body.seats; st.people.seats.purchased = body.seats; return {preview, applied: true};
    }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/budgets$/, m => { const st = buildOrg(orgById(m[1])); return {...st.budgets, teamsList: st.teams}; }],
    ['PUT', /^\/v1\/orgs\/([^/]+)\/budgets$/, (m, q, body) => {
      const b = buildOrg(orgById(m[1])).budgets;
      if (body.org) { if (body.org.limit != null && body.org.limit !== b.org.limit) b.history.unshift({at: iso(NOW), actor: account.name, change: 'Organization limit', from: money(b.org.limit), to: money(body.org.limit)}); Object.assign(b.org, body.org); }
      for (const t of body.teams || []) Object.assign(b.teams.find(x => x.id === t.id) || {}, t);
      for (const p of body.members || []) Object.assign(b.members.find(x => x.userId === p.userId) || {}, p);
      if (body.notify) Object.assign(b.notify, body.notify);
      if (body.memberDefault) Object.assign(b.memberDefault, body.memberDefault);
      return b;
    }],
    ['POST', /^\/v1\/orgs\/([^/]+)\/budget-requests\/([^/]+)$/, (m, q, body) => { const b = buildOrg(orgById(m[1])).budgets; const req = b.requests.find(x => x.id === m[2]); b.requests = b.requests.filter(x => x.id !== m[2]); if (req && body.decision === 'approve') { const mem = b.members.find(x => x.userId === req.userId); if (mem) { mem.limit += req.amount; mem.own = true; } b.history.unshift({at: iso(NOW), actor: account.name, change: `${req.name}: limit for this month`, from: money(mem ? mem.limit - req.amount : 0), to: money(mem ? mem.limit : req.amount)}); } return {ok: true}; }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/usage$/, m => { const o = orgById(m[1]), st = buildOrg(o), fs = fleetSummary(o); const local = st.usage.localTasks.reduce((a, b) => a + b, 0), cloud = st.usage.cloudTasks.reduce((a, b) => a + b, 0); return {...st.usage, localShare: local / (local + cloud), avoided: {amount: Math.round(local * 2), basis: fs.routing.avoided.basis}, byTeam: st.budgets.teams.map(t => ({name: t.name, cost: t.spent, members: t.members})), byMember: st.budgets.members.map(p => ({name: p.name, cost: p.spent}))}; }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/security$/, m => buildOrg(orgById(m[1])).security],
    ['GET', /^\/v1\/orgs\/([^/]+)\/activity$/, m => ({rows: buildOrg(orgById(m[1])).activity})],

    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/summary$/, m => fleetSummary(orgById(m[1]))],
    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/machines$/, (m, q) => {
      const f = buildFleet(orgById(m[1]));
      let rows = filterMachines(f, q.get('q'));
      const sort = q.get('sort') || 'name', dir = q.get('dir') === 'desc' ? -1 : 1;
      const val = x => ({name: x.name, fleet: x.fleet, person: x.person, lastSeen: Date.parse(x.lastSeenAt), tasks: x.tasks, vram: x.vramGb}[sort] ?? x.name);
      rows = rows.slice().sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * dir);
      const limit = Math.min(200, Number(q.get('limit')) || 50), offset = Number(q.get('cursor')) || 0;
      const facets = {state: {}, kind: {}, presence: {}}; for (const x of rows) { facets.state[x.state] = (facets.state[x.state] || 0) + 1; facets.kind[x.kind] = (facets.kind[x.kind] || 0) + 1; facets.presence[x.presence] = (facets.presence[x.presence] || 0) + 1; }
      return {rows: rows.slice(offset, offset + limit).map(machineView), total: rows.length, fleetTotal: f.machines.length, nextCursor: offset + limit < rows.length ? String(offset + limit) : null, facets, pools: f.pools.map(p => ({id: p.id, name: p.name})), policies: f.policies.map(p => ({id: p.id, name: p.name}))};
    }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/machines\/([^/]+)$/, m => machineDetail(orgById(m[1]), m[2])],
    ['POST', /^\/v1\/orgs\/([^/]+)\/fleet\/machines\/actions$/, (m, q, body) => {
      const f = buildFleet(orgById(m[1]));
      const targets = body.ids ? f.machines.filter(x => body.ids.includes(x.id)) : filterMachines(f, body.query);
      for (const x of targets) {
        if (body.action === 'drain') { x.state = x.state === 'offline' ? x.state : 'draining'; }
        else if (body.action === 'pause') { if (x.state !== 'offline') { x.state = 'paused'; x.fleet = 0; x.tasks = 0; if (x.presence === 'busy') x.presence = 'idle'; } }
        else if (body.action === 'resume') { if (['paused', 'draining'].includes(x.state)) x.state = 'online'; }
        else if (body.action === 'move') { x.poolId = body.poolId; x.policyId = f.pools.find(p => p.id === body.poolId)?.policyId ?? x.policyId; }
        else if (body.action === 'policy') x.policyId = body.policyId;
        else if (body.action === 'label') { if (!x.labels.includes(body.label)) x.labels.push(body.label); }
        else if (body.action === 'snooze') x.snoozedUntil = iso(NOW + (body.hours || 1) * HOUR);
      }
      if (body.action === 'remove') f.machines = f.machines.filter(x => !targets.includes(x));
      return {affected: targets.length, action: body.action};
    }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/policies$/, m => { const f = buildFleet(orgById(m[1])); return {policies: f.policies.map(p => ({...p, machines: f.machines.filter(x => x.policyId === p.id).length, pools: f.pools.filter(x => x.policyId === p.id).map(x => x.name)}))}; }],
    ['PUT', /^\/v1\/orgs\/([^/]+)\/fleet\/policies\/([^/]+)$/, (m, q, body) => { const f = buildFleet(orgById(m[1])); const p = f.policies.find(x => x.id === m[2]); if (!p) throw httpError(404, 'not-found'); Object.assign(p, body, {id: p.id}); return p; }],
    ['POST', /^\/v1\/orgs\/([^/]+)\/fleet\/policies$/, (m, q, body) => { const f = buildFleet(orgById(m[1])); const p = {...DEFAULT_POLICIES()[1], ...body, id: `pol-${f.policies.length + 1}`, builtIn: false}; f.policies.push(p); return p; }],
    ['POST', /^\/v1\/orgs\/([^/]+)\/fleet\/pools$/, (m, q, body) => { const f = buildFleet(orgById(m[1])); if (f.pools.some(p => p.name.toLowerCase() === String(body.name).toLowerCase())) throw httpError(409, 'name-taken'); const p = {id: `pool-${f.pools.length + 1}-${hash(String(body.name)) % 999}`, name: body.name, kind: body.kind, capacity: body.capacity, region: body.region || 'office', tz: Math.round((body.tzOffsetMin || 0) / 60), policyId: body.policyId || f.policies[0].id, count: 0}; f.pools.push(p); return {id: p.id, name: p.name, kind: p.kind, capacity: p.capacity}; }],
    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/routing$/, m => { const o = orgById(m[1]), f = buildFleet(o), fs = fleetSummary(o); return {...f.routing, stats: fs.routing, tasks: fs.tasks, pools: fs.pools.map(p => ({id: p.id, name: p.name, capacity: p.capacity, tasks: p.tasks}))}; }],
    ['PUT', /^\/v1\/orgs\/([^/]+)\/fleet\/routing$/, (m, q, body) => Object.assign(buildFleet(orgById(m[1])).routing, body)],
    ['GET', /^\/v1\/orgs\/([^/]+)\/fleet\/enroll-tokens$/, m => ({tokens: buildFleet(orgById(m[1])).tokens})],
    ['POST', /^\/v1\/orgs\/([^/]+)\/fleet\/enroll-tokens$/, (m, q, body) => { const f = buildFleet(orgById(m[1])); const t = {id: `tok-${f.tokens.length + 1}`, label: body.label || 'New token', poolId: body.poolId, createdAt: iso(NOW), expiresAt: iso(NOW + (body.days || 30) * DAY), uses: 0, maxUses: body.maxUses || 100, createdBy: account.name, secret: 'nkf_sample_' + hash(String(f.tokens.length)).toString(36) + 'x7q2'}; f.tokens.unshift(t); return t; }],
    ['DELETE', /^\/v1\/orgs\/([^/]+)\/fleet\/enroll-tokens\/([^/]+)$/, m => { const f = buildFleet(orgById(m[1])); f.tokens = f.tokens.filter(t => t.id !== m[2]); return null; }],
  ];

  async function api(path, method = 'GET', body) {
    if (latency) await new Promise(res => setTimeout(res, latency));
    const url = new URL(path, 'http://mock.local');
    for (const [verb, re, fn] of routes) {
      if (verb !== method) continue;
      const m = re.exec(url.pathname);
      if (m) return structuredClone(fn(m, url.searchParams, body ?? {}));
    }
    throw httpError(404, 'not-found');
  }

  // ------------------------------------------------------------------ sim
  /** Moves the sample fleet along: a few people sit down or leave, work shifts. */
  const sim = {
    tick(orgId = 'org-acme', share = 0.015) {
      const o = ORGS.find(x => x.id === orgId); if (!o) return;
      const f = buildFleet(o), r = Math.random;
      for (const m of f.machines) {
        if (r() > share || m.state === 'offline' || m.state === 'fault') continue;
        const pool = f.pools.find(p => p.id === m.poolId), policy = f.policies.find(p => p.id === m.policyId);
        if (pool.capacity === 'desktop') {
          if (m.presence === 'person' || m.presence === 'yielding') { m.presence = 'idle'; m.person = 0; }
          else if (isWorkHour(pool) || r() < 0.1) { m.presence = policy.whenActive.mode === 'yield' ? 'yielding' : 'person'; m.person = round(0.2 + r() * 0.5, 0.01); m.fleet = policy.whenActive.mode === 'yield' ? 0 : m.fleet; m.tasks = m.fleet ? 1 : 0; }
          else { m.presence = 'busy'; m.fleet = round(m.limit * (0.5 + r() * 0.5), 0.01); m.tasks = 1 + Math.round(r() * 2); }
        } else {
          m.presence = r() < 0.9 ? 'busy' : 'idle'; m.fleet = m.presence === 'busy' ? round(m.limit * (0.55 + r() * 0.45), 0.01) : 0; m.tasks = m.presence === 'busy' ? Math.max(1, Math.round(m.fleet * 3)) : 0;
        }
      }
      for (const m of f.machines) if (m.presence === 'yielding' && r() < 0.6) m.presence = 'person';
    },
    /** A person sits down at (or leaves) one machine. */
    setPerson(orgId, machineId, active) {
      const f = buildFleet(orgById(orgId)), m = f.machines.find(x => x.id === machineId); if (!m || m.state === 'offline') return;
      const policy = f.policies.find(p => p.id === m.policyId);
      if (active) { m.presence = policy.whenActive.mode === 'keep' ? 'person' : 'yielding'; m.person = 0.42; if (policy.whenActive.mode === 'yield') { m.fleet = 0; m.tasks = 0; } else if (policy.whenActive.mode === 'reduce') m.fleet = Math.min(m.fleet, policy.whenActive.reduceTo / 100); }
      else { m.presence = 'busy'; m.person = 0; m.fleet = round(m.limit * 0.8, 0.01); m.tasks = 2; }
    },
  };

  return {api, sim, now: NOW, account, orgs: ORGS.map(orgView)};
}
