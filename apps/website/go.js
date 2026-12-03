/*
 * nekkoagent.com/go/<code>. Asks the Cloud API whether the code is valid
 * (offers.js), remembers it in this browser when it is, and shows what it
 * gives in the API's own words. An unknown, inactive or expired code is not
 * remembered and the page just points at the ordinary download and pricing.
 */
(function () {
  'use strict';

  var t = window.NekkoSiteLanguage?.t || function (text) { return text; };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** The page's words for what the API said, or null for a code that is not valid. */
  function view(offer) {
    if (!offer) {
      return { title: 'That link is not active', text: 'The offer has ended or the link is mistyped. Nekko Agent is still free.', saved: false };
    }
    return { title: offer.title, text: (offer.detail ? offer.detail + '. ' : '') + 'We have saved it in this browser; it applies when you subscribe to Nekko Cloud Pro.', saved: true };
  }

  function render(doc, offer, code) {
    var host = doc.querySelector('[data-go]');
    if (!host) return;
    var v = view(offer);
    var open = v.saved ? '<a href="nekko-agent://offer?code=' + encodeURIComponent(code) + '">' + esc(t('Open Nekko Agent')) + '</a>' : '';
    host.innerHTML = '<h1>' + esc(v.saved ? v.title : t(v.title)) + '</h1>' +
      '<p>' + esc(v.saved ? v.text : t(v.text)) + '</p>' +
      '<div class="go-actions"><a class="go-primary" href="/#download">' + esc(t('Download')) + '</a>' + open + '<a href="/pricing">' + esc(t('See pricing')) + '</a></div>' +
      (v.saved ? '<p class="go-small">' + esc(t('Nothing is charged until you choose Pro in the app. The code stays on this device for 30 days.')) + '</p>' : '');
  }

  function run(win, fetchImpl) {
    var offers = win.NekkoOffers;
    var code = offers.codeFromPath(win.location.pathname);
    return offers.check(fetchImpl, code).then(function (offer) {
      if (offer) {
        try { offers.save(win.localStorage, code, new Date()); } catch (_) { /* storage blocked: the link still opens the app */ }
      }
      render(win.document, offer, code);
      return offer;
    });
  }

  window.NekkoGo = { view: view, run: run };
  if (typeof document !== 'undefined' && document.querySelector('[data-go]') && window.NekkoOffers) {
    run(window, window.fetch.bind(window));
  }
})();
