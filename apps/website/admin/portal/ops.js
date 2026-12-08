/**
 * Staff views: what the Nekko Labs team watches. Monitors first, queues second.
 * Product analytics stay in PostHog; nothing here repeats them.
 */
import {
  h, clear, fmt, status, tag, button, tabs, chips, pageHead, group, groupActions, row, empty, notice, facts, figure,
  table, meter, stackedBars, splitBar, select, input, icon, menuItem, outLink,
} from './ui.js';
import {planForm} from './org.js';

const TONE_WORD = {bad: 'Act now', warn: 'Look at this', info: 'For your information'};
const PLAN = {free: 'Free', pro: 'Pro', teams: 'Teams', enterprise: 'Enterprise', team: 'Enterprise'};

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export async function overview(ctx, page) {
  const data = await ctx.api('/v1/staff/monitors');
  clear(page);
  page.append(pageHead('Overview', {
    detail: `${new Intl.DateTimeFormat('en', {weekday: 'long', day: 'numeric', month: 'long'}).format(new Date(ctx.now()))}. Updated ${ctx.rel(data.generatedAt)}.`,
    actions: button('Refresh', () => ctx.go(ctx.path), {icon: 'refresh', quiet: true}),
  }));

  const attn = h('div', {class: 'np-attn'});
  for (const a of data.attention) {
    attn.append(row({
      lead: status(a.tone), title: a.title, detail: a.detail, tone: a.tone,
      meta: h('span', {class: 'np-faint', text: TONE_WORD[a.tone] || ''}),
      onClick: a.to ? () => ctx.go(a.to) : null,
    }));
  }
  page.append(group('Needs attention', data.attention.length ? attn : empty('Nothing needs you right now.')));

  for (const g of data.groups) {
    const figs = h('div', {class: 'np-figures'});
    for (const m of g.monitors) {
      figs.append(figure({
        label: m.label, value: fmt.value(m.value, m.unit, data.currency), delta: m.delta, tone: m.tone, sub: m.sub, series: m.series,
        onClick: g.to ? () => ctx.go(g.to) : null,
      }));
    }
    page.append(group(g.title, groupActions(g.to ? button('Open', () => ctx.go(g.to), {quiet: true, icon: 'arrow-up-right'}) : null), figs));
  }
}

// ---------------------------------------------------------------------------
// Customers: who pays, what they cost, who is at risk
// ---------------------------------------------------------------------------
const HEALTH = {good: ['ok', 'Healthy'], watch: ['warn', 'Watch'], risk: ['bad', 'At risk'], new: ['idle', 'Too new to tell']};
const PAYMENT = {ok: ['ok', 'Paid'], past_due: ['bad', 'Payment failed'], invoice: ['info', 'Pays by invoice'], trial: ['idle', 'Trial']};

export async function customers(ctx, page) {
  const data = await ctx.api('/v1/staff/customers');
  let filter = ctx.query.get('show') || 'all';
  let sort = {key: 'mrr', dir: 'desc'};
  let q = '';
  const body = h('div', {class: 'np-stack'});

  const filters = {
    all: () => true,
    risk: r => r.health.band === 'risk' || r.health.band === 'watch',
    cost: r => r.mrr > 0 && r.cost > r.mrr,
    org: r => r.kind === 'org',
    person: r => r.kind === 'person',
  };

  function draw() {
    clear(body);
    const count = k => data.rows.filter(filters[k]).length;
    let rows = data.rows.filter(filters[filter]).filter(r => !q || r.name.toLowerCase().includes(q) || (r.owner || '').toLowerCase().includes(q));
    const val = r => ({name: r.name.toLowerCase(), mrr: r.mrr, cost: r.cost, margin: r.margin ?? -9, machines: r.machines, seats: r.seats?.assigned ?? 0, trend: r.costTrend}[sort.key]);
    rows = rows.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * (sort.dir === 'asc' ? 1 : -1));
    body.append(h('div', {class: 'np-toolbar'},
      tabs([['all', 'All', count('all')], ['risk', 'Needs a look', count('risk')], ['cost', 'Below cost', count('cost')], ['org', 'Organizations', count('org')], ['person', 'Individuals', count('person')]], filter, k => { filter = k; draw(); }),
      h('span', {class: 'np-search'}, icon('search'), input(q, {placeholder: 'Find a customer', label: 'Find a customer', onInput: v => { q = v.trim().toLowerCase(); draw(); body.querySelector('.np-search input')?.focus(); }}))));
    body.append(table([
      {key: 'name', label: 'Customer', sort: true, render: r => h('span', {class: 'np-cell-main'}, h('b', {text: r.name}), h('span', {text: `${PLAN[r.plan] || r.plan}${r.kind === 'person' ? ' · individual' : ''}`}))},
      {key: 'seats', label: 'Seats', align: 'right', sort: true, hide: 'narrow', render: r => (r.seats ? `${fmt.num(r.seats.assigned)} / ${fmt.num(r.seats.purchased)}` : '')},
      {key: 'mrr', label: 'Pays a month', align: 'right', sort: true, render: r => fmt.money(r.mrr, data.currency, {whole: true})},
      {key: 'cost', label: 'Costs us', align: 'right', sort: true, render: r => fmt.money(r.cost, data.currency, {whole: true})},
      {key: 'margin', label: 'Margin', align: 'right', sort: true, render: r => (r.margin == null ? '' : h('span', {class: r.margin < 0 ? 'np-tone-bad' : r.margin < 0.3 ? 'np-tone-warn' : '', style: r.margin < 0.3 ? {color: 'var(--tone-text)'} : null, text: fmt.pct(r.margin)}))},
      {key: 'trend', label: 'Cost, 30 days', align: 'right', sort: true, hide: 'narrow', render: r => h('span', {class: r.costTrend > 0.25 ? 'np-tone-warn' : 'np-faint', style: r.costTrend > 0.25 ? {color: 'var(--tone-text)'} : null, text: `${r.costTrend > 0 ? '+' : ''}${fmt.pct(r.costTrend)}`})},
      {key: 'machines', label: 'Machines', align: 'right', sort: true, hide: 'narrow', render: r => fmt.num(r.machines)},
      {key: 'payment', label: 'Payment', hide: 'phone', render: r => status(...PAYMENT[r.payment])},
      {key: 'health', label: 'Health', render: r => h('span', {class: 'np-cell-main'}, status(...HEALTH[r.health.band]), r.health.factors[0] ? h('span', {text: r.health.factors[0]}) : null)},
    ], rows, {
      sort, onSort: k => { sort = {key: k, dir: sort.key === k && sort.dir === 'desc' ? 'asc' : 'desc'}; draw(); },
      onRow: r => (r.kind === 'org' ? ctx.go(`org/${r.id}/overview`) : ctx.toast(`${r.name} is an individual account. Open it from Users.`)),
      empty: 'No customer matches.',
    }));
    const ind = data.totals.individuals;
    body.append(h('p', {class: 'np-help', text: `Cost is model and machine spend this month.${ind ? ` Individuals: ${fmt.num(ind.count)} accounts, ${fmt.num(ind.paying)} paying; those with the highest cost are listed.` : ''}`}));
  }

  clear(page);
  page.classList.add('is-wide');
  const setup = h('div');
  page.append(pageHead('Customers', {
    detail: 'Everyone who pays, what they cost to serve, and who needs a look.',
    actions: ctx.account.role === 'admin' ? button('Set up a customer', () => {
      clear(setup).append(planForm(ctx, {
        title: 'Set up a customer', withOwner: true, onCancel: () => clear(setup),
        onSubmit: async plan => { const {org: o} = await ctx.api('/v1/staff/orgs', 'POST', plan); ctx.addOrg({...o, role: 'staff', planLabel: o.planLabel || {teams: 'Teams', enterprise: 'Enterprise'}[plan.plan]}); ctx.toast(`${o.name} is set up.`); ctx.go(`org/${o.id}/overview`); },
      }));
    }) : null,
  }));
  page.append(setup);
  page.append(h('div', {class: 'np-figures'},
    figure({label: 'Revenue this month', value: fmt.money(data.totals.mrr, data.currency, {whole: true})}),
    figure({label: 'Model and machine cost', value: fmt.money(data.totals.cost, data.currency, {whole: true})}),
    figure({label: 'Margin', value: fmt.pct(data.totals.margin), tone: data.totals.margin < 0.4 ? 'warn' : 'ok'}),
    figure({label: 'Customers below cost', value: fmt.num(data.totals.belowCost), tone: data.totals.belowCost ? 'warn' : 'ok', onClick: () => { filter = 'cost'; draw(); }})));
  page.append(body);
  draw();
}

// ---------------------------------------------------------------------------
// Revenue and billing health
// ---------------------------------------------------------------------------
export async function revenue(ctx, page) {
  const d = await ctx.api('/v1/staff/revenue');
  const money = v => fmt.money(v, d.currency, {whole: true});
  clear(page);
  page.append(pageHead('Revenue', {detail: `Recurring revenue and the payments behind it${d.asOf ? `, as of ${fmt.date(d.asOf)}` : ''}.`}));
  const t = d.trials;
  page.append(h('div', {class: 'np-figures'},
    figure({label: 'Monthly recurring revenue', value: money(d.mrr), series: d.series?.mrr}),
    d.arr != null ? figure({label: 'A year at this rate', value: money(d.arr)}) : null,
    d.nrr != null ? figure({label: 'Net revenue retention', value: fmt.pct(d.nrr), sub: d.grr != null ? `${fmt.pct(d.grr)} before upgrades` : null}) : null,
    t ? figure({
      label: t.conversion != null ? 'Trials that became paid' : 'Trials running', value: t.conversion != null ? fmt.pct(t.conversion) : fmt.num(t.active),
      delta: t.conversionPrev != null ? {text: `${fmt.pct(t.conversionPrev)} the month before`, good: t.conversion >= t.conversionPrev} : null,
      sub: t.conversion != null ? `${fmt.num(t.active)} trials running, ${fmt.num(t.endingThisWeek ?? 0)} end this week` : `${fmt.num(t.endingThisWeek ?? 0)} end this week`,
    }) : null));

  if (d.series && d.months?.length) {
    const mv = d.movements;
    const part = (key, label, tone) => (d.series[key] ? {key, label, tone, values: d.series[key]} : null);
    page.append(group('What moved it',
      stackedBars([part('new', 'New', 'accent'), part('expansion', 'Upgrades and added seats', 'accent2'), part('reactivation', 'Came back', 'info'), part('contraction', 'Downgrades', 'warn'), part('churn', 'Cancelled', 'bad')].filter(Boolean),
        d.months, {format: v => fmt.money(v, d.currency, {whole: true}), label: 'Monthly recurring revenue movements by month', h: 200}),
      mv ? h('p', {class: 'np-help', text: `This month so far: ${money(mv.new ?? 0)} new, ${money(mv.expansion ?? 0)} from upgrades, ${money(mv.reactivation ?? 0)} came back, ${money(-(mv.contraction ?? 0))} in downgrades, ${money(-(mv.churn ?? 0))} cancelled.`}) : null));
  } else {
    page.append(group('What moved it', empty('There is not enough billing history yet to show what moved month to month.')));
  }

  const failedList = d.failed || [];
  const failed = h('div', {class: 'np-rows'});
  for (const f of failedList) {
    const tries = f.attempts != null && f.maxAttempts != null ? ` Try ${f.attempts} of ${f.maxAttempts}${f.nextRetryAt ? `; next ${ctx.rel(f.nextRetryAt)}` : ''}.` : '';
    failed.append(row({
      lead: status(f.maxAttempts != null && f.attempts >= f.maxAttempts - 1 ? 'bad' : 'warn'),
      title: `${f.name} · ${fmt.money(f.amount, d.currency)}`,
      detail: `${f.reason || 'The payment did not go through'}.${tries}`,
      meta: f.failedAt ? h('span', {text: `Failed ${ctx.rel(f.failedAt)}`}) : null,
      actions: f.orgId || /^org-/.test(f.customerId || '') ? button('Open', () => ctx.go(`org/${f.orgId || f.customerId}/billing`), {quiet: true}) : null,
    }));
  }
  const rec = d.recovery;
  const dsp = d.disputes;
  const side = [];
  if (dsp) {
    const cases = dsp.count + (dsp.earlyWarnings || 0);
    const ratioTone = dsp.ratio >= dsp.visaLimit && cases >= dsp.visaMinCount ? 'bad' : dsp.ratio >= dsp.visaLimit ? 'warn' : 'ok';
    side.push(group('Disputes and fraud warnings',
      h('div', {class: 'np-figure'},
        h('span', {class: 'np-figure-value', text: `${cases} of ${fmt.num(dsp.payments)} payments`}),
        h('span', {class: `np-figure-delta np-tone-${ratioTone}`, text: `${fmt.pct(dsp.ratio, 2)} this month`})),
      meter(dsp.ratio / (dsp.visaLimit * 2), {tone: ratioTone, marks: [{at: 0.5, label: `Visa acts at ${fmt.pct(dsp.visaLimit, 1)}`}], label: 'Dispute ratio against the Visa threshold'}),
      h('p', {class: 'np-help', text: `Visa steps in at ${fmt.pct(dsp.visaLimit, 1)} with at least ${dsp.visaMinCount} cases in a month. Counted: ${dsp.count} dispute${dsp.count === 1 ? '' : 's'}, ${dsp.earlyWarnings || 0} early fraud warning${dsp.earlyWarnings === 1 ? '' : 's'}.`}),
      ...(dsp.open || []).map(x => row({lead: status('warn'), title: `${x.name} · ${fmt.money(x.amount, d.currency)}`, detail: `${x.reason}. Answer ${ctx.rel(x.dueAt)}.`}))));
  }
  if (d.invoicesDue?.length) {
    side.push(group('Invoices waiting', ...d.invoicesDue.map(x => row({title: `${x.name} · ${money(x.amount)}`, detail: `Due ${ctx.rel(x.dueAt)}`, onClick: x.id ? () => ctx.go(`org/${x.id}/billing`) : null}))));
  }
  const failedGroup = group('Failed payments', groupActions(rec ? h('span', {class: 'np-small np-faint', text: `${money(rec.atRisk)} at risk${rec.rate != null ? ` · ${fmt.pct(rec.rate)} recovered in 30 days` : ''}`}) : null),
    failedList.length ? failed : empty('No payment is failing.'));
  page.append(side.length ? h('div', {class: 'np-cols is-wide-left'}, failedGroup, h('div', {class: 'np-stack'}, side)) : failedGroup);

  if (d.plans?.length) {
    page.append(group('By plan',
      splitBar(d.plans.map((p, i) => ({label: `${p.label} (${p.customers})`, value: p.mrr, tone: ['accent', 'accent2', 'info', 'idle'][i % 4]})), {format: money}),
      d.refunds30d ? h('p', {class: 'np-help', text: `Refunds in 30 days: ${d.refunds30d.count}, ${fmt.money(d.refunds30d.amount, d.currency)}.`}) : null));
  }
}

// ---------------------------------------------------------------------------
// Social: mentions, our posts, sources
// ---------------------------------------------------------------------------
const SOURCE_NAME = {hn: 'Hacker News', github: 'GitHub', reddit: 'Reddit', x: 'X', devto: 'DEV', mastodon: 'Mastodon', appstore: 'App Store', play: 'Google Play', stackoverflow: 'Stack Overflow', lobsters: 'Lobsters', bluesky: 'Bluesky', youtube: 'YouTube', linkedin: 'LinkedIn'};
const SOURCE_MARK = {hn: 'HN', github: 'GH', reddit: 'RD', x: 'X', devto: 'DV', mastodon: 'MA', appstore: 'AS', play: 'GP', stackoverflow: 'SO', lobsters: 'LB', bluesky: 'BS', youtube: 'YT', linkedin: 'IN'};
const SENTIMENT = {positive: ['ok', 'Positive'], neutral: ['idle', 'Neutral'], negative: ['bad', 'Negative'], question: ['attention', 'A question']};
const RELEVANCE = {high: 'High', medium: 'Medium', low: 'Low'};

export async function social(ctx, page) {
  let tab = ctx.query.get('tab') || 'mentions';
  const body = h('div', {class: 'np-stack'});
  clear(page);
  page.classList.add('is-wide');
  page.append(pageHead('Social', {detail: 'Where people talk about Nekko Agent, and how our own posts did.'}));
  const tabBar = h('div');
  page.append(tabBar, body);

  async function show(next) {
    tab = next;
    clear(tabBar).append(tabs([['mentions', 'Mentions'], ['posts', 'Our posts'], ['sources', 'Sources and keywords']], tab, show));
    clear(body);
    if (tab === 'mentions') await mentionsTab(ctx, body);
    else if (tab === 'posts') await postsTab(ctx, body);
    else await sourcesTab(ctx, body);
  }
  await show(tab);
}

async function mentionsTab(ctx, body) {
  const summary = await ctx.api('/v1/staff/social/summary');
  let state = 'new', relevance = '', selected = null;
  const list = h('div');
  const detail = h('aside', {class: 'np-detail'});
  const split = h('div', {class: 'np-split-view'}, list, detail);

  body.append(h('div', {class: 'np-cols is-wide-left'},
    group('Mentions by day',
      summary.spike ? notice(`${summary.spike.source} is running at ${summary.spike.factor} times a normal day${summary.spike.since ? ` since ${fmt.time(summary.spike.since)}` : ''}.`, 'info') : null,
      summary.series?.some(sr => sr.values.some(Boolean)) ? stackedBars(summary.series, summary.days.map(fmt.day), {h: 150, label: 'Mentions by day and source'}) : empty('No mentions yet. Add keywords under Sources and keywords.')),
    h('div', {class: 'np-stack'},
      h('div', {class: 'np-figures'},
        figure({label: 'New', value: fmt.num(summary.counts?.new ?? 0)}),
        figure({label: 'Questions waiting', value: fmt.num(summary.counts?.questions ?? 0), tone: summary.counts?.questions ? 'warn' : 'ok'}),
        summary.medianReplyMinutes != null ? figure({label: 'Median time to reply', value: fmt.dur(summary.medianReplyMinutes * 60)}) : null),
      summary.sentiment && Object.values(summary.sentiment).some(Boolean) ? splitBar([
        {label: 'Positive', value: summary.sentiment.positive || 0, tone: 'ok'}, {label: 'Neutral', value: summary.sentiment.neutral || 0, tone: 'idle'},
        {label: 'Questions', value: summary.sentiment.question || 0, tone: 'attention'}, {label: 'Negative', value: summary.sentiment.negative || 0, tone: 'bad'},
      ]) : null)));
  body.append(split);

  async function load() {
    const data = await ctx.api(`/v1/staff/social/mentions?status=${state}${relevance ? `&relevance=${relevance}` : ''}`);
    clear(list);
    list.append(h('div', {class: 'np-toolbar'},
      tabs([['new', 'New', data.counts.new || 0], ['replied', 'Replied', data.counts.replied || 0], ['saved', 'Saved', data.counts.saved || 0], ['ignored', 'Ignored', data.counts.ignored || 0], ['all', 'All', data.counts.all]], state, k => { state = k; selected = null; load(); }),
      chips([['', 'Any relevance'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']], relevance, k => { relevance = k; load(); })));
    if (!data.rows.length) { list.append(empty('No mentions here.')); drawDetail(null); return; }
    for (const m of data.rows) {
      list.append(h('button', {type: 'button', class: 'np-mention' + (selected === m.id ? ' is-active' : ''), onclick: () => { selected = m.id; load(); }},
        h('span', {class: 'np-source', text: SOURCE_MARK[m.source] || '?', title: SOURCE_NAME[m.source]}),
        h('span', {class: 'np-mention-main'},
          h('span', {class: 'np-mention-top'}, h('b', {text: m.author}), h('span', {text: SOURCE_NAME[m.source]}), h('span', {text: ctx.rel(m.at)}), status(...SENTIMENT[m.sentiment]), m.relevance === 'high' ? tag('High relevance', 'accent') : null),
          h('span', {class: 'np-mention-text', text: m.title ? `${m.title}${/[.?!]$/.test(m.title) ? '' : '.'} ${m.text}` : m.text}))));
    }
    drawDetail(data.rows.find(m => m.id === selected) || null);
  }

  function drawDetail(m) {
    clear(detail);
    if (!m) { detail.append(h('p', {class: 'np-empty', text: 'Pick a mention to read it and decide what to do.'})); return; }
    const act = async (patch, text) => {
      const before = {status: m.status, assignee: m.assignee};
      await ctx.api(`/v1/staff/social/mentions/${m.id}`, 'PATCH', patch);
      ctx.toast(text, async () => { await ctx.api(`/v1/staff/social/mentions/${m.id}`, 'PATCH', before); load(); });
      selected = null; load();
    };
    const reach = Object.entries(m.reach || {}).map(([k, v]) => `${fmt.compact(v)} ${k}`).join(' · ');
    detail.append(
      h('div', {class: 'np-detail-head'}, h('div', {class: 'np-detail-title', text: m.title || `${m.author} on ${SOURCE_NAME[m.source]}`})),
      h('p', {class: 'np-quote', text: m.text}),
      facts([
        ['Where', outLink(m.url, `${SOURCE_NAME[m.source] || m.source} · open the thread`)],
        ['Who', m.author], ['When', `${fmt.date(m.at)}, ${fmt.time(m.at)}`], ['Reach', reach || 'Not known'],
        ['Matched', m.keyword], ['Relevance', RELEVANCE[m.relevance]], ['Reads as', status(...SENTIMENT[m.sentiment])],
        ['About', h('span', {class: 'np-inline'}, m.tags.map(t => tag(t)))],
        ['Owner', m.assignee || 'Nobody yet'],
      ]),
      h('div', {class: 'np-inline'},
        button('Mark replied', () => act({status: 'replied', assignee: ctx.account.name || ctx.account.email}, 'Marked as replied.'), {primary: true}),
        button('Save as feedback', async () => { await ctx.api(`/v1/staff/social/mentions/${m.id}/feedback`, 'POST'); ctx.toast('Saved to the feedback inbox.'); selected = null; load(); }),
        button('Ignore', () => act({status: 'ignored'}, 'Ignored.'), {quiet: true})),
      h('p', {class: 'np-help', text: 'Replies are written on the site itself, from your own account. Nothing is posted from here.'}));
  }
  await load();
}

async function postsTab(ctx, body) {
  const {posts} = await ctx.api('/v1/staff/social/posts');
  const fmtMetric = m => (m ? Object.entries(m).map(([k, v]) => `${fmt.compact(v)} ${k}`).join(' · ') : 'No numbers');
  body.append(group('Recent posts',
    table([
      {key: 'platform', label: 'Where', render: p => h('span', {class: 'np-inline'}, h('span', {class: 'np-source', text: SOURCE_MARK[p.platform] || '?'}), SOURCE_NAME[p.platform] || p.platform)},
      {key: 'text', label: 'Post', render: p => outLink(p.url, p.text || p.body || p.url)},
      {key: 'at', label: 'Posted', render: p => ctx.rel(p.at), hide: 'phone'},
      {key: 'metrics', label: 'How it did', render: p => h('span', {class: 'np-cell-main'}, h('b', {text: fmtMetric(p.metrics)}), p.note ? h('span', {text: p.note}) : p.followers ? h('span', {text: `+${p.followers} followers that day`}) : null)},
    ], posts, {empty: 'No posts recorded yet.'}),
    h('p', {class: 'np-help', text: 'Numbers are read once a day where a platform lets us read our own posts. LinkedIn does not, so add those by hand.'})));
}

async function sourcesTab(ctx, body) {
  const [{sources}, {keywords}] = await Promise.all([ctx.api('/v1/staff/social/sources'), ctx.api('/v1/staff/social/keywords')]);
  const STATE = {on: ['ok', 'On'], 'needs-key': ['warn', 'Needs a key'], off: ['off', 'Off'], error: ['bad', 'Failing'], vendor: ['info', 'Through a service']};
  const kw = h('div');
  const term = input('', {placeholder: 'Add a word or phrase to watch', label: 'New keyword'});
  function drawKeywords(list) {
    clear(kw).append(table([
      {key: 'term', label: 'Watching for', render: k => h('span', {class: 'np-cell-main'}, h('b', {text: k.term}), k.requires.length || k.excludes.length ? h('span', {text: `${k.requires.length ? `only with: ${k.requires.join(', ')}` : ''}${k.requires.length && k.excludes.length ? ' · ' : ''}${k.excludes.length ? `never with: ${k.excludes.join(', ')}` : ''}`}) : null)},
      {key: 'kind', label: 'Kind', render: k => ({brand: 'Our name', competitor: 'Competitor', topic: 'Topic'}[k.kind])},
      {key: 'matches7d', label: 'Matches, 7 days', align: 'right', render: k => fmt.num(k.matches7d)},
      {key: 'x', label: '', align: 'right', render: k => button('Remove', async () => { await ctx.api(`/v1/staff/social/keywords/${k.id}`, 'DELETE'); const next = list.filter(x => x.id !== k.id); drawKeywords(next); ctx.toast(`Stopped watching "${k.term}".`); }, {quiet: true})},
    ], list, {empty: 'No keywords yet.'}));
  }
  drawKeywords(keywords);
  body.append(h('div', {class: 'np-cols'},
    group('Keywords', kw,
      h('div', {class: 'np-inline'}, term, button('Add', async () => { if (!term.value.trim()) return; const k = await ctx.api('/v1/staff/social/keywords', 'POST', {term: term.value.trim()}); keywords.push(k); term.value = ''; drawKeywords(keywords); })),
      h('p', {class: 'np-help', text: '"Nekko" alone is a common word, so it only counts beside a word like agent or fleet.'})),
    group('Sources',
      h('div', {class: 'np-rows'}, sources.map(s => row({
        lead: h('span', {class: 'np-source', text: s.mark || SOURCE_MARK[s.key] || '?'}), title: s.name || SOURCE_NAME[s.key] || s.key, detail: s.detail,
        meta: [s.found24h ? h('span', {text: `${s.found24h} today`}) : null, status(...(STATE[s.state] || STATE.off))],
      }))))));
}

// ---------------------------------------------------------------------------
// Service health
// ---------------------------------------------------------------------------
const SVC = {ok: ['ok', 'Working'], warn: ['warn', 'Degraded'], bad: ['bad', 'Down']};

export async function health(ctx, page) {
  const d = await ctx.api('/v1/staff/health');
  clear(page);
  const slo = d.slo;
  page.append(pageHead('Service health', {detail: `What customers feel first, then what is filling up. ${d.since ? `Counted since the service last started, ${ctx.rel(d.since)}.` : `Updated ${ctx.rel(d.generatedAt)}.`}`}));
  if (slo) {
    page.append(h('div', {class: 'np-figures'},
      figure({label: d.since ? 'Availability since the start' : 'Availability, 30 days', value: fmt.pct(slo.availability, 2), sub: `Target ${fmt.pct(slo.target, 1)}`}),
      slo.budgetLeftMinutes != null ? figure({label: 'Error budget left', value: `${Math.round(slo.budgetLeftMinutes)} min`, sub: `of ${Math.round(slo.budgetMinutes)} min a month`, tone: slo.budgetLeftMinutes < slo.budgetMinutes * 0.25 ? 'warn' : 'ok'}) : null,
      slo.burn1h != null ? figure({label: 'Burn, last hour', value: `${slo.burn1h}x`, sub: `A page goes out at ${slo.pageAt1h}x`, tone: slo.burn1h >= slo.pageAt1h ? 'bad' : 'ok'}) : null,
      slo.burn6h != null ? figure({label: 'Burn, last 6 hours', value: `${slo.burn6h}x`, sub: `A page goes out at ${slo.pageAt6h}x`, tone: slo.burn6h >= slo.pageAt6h ? 'bad' : 'ok'}) : null));
  }

  const e = d.email;
  const half = (rate, limit) => (rate >= limit ? 'bad' : rate >= limit / 2 ? 'warn' : 'ok');
  const rateRow = (label, count, rate, limit, digits) => [
    h('div', {class: 'np-spread np-small'}, h('span', {text: `${label}: ${count} of ${fmt.num(e.sent)}`}), h('span', {class: `np-tone-${half(rate, limit)}`, style: {color: 'var(--tone-text)'}, text: `${fmt.pct(rate, digits)} of a ${fmt.pct(limit, digits === 1 ? 0 : 2)} limit`})),
    meter(rate / limit, {tone: half(rate, limit), marks: [{at: 0.5, label: 'We warn at half'}], label: `${label} against the limit`}),
  ];
  const right = [];
  if (e) {
    const measured = e.bounces != null && e.limits;
    right.push(group(`Email${e.provider ? ` (${e.provider})` : ''}, 7 days`,
      measured ? [...rateRow('Bounces', e.bounces, e.bounceRate, e.limits.bounce, 1), ...rateRow('Spam complaints', e.complaints, e.complaintRate, e.limits.complaint, 2),
        h('p', {class: 'np-help', text: 'At this volume one complaint moves the rate a long way, so the count is shown beside it.'})]
        : [h('div', {class: 'np-figure'}, h('span', {class: 'np-figure-value', text: fmt.num(e.sent)}), h('span', {class: 'np-figure-sub', text: 'messages sent'})),
          h('p', {class: 'np-help', text: 'Bounce and complaint numbers need the mail provider to report back, which is not connected yet.'})]));
  }
  if (d.expiries?.length) right.push(group('Expiring', h('div', {class: 'np-rows'}, d.expiries.map(x => row({lead: status(x.tone || (Date.parse(x.at) - ctx.now() < 30 * 86400e3 ? 'warn' : 'ok')), title: x.name, meta: h('span', {text: ctx.rel(x.at)})})))));
  if (d.providers?.length) right.push(group('What we run on', h('div', {class: 'np-rows'}, d.providers.map(p => row({lead: status(SVC[p.state || 'ok'][0]), title: p.name, detail: p.detail, meta: status(...SVC[p.state || 'ok'])})))));

  const left = h('div', {class: 'np-stack'},
    group('Services', (d.services || []).length ? h('div', {class: 'np-rows'}, d.services.map(sv => row({
      lead: status(SVC[sv.state][0]), title: sv.name, detail: sv.detail,
      meta: [sv.p95 != null ? h('span', {text: `${fmt.ms(sv.p95)} slowest 5%`}) : null, sv.errorRate != null ? h('span', {text: `${fmt.pct(sv.errorRate, 2)} errors`}) : null, status(...SVC[sv.state])],
    }))) : empty('No service has reported yet.')),
    group('Background jobs', (d.jobs || []).length ? h('div', {class: 'np-rows'}, d.jobs.map(j => row({
      lead: status(SVC[j.state][0]), title: j.name, detail: j.detail, meta: [h('span', {text: /ly$/.test(j.every) ? j.every[0].toUpperCase() + j.every.slice(1) : `Every ${String(j.every).replace(/^every /, '')}`}), h('span', {text: j.lastRunAt ? `ran ${ctx.rel(j.lastRunAt)}` : 'not yet'})],
    }))) : empty('No background job has run yet.')));
  page.append(right.length ? h('div', {class: 'np-cols is-wide-left'}, left, h('div', {class: 'np-stack'}, right)) : left);
  if (d.incidents?.length) page.append(group('Past incidents', h('div', {class: 'np-rows'}, d.incidents.map(i => row({title: i.title, detail: `${fmt.date(i.at)} · ${i.minutes} min`, meta: status('idle', 'Closed')})))));
}

// ---------------------------------------------------------------------------
// Feature switches
// ---------------------------------------------------------------------------
const SWITCH_NAMES = {billing: 'Plans and billing', 'cloud-relay': 'Nekko Cloud Relay', 'ci-fleet': 'CI runner picker', 'admin-portal': 'Organization console for customers', 'fleet-management': 'Fleet management'};

export async function switches(ctx, page) {
  const d = await ctx.api('/v1/staff/features');
  clear(page);
  page.append(pageHead('Feature switches', {detail: 'Who can see a Nekko Cloud feature that is not released yet.'}));
  const keys = d.available || Object.keys(d.features);
  page.append(group(null, h('div', {class: 'np-rows'}, keys.map(key => row({
    title: SWITCH_NAMES[key] || key, detail: key,
    actions: select(d.features[key] || 'off', [['off', 'Off'], ['team', 'Nekko Labs only'], ['on', 'Everyone']], async v => {
      const before = d.features[key] || 'off';
      await ctx.api(`/v1/staff/features/${key}`, 'PUT', {state: v});
      d.features[key] = v;
      ctx.toast(`${SWITCH_NAMES[key] || key}: ${{off: 'off', team: 'Nekko Labs only', on: 'on for everyone'}[v]}.`, async () => { await ctx.api(`/v1/staff/features/${key}`, 'PUT', {state: before}); ctx.go(ctx.path); });
    }, `Who sees ${SWITCH_NAMES[key] || key}`),
  })))));
}

export {menuItem};
