/*
 * nekkoagent.com/open#path=<file>. The link Nekko Agent's Copy link gives a
 * file that is not shared: it hands the path to the app, which opens it in
 * Library. The path rides in the #fragment, so it never reaches this site's
 * server or logs, and it is checked the way the app checks it
 * (apps/desktop/src/renderer/artifactLinks.ts) before it goes anywhere.
 *
 * The file is only on the computer that made it, so there is nothing to show
 * on the web; the page checks the link, hands it over, and says whether the
 * app took it (design: nekko-designs/share-link-open-or-view-design.html, frame 8).
 */
(function () {
  'use strict';

  var ABSOLUTE = /^(?:\/(?![\\/])|[A-Za-z]:[\\/]|\\\\[^\\/])/;
  var DEVICE = /^\\\\(?:[?.][\\/]|[^\\/]*@)/;
  /** How long the check shows, and how long to wait for the app before offering the download. */
  var pace = { step: 350, appWait: 4000 };

  /** The absolute path the fragment names, or null. */
  function pathFrom(hash) {
    var params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
    var path = params.get('path');
    if (!path || path.length > 4096 || path.indexOf('\0') !== -1) return null;
    if (!ABSOLUTE.test(path) || DEVICE.test(path)) return null;
    if (path.split(/[\\/]/).indexOf('..') !== -1) return null;
    return path;
  }

  /** The app's own link for that path. */
  function appLink(path) {
    return 'nekko-agent://library/open?path=' + encodeURIComponent(path);
  }

  var TICK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 10.5l2.6 2.6L14 7.5"/></svg>';

  function run(win, go) {
    var doc = win.document;
    go = go || function (url) { win.location.href = url; };
    var path = pathFrom(win.location.hash);
    var page = doc.querySelector('[data-open-page]');
    var title = doc.querySelector('[data-open-title]');
    var text = doc.querySelector('[data-open-text]');
    var open = doc.querySelector('[data-open-app]');
    var launch = doc.querySelector('[data-open-launch]');
    var hint = doc.querySelector('[data-open-hint]');
    var set = function (state, heading, words) {
      if (page) page.setAttribute('data-open-state', state);
      title.textContent = heading;
      text.textContent = words;
    };
    if (!path) {
      set('incomplete', 'This link is incomplete', 'It is missing the file it should open. Copy the link from Nekko Agent again.');
      open.hidden = true;
      if (launch) launch.hidden = true;
      if (hint) hint.hidden = true;
      return null;
    }
    var link = appLink(path);
    open.setAttribute('href', link);
    var settled = false, timer = 0;
    function stop() {
      settled = true;
      clearTimeout(timer);
      win.removeEventListener('blur', handed);
      doc.removeEventListener('visibilitychange', hidden);
    }
    function handed() {
      if (settled) return;
      stop();
      if (launch) {
        launch.classList.add('handed');
        launch.querySelector('.link-tile').innerHTML = TICK;
      }
      set('opened', 'Sent to Nekko Agent', 'It opens in your Library there. You can close this tab.');
    }
    function hidden() { if (doc.visibilityState === 'hidden') handed(); }
    function hand() {
      settled = false;
      if (launch) launch.classList.remove('handed');
      set('opening', 'Opening in Nekko Agent…', 'This link opens a file on the computer that made it. If your browser asks, choose Open.');
      win.addEventListener('blur', handed);
      doc.addEventListener('visibilitychange', hidden);
      timer = setTimeout(function () {
        if (settled) return;
        stop();
        set('not-opened', 'Didn’t open?', 'Nekko Agent may not be installed here, or the file is on another computer.');
      }, pace.appWait);
      go(link);
    }
    // The button tries again, from a click the browser is happier to follow.
    open.addEventListener('click', function (e) {
      e.preventDefault();
      if (!settled) stop();
      hand();
    });
    set('checking', 'Checking the link', 'One moment.');
    // One try on arrival; the button is there when the browser asks first or blocks it.
    setTimeout(hand, pace.step);
    return link;
  }

  window.NekkoOpen = { pathFrom: pathFrom, appLink: appLink, run: run, pace: pace };
  if (typeof document !== 'undefined' && document.querySelector('[data-open-app]')) run(window);
})();
