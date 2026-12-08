/**
 * The admin portal's frame: the rail, the scope switcher and the router.
 *
 * Two scopes share it. "Nekko Labs" is the staff side (the whole business).
 * An organization is the customer side (people, money, fleet); staff can open
 * any organization, and each visit is recorded by the API.
 *
 *   const portal = mountPortal(root, {api, account, orgs});
 *   portal.go('org/org-acme/fleet');
 */
import {h, clear, icon, popover, menuItem, toast, button, loading, notice, fmt} from './ui.js';
import * as ops from './ops.js';
import * as org from './org.js';
import * as fleet from './fleet.js';
import {legacyView} from './legacy.js';

const OPS_NAV = [
  [null, [['overview', 'Overview']]],
  ['Customers', [['customers', 'Customers'], ['revenue', 'Revenue']]],
  ['People', [['signups', 'Waitlist'], ['users', 'Users']]],
  ['Support', [['feedback', 'Feedback'], ['social', 'Social'], ['outreach', 'Outreach']]],
  ['Comms', [['newsletters', 'Newsletters'], ['notifications', 'Notifications']]],
  ['System', [['health', 'Service health'], ['audit', 'Audit log'], ['staff', 'Staff', 'admin'], ['switches', 'Feature switches']]],
];
const ORG_NAV = [
  [null, [['overview', 'Overview']]],
  ['People', [['people', 'People and seats']]],
  ['Money', [['billing', 'Billing'], ['budgets', 'Budgets and limits'], ['usage', 'Usage']]],
  ['Fleet', [['fleet', 'Fleet'], ['fleet/machines', 'Machines', null, true], ['fleet/policies', 'Allocation', null, true], ['fleet/routing', 'Routing', null, true]]],
  ['Organization', [['security', 'Security and sign-in']]],
];
const ME_NAV = [[null, [['overview', 'Personal account']]]];

const OPS_VIEWS = {
  overview: ops.overview, customers: ops.customers, revenue: ops.revenue, social: ops.social, health: ops.health, switches: ops.switches,
  signups: legacyView('signups'), users: legacyView('users'), feedback: legacyView('feedback'), outreach: legacyView('outreach'),
  newsletters: legacyView('newsletters'), notifications: legacyView('notifications'), audit: legacyView('audit'), staff: legacyView('staff'),
};
const ORG_VIEWS = {
  overview: org.overview, people: org.people, billing: org.billing, budgets: org.budgets, usage: org.usage, security: org.security,
  fleet: fleet.overview, 'fleet/machines': fleet.machines, 'fleet/machine': fleet.machine, 'fleet/policies': fleet.policies, 'fleet/routing': fleet.routing,
};

export function mountPortal(root, opts) {
  const {api, account} = opts;
  const isStaff = !!account.staff;
  let orgs = opts.orgs || [];
  let path = '';
  let cleanup = null;
  let visit = 0;

  root.classList.add('np');
  if (opts.framed) root.classList.add('is-framed');
  clear(root);

  const rail = h('aside', {class: 'np-rail', 'aria-label': 'Admin'});
  const view = h('div', {class: 'np-view', tabindex: '-1'});
  const barTitle = h('span', {class: 'np-bar-title'});
  const bar = h('div', {class: 'np-bar'},
    button('', () => root.classList.toggle('is-nav-open'), {icon: 'sidebar-expand', quiet: true, title: 'Menu'}), barTitle);
  const banners = h('div');
  const scrim = h('button', {class: 'np-scrim', type: 'button', 'aria-label': 'Close menu', tabindex: '-1', onclick: () => root.classList.remove('is-nav-open')});
  root.append(rail, scrim, h('div', {class: 'np-main'}, bar, banners, view));

  const ctx = {
    api, account, root, demo: !!opts.demo, sim: opts.sim, still: !!opts.still,
    now: () => opts.now ?? Date.now(),
    go, toast: (text, undo) => toast(root, text, undo, !!opts.still),
    pop: (anchor, content, o) => popover(root, anchor, content, o),
    rel: iso => fmt.rel(iso, opts.now ?? Date.now()),
    get path() { return path; },
    org: null, query: new URLSearchParams(),
    token: opts.getToken, apiBase: opts.apiBase || '',
    /** A newly made organization joins the switcher without a reload. */
    addOrg(o) { if (!orgs.some(x => x.id === o.id)) orgs = [o, ...orgs]; },
    /** Keeps a view's filter in the address without drawing the view again. */
    setQuery(qs) {
      path = path.split('?')[0] + (qs ? `?${qs}` : '');
      if (opts.useHash) history.replaceState(null, '', '#/' + path);
    },
  };

  function parse(p) {
    const [raw, qs] = String(p || '').split('?');
    const parts = raw.replace(/^[#/]+/, '').split('/').filter(Boolean);
    const query = new URLSearchParams(qs || '');
    if (parts[0] === 'org' && parts[1]) {
      let key = parts.slice(2).join('/') || 'overview';
      let id = null;
      const m = /^fleet\/machines\/(.+)$/.exec(key);
      if (m) { key = 'fleet/machine'; id = m[1]; }
      return {scope: 'org', orgId: parts[1], key, id, query};
    }
    if (parts[0] === 'me') return {scope: 'me', key: 'overview', query};
    if (parts[0] === 'new-org') return {scope: 'me', key: 'new-org', query};
    return {scope: 'ops', key: parts.slice(1).join('/') || 'overview', query};
  }

  function go(next, o = {}) {
    const target = isStaff || !String(next).startsWith('ops') ? next : `org/${orgs[0]?.id ?? ''}/overview`;
    path = target;
    if (opts.useHash && !o.silent) {
      const hashed = '#/' + target;
      if (location.hash !== hashed) history[o.replace ? 'replaceState' : 'pushState'](null, '', hashed);
    }
    opts.onNavigate?.(target);
    render();
  }

  async function render() {
    const mine = ++visit;
    const r = parse(path);
    root.classList.remove('is-nav-open');
    root.querySelectorAll(':scope > .np-pop').forEach(p => p.remove());
    try { cleanup?.(); } catch { /* a view's cleanup never blocks navigation */ }
    cleanup = null;
    ctx.query = r.query;
    ctx.org = r.scope === 'org' ? orgs.find(o => o.id === r.orgId) || {id: r.orgId, name: 'Organization', plan: 'teams'} : null;
    ctx.scope = r.scope;
    ctx.demo = !!opts.demo || !!ctx.org?.sample;
    ctx.sim = opts.sim;
    drawRail(r);
    drawBanners(r);
    const page = h('div', {class: 'np-page'});
    clear(view).append(page);
    view.scrollTop = 0;
    const fn = r.scope === 'ops' ? OPS_VIEWS[r.key] : r.scope === 'me' ? (r.key === 'new-org' ? org.createOrg : org.personal) : ORG_VIEWS[r.key];
    if (!fn) { page.append(notice('This page does not exist.', 'info')); return; }
    page.append(loading());
    try {
      const done = await fn(ctx, page, {id: r.id, key: r.key});
      if (mine !== visit) { done?.(); return; }
      cleanup = typeof done === 'function' ? done : null;
    } catch (err) {
      if (mine !== visit) return;
      clear(page);
      if (err.status === 401) { opts.onSignedOut?.(); return; }
      page.append(notice(
        err.status === 404 || err.status === 503 ? 'This page is not switched on yet. Nekko Cloud may still be deploying it.' : (err.message || 'Something went wrong loading this page.'),
        err.status === 404 || err.status === 503 ? 'info' : 'bad',
        button('Try again', () => render(), {quiet: true})));
    }
  }

  function drawBanners(r) {
    clear(banners);
    if (ctx.demo && opts.demoBanner !== false) banners.append(h('div', {class: 'np-demo-bar'}, 'Sample data. No real customer, price or person appears here.'));
    if (r.scope === 'org' && isStaff && ctx.org && ctx.org.role === 'staff' && !ctx.org.sample) {
      banners.append(h('div', {class: 'np-staffbar'},
        h('span', null, 'You are looking at ', h('b', {text: ctx.org.name}), ' as Nekko Labs staff. This visit is in the audit log.'),
        button('Back to customers', () => go('ops/customers'), {quiet: true})));
    }
  }

  function drawRail(r) {
    clear(rail);
    const staffScope = r.scope === 'ops';
    const scopeName = staffScope ? 'Nekko Labs' : r.scope === 'me' ? (account.name || account.email) : ctx.org.name;
    const scopeKind = staffScope ? 'Operations' : r.scope === 'me' ? 'Personal account' : `${ctx.org.planLabel || 'Organization'}`;
    const scopeBtn = h('button', {type: 'button', class: 'np-scope', 'aria-haspopup': 'menu', title: 'Switch'},
      h('span', {class: 'np-scope-mark' + (staffScope ? ' is-staff' : ''), text: initials(scopeName)}),
      h('span', {class: 'np-scope-text'}, h('span', {class: 'np-scope-name', text: scopeName}), h('span', {class: 'np-scope-kind', text: scopeKind})),
      h('span', {class: 'np-scope-caret', text: '▾'}));
    scopeBtn.addEventListener('click', () => {
      const items = [];
      if (isStaff) {
        items.push(h('div', {class: 'np-menu-label', text: 'Nekko Labs staff'}));
        items.push(menuItem('Nekko Labs', () => go('ops/overview'), {detail: 'Operations: the whole business', on: staffScope}));
      }
      items.push(h('div', {class: 'np-menu-label', text: 'Organizations'}));
      if (!orgs.length) items.push(h('div', {class: 'np-menu-detail', style: {padding: '4px 8px'}, text: 'No organizations yet.'}));
      for (const o of orgs.slice(0, 12)) items.push(menuItem(o.name, () => go(`org/${o.id}/overview`), {detail: `${o.planLabel || ''}${o.memberCount ? ` · ${fmt.num(o.memberCount)} people` : ''}`, on: r.scope === 'org' && r.orgId === o.id}));
      if (orgs.length > 12 && isStaff) items.push(menuItem(`All ${orgs.length} organizations`, () => go('ops/customers')));
      items.push(menuItem('New organization', () => go('new-org')));
      items.push(h('div', {class: 'np-menu-label', text: 'You'}));
      items.push(menuItem('Personal account', () => go('me'), {detail: account.email, on: r.scope === 'me'}));
      ctx.pop(scopeBtn, items);
    });
    rail.append(scopeBtn);

    const nav = h('nav', {class: 'np-nav', 'aria-label': 'Sections'});
    const groups = staffScope ? OPS_NAV : r.scope === 'me' ? ME_NAV : ORG_NAV;
    const base = staffScope ? 'ops/' : r.scope === 'me' ? 'me/' : `org/${r.orgId}/`;
    const activeKey = r.key === 'fleet/machine' ? 'fleet/machines' : r.key;
    for (const [label, links] of groups) {
      const shown = links.filter(([, , need]) => need !== 'admin' || account.role === 'admin');
      if (!shown.length) continue;
      if (label) nav.append(h('div', {class: 'np-nav-label', text: label}));
      for (const [key, text, , sub] of shown) {
        nav.append(h('button', {type: 'button', class: 'np-nav-link' + (sub ? ' is-sub' : '') + (key === activeKey ? ' is-on' : ''), 'aria-current': key === activeKey ? 'page' : undefined,
          onclick: () => go(r.scope === 'me' ? 'me' : base + key)}, text));
      }
    }
    rail.append(nav);
    rail.append(h('div', {class: 'np-rail-foot'},
      h('div', {class: 'np-me'}, h('span', {text: account.email})),
      opts.onSignOut ? h('button', {type: 'button', class: 'np-nav-link', onclick: () => opts.onSignOut()}, icon('log-out'), 'Sign out') : null));
    const current = groups.flatMap(g => g[1]).find(l => l[0] === activeKey);
    barTitle.textContent = current ? current[1] : scopeName;
  }

  if (opts.useHash) window.addEventListener('popstate', () => { path = location.hash.replace(/^#\/?/, '') || defaultPath(); render(); });
  const defaultPath = () => (isStaff ? 'ops/overview' : orgs[0] ? `org/${orgs[0].id}/overview` : 'me');

  const start = opts.route || (opts.useHash && location.hash.replace(/^#\/?/, '')) || defaultPath();
  // The organization list feeds the switcher; the portal works without it.
  const ready = (orgs.length ? Promise.resolve() : api('/v1/orgs').then(d => { orgs = d.orgs || []; }).catch(() => {})).then(() => go(start, {replace: true}));

  return {
    go, ready, ctx,
    get path() { return path; },
    destroy() { try { cleanup?.(); } catch { /* ignore */ } clear(root); },
  };
}

function initials(name) {
  const words = String(name || '?').replace(/@.*/, '').split(/[\s.]+/).filter(Boolean);
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || '')).toUpperCase();
}
