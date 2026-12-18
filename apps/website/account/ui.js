/** Create an element, optionally set text and append to a parent. */
export function el(tag, text, parent) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  parent?.append(node);
  return node;
}

/** Show or replace an error/feedback message inside parent. */
export function feedback(parent, text) {
  if (!parent.isConnected) return;
  parent.querySelector(':scope > .feedback')?.remove();
  const p = el('p', text, parent);
  p.className = 'feedback';
  p.setAttribute('role', 'alert');
}

/** Clear any existing feedback message. */
export function clearFeedback(parent) {
  parent.querySelector(':scope > .feedback')?.remove();
}

/** Create a button that runs an async action, disabling itself while running. */
export function action(parent, title, run, className) {
  const b = el('button', title, parent);
  b.type = 'button';
  if (className) b.className = className;
  b.onclick = async () => {
    b.disabled = true;
    try { await run(); } catch (e) { feedback(parent, e.message); } finally { b.disabled = false; }
  };
  return b;
}

/** Create a simple labelled form with text/email/select fields. */
export function form(parent, title, fields, run) {
  const f = el('form', null, parent);
  const inputs = {};
  for (const [name, label, type, choices] of fields) {
    const wrap = el('label', label, f);
    const i = el(choices ? 'select' : 'input', null, wrap);
    if (choices) {
      for (const v of choices) el('option', v, i).value = v;
    } else {
      i.type = type || 'text';
      i.maxLength = type === 'email' ? 254 : 100;
    }
    i.name = name;
    i.required = true;
    inputs[name] = i;
  }
  const b = el('button', title, f);
  b.type = 'submit';
  f.onsubmit = async e => {
    e.preventDefault();
    if (b.disabled) return;
    b.disabled = true;
    try {
      await run(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])), e.submitter);
    } catch (err) {
      feedback(f, err.message);
    } finally {
      b.disabled = false;
    }
  };
  return f;
}

/** Two-column row with title + optional subtext, returns the row element. */
export function row(parent, title, sub) {
  const r = el('div', null, parent);
  r.className = 'row';
  const d = el('div', null, r);
  d.className = 'main';
  el('div', title, d).className = 'row-title';
  if (sub) el('div', sub, d).className = 'row-detail';
  return r;
}

/** Convenience: show a temporary success message then remove it. */
export function successMsg(parent, text, durationMs = 3000) {
  const p = el('p', text, parent);
  p.className = 'success-msg';
  p.setAttribute('role', 'status');
  setTimeout(() => p.remove(), durationMs);
}
