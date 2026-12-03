/*
 * Discount links: nekkoagent.com/go/<code> remembers a code in this browser so
 * the pricing page and the app's Upgrade can apply it.
 *
 * The code is kept in this browser's local storage for 30 days and nowhere
 * else: it is never sent to analytics (analytics.js collapses /go/<code> to
 * /go), and the visitor can forget it from the pricing page. It is stored only
 * because the visitor opened the link and the Cloud API said the code is
 * valid. Nothing about what a code is worth lives on this site: the offer text
 * comes from the API (check), and the API checks the code again at checkout.
 */
(function (root) {
  'use strict';

  var KEY = 'nekko-offer-v1';
  var DAYS = 30;
  var API = 'https://nekko-agent-api.fly.dev';

  /** A code as linked or typed: trimmed, lowercase, or null when malformed. */
  function normalize(raw) {
    if (typeof raw !== 'string') return null;
    var code = raw.trim().toLowerCase();
    return /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? code : null;
  }

  /** The code in /go/<code>, or null. */
  function codeFromPath(pathname) {
    var m = /^\/go\/([^/?#]+)\/?$/.exec(String(pathname || ''));
    if (!m) return null;
    try { return normalize(decodeURIComponent(m[1])); } catch (_) { return null; }
  }

  /**
   * Asks the Cloud API what a code is worth right now. Resolves to
   * { title, detail, kind } for a valid code, or null for anything else
   * (unknown, inactive, expired, billing off, offline): the page then falls
   * back to the ordinary download and pricing.
   */
  function check(fetchImpl, raw) {
    var code = normalize(raw);
    if (!code) return Promise.resolve(null);
    return fetchImpl(API + '/v1/offers/' + encodeURIComponent(code))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (b) {
        return b && b.valid === true && typeof b.title === 'string'
          ? { title: b.title, detail: typeof b.detail === 'string' ? b.detail : '', kind: b.kind === 'referral' ? 'referral' : 'offer' }
          : null;
      })
      .catch(function () { return null; });
  }

  function save(storage, code, now) {
    var c = normalize(code);
    if (!c) return false;
    var at = (now || new Date()).getTime();
    try {
      storage.setItem(KEY, JSON.stringify({ code: c, expires: at + DAYS * 86400000 }));
      return true;
    } catch (_) { return false; }
  }

  /** The remembered code, or null when there is none or it has expired (and then it is forgotten). */
  function read(storage, now) {
    try {
      var v = JSON.parse(storage.getItem(KEY) || 'null');
      var code = v && normalize(v.code);
      if (code && typeof v.expires === 'number' && (now || new Date()).getTime() < v.expires) return code;
      if (v) storage.removeItem(KEY);
    } catch (_) { /* storage blocked or corrupt */ }
    return null;
  }

  function clear(storage) {
    try { storage.removeItem(KEY); } catch (_) { /* nothing to forget */ }
  }

  root.NekkoOffers = { KEY: KEY, DAYS: DAYS, API: API, normalize: normalize, codeFromPath: codeFromPath, check: check, save: save, read: read, clear: clear };
})(typeof window !== 'undefined' ? window : this);
