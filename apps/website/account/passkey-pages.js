/**
 * The passkey screens of nekkoagent.com/account, from nekko-designs/web-sign-in-design-v3.html:
 * the offer right after sign-in (P1 to P4), the reminder on the overview (A1) and Account > Sign-in
 * with the list, Add and Remove with a confirmation (A2 to A4). Icons stand on the page alone.
 */
import {el, feedback, clearFeedback} from './ui.js';
import {icon} from './icons.js';
import {formatDate} from './helpers.js';
import {
  passkeysSupported, addPasskey, listPasskeys, removePasskey, markPrompt, offerCopy, platform, defaultName, cancelled,
} from './passkeys.js';

const HOLD_MS = 1300;

/** What to show after sign-in: the passkey offer, once, for an account never offered one. Never throws. */
export async function passkeyState() {
  if (!passkeysSupported()) return null;
  try { return await listPasskeys(); } catch { return null; }
}

/** The offer step. Resolves when the person has created a passkey or chosen Not now. */
export function showOffer(main) {
  return new Promise(resolve => {
    main.replaceChildren();
    const col = el('div', null, main);
    col.className = 'pk-offer';
    const mark = el('div', null, col);
    mark.className = 'pk-mark';
    mark.append(icon('key', 48));
    const title = el('h1', 'Add a passkey', col);
    title.className = 'sign-in-heading';
    const why = el('p', offerCopy(), col);
    why.className = 'pk-why';
    const actions = el('div', null, col);
    actions.className = 'pk-actions';
    const create = el('button', null, actions);
    create.type = 'button';
    create.className = 'btn-wide btn-wide-primary';
    const label = el('span', 'Create a passkey', create);
    create.prepend(icon('key', 18));
    const later = el('button', 'Not now', actions);
    later.type = 'button';
    later.className = 'btn-wide btn-wide-ghost';
    // Shown means offered: closing the tab does not bring the step back.
    void markPrompt('offered').catch(() => {});
    later.onclick = () => resolve();
    create.onclick = async () => {
      create.disabled = later.disabled = true;
      clearFeedback(actions);
      label.textContent = 'Waiting for your device';
      try {
        await addPasskey(defaultName());
        mark.replaceChildren(icon('check', 48));
        mark.classList.add('ok');
        title.textContent = 'Passkey saved';
        why.textContent = `Next time, sign in with your ${platform().say}.`;
        actions.remove();
        setTimeout(resolve, HOLD_MS);
      } catch (err) {
        label.textContent = 'Try again';
        create.disabled = later.disabled = false;
        // A closed sheet is not an error: a neutral line, and the account already exists.
        feedback(actions, cancelled(err) ? 'No passkey was created. You can add one any time in your account.' : err.message);
        actions.querySelector('.feedback').classList.add('neutral');
      }
    };
  });
}

/** The reminder line on the account page (A1): Add a passkey, or Later (30 days; a second Later is for good). */
export function renderReminder(root, state, onAdded) {
  if (!state?.reminder) return;
  const box = el('div', null, root);
  box.className = 'pk-nudge';
  const line = el('div', null, box);
  line.className = 'pk-nudge-line';
  el('i', null, line).className = 'pk-dot';
  el('span', offerCopy(), line);
  const actions = el('div', null, box);
  actions.className = 'actions';
  const add = el('button', 'Add a passkey', actions);
  add.className = 'btn btn-primary';
  add.onclick = async () => {
    add.disabled = true;
    try { await addPasskey(defaultName()); box.remove(); onAdded?.(); }
    catch (err) { if (!cancelled(err)) feedback(box, err.message); }
    finally { add.disabled = false; }
  };
  const later = el('button', 'Later', actions);
  later.className = 'btn btn-ghost';
  later.onclick = async () => {
    later.disabled = true;
    try { await markPrompt('later'); box.remove(); } catch (err) { feedback(box, err.message); later.disabled = false; }
  };
}

const when = (d) => d ? formatDate(d) : '';
const detail = p => `Added ${when(p.createdAt)}` + (p.lastUsedAt ? ` · used ${when(p.lastUsedAt)}` : '') + (p.synced ? ' · synced' : '');

/** Account > Sign-in: the email, and the passkeys with Add and Remove. */
export async function renderSignIn(root, active, email) {
  const state = await listPasskeys().catch(() => null);
  if (!active()) return;
  const group = (text) => { const g = el('div', text, root); g.className = 'group-label'; return g; };

  group('Email');
  const mail = el('div', null, root);
  mail.className = 'row';
  const m = el('div', null, mail);
  m.className = 'main';
  el('div', email, m).className = 'row-title';
  el('div', 'Codes are sent here. The email code always works.', m).className = 'row-detail';

  if (!state) {
    group('Passkeys');
    el('p', 'Passkeys are not available right now.', root).className = 'empty-state';
    return;
  }
  group('Passkeys');
  const list = el('div', null, root);
  const addBtn = el('button', null, root);
  addBtn.type = 'button';
  const note = el('p', "The email code always works, so you can't get locked out.", root);
  note.className = 'faint-line';

  const draw = async () => {
    const s = await listPasskeys();
    if (!active()) return;
    list.replaceChildren();
    if (!s.passkeys.length) el('p', 'No passkeys yet. Add one to skip the email code.', list).className = 'empty-state';
    for (const p of s.passkeys) list.append(passkeyRow(p, draw));
    addBtn.className = s.passkeys.length ? 'btn btn-secondary pk-add' : 'btn btn-primary pk-add';
    addBtn.replaceChildren(icon('key', 16), document.createTextNode('Add a passkey'));
    addBtn.hidden = !passkeysSupported() || s.passkeys.length >= s.max;
  };
  addBtn.onclick = async () => {
    addBtn.disabled = true;
    clearFeedback(root);
    try { await addPasskey(defaultName()); await draw(); }
    catch (err) { if (!cancelled(err)) feedback(root, err.message); }
    finally { addBtn.disabled = false; }
  };
  await draw();
}

/** One passkey. Remove asks first, in place of the row (no card, no Undo toast). */
function passkeyRow(p, redraw) {
  const r = el('div', null, null);
  r.className = 'row pk-row';
  const view = () => {
    r.replaceChildren();
    const ic = icon('key', 20);
    ic.classList.add('pk-row-icon');
    r.append(ic);
    const info = el('div', null, r);
    info.className = 'main';
    el('div', p.name, info).className = 'row-title';
    el('div', detail(p), info).className = 'row-detail';
    const rm = el('button', 'Remove', r);
    rm.type = 'button';
    rm.className = 'btn btn-danger';
    rm.onclick = confirm;
  };
  const confirm = () => {
    r.replaceChildren();
    const info = el('div', null, r);
    info.className = 'main';
    el('div', `Remove ${p.name}?`, info).className = 'row-title';
    el('div', 'You can still sign in with an email code.', info).className = 'row-detail';
    const yes = el('button', 'Remove', r);
    yes.type = 'button';
    yes.className = 'btn btn-danger';
    const no = el('button', 'Cancel', r);
    no.type = 'button';
    no.className = 'btn btn-ghost';
    no.onclick = view;
    yes.onclick = async () => {
      yes.disabled = no.disabled = true;
      try { await removePasskey(p.id); r.classList.add('leaving'); setTimeout(redraw, 160); }
      catch (err) { feedback(r.parentElement ?? r, err.message); yes.disabled = no.disabled = false; }
    };
    no.focus?.();
  };
  view();
  return r;
}
