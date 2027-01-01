/**
 * nekkoagent.com/admin - Nekko Team internal dashboard
 * Plain JS, no framework. Tokens from /ds/tokens.css.
 * Pattern: same OTP sign-in as /account; staff gate after sign-in.
 */
import {api, signIn, signOut, getToken} from '../account/session.js';
import {
  formatDate, formatRelative, deriveSignupFilters, escapeHtml, markdownToHtml,
  computeTrend, truncate, base64urlToUint8Array, formatDateShort,
} from './helpers.js';

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------
const appHeader = document.getElementById('app-header');
const appLayout = document.getElementById('app-layout');
const appNav = document.getElementById('app-nav');
const main = document.getElementById('main');
const signInWrap = document.getElementById('app-sign-in');
const signInMain = document.getElementById('sign-in-main');
const menuToggle = document.getElementById('menu-toggle');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let staffAccount = null;  // {id, email, role: 'staff'|'admin', ...}
let currentSection = null;

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------
const NAV_SECTIONS = [
  {label: null, keys: ['overview']},
  {label: 'People', keys: ['signups', 'users']},
  {label: 'Support', keys: ['feedback', 'outreach']},
  {label: 'Comms', keys: ['newsletters', 'notifications']},
  {label: 'Admin', keys: ['audit', 'staff']},
];
const SECTION_TITLES = {
  overview: 'Overview',
  signups: 'Waitlist',
  users: 'Users',
  feedback: 'Feedback',
  outreach: 'Outreach',
  newsletters: 'Newsletters',
  notifications: 'Notifications',
  audit: 'Audit log',
  staff: 'Staff members',
};
// Sections only admins see (non-admins see a 403 message)
const ADMIN_ONLY = new Set(['staff']);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  // Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/admin/sw.js', {scope: '/admin/'})
      .catch(e => console.warn('SW registration failed:', e.message));
  }

  // Show sign-in
  showSignIn();
}

// ---------------------------------------------------------------------------
// Sign-in flow
// ---------------------------------------------------------------------------
function showSignIn() {
  signInWrap.hidden = false;
  appLayout.hidden = true;
  appHeader.hidden = true;
  signInMain.replaceChildren();

  // Reuse the account signIn helper with admin-specific heading/description
  const originalInner = signInMain;
  originalInner.replaceChildren();

  // We call the account signIn but intercept the done callback
  signIn(signInMain, async (account) => {
    // After OTP verification, check staff access
    try {
      const overview = await api('/v1/staff/overview');
      // If we got here, user is staff
      await loadStaffProfile(account, overview);
    } catch (err) {
      if (err.status === 404 || err.status === 403) {
        showNotAvailable();
      } else if (err.status === 401) {
        showSignIn();
      } else {
        // API not available yet - show graceful error
        showApiUnavailable(account);
      }
    }
  });

  // Override the heading and description that signIn() put in
  const h1 = signInMain.querySelector('h1');
  if (h1) {
    h1.textContent = 'Team sign-in';
    h1.className = 'sign-in-heading';
  }
  const p = signInMain.querySelector('p:not(.sign-in-legal)');
  if (p) p.textContent = 'Staff access only. Use your Nekko Labs account email.';
}

async function loadStaffProfile(account, overview) {
  // Try to get staff member info (role)
  let role = 'staff';
  try {
    const members = await api('/v1/staff/members?limit=1');
    // Find self
    const self = members.rows?.find(m => m.email === account.email);
    if (self) role = self.role;
  } catch {
    // Ignore - non-critical
  }
  staffAccount = {...account, role};
  showDashboard(overview);
}

function showNotAvailable() {
  signInWrap.hidden = false;
  appLayout.hidden = true;
  appHeader.hidden = true;
  signInMain.replaceChildren();
  const d = document.createElement('div');
  d.className = 'not-available';
  d.innerHTML = '<h1>Not available</h1><p>This section is for Nekko Labs staff only.</p>';
  const btn = document.createElement('button');
  btn.className = 'sign-in-action';
  btn.textContent = 'Sign in with a different account';
  btn.onclick = () => { signOut().catch(() => {}); showSignIn(); };
  d.append(btn);
  signInMain.append(d);
}

function showApiUnavailable(account) {
  staffAccount = {...account, role: 'staff'};
  // Show the dashboard but with an API unavailable banner
  showDashboard(null);
}

// ---------------------------------------------------------------------------
// Dashboard shell
// ---------------------------------------------------------------------------
function showDashboard(overview) {
  signInWrap.hidden = true;
  appLayout.hidden = false;
  appHeader.hidden = false;
  menuToggle.hidden = false;

  buildNav('overview');
  showSection('overview', overview);

  menuToggle.onclick = () => {
    appNav.classList.toggle('open');
  };

  // Close nav on outside click (mobile)
  document.addEventListener('click', (e) => {
    if (appNav.classList.contains('open') && !appNav.contains(e.target) && e.target !== menuToggle) {
      appNav.classList.remove('open');
    }
  });
}

function buildNav(activeKey) {
  appNav.replaceChildren();

  // Logo row
  const logo = document.createElement('div');
  logo.className = 'nav-logo';
  logo.innerHTML = '<span class="nav-mark">N</span> Nekko Team';
  appNav.append(logo);

  for (const {label, keys} of NAV_SECTIONS) {
    if (label) {
      const lbl = document.createElement('div');
      lbl.className = 'nav-section-label';
      lbl.textContent = label;
      appNav.append(lbl);
    }
    for (const k of keys) {
      // Hide admin-only sections from non-admins
      if (ADMIN_ONLY.has(k) && staffAccount?.role !== 'admin') continue;
      const btn = document.createElement('button');
      btn.className = 'nav-link' + (k === activeKey ? ' active' : '');
      btn.textContent = SECTION_TITLES[k];
      btn.onclick = () => {
        appNav.classList.remove('open');
        buildNav(k);
        showSection(k, null);
      };
      appNav.append(btn);
    }
  }

  // Sign out
  const soBtn = document.createElement('button');
  soBtn.className = 'nav-sign-out';
  soBtn.textContent = 'Sign out';
  soBtn.onclick = async () => {
    soBtn.disabled = true;
    try {
      await signOut();
    } catch {}
    showSignIn();
  };
  appNav.append(soBtn);
}

async function showSection(key, preloaded) {
  currentSection = key;
  main.replaceChildren();
  const section = document.createElement('section');
  main.append(section);

  if (!preloaded && !getToken()) {
    showSignIn();
    return;
  }

  try {
    switch (key) {
      case 'overview': await renderOverview(section, preloaded); break;
      case 'signups': await renderSignups(section); break;
      case 'users': await renderUsers(section); break;
      case 'feedback': await renderFeedback(section); break;
      case 'outreach': await renderOutreach(section); break;
      case 'newsletters': await renderNewsletters(section); break;
      case 'notifications': await renderNotifications(section); break;
      case 'audit': await renderAudit(section); break;
      case 'staff': await renderStaff(section); break;
      default: section.textContent = 'Unknown section.';
    }
  } catch (err) {
    renderError(section, err);
  }
}

// ---------------------------------------------------------------------------
// Helpers for DOM
// ---------------------------------------------------------------------------
function el(tag, text, parent) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  parent?.append(node);
  return node;
}

function renderError(parent, err) {
  const d = el('div', null, parent);
  d.className = 'error-state';
  if (err.status === 401) {
    d.textContent = 'Session expired. ';
    const btn = document.createElement('button');
    btn.className = 'sign-in-action';
    btn.textContent = 'Sign in again';
    btn.onclick = () => showSignIn();
    d.append(btn);
  } else if (err.status === 404 || err.status === 503) {
    d.textContent = 'This section is not available yet. The API may still be deploying.';
  } else {
    d.textContent = err.message || 'An error occurred.';
  }
}

function pageTitle(parent, title, eyebrow) {
  if (eyebrow) el('p', eyebrow, parent).className = 'page-eyebrow';
  el('h1', title, parent).className = 'page-title';
}

function badge(text, variant) {
  const b = document.createElement('span');
  b.className = `badge badge-${variant}`;
  b.textContent = text;
  return b;
}

// Generic feedback message inside a container
function showMsg(parent, text, type = 'error') {
  parent.querySelector('.feedback')?.remove();
  const p = el('p', text, parent);
  p.className = 'feedback';
  p.style.cssText = type === 'error'
    ? 'color:var(--danger-text);font-size:12px'
    : 'color:var(--success);font-size:12px';
  p.setAttribute('role', 'alert');
  return p;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
async function renderOverview(section, preloaded) {
  pageTitle(section, 'Overview');

  let data = preloaded;
  if (!data) {
    try {
      data = await api('/v1/staff/overview');
    } catch (err) {
      renderError(section, err);
      return;
    }
  }

  const grid = el('div', null, section);
  grid.className = 'stats-grid';

  function tile(label, value, sub, trend7) {
    const t = el('div', null, grid);
    t.className = 'stat-tile';
    el('div', label, t).className = 'stat-label';
    el('div', String(value ?? '--'), t).className = 'stat-value';
    if (sub != null) el('div', sub, t).className = 'stat-sub';
    if (trend7) {
      const tr = el('div', null, t);
      tr.className = `stat-trend trend-${trend7}`;
      tr.textContent = trend7 === 'up' ? '+ vs last 7 days' : trend7 === 'down' ? '- vs last 7 days' : '= vs last 7 days';
    }
  }

  tile('Waitlist signups', data.waitlistSignups?.days7 ?? '--',
    `${data.waitlistSignups?.today ?? '--'} today`,
    data.trends?.waitlistSignups?.days7);
  tile('Beta accounts', data.accountsCreated?.days7 ?? '--',
    `${data.accountsCreated?.today ?? '--'} today`,
    data.trends?.accountsCreated?.days7);
  tile('Feedback open', data.feedbackOpen ?? '--', null, null);
  tile('Privacy cases open', data.privacyCasesOpen ?? '--', null, null);
}

// ---------------------------------------------------------------------------
// Waitlist / Signups
// ---------------------------------------------------------------------------
let signupState = {status: '', q: '', marketing: false, earlyAccess: false, cursor: null, selected: new Set()};

async function renderSignups(section) {
  pageTitle(section, 'Waitlist');

  // Filter bar
  const filterBar = el('div', null, section);
  filterBar.className = 'filter-bar';
  const qInput = document.createElement('input');
  qInput.type = 'text';
  qInput.placeholder = 'Search email prefix...';
  qInput.className = 'search-input';
  qInput.value = signupState.q;
  filterBar.append(qInput);

  const statusSel = document.createElement('select');
  statusSel.className = 'filter-select';
  for (const v of ['', 'pending', 'confirmed', 'invited', 'joined']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v || 'All statuses';
    statusSel.append(o);
  }
  statusSel.value = signupState.status;
  filterBar.append(statusSel);

  const chips = el('div', null, section);
  chips.className = 'filter-chips';
  function mkChip(label, active, onclick) {
    const c = document.createElement('button');
    c.className = 'chip' + (active ? ' active' : '');
    c.textContent = label;
    c.onclick = onclick;
    chips.append(c);
  }
  mkChip('Marketing consent', signupState.marketing, () => {
    signupState.marketing = !signupState.marketing;
    signupState.cursor = null;
    loadTable();
  });
  mkChip('Early access', signupState.earlyAccess, () => {
    signupState.earlyAccess = !signupState.earlyAccess;
    signupState.cursor = null;
    loadTable();
  });

  // Action bar
  const actionBar = el('div', null, section);
  actionBar.className = 'actions';
  const inviteBtn = el('button', 'Invite selected', actionBar);
  inviteBtn.className = 'btn btn-primary btn-sm';
  inviteBtn.disabled = true;

  const csvBtn = el('button', 'Export CSV', actionBar);
  csvBtn.className = 'btn btn-secondary btn-sm';

  const tableWrap = el('div', null, section);
  tableWrap.className = 'table-wrap';

  const paginationDiv = el('div', null, section);
  paginationDiv.className = 'pagination';

  async function loadTable() {
    tableWrap.innerHTML = '<p class="loading-msg" style="padding:12px">Loading...</p>';
    signupState.selected.clear();
    inviteBtn.disabled = true;

    const qs = deriveSignupFilters({
      status: statusSel.value,
      q: qInput.value,
      marketing: signupState.marketing,
      earlyAccess: signupState.earlyAccess,
      cursor: signupState.cursor,
    });
    try {
      const data = await api('/v1/staff/signups' + (qs ? '?' + qs : ''));
      renderSignupsTable(tableWrap, data, inviteBtn, paginationDiv, loadTable);
    } catch (err) {
      tableWrap.replaceChildren();
      renderError(tableWrap, err);
    }
  }

  // Filter events
  let filterTimer;
  qInput.oninput = () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      signupState.q = qInput.value;
      signupState.cursor = null;
      loadTable();
    }, 350);
  };
  statusSel.onchange = () => {
    signupState.status = statusSel.value;
    signupState.cursor = null;
    loadTable();
  };

  inviteBtn.onclick = async () => {
    const ids = [...signupState.selected];
    if (!ids.length) return;
    inviteBtn.disabled = true;
    inviteBtn.textContent = 'Inviting...';
    try {
      const res = await api('/v1/staff/signups/invite', 'POST', {ids});
      showMsg(actionBar, `Invited ${res.invited}, skipped ${res.skipped}.`, 'success');
      signupState.selected.clear();
      loadTable();
    } catch (err) {
      showMsg(actionBar, err.message);
      inviteBtn.disabled = false;
      inviteBtn.textContent = 'Invite selected';
    }
  };

  csvBtn.onclick = async () => {
    csvBtn.disabled = true;
    try {
      // Trigger CSV download via a hidden link with the auth token in the header
      // We fetch it as a blob and create a download link
      const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
      const base = local ? location.origin : 'https://nekko-agent-api.fly.dev';
      const res = await fetch(base + '/v1/staff/signups/csv', {
        headers: {Authorization: 'Bearer ' + getToken()},
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('Export failed (' + res.status + ')');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nekko-signups-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showMsg(actionBar, err.message);
    } finally {
      csvBtn.disabled = false;
    }
  };

  loadTable();
}

function renderSignupsTable(container, data, inviteBtn, paginationDiv, reload) {
  container.replaceChildren();

  if (!data.rows?.length) {
    container.innerHTML = '<div class="empty-state">No signups found.</div>';
    paginationDiv.textContent = '';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['', 'Email', 'Source', 'Confirmed', 'Marketing', 'Status']) {
    el('th', h, hr);
  }
  const tbody = table.createTBody();

  for (const row of data.rows) {
    const tr = tbody.insertRow();
    // Checkbox
    const cbTd = tr.insertCell();
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'cb';
    cb.disabled = row.status !== 'confirmed';
    cb.onchange = () => {
      if (cb.checked) signupState.selected.add(row.id);
      else signupState.selected.delete(row.id);
      inviteBtn.disabled = signupState.selected.size === 0;
    };
    cbTd.append(cb);

    tr.insertCell().textContent = truncate(row.email, 32);
    tr.insertCell().textContent = truncate(row.source || '', 20);
    const confirmedTd = tr.insertCell();
    confirmedTd.textContent = row.confirmed_at ? formatDate(row.confirmed_at) : 'Pending';
    confirmedTd.style.color = row.confirmed_at ? '' : 'var(--ink-faint)';
    const marketTd = tr.insertCell();
    marketTd.textContent = row.marketing_opt_in ? 'Yes' : '';
    marketTd.style.color = row.marketing_opt_in ? 'var(--success)' : 'var(--ink-faint)';
    const statusTd = tr.insertCell();
    statusTd.append(badge(row.status, row.status));
  }

  container.append(table);

  // Pagination
  paginationDiv.replaceChildren();
  el('span', `${data.total ?? '?'} total`, paginationDiv);
  if (data.nextCursor) {
    const nextBtn = el('button', 'Next', paginationDiv);
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.onclick = () => {
      signupState.cursor = data.nextCursor;
      reload();
    };
  }
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------
async function renderUsers(section) {
  pageTitle(section, 'Users');

  const filterBar = el('div', null, section);
  filterBar.className = 'filter-bar';
  const qInput = document.createElement('input');
  qInput.type = 'text';
  qInput.placeholder = 'Search email prefix...';
  qInput.className = 'search-input';
  filterBar.append(qInput);

  const planSel = document.createElement('select');
  planSel.className = 'filter-select';
  for (const v of ['', 'free', 'trial', 'pro', 'team']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v || 'All plans';
    planSel.append(o);
  }
  filterBar.append(planSel);

  const tableWrap = el('div', null, section);
  tableWrap.className = 'table-wrap';
  const paginationDiv = el('div', null, section);
  paginationDiv.className = 'pagination';
  const detailArea = el('div', null, section);

  let userCursor = null;

  async function loadUsers() {
    tableWrap.innerHTML = '<p class="loading-msg" style="padding:12px">Loading...</p>';
    detailArea.replaceChildren();
    const p = new URLSearchParams();
    if (qInput.value.trim()) p.set('q', qInput.value.trim());
    if (planSel.value) p.set('plan', planSel.value);
    if (userCursor) p.set('cursor', userCursor);
    try {
      const data = await api('/v1/staff/users' + (p.toString() ? '?' + p.toString() : ''));
      renderUsersTable(tableWrap, data, detailArea, paginationDiv, loadUsers);
      userCursor = null;
    } catch (err) {
      tableWrap.replaceChildren();
      renderError(tableWrap, err);
    }
  }

  let timer;
  qInput.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { userCursor = null; loadUsers(); }, 350); };
  planSel.onchange = () => { userCursor = null; loadUsers(); };

  loadUsers();
}

function renderUsersTable(container, data, detailArea, paginationDiv, reload) {
  container.replaceChildren();
  if (!data.rows?.length) {
    container.innerHTML = '<div class="empty-state">No users found.</div>';
    paginationDiv.textContent = '';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Email', 'Plan', 'Created', 'Last seen', 'Devices', 'Country']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const user of data.rows) {
    const tr = tbody.insertRow();
    const emailTd = tr.insertCell();
    const emailBtn = document.createElement('button');
    emailBtn.className = 'btn btn-ghost btn-sm';
    emailBtn.textContent = truncate(user.email, 28);
    emailBtn.style.textAlign = 'left';
    emailBtn.onclick = () => openUserDetail(user.id, detailArea);
    emailTd.append(emailBtn);
    const planTd = tr.insertCell();
    planTd.append(badge(user.plan || 'free', user.plan || 'free'));
    tr.insertCell().textContent = formatDate(user.created_at);
    tr.insertCell().textContent = user.last_seen_at ? formatRelative(user.last_seen_at) : 'Never';
    tr.insertCell().textContent = user.devices_count ?? '0';
    tr.insertCell().textContent = user.country || '';
  }

  container.append(table);

  paginationDiv.replaceChildren();
  el('span', `${data.total ?? '?'} total`, paginationDiv);
  if (data.nextCursor) {
    const nextBtn = el('button', 'Next', paginationDiv);
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.onclick = () => { reload(); };
  }
}

async function openUserDetail(userId, container) {
  container.replaceChildren();
  el('p', 'Loading...', container).className = 'loading-msg';
  try {
    const user = await api('/v1/staff/users/' + userId);
    renderUserDetail(user, container);
  } catch (err) {
    container.replaceChildren();
    renderError(container, err);
  }
}

function renderUserDetail(user, container) {
  container.replaceChildren();
  const panel = el('div', null, container);
  panel.className = 'detail-panel';
  panel.style.marginTop = '16px';

  const closeBtn = el('button', 'Close', panel);
  closeBtn.className = 'btn btn-ghost btn-sm';
  closeBtn.style.marginBottom = '12px';
  closeBtn.onclick = () => container.replaceChildren();

  el('h3', truncate(user.email, 40), panel);

  function field(label, value) {
    if (!value && value !== 0) return;
    const d = el('div', null, panel);
    d.className = 'detail-field';
    el('div', label, d).className = 'detail-label';
    el('div', value, d).className = 'detail-value';
  }

  field('Plan', user.plan || 'free');
  field('Created', formatDate(user.created_at));
  field('Last seen', user.last_seen_at ? formatRelative(user.last_seen_at) : 'Never');
  field('Devices', String(user.devices_count ?? '0'));
  if (user.country) field('Country', user.country);

  if (user.has_pending_invite) {
    const banner = el('div', 'Invite pending.', panel);
    banner.className = 'banner banner-info';
    banner.style.marginTop = '10px';
    const resendBtn = el('button', 'Resend invite', panel);
    resendBtn.className = 'btn btn-secondary btn-sm';
    resendBtn.style.marginTop = '6px';
    resendBtn.onclick = async () => {
      resendBtn.disabled = true;
      try {
        await api('/v1/staff/users/' + user.id + '/resend-invite', 'POST');
        showMsg(panel, 'Invite resent.', 'success');
      } catch (err) {
        showMsg(panel, err.message);
        resendBtn.disabled = false;
      }
    };
  }

  if (user.audit?.length) {
    el('div', 'Your recent views', panel).className = 'group-label';
    for (const entry of user.audit.slice(0, 5)) {
      const row = el('div', null, panel);
      row.className = 'audit-entry';
      el('span', formatRelative(entry.at), row).className = 'audit-time';
      el('span', entry.action, row).className = 'audit-action';
    }
  }
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------
async function renderFeedback(section) {
  pageTitle(section, 'Feedback');

  const filterBar = el('div', null, section);
  filterBar.className = 'filter-bar';
  const statusSel = document.createElement('select');
  statusSel.className = 'filter-select';
  for (const v of ['', 'new', 'triaged', 'replied', 'closed']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v || 'All statuses';
    statusSel.append(o);
  }
  filterBar.append(statusSel);

  const assigneeSel = document.createElement('select');
  assigneeSel.className = 'filter-select';
  for (const v of ['', 'self', 'unassigned']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v === '' ? 'All assignees' : v === 'self' ? 'Assigned to me' : 'Unassigned';
    assigneeSel.append(o);
  }
  filterBar.append(assigneeSel);

  const splitLayout = el('div', null, section);
  splitLayout.className = 'split-layout';
  const leftPane = el('div', null, splitLayout);
  leftPane.className = 'split-left';
  const rightPane = el('div', null, splitLayout);
  rightPane.className = 'detail-panel';
  rightPane.textContent = '';

  const paginationDiv = el('div', null, leftPane);
  paginationDiv.className = 'pagination';
  paginationDiv.style.padding = '8px 10px';

  async function loadFeedback() {
    leftPane.replaceChildren();
    leftPane.append(paginationDiv);
    paginationDiv.textContent = 'Loading...';
    const p = new URLSearchParams();
    if (statusSel.value) p.set('status', statusSel.value);
    if (assigneeSel.value) p.set('assignee', assigneeSel.value);
    try {
      const data = await api('/v1/staff/feedback' + (p.toString() ? '?' + p.toString() : ''));
      renderFeedbackList(leftPane, paginationDiv, data, rightPane, loadFeedback);
    } catch (err) {
      leftPane.replaceChildren();
      renderError(leftPane, err);
    }
  }

  statusSel.onchange = loadFeedback;
  assigneeSel.onchange = loadFeedback;
  loadFeedback();
}

function renderFeedbackList(container, paginationDiv, data, detailPane, reload) {
  container.replaceChildren();
  paginationDiv.textContent = '';
  container.append(paginationDiv);

  if (!data.rows?.length) {
    el('div', 'No feedback yet.', container).className = 'empty-state';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Received', 'App', 'Status', 'Assignee', 'Message']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const fb of data.rows) {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.insertCell().textContent = formatRelative(fb.received_at);
    const appTd = tr.insertCell();
    if (fb.app) appTd.append(badge(fb.app, fb.app));
    const statusTd = tr.insertCell();
    statusTd.append(badge(fb.status || 'new', fb.status || 'new'));
    tr.insertCell().textContent = fb.assignee_email ? truncate(fb.assignee_email.split('@')[0], 12) : '—';
    tr.insertCell().textContent = truncate(fb.message || '', 60);
    tr.onclick = () => openFeedbackDetail(fb.id, detailPane, reload);
  }
  container.append(table);

  if (data.nextCursor) {
    paginationDiv.textContent = '';
    const nextBtn = el('button', 'Load more', paginationDiv);
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.onclick = reload;
  }
}

async function openFeedbackDetail(feedbackId, container, onUpdate) {
  container.replaceChildren();
  el('p', 'Loading...', container).className = 'loading-msg';
  try {
    const fb = await api('/v1/staff/feedback/' + feedbackId);
    renderFeedbackDetail(fb, container, onUpdate);
  } catch (err) {
    container.replaceChildren();
    renderError(container, err);
  }
}

function renderFeedbackDetail(fb, container, onUpdate) {
  container.replaceChildren();
  el('h3', 'Feedback detail', container);

  el('div', 'Message', container).className = 'detail-label';
  const msgPre = el('pre', null, container);
  msgPre.style.cssText = 'white-space:pre-wrap;font:inherit;font-size:12px;color:var(--ink);margin:0 0 10px;background:var(--surface);padding:10px;border-radius:6px';
  msgPre.textContent = fb.message || '';

  if (fb.app) {
    const appInfo = el('div', null, container);
    appInfo.className = 'detail-field';
    el('div', 'App info', appInfo).className = 'detail-label';
    const val = [fb.app, fb.version, fb.os, fb.arch].filter(Boolean).join(' · ');
    el('div', val, appInfo).className = 'detail-value';
  }

  // Screenshots
  if (fb.screenshots?.length) {
    el('div', 'Screenshots', container).className = 'detail-label';
    const thumbs = el('div', null, container);
    thumbs.className = 'screenshot-thumbs';
    for (const shot of fb.screenshots) {
      const img = document.createElement('img');
      img.className = 'screenshot-thumb';
      img.alt = 'Screenshot';
      // Fetch the image via authenticated request and create a blob URL
      img.onclick = () => openScreenshot(shot.url, container);
      // For the thumbnail, fetch and render
      fetchScreenshot(shot.url).then(blobUrl => { img.src = blobUrl; }).catch(() => { img.alt = 'Failed'; });
      thumbs.append(img);
    }
  }

  // Status and assignee
  el('div', null, container).className = 'rule';

  el('div', 'Status', container).className = 'detail-label';
  const statusSel = document.createElement('select');
  statusSel.className = 'filter-select';
  for (const v of ['new', 'triaged', 'replied', 'closed']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v.charAt(0).toUpperCase() + v.slice(1);
    statusSel.append(o);
  }
  statusSel.value = fb.status || 'new';
  container.append(statusSel);

  el('div', 'Internal notes', container).className = 'detail-label';
  const notesArea = document.createElement('textarea');
  notesArea.className = 'field-input';
  notesArea.style.height = '80px';
  notesArea.value = fb.internal_notes || '';
  notesArea.placeholder = 'Staff-only notes (not sent to the user)';
  container.append(notesArea);

  const saveBtn = el('button', 'Save', container);
  saveBtn.className = 'btn btn-secondary btn-sm';
  saveBtn.style.marginTop = '6px';
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      await api('/v1/staff/feedback/' + fb.id, 'PATCH', {
        status: statusSel.value,
        internal_notes: notesArea.value,
      });
      showMsg(container, 'Saved.', 'success');
      onUpdate?.();
    } catch (err) {
      showMsg(container, err.message);
      saveBtn.disabled = false;
    }
  };

  // Reply form
  el('div', null, container).className = 'rule';
  el('div', 'Reply', container).className = 'group-label';
  el('p', 'The person\'s email is not stored with the feedback. Enter a reply-to address.', container);

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.className = 'search-input';
  emailInput.placeholder = 'Recipient email';
  emailInput.style.width = '100%';
  container.append(emailInput);

  const subjectInput = document.createElement('input');
  subjectInput.type = 'text';
  subjectInput.className = 'search-input';
  subjectInput.placeholder = 'Subject';
  subjectInput.style.cssText = 'width:100%;margin-top:6px';
  container.append(subjectInput);

  const bodyArea = document.createElement('textarea');
  bodyArea.className = 'field-input';
  bodyArea.style.cssText = 'margin-top:6px;height:100px';
  bodyArea.placeholder = 'Reply body';
  container.append(bodyArea);

  const replyBtn = el('button', 'Send reply', container);
  replyBtn.className = 'btn btn-primary btn-sm';
  replyBtn.style.marginTop = '6px';
  replyBtn.onclick = async () => {
    if (!emailInput.value.trim() || !emailInput.checkValidity()) {
      showMsg(container, 'Enter a valid email address.');
      return;
    }
    if (!bodyArea.value.trim()) {
      showMsg(container, 'Reply body cannot be empty.');
      return;
    }
    replyBtn.disabled = true;
    try {
      await api('/v1/staff/feedback/' + fb.id + '/reply', 'POST', {
        to: emailInput.value.trim(),
        subject: subjectInput.value.trim() || 'Re: Feedback',
        body: bodyArea.value.trim(),
      });
      showMsg(container, 'Reply sent.', 'success');
      emailInput.value = '';
      bodyArea.value = '';
      onUpdate?.();
    } catch (err) {
      showMsg(container, err.message);
      replyBtn.disabled = false;
    }
  };
}

async function fetchScreenshot(url) {
  const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
  const base = local ? location.origin : 'https://nekko-agent-api.fly.dev';
  const fullUrl = url.startsWith('http') ? url : base + url;
  const res = await fetch(fullUrl, {
    headers: {Authorization: 'Bearer ' + getToken()},
    credentials: 'omit',
    cache: 'no-store',
  });
  if (!res.ok) throw new Error('Screenshot not available');
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

function openScreenshot(url, parent) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:100;display:flex;align-items:center;justify-content:center;cursor:pointer';
  overlay.onclick = () => overlay.remove();
  const img = document.createElement('img');
  img.style.cssText = 'max-width:90vw;max-height:90vh;border-radius:8px';
  img.alt = 'Screenshot';
  fetchScreenshot(url).then(blobUrl => { img.src = blobUrl; }).catch(() => { overlay.remove(); });
  overlay.append(img);
  document.body.append(overlay);
}

// ---------------------------------------------------------------------------
// Outreach
// ---------------------------------------------------------------------------
async function renderOutreach(section) {
  pageTitle(section, 'Outreach');

  const actionBar = el('div', null, section);
  actionBar.className = 'actions';
  const addBtn = el('button', 'Add contact', actionBar);
  addBtn.className = 'btn btn-primary btn-sm';
  const importBtn = el('button', 'Import CSV', actionBar);
  importBtn.className = 'btn btn-secondary btn-sm';

  const tableWrap = el('div', null, section);
  tableWrap.className = 'table-wrap';
  const detailArea = el('div', null, section);

  async function loadContacts() {
    tableWrap.innerHTML = '<p class="loading-msg" style="padding:12px">Loading...</p>';
    try {
      const data = await api('/v1/staff/outreach/contacts');
      renderOutreachTable(tableWrap, data, detailArea, loadContacts);
    } catch (err) {
      tableWrap.replaceChildren();
      renderError(tableWrap, err);
    }
  }

  addBtn.onclick = () => openOutreachEdit(null, detailArea, loadContacts);

  importBtn.onclick = () => {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.csv';
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      importBtn.disabled = true;
      const formData = new FormData();
      formData.append('file', file);
      try {
        const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
        const base = local ? location.origin : 'https://nekko-agent-api.fly.dev';
        const res = await fetch(base + '/v1/staff/outreach/contacts/import', {
          method: 'POST',
          headers: {Authorization: 'Bearer ' + getToken()},
          credentials: 'omit',
          body: formData,
        });
        if (!res.ok) throw new Error('Import failed (' + res.status + ')');
        const result = await res.json();
        showMsg(actionBar, `Imported ${result.imported}, skipped ${result.skipped}.`, 'success');
        loadContacts();
      } catch (err) {
        showMsg(actionBar, err.message);
      } finally {
        importBtn.disabled = false;
      }
    };
    fileInput.click();
  };

  loadContacts();
}

function renderOutreachTable(container, data, detailArea, reload) {
  container.replaceChildren();
  if (!data.rows?.length) {
    container.innerHTML = '<div class="empty-state">No outreach contacts yet.</div>';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Name', 'Email', 'Type', 'Status', 'Last contact', 'Next step']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const c of data.rows) {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.insertCell().textContent = c.name;
    tr.insertCell().textContent = truncate(c.email, 28);
    const typeTd = tr.insertCell();
    typeTd.append(badge(c.type, c.type));
    const statusTd = tr.insertCell();
    statusTd.append(badge(c.status, c.status));
    tr.insertCell().textContent = c.last_contact_at ? formatDate(c.last_contact_at) : '—';
    tr.insertCell().textContent = truncate(c.next_step || '', 40);
    tr.onclick = () => openOutreachEdit(c, detailArea, reload);
  }

  container.append(table);
}

function openOutreachEdit(contact, container, onSave) {
  container.replaceChildren();
  const panel = el('div', null, container);
  panel.className = 'detail-panel';
  panel.style.marginTop = '16px';

  const closeBtn = el('button', 'Close', panel);
  closeBtn.className = 'btn btn-ghost btn-sm';
  closeBtn.style.marginBottom = '10px';
  closeBtn.onclick = () => container.replaceChildren();

  el('h3', contact ? 'Edit contact' : 'New contact', panel);

  const fields = [
    ['name', 'Name', 'text', contact?.name || ''],
    ['email', 'Email', 'email', contact?.email || ''],
    ['next_step', 'Next step', 'text', contact?.next_step || ''],
  ];
  const inputs = {};
  for (const [key, label, type, def] of fields) {
    const g = el('div', null, panel);
    g.className = 'field-group';
    g.style.marginBottom = '8px';
    el('label', label, g).className = 'field-label';
    const inp = document.createElement('input');
    inp.type = type;
    inp.className = 'field-input';
    inp.value = def;
    g.append(inp);
    inputs[key] = inp;
  }

  // Type select
  const typeG = el('div', null, panel);
  typeG.className = 'field-group';
  typeG.style.marginBottom = '8px';
  el('label', 'Type', typeG).className = 'field-label';
  const typeSel = document.createElement('select');
  typeSel.className = 'field-input';
  for (const v of ['creator', 'press', 'partner', 'customer']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v.charAt(0).toUpperCase() + v.slice(1);
    typeSel.append(o);
  }
  typeSel.value = contact?.type || 'creator';
  typeG.append(typeSel);

  // Status select
  const statusG = el('div', null, panel);
  statusG.className = 'field-group';
  statusG.style.marginBottom = '8px';
  el('label', 'Status', statusG).className = 'field-label';
  const statusSel = document.createElement('select');
  statusSel.className = 'field-input';
  for (const v of ['active', 'paused', 'done']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v.charAt(0).toUpperCase() + v.slice(1);
    statusSel.append(o);
  }
  statusSel.value = contact?.status || 'active';
  statusG.append(statusSel);

  // Notes
  const notesG = el('div', null, panel);
  notesG.className = 'field-group';
  notesG.style.marginBottom = '8px';
  el('label', 'Notes (Markdown)', notesG).className = 'field-label';
  const notesArea = document.createElement('textarea');
  notesArea.className = 'field-input';
  notesArea.value = contact?.notes || '';
  notesG.append(notesArea);

  const saveBtn = el('button', contact ? 'Save changes' : 'Add contact', panel);
  saveBtn.className = 'btn btn-primary btn-sm';
  saveBtn.onclick = async () => {
    if (!inputs.name.value.trim() || !inputs.email.value.trim()) {
      showMsg(panel, 'Name and email are required.');
      return;
    }
    saveBtn.disabled = true;
    const body = {
      name: inputs.name.value.trim(),
      email: inputs.email.value.trim(),
      type: typeSel.value,
      status: statusSel.value,
      next_step: inputs.next_step.value.trim(),
      notes: notesArea.value,
    };
    try {
      if (contact) {
        await api('/v1/staff/outreach/contacts/' + contact.id, 'PATCH', body);
      } else {
        await api('/v1/staff/outreach/contacts', 'POST', body);
      }
      container.replaceChildren();
      onSave?.();
    } catch (err) {
      showMsg(panel, err.message);
      saveBtn.disabled = false;
    }
  };
}

// ---------------------------------------------------------------------------
// Newsletters
// ---------------------------------------------------------------------------
async function renderNewsletters(section) {
  pageTitle(section, 'Newsletters');

  const isAdmin = staffAccount?.role === 'admin';

  const listArea = el('div', null, section);
  const composeArea = el('div', null, section);

  const newBtn = el('button', 'New newsletter', section);
  newBtn.className = 'btn btn-secondary btn-sm';
  newBtn.style.marginBottom = '16px';
  newBtn.onclick = () => openNewsletterCompose(null, composeArea, loadNewsletters, isAdmin);

  async function loadNewsletters() {
    listArea.innerHTML = '<p class="loading-msg">Loading...</p>';
    try {
      const data = await api('/v1/staff/newsletters');
      renderNewsletterList(listArea, data, composeArea, loadNewsletters, isAdmin);
    } catch (err) {
      listArea.replaceChildren();
      renderError(listArea, err);
    }
  }

  loadNewsletters();
}

function renderNewsletterList(container, data, composeArea, reload, isAdmin) {
  container.replaceChildren();
  if (!data.rows?.length) {
    el('div', 'No newsletters yet.', container).className = 'empty-state';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Subject', 'Status', 'Audience', 'Created', '']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const nl of data.rows) {
    const tr = tbody.insertRow();
    tr.insertCell().textContent = truncate(nl.subject, 50);
    const statusTd = tr.insertCell();
    statusTd.append(badge(nl.status, nl.status));
    tr.insertCell().textContent = nl.total_count != null ? String(nl.total_count) : '—';
    tr.insertCell().textContent = formatDate(nl.created_at);
    const actTd = tr.insertCell();
    if (nl.status === 'draft') {
      const editBtn = el('button', 'Edit', actTd);
      editBtn.className = 'btn btn-ghost btn-sm';
      editBtn.onclick = () => openNewsletterCompose(nl, composeArea, reload, isAdmin);
    }
    if (nl.status === 'sending') {
      const progressBtn = el('button', 'View', actTd);
      progressBtn.className = 'btn btn-ghost btn-sm';
      progressBtn.onclick = () => openNewsletterProgress(nl, composeArea);
    }
  }

  container.append(table);
}

function openNewsletterCompose(newsletter, container, onSave, isAdmin) {
  container.replaceChildren();
  el('h2', newsletter ? 'Edit newsletter' : 'New newsletter', container);

  const closeBtn = el('button', 'Cancel', container);
  closeBtn.className = 'btn btn-ghost btn-sm';
  closeBtn.style.marginBottom = '12px';
  closeBtn.onclick = () => container.replaceChildren();

  // Subject
  const subjectG = el('div', null, container);
  subjectG.className = 'field-group';
  subjectG.style.marginBottom = '10px';
  el('label', 'Subject', subjectG).className = 'field-label';
  const subjectInput = document.createElement('input');
  subjectInput.type = 'text';
  subjectInput.className = 'field-input';
  subjectInput.value = newsletter?.subject || '';
  subjectInput.maxLength = 500;
  subjectG.append(subjectInput);

  // Body + preview
  el('div', 'Body (Markdown)', container).className = 'field-label';
  const editorRow = el('div', null, container);
  editorRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:4px';
  const bodyArea = document.createElement('textarea');
  bodyArea.className = 'field-input tall';
  bodyArea.value = newsletter?.body_md || '';
  bodyArea.placeholder = 'Write your newsletter in Markdown...';
  editorRow.append(bodyArea);

  const previewPane = el('div', null, editorRow);
  previewPane.className = 'preview-pane';
  previewPane.innerHTML = '<span class="preview-empty">Preview will appear here</span>';

  function updatePreview() {
    const html = markdownToHtml(bodyArea.value);
    previewPane.innerHTML = html || '<span class="preview-empty">Preview will appear here</span>';
  }
  bodyArea.oninput = updatePreview;
  if (newsletter?.body_md) updatePreview();

  // Audience count
  const audienceDiv = el('div', '...', container);
  audienceDiv.className = 'audience-count';
  api('/v1/staff/newsletters/audience-count').then(r => {
    audienceDiv.textContent = `Estimated audience: ${r.count ?? '?'} recipients`;
  }).catch(() => {
    audienceDiv.textContent = 'Audience count unavailable';
  });

  // Actions
  const actions = el('div', null, container);
  actions.className = 'actions';

  const saveBtn = el('button', 'Save draft', actions);
  saveBtn.className = 'btn btn-secondary btn-sm';

  const testBtn = el('button', 'Send test email', actions);
  testBtn.className = 'btn btn-ghost btn-sm';

  const sendBtn = el('button', 'Send newsletter', actions);
  sendBtn.className = 'btn btn-primary btn-sm';
  sendBtn.disabled = !isAdmin;
  if (!isAdmin) sendBtn.title = 'Admin role required to send newsletters';

  async function saveOrUpdate(status) {
    const body = {subject: subjectInput.value.trim(), body_md: bodyArea.value.trim()};
    if (!body.subject || !body.body_md) {
      showMsg(container, 'Subject and body are required.');
      return null;
    }
    if (newsletter?.id) {
      return await api('/v1/staff/newsletters/' + newsletter.id, 'PATCH', {...body, status});
    }
    return await api('/v1/staff/newsletters', 'POST', body);
  }

  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      await saveOrUpdate('draft');
      showMsg(container, 'Draft saved.', 'success');
      onSave?.();
    } catch (err) {
      showMsg(container, err.message);
    } finally {
      saveBtn.disabled = false;
    }
  };

  testBtn.onclick = async () => {
    testBtn.disabled = true;
    try {
      const draft = await saveOrUpdate('draft');
      if (!draft) return;
      await api('/v1/staff/newsletters/' + (draft.id || newsletter?.id) + '/test', 'POST');
      showMsg(container, 'Test email sent to your account.', 'success');
    } catch (err) {
      showMsg(container, err.message);
    } finally {
      testBtn.disabled = false;
    }
  };

  sendBtn.onclick = async () => {
    if (!isAdmin) return;
    if (!confirm('Send this newsletter to all opted-in recipients? This cannot be undone.')) return;
    sendBtn.disabled = true;
    try {
      const draft = await saveOrUpdate('draft');
      if (!draft) return;
      await api('/v1/staff/newsletters/' + (draft.id || newsletter?.id) + '/send', 'POST');
      showMsg(container, 'Newsletter queued for sending.', 'success');
      onSave?.();
      container.replaceChildren();
    } catch (err) {
      showMsg(container, err.message);
      sendBtn.disabled = false;
    }
  };
}

function openNewsletterProgress(newsletter, container) {
  container.replaceChildren();
  el('h2', 'Send progress: ' + truncate(newsletter.subject, 40), container);

  const progressFill = document.createElement('div');
  const progressBar = el('div', null, container);
  progressBar.className = 'progress-bar';
  progressFill.className = 'progress-fill';
  progressFill.style.width = '0%';
  progressBar.append(progressFill);

  const statusEl = el('p', '', container);

  const closeBtn = el('button', 'Close', container);
  closeBtn.className = 'btn btn-ghost btn-sm';
  closeBtn.onclick = () => container.replaceChildren();

  let timer;
  async function poll() {
    try {
      const data = await api('/v1/staff/newsletters/' + newsletter.id);
      const pct = data.total_count ? Math.round((data.sent_count / data.total_count) * 100) : 0;
      progressFill.style.width = pct + '%';
      statusEl.textContent = `${data.sent_count ?? 0} / ${data.total_count ?? '?'} sent · ${data.failed_count ?? 0} failed · ${data.status}`;
      if (data.status === 'sending') {
        timer = setTimeout(poll, 10_000);
      }
    } catch (err) {
      clearTimeout(timer);
      renderError(container, err);
    }
  }
  poll();
  container.addEventListener('remove', () => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------
async function renderNotifications(section) {
  pageTitle(section, 'Notifications');

  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches
    || navigator.standalone === true;

  // iOS non-standalone warning
  if (isIOS && !isStandalone) {
    const banner = el('div', null, section);
    banner.className = 'banner banner-info';
    banner.innerHTML = '<strong>Add to Home Screen first.</strong> On iOS, push notifications require the app to be installed as a PWA. Tap the Share icon in Safari then "Add to Home Screen". Once added, return here to enable notifications.';
    banner.style.marginBottom = '16px';
  }

  // Enable / disable notifications button
  const pushSection = el('div', null, section);
  el('div', 'Push notifications', pushSection).className = 'group-label';

  const enableBtn = el('button', null, pushSection);
  enableBtn.className = 'btn btn-primary btn-sm';
  enableBtn.style.marginBottom = '14px';

  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    enableBtn.textContent = 'Push not supported on this browser';
    enableBtn.disabled = true;
  } else {
    updatePushButton(enableBtn);
  }

  // Notification event toggles
  el('div', 'Events', section).className = 'group-label';

  let prefsData;
  try {
    prefsData = await api('/v1/staff/notifications/prefs');
  } catch {
    prefsData = {events: {}, email_digest: false};
  }

  const EVENT_LABELS = {
    waitlist_signup: ['New waitlist signup', 'When a signup row is confirmed'],
    account_created: ['New beta account', 'When a new user account is created'],
    feedback_received: ['New feedback', 'When a feedback message is received'],
    privacy_case_filed: ['Privacy case filed', 'When a new privacy request arrives'],
    newsletter_finished: ['Newsletter finished', 'When a newsletter send completes'],
  };

  const togglesEl = el('div', null, section);

  for (const [key, [title, desc]] of Object.entries(EVENT_LABELS)) {
    const row = el('div', null, togglesEl);
    row.className = 'toggle-row';
    const info = el('div', null, row);
    info.className = 'toggle-info';
    el('div', title, info).className = 'toggle-title';
    el('div', desc, info).className = 'toggle-desc';

    const sw = document.createElement('label');
    sw.className = 'switch';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = prefsData.events?.[key] ?? true;
    inp.onchange = async () => {
      try {
        await api('/v1/staff/notifications/prefs', 'PATCH', {events: {[key]: inp.checked}});
      } catch (err) {
        inp.checked = !inp.checked;
        showMsg(togglesEl, err.message);
      }
    };
    const track = document.createElement('span');
    track.className = 'switch-track';
    sw.append(inp, track);
    row.append(sw);
  }

  // Email digest toggle
  const digestRow = el('div', null, section);
  digestRow.className = 'toggle-row';
  digestRow.style.marginTop = '10px';
  const digestInfo = el('div', null, digestRow);
  digestInfo.className = 'toggle-info';
  el('div', 'Daily email digest', digestInfo).className = 'toggle-title';
  el('div', 'One email per day at 06:00 JST summarising overnight events', digestInfo).className = 'toggle-desc';
  const digestSw = document.createElement('label');
  digestSw.className = 'switch';
  const digestInp = document.createElement('input');
  digestInp.type = 'checkbox';
  digestInp.checked = prefsData.email_digest ?? true;
  digestInp.onchange = async () => {
    try {
      await api('/v1/staff/notifications/prefs', 'PATCH', {email_digest: digestInp.checked});
    } catch (err) {
      digestInp.checked = !digestInp.checked;
      showMsg(section, err.message);
    }
  };
  const digestTrack = document.createElement('span');
  digestTrack.className = 'switch-track';
  digestSw.append(digestInp, digestTrack);
  digestRow.append(digestSw);

  // Devices list
  el('div', 'Registered devices', section).className = 'group-label';
  el('p', 'Devices with push notifications enabled on this account.', section);

  const devicesEl = el('div', null, section);
  loadDevices(devicesEl);

  async function loadDevices(container) {
    container.innerHTML = '<p class="loading-msg">Loading devices...</p>';
    try {
      const data = await api('/v1/staff/push/subscriptions');
      renderDevices(container, data, loadDevices.bind(null, container));
    } catch {
      container.innerHTML = '<p class="loading-msg">Could not load devices.</p>';
    }
  }

  enableBtn.onclick = async () => {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      // Already granted: subscribe
      await subscribePush(enableBtn, devicesEl);
    } else if (Notification.permission === 'denied') {
      showMsg(section, 'Notifications are blocked. Enable them in your browser settings.');
    } else {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        await subscribePush(enableBtn, devicesEl);
      } else {
        showMsg(section, 'Notification permission was not granted.');
      }
    }
    updatePushButton(enableBtn);
  };

  // Admin global defaults
  if (staffAccount?.role === 'admin') {
    el('div', null, section).className = 'rule';
    el('div', 'Global defaults (admin)', section).className = 'group-label';
    el('p', 'Set the default notification preferences for new staff members.', section);
    const saveDefaultsBtn = el('button', 'Save current settings as defaults', section);
    saveDefaultsBtn.className = 'btn btn-secondary btn-sm';
    saveDefaultsBtn.onclick = async () => {
      saveDefaultsBtn.disabled = true;
      try {
        await api('/v1/staff/notifications/defaults', 'PUT', {
          events: prefsData.events,
          email_digest: digestInp.checked,
        });
        showMsg(section, 'Defaults updated.', 'success');
      } catch (err) {
        showMsg(section, err.message);
        saveDefaultsBtn.disabled = false;
      }
    };
  }
}

function updatePushButton(btn) {
  if (!('Notification' in window)) {
    btn.textContent = 'Push not supported';
    btn.disabled = true;
    return;
  }
  if (Notification.permission === 'granted') {
    btn.textContent = 'Enable notifications on this device';
    btn.disabled = false;
  } else if (Notification.permission === 'denied') {
    btn.textContent = 'Notifications blocked (check browser settings)';
    btn.disabled = true;
  } else {
    btn.textContent = 'Enable notifications on this device';
    btn.disabled = false;
  }
}

async function subscribePush(btn, devicesEl) {
  btn.disabled = true;
  btn.textContent = 'Subscribing...';
  try {
    const reg = await navigator.serviceWorker.ready;
    const keyData = await api('/v1/staff/push/vapid-public-key');
    const applicationServerKey = base64urlToUint8Array(keyData.publicKey);
    const sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey});
    const subJson = sub.toJSON();
    await api('/v1/staff/push/subscriptions', 'POST', {
      endpoint: subJson.endpoint,
      p256dh: subJson.keys?.p256dh,
      auth: subJson.keys?.auth,
    });
    showMsg(devicesEl?.parentElement ?? document.body, 'Notifications enabled on this device.', 'success');
    if (devicesEl) {
      devicesEl.innerHTML = '';
      loadDevicesList(devicesEl);
    }
  } catch (err) {
    showMsg(btn.parentElement ?? document.body, 'Could not subscribe: ' + err.message);
  } finally {
    btn.disabled = false;
    updatePushButton(btn);
  }
}

async function loadDevicesList(container) {
  container.innerHTML = '<p class="loading-msg">Loading devices...</p>';
  try {
    const data = await api('/v1/staff/push/subscriptions');
    renderDevices(container, data, () => loadDevicesList(container));
  } catch {
    container.innerHTML = '<p class="loading-msg">Could not load devices.</p>';
  }
}

function renderDevices(container, data, reload) {
  container.replaceChildren();
  if (!data.subscriptions?.length) {
    el('p', 'No devices registered yet.', container).className = 'loading-msg';
    return;
  }
  for (const sub of data.subscriptions) {
    const row = el('div', null, container);
    row.className = 'device-row';
    const info = el('div', null, row);
    el('div', sub.device_name || 'Unknown device', info).className = 'device-name';
    el('div', 'Added ' + formatDate(sub.created_at), info).className = 'device-sub';
    const removeBtn = el('button', 'Remove', row);
    removeBtn.className = 'btn btn-ghost btn-sm device-remove';
    removeBtn.onclick = async () => {
      removeBtn.disabled = true;
      try {
        await api('/v1/staff/push/subscriptions/' + sub.id, 'DELETE');
        reload();
      } catch (err) {
        showMsg(container, err.message);
        removeBtn.disabled = false;
      }
    };
  }
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------
async function renderAudit(section) {
  pageTitle(section, 'Audit log');

  const filterBar = el('div', null, section);
  filterBar.className = 'filter-bar';
  const actionSel = document.createElement('select');
  actionSel.className = 'filter-select';
  const AUDIT_ACTIONS = ['', 'view_user', 'export_signups', 'send_invite', 'reply_feedback',
    'set_feedback_status', 'newsletter_send', 'newsletter_schedule', 'newsletter_cancel',
    'view_privacy_case', 'update_privacy_case', 'setting_change', 'view_audit_log'];
  for (const v of AUDIT_ACTIONS) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v || 'All actions';
    actionSel.append(o);
  }
  filterBar.append(actionSel);

  const container = el('div', null, section);

  async function loadAudit() {
    container.innerHTML = '<p class="loading-msg">Loading...</p>';
    const p = new URLSearchParams();
    if (actionSel.value) p.set('action', actionSel.value);
    try {
      const data = await api('/v1/staff/audit' + (p.toString() ? '?' + p.toString() : ''));
      renderAuditLog(container, data);
    } catch (err) {
      container.replaceChildren();
      renderError(container, err);
    }
  }

  actionSel.onchange = loadAudit;
  loadAudit();
}

function renderAuditLog(container, data) {
  container.replaceChildren();
  if (!data.rows?.length) {
    el('div', 'No audit entries found.', container).className = 'empty-state';
    return;
  }
  for (const entry of data.rows) {
    const row = el('div', null, container);
    row.className = 'audit-entry';
    el('span', formatRelative(entry.created_at), row).className = 'audit-time';
    const right = el('div', null, row);
    el('div', entry.action, right).className = 'audit-action';
    el('div', entry.actor_email + (entry.target_id ? ' · ' + (entry.target_kind || '') + ' ' + truncate(entry.target_id, 12) : ''), right).className = 'audit-actor';
  }
  if (data.nextCursor) {
    el('p', 'More entries available', container).className = 'loading-msg';
  }
}

// ---------------------------------------------------------------------------
// Staff members (admin only)
// ---------------------------------------------------------------------------
async function renderStaff(section) {
  pageTitle(section, 'Staff members');

  if (staffAccount?.role !== 'admin') {
    el('p', 'Admin role required to manage staff.', section);
    return;
  }

  const container = el('div', null, section);

  async function loadStaff() {
    container.innerHTML = '<p class="loading-msg">Loading...</p>';
    try {
      const data = await api('/v1/staff/members');
      renderStaffTable(container, data, loadStaff);
    } catch (err) {
      container.replaceChildren();
      renderError(container, err);
    }
  }

  loadStaff();
}

function renderStaffTable(container, data, reload) {
  container.replaceChildren();
  if (!data.rows?.length) {
    el('div', 'No staff members found.', container).className = 'empty-state';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Email', 'Role', 'Added', 'Actions']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const member of data.rows) {
    const tr = tbody.insertRow();
    tr.insertCell().textContent = member.email;
    const roleTd = tr.insertCell();
    roleTd.append(badge(member.role, member.role));
    tr.insertCell().textContent = formatDate(member.created_at);
    const actTd = tr.insertCell();
    if (member.email !== staffAccount.email) {
      const toggleBtn = el('button',
        member.role === 'admin' ? 'Demote to staff' : 'Promote to admin',
        actTd);
      toggleBtn.className = 'btn btn-ghost btn-sm';
      toggleBtn.onclick = async () => {
        toggleBtn.disabled = true;
        try {
          await api('/v1/staff/members/' + member.id, 'PATCH', {
            role: member.role === 'admin' ? 'staff' : 'admin',
          });
          reload();
        } catch (err) {
          showMsg(container, err.message);
          toggleBtn.disabled = false;
        }
      };
    } else {
      actTd.textContent = '(you)';
      actTd.style.color = 'var(--ink-faint)';
    }
  }

  container.append(table);
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
boot();
