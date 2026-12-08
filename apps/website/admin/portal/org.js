/**
 * The organization console: people and seats, billing, budgets and limits, usage,
 * sign-in. The same views serve a customer's admins and Nekko Labs staff looking in.
 */
import {
  h, clear, fmt, status, tag, button, tabs, pageHead, group, groupActions, row, empty, notice, facts, figure,
  table, meter, stackedBars, splitBar, select, input, field, toggle, confirmBox, menuItem, icon, lines, scale,
} from './ui.js';

const ROLE = {owner: 'Owner', admin: 'Admin', billing: 'Billing', member: 'Member'};
const ROLE_PLURAL = {owner: 'Owners', admin: 'Admins', billing: 'Billing contacts', member: 'Members'};
const ROLE_HELP = {owner: 'Everything, including deleting the organization', admin: 'People, fleet and limits', billing: 'Invoices, payment and limits; sees spend, not machines', member: 'Uses a seat'};
const SEAT = {full: 'Full', viewer: 'View only', none: 'No seat'};
const base = ctx => `/v1/orgs/${ctx.org.id}`;
const can = (ctx, ...roles) => ctx.org.role === 'staff' || roles.includes(ctx.org.role);

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export async function overview(ctx, page) {
  const d = await ctx.api(`${base(ctx)}/console`);
  const sp = d.spend || {}, seats = d.seats || {}, bill = d.billing || {};
  const money = v => fmt.money(v, sp.currency, {whole: true});
  clear(page);
  page.append(pageHead(d.org.name, {detail: [d.org.planLabel || bill.planLabel || 'No plan yet', seats.assigned != null ? `${fmt.num(seats.assigned)} people` : null, d.org.createdAt ? `since ${fmt.date(d.org.createdAt)}` : null].filter(Boolean).join(' · ')}));

  const alerts = d.alerts || [];
  if (alerts.length) {
    page.append(group('Needs attention', h('div', {class: 'np-attn'}, alerts.map(a => row({
      lead: status(a.tone), title: a.title, detail: a.detail, tone: a.tone,
      onClick: a.to ? () => ctx.go(`org/${d.org.id}/${a.to}${a.query ? `?q=${encodeURIComponent(a.query)}` : ''}`) : null,
    })))));
  }

  const hasLimit = sp.limit != null && sp.limit > 0;
  const over = hasLimit && sp.forecast != null && sp.forecast > sp.limit;
  const spendTone = hasLimit && sp.spent >= sp.limit ? 'bad' : over ? 'warn' : 'accent';
  const hasSeats = seats.purchased != null;
  page.append(h('div', {class: 'np-cols'},
    group('Spending this month', groupActions(button('Budgets and limits', () => ctx.go(`org/${d.org.id}/budgets`), {quiet: true})),
      h('div', {class: 'np-budget-big'},
        h('div', {class: 'np-figure'},
          h('span', {class: 'np-figure-value', text: money(sp.spent ?? 0)}),
          h('span', {class: 'np-figure-sub', text: hasLimit ? `of ${money(sp.limit)} · ${sp.mode === 'hard' ? 'stops at the limit' : 'alert only'} · ${sp.daysLeft} days left` : 'No limit is set, so nothing stops or alerts.'})),
        hasLimit ? meter(sp.spent / sp.limit, {tall: true, tone: spendTone, ghost: sp.forecast != null ? sp.forecast / sp.limit : null, marks: [{at: 0.5}, {at: 0.75}, {at: 0.9}], label: 'Spend against the limit'}) : null,
        sp.forecast != null ? h('span', {class: 'np-small ' + (over ? 'np-tone-warn' : 'np-faint'), style: over ? {color: 'var(--tone-text)'} : null, text: `At this pace the month ends at ${money(sp.forecast)}.`}) : null)),
    group('Seats', groupActions(button('People and seats', () => ctx.go(`org/${d.org.id}/people`), {quiet: true})),
      h('div', {class: 'np-budget-big'},
        h('div', {class: 'np-figure'},
          h('span', {class: 'np-figure-value', text: hasSeats ? `${fmt.num(seats.assigned)} of ${fmt.num(seats.purchased)}` : fmt.num(seats.assigned ?? 0)}),
          h('span', {class: 'np-figure-sub', text: hasSeats ? `${fmt.num(Math.max(0, seats.purchased - seats.assigned - (seats.pending || 0)))} free · ${fmt.num(seats.pending || 0)} invited` : `people · ${fmt.num(seats.pending || 0)} invited`})),
        hasSeats ? meter(seats.assigned / seats.purchased, {tall: true, tone: 'accent', label: 'Seats in use'}) : null,
        h('span', {class: 'np-small np-faint', text: bill.planLabel ? `${bill.planLabel}, ${bill.method === 'invoice' ? 'paid by invoice' : 'paid by card'}.${bill.next ? ` Next invoice ${fmt.date(bill.next)}.` : ''}` : 'This organization has no plan yet.'})))));

  const f = d.fleet, c = f?.counts;
  if (!f || f.telemetry === 'none' || !c?.total) {
    page.append(group('Fleet', groupActions(button('Open the fleet', () => ctx.go(`org/${d.org.id}/fleet`), {quiet: true})), empty('No machines have joined this fleet yet. Make an enrollment token under Fleet to add them.')));
  } else {
    page.append(group('Fleet', groupActions(button('Open the fleet', () => ctx.go(`org/${d.org.id}/fleet`), {quiet: true})),
      h('div', {class: 'np-figures'},
        figure({label: 'Machines online', value: fmt.num(c.online), sub: `of ${fmt.num(c.total)}`}),
        figure({label: 'Working for the fleet', value: fmt.num(c.busy), sub: f.tasks ? `${fmt.num(f.tasks.running)} tasks running` : null}),
        figure({label: 'A person is using them', value: fmt.num(c.person), sub: 'the fleet stepped aside'}),
        f.localShare != null ? figure({label: 'Ran on our own machines', value: fmt.pct(f.localShare), sub: 'of tasks in the last hour'}) : null,
        figure({label: 'Need a look', value: fmt.num((c.fault || 0) + (c.outdated || 0)), tone: c.fault ? 'bad' : c.outdated ? 'warn' : 'ok'}))));
  }

  const activity = d.activity || [];
  page.append(group('Recent changes', activity.length ? h('div', {class: 'np-rows'}, activity.map(a => row({title: a.text, meta: [a.actor ? h('span', {text: a.actor}) : null, h('span', {text: ctx.rel(a.at)})]}))) : empty('No changes recorded yet.')));
}

// ---------------------------------------------------------------------------
// People and seats
// ---------------------------------------------------------------------------
export async function people(ctx, page) {
  let d = await ctx.api(`${base(ctx)}/people`);
  let filter = 'all', q = '', inviting = false, removing = null;
  const manage = can(ctx, 'owner', 'admin');
  const body = h('div', {class: 'np-stack'});
  const teamName = id => d.teams.find(t => t.id === id)?.name || '';
  const unusedFor = m => Date.parse(m.lastActiveAt) < ctx.now() - 30 * 86400e3;

  async function reload() { d = await ctx.api(`${base(ctx)}/people`); draw(); }

  function draw() {
    clear(body);
    const s = d.seats;
    body.append(h('div', {class: 'np-figures'},
      figure({label: 'Seats in use', value: fmt.num(s.assigned), sub: s.purchased != null ? `of ${fmt.num(s.purchased)} bought` : 'no plan yet'}),
      s.purchased != null ? figure({label: 'Free', value: fmt.num(Math.max(0, s.purchased - s.assigned - s.pending))}) : null,
      figure({label: 'Invited, not joined', value: fmt.num(s.pending), sub: 'an invitation holds a seat'}),
      figure({label: 'Not used in 30 days', value: fmt.num(d.unused.count), tone: d.unused.count ? 'warn' : 'ok', sub: d.unused.count && s.price != null ? `${fmt.money(d.unused.count * s.price, 'USD', {whole: true})} a month` : null, onClick: () => { filter = 'unused'; draw(); }})));

    if (d.requests.length && manage) {
      body.append(group('Waiting for a seat', h('div', {class: 'np-rows'}, d.requests.map(rq => row({
        lead: status('attention'), title: `${rq.name} · ${rq.email}`, detail: rq.note, meta: h('span', {text: ctx.rel(rq.createdAt)}),
        actions: [button('Give a seat', async () => { await ctx.api(`${base(ctx)}/seat-requests/${rq.id}`, 'POST', {decision: 'approve'}); ctx.toast(`${rq.name} has a seat.`); reload(); }, {primary: true}), button('Decline', async () => { await ctx.api(`${base(ctx)}/seat-requests/${rq.id}`, 'POST', {decision: 'decline'}); reload(); }, {quiet: true})],
      }))), h('p', {class: 'np-help', text: 'New people wait for approval before they take a seat, so a seat is never added to the invoice by surprise.'})));
    }

    if (inviting) body.append(inviteForm());

    const filters = {all: () => true, admins: m => m.role !== 'member', unused: unusedFor, viewers: m => m.seat === 'viewer'};
    const rows = d.members.filter(filters[filter]).filter(m => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q));
    const list = group('People', groupActions(manage && !inviting ? button('Invite people', () => { inviting = true; draw(); }, {primary: true}) : null),
      h('div', {class: 'np-toolbar'},
        tabs([['all', 'Everyone', d.totalMembers ?? d.members.length], ['admins', 'Owners and admins', d.members.filter(filters.admins).length], ['unused', 'Not used in 30 days', d.members.filter(filters.unused).length], ['viewers', 'View only', d.members.filter(filters.viewers).length]], filter, k => { filter = k; draw(); }),
        h('span', {class: 'np-search'}, icon('search'), input(q, {placeholder: 'Find a person', label: 'Find a person', onInput: v => { q = v.trim().toLowerCase(); draw(); body.querySelector('.np-search input')?.focus(); }}))),
      table([
        {key: 'name', label: 'Person', render: m => h('span', {class: 'np-cell-main'}, h('b', {text: m.name}), h('span', {text: m.email}))},
        {key: 'role', label: 'Role', render: m => (manage && !m.sso ? roleMenu(m) : h('span', {title: ROLE_HELP[m.role], text: ROLE[m.role]}))},
        {key: 'seat', label: 'Seat', render: m => SEAT[m.seat]},
        {key: 'team', label: 'Team', hide: 'narrow', render: m => teamName(m.teamId)},
        {key: 'last', label: 'Last active', hide: 'phone', render: m => h('span', {class: unusedFor(m) ? 'np-tone-warn' : '', style: unusedFor(m) ? {color: 'var(--tone-text)'} : null, text: ctx.rel(m.lastActiveAt)})},
        {key: 'spend', label: 'Spent this month', align: 'right', hide: 'narrow', render: m => fmt.money(m.spend, 'USD')},
        {key: 'x', label: '', align: 'right', render: m => (manage ? (unusedFor(m) && m.seat === 'full'
          ? button('Take the seat back', () => change(m, {seat: 'viewer'}, `${m.name} now has a view-only seat.`, {seat: 'full'}), {quiet: true})
          : m.role === 'owner' ? null : button('Remove', () => { removing = m; draw(); }, {quiet: true})) : null)},
      ], rows, {empty: 'Nobody matches.', rowKey: m => m.userId}),
      d.totalMembers > d.members.length ? h('p', {class: 'np-help', text: `Showing ${d.members.length} of ${fmt.num(d.totalMembers)} people. Search to find someone.`}) : null,
      d.members.some(m => m.sso) ? h('p', {class: 'np-help', text: 'People and groups come from your directory, so roles are changed there.'}) : null);
    body.append(list);

    if (removing) {
      body.append(confirmBox({
        title: `Remove ${removing.name}?`, danger: true, confirm: 'Remove',
        detail: `They lose access now and their machines leave the fleet. The seat stays paid for until ${fmt.date('2026-12-31')}, then you can lower the seat count.`,
        onCancel: () => { removing = null; draw(); },
        onConfirm: async () => { const gone = removing; removing = null; await ctx.api(`${base(ctx)}/members/${gone.userId}`, 'DELETE'); ctx.toast(`${gone.name} was removed.`); reload(); },
      }));
    }

    if (d.invites.length) {
      body.append(group('Invitations', h('div', {class: 'np-rows'}, d.invites.map(inv => row({
        title: inv.email, detail: `${ROLE[inv.role]} · ${SEAT[inv.seat || 'full']} seat · invited by ${inv.invitedBy}`, meta: h('span', {text: `expires ${ctx.rel(inv.expiresAt)}`}),
        actions: manage ? button('Withdraw', async () => { await ctx.api(`${base(ctx)}/invites/${inv.id}`, 'DELETE'); ctx.toast('Invitation withdrawn.'); reload(); }, {quiet: true}) : null,
      })))));
    }
  }

  function roleMenu(m) {
    const b = h('button', {type: 'button', class: 'np-btn np-btn-quiet', 'aria-haspopup': 'menu', text: `${ROLE[m.role]} ▾`});
    b.addEventListener('click', () => {
      const close = ctx.pop(b, [h('div', {class: 'np-menu-label', text: `Role for ${m.name}`}), ...Object.keys(ROLE).map(r => menuItem(ROLE[r], async () => { close(); if (r !== m.role) change(m, {role: r}, `${m.name} is now ${ROLE[r].toLowerCase()}.`, {role: m.role}); }, {detail: ROLE_HELP[r], on: r === m.role}))]);
    });
    return b;
  }

  async function change(m, patch, text, undo) {
    try {
      await ctx.api(`${base(ctx)}/people/${m.userId}`, 'PATCH', patch);
      ctx.toast(text, async () => { await ctx.api(`${base(ctx)}/people/${m.userId}`, 'PATCH', undo); reload(); });
      reload();
    } catch (err) { ctx.toast(err.code === 'last-owner' ? 'An organization needs at least one owner.' : err.message); }
  }

  function inviteForm() {
    let role = 'member', seat = 'full';
    const emails = h('textarea', {class: 'np-input', rows: '3', placeholder: 'name@company.com, one per line or separated by commas', 'aria-label': 'Email addresses'});
    const free = d.seats.purchased != null ? d.seats.purchased - d.seats.assigned - d.seats.pending : null;
    return h('div', {class: 'np-confirm', style: {maxWidth: '640px'}},
      h('div', {class: 'np-confirm-title', text: 'Invite people'}),
      emails,
      h('div', {class: 'np-form'},
        field('Role', select(role, Object.entries(ROLE).filter(([k]) => k !== 'owner'), v => { role = v; }, 'Role')),
        field('Seat', select(seat, [['full', 'Full: runs agents'], ['viewer', 'View only: free']], v => { seat = v; }, 'Seat'))),
      h('p', {class: 'np-confirm-detail', text: free == null ? 'An invitation lasts 14 days.' : free > 0 ? `${fmt.num(free)} seats are free. Each invitation holds one until it is accepted or expires in 14 days.` : `No seats are free.${d.seats.price != null ? ` Each full seat adds ${fmt.money(d.seats.price, 'USD')} a month from the day it is accepted.` : ' Add seats under Billing first.'}`}),
      h('div', {class: 'np-confirm-actions'},
        button('Cancel', () => { inviting = false; draw(); }, {quiet: true}),
        button('Send invitations', async () => {
          const list = emails.value.split(/[\s,;]+/).map(x => x.trim()).filter(x => x.includes('@'));
          if (!list.length) { emails.focus(); return; }
          for (const email of list) await ctx.api(`${base(ctx)}/invites`, 'POST', {email, role, seat});
          inviting = false; ctx.toast(`${list.length} invitation${list.length === 1 ? '' : 's'} sent.`); reload();
        }, {primary: true})));
  }

  clear(page);
  page.append(pageHead('People and seats', {detail: 'Who is in the organization, what they may do, and which seats are paid for.'}));
  page.append(body);
  draw();
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------
const INVOICE = {paid: ['ok', 'Paid'], open: ['info', 'Waiting for payment'], past_due: ['bad', 'Overdue'], void: ['idle', 'Cancelled']};

export async function billing(ctx, page) {
  let d = await ctx.api(`${base(ctx)}/billing`);
  const manage = can(ctx, 'owner', 'billing');
  const money = v => fmt.money(v, d.currency);
  let seatEdit = null, preview = null, editing = false, planEdit = false;
  const body = h('div', {class: 'np-stack'});

  function draw() {
    clear(body);
    const staffAdmin = ctx.org.role === 'staff' && ctx.account.role === 'admin';
    if (planEdit) {
      body.append(planForm(ctx, {
        title: d.plan ? 'Change the plan' : 'Set up a plan', initial: d.plan ? {plan: d.plan, seats: d.seats.purchased, price: d.seats.price != null ? d.seats.price / 100 : '', interval: d.interval || 'month', method: d.method?.kind || 'card'} : {},
        onCancel: () => { planEdit = false; draw(); },
        onSubmit: async plan => { await ctx.api(`/v1/staff/orgs/${ctx.org.id}/plan`, 'PUT', plan); planEdit = false; ctx.toast('Plan saved.'); d = await ctx.api(`${base(ctx)}/billing`); draw(); },
      }));
      return;
    }
    if (!d.plan) {
      body.append(notice('This organization has no plan yet. Nekko Labs sets one up with you: write to hello@nekkoagent.com.', 'info', staffAdmin ? button('Set up a plan', () => { planEdit = true; draw(); }, {primary: true}) : null));
      return;
    }
    if (d.status === 'past_due') body.append(notice('The last payment did not go through. Cloud models stay on for 7 days while we retry; your own machines are never affected.', 'bad'));
    const m = d.method || {kind: 'card'};
    body.append(h('div', {class: 'np-cols'},
      group('Plan',
        facts([
          ['Plan', `${d.planLabel}${d.interval ? `, billed by the ${d.interval}` : ''}`],
          ['Seats', `${fmt.num(d.seats.assigned)} in use of ${fmt.num(d.seats.purchased)}${d.seats.price != null ? ` at ${money(d.seats.price)} each a month` : ''}`],
          d.contract ? ['Contract', [d.contract.term, d.contract.renews ? `renews ${fmt.date(d.contract.renews)}` : null].filter(Boolean).join(', ')] : null,
          d.contract?.trueUp ? ['More seats', d.contract.trueUp] : null,
          d.credits?.balance ? ['Credit', `${money(d.credits.balance)}${d.credits.expires ? ` until ${fmt.date(d.credits.expires)}` : ''}. ${d.credits.covers || 'Covers cloud usage, not seats.'}`] : null,
        ]),
        manage && seatEdit == null ? h('div', {class: 'np-inline'}, button('Change seats', () => { seatEdit = d.seats.purchased; preview = null; draw(); }), staffAdmin ? button('Change the plan', () => { planEdit = true; draw(); }, {quiet: true}) : null) : null,
        seatEdit != null ? seatForm() : null),
      group('Next invoice', d.next ? [
        h('div', {class: 'np-figure'}, h('span', {class: 'np-figure-value', text: money(d.next.amount)}), h('span', {class: 'np-figure-sub', text: `on ${fmt.date(d.next.date)}, if nothing changes`})),
        h('div', {class: 'np-rows'}, (d.next.lines || []).map(l => row({title: l.label, detail: l.note, meta: h('span', {text: l.amount ? money(l.amount) : ''})}))),
      ] : empty('Nothing is due yet.'))));

    body.append(h('div', {class: 'np-cols'},
      group('How you pay',
        m.kind === 'card'
          ? facts(m.last4 ? [['Card', `${m.brand} ending ${m.last4}`], ['Expires', m.exp]] : [['Method', 'Card, not added yet']])
          : facts([['Method', `Invoice${m.terms ? `, ${m.terms}` : ''}`], ['Purchase order', m.po || 'Not given'], ['Invoices go to', m.contact || 'Not given']]),
        manage ? h('div', {class: 'np-inline'}, button(m.kind === 'card' ? 'Change card' : 'Change the purchase order', () => ctx.toast('Payment details are changed on the secure billing page.'))) : null),
      group('Billing details', groupActions(manage && !editing ? button('Edit', () => { editing = true; draw(); }, {quiet: true}) : null),
        editing ? detailsForm() : facts([['Name on invoices', d.details?.name || 'Not given'], ['Send to', d.details?.email || 'Not given'], ['Tax ID', d.details?.taxId || 'Not given'], ['Address', d.details?.address || 'Not given']]))));

    body.append(group('Invoices', table([
      {key: 'number', label: 'Invoice', mono: true},
      {key: 'date', label: 'Date', render: i => fmt.date(i.date)},
      {key: 'amount', label: 'Amount', align: 'right', render: i => money(i.amount)},
      {key: 'status', label: 'Status', render: i => h('span', {class: 'np-cell-main'}, status(...INVOICE[i.status]), i.status !== 'paid' ? h('span', {text: `due ${fmt.date(i.dueDate)}`}) : null)},
      {key: 'x', label: '', align: 'right', render: i => button('PDF', () => ctx.toast(`${i.number} is downloading.`), {quiet: true, icon: 'download'})},
    ], d.invoices, {empty: 'No invoices yet.'})));
  }

  function seatForm() {
    const count = input(seatEdit, {type: 'number', min: Math.max(d.seats.minimum, d.seats.assigned), label: 'Number of seats', onInput: async v => {
      seatEdit = Number(v) || d.seats.purchased;
      try { preview = (await ctx.api(`${base(ctx)}/billing/seats`, 'POST', {seats: seatEdit})).preview; } catch (err) { preview = {error: err.code}; }
      drawPreview();
    }});
    const out = h('p', {class: 'np-confirm-detail'});
    const apply = button('Confirm', async () => {
      await ctx.api(`${base(ctx)}/billing/seats`, 'POST', {seats: seatEdit, confirm: true});
      ctx.toast(`Seats set to ${fmt.num(seatEdit)}.`); seatEdit = null; d = await ctx.api(`${base(ctx)}/billing`); draw();
    }, {primary: true, disabled: true});
    function drawPreview() {
      apply.disabled = !preview || preview.error || preview.delta === 0;
      out.textContent = !preview ? `You have ${fmt.num(d.seats.purchased)} seats. The fewest you can have is ${fmt.num(Math.max(d.seats.minimum, d.seats.assigned))}: ${fmt.num(d.seats.assigned)} are in use.`
        : preview.error ? `That is fewer than the ${fmt.num(d.seats.assigned)} seats in use. Take seats back from people first.`
        : preview.delta === 0 ? 'No change.'
        : `${preview.note} ${preview.dueNow ? `${money(preview.dueNow)} is charged today. ` : ''}The next full invoice is ${money(preview.nextInvoice)} for seats.`;
    }
    drawPreview();
    return h('div', {class: 'np-confirm'}, h('div', {class: 'np-confirm-title', text: 'Change seats'}), field('Seats', count), out,
      h('div', {class: 'np-confirm-actions'}, button('Cancel', () => { seatEdit = null; draw(); }, {quiet: true}), apply));
  }

  function detailsForm() {
    const v = {...(d.details || {})};
    const f = (label, key, o = {}) => field(label, input(v[key], {label, onInput: x => { v[key] = x; }, ...o}));
    return h('div', {class: 'np-stack'},
      h('div', {class: 'np-form'}, f('Name on invoices', 'name'), f('Send invoices to', 'email', {type: 'email'}), f('Tax ID', 'taxId'), f('Address', 'address')),
      h('div', {class: 'np-inline'}, button('Save', async () => { await ctx.api(`${base(ctx)}/billing/details`, 'PUT', v); d.details = v; editing = false; ctx.toast('Billing details saved.'); draw(); }, {primary: true}), button('Cancel', () => { editing = false; draw(); }, {quiet: true})));
  }

  clear(page);
  page.append(pageHead('Billing', {detail: 'The plan, how it is paid, and every invoice.'}));
  page.append(body);
  draw();
}

// ---------------------------------------------------------------------------
// Budgets and limits
// ---------------------------------------------------------------------------
const AT_CAP = [
  ['local', 'Switch to our own machines', 'Work keeps going on local models. Nothing more is spent.'],
  ['ask', 'Ask an admin', 'The person sees why it stopped and can ask for more. Admins get one email a day.'],
  ['block', 'Stop cloud work', 'Tasks that need a cloud model wait until next month or a higher limit.'],
];
const MODE = [['hard', 'Stop at the limit'], ['alert', 'Alert only']];

export async function budgets(ctx, page) {
  let d = await ctx.api(`${base(ctx)}/budgets`);
  const manage = can(ctx, 'owner', 'admin', 'billing');
  const money = v => fmt.money(v, d.currency, {whole: true});
  const body = h('div', {class: 'np-stack'});
  let editingOrg = false;

  const save = async (patch, text) => { d = {...d, ...(await ctx.api(`${base(ctx)}/budgets`, 'PUT', patch))}; if (text) ctx.toast(text); draw(); };
  const toneFor = (spent, limit, forecast) => (limit == null ? 'idle' : spent >= limit ? 'bad' : (forecast ?? spent) > limit || spent / limit >= 0.9 ? 'warn' : 'accent');

  function draw() {
    clear(body);
    const o = d.org;
    const hasLimit = o.limit != null && o.limit > 0;
    const used = hasLimit ? o.spent / o.limit : 0;
    const next = hasLimit ? o.thresholds.find(t => t / 100 > used) : null;
    const end = new Date(d.period.end), start = new Date(d.period.start);
    const monthName = new Intl.DateTimeFormat('en', {month: 'long', timeZone: 'UTC'}).format(start);
    const elapsed = Math.max(1, end.getUTCDate() - d.period.daysLeft);
    const dayRate = o.spent / elapsed;
    const reachDay = hasLimit && o.forecast > o.limit && dayRate > 0 ? Math.min(end.getUTCDate(), Math.ceil(o.limit / dayRate)) : null;

    if (d.requests.length && manage) {
      body.append(group('Asking for more', h('div', {class: 'np-rows'}, d.requests.map(rq => row({
        lead: status('attention'), title: `${rq.name} asks for ${money(rq.amount)} more this month`, detail: rq.reason, meta: h('span', {text: ctx.rel(rq.createdAt)}),
        actions: [button('Approve', async () => { await ctx.api(`${base(ctx)}/budget-requests/${rq.id}`, 'POST', {decision: 'approve'}); ctx.toast(`${rq.name} can spend ${money(rq.amount)} more this month.`); d = await ctx.api(`${base(ctx)}/budgets`); draw(); }, {primary: true}),
          button('Decline', async () => { await ctx.api(`${base(ctx)}/budget-requests/${rq.id}`, 'POST', {decision: 'decline'}); d = await ctx.api(`${base(ctx)}/budgets`); draw(); }, {quiet: true})],
      })))));
    }

    body.append(group('Organization', groupActions(manage && !editingOrg ? button(d.org.limit ? 'Change the limit' : 'Set a limit', () => { editingOrg = true; draw(); }, {quiet: true}) : null),
      h('div', {class: 'np-cols is-wide-left'},
        h('div', {class: 'np-budget-big'},
          h('div', {class: 'np-figure'},
            h('span', {class: 'np-figure-value', text: hasLimit ? `${money(o.spent)} of ${money(o.limit)}` : money(o.spent)}),
            h('span', {class: 'np-figure-sub', text: hasLimit ? `${fmt.pct(used)} used · ${d.period.daysLeft} days left in ${monthName}` : `spent in ${monthName}. No limit is set, so nothing stops or alerts.`})),
          hasLimit ? meter(used, {tall: true, tone: toneFor(o.spent, o.limit, o.forecast), ghost: o.forecast != null ? o.forecast / o.limit : null, marks: o.thresholds.filter(t => t < 100).map(t => ({at: t / 100, label: `Alert at ${t}%`})), label: 'Organization spend against its limit'}) : null,
          hasLimit ? scale([[0, '0'], ...o.thresholds.filter(t => t <= 80).map(t => [t / 100, `${t}%`]), [1, money(o.limit)]]) : null,
          o.forecast != null ? h('span', {class: 'np-small ' + (reachDay ? 'np-tone-warn' : 'np-faint'), style: reachDay ? {color: 'var(--tone-text)'} : null,
            text: reachDay ? `At this pace the limit is reached on ${reachDay} ${monthName}. The month would end at ${money(o.forecast)}.` : `At this pace the month ends at ${money(o.forecast)}${hasLimit ? ', inside the limit' : ''}.`}) : null,
          next ? h('span', {class: 'np-small np-faint', text: `Next alert at ${next}% (${money((o.limit * next) / 100)}).`}) : null,
          editingOrg ? orgLimitForm(o) : null),
        h('div', {class: 'np-stack'},
          h('div', null,
            h('div', {class: 'np-sub', style: {marginTop: 0}, text: 'When the limit is reached'}),
            h('div', {class: 'np-choice', role: 'radiogroup', 'aria-label': 'When the limit is reached'},
              o.mode === 'alert' ? h('p', {class: 'np-help', text: 'Nothing stops: this limit only sends alerts. Spending can go past it.'}) : AT_CAP.map(([key, title, detail]) => h('button', {
                type: 'button', role: 'radio', 'aria-checked': o.atCap === key ? 'true' : 'false', class: 'np-choice-item' + (o.atCap === key ? ' is-on' : ''), disabled: !manage,
                onclick: () => o.atCap !== key && save({org: {atCap: key}}, `At the limit: ${title.toLowerCase()}.`),
              }, h('span', {class: 'np-choice-radio'}), h('span', {class: 'np-choice-text'}, h('b', {text: title}), h('span', {text: detail})))))),
          row({title: 'Stop at the limit', detail: o.mode === 'hard' ? 'On. Spending stops within about a minute of the limit.' : 'Off. You are told, but nothing stops.', actions: toggle(o.mode === 'hard', v => save({org: {mode: v ? 'hard' : 'alert'}}, v ? 'The organization limit now stops spending.' : 'The organization limit now only alerts.'), 'Stop at the limit')})))));

    body.append(group('What the limit covers',
      facts([
        ['Counts', d.enforcement.covers.join('. ') + '.'],
        ['Does not count', d.enforcement.excludes.join('. ') + '.'],
        ['How fast it acts', `Spend is checked before each task and totals settle within ${d.enforcement.lagSeconds} seconds, so a task already running can finish past the limit.`],
        ['Who is told', `${d.notify.roles.map(r => ROLE_PLURAL[r]).join(' and ')}${d.notify.emails.length ? `, ${d.notify.emails.join(', ')}` : ''}${d.notify.webhook ? ', and a signed webhook' : ''}.`],
      ])));

    const teamRows = h('div');
    for (const t of d.teams) {
      teamRows.append(h('div', {class: 'np-budget'},
        h('span', {class: 'np-budget-name'}, h('b', {text: t.name}), h('span', {text: `${fmt.num(t.members)} people`})),
        t.limit != null ? meter(t.spent / t.limit, {tone: toneFor(t.spent, t.limit), label: `${t.name} spend`}) : h('span', {class: 'np-small np-faint', text: 'No limit of its own. The organization limit still applies.'}),
        h('span', {class: 'np-budget-nums', text: t.limit != null ? `${money(t.spent)} of ${money(t.limit)}` : money(t.spent)}),
        manage ? limitControl(t.limit, t.mode, (limit, mode) => save({teams: [{id: t.id, limit, mode}]}, `${t.name}: ${limit == null ? 'no limit of its own' : `${money(limit)}, ${mode === 'hard' ? 'stops' : 'alert only'}`}.`)) : h('span', {class: 'np-small np-faint', text: t.limit == null ? '' : t.mode === 'hard' ? 'Stops' : 'Alert only'})));
    }
    body.append(group('Teams', teamRows, h('p', {class: 'np-help', text: 'A task counts toward its person, their team and the organization. Whichever limit is reached first acts.'})));

    const memberRows = h('div');
    for (const p of d.members) {
      memberRows.append(h('div', {class: 'np-budget'},
        h('span', {class: 'np-budget-name'}, h('b', {text: p.name}), h('span', {text: `${d.teamsList?.find(t => t.id === p.teamId)?.name || ''}${p.own ? ' · own limit' : ''}`})),
        p.limit != null ? meter(p.spent / p.limit, {tone: toneFor(p.spent, p.limit), label: `${p.name} spend`}) : h('span', {class: 'np-small np-faint', text: 'No limit of their own.'}),
        h('span', {class: 'np-budget-nums', text: p.limit != null ? `${fmt.money(p.spent, d.currency)} of ${fmt.money(p.limit, d.currency, {whole: true})}` : fmt.money(p.spent, d.currency)}),
        manage ? limitControl(p.limit, 'hard', limit => save({members: [{userId: p.userId, limit, own: limit != null}]}, `${p.name}: ${limit == null ? 'back to the default' : fmt.money(limit, d.currency, {whole: true})}.`), true) : null));
    }
    body.append(group('People', groupActions(h('span', {class: 'np-small np-faint', text: d.memberDefault?.limit != null ? `Default for each person: ${fmt.money(d.memberDefault.limit, d.currency, {whole: true})} a month, then they can ask an admin` : 'No default limit for each person'})), memberRows,
      h('p', {class: 'np-help', text: 'The eight people who spent most this month.'})));

    body.append(group('Changes to limits', h('div', {class: 'np-rows'}, d.history.map(x => row({title: x.change, detail: `${x.from} → ${x.to}`, meta: [h('span', {text: x.actor}), h('span', {text: ctx.rel(x.at)})]})))));
  }

  function orgLimitForm(o) {
    let value = (o.limit ?? 0) / 100;
    const box = input(value, {type: 'number', min: 0, step: 100, label: 'Organization limit in dollars', onInput: v => { value = Number(v); }});
    return h('div', {class: 'np-confirm'}, h('div', {class: 'np-confirm-title', text: 'Organization limit for a month'}), field('Dollars', box),
      h('p', {class: 'np-confirm-detail', text: `Spent so far: ${money(o.spent)}. A limit below that stops cloud work at once.`}),
      h('div', {class: 'np-confirm-actions'}, button('Cancel', () => { editingOrg = false; draw(); }, {quiet: true}),
        button('Save', () => { editingOrg = false; save({org: {limit: Math.round(value * 100)}}, `Organization limit: ${money(Math.round(value * 100))}.`); }, {primary: true})));
  }

  /** A small menu for one row's limit. */
  function limitControl(limit, mode, onSet, personal) {
    const b = h('button', {type: 'button', class: 'np-btn np-btn-quiet', 'aria-haspopup': 'menu', text: limit == null ? 'Set a limit ▾' : (personal ? 'Change ▾' : `${mode === 'hard' ? 'Stops' : 'Alert only'} ▾`)});
    b.addEventListener('click', () => {
      const amount = input(limit != null ? limit / 100 : '', {type: 'number', min: 0, step: 50, placeholder: 'Dollars a month', label: 'Limit in dollars'});
      let m = mode || 'hard';
      const close = ctx.pop(b, [
        h('div', {class: 'np-menu-label', text: 'Limit for a month'}), h('div', {style: {padding: '0 8px 8px'}}, amount),
        personal ? null : h('div', {style: {padding: '0 8px 8px'}}, select(m, MODE, v => { m = v; }, 'What the limit does')),
        h('div', {class: 'np-inline', style: {padding: '0 8px 8px', justifyContent: 'flex-end'}},
          limit != null ? button(personal ? 'Use the default' : 'Remove', () => { close(); onSet(null, m); }, {quiet: true}) : null,
          button('Save', () => { const v = Number(amount.value); if (!(v >= 0) || amount.value === '') { amount.focus(); return; } close(); onSet(Math.round(v * 100), m); }, {primary: true})),
      ], {role: 'dialog'});
      amount.focus();
    });
    return b;
  }

  clear(page);
  page.append(pageHead('Budgets and limits', {detail: 'How much the organization, a team or a person may spend on cloud models and cloud machines in a month, and what happens at the limit.'}));
  page.append(body);
  draw();
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------
export async function usage(ctx, page) {
  const d = await ctx.api(`${base(ctx)}/usage?days=30`);
  const money = v => fmt.money(v, d.currency, {whole: true});
  const total = d.cloudCost.reduce((a, b) => a + b, 0);
  const local = d.localTasks.reduce((a, b) => a + b, 0), cloud = d.cloudTasks.reduce((a, b) => a + b, 0);
  clear(page);
  page.append(pageHead('Usage', {detail: 'The last 30 days: what ran where, and what it cost.'}));
  page.append(h('div', {class: 'np-figures'},
    figure({label: 'Cloud spend', value: money(total), series: d.cloudCost}),
    figure({label: 'Tasks', value: fmt.compact(local + cloud), sub: `${fmt.compact(local)} on our machines, ${fmt.compact(cloud)} in the cloud`}),
    local + cloud > 0 ? figure({label: 'Ran on our own machines', value: fmt.pct(d.localShare)}) : null,
    d.avoided?.amount != null ? figure({label: 'Cloud spend avoided', value: money(d.avoided.amount), sub: 'an estimate'}) : null));
  page.append(group('Tasks by day',
    local + cloud === 0 ? empty('Nothing has run in this period yet. Usage appears once Nekko Agent reports it for this organization.') : stackedBars([{key: 'local', label: 'Our machines', tone: 'ok', values: d.localTasks}, {key: 'cloud', label: 'Cloud models', tone: 'accent', values: d.cloudTasks}], d.days.map(fmt.day), {h: 180, label: 'Tasks by day, local and cloud'}),
    d.avoided?.basis ? h('p', {class: 'np-help', text: d.avoided.basis}) : null));
  page.append(h('div', {class: 'np-cols'},
    group('Cloud spend by model', table([
      {key: 'model', label: 'Model'}, {key: 'cost', label: 'Spend', align: 'right', render: r => money(r.cost)}, {key: 'share', label: 'Share', align: 'right', render: r => fmt.pct(r.share)},
    ], d.byModel || [], {empty: 'No cloud spend in this period.', rowKey: r => r.model})),
    h('div', {class: 'np-stack'},
      group('By team', table([{key: 'name', label: 'Team'}, {key: 'members', label: 'People', align: 'right', render: r => fmt.num(r.members)}, {key: 'cost', label: 'Spend', align: 'right', render: r => money(r.cost)}], d.byTeam || [], {empty: 'No teams yet.', rowKey: r => r.name})),
      d.localModels?.length ? group('Models on our machines', splitBar(d.localModels.map((m, i) => ({label: m.model, value: m.tasks, tone: ['ok', 'info', 'idle'][i % 3]})))) : null)));
  if (total > 0) page.append(group('Cloud spend by day', lines([{label: 'Cloud spend', tone: 'accent', values: d.cloudCost, area: true}], d.days.map(fmt.day), {h: 140, format: v => fmt.money(v, d.currency, {whole: true}), label: 'Cloud spend by day'})));
}

// ---------------------------------------------------------------------------
// Security and sign-in
// ---------------------------------------------------------------------------
export async function security(ctx, page) {
  const [d, act] = await Promise.all([ctx.api(`${base(ctx)}/security`), ctx.api(`${base(ctx)}/console`).then(c => ({rows: c.activity || []})).catch(() => ({rows: []}))]);
  const onOff = s => (s.state === 'on' ? status('ok', 'On') : status('off', 'Off'));
  clear(page);
  page.append(pageHead('Security and sign-in', {detail: 'How people get in, and the rules that travel with their work.'}));
  if (!d.available) page.append(notice('Single sign-on, directory sync and model rules come with Enterprise.', 'info'));
  page.append(h('div', {class: 'np-cols'},
    group('Sign-in', h('div', {class: 'np-rows'},
      row({title: 'Single sign-on', detail: d.sso?.state === 'on' ? `${d.sso.provider}${d.sso.enforced ? ', required for everyone' : ''}` : 'People sign in with an emailed code.', meta: onOff(d.sso || {})}),
      row({title: 'Directory sync', detail: d.scim?.state === 'on' ? `${d.scim.groups} groups, last synced ${ctx.rel(d.scim.lastSyncAt)}` : 'People are added by invitation.', meta: onOff(d.scim || {})}),
      ...(d.domains || []).map(dm => row({title: dm.name, detail: dm.autoJoin ? 'People with this address ask to join, and wait for a seat.' : 'Verified.', meta: status(dm.verified ? 'ok' : 'warn', dm.verified ? 'Verified' : 'Not verified')})))),
    group('Rules', facts([['Models people may use', d.policies?.models || 'Any model'], ['Data rule', d.policies?.dataRule || 'None'], d.policies?.retention ? ['Activity is kept', d.policies.retention] : null]))));
  const rows = act.rows || [];
  page.append(group('Activity', rows.length ? h('div', {class: 'np-rows'}, rows.map(a => row({title: a.text || a.action, meta: [h('span', {text: a.actor || a.actorEmail || ''}), h('span', {text: ctx.rel(a.at || a.createdAt)})]}))) : empty('No changes recorded yet.')));
}

// ---------------------------------------------------------------------------
// A personal account: one person, their plan, their own limit and machines
// ---------------------------------------------------------------------------
export async function personal(ctx, page) {
  const a = ctx.account;
  clear(page);
  page.append(pageHead('Personal account', {detail: a.email}));
  page.append(h('div', {class: 'np-cols'},
    group('Plan', facts([['Plan', {free: 'Free', pro: 'Pro', team: 'Enterprise'}[a.plan] || 'Free'], ['Billing', h('a', {href: '/account', text: 'Plan, payment and invoices'})]]),
      h('p', {class: 'np-help', text: 'A seat in a paying organization replaces a personal plan while you hold it.'})),
    group('Organizations', h('p', {class: 'np-help', text: 'Use the switcher at the top of the menu to open an organization you belong to.'}))));
}

export {tag};

// ---------------------------------------------------------------------------
// A new organization
// ---------------------------------------------------------------------------
const PLAN_CHOICES = [['teams', 'Teams'], ['enterprise', 'Enterprise']];

export async function createOrg(ctx, page) {
  let name = '';
  const problem = h('div');
  const box = input('', {placeholder: 'Acme Robotics', label: 'Organization name', onInput: v => { name = v; }});
  const create = async () => {
    clear(problem);
    if (!name.trim()) { box.focus(); return; }
    try {
      const o = await ctx.api('/v1/orgs', 'POST', {name: name.trim()});
      ctx.addOrg({...o, planLabel: o.planLabel || 'No plan yet'});
      ctx.toast(`${o.name} is ready. You are its owner.`);
      ctx.go(`org/${o.id}/overview`);
    } catch (err) {
      problem.append(notice({
        'org-limit': 'You are in as many organizations as one account can be.',
        'plan-required': 'Creating an organization needs a paid plan on your own account.',
        'orgs-not-available': 'Organizations are not open to this account yet.',
      }[err.code] || (err.status === 404 ? 'Organizations are not switched on yet.' : err.message || 'That did not work.'), 'bad'));
    }
  };
  box.addEventListener('keydown', e => { if (e.key === 'Enter') create(); });
  clear(page);
  page.append(pageHead('New organization', {detail: 'An organization holds people, a plan and a fleet. You become its owner.'}));
  page.append(h('div', {class: 'np-stack', style: {maxWidth: '480px'}},
    field('Name', box), problem,
    h('div', {class: 'np-inline'}, button('Create', create, {primary: true}), button('Cancel', () => ctx.go('me'), {quiet: true})),
    h('p', {class: 'np-help', text: 'This does not start a plan, charge anything or share any machine. People, seats and limits come next.'})));
  box.focus();
}

/**
 * The plan form Nekko Labs admins use to set a customer up by hand: the plan,
 * seats, what a seat costs and how it is paid. No price is built in anywhere.
 */
export function planForm(ctx, {title, withOwner, initial = {}, onSubmit, onCancel}) {
  const v = {name: '', ownerEmail: '', plan: 'teams', seats: 5, price: '', interval: 'month', method: 'card', netDays: 30, ...initial};
  const problem = h('div');
  const num = (key, label, o = {}) => field(label, input(v[key], {type: 'number', min: 0, label, onInput: x => { v[key] = x; }, ...o}));
  const text = (key, label, o = {}) => field(label, input(v[key], {label, onInput: x => { v[key] = x; }, ...o}));
  const submit = async () => {
    clear(problem);
    const seats = Number(v.seats);
    if (withOwner && (!String(v.name).trim() || !String(v.ownerEmail).includes('@'))) { problem.append(notice('Give the organization a name and the email of an owner who already has an account.', 'bad')); return; }
    if (!(seats >= 1)) { problem.append(notice('A plan needs at least one seat.', 'bad')); return; }
    const body = {plan: v.plan, seats, interval: v.interval, method: v.method, ...(v.price !== '' ? {seatPriceCents: Math.round(Number(v.price) * 100)} : {}), ...(v.method === 'invoice' ? {netDays: Number(v.netDays) || 30} : {}), ...(withOwner ? {name: String(v.name).trim(), ownerEmail: String(v.ownerEmail).trim().toLowerCase()} : {})};
    try { await onSubmit(body); } catch (err) {
      problem.append(notice({'owner-not-found': 'Nobody has an account with that email yet. They sign in once first.', 'forbidden': 'Only a Nekko Labs admin can set a plan.'}[err.code] || err.message || 'That did not work.', 'bad'));
    }
  };
  return h('div', {class: 'np-confirm', style: {maxWidth: '640px'}},
    h('div', {class: 'np-confirm-title', text: title}),
    h('div', {class: 'np-form'},
      withOwner ? text('name', 'Organization name', {placeholder: 'Acme Robotics'}) : null,
      withOwner ? text('ownerEmail', 'Owner\'s email', {type: 'email', placeholder: 'owner@company.com'}) : null,
      field('Plan', select(v.plan, PLAN_CHOICES, x => { v.plan = x; }, 'Plan')),
      num('seats', 'Seats', {min: 1}),
      num('price', 'Price of a seat a month, in dollars', {step: 1, placeholder: 'Leave empty if not agreed yet'}),
      field('Billed by the', select(v.interval, [['month', 'Month'], ['year', 'Year']], x => { v.interval = x; }, 'Billing interval')),
      field('Paid by', select(v.method, [['card', 'Card'], ['invoice', 'Invoice']], x => { v.method = x; }, 'How it is paid')),
      num('netDays', 'Days to pay an invoice', {min: 0, max: 120})),
    problem,
    h('p', {class: 'np-confirm-detail', text: 'This is recorded in the audit log with the old and new values. It does not charge anything: invoices come from the billing provider.'}),
    h('div', {class: 'np-confirm-actions'}, button('Cancel', onCancel, {quiet: true}), button('Save', submit, {primary: true})));
}
