/**
 * The admin portal design canvas: storyboards, a catalogue of screens and the
 * interactive demo, all drawn by the portal's own code on sample data.
 * scripts/build-admin-portal-design.mjs bundles this into one HTML file.
 */
import {mountPortal} from '../../apps/website/admin/portal/shell.js';
import {createMock} from '../../apps/website/admin/portal/mock.js';

const NOW = Date.parse('2026-12-08T00:30:00Z');
const wait = ms => new Promise(r => setTimeout(r, ms));
async function settled(root) { for (let i = 0; i < 80; i++) { await wait(40); if (!root.querySelector('.np-loading')) return; } }
const find = (root, sel, text) => [...root.querySelectorAll(sel)].find(n => n.textContent.trim().includes(text));
async function click(root, sel, text) { const n = text == null ? root.querySelector(sel) : find(root, sel, text); if (n) { n.click(); await wait(60); await settled(root); } return n; }
function type(node, value) { if (!node) return; node.value = value; node.dispatchEvent(new Event('input', {bubbles: true})); node.dispatchEvent(new Event('change', {bubbles: true})); }
/** Scrolls a frame's view so a node sits `gap` below its top. Frames are drawn scaled, so screen distances are divided back. */
function scrollToNode(root, node, gap = 16) {
  const view = root.querySelector('.np-view');
  if (!view || !node) return;
  const scale = view.getBoundingClientRect().height / view.offsetHeight || 1;
  view.style.scrollBehavior = 'auto';
  view.scrollTop = (node.getBoundingClientRect().top - view.getBoundingClientRect().top) / scale + view.scrollTop - gap;
}
function scrollToText(root, text) { scrollToNode(root, find(root, '.np-group-label, .np-sub', text)); }

const DESK = {w: 1280, h: 800, scale: 0.5};
const WIDE = {w: 1440, h: 900, scale: 0.5};
const PHONE = {w: 390, h: 800, scale: 0.6};

async function busyWorkstation(mock, wantPerson) {
  const d = await mock.api(`/v1/orgs/org-acme/fleet/machines?q=${encodeURIComponent('pool:ws-berlin is:busy')}&limit=5`);
  const id = d.rows[2].id;
  if (wantPerson) mock.sim.setPerson('org-acme', id, true);
  return id;
}

const STORYBOARDS = [
  {
    id: 'morning', title: '1. Monday morning', persona: 'Nekko Labs staff',
    intro: 'Philip opens the portal with coffee. The overview puts what needs a person first and the counts second, so the first minute goes to the failed payment and not to a wall of charts.',
    steps: [
      {cap: 'Sign in with a Nekko Labs email and an emailed code. Anyone else sees "Not available".', signin: true, ...DESK},
      {cap: 'Overview: six things need attention, sorted by how much they matter. Monitors sit below, grouped by what they are about.', route: 'ops/overview', ...DESK},
      {cap: 'The failed payment opens Revenue at the queue: who, how much, which try, when the next one is.', route: 'ops/revenue', run: r => scrollToText(r, 'Failed payments'), ...DESK},
      {cap: 'One more step lands in that customer\'s own billing page. The blue bar says he is looking in as staff, and that the visit is logged.', route: 'org/org-lantern/billing', ...DESK},
      {cap: 'Back on Customers, "Below cost" lists who costs more in models and machines than they pay.', route: 'ops/customers?show=cost', ...DESK},
    ],
  },
  {
    id: 'listening', title: '2. Listening', persona: 'Nekko Labs staff',
    intro: 'Mentions from developer sites and feedback from the apps are two inboxes with one habit: read, decide, move on. Nothing is posted from the portal; replies are written on the site itself.',
    steps: [
      {cap: 'Social: a notice says Hacker News is running at 2.3 times a normal day. New mentions are listed with how they read.', route: 'ops/social', ...DESK},
      {cap: 'A pricing question on Ask HN. The detail pane gives the thread, the reach and what it matched.', route: 'ops/social', run: async r => { await click(r, '.np-mention', 'Ask HN'); scrollToNode(r, r.querySelector('.np-split-view'), 8); }, ...DESK},
      {cap: 'Davide answers on Hacker News, then marks it replied. Undo sits in the toast for six seconds.', route: 'ops/social', run: async r => { await click(r, '.np-mention', 'Ask HN'); await click(r, '.np-btn', 'Mark replied'); scrollToNode(r, r.querySelector('.np-split-view'), 8); }, ...DESK},
      {cap: 'Sources and keywords: what is watched, where, and which sources need a key or come through a paid service.', route: 'ops/social?tab=sources', ...DESK},
      {cap: 'The feedback inbox from the apps keeps its triage: status, owner, reply by email.', route: 'ops/feedback', ...DESK},
    ],
  },
  {
    id: 'company', title: '3. A company moves in', persona: 'An organization owner (enterprise)',
    intro: 'Acme Robotics has 1,250 seats on a yearly contract paid by invoice. The same pages serve a five-person team paying by card: only the numbers and a few rows differ.',
    steps: [
      {cap: 'The switcher at the top of the menu moves between Nekko Labs (staff), any organization and the personal account.', route: 'org/org-acme/overview', run: r => click(r, '.np-scope'), ...DESK},
      {cap: 'The organization overview: what needs attention, spend against the limit, seats, and the fleet in five numbers.', route: 'org/org-acme/overview', ...DESK},
      {cap: 'Inviting people says what it costs before it is sent: free seats are used first, and each invitation holds one.', route: 'org/org-acme/people', run: async r => { await click(r, '.np-btn', 'Invite people'); type(r.querySelector('textarea'), 'mika@acme-robotics.example, ren@acme-robotics.example'); }, ...DESK},
      {cap: 'Seats nobody has used in 30 days are one filter away, each with "Take the seat back".', route: 'org/org-acme/people', run: async r => { await click(r, '.np-tab', 'Not used in 30 days'); scrollToText(r, 'People'); }, ...DESK},
      {cap: 'Changing seats shows the charge for the rest of the month before anything is confirmed.', route: 'org/org-kiln/billing', run: async r => { await click(r, '.np-btn', 'Change seats'); type(r.querySelector('.np-confirm input'), '18'); await wait(120); }, ...DESK},
    ],
  },
  {
    id: 'budgets', title: '4. A limit that says what it stops', persona: 'An organization admin or billing contact',
    intro: 'Surprise bills come from limits that only alert. Every limit here says whether it stops spending, what it counts, how fast it acts and what happens to the work, and the default at the limit is to keep going on the organization\'s own machines.',
    steps: [
      {cap: 'Spend, the limit, the alert marks and where the month is heading. Here the pace reaches the limit on the 29th.', route: 'org/org-acme/budgets', ...DESK},
      {cap: 'At the limit: switch to our own machines, ask an admin, or stop. "Alert only" is a separate, plainly named switch.', route: 'org/org-acme/budgets', run: r => scrollToNode(r, find(r, '.np-sub', 'When the limit is reached'), 120), ...DESK},
      {cap: 'Teams and people carry their own limits. A task counts toward all three; the first one reached acts.', route: 'org/org-acme/budgets', run: async r => { scrollToText(r, 'Teams'); await click(r, '.np-budget .np-btn'); }, ...DESK},
      {cap: 'A person who reaches their limit can ask for more. Approving it is one press, and it is logged with the old and new value.', route: 'org/org-acme/budgets', run: r => click(r, '.np-btn', 'Approve'), ...DESK},
      {cap: 'On a phone the same page stacks: the billing contact can approve from an email link.', route: 'org/org-acme/budgets', ...PHONE},
    ],
  },
  {
    id: 'fleet', title: '5. A fleet of 4,200', persona: 'An IT or platform admin',
    intro: 'Cloud VMs, spot VMs, GPU servers, workstations and laptops in one fleet. The overview is a picture first: one square per machine, grouped by pool, coloured by what it is doing. Offline is drawn differently from free, so a quiet fleet is never confused with a silent one.',
    steps: [
      {cap: 'Fleet overview: health in six numbers, capacity in one bar, then every machine. Tokyo is at work; Berlin is asleep and working for the fleet.', route: 'org/org-acme/fleet', ...WIDE},
      {cap: 'Adding machines: a token and one line to run or bake into an image. It says what a machine reports and what it never sends.', route: 'org/org-acme/fleet', run: async r => { await click(r, '.np-btn', 'Add machines'); await wait(200); type(find(r, '.np-field', 'Name')?.querySelector('input'), 'Berlin office image'); await click(r, '.np-btn', 'Make a token'); await wait(200); }, ...DESK},
      {cap: 'Machines: a filter in plain words narrows 4,200 to the Tokyo workstations in use right now. The filter lives in the address.', route: 'org/org-acme/fleet/machines?q=' + encodeURIComponent('pool:tokyo is:person'), ...WIDE},
      {cap: 'Select a page, or everything that matches, and act on it. Draining says what will happen before it does.', route: 'org/org-acme/fleet/machines?q=' + encodeURIComponent('pool:berlin agent:old'), run: async r => { await click(r, 'thead .np-check'); await click(r, '.np-bulk .np-btn', 'Drain'); }, ...WIDE},
      {cap: 'One machine: who uses it now, the last 24 hours, every setting that applies and where each comes from.', route: async m => `org/org-acme/fleet/machines/${await busyWorkstation(m, false)}`, ...DESK},
    ],
  },
  {
    id: 'aside', title: '6. Someone sits down', persona: 'An admin, and the person at the machine',
    intro: 'A workstation is not fully the fleet\'s. The policy says how much it may use while nobody is there, and how it leaves when someone is: stop at the first key press, free the graphics memory within seconds, move the work if they stay. It leaves fast and returns slowly.',
    steps: [
      {cap: 'Allocation for shared workstations: 40% in work hours, 90% outside them, drawn across the day.', route: 'org/org-acme/fleet/policies?id=pol-shared', ...DESK},
      {cap: 'The ladder for stepping aside, and what counts as "active". Every number is the organization\'s to set.', route: 'org/org-acme/fleet/policies?id=pol-shared', run: r => scrollToText(r, 'When its person is using the machine'), ...DESK},
      {cap: '"Play it" runs one machine through the policy as written: touch, pause, memory freed, work moved, return.', route: 'org/org-acme/fleet/policies?id=pol-shared', run: async r => { scrollToNode(r, r.querySelector('.np-sim'), 300); await click(r, '.np-btn', 'Play it'); await wait(3600); }, ...DESK},
      {cap: 'Before: a Berlin workstation at night, the fleet using most of its off-hours share.', route: async m => `org/org-acme/fleet/machines/${await busyWorkstation(m, false)}`, ...DESK},
      {cap: 'After: its person sits down. The fleet is at zero, and the machine says so.', route: async m => `org/org-acme/fleet/machines/${await busyWorkstation(m, true)}`, ...DESK},
      {cap: 'What the person may do is part of the policy: snooze for a capped time, and whether they can leave the fleet.', route: 'org/org-acme/fleet/policies?id=pol-shared', run: r => scrollToText(r, 'What the person at the machine may do'), ...DESK},
      {cap: 'Routing shows where the moved work went, and why any task left for a cloud model.', route: 'org/org-acme/fleet/routing', ...DESK},
    ],
  },
  {
    id: 'small', title: '7. Small teams and one person', persona: 'A team owner, an individual',
    intro: 'Nothing above needs an enterprise. A studio of fourteen has the same pages with smaller numbers, an empty fleet says how to start, and a person without an organization has one page.',
    steps: [
      {cap: 'A fourteen-seat studio on the Teams plan, paying by card.', route: 'org/org-kiln/overview', ...DESK},
      {cap: 'A team with no machines yet: the page says there is nothing to report on, which is different from "all healthy".', route: 'org/org-fjord/fleet', ...DESK},
      {cap: 'Its fleet when it has one: 50 machines read as easily as 4,200.', route: 'org/org-kiln/fleet', ...DESK},
      {cap: 'A personal account: the plan, and a pointer to organizations.', route: 'me', ...DESK},
      {cap: 'The staff overview on a phone, for the first look of the day.', route: 'ops/overview', ...PHONE},
      {cap: 'The fleet on a phone.', route: 'org/org-acme/fleet', ...PHONE},
    ],
  },
];

const SCREENS = [
  ['Staff', [
    ['Overview', 'ops/overview'], ['Customers', 'ops/customers'], ['Revenue', 'ops/revenue'], ['Social: mentions', 'ops/social'], ['Social: our posts', 'ops/social?tab=posts'],
    ['Social: sources and keywords', 'ops/social?tab=sources'], ['Service health', 'ops/health'], ['Feature switches', 'ops/switches'],
    ['Waitlist', 'ops/signups'], ['Users', 'ops/users'], ['Feedback', 'ops/feedback'], ['Outreach', 'ops/outreach'], ['Newsletters', 'ops/newsletters'], ['Notifications', 'ops/notifications'], ['Audit log', 'ops/audit'], ['Staff', 'ops/staff'],
  ]],
  ['Organization', [
    ['Overview', 'org/org-acme/overview'], ['People and seats', 'org/org-acme/people'], ['Billing, invoice', 'org/org-acme/billing'], ['Billing, card', 'org/org-kiln/billing'], ['Billing, payment failed', 'org/org-lantern/billing'],
    ['Budgets and limits', 'org/org-acme/budgets'], ['Usage', 'org/org-acme/usage'], ['Security and sign-in', 'org/org-acme/security'], ['Security, Teams plan', 'org/org-kiln/security'],
  ]],
  ['Fleet', [
    ['Fleet', 'org/org-acme/fleet', WIDE], ['Machines', 'org/org-acme/fleet/machines', WIDE], ['Allocation: shared workstations', 'org/org-acme/fleet/policies?id=pol-shared'], ['Allocation: laptops', 'org/org-acme/fleet/policies?id=pol-laptops'],
    ['Allocation: always-on servers', 'org/org-acme/fleet/policies?id=pol-servers'], ['Routing', 'org/org-acme/fleet/routing'], ['Fleet, empty', 'org/org-fjord/fleet'],
  ]],
  ['Dusk', [
    ['Overview', 'ops/overview', {...DESK, theme: 'dusk'}], ['Fleet', 'org/org-acme/fleet', {...WIDE, theme: 'dusk'}], ['Budgets and limits', 'org/org-acme/budgets', {...DESK, theme: 'dusk'}],
    ['Allocation', 'org/org-acme/fleet/policies?id=pol-shared', {...DESK, theme: 'dusk'}], ['Machines', 'org/org-acme/fleet/machines?q=' + encodeURIComponent('is:person'), {...WIDE, theme: 'dusk'}], ['Revenue', 'ops/revenue', {...DESK, theme: 'dusk'}],
  ]],
  ['Narrow (390)', [
    ['Overview', 'ops/overview', PHONE], ['Customers', 'ops/customers', PHONE], ['Menu open', 'ops/overview', {...PHONE, run: r => r.classList.add('is-nav-open')}], ['Organization overview', 'org/org-acme/overview', PHONE],
    ['People and seats', 'org/org-acme/people', PHONE], ['Machines', 'org/org-acme/fleet/machines', PHONE], ['One machine', async m => `org/org-acme/fleet/machines/${await busyWorkstation(m, true)}`, PHONE], ['Allocation', 'org/org-acme/fleet/policies?id=pol-shared', {...PHONE, theme: 'dusk'}],
  ]],
];

// ---------------------------------------------------------------------------
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k === 'html') n.innerHTML = v; else n.setAttribute(k, v); }
  for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(kid));
  return n;
}

const SIGNIN = `<div class="np-signin" style="margin-top:150px"><a class="np-signin-brand"><span class="np-scope-mark is-staff">N</span> Nekko Agent admin</a>
<h1>Sign in to the admin portal</h1><p>For Nekko Labs staff. Use your Nekko Labs email address.</p>
<form onsubmit="return false"><label>Email address<input type="email" value="philip@nekkolabs.com" readonly></label><button type="submit">Send code</button></form></div>`;

/** A labelled frame that mounts the live portal when it scrolls into view. */
function frame(label, def, n) {
  const {w, h, scale} = def;
  const stage = el('div', {class: 'dc-stage' + (def.theme === 'dusk' ? ' ds-dusk' : def.theme === 'light' ? ' ds-light' : ''), style: `width:${w}px;height:${h}px;transform:scale(${scale})`});
  const box = el('div', {class: 'dc-frame', style: `width:${Math.round(w * scale)}px;height:${Math.round(h * scale)}px`}, stage);
  const fig = el('figure', {class: 'dc-fig', style: `width:${Math.round(w * scale)}px`},
    el('figcaption', null, n != null ? el('b', {text: String(n)}) : null, label), box);
  fig.__mount = async () => {
    if (fig.__done) return; fig.__done = true;
    if (def.signin) { stage.innerHTML = `<div class="np" style="min-height:0;height:100%;display:block">${SIGNIN}</div>`; return; }
    const mock = createMock({now: NOW});
    const route = typeof def.route === 'function' ? await def.route(mock) : def.route;
    const root = el('div');
    stage.append(root);
    const portal = mountPortal(root, {api: mock.api, account: mock.account, orgs: mock.orgs, route, framed: true, demo: true, demoBanner: false, still: true, now: NOW, sim: mock.sim});
    await portal.ready; await settled(root);
    try { await def.run?.(root, portal, mock); } catch (err) { console.warn('frame script failed:', label, err); }
  };
  return fig;
}

function build() {
  const app = document.getElementById('canvas');
  const sections = {story: el('div', {class: 'dc-section'}), screens: el('div', {class: 'dc-section', hidden: ''}), demo: el('div', {class: 'dc-demo', hidden: ''})};

  sections.story.append(document.getElementById('map').content.cloneNode(true));
  for (const sb of STORYBOARDS) {
    sections.story.append(el('h2', {class: 'dc-band', id: sb.id, text: sb.title}), el('p', {class: 'dc-band', html: `<span class="dc-who">${sb.persona}</span> ${sb.intro}`}));
    sections.story.append(el('div', {class: 'dc-strip'}, sb.steps.map((st, i) => frame(st.cap, st, i + 1))));
  }
  sections.story.append(document.getElementById('proposes').content.cloneNode(true));

  for (const [title, list] of SCREENS) {
    sections.screens.append(el('h2', {class: 'dc-band', text: title}));
    sections.screens.append(el('div', {class: 'dc-grid'}, list.map(([label, route, o]) => frame(label, {route, ...(o || DESK)}))));
  }

  app.append(sections.story, sections.screens, sections.demo);

  const io = new IntersectionObserver(entries => { for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); e.target.__mount(); } }, {rootMargin: '600px'});
  document.querySelectorAll('.dc-fig').forEach(f => io.observe(f));

  let demo = null;
  function show(tab) {
    for (const [k, node] of Object.entries(sections)) node.hidden = k !== tab;
    document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab ? 'true' : 'false'));
    document.body.classList.toggle('is-demo', tab === 'demo');
    document.documentElement.style.setProperty('--dc-top', document.getElementById('top').offsetHeight + 'px');
    if (tab === 'demo' && !demo) {
      const mock = createMock({now: Date.now(), latency: 120});
      const root = el('div');
      sections.demo.append(root);
      demo = mountPortal(root, {api: mock.api, account: mock.account, orgs: mock.orgs, route: 'ops/overview', framed: true, demo: true, sim: mock.sim});
    }
    if (tab !== 'demo') window.scrollTo(0, 0);
  }
  // The demo sits under the canvas header, whose height changes when its controls wrap.
  const fitDemo = () => document.documentElement.style.setProperty('--dc-top', document.getElementById('top').offsetHeight + 'px');
  window.addEventListener('resize', fitDemo);
  requestAnimationFrame(fitDemo);
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { show(b.dataset.tab); fitDemo(); }));
  document.querySelectorAll('[data-theme]').forEach(b => b.addEventListener('click', () => {
    document.documentElement.dataset.dsTheme = b.dataset.theme;
    document.querySelectorAll('[data-theme]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    // Canvases read their colours when painted; nudge them to paint again.
    window.dispatchEvent(new Event('resize'));
  }));
  const wanted = new URLSearchParams(location.search).get('tab') || location.hash.replace('#', '');
  show(['story', 'screens', 'demo'].includes(wanted) ? wanted : 'story');
  if (new URLSearchParams(location.search).get('theme') === 'dusk') document.querySelector('[data-theme="dusk"]').click();
  // For capture scripts: mount every frame now.
  window.__mountAll = async () => { for (const f of document.querySelectorAll('.dc-fig')) await f.__mount(); };
  window.__demo = () => demo;
}

build();
