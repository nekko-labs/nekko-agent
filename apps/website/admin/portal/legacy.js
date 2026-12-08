/**
 * The sections the team dashboard already had (waitlist, users, feedback, outreach,
 * newsletters, notifications, audit log, staff), moved into the admin portal's frame.
 * Their behaviour is unchanged; the frame supplies the API client and the account.
 * Spec: spec/platform/team-dashboard.md.
 */
import {
  formatDate, formatRelative, deriveSignupFilters, markdownToHtml,
  truncate, base64urlToUint8Array,
} from '../helpers.js';

let api = async () => { throw new Error('not mounted'); };
let getToken = () => '';
let apiBase = '';
let staffAccount = null;

/** A portal view for one of the older sections. */
export function legacyView(key) {
  return async (ctx, page) => {
    api = ctx.api;
    getToken = ctx.token || (() => '');
    apiBase = ctx.apiBase || '';
    staffAccount = ctx.account;
    const section = document.createElement('section');
    section.className = 'np-legacy';
    page.replaceChildren(section);
    await SECTIONS[key](section);
  };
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

/** Plain words for the API's error codes; anything else keeps the client's own message. */
const ERROR_WORDS = {
  'admin-required': 'Only an admin can do this.',
  'rate-limited': 'Too many requests. Wait a minute and try again.',
  'not-draft': 'Only a draft can be changed or sent.',
  'send-in-progress': 'Another newsletter from you is still sending.',
  duplicate: 'A contact with that email and type already exists.',
  'not-invited': 'This person has no pending invite.',
  'cannot-demote-self': 'You cannot take the admin role from your own account.',
  'invalid-email': 'Enter a valid email address.',
  'empty-body': 'Write something before sending.',
  'no-ids': 'Select at least one signup.',
  'not-configured': 'This is not set up on this server.',
  'invalid-subscription': 'This browser did not give a usable push subscription.',
  'file-too-large': 'That file is too large. The limit is 1 MB.',
  'empty-file': 'That file is empty.',
};
function say(err) {
  return ERROR_WORDS[err?.code] || err?.message || 'The action was not completed. Try again.';
}

function renderError(parent, err) {
  const d = el('div', null, parent);
  d.className = 'error-state';
  if (err.status === 401) {
    d.textContent = 'Your session ended. Reload the page to sign in again.';
  } else if (err.status === 404 || err.status === 503) {
    d.textContent = 'This section is not available yet. The API may still be deploying.';
  } else {
    d.textContent = say(err);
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
// Waitlist / Signups
// ---------------------------------------------------------------------------
let signupState = {status: '', q: '', marketing: false, earlyAccess: false, cursor: null, selected: new Set()};

async function renderSignups(section) {
  pageTitle(section, 'Waitlist');
  signupState.cursor = null;
  signupState.selected.clear();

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
      const bad = res.errors?.length ? `, ${res.errors.length} not valid` : '';
      showMsg(actionBar, `Invited ${res.invited}, skipped ${res.skipped}${bad}.`, 'success');
      signupState.selected.clear();
      loadTable();
    } catch (err) {
      showMsg(actionBar, say(err));
      inviteBtn.disabled = false;
    } finally {
      inviteBtn.textContent = 'Invite selected';
    }
  };

  csvBtn.onclick = async () => {
    csvBtn.disabled = true;
    try {
      // Trigger CSV download via a hidden link with the auth token in the header
      // We fetch it as a blob and create a download link
      const base = apiBase;
      const res = await fetch(base + '/v1/staff/signups/csv', {
        headers: {Authorization: 'Bearer ' + getToken()},
        credentials: 'omit',
        cache: 'no-store',
      });
      if (res.status === 429) throw new Error('Too many exports this hour. Try again later.');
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
      showMsg(actionBar, 'Export downloaded.', 'success');
    } catch (err) {
      showMsg(actionBar, say(err));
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

  async function loadUsers(cursor = null) {
    tableWrap.innerHTML = '<p class="loading-msg" style="padding:12px">Loading...</p>';
    detailArea.replaceChildren();
    const p = new URLSearchParams();
    if (qInput.value.trim()) p.set('q', qInput.value.trim());
    if (planSel.value) p.set('plan', planSel.value);
    if (cursor) p.set('cursor', cursor);
    try {
      const data = await api('/v1/staff/users' + (p.toString() ? '?' + p.toString() : ''));
      renderUsersTable(tableWrap, data, detailArea, paginationDiv, loadUsers);
      if (cursor) {
        const firstBtn = el('button', 'First page', paginationDiv);
        firstBtn.className = 'btn btn-ghost btn-sm';
        firstBtn.onclick = () => loadUsers();
      }
    } catch (err) {
      tableWrap.replaceChildren();
      renderError(tableWrap, err);
    }
  }

  let timer;
  qInput.oninput = () => { clearTimeout(timer); timer = setTimeout(() => loadUsers(), 350); };
  planSel.onchange = () => loadUsers();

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
    tr.insertCell().textContent = user.country || 'Unknown';
  }

  container.append(table);

  paginationDiv.replaceChildren();
  el('span', `${data.total ?? '?'} total`, paginationDiv);
  if (data.nextCursor) {
    const nextBtn = el('button', 'Next', paginationDiv);
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.onclick = () => reload(data.nextCursor);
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
        showMsg(panel, say(err));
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
/** A date-only string such as 2026-12-06, shown as the same calendar day in any time zone. */
const dayLabel = day => (day ? formatDate(day + 'T12:00:00') : '');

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
  for (const v of ['', 'me', 'unassigned']) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v === '' ? 'All assignees' : v === 'me' ? 'Assigned to me' : 'Unassigned';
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

  async function loadFeedback(cursor = null) {
    if (!cursor) {
      leftPane.replaceChildren();
      leftPane.append(paginationDiv);
    }
    paginationDiv.textContent = 'Loading...';
    const p = new URLSearchParams();
    if (statusSel.value) p.set('status', statusSel.value);
    if (assigneeSel.value) p.set('assignee', assigneeSel.value);
    if (cursor) p.set('cursor', cursor);
    try {
      const data = await api('/v1/staff/feedback' + (p.toString() ? '?' + p.toString() : ''));
      renderFeedbackList(leftPane, paginationDiv, data, rightPane, () => loadFeedback(), loadFeedback, !!cursor);
    } catch (err) {
      leftPane.replaceChildren();
      renderError(leftPane, err);
    }
  }

  statusSel.onchange = () => loadFeedback();
  assigneeSel.onchange = () => loadFeedback();
  loadFeedback();
}

function renderFeedbackList(container, paginationDiv, data, detailPane, reload, loadMore, append) {
  paginationDiv.textContent = '';

  if (!data.rows?.length && !append) {
    container.replaceChildren(paginationDiv);
    el('div', 'No feedback found.', container).className = 'empty-state';
    return;
  }

  let table = container.querySelector('table');
  if (!table || !append) {
    container.replaceChildren(paginationDiv);
    table = document.createElement('table');
    const thead = table.createTHead();
    const hr = thead.insertRow();
    for (const h of ['Received', 'App', 'Status', 'Assignee', 'Message']) el('th', h, hr);
    table.createTBody();
    container.append(table);
  }
  const tbody = table.tBodies[0];

  for (const fb of data.rows) {
    const tr = tbody.insertRow();
    tr.style.cursor = 'pointer';
    tr.insertCell().textContent = dayLabel(fb.received_on);
    const appTd = tr.insertCell();
    if (fb.app) {
      const b = badge(fb.app, fb.app);
      if (fb.app_version) b.title = 'Version ' + fb.app_version;
      appTd.append(b);
    }
    const statusTd = tr.insertCell();
    statusTd.append(badge(fb.status || 'new', fb.status || 'new'));
    tr.insertCell().textContent = fb.assignee_id ? 'Assigned' : 'Unassigned';
    tr.insertCell().textContent = truncate(fb.message_preview || '', 60) + (fb.has_screenshots ? ' (screenshot)' : '');
    tr.onclick = () => openFeedbackDetail(fb.id, detailPane, reload);
  }

  el('span', `${data.total ?? '?'} total`, paginationDiv);
  if (data.nextCursor) {
    const nextBtn = el('button', 'Load more', paginationDiv);
    nextBtn.className = 'btn btn-secondary btn-sm';
    nextBtn.style.marginLeft = '8px';
    nextBtn.onclick = () => loadMore(data.nextCursor);
  }
}

async function openFeedbackDetail(feedbackId, container, onUpdate, note) {
  container.replaceChildren();
  el('p', 'Loading...', container).className = 'loading-msg';
  try {
    const fb = await api('/v1/staff/feedback/' + feedbackId);
    renderFeedbackDetail(fb, container, onUpdate);
    if (note) showMsg(container, note, 'success');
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

  const info = fb.app_info;
  if (info?.app) {
    const appInfo = el('div', null, container);
    appInfo.className = 'detail-field';
    el('div', 'App info', appInfo).className = 'detail-label';
    const val = [info.app, info.version, info.os, info.osVersion, info.arch].filter(Boolean).join(' · ');
    el('div', val, appInfo).className = 'detail-value';
  }
  el('div', 'Received ' + dayLabel(fb.received_on), container).className = 'detail-value';

  // Screenshots: the API hands out a short-lived signed address for each one.
  if (fb.screenshots?.length) {
    el('div', 'Screenshots', container).className = 'detail-label';
    const thumbs = el('div', null, container);
    thumbs.className = 'screenshot-thumbs';
    for (const shot of fb.screenshots) {
      const img = document.createElement('img');
      img.className = 'screenshot-thumb';
      img.alt = 'Screenshot ' + (shot.position + 1);
      img.onclick = () => openScreenshot(fb.id, shot.position);
      fetchScreenshot(fb.id, shot.position).then(blobUrl => { img.src = blobUrl; }).catch(err => {
        img.alt = say(err);
        img.title = say(err);
      });
      thumbs.append(img);
    }
  }

  // Status and notes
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
      showMsg(container, say(err));
    } finally {
      saveBtn.disabled = false;
    }
  };

  // Earlier replies
  if (fb.replies?.length) {
    el('div', null, container).className = 'rule';
    el('div', 'Replies sent', container).className = 'group-label';
    for (const rep of fb.replies) {
      const row = el('div', null, container);
      row.className = 'audit-entry';
      el('span', formatRelative(rep.sent_at), row).className = 'audit-time';
      const right = el('div', null, row);
      el('div', rep.subject || 'No subject', right).className = 'audit-action';
      el('div', `To ${rep.sent_to}, by ${rep.sent_by || 'a former staff member'}`, right).className = 'audit-actor';
    }
  }

  // Reply form
  el('div', null, container).className = 'rule';
  el('div', 'Reply', container).className = 'group-label';
  el('p', 'The person\'s email is not stored with the feedback. Enter a reply-to address.', container);

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.className = 'search-input';
  emailInput.placeholder = 'Recipient email';
  emailInput.style.width = '100%';
  emailInput.value = fb.contact_email || '';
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
      onUpdate?.();
      // The reply marks the feedback as replied; show it again so the status and the reply list are current.
      await openFeedbackDetail(fb.id, container, onUpdate, 'Reply sent.');
    } catch (err) {
      showMsg(container, say(err));
      replyBtn.disabled = false;
    }
  };
}

/** The signed address the API gives for one screenshot, pointed at the API address this page already talks to. */
async function signedScreenshotUrl(feedbackId, position) {
  const {url} = await api(`/v1/staff/feedback/${feedbackId}/screenshots/${position}/url`);
  if (!apiBase) return url;
  const u = new URL(url, apiBase);
  return new URL(apiBase).origin + u.pathname + u.search;
}

/** Loads one screenshot as a local picture (the page may only show pictures from itself). */
async function fetchScreenshot(feedbackId, position) {
  const res = await fetch(await signedScreenshotUrl(feedbackId, position), {credentials: 'omit', cache: 'no-store'});
  if (!res.ok) throw new Error('Screenshot not available');
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

function openScreenshot(feedbackId, position) {
  const overlay = document.createElement('div');
  overlay.className = 'screenshot-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:100;display:flex;align-items:center;justify-content:center;cursor:pointer';
  overlay.onclick = () => overlay.remove();
  const img = document.createElement('img');
  img.style.cssText = 'max-width:90vw;max-height:90vh;border-radius:8px';
  img.alt = 'Screenshot';
  fetchScreenshot(feedbackId, position).then(blobUrl => { img.src = blobUrl; }).catch(() => { overlay.remove(); });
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
  const paginationDiv = el('div', null, section);
  paginationDiv.className = 'pagination';
  const detailArea = el('div', null, section);

  async function loadContacts(cursor = null) {
    tableWrap.innerHTML = '<p class="loading-msg" style="padding:12px">Loading...</p>';
    try {
      const data = await api('/v1/staff/outreach/contacts' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      renderOutreachTable(tableWrap, data, detailArea, () => loadContacts());
      paginationDiv.replaceChildren();
      if (data.rows?.length) el('span', `${data.total ?? '?'} total`, paginationDiv);
      if (data.nextCursor) {
        const nextBtn = el('button', 'Next', paginationDiv);
        nextBtn.className = 'btn btn-secondary btn-sm';
        nextBtn.onclick = () => loadContacts(data.nextCursor);
      }
      if (cursor) {
        const firstBtn = el('button', 'First page', paginationDiv);
        firstBtn.className = 'btn btn-ghost btn-sm';
        firstBtn.onclick = () => loadContacts();
      }
    } catch (err) {
      tableWrap.replaceChildren();
      renderError(tableWrap, err);
    }
  }

  addBtn.onclick = () => openOutreachEdit(null, detailArea, () => loadContacts());

  importBtn.onclick = () => {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.csv';
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      if (!file) return;
      importBtn.disabled = true;
      try {
        // The API takes the CSV text itself as {file}: columns email, name, type, status.
        const result = await api('/v1/staff/outreach/contacts/import', 'POST', {file: await file.text()});
        const rows = result.errors?.length
          ? ` ${result.errors.length} rows had problems: ` + result.errors.slice(0, 3).map(e => `row ${e.row} (${e.reason})`).join(', ') + (result.errors.length > 3 ? ', and more' : '') + '.'
          : '';
        showMsg(actionBar, `Imported ${result.imported}, skipped ${result.skipped}.${rows}`, 'success');
        loadContacts();
      } catch (err) {
        showMsg(actionBar, say(err));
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
    tr.insertCell().textContent = c.last_contact_at ? formatDate(c.last_contact_at) : 'None';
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
  notesArea.value = '';
  if (contact) notesArea.placeholder = 'Saved notes are not shown here. Text you enter replaces them; leave empty to keep them.';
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
    };
    // The list does not carry notes, so an empty box must not wipe the saved ones.
    if (notesArea.value.trim() || !contact) body.notes = notesArea.value;
    try {
      if (contact) {
        await api('/v1/staff/outreach/contacts/' + contact.id, 'PATCH', body);
      } else {
        await api('/v1/staff/outreach/contacts', 'POST', body);
      }
      container.replaceChildren();
      onSave?.();
    } catch (err) {
      showMsg(panel, say(err));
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
  const paginationDiv = el('div', null, section);
  paginationDiv.className = 'pagination';
  const composeArea = el('div', null, section);

  const newBtn = el('button', 'New newsletter', section);
  newBtn.className = 'btn btn-secondary btn-sm';
  newBtn.style.marginBottom = '16px';
  newBtn.onclick = () => openNewsletterCompose(null, composeArea, () => loadNewsletters(), isAdmin);

  async function loadNewsletters(cursor = null) {
    listArea.innerHTML = '<p class="loading-msg">Loading...</p>';
    try {
      const data = await api('/v1/staff/newsletters' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      renderNewsletterList(listArea, data, composeArea, () => loadNewsletters(), isAdmin);
      paginationDiv.replaceChildren();
      if (data.nextCursor) {
        const nextBtn = el('button', 'Next', paginationDiv);
        nextBtn.className = 'btn btn-secondary btn-sm';
        nextBtn.onclick = () => loadNewsletters(data.nextCursor);
      }
      if (cursor) {
        const firstBtn = el('button', 'First page', paginationDiv);
        firstBtn.className = 'btn btn-ghost btn-sm';
        firstBtn.onclick = () => loadNewsletters();
      }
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
    tr.insertCell().textContent = nl.total_count != null ? String(nl.total_count) : 'Not set';
    tr.insertCell().textContent = formatDate(nl.created_at);
    const actTd = tr.insertCell();
    if (nl.status === 'draft') {
      const editBtn = el('button', 'Edit', actTd);
      editBtn.className = 'btn btn-ghost btn-sm';
      editBtn.onclick = async () => {
        // The list leaves out the body, so the draft is fetched whole before it is edited.
        editBtn.disabled = true;
        try {
          openNewsletterCompose(await api('/v1/staff/newsletters/' + nl.id), composeArea, reload, isAdmin);
        } catch (err) {
          composeArea.replaceChildren();
          renderError(composeArea, err);
        } finally {
          editBtn.disabled = false;
        }
      };
    } else {
      const progressBtn = el('button', 'View', actTd);
      progressBtn.className = 'btn btn-ghost btn-sm';
      progressBtn.onclick = () => openNewsletterProgress(nl, composeArea);
    }
  }

  container.append(table);
}

/** Turns the API's email preview page into safe nodes: no scripts, frames, forms, style sheets or event handlers. */
function emailPreviewNodes(htmlText) {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  for (const bad of doc.querySelectorAll('script, iframe, object, embed, link, meta, style, form, base')) bad.remove();
  for (const node of doc.body.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) node.removeAttribute(attr.name);
      else if ((name === 'href' || name === 'src') && !/^(https?:|mailto:)/i.test(attr.value.trim())) node.removeAttribute(attr.name);
    }
    if (node.tagName === 'A') node.setAttribute('rel', 'noopener noreferrer');
  }
  return [...doc.body.childNodes];
}

function openNewsletterCompose(newsletter, container, onSave, isAdmin) {
  container.replaceChildren();
  // The draft being edited; a first save creates it, and every later save changes that same draft.
  let current = newsletter;
  const heading = el('h2', current ? 'Edit newsletter' : 'New newsletter', container);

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

  const previewBtn = el('button', 'Preview as email', actions);
  previewBtn.className = 'btn btn-ghost btn-sm';

  const testBtn = el('button', 'Send test email', actions);
  testBtn.className = 'btn btn-ghost btn-sm';

  const sendBtn = el('button', 'Send newsletter', actions);
  sendBtn.className = 'btn btn-primary btn-sm';
  sendBtn.disabled = !isAdmin;
  if (!isAdmin) sendBtn.title = 'Admin role required to send newsletters';

  /** Saves the draft (creating it the first time) and answers it, or null when the form is incomplete. */
  async function saveOrUpdate() {
    const body = {subject: subjectInput.value.trim(), body_md: bodyArea.value.trim()};
    if (!body.subject || !body.body_md) {
      showMsg(container, 'Subject and body are required.');
      return null;
    }
    if (current?.id) {
      current = await api('/v1/staff/newsletters/' + current.id, 'PATCH', body);
    } else {
      current = await api('/v1/staff/newsletters', 'POST', body);
      heading.textContent = 'Edit newsletter';
    }
    return current;
  }

  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      if (await saveOrUpdate()) {
        showMsg(container, 'Draft saved.', 'success');
        onSave?.();
      }
    } catch (err) {
      showMsg(container, say(err));
    } finally {
      saveBtn.disabled = false;
    }
  };

  previewBtn.onclick = async () => {
    previewBtn.disabled = true;
    try {
      const draft = await saveOrUpdate();
      if (!draft) return;
      // The preview is the real email layout, so it is fetched from the API rather than drawn here.
      const res = await fetch(apiBase + '/v1/staff/newsletters/' + draft.id + '/preview', {
        headers: {Authorization: 'Bearer ' + getToken()},
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('The preview is not available (' + res.status + ').');
      previewPane.replaceChildren(...emailPreviewNodes(await res.text()));
      showMsg(container, 'Showing the email as it will be sent. The draft was saved.', 'success');
      onSave?.();
    } catch (err) {
      showMsg(container, say(err));
    } finally {
      previewBtn.disabled = false;
    }
  };

  testBtn.onclick = async () => {
    testBtn.disabled = true;
    try {
      const draft = await saveOrUpdate();
      if (!draft) return;
      const res = await api('/v1/staff/newsletters/' + draft.id + '/test-send', 'POST');
      showMsg(container, `Test email sent to ${res?.to || 'your account'}.`, 'success');
    } catch (err) {
      showMsg(container, say(err));
    } finally {
      testBtn.disabled = false;
    }
  };

  sendBtn.onclick = async () => {
    if (!isAdmin) return;
    if (!confirm('Send this newsletter to all opted-in recipients? This cannot be undone.')) return;
    sendBtn.disabled = true;
    try {
      const draft = await saveOrUpdate();
      if (!draft) { sendBtn.disabled = false; return; }
      const res = await api('/v1/staff/newsletters/' + draft.id + '/send', 'POST');
      container.replaceChildren();
      showMsg(container, `Newsletter ${res?.status === 'scheduled' ? 'scheduled' : 'queued for sending'} to ${res?.total_count ?? 0} recipients.`, 'success');
      onSave?.();
    } catch (err) {
      showMsg(container, say(err));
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

  let timer;
  const closeBtn = el('button', 'Close', container);
  closeBtn.className = 'btn btn-ghost btn-sm';
  closeBtn.onclick = () => { clearTimeout(timer); container.replaceChildren(); };

  async function poll() {
    try {
      const data = await api('/v1/staff/newsletters/' + newsletter.id);
      if (!container.contains(statusEl)) return;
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

  // The API keeps the whole set as {events, emailDigest}; every change sends the whole set back.
  let prefsData;
  try {
    prefsData = await api('/v1/staff/notifications/prefs');
  } catch (err) {
    renderError(section, err);
    return;
  }
  prefsData = {events: {...prefsData.events}, emailDigest: prefsData.emailDigest !== false};
  async function savePrefs(change) {
    const next = {events: {...prefsData.events, ...(change.events || {})}, emailDigest: change.emailDigest ?? prefsData.emailDigest};
    const saved = await api('/v1/staff/notifications/prefs', 'PUT', next);
    prefsData = {events: {...saved.events}, emailDigest: saved.emailDigest !== false};
  }

  const EVENT_LABELS = {
    waitlist_signup: ['New waitlist signup', 'When a signup row is confirmed'],
    account_created: ['New beta account', 'When a new user account is created'],
    feedback_received: ['New feedback', 'When a feedback message is received'],
    privacy_case_filed: ['Privacy case filed', 'When a new privacy request arrives'],
    newsletter_finished: ['Newsletter finished', 'When a newsletter send completes'],
    payment_failed: ['Payment failed', 'When a customer payment does not go through'],
    budget_capped: ['Spending limit reached', 'When an organization reaches a limit that stops spending'],
    mention_spike: ['Mentions spike', 'When a source runs at twice a normal day'],
    fleet_fault: ['Fleet fault', 'When machines in a customer fleet report a fault'],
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
        await savePrefs({events: {[key]: inp.checked}});
      } catch (err) {
        inp.checked = !inp.checked;
        showMsg(togglesEl, say(err));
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
  digestInp.checked = prefsData.emailDigest;
  digestInp.onchange = async () => {
    try {
      await savePrefs({emailDigest: digestInp.checked});
    } catch (err) {
      digestInp.checked = !digestInp.checked;
      showMsg(section, say(err));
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
          emailDigest: prefsData.emailDigest,
        });
        showMsg(section, 'Defaults updated.', 'success');
      } catch (err) {
        showMsg(section, say(err));
      } finally {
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
      keys: {p256dh: subJson.keys?.p256dh, auth: subJson.keys?.auth},
    });
    showMsg(devicesEl?.parentElement ?? document.body, 'Notifications enabled on this device.', 'success');
    if (devicesEl) {
      devicesEl.innerHTML = '';
      loadDevicesList(devicesEl);
    }
  } catch (err) {
    showMsg(btn.parentElement ?? document.body, 'Could not subscribe: ' + say(err));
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
    el('div', sub.label || 'Unknown device', info).className = 'device-name';
    el('div', 'Added ' + formatDate(sub.created_at), info).className = 'device-sub';
    const removeBtn = el('button', 'Remove', row);
    removeBtn.className = 'btn btn-ghost btn-sm device-remove';
    removeBtn.onclick = async () => {
      removeBtn.disabled = true;
      try {
        await api('/v1/staff/push/subscriptions/' + sub.id, 'DELETE');
        reload();
      } catch (err) {
        showMsg(container, say(err));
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
    'set_feedback_status', 'newsletter_test_send', 'newsletter_send', 'push_subscribe', 'push_unsubscribe',
    'setting_change', 'view_audit_log', 'view_org', 'view_customers', 'set_org_plan', 'create_org',
    'set_mention_status', 'add_keyword', 'delete_keyword'];
  for (const v of AUDIT_ACTIONS) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v || 'All actions';
    actionSel.append(o);
  }
  filterBar.append(actionSel);

  const container = el('div', null, section);

  async function loadAudit(cursor = null) {
    if (!cursor) container.innerHTML = '<p class="loading-msg">Loading...</p>';
    else container.querySelector('.audit-more')?.remove();
    const p = new URLSearchParams();
    if (actionSel.value) p.set('action', actionSel.value);
    if (cursor) p.set('cursor', cursor);
    try {
      const data = await api('/v1/staff/audit' + (p.toString() ? '?' + p.toString() : ''));
      renderAuditLog(container, data, loadAudit, !!cursor);
    } catch (err) {
      if (!cursor) container.replaceChildren();
      renderError(container, err);
    }
  }

  actionSel.onchange = () => loadAudit();
  loadAudit();
}

function renderAuditLog(container, data, loadMore, append) {
  if (!append) container.replaceChildren();
  if (!data.rows?.length && !append) {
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
    const more = el('div', null, container);
    more.className = 'audit-more';
    const moreBtn = el('button', 'Load more', more);
    moreBtn.className = 'btn btn-secondary btn-sm';
    moreBtn.onclick = () => loadMore(data.nextCursor);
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
  if (!data.members?.length) {
    el('div', 'No staff members found.', container).className = 'empty-state';
    return;
  }

  const table = document.createElement('table');
  const thead = table.createTHead();
  const hr = thead.insertRow();
  for (const h of ['Email', 'Role', 'Added', 'Actions']) el('th', h, hr);
  const tbody = table.createTBody();

  for (const member of data.members) {
    const tr = tbody.insertRow();
    tr.insertCell().textContent = member.email;
    const roleTd = tr.insertCell();
    roleTd.append(badge(member.role, member.role));
    tr.insertCell().textContent = formatDate(member.created_at);
    const actTd = tr.insertCell();
    if (member.email.toLowerCase() !== String(staffAccount.email || '').toLowerCase()) {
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
          showMsg(container, say(err));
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

const SECTIONS = {
  signups: renderSignups, users: renderUsers, feedback: renderFeedback, outreach: renderOutreach,
  newsletters: renderNewsletters, notifications: renderNotifications, audit: renderAudit, staff: renderStaff,
};
