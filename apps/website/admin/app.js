/**
 * nekkoagent.com/admin: the Nekko Agent admin portal.
 * Plain JS, no framework. Tokens from /ds/tokens.css.
 *
 * Sign-in is the same emailed code as /account. For now only Nekko Labs staff get
 * past it: the API answers the staff check, never this page. The portal itself
 * (portal/shell.js) is the same code the design canvas and the demo mount.
 */
import {api, signIn, signOut, getToken, getBase} from '../account/session.js';
import {mountPortal} from './portal/shell.js';

const root = document.getElementById('portal');
let portal = null;

/** Sample organizations a staff member can open to see the console at scale. Their data never touches the API. */
const SAMPLE_ORGS = [{id: 'org-acme', name: 'Sample: Acme Robotics', plan: 'enterprise', planLabel: 'Enterprise · sample data', role: 'staff', memberCount: 1184, sample: true}];
let mock = null;
async function sampleApi(path, method, body) {
  if (!mock) mock = (await import('./portal/mock.js')).createMock({now: Date.now()});
  return mock.api(path, method, body);
}
const isSamplePath = path => SAMPLE_ORGS.some(o => path.startsWith(`/v1/orgs/${o.id}/`));

function frame(...kids) {
  portal?.destroy();
  portal = null;
  root.className = 'np-signin';
  const brand = document.createElement('a');
  brand.className = 'np-signin-brand';
  brand.href = '/';
  brand.innerHTML = '<img src="/logo.svg" alt="" width="24" height="24"> Nekko Agent admin';
  root.replaceChildren(brand, ...kids);
}

function showSignIn() {
  const box = document.createElement('div');
  frame(box);
  signIn(box, async account => {
    try {
      await api('/v1/staff/overview');
    } catch (err) {
      if (err.status === 404 || err.status === 403) return showNotAvailable();
      if (err.status === 401) return showSignIn();
      return showUnavailable(account);
    }
    await open(account);
  });
  const h1 = box.querySelector('h1');
  if (h1) h1.textContent = 'Sign in to the admin portal';
  const p = box.querySelector('p:not(.sign-in-legal)');
  if (p) p.textContent = 'For Nekko Labs staff. Use your Nekko Labs email address.';
}

function message(title, text, actionLabel, action) {
  const h1 = document.createElement('h1');
  h1.textContent = title;
  const p = document.createElement('p');
  p.textContent = text;
  const b = document.createElement('button');
  b.className = 'sign-in-action';
  b.type = 'button';
  b.textContent = actionLabel;
  b.onclick = action;
  frame(h1, p, b);
}

function showNotAvailable() {
  message('Not available', 'The admin portal is open to Nekko Labs staff only for now.', 'Sign in with a different account', () => { signOut().catch(() => {}); showSignIn(); });
}

function showUnavailable(account) {
  message('Nekko Cloud is not answering', 'You are signed in, but the service could not be reached. Nothing is wrong with your account.', 'Try again', async () => {
    try { await api('/v1/staff/overview'); await open(account); } catch { showUnavailable(account); }
  });
}

async function open(account) {
  // Every staff member may ask who they are; the members list is for admins only.
  let role = 'staff';
  try {
    role = (await api('/v1/staff/me')).role === 'admin' ? 'admin' : 'staff';
  } catch {
    // An API without /me: an admin can still read the members list.
    try {
      const list = await api('/v1/staff/members');
      role = list.members?.find(m => m.email?.toLowerCase() === account.email?.toLowerCase())?.role === 'admin' ? 'admin' : 'staff';
    } catch { /* the role only hides admin-only pages; the API enforces it */ }
  }

  let orgs = [];
  try { orgs = (await api('/v1/orgs')).orgs || []; } catch { /* organizations may be switched off */ }
  orgs = [...orgs.map(o => ({...o, planLabel: o.planLabel || 'Organization'})), ...SAMPLE_ORGS];

  root.className = '';
  root.replaceChildren();
  portal = mountPortal(root, {
    api: (path, method, body) => (isSamplePath(path) ? sampleApi(path, method, body) : api(path, method, body)),
    account: {...account, staff: true, role},
    orgs,
    useHash: true,
    getToken,
    apiBase: getBase(),
    get sim() { return mock?.sim; },
    onSignOut: async () => { try { await signOut(); } catch { /* the token is dropped either way */ } showSignIn(); },
    onSignedOut: showSignIn,
  });
}

// The portal follows the system's light or dark setting (Light Nekko or Dusk).
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.dsTheme = dark.matches ? 'dusk' : 'light'; };
applyTheme();
dark.addEventListener('change', applyTheme);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/admin/sw.js', {scope: '/admin/'}).catch(e => console.warn('SW registration failed:', e.message));
}
showSignIn();
