/**
 * Building blocks for the admin portal: DOM helper, formatters, status, charts,
 * tables and small controls. No framework, no ids, no module state, so several
 * portals can be mounted on one page (the design canvas does that).
 */
import {ICONS} from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('div', {class: 'x', onclick}, child, 'text', [more]) */
export function h(tag, props, ...kids) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, v);
    }
  }
  add(node, kids);
  return node;
}

function add(node, kids) {
  for (const kid of kids) {
    if (kid == null || kid === false) continue;
    if (Array.isArray(kid)) add(node, kid);
    else node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
}

export function s(tag, attrs, ...kids) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) node.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid) node.append(kid);
  return node;
}

export function clear(node) { node.replaceChildren(); return node; }

/**
 * A link to somewhere outside the portal. Addresses of mentions and posts come from
 * other sites, so only http and https are ever followed; anything else becomes plain text.
 */
export function outLink(url, text) {
  let ok = false;
  try { ok = ['http:', 'https:'].includes(new URL(String(url)).protocol); } catch { /* not an address */ }
  return ok ? h('a', {href: String(url), target: '_blank', rel: 'noopener noreferrer', text}) : h('span', {text});
}

export function icon(name, cls) {
  const span = h('span', {class: 'np-icon' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true'});
  // The icon set is our own bundled file, never user content.
  span.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">${ICONS[name] || ''}</svg>`;
  return span;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
const nf = new Intl.NumberFormat('en-US');
const cf = new Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: 1});

export const fmt = {
  num: n => (n == null ? '--' : nf.format(Math.round(n))),
  compact: n => (n == null ? '--' : Math.abs(n) < 10000 ? nf.format(Math.round(n)) : cf.format(n)),
  /** Money arrives in the currency's minor unit (cents). */
  money(cents, currency = 'USD', opts = {}) {
    if (cents == null) return '--';
    const whole = opts.whole ?? Math.abs(cents) >= 100000;
    return new Intl.NumberFormat('en-US', {style: 'currency', currency, maximumFractionDigits: whole ? 0 : 2, minimumFractionDigits: whole ? 0 : 2}).format(cents / 100);
  },
  pct: (v, digits = 0) => (v == null ? '--' : `${(v * 100).toFixed(digits)}%`),
  ms: v => (v == null ? '--' : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`),
  date(iso) {
    if (!iso) return '';
    return new Intl.DateTimeFormat('en', {year: 'numeric', month: 'short', day: 'numeric'}).format(new Date(iso));
  },
  day(iso) {
    if (!iso) return '';
    return new Intl.DateTimeFormat('en', {month: 'short', day: 'numeric'}).format(new Date(iso));
  },
  time(iso) {
    if (!iso) return '';
    return new Intl.DateTimeFormat('en', {hour: '2-digit', minute: '2-digit', hour12: false}).format(new Date(iso));
  },
  /** "3 min ago", "in 2 days". `now` lets fixtures stay stable. */
  rel(iso, now = Date.now()) {
    if (!iso) return '';
    const delta = new Date(iso).getTime() - now;
    const abs = Math.abs(delta);
    const units = [[60e3, 'sec', 1e3], [3600e3, 'min', 60e3], [86400e3, 'hr', 3600e3], [30 * 86400e3, 'day', 86400e3]];
    for (const [limit, word, size] of units) {
      if (abs < limit) {
        const n = Math.max(1, Math.round(abs / size));
        if (word === 'sec' && n < 45) return delta > 0 ? 'in a moment' : 'just now';
        const label = `${n} ${word}${n === 1 || word === 'min' || word === 'sec' || word === 'hr' ? '' : 's'}`;
        return delta > 0 ? `in ${label}` : `${label} ago`;
      }
    }
    return fmt.date(iso);
  },
  dur(sec) {
    if (sec == null) return '--';
    if (sec < 60) return `${Math.round(sec)} s`;
    if (sec < 3600) return `${Math.round(sec / 60)} min`;
    if (sec < 86400) return `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)} hr`;
    return `${Math.round(sec / 86400)} days`;
  },
  value(v, unit, currency) {
    switch (unit) {
      case 'money': return fmt.money(v, currency, v != null && v % 100 === 0 ? {whole: true} : {});
      case 'pct': return fmt.pct(v, Math.abs(v) < 0.1 ? 1 : 0);
      case 'pct2': return fmt.pct(v, 2);
      case 'ms': return fmt.ms(v);
      case 'dur': return fmt.dur(v);
      default: return fmt.compact(v);
    }
  },
};

// ---------------------------------------------------------------------------
// Status: a dot and a word (docs/design-system.md, "Agent status")
// ---------------------------------------------------------------------------
/** tone: ok | warn | bad | info | attention | idle | off */
export function status(tone, word, opts = {}) {
  return h('span', {class: `np-status np-tone-${tone}` + (opts.strong ? ' is-strong' : '')},
    h('span', {class: 'np-dot'}), word ? h('span', {class: 'np-status-word', text: word}) : null);
}

export function tag(text, tone) {
  return h('span', {class: 'np-tag' + (tone ? ` np-tone-${tone}` : ''), text});
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
export function button(label, onClick, opts = {}) {
  const b = h('button', {
    type: 'button',
    class: 'np-btn' + (opts.primary ? ' np-btn-primary' : '') + (opts.danger ? ' np-btn-danger' : '') + (opts.quiet ? ' np-btn-quiet' : ''),
    disabled: opts.disabled,
    title: opts.title,
    'aria-label': opts.icon && !label ? opts.title : undefined,
    onclick: onClick,
  }, opts.icon ? icon(opts.icon) : null, label ? h('span', {text: label}) : null);
  return b;
}

export function toggle(on, onChange, label) {
  const input = h('input', {type: 'checkbox', class: 'np-switch', 'aria-label': label});
  input.checked = !!on;
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}

export function field(labelText, control, hint) {
  return h('label', {class: 'np-field'},
    h('span', {class: 'np-field-label', text: labelText}), control,
    hint ? h('span', {class: 'np-field-hint', text: hint}) : null);
}

export function input(value, opts = {}) {
  const i = h('input', {class: 'np-input', type: opts.type || 'text', placeholder: opts.placeholder, 'aria-label': opts.label, min: opts.min, max: opts.max, step: opts.step, inputmode: opts.inputmode});
  if (value != null) i.value = value;
  if (opts.onInput) i.addEventListener('input', () => opts.onInput(i.value));
  if (opts.onChange) i.addEventListener('change', () => opts.onChange(i.value));
  return i;
}

export function select(value, options, onChange, label) {
  const sel = h('select', {class: 'np-input np-select', 'aria-label': label},
    options.map(o => {
      const [val, text] = Array.isArray(o) ? o : [o, o];
      const opt = h('option', {value: val, text});
      if (String(val) === String(value)) opt.selected = true;
      return opt;
    }));
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

/** A range slider that shows its value. */
export function slider(value, {min = 0, max = 100, step = 5, unit = '%', label, onInput, onChange}) {
  const out = h('output', {class: 'np-slider-value', text: `${value}${unit}`});
  const range = h('input', {type: 'range', class: 'np-range', min, max, step, 'aria-label': label});
  range.value = value;
  const paint = () => { range.style.setProperty('--fill', `${((range.value - min) / (max - min)) * 100}%`); out.textContent = `${range.value}${unit}`; };
  range.addEventListener('input', () => { paint(); onInput?.(Number(range.value)); });
  range.addEventListener('change', () => onChange?.(Number(range.value)));
  paint();
  return h('span', {class: 'np-slider'}, range, out);
}

/** Tabs with a wash pill on the selected one. items: [[key, label, count?]] */
export function tabs(items, active, onPick) {
  const bar = h('div', {class: 'np-tabs', role: 'tablist'});
  for (const [key, label, count] of items) {
    bar.append(h('button', {
      type: 'button', role: 'tab', class: 'np-tab' + (key === active ? ' is-on' : ''), 'aria-selected': key === active ? 'true' : 'false',
      onclick: () => onPick(key),
    }, label, count != null ? h('span', {class: 'np-tab-count', text: fmt.compact(count)}) : null));
  }
  return bar;
}

/** Filter chips: one choice per group. */
export function chips(items, active, onPick) {
  return h('div', {class: 'np-chips'}, items.map(([key, label, count]) => h('button', {
    type: 'button', class: 'np-chip' + (key === active ? ' is-on' : ''), 'aria-pressed': key === active ? 'true' : 'false',
    onclick: () => onPick(key),
  }, label, count != null ? h('span', {class: 'np-chip-count', text: fmt.compact(count)}) : null)));
}

// ---------------------------------------------------------------------------
// Layout pieces
// ---------------------------------------------------------------------------
export function pageHead(title, opts = {}) {
  return h('header', {class: 'np-head'},
    h('div', {class: 'np-head-main'},
      opts.crumb ? h('div', {class: 'np-crumb'}, opts.crumb) : null,
      h('h1', {class: 'np-title', text: title}),
      opts.detail ? h('p', {class: 'np-head-detail', text: opts.detail}) : null),
    opts.actions ? h('div', {class: 'np-head-actions'}, opts.actions) : null);
}

export function group(label, ...kids) {
  const actions = kids.length && kids[0] && kids[0].__actions ? kids.shift().__actions : null;
  return h('section', {class: 'np-group'},
    label ? h('div', {class: 'np-group-head'}, h('h2', {class: 'np-group-label', text: label}), actions) : null, kids);
}
/** Trailing controls for a group heading: group('Title', groupActions(btn), ...) */
export function groupActions(...nodes) { return {__actions: h('div', {class: 'np-group-actions'}, nodes)}; }

export function row({lead, title, detail, meta, actions, onClick, tone}) {
  const node = h(onClick ? 'button' : 'div', {class: 'np-row' + (onClick ? ' is-link' : '') + (tone ? ` np-tone-${tone}` : ''), type: onClick ? 'button' : undefined, onclick: onClick},
    lead ? h('span', {class: 'np-row-lead'}, lead) : null,
    h('span', {class: 'np-row-main'},
      h('span', {class: 'np-row-title'}, title),
      detail ? h('span', {class: 'np-row-detail'}, detail) : null),
    meta ? h('span', {class: 'np-row-meta'}, meta) : null,
    actions ? h('span', {class: 'np-row-actions'}, actions) : null);
  return node;
}

export function empty(text) { return h('p', {class: 'np-empty', text}); }
export function notice(text, tone = 'info', action) {
  return h('div', {class: `np-notice np-tone-${tone}`, role: tone === 'bad' ? 'alert' : 'status'}, h('span', {text}), action || null);
}
export function loading(text = 'Loading') { return h('p', {class: 'np-loading', text}); }

/** key/value facts in two columns. pairs: [[label, value]] */
export function facts(pairs) {
  return h('dl', {class: 'np-facts'}, pairs.filter(Boolean).map(([k, v]) => [h('dt', {text: k}), h('dd', null, v)]));
}

/** A figure: label, big value, change and an optional spark. No tile around it. */
export function figure({label, value, delta, tone, sub, series, onClick, seriesTone}) {
  const node = h(onClick ? 'button' : 'div', {class: 'np-figure' + (onClick ? ' is-link' : ''), type: onClick ? 'button' : undefined, onclick: onClick},
    h('span', {class: 'np-figure-label'}, label, tone && tone !== 'none' && tone !== 'ok' ? status(tone) : null),
    h('span', {class: 'np-figure-value', text: value}),
    delta ? h('span', {class: 'np-figure-delta np-tone-' + (delta.good == null ? 'idle' : delta.good ? 'ok' : 'bad'), text: delta.text}) : null,
    sub ? h('span', {class: 'np-figure-sub', text: sub}) : null,
    series && series.length > 1 ? spark(series, {tone: seriesTone || (tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'accent')}) : null);
  return node;
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------
/**
 * columns: [{key, label, render(row), align: 'right', width, sort: true}]
 * opts: {onRow, selected: Set, onSelect, rowKey, sort: {key, dir}, onSort, empty, isActive(row)}
 */
export function table(columns, rows, opts = {}) {
  const key = opts.rowKey || (r => r.id);
  const wrap = h('div', {class: 'np-table-wrap'});
  if (!rows.length) { wrap.append(empty(opts.empty || 'Nothing here yet.')); return wrap; }
  const t = h('table', {class: 'np-table' + (opts.dense ? ' is-dense' : '')});
  const head = h('tr');
  if (opts.selected) {
    const all = h('input', {type: 'checkbox', class: 'np-check', 'aria-label': 'Select all on this page'});
    all.checked = rows.length > 0 && rows.every(r => opts.selected.has(key(r)));
    all.addEventListener('change', () => { for (const r of rows) all.checked ? opts.selected.add(key(r)) : opts.selected.delete(key(r)); opts.onSelect?.(); });
    head.append(h('th', {class: 'np-col-check'}, all));
  }
  for (const c of columns) {
    const sorted = opts.sort && opts.sort.key === c.key;
    const th = h('th', {class: (c.align === 'right' ? 'is-right ' : '') + (c.hide ? `np-hide-${c.hide}` : ''), style: c.width ? {width: c.width} : null, 'aria-sort': sorted ? (opts.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined});
    if (c.sort && opts.onSort) th.append(h('button', {type: 'button', class: 'np-th-sort' + (sorted ? ' is-on' : ''), onclick: () => opts.onSort(c.key)}, c.label, sorted ? h('span', {class: 'np-sort-mark', text: opts.sort.dir === 'asc' ? '↑' : '↓'}) : null));
    else th.textContent = c.label;
    head.append(th);
  }
  t.append(h('thead', null, head));
  const body = h('tbody');
  for (const r of rows) {
    const tr = h('tr', {class: (opts.onRow ? 'is-link ' : '') + (opts.isActive?.(r) ? 'is-active' : ''), tabindex: opts.onRow ? '0' : undefined});
    if (opts.onRow) {
      tr.addEventListener('click', e => { if (!e.target.closest('input,button,a,select')) opts.onRow(r); });
      tr.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === tr) opts.onRow(r); });
    }
    if (opts.selected) {
      const box = h('input', {type: 'checkbox', class: 'np-check', 'aria-label': 'Select row'});
      box.checked = opts.selected.has(key(r));
      box.addEventListener('change', () => { box.checked ? opts.selected.add(key(r)) : opts.selected.delete(key(r)); opts.onSelect?.(); });
      tr.append(h('td', {class: 'np-col-check'}, box));
    }
    for (const c of columns) {
      const v = c.render ? c.render(r) : r[c.key];
      tr.append(h('td', {class: (c.align === 'right' ? 'is-right ' : '') + (c.mono ? 'is-mono ' : '') + (c.hide ? `np-hide-${c.hide}` : '')}, v == null ? '' : v));
    }
    body.append(tr);
  }
  t.append(body);
  wrap.append(t);
  return wrap;
}

// ---------------------------------------------------------------------------
// Meters and charts. Colours come from the tone classes, never a hex.
// ---------------------------------------------------------------------------
/** A thin meter. marks: [{at: 0..1, label}] draws threshold ticks. */
export function meter(value, opts = {}) {
  const v = Math.max(0, Math.min(1, value || 0));
  const tone = opts.tone || (v >= 1 ? 'bad' : v >= 0.9 ? 'warn' : 'accent');
  const bar = h('span', {class: `np-meter np-tone-${tone}` + (opts.tall ? ' is-tall' : ''), role: 'meter', 'aria-valuenow': Math.round(v * 100), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': opts.label},
    h('span', {class: 'np-meter-fill', style: {width: `${v * 100}%`}}));
  if (opts.ghost != null) bar.append(h('span', {class: 'np-meter-ghost', style: {width: `${Math.max(0, Math.min(1, opts.ghost)) * 100}%`}}));
  for (const m of opts.marks || []) bar.append(h('span', {class: 'np-meter-mark', style: {left: `${m.at * 100}%`}, title: m.label}));
  return bar;
}

/**
 * One machine or pool as a stacked bar: what the person uses, what the fleet
 * uses, what is free, with a tick at the allocation limit.
 */
export function shareBar({person = 0, fleet = 0, limit = 1, offline = false, label}) {
  const bar = h('span', {class: 'np-share' + (offline ? ' is-off' : ''), role: 'img', 'aria-label': label || `Person ${Math.round(person * 100)}%, fleet ${Math.round(fleet * 100)}%, limit ${Math.round(limit * 100)}%`});
  bar.append(h('span', {class: 'np-share-person', style: {width: `${person * 100}%`}}));
  bar.append(h('span', {class: 'np-share-fleet', style: {width: `${fleet * 100}%`}}));
  if (limit < 1) bar.append(h('span', {class: 'np-share-limit', style: {left: `${Math.min(1, person + limit) * 100}%`}}));
  return bar;
}

export function spark(values, opts = {}) {
  const w = opts.w || 96, ht = opts.h || 24;
  const max = Math.max(...values, opts.max ?? -Infinity), min = Math.min(...values, opts.min ?? Infinity);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, ht - 2 - ((v - min) / span) * (ht - 4)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  return s('svg', {class: `np-spark np-tone-${opts.tone || 'accent'}`, viewBox: `0 0 ${w} ${ht}`, width: w, height: ht, 'aria-hidden': 'true'},
    s('path', {d: `${d} L${w} ${ht} L0 ${ht} Z`, class: 'np-spark-area'}),
    s('path', {d, class: 'np-spark-line'}),
    s('circle', {cx: pts.at(-1)[0], cy: pts.at(-1)[1], r: 2, class: 'np-spark-end'}));
}

/**
 * Stacked bars over time. series: [{key, label, tone, values: [..]}], labels: ['Jul', ...]
 * Negative values stack below the baseline (churn, contraction).
 */
export function stackedBars(series, labels, opts = {}) {
  return h('figure', {class: 'np-chart-wrap'}, fitted(w => stackedBarsSvg(series, labels, {...opts, w})), legend([...series, ...(opts.line ? [opts.line] : [])]));
}

/** Draws a chart at the width it is given, and again when that width changes, so type never scales. */
function fitted(draw) {
  const host = h('div', {class: 'np-chart-host'});
  let last = 0;
  const paint = () => {
    if (!host.isConnected) return;
    const w = Math.max(240, Math.round(host.clientWidth));
    if (w === last) return;
    last = w;
    clear(host).append(draw(w));
  };
  requestAnimationFrame(paint);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(paint).observe(host);
  return host;
}

function stackedBarsSvg(series, labels, opts) {
  const w = opts.w, ht = opts.h || 180, pad = {l: 52, r: 8, t: 8, b: 22};
  const n = labels.length;
  let top = 0, bottom = 0;
  for (let i = 0; i < n; i++) {
    let pos = 0, neg = 0;
    for (const sr of series) { const v = sr.values[i] || 0; if (v >= 0) pos += v; else neg += v; }
    top = Math.max(top, pos); bottom = Math.min(bottom, neg);
  }
  if (opts.line) top = Math.max(top, ...opts.line.values);
  top = top || 1;
  const span = top - bottom;
  const y = v => pad.t + ((top - v) / span) * (ht - pad.t - pad.b);
  const band = (w - pad.l - pad.r) / n;
  const bw = Math.max(3, Math.min(34, band * 0.62));
  const svg = s('svg', {class: 'np-chart', viewBox: `0 0 ${w} ${ht}`, width: w, height: ht, role: 'img', 'aria-label': opts.label || 'Chart'});
  const seen = new Set();
  for (const tick of niceTicks(bottom, top, 4)) {
    const label = opts.format ? opts.format(tick) : fmt.compact(tick);
    if (seen.has(label)) continue;
    seen.add(label);
    svg.append(s('line', {x1: pad.l, x2: w - pad.r, y1: y(tick), y2: y(tick), class: tick === 0 ? 'np-axis' : 'np-grid'}));
    const txt = s('text', {x: pad.l - 6, y: y(tick) + 3, class: 'np-tick', 'text-anchor': 'end'}); txt.textContent = label;
    svg.append(txt);
  }
  for (let i = 0; i < n; i++) {
    const x = pad.l + band * i + (band - bw) / 2;
    let pos = 0, neg = 0;
    for (const sr of series) {
      const v = sr.values[i] || 0;
      if (!v) continue;
      const y0 = v >= 0 ? y(pos + v) : y(neg);
      const hgt = Math.abs(y(0) - y(Math.abs(v)));
      const rect = s('rect', {x, y: y0, width: bw, height: Math.max(1, hgt), rx: 2, class: `np-chart-bar np-tone-${sr.tone}`});
      const title = s('title'); title.textContent = `${labels[i]} · ${sr.label}: ${opts.format ? opts.format(v) : fmt.compact(v)}`;
      rect.append(title); svg.append(rect);
      if (v >= 0) pos += v; else neg += v;
    }
    if (n <= 16 || i % Math.ceil(n / 10) === 0) {
      const txt = s('text', {x: x + bw / 2, y: ht - 6, class: 'np-tick', 'text-anchor': 'middle'}); txt.textContent = labels[i];
      svg.append(txt);
    }
  }
  if (opts.line) {
    const d = opts.line.values.map((v, i) => `${i ? 'L' : 'M'}${(pad.l + band * i + band / 2).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    svg.append(s('path', {d, class: `np-line np-tone-${opts.line.tone || 'ink'}`}));
  }
  return svg;
}

/** Lines over time (0..1 or raw). series: [{label, tone, values}] */
export function lines(series, labels, opts = {}) {
  return h('figure', {class: 'np-chart-wrap'}, fitted(w => linesSvg(series, labels, {...opts, w})), legend(series));
}

function linesSvg(series, labels, opts) {
  const w = opts.w, ht = opts.h || 160, pad = {l: 52, r: 8, t: 8, b: 22};
  const max = opts.max ?? Math.max(1e-9, ...series.flatMap(x => x.values));
  const y = v => pad.t + (1 - v / max) * (ht - pad.t - pad.b);
  const x = i => pad.l + (i / Math.max(1, labels.length - 1)) * (w - pad.l - pad.r);
  const svg = s('svg', {class: 'np-chart', viewBox: `0 0 ${w} ${ht}`, width: w, height: ht, role: 'img', 'aria-label': opts.label || 'Chart'});
  for (const tick of niceTicks(0, max, 4)) {
    svg.append(s('line', {x1: pad.l, x2: w - pad.r, y1: y(tick), y2: y(tick), class: tick === 0 ? 'np-axis' : 'np-grid'}));
    const txt = s('text', {x: pad.l - 6, y: y(tick) + 3, class: 'np-tick', 'text-anchor': 'end'}); txt.textContent = opts.format ? opts.format(tick) : fmt.compact(tick);
    svg.append(txt);
  }
  for (const band of opts.bands || []) svg.append(s('rect', {x: x(band.from), width: Math.max(1, x(band.to) - x(band.from)), y: pad.t, height: ht - pad.t - pad.b, class: `np-band np-tone-${band.tone}`}));
  for (const sr of series) {
    const d = sr.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    if (sr.area) svg.append(s('path', {d: `${d} L${x(sr.values.length - 1)} ${y(0)} L${x(0)} ${y(0)} Z`, class: `np-area np-tone-${sr.tone}`}));
    svg.append(s('path', {d, class: `np-line np-tone-${sr.tone}` + (sr.dashed ? ' is-dashed' : '')}));
  }
  const step = Math.ceil(labels.length / (opts.ticks || 8));
  labels.forEach((l, i) => { if (i % step === 0) { const txt = s('text', {x: x(i), y: ht - 6, class: 'np-tick', 'text-anchor': i === 0 ? 'start' : 'middle'}); txt.textContent = l; svg.append(txt); } });
  return svg;
}

/** Labels under a meter, each at the place it marks. marks: [[0..1, text]] */
export function scale(marks) {
  return h('div', {class: 'np-scale is-placed'}, marks.map(([at, text]) => h('span', {style: {left: `${at * 100}%`}, text})));
}

export function legend(series) {
  return h('figcaption', {class: 'np-legend'}, series.filter(x => x.label).map(sr => h('span', {class: `np-legend-item np-tone-${sr.tone}`}, h('span', {class: 'np-legend-swatch'}), sr.label)));
}

/** A one-row split bar with a legend: parts: [{label, value, tone}] */
export function splitBar(parts, opts = {}) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return h('div', {class: 'np-split'},
    h('div', {class: 'np-split-bar', role: 'img', 'aria-label': parts.map(p => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(', ')},
      parts.map(p => h('span', {class: `np-split-part np-tone-${p.tone}`, style: {width: `${(p.value / total) * 100}%`}, title: `${p.label}: ${opts.format ? opts.format(p.value) : fmt.compact(p.value)}`}))),
    h('div', {class: 'np-legend'}, parts.map(p => h('span', {class: `np-legend-item np-tone-${p.tone}`}, h('span', {class: 'np-legend-swatch'}), `${p.label} `, h('b', {text: opts.format ? opts.format(p.value) : fmt.pct(p.value / total)})))));
}

function niceTicks(min, max, count) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(st => st >= raw) || raw;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 0.01; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  if (!ticks.includes(0) && min <= 0 && max >= 0) ticks.push(0);
  return ticks;
}

// ---------------------------------------------------------------------------
// Floating things
// ---------------------------------------------------------------------------
/** A toast in the portal's corner, with an optional Undo. */
export function toast(root, text, undo, sticky) {
  let host = root.querySelector(':scope > .np-toasts');
  if (!host) { host = h('div', {class: 'np-toasts', 'aria-live': 'polite'}); root.append(host); }
  const node = h('div', {class: 'np-toast'}, h('span', {text}));
  let timer;
  const close = () => { clearTimeout(timer); node.classList.add('is-out'); setTimeout(() => node.remove(), 160); };
  if (undo) node.append(h('button', {type: 'button', class: 'np-toast-undo', text: 'Undo', onclick: () => { undo(); close(); }}));
  host.append(node);
  if (!sticky) timer = setTimeout(close, undo ? 6000 : 4000);
  return close;
}

/** A menu or popover anchored under a control, inside the portal root. */
export function popover(root, anchor, content, opts = {}) {
  root.querySelectorAll(':scope > .np-pop').forEach(p => p.remove());
  const pop = h('div', {class: 'np-pop' + (opts.wide ? ' is-wide' : ''), role: opts.role || 'menu'}, content);
  root.append(pop);
  const a = anchor.getBoundingClientRect(), r = root.getBoundingClientRect();
  const scale = r.width / root.offsetWidth || 1;
  const left = (a.left - r.left) / scale, top = (a.bottom - r.top) / scale + 4;
  pop.style.top = `${top}px`;
  pop.style.left = `${Math.max(8, Math.min(left, root.offsetWidth - pop.offsetWidth - 8))}px`;
  const close = () => { pop.remove(); root.removeEventListener('pointerdown', away, true); root.removeEventListener('keydown', esc, true); };
  const away = e => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const esc = e => { if (e.key === 'Escape') { close(); anchor.focus(); } };
  root.addEventListener('pointerdown', away, true);
  root.addEventListener('keydown', esc, true);
  return close;
}

export function menuItem(label, onPick, opts = {}) {
  return h('button', {type: 'button', role: 'menuitem', class: 'np-menu-item' + (opts.on ? ' is-on' : '') + (opts.danger ? ' is-danger' : ''), onclick: onPick},
    h('span', {class: 'np-menu-main'}, h('span', {text: label}), opts.detail ? h('span', {class: 'np-menu-detail', text: opts.detail}) : null),
    opts.on ? h('span', {class: 'np-menu-check', text: '✓'}) : null);
}

/** A destructive or consequential step, confirmed in place. */
export function confirmBox({title, detail, confirm, danger, onConfirm, onCancel, body}) {
  return h('div', {class: 'np-confirm', role: 'alertdialog', 'aria-label': title},
    h('div', {class: 'np-confirm-title', text: title}),
    detail ? h('p', {class: 'np-confirm-detail', text: detail}) : null,
    body || null,
    h('div', {class: 'np-confirm-actions'},
      button('Cancel', onCancel, {quiet: true}),
      button(confirm, onConfirm, {primary: !danger, danger})));
}
