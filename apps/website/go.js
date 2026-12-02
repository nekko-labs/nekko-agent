/*
 * nekkoagent.com/go/<code> (#3935). Looks the code up in the shared plan
 * catalog, remembers it in this browser when it is good (offers.js), and says
 * what it gives. An unknown, inactive or expired code is not remembered and the
 * page just points at the ordinary download and pricing.
 */
(function () {
  'use strict';

  var t = window.NekkoSiteLanguage?.t || function (text) { return text; };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** The page's words for a lookup result. */
  function view(result, referralTrialDays) {
    if (result.status === 'offer') {
      return { title: result.offer.title, text: result.offer.detail + '. We have saved it in this browser; it applies when you subscribe to Nekko Cloud Pro.', saved: true };
    }
    if (result.status === 'referral') {
      return { title: 'A friend invited you', text: 'Your first ' + (referralTrialDays || 30) + ' days of Nekko Cloud Pro are free. We have saved the invite in this browser.', saved: true };
    }
    return { title: 'That link is not active', text: 'The offer has ended or the link is mistyped. Nekko Agent is still free, and Pro is at the usual price.', saved: false };
  }

  function render(doc, result, code, referralTrialDays) {
    var host = doc.querySelector('[data-go]');
    if (!host) return;
    var v = view(result, referralTrialDays);
    var open = v.saved ? '<a href="nekko-agent://offer?code=' + encodeURIComponent(code) + '">' + esc(t('Open Nekko Agent')) + '</a>' : '';
    host.innerHTML = '<h1>' + esc(t(v.title)) + '</h1>' +
      '<p>' + esc(t(v.text)) + '</p>' +
      '<div class="go-actions"><a class="go-primary" href="/#download">' + esc(t('Download')) + '</a>' + open + '<a href="/pricing">' + esc(t('See pricing')) + '</a></div>' +
      (v.saved ? '<p class="go-small">' + esc(t('Nothing is charged until you choose Pro in the app. The code stays on this device for 30 days.')) + '</p>' : '');
  }

  function run(win, fetchImpl) {
    var offers = win.NekkoOffers;
    var code = offers.codeFromPath(win.location.pathname);
    return fetchImpl('/plan-catalog.json')
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (catalog) {
        var result = catalog && code ? offers.resolve(catalog, code, new Date()) : { status: 'unknown' };
        if (result.status === 'offer' || result.status === 'referral') {
          try { offers.save(win.localStorage, code, new Date()); } catch (_) { /* storage blocked: the link still opens the app */ }
        }
        render(win.document, result, code, catalog && catalog.billing && catalog.billing.referral && catalog.billing.referral.referredTrialDays);
        return result;
      });
  }

  window.NekkoGo = { view: view, run: run };
  if (typeof document !== 'undefined' && document.querySelector('[data-go]') && window.NekkoOffers) {
    run(window, window.fetch.bind(window));
  }
})();
