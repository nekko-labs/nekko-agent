/**
 * Fleet: thousands of cloud VMs and physical machines in one place.
 * The overview answers "is it healthy and what is it doing", Machines finds and
 * acts on any subset, Allocation decides how much of a machine the fleet may use
 * and how it steps aside for the person at it, Routing shows local against cloud.
 */
import {
  h, s, clear, fmt, status, tag, button, tabs, chips, pageHead, group, groupActions, row, empty, notice, facts, figure,
  table, shareBar, splitBar, select, input, field, toggle, slider, confirmBox, menuItem, icon, lines,
} from './ui.js';

const base = ctx => `/v1/orgs/${ctx.org.id}/fleet`;
const home = ctx => `org/${ctx.org.id}/fleet`;
const can = (ctx, ...roles) => ctx.org.role === 'staff' || roles.includes(ctx.org.role);

const CELL = [
  {key: 'offline', label: 'Offline', tone: 'off', var: '--line'},
  {key: 'idle', label: 'Free', tone: 'idle', var: '--neutral'},
  {key: 'busy', label: 'Working for the fleet', tone: 'ok', var: '--success'},
  {key: 'person', label: 'A person is using it', tone: 'info', var: '--info'},
  {key: 'held', label: 'Paused or draining', tone: 'warn', var: '--warning'},
  {key: 'fault', label: 'Fault', tone: 'bad', var: '--danger'},
];
const STATE = {online: ['ok', 'Online'], offline: ['off', 'Offline'], draining: ['warn', 'Draining'], paused: ['warn', 'Paused'], fault: ['bad', 'Fault']};
const PRESENCE = {busy: ['ok', 'Working'], idle: ['idle', 'Free'], person: ['info', 'In use by its person'], yielding: ['info', 'Stepping aside'], offline: ['off', 'Offline']};
const CAPACITY = {'always-on': 'Always on', spot: 'Can be taken back', desktop: 'Someone sits at these'};
/** Fleet › Machines › name: every step but the last is a way back. */
function crumbs(ctx, ...steps) {
  const out = [h('button', {type: 'button', text: 'Fleet', onclick: () => ctx.go(home(ctx))})];
  for (const st of steps) out.push(h('span', {text: '›'}), Array.isArray(st) ? h('button', {type: 'button', text: st[0], onclick: () => ctx.go(st[1])}) : h('span', {text: st}));
  return out;
}
const machineStatus = m => (m.state !== 'online' ? status(...STATE[m.state]) : status(...PRESENCE[m.presence]));

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export async function overview(ctx, page) {
  let d = await ctx.api(`${base(ctx)}/summary`);
  let adding = false;
  let timer = null;
  const body = h('div', {class: 'np-stack', style: {gap: 'var(--q-section)'}});
  const stamp = h('span');

  function draw() {
    clear(body);
    const c = d.counts;
    if (d.telemetry === 'none') {
      body.append(notice('No machine has joined this fleet yet. This is not the same as a healthy, quiet fleet: there is nothing to report on.', 'info', can(ctx, 'owner', 'admin') ? button('Add machines', () => { adding = true; draw(); }, {primary: true}) : null));
      if (adding) body.append(enrollPanel(ctx, () => { adding = false; draw(); }));
      return;
    }
    if (adding) body.append(enrollPanel(ctx, () => { adding = false; draw(); }));
    if (d.attention.length) {
      body.append(group('Needs attention', h('div', {class: 'np-attn'}, d.attention.map(a => row({lead: status(a.tone), title: a.title, tone: a.tone, onClick: () => ctx.go(`${home(ctx)}/machines?q=${encodeURIComponent(a.query)}`)})))));
    }
    body.append(h('div', {class: 'np-figures'},
      figure({label: 'Online', value: fmt.num(c.online), sub: `of ${fmt.num(c.total)} machines`, onClick: () => ctx.go(`${home(ctx)}/machines?q=state:online`)}),
      figure({label: 'Working for the fleet', value: fmt.num(c.busy), onClick: () => ctx.go(`${home(ctx)}/machines?q=is:busy`)}),
      figure({label: 'In use by a person', value: fmt.num(c.person), sub: 'the fleet stepped aside', onClick: () => ctx.go(`${home(ctx)}/machines?q=is:person`)}),
      figure({label: 'Free', value: fmt.num(c.idle), onClick: () => ctx.go(`${home(ctx)}/machines?q=is:idle`)}),
      figure({label: 'Tasks running', value: fmt.num(d.tasks.running), sub: d.tasks.medianWaitSec != null ? `${fmt.num(d.tasks.queued)} waiting, ${fmt.dur(d.tasks.medianWaitSec)} typical wait` : `${fmt.num(d.tasks.queued)} waiting`}),
      figure({label: 'Failed in the last hour', value: fmt.num(d.tasks.failed1h), tone: d.tasks.failed1h > d.tasks.running * 0.02 ? 'warn' : 'ok'})));

    const cap = d.capacity;
    const free = Math.max(0, cap.allowedPct - cap.fleetPct), held = Math.max(0, 1 - cap.personPct - cap.fleetPct - free);
    const part = (label, v, tone) => h('span', {class: `np-capacity-part np-tone-${tone}`, style: {flexGrow: String(Math.max(0.0001, v)), flexBasis: '0'}, title: `${label}: ${fmt.pct(v)}`}, v > 0.14 ? `${label} ${fmt.pct(v)}` : '');
    body.append(group('Capacity right now', groupActions(h('span', {class: 'np-small np-faint', text: `${fmt.num(cap.cores)} processor cores · ${fmt.num(cap.gpus)} machines with graphics cards · ${fmt.num(cap.vramGb)} GB graphics memory`})),
      h('div', {class: 'np-capacity'},
        h('div', {class: 'np-capacity-bar', role: 'img', 'aria-label': `Fleet work ${fmt.pct(cap.fleetPct)}, people ${fmt.pct(cap.personPct)}, free ${fmt.pct(free)}, held back ${fmt.pct(held)}`},
          part('Fleet work', cap.fleetPct, 'ok'), part('People', cap.personPct, 'info'), part('Free to use', free, 'idle'), part('Held back by limits', held, 'off')),
        h('div', {class: 'np-legend'}, [['Fleet work', cap.fleetPct, 'ok'], ['People', cap.personPct, 'info'], ['Free to use', free, 'idle'], ['Held back by limits', held, 'off']].map(([label, v, tone]) => h('span', {class: `np-legend-item np-tone-${tone}`}, h('span', {class: 'np-legend-swatch', style: tone === 'idle' || tone === 'off' ? {background: 'var(--q-wash-strong)'} : null}), `${label} `, h('b', {text: fmt.pct(v)})))),
        h('p', {class: 'np-help', text: 'Held back is capacity a limit keeps for the person at the machine, or that a policy does not hand to the fleet.'}))));

    const pools = h('div', {class: 'np-map-pools'});
    for (const p of d.pools) {
      pools.append(h('div', null,
        h('div', {class: 'np-map-pool-head'},
          h('span', null, h('b', {text: p.name}), `  ${fmt.num(p.total)} · ${CAPACITY[p.capacity]} · ${p.policyName}`),
          h('span', {text: `${fmt.num(p.busy)} working · ${fmt.num(p.person)} in use · ${fmt.num(p.offline)} offline · ${fmt.pct(p.utilization)} of what the fleet may use`})),
        densityMap(ctx, p)));
    }
    body.append(group('Every machine', groupActions(h('span', {class: 'np-legend'}, CELL.slice().reverse().map(c2 => h('span', {class: `np-legend-item np-tone-${c2.tone}`}, h('span', {class: 'np-legend-swatch', style: c2.key === 'offline' ? {background: 'none', boxShadow: 'inset 0 0 0 1px var(--neutral)'} : c2.key === 'idle' ? {opacity: '.35'} : null}), c2.label)))), pools,
      h('p', {class: 'np-help', text: 'One square is one machine. Select a pool to open its machines.'})));

    const r = d.routing, y = d.yields;
    body.append(h('div', {class: 'np-cols'},
      group('Where tasks ran, last 24 hours', groupActions(button('Routing', () => ctx.go(`${home(ctx)}/routing`), {quiet: true})),
        lines([{label: 'Our machines', tone: 'ok', values: r.local, area: true}, {label: 'Cloud models', tone: 'accent', values: r.cloud}], r.hours, {h: 150, max: 1, format: v => fmt.pct(v), label: 'Share of tasks on our machines and in the cloud'}),
        h('p', {class: 'np-help', text: `${fmt.pct(r.localShare)} ran on our own machines in the last hour.${r.avoided?.amount ? ` About ${fmt.money(r.avoided.amount, 'USD', {whole: true})} of cloud spend avoided today, an estimate.` : ''}`})),
      group('Stepping aside for people', groupActions(button('Allocation', () => ctx.go(`${home(ctx)}/policies`), {quiet: true})),
        h('div', {class: 'np-figures'},
          figure({label: 'Times in the last hour', value: fmt.num(y.lastHour)}),
          figure({label: 'Work paused within', value: fmt.ms(y.medianPauseMs), sub: 'typical'}),
          figure({label: 'Graphics memory freed in', value: y.medianFreeGpuSec != null ? `${Number(y.medianFreeGpuSec).toFixed(1)} s` : '--', sub: 'typical'}),
          figure({label: 'Tasks moved elsewhere, 24 hr', value: fmt.num(y.moved24h), sub: `${fmt.num(y.lostMinutes24h)} min of work redone`})))));
    stamp.textContent = `Updated ${fmt.time(d.generatedAt)}`;
  }

  clear(page);
  page.classList.add('is-wide');
  page.append(pageHead('Fleet', {
    detail: 'Every machine that takes agent work for this organization.',
    actions: [h('span', {class: 'np-small np-faint'}, stamp), can(ctx, 'owner', 'admin') ? button('Add machines', () => { adding = !adding; draw(); }) : null, button('All machines', () => ctx.go(`${home(ctx)}/machines`), {primary: true})],
  }));
  page.append(body);
  draw();

  if (ctx.still) return null;
  const every = ctx.demo ? 3000 : 20000;
  timer = setInterval(async () => {
    if (!page.isConnected) { clearInterval(timer); return; }
    if (adding || document.hidden) return;
    ctx.sim?.tick(ctx.org.id);
    try { d = await ctx.api(`${base(ctx)}/summary`); draw(); } catch { /* keep the last picture */ }
  }, every);
  return () => clearInterval(timer);
}

/** One pool as a grid of squares, drawn on a canvas so thousands stay cheap. */
function densityMap(ctx, pool) {
  const wrap = h('div', {class: 'np-fleet-map'});
  const canvas = h('canvas', {role: 'img', 'aria-label': `${pool.name}: ${pool.busy} working, ${pool.person} in use by a person, ${pool.idle} free, ${pool.offline} offline`, tabindex: '0'});
  wrap.append(canvas);
  const n = pool.cells.length;
  const size = n > 1200 ? 6 : n > 400 ? 8 : n > 80 ? 10 : 14, gap = n > 400 ? 1.5 : 2;
  let cols = 1;
  function paint() {
    const width = wrap.clientWidth || 600;
    cols = Math.max(1, Math.floor((width + gap) / (size + gap)));
    const rows = Math.ceil(n / cols);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round((rows * (size + gap) - gap) * dpr);
    canvas.style.height = `${rows * (size + gap) - gap}px`;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(wrap);
    const colour = CELL.map(c => css.getPropertyValue(c.var).trim() || '#888');
    for (let i = 0; i < n; i++) {
      const code = pool.cells[i], x = (i % cols) * (size + gap), y = Math.floor(i / cols) * (size + gap);
      g.globalAlpha = code === 1 ? 0.3 : 1;
      if (code === 0) { g.globalAlpha = 0.9; g.strokeStyle = colour[1]; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, size - 1, size - 1); continue; }
      g.fillStyle = colour[code];
      g.beginPath(); g.roundRect(x, y, size, size, size > 8 ? 2.5 : 1.5); g.fill();
    }
    g.globalAlpha = 1;
  }
  const tip = h('div', {class: 'np-map-tip', hidden: true});
  wrap.append(tip);
  canvas.addEventListener('pointermove', e => {
    const box = canvas.getBoundingClientRect(), scale = box.width / canvas.offsetWidth || 1;
    const x = (e.clientX - box.left) / scale, y = (e.clientY - box.top) / scale;
    const i = Math.floor(y / (size + gap)) * cols + Math.floor(x / (size + gap));
    if (i < 0 || i >= n || x % (size + gap) > size) { tip.hidden = true; return; }
    tip.hidden = false;
    clear(tip).append(h('b', {text: `${pool.name} · machine ${i + 1}`}), h('span', {text: CELL[pool.cells[i]].label}));
    tip.style.left = `${Math.min(x + 12, canvas.offsetWidth - 200)}px`; tip.style.top = `${y + 14}px`;
  });
  canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
  const open = () => ctx.go(`org/${ctx.org.id}/fleet/machines?q=pool:${pool.id.replace('pool-', '')}`);
  canvas.addEventListener('click', open);
  canvas.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
  requestAnimationFrame(paint);
  if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(() => { if (wrap.isConnected) paint(); else ro.disconnect(); }); ro.observe(wrap); }
  // The squares take their colours from the theme when painted, so a theme change paints again.
  const mo = new MutationObserver(() => { if (wrap.isConnected) paint(); else mo.disconnect(); });
  mo.observe(document.documentElement, {attributes: true, attributeFilter: ['data-ds-theme']});
  return wrap;
}

const POOL_KINDS = [['workstation', 'Workstations people sit at'], ['laptop', 'Laptops'], ['server', 'Servers nobody sits at'], ['vm', 'Cloud VMs'], ['spot', 'Spot VMs the cloud can take back']];
const KIND_CAPACITY = {workstation: 'desktop', laptop: 'desktop', server: 'always-on', vm: 'always-on', spot: 'spot'};
const KIND_POLICY = {workstation: 'Shared workstations', laptop: 'Laptops', server: 'Always-on servers', vm: 'Always-on servers', spot: 'Spot VMs'};

function enrollPanel(ctx, close) {
  const box = h('div', {class: 'np-confirm', style: {maxWidth: '720px'}});
  const NEW = 'new';
  let created = null, label = '', poolId = '', maxUses = 100, poolName = '', poolKind = 'workstation', problem = '';
  async function draw() {
    // Reading the policies first makes sure the organization has its built-in ones to give a new pool.
    const [{tokens}, {policies}, list] = await Promise.all([ctx.api(`${base(ctx)}/enroll-tokens`), ctx.api(`${base(ctx)}/policies`), ctx.api(`${base(ctx)}/machines?limit=1`)]);
    poolId = poolId || list.pools[0]?.id || NEW;
    const isNew = poolId === NEW;
    const make = async () => {
      problem = '';
      try {
        let target = poolId;
        if (isNew) {
          if (!poolName.trim()) { problem = 'Give the new pool a name.'; draw(); return; }
          const pool = await ctx.api(`${base(ctx)}/pools`, 'POST', {
            name: poolName.trim(), kind: poolKind, capacity: KIND_CAPACITY[poolKind],
            // Work hours follow the pool's own clock; a desktop pool starts on this browser's.
            tzOffsetMin: KIND_CAPACITY[poolKind] === 'desktop' ? -new Date().getTimezoneOffset() : 0,
            policyId: policies.find(p => p.name === KIND_POLICY[poolKind])?.id,
          });
          target = poolId = pool.id;
        }
        created = await ctx.api(`${base(ctx)}/enroll-tokens`, 'POST', {label: label || 'New token', poolId: target, maxUses, days: 30});
      } catch (err) { problem = err.code === 'name-taken' ? 'A pool with that name already exists.' : (err.message || 'That did not work.'); }
      draw();
    };
    const poolLabel = id => (id === created?.poolId && isNew ? poolName : list.pools.find(p => p.id === id)?.name) || poolName || 'the fleet';
    clear(box).append(
      h('div', {class: 'np-confirm-title', text: 'Add machines'}),
      h('p', {class: 'np-confirm-detail', text: 'Make a token, then run one line on each machine or bake it into an image. A machine reports its hardware, how busy it is and whether a person is at it. It never sends chats, files or screen contents.'}),
      created ? h('div', {class: 'np-stack', style: {gap: '8px'}},
        notice('Copy this now. It is shown once.', 'warn'),
        h('div', {class: 'np-code', text: `nekko-agent fleet join --token ${created.secret}`}),
        h('p', {class: 'np-confirm-detail', text: `Good for ${fmt.num(created.maxUses)} machines until ${fmt.date(created.expiresAt)}. They join ${poolLabel(created.poolId)}, and its allocation applies at once.`})) : h('div', {class: 'np-form'},
        field('Name', input(label, {placeholder: 'Berlin office image', label: 'Token name', onInput: v => { label = v; }})),
        field('Machines join', select(poolId, [...list.pools.map(p => [p.id, p.name]), [NEW, 'A new pool']], v => { poolId = v; draw(); }, 'Pool')),
        isNew ? field('New pool', input(poolName, {placeholder: 'Workstations, Tokyo', label: 'New pool name', onInput: v => { poolName = v; }})) : null,
        isNew ? field('What they are', select(poolKind, POOL_KINDS, v => { poolKind = v; draw(); }, 'Kind of machine'), `Starts on the "${KIND_POLICY[poolKind]}" allocation.`) : null,
        field('For up to', input(maxUses, {type: 'number', min: 1, label: 'Most machines', onInput: v => { maxUses = Number(v) || 1; }}), 'machines, for 30 days')),
      problem ? notice(problem, 'bad') : null,
      tokens.length ? h('div', {class: 'np-rows'}, tokens.map(t => row({title: t.label, detail: `${fmt.num(t.uses)} of ${fmt.num(t.maxUses)} used${t.createdBy ? ` · by ${t.createdBy}` : ''}`, meta: h('span', {text: `expires ${ctx.rel(t.expiresAt)}`}), actions: button('Revoke', async () => { await ctx.api(`${base(ctx)}/enroll-tokens/${t.id}`, 'DELETE'); ctx.toast('Token revoked. Machines that already joined stay.'); draw(); }, {quiet: true})}))) : null,
      h('div', {class: 'np-confirm-actions'}, button(created ? 'Done' : 'Close', close, {quiet: true}),
        created ? null : button('Make a token', make, {primary: true})));
  }
  draw();
  return box;
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------
const QUICK = [['', 'All'], ['is:busy', 'Working'], ['is:person', 'In use by a person'], ['is:idle', 'Free'], ['state:offline', 'Offline'], ['state:attention', 'Need a look']];

export async function machines(ctx, page) {
  let q = ctx.query.get('q') || '';
  let cursor = 0, sort = {key: 'name', dir: 'asc'};
  let data = null, confirm = null;
  const selected = new Set();
  const manage = can(ctx, 'owner', 'admin');
  const body = h('div', {class: 'np-stack'});
  const box = input(q, {placeholder: 'pool:tokyo is:idle gpu:5090', label: 'Filter machines', onChange: v => { q = v.trim(); cursor = 0; selected.clear(); load(); }});
  box.classList.add('np-query');
  box.addEventListener('keydown', e => { if (e.key === 'Enter') box.blur(); });

  async function load() {
    ctx.setQuery?.(q ? `q=${encodeURIComponent(q)}` : '');
    data = await ctx.api(`${base(ctx)}/machines?q=${encodeURIComponent(q)}&cursor=${cursor}&limit=50&sort=${sort.key}&dir=${sort.dir}`);
    draw();
  }

  async function act(action, extra = {}, everyMatch = false) {
    const count = everyMatch ? data.total : selected.size;
    const res = await ctx.api(`${base(ctx)}/machines/actions`, 'POST', everyMatch ? {query: q, action, ...extra} : {ids: [...selected], action, ...extra});
    const word = {pause: 'paused', resume: 'resumed', drain: 'draining', move: 'moved', remove: 'removed', policy: 'given a new policy'}[action];
    ctx.toast(`${fmt.num(res.affected ?? count)} machine${count === 1 ? '' : 's'} ${word}.`, action === 'pause' ? () => ctx.api(`${base(ctx)}/machines/actions`, 'POST', {ids: [...selected], action: 'resume'}).then(load) : null);
    confirm = null; if (action === 'remove') selected.clear(); load();
  }

  function bulkBar() {
    const everyone = data.rows.length > 0 && data.rows.every(r => selected.has(r.id)) && data.total > data.rows.length;
    const moveBtn = button('Move to ▾', () => ctx.pop(moveBtn, [h('div', {class: 'np-menu-label', text: 'Move to a pool'}), ...data.pools.map(p => menuItem(p.name, () => act('move', {poolId: p.id}), {detail: 'Takes the pool\'s allocation'}))]), {});
    return h('div', {class: 'np-bulk', role: 'toolbar', 'aria-label': 'Actions for the selected machines'},
      h('span', {text: `${fmt.num(selected.size)} selected`}),
      everyone ? button(`Act on all ${fmt.num(data.total)} that match instead`, () => { confirm = {action: 'pause', all: true}; draw(); }, {quiet: true}) : null,
      button('Pause', () => act('pause')), button('Resume', () => act('resume')),
      button('Drain', () => { confirm = {action: 'drain'}; draw(); }), moveBtn,
      button('Remove', () => { confirm = {action: 'remove'}; draw(); }, {danger: true}),
      button('Clear', () => { selected.clear(); draw(); }, {quiet: true}));
  }

  function draw() {
    clear(body);
    body.append(h('div', {class: 'np-toolbar'},
      h('span', {class: 'np-search', style: {maxWidth: '520px'}}, icon('search'), box),
      chips(QUICK, QUICK.some(x => x[0] === q) ? q : null, k => { q = k; box.value = k; cursor = 0; selected.clear(); load(); })));
    body.append(h('p', {class: 'np-help', text: 'Filter with words like pool:tokyo, kind:workstation, is:person, state:offline, gpu:5090, agent:old, label:private-ok, owner:sato. Different words narrow; commas widen (kind:vm,spot). The filter is in the address, so a link keeps it.'}));
    if (selected.size && manage) body.append(bulkBar());
    if (confirm) {
      const n = confirm.all ? data.total : selected.size;
      const copy = {
        drain: ['Drain', `Drain ${fmt.num(n)} machine${n === 1 ? '' : 's'}?`, 'They take no new work. What is running finishes, or moves after an hour.'],
        remove: ['Remove', `Remove ${fmt.num(n)} machine${n === 1 ? '' : 's'} from the fleet?`, 'Their work moves elsewhere. A removed machine has to join again with a token.'],
        pause: ['Pause', `Pause all ${fmt.num(n)} machines that match "${q || 'everything'}"?`, 'Their work moves elsewhere within a minute.'],
      }[confirm.action];
      body.append(confirmBox({title: copy[1], detail: copy[2], confirm: copy[0], danger: confirm.action === 'remove', onCancel: () => { confirm = null; draw(); }, onConfirm: () => act(confirm.action, {}, !!confirm.all)}));
    }
    body.append(table([
      {key: 'name', label: 'Machine', sort: true, render: m => h('span', {class: 'np-cell-main'}, h('b', {class: 'np-mono', text: m.name}), h('span', {text: m.owner ? `${m.kindLabel} · ${m.owner}` : m.kindLabel}))},
      {key: 'pool', label: 'Pool', hide: 'narrow', render: m => data.pools.find(p => p.id === m.poolId)?.name || ''},
      {key: 'state', label: 'Now', render: machineStatus},
      {key: 'fleet', label: 'Person · fleet · limit', sort: true, render: m => shareBar({person: m.alloc.person, fleet: m.alloc.fleet, limit: m.alloc.limit, offline: m.state === 'offline'})},
      {key: 'tasks', label: 'Tasks', align: 'right', sort: true, hide: 'phone', render: m => (m.tasks ? fmt.num(m.tasks) : '')},
      {key: 'vram', label: 'Graphics', sort: true, hide: 'narrow', render: m => (m.vramGb ? `${m.gpu} · ${m.vramGb} GB` : 'None')},
      {key: 'agent', label: 'Agent', hide: 'narrow', mono: true, render: m => m.agent},
      {key: 'lastSeen', label: 'Last seen', sort: true, hide: 'phone', render: m => (m.state === 'offline' ? ctx.rel(m.lastSeenAt) : 'now')},
    ], data.rows, {
      selected: manage ? selected : null, onSelect: draw, sort,
      onSort: k => { sort = {key: k, dir: sort.key === k && sort.dir === 'asc' ? 'desc' : 'asc'}; cursor = 0; load(); },
      onRow: m => ctx.go(`${home(ctx)}/machines/${m.id}`), empty: q ? 'No machine matches this filter.' : 'No machines yet.',
    }));
    const from = data.total ? cursor + 1 : 0, to = cursor + data.rows.length;
    body.append(h('div', {class: 'np-pager'},
      h('span', {text: `${fmt.num(from)} to ${fmt.num(to)} of ${fmt.num(data.total)}${data.total !== data.fleetTotal ? ` (${fmt.num(data.fleetTotal)} in the fleet)` : ''}`}),
      button('Previous', () => { cursor = Math.max(0, cursor - 50); load(); }, {quiet: true, disabled: cursor === 0}),
      button('Next', () => { cursor += 50; load(); }, {quiet: true, disabled: !data.nextCursor})));
  }

  clear(page);
  page.classList.add('is-wide');
  page.append(pageHead('Machines', {crumb: crumbs(ctx, 'Machines')}));
  page.append(body);
  await load();
}

// ---------------------------------------------------------------------------
// One machine
// ---------------------------------------------------------------------------
export async function machine(ctx, page, params) {
  let d = await ctx.api(`${base(ctx)}/machines/${params.id}`);
  const manage = can(ctx, 'owner', 'admin');
  const body = h('div', {class: 'np-stack', style: {gap: 'var(--q-section)'}});
  let confirm = null;

  async function reload() { d = await ctx.api(`${base(ctx)}/machines/${params.id}`); draw(); }
  async function act(action, text, extra = {}) {
    await ctx.api(`${base(ctx)}/machines/actions`, 'POST', {ids: [params.id], action, ...extra});
    if (action === 'remove') { ctx.toast('Machine removed.'); ctx.go(`${home(ctx)}/machines`); return; }
    ctx.toast(text); confirm = null; reload();
  }

  function draw() {
    clear(body);
    const m = d.machine, a = m.alloc;
    const offline = m.state === 'offline';
    const actions = manage && !offline ? [
      m.state === 'paused' || m.state === 'draining' ? button('Resume', () => act('resume', 'Taking work again.'), {primary: true}) : button('Pause', () => act('pause', 'Paused. Its work is moving elsewhere.')),
      m.state === 'draining' ? null : button('Drain', () => act('drain', 'Draining: no new work.')),
      button('Remove', () => { confirm = true; draw(); }, {danger: true}),
    ] : manage ? [button('Remove', () => { confirm = true; draw(); }, {danger: true})] : null;

    body.append(h('div', {class: 'np-spread'},
      h('div', {class: 'np-inline', style: {gap: '16px'}}, machineStatus(m), m.snoozedUntil ? tag(`Snoozed by its person until ${fmt.time(m.snoozedUntil)}`, 'info') : null, h('span', {class: 'np-small np-faint', text: offline ? `Last seen ${ctx.rel(m.lastSeenAt)}` : `Reported ${ctx.rel(m.lastSeenAt)}`})),
      h('div', {class: 'np-inline'}, actions)));
    if (confirm) body.append(confirmBox({title: `Remove ${m.name} from the fleet?`, detail: 'Its work moves elsewhere. It has to join again with a token.', confirm: 'Remove', danger: true, onCancel: () => { confirm = null; draw(); }, onConfirm: () => act('remove')}));

    const demoControl = ctx.demo && ctx.sim && d.pool.capacity === 'desktop' && !offline ? h('div', {class: 'np-inline'},
      h('span', {class: 'np-small np-faint', text: 'Demo:'}),
      m.presence === 'person' || m.presence === 'yielding'
        ? button('The person walks away', () => { ctx.sim.setPerson(ctx.org.id, m.id, false); reload(); })
        : button('A person sits down', () => { ctx.sim.setPerson(ctx.org.id, m.id, true); reload(); setTimeout(reload, 1800); })) : null;

    body.append(h('div', {class: 'np-cols is-wide-left'},
      group('Right now',
        shareBar({person: a.person, fleet: a.fleet, limit: a.limit, offline}),
        h('div', {class: 'np-legend'},
          h('span', {class: 'np-legend-item np-tone-info'}, h('span', {class: 'np-legend-swatch'}), 'Its person ', h('b', {text: fmt.pct(a.person)})),
          h('span', {class: 'np-legend-item np-tone-ok'}, h('span', {class: 'np-legend-swatch'}), 'The fleet ', h('b', {text: fmt.pct(a.fleet)})),
          h('span', {class: 'np-legend-item np-tone-ink'}, h('span', {class: 'np-legend-swatch', style: {width: '2px'}}), 'The fleet may use up to ', h('b', {text: fmt.pct(a.limit)}))),
        m.presence === 'yielding' ? notice('Stepping aside: work paused, graphics memory being freed.', 'info') : m.presence === 'person' && a.fleet === 0 ? h('p', {class: 'np-help', text: 'The fleet stepped aside. It comes back when nobody has touched the machine for a while.'}) : null,
        demoControl,
        h('div', {class: 'np-sub', text: 'The last 24 hours'}),
        timeline(d.timeline),
        d.availability ? h('p', {class: 'np-help', text: `Likely free for the fleet until about ${fmt.time(d.availability.reliableUntil)}. ${d.availability.basis}`}) : null),
      group('This machine', facts([
        ['Kind', `${m.kindLabel} · ${d.pool.name}`],
        m.owner ? ['Its person', m.owner] : null,
        ['Processor', `${m.cores} cores`], ['Graphics', m.vramGb ? `${m.gpu}, ${m.vramGb} GB` : 'None'], ['Memory', `${m.ramGb} GB`],
        ['System', m.os], ['Nekko Agent', h('span', null, m.agent, m.agent !== '0.11.2' ? tag('Update waiting', 'warn') : null)],
        ['Labels', h('span', {class: 'np-inline'}, m.labels.map(l => tag(l)))],
      ]))));

    body.append(group('What applies to this machine', groupActions(h('span', {class: 'np-small np-faint', text: `Worked out ${ctx.rel(d.effective.evaluatedAt)}`}), button(`Open ${d.policy.name}`, () => ctx.go(`${home(ctx)}/policies?id=${d.policy.id}`), {quiet: true})),
      table([
        {key: 'setting', label: 'Setting'}, {key: 'value', label: 'Value', render: r => h('b', {style: {fontWeight: '500'}, text: r.value})}, {key: 'source', label: 'Comes from', render: r => h('span', {class: 'np-faint', text: r.source})},
      ], d.effective.settings, {rowKey: r => r.setting})));

    body.append(h('div', {class: 'np-cols'},
      group('Work on it now', d.work.length ? h('div', {class: 'np-rows'}, d.work.map(w => row({lead: status('ok'), title: w.kind, detail: `${w.model} · started ${ctx.rel(w.startedAt)}`, actions: manage ? button('Move elsewhere', () => ctx.toast(`${w.kind} is moving to another machine.`), {quiet: true}) : null}))) : empty(offline ? 'Offline.' : m.tasks ? `${fmt.num(m.tasks)} task${m.tasks === 1 ? '' : 's'} running. What they are stays on the machine.` : 'Nothing is running here.')),
      group('What happened', h('div', {class: 'np-rows'}, d.events.map(e => row({lead: status(e.tone), title: e.text, meta: h('span', {text: ctx.rel(e.at)})}))))));
  }

  clear(page);
  page.append(pageHead(d.machine.name, {
    crumb: crumbs(ctx, ['Machines', `${home(ctx)}/machines`], d.machine.name),
  }));
  page.append(body);
  draw();
}

function timeline(t) {
  const track = h('div', {class: 'np-timeline-track', role: 'img', 'aria-label': 'Use over the last 24 hours: person and fleet'});
  for (const c of t.cells) {
    track.append(h('div', {class: 'np-timeline-cell' + (c.offline ? ' is-offline' : '')},
      c.person ? h('i', {class: 'is-person', style: {height: `${c.person * 100}%`}}) : null,
      c.fleet ? h('i', {class: 'is-fleet', style: {height: `${c.fleet * 100}%`}}) : null));
  }
  return h('div', {class: 'np-timeline'}, track, h('div', {class: 'np-scale'}, h('span', {text: '24 hr ago'}), h('span', {text: '18 hr'}), h('span', {text: '12 hr'}), h('span', {text: '6 hr'}), h('span', {text: 'now'})));
}

// ---------------------------------------------------------------------------
// Allocation policies
// ---------------------------------------------------------------------------
const WHEN_ACTIVE = [
  ['yield', 'Step aside', 'The fleet stops using the machine while its person is active.'],
  ['reduce', 'Use less', 'The fleet keeps a small share while its person is active.'],
  ['keep', 'Keep working', 'For machines nobody sits at.'],
];

export async function policies(ctx, page) {
  let {policies: list} = await ctx.api(`${base(ctx)}/policies`);
  let current = ctx.query.get('id') && list.some(p => p.id === ctx.query.get('id')) ? ctx.query.get('id') : (list.slice().sort((a, b) => (b.machines || 0) - (a.machines || 0))[0].machines ? list.slice().sort((a, b) => (b.machines || 0) - (a.machines || 0))[0] : list.find(p => p.name === 'Shared workstations') || list.find(p => p.whenActive.mode === 'yield') || list[0]).id;
  let draft = null, dirty = false, stopPreview = null;
  const manage = can(ctx, 'owner', 'admin');
  const body = h('div', {class: 'np-stack', style: {gap: 'var(--q-section)'}});
  const bar = h('div');

  const touch = fn => { fn(); dirty = true; draw(); };
  const pct = (value, onSet, label, o = {}) => slider(value, {label, onInput: v => { onSet(v); dirty = true; }, onChange: () => draw(), ...o});
  const num = (value, onSet, label, unit, o = {}) => h('span', {class: 'np-inline'}, (() => { const i = input(value, {type: 'number', min: o.min ?? 0, max: o.max, step: o.step ?? 1, label, onChange: v => touch(() => onSet(Number(v)))}); i.style.width = '88px'; i.disabled = !manage; return i; })(), h('span', {class: 'np-small np-faint', text: unit}));

  function pick(id) { stopPreview?.(); current = id; draft = structuredClone(list.find(p => p.id === id)); dirty = false; draw(); }

  function draw() {
    stopPreview?.(); stopPreview = null;
    clear(bar).append(tabs(list.map(p => [p.id, p.name, p.machines]), current, id => (dirty ? (ctx.toast('Save or discard the changes first.'), null) : pick(id))));
    clear(body);
    const p = draft, w = p.whenActive, sch = p.schedule;
    body.append(h('p', {class: 'np-help', text: `${p.detail} Applies to ${fmt.num(p.machines)} machine${p.machines === 1 ? '' : 's'}${p.pools?.length ? ` in ${p.pools.join(', ')}` : ''}.`}));

    // 1. How much
    const hours = Array.from({length: 24}, (_, hr) => { const work = sch.workHours && hr >= sch.workHours.from && hr < sch.workHours.to; return {work, v: sch.workHours ? (work ? p.limits.cpu : sch.offHoursLimit) : p.limits.cpu}; });
    body.append(group('How much the fleet may use, while nobody is at the machine',
      h('div', {class: 'np-cols'},
        h('div', {class: 'np-stack', style: {gap: '8px'}},
          row({title: 'Processor', actions: pct(p.limits.cpu, v => { p.limits.cpu = v; }, 'Processor limit')}),
          row({title: 'Graphics card', actions: pct(p.limits.gpu, v => { p.limits.gpu = v; }, 'Graphics limit')}),
          row({title: 'Memory', actions: pct(p.limits.memory, v => { p.limits.memory = v; }, 'Memory limit')}),
          row({title: 'A different limit outside work hours', detail: sch.workHours ? `Work hours are ${sch.workHours.from}:00 to ${sch.workHours.to}:00 on weekdays, in the machine's own time.` : 'The same limit all day.', actions: toggle(!!sch.workHours, v => touch(() => { sch.workHours = v ? {from: 9, to: 18, days: [1, 2, 3, 4, 5]} : null; sch.offHoursLimit = sch.offHoursLimit ?? 90; }), 'A different limit outside work hours')}),
          sch.workHours ? row({title: 'Outside work hours', actions: pct(sch.offHoursLimit, v => { sch.offHoursLimit = v; }, 'Limit outside work hours')}) : null),
        h('div', {class: 'np-stack', style: {gap: '4px'}},
          h('div', {class: 'np-day', role: 'img', 'aria-label': 'Processor limit by hour of the day'}, hours.map(x => h('span', {class: 'np-day-hour' + (x.work ? ' is-work' : ''), style: {height: `${Math.max(3, x.v)}%`}, title: `${x.v}%`}))),
          h('div', {class: 'np-day-axis'}, h('span', {text: '00'}), h('span', {text: '06'}), h('span', {text: '12'}), h('span', {text: '18'}), h('span', {text: '24'})),
          h('p', {class: 'np-help', text: 'The processor limit across a weekday. These are ceilings: the fleet uses less when there is less to do.'})))));

    // 2. When a person is active
    const ladder = w.mode === 'yield' ? h('div', {class: 'np-ladder'},
      h('div', {class: 'np-ladder-step'}, h('span', {class: 'np-ladder-n', text: 'First'}), h('b', {text: 'Pause the work'}), h('span', {class: 'np-small np-faint', text: 'On the first key press or mouse move. Fast enough that nobody notices.'}), num(w.pauseWithinMs, v => { w.pauseWithinMs = v; }, 'Pause within milliseconds', 'ms at most', {min: 20, max: 2000, step: 10})),
      h('div', {class: 'np-ladder-step'}, h('span', {class: 'np-ladder-n', text: 'Then'}), h('b', {text: 'Free the graphics memory'}), h('span', {class: 'np-small np-faint', text: 'Pausing alone keeps the model in memory, so their apps would still be short.'}), num(w.freeGpuWithinSec, v => { w.freeGpuWithinSec = v; }, 'Free graphics memory within seconds', 'seconds at most', {min: 1, max: 120})),
      h('div', {class: 'np-ladder-step'}, h('span', {class: 'np-ladder-n', text: 'If they stay'}), h('b', {text: 'Move the work elsewhere'}), h('span', {class: 'np-small np-faint', text: 'To another free machine, or to a cloud model if routing allows it.'}), num(w.moveAfterMin, v => { w.moveAfterMin = v; }, 'Move the work after minutes', 'minutes', {min: 0, max: 120}))) : null;
    body.append(group('When its person is using the machine',
      h('div', {class: 'np-choice', role: 'radiogroup', 'aria-label': 'When its person is using the machine'}, WHEN_ACTIVE.map(([key, title, detail]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': w.mode === key ? 'true' : 'false', class: 'np-choice-item' + (w.mode === key ? ' is-on' : ''), disabled: !manage,
        onclick: () => w.mode !== key && touch(() => { Object.assign(w, {inputIdleSec: 60, busyCpuPct: 25, gpuApps: true, pauseWithinMs: 100, freeGpuWithinSec: 5, moveAfterMin: 10, resumeAfterMin: 5, reduceTo: 10, ...w, mode: key}); }),
      }, h('span', {class: 'np-choice-radio'}), h('span', {class: 'np-choice-text'}, h('b', {text: title}), h('span', {text: detail}))))),
      w.mode === 'reduce' ? row({title: 'While they are active, the fleet may use', actions: pct(w.reduceTo, v => { w.reduceTo = v; }, 'Share while a person is active', {max: 50})}) : null,
      ladder,
      w.mode !== 'keep' ? h('div', {class: 'np-cols'},
        h('div', {class: 'np-stack', style: {gap: '8px'}},
          h('div', {class: 'np-sub', style: {marginTop: 0}, text: 'A person counts as active when'}),
          row({title: 'They touched the keyboard or mouse in the last', actions: num(w.inputIdleSec, v => { w.inputIdleSec = v; }, 'Seconds since input', 'seconds', {min: 5, max: 3600, step: 5})}),
          row({title: 'Their own apps use more of the processor than', actions: num(w.busyCpuPct, v => { w.busyCpuPct = v; }, 'Processor use by their apps', 'percent', {min: 5, max: 100, step: 5})}),
          row({title: 'A game or another graphics-heavy app is open', actions: toggle(w.gpuApps, v => touch(() => { w.gpuApps = v; }), 'Graphics-heavy app counts as active')})),
        h('div', {class: 'np-stack', style: {gap: '8px'}},
          h('div', {class: 'np-sub', style: {marginTop: 0}, text: 'Coming back'}),
          row({title: 'Start again after nobody has been active for', detail: 'Leave fast, return slowly.', actions: num(w.resumeAfterMin, v => { w.resumeAfterMin = v; }, 'Minutes before resuming', 'minutes', {min: 1, max: 240})}),
          row({title: 'Once started, a task runs for at least', detail: 'Stops work from starting and stopping in bursts.', actions: num(p.work.minRuntimeSec, v => { p.work.minRuntimeSec = v; }, 'Minimum run time', 'seconds', {min: 0, max: 3600, step: 10})}))) : null));

    if (w.mode !== 'keep') body.append(previewBox(p));

    // 3. Its person, power, work
    body.append(h('div', {class: 'np-cols'},
      group('What the person at the machine may do',
        row({title: 'Snooze the fleet', detail: 'A button in Nekko Agent: "I need my machine now."', actions: toggle(p.owner.snooze, v => touch(() => { p.owner.snooze = v; if (v && !p.owner.maxSnoozeHours) p.owner.maxSnoozeHours = 4; }), 'Allow snooze')}),
        p.owner.snooze ? row({title: 'For at most', actions: num(p.owner.maxSnoozeHours, v => { p.owner.maxSnoozeHours = v; }, 'Longest snooze', 'hours at a time', {min: 1, max: 72})}) : null,
        row({title: 'Take the machine out of the fleet', detail: p.owner.optOut ? 'They can leave for good, and join again when they like.' : 'Only an admin can remove it.', actions: toggle(p.owner.optOut, v => touch(() => { p.owner.optOut = v; }), 'Allow leaving the fleet')}),
        h('p', {class: 'np-help', text: 'People always see what the fleet is doing on their machine and can lower their own share, never raise it.'})),
      group('Power and work',
        row({title: 'On battery', detail: p.power.onBattery === 'pause' ? 'The fleet waits for mains power.' : 'The fleet keeps working.', actions: toggle(p.power.onBattery === 'pause', v => touch(() => { p.power.onBattery = v ? 'pause' : 'run'; }), 'Pause on battery')}),
        p.power.onBattery === 'pause' && p.power.minBattery ? row({title: 'And only above', actions: num(p.power.minBattery, v => { p.power.minBattery = v; }, 'Battery charge', 'percent charge', {max: 100, step: 5})}) : null,
        row({title: 'Only work that can be interrupted', detail: 'Long jobs that cannot move go to always-on machines.', actions: toggle(p.work.preemptibleOnly, v => touch(() => { p.work.preemptibleOnly = v; }), 'Only interruptible work')}))));

    if (manage) body.append(h('div', {class: 'np-inline'},
      button(dirty ? `Save for ${fmt.num(p.machines)} machines` : 'Saved', async () => {
        const {machines: n, pools, ...rest} = draft;
        await ctx.api(`${base(ctx)}/policies/${p.id}`, 'PUT', rest);
        list = (await ctx.api(`${base(ctx)}/policies`)).policies; dirty = false;
        ctx.toast(`${p.name} saved. ${fmt.num(n)} machines pick it up at their next report, within a minute.`); pick(p.id);
      }, {primary: true, disabled: !dirty}),
      dirty ? button('Discard', () => pick(p.id), {quiet: true}) : null,
      h('span', {class: 'np-small np-faint', text: 'Every change is kept in the organization\'s activity, with the old and new value.'})));
  }

  /** Plays what one machine does when a person sits down, from this policy's own numbers. */
  function previewBox(p) {
    const w = p.whenActive;
    const fleetAfter = w.mode === 'yield' ? 0 : w.reduceTo / 100;
    const bar = h('div');
    const steps = [
      ['0 s', 'Nobody is at the machine. The fleet uses its share.'],
      ['+0.0 s', 'Its person touches the keyboard.'],
      [`+${(w.pauseWithinMs / 1000).toFixed(1)} s`, w.mode === 'yield' ? 'Fleet work is paused.' : `The fleet drops to ${w.reduceTo}%.`],
      w.mode === 'yield' ? [`+${w.freeGpuWithinSec} s`, 'Graphics memory is free. The machine is all theirs.'] : null,
      w.mode === 'yield' ? [`+${w.moveAfterMin} min`, 'Still in use: the paused work moves to another machine or a cloud model.'] : null,
      ['Later', `They leave. After ${w.resumeAfterMin} min with no input the fleet returns.`],
    ].filter(Boolean);
    const list = h('div', {class: 'np-sim-steps'}, steps.map(([t, text]) => h('div', {class: 'np-sim-step'}, h('time', {text: t}), h('span', {text}))));
    const paint = (person, fleet) => clear(bar).append(shareBar({person, fleet, limit: p.limits.cpu / 100}));
    const startFleet = Math.min(p.limits.cpu / 100, 0.95) * 0.85;
    paint(0, startFleet);
    const frames = [[0, startFleet], [0.05, startFleet], [0.3, fleetAfter], [0.45, fleetAfter], [0.5, fleetAfter], [0, startFleet]].filter((_, i) => w.mode === 'yield' || (i !== 3 && i !== 4));
    let timers = [];
    const stop = () => { timers.forEach(clearTimeout); timers = []; };
    const play = () => {
      stop();
      [...list.children].forEach(c => c.classList.remove('is-on'));
      steps.forEach((_, i) => timers.push(setTimeout(() => { if (!bar.isConnected) return; [...list.children].forEach((c, j) => c.classList.toggle('is-on', j <= i)); paint(...frames[i]); }, i * 1100)));
    };
    stopPreview = stop;
    [...list.children][0].classList.add('is-on');
    return h('div', {class: 'np-sim'},
      h('div', {class: 'np-spread'}, h('b', {text: 'What one machine does'}), button('Play it', play, {icon: 'play-circle'})),
      bar,
      h('div', {class: 'np-legend'}, h('span', {class: 'np-legend-item np-tone-info'}, h('span', {class: 'np-legend-swatch'}), 'Its person'), h('span', {class: 'np-legend-item np-tone-ok'}, h('span', {class: 'np-legend-swatch'}), 'The fleet'), h('span', {class: 'np-legend-item np-tone-ink'}, h('span', {class: 'np-legend-swatch', style: {width: '2px'}}), 'Limit')),
      list);
  }

  clear(page);
  page.append(pageHead('Allocation', {
    crumb: crumbs(ctx, 'Allocation'),
    detail: 'How much of a machine the fleet may use, and how it steps aside for the person at it. Set here, carried out by Nekko Agent on each machine.',
  }));
  page.append(bar, body);
  pick(current);
  return () => stopPreview?.();
}

// ---------------------------------------------------------------------------
// Routing: our machines against cloud models
// ---------------------------------------------------------------------------
const TARGET = [['local-only', 'Our machines only'], ['local-first', 'Our machines first, then cloud'], ['cloud', 'A cloud model']];

export async function routing(ctx, page) {
  let d = await ctx.api(`${base(ctx)}/routing`);
  const manage = can(ctx, 'owner', 'admin');
  const body = h('div', {class: 'np-stack', style: {gap: 'var(--q-section)'}});
  const save = async (patch, text) => { await ctx.api(`${base(ctx)}/routing`, 'PUT', patch); d = await ctx.api(`${base(ctx)}/routing`); if (text) ctx.toast(text); draw(); };

  function draw() {
    clear(body);
    const st = d.stats, fb = d.fallback;
    body.append(h('div', {class: 'np-figures'},
      figure({label: 'Ran on our machines', value: fmt.pct(st.localShare), series: st.local, seriesTone: 'ok'}),
      figure({label: 'Went to a cloud model', value: fmt.pct(st.cloudShare)}),
      figure({label: 'Typical wait for a machine', value: fmt.dur(d.tasks.medianWaitSec), sub: d.tasks.p95WaitSec != null ? `${fmt.dur(d.tasks.p95WaitSec)} for the slowest 5%` : null}),
      st.avoided?.amount ? figure({label: 'Cloud spend avoided today', value: fmt.money(st.avoided.amount, 'USD', {whole: true}), sub: 'an estimate'}) : null));

    body.append(group('Where tasks went, last 24 hours', d.tasks.done24h ? flow(d) : empty('No tasks have run in the last 24 hours.'), st.avoided?.amount && st.avoided.basis ? h('p', {class: 'np-help', text: st.avoided.basis}) : null));

    body.append(h('div', {class: 'np-cols'},
      group('Why a task went to the cloud', splitBar(st.reasons.map(r => ({label: r.label, value: r.share, tone: r.tone})), {format: v => fmt.pct(v)}),
        h('p', {class: 'np-help', text: 'Shares of all tasks. Every task records its reason, so a person can see why theirs left the building.'})),
      group('When our machines cannot take it',
        row({title: 'Send to the cloud after waiting', actions: slider(fb.afterQueueSec, {min: 5, max: 300, step: 5, unit: ' s', label: 'Seconds in the queue before the cloud', onChange: v => save({fallback: {...fb, afterQueueSec: v}}, `Tasks go to the cloud after ${v} s in the queue.`)})}),
        row({title: 'Try the cloud if a local run fails', actions: toggle(fb.onLocalFailure, v => save({fallback: {...fb, onLocalFailure: v}}), 'Cloud retry after a local failure')}),
        row({title: 'When the spending limit is reached', detail: 'Set under Budgets and limits.', meta: h('span', {text: {'local-only': 'Our machines only', block: 'Stop', ask: 'Ask an admin'}[fb.whenBudgetCapped] || fb.whenBudgetCapped}), onClick: () => ctx.go(`org/${ctx.org.id}/budgets`)}))));

    const rules = h('div');
    d.rules.forEach((r, i) => rules.append(h('div', {class: 'np-rule-row'},
      h('span', {class: 'np-rule-n', text: String(i + 1)}),
      h('span', {class: 'np-cell-main'}, h('b', {text: r.name}), h('span', {class: 'np-mono', text: r.when})),
      h('span', {class: 'np-small np-faint', text: r.hits24h != null ? `${fmt.compact(r.hits24h)} tasks today` : ''}),
      h('span', {class: 'np-inline'},
        manage ? select(r.to, TARGET, v => save({rules: d.rules.map(x => (x.id === r.id ? {...x, to: v} : x))}, `Rule ${i + 1}: ${TARGET.find(t => t[0] === v)[1].toLowerCase()}.`), `Where rule ${i + 1} sends work`) : h('span', {text: TARGET.find(t => t[0] === r.to)?.[1]}),
        toggle(r.on, v => save({rules: d.rules.map(x => (x.id === r.id ? {...x, on: v} : x))}), `Rule ${i + 1} on`)))));
    body.append(group('Rules, first match wins', rules,
      h('p', {class: 'np-help', text: `${d.localModels?.length ? `Local models: ${d.localModels.join(', ')}. ` : ''}${d.cloudModels?.length ? `Cloud models: ${d.cloudModels.join(', ')}. ` : ''}Work that is marked private never goes to a cloud model, whatever else matches.`})));
  }

  clear(page);
  page.append(pageHead('Routing', {
    crumb: crumbs(ctx, 'Routing'),
    detail: 'Which tasks run on the organization\'s own machines and which go to a cloud model, and why.',
  }));
  page.append(body);
  draw();
}

/** Tasks on the left, where they ran on the right, bands as wide as their share. */
function flow(d) {
  const st = d.stats;
  const byClass = {'always-on': 0, desktop: 0, spot: 0};
  for (const p of d.pools) byClass[p.capacity] = (byClass[p.capacity] || 0) + p.tasks;
  const localTotal = Object.values(byClass).reduce((a, b) => a + b, 0) || 1;
  const targets = [
    {label: 'Always-on machines', sub: 'servers and cloud VMs we run', share: (byClass['always-on'] / localTotal) * st.localShare, tone: 'ok'},
    {label: 'Workstations and laptops', sub: 'when their people are away', share: (byClass.desktop / localTotal) * st.localShare, tone: 'info'},
    {label: 'Spot VMs', sub: 'cheap, can be taken back', share: (byClass.spot / localTotal) * st.localShare, tone: 'warn'},
    {label: 'Cloud models', sub: 'paid per task', share: st.cloudShare, tone: 'accent'},
  ].filter(t => t.share > 0.001);
  const W = 720, H = 220, x0 = 150, x1 = 470, node = 10, gap = 10;
  const usable = H - gap * (targets.length - 1);
  const svg = s('svg', {class: 'np-flow', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': targets.map(t => `${t.label} ${Math.round(t.share * 100)}%`).join(', ')});
  let ySrc = 0, yDst = 0;
  const total = targets.reduce((a, t) => a + t.share, 0);
  svg.append(s('rect', {x: x0 - node, y: 0, width: node, height: H - gap * (targets.length - 1), rx: 3, class: 'np-flow-node'}));
  const srcLabel = s('text', {x: x0 - node - 8, y: usable / 2 - 2, 'text-anchor': 'end', class: 'np-flow-label'}); srcLabel.textContent = `${fmt.compact(d.tasks.done24h)} tasks`;
  const srcSub = s('text', {x: x0 - node - 8, y: usable / 2 + 14, 'text-anchor': 'end', class: 'np-flow-sub'}); srcSub.textContent = 'in 24 hours';
  svg.append(srcLabel, srcSub);
  for (const t of targets) {
    const hgt = (t.share / total) * usable;
    const a0 = ySrc, a1 = ySrc + hgt, b0 = yDst, b1 = yDst + hgt, mid = (x0 + x1) / 2;
    svg.append(s('path', {class: `np-flow-link np-tone-${t.tone}`, d: `M${x0} ${a0} C${mid} ${a0} ${mid} ${b0} ${x1} ${b0} L${x1} ${b1} C${mid} ${b1} ${mid} ${a1} ${x0} ${a1} Z`}));
    svg.append(s('rect', {x: x1, y: b0, width: node, height: Math.max(2, hgt), rx: 3, class: `np-flow-node np-tone-${t.tone}`}));
    const label = s('text', {x: x1 + node + 8, y: b0 + Math.min(hgt / 2, 14) + 2, class: 'np-flow-label'}); label.textContent = `${t.label} · ${fmt.pct(t.share)}`;
    svg.append(label);
    if (hgt > 26) { const sub = s('text', {x: x1 + node + 8, y: b0 + Math.min(hgt / 2, 14) + 17, class: 'np-flow-sub'}); sub.textContent = t.sub; svg.append(sub); }
    ySrc += hgt; yDst += hgt + gap;
  }
  return svg;
}

export {tabs, facts, chips, tag};
