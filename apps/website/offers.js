/*
 * Discount links (#3935): nekkoagent.com/go/<code> remembers a code in this
 * browser so the pricing page and the app's Upgrade can apply it.
 *
 * The code is kept in this browser's local storage for 30 days and nowhere
 * else: it is never sent to analytics (analytics.js collapses /go/<code> to
 * /go), and the visitor can forget it from the pricing page. It is stored only
 * because the visitor opened the link. The Cloud API checks the code again at
 * checkout, so nothing here grants a discount by itself.
 */
(function (root) {
  'use strict';

  var KEY = 'nekko-offer-v1';
  var DAYS = 30;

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
   * What a code is worth now, from the shared catalog's billing section:
   * offer (a live catalog offer), referral (a friend's link; the API checks
   * it at checkout), or unknown, inactive, expired (all fall back to the
   * standard price).
   */
  function resolve(catalog, raw, now) {
    var code = normalize(raw);
    var billing = catalog && catalog.billing;
    if (!code || !billing) return { status: 'unknown' };
    var ref = billing.referral;
    if (ref && ref.enabled && code.indexOf(ref.prefix) === 0 && code.length > ref.prefix.length + 3) {
      return { status: 'referral', code: code, referral: ref };
    }
    var offers = billing.offers || [];
    for (var i = 0; i < offers.length; i++) {
      var o = offers[i];
      if (o.code !== code) continue;
      if (!o.active) return { status: 'inactive' };
      if (o.expires && (now || new Date()).getTime() >= Date.parse(o.expires)) return { status: 'expired' };
      return { status: 'offer', code: code, offer: o };
    }
    return { status: 'unknown' };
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

  root.NekkoOffers = { KEY: KEY, DAYS: DAYS, normalize: normalize, codeFromPath: codeFromPath, resolve: resolve, save: save, read: read, clear: clear };
})(typeof window !== 'undefined' ? window : this);
