/*
 * nekkoagent.com/open#path=<file>. The link Nekko Agent's Copy link gives a
 * file that is not shared: it hands the path to the app, which opens it in
 * Library. The path rides in the #fragment, so it never reaches this site's
 * server or logs, and it is checked the way the app checks it
 * (apps/desktop/src/renderer/artifactLinks.ts) before it goes anywhere.
 */
(function () {
  'use strict';

  var ABSOLUTE = /^(?:\/(?!\/)|[A-Za-z]:[\\/]|\\\\[^\\/])/;

  /** The absolute path the fragment names, or null. */
  function pathFrom(hash) {
    var params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
    var path = params.get('path');
    if (!path || path.length > 4096 || path.indexOf('\0') !== -1) return null;
    if (!ABSOLUTE.test(path)) return null;
    if (path.split(/[\\/]/).indexOf('..') !== -1) return null;
    return path;
  }

  /** The app's own link for that path. */
  function appLink(path) {
    return 'nekko-agent://library/open?path=' + encodeURIComponent(path);
  }

  function run(win) {
    var doc = win.document;
    var path = pathFrom(win.location.hash);
    var title = doc.querySelector('[data-open-title]');
    var text = doc.querySelector('[data-open-text]');
    var open = doc.querySelector('[data-open-app]');
    if (!path) {
      title.textContent = 'This link is incomplete';
      text.textContent = 'It is missing the file it should open. Copy the link from Nekko Agent again.';
      open.hidden = true;
      return null;
    }
    var link = appLink(path);
    open.setAttribute('href', link);
    // One try on arrival; the button is there when the browser asks first or blocks it.
    win.location.href = link;
    return link;
  }

  window.NekkoOpen = { pathFrom: pathFrom, appLink: appLink, run: run };
  if (typeof document !== 'undefined' && document.querySelector('[data-open-app]')) run(window);
})();
