/*
 * Paints the saved theme before the body does (#5017). A classic, blocking
 * script in <head>, a file of its own because the CSP allows script from 'self'
 * only. It does what applyTheme does with the saved look (themeSnapshot.ts) and
 * nothing else; the app's own apply corrects it once the engine answers. Bad,
 * missing or foreign-version data does nothing. themeBoot.test.ts fails if this
 * and themeSnapshot.ts drift apart.
 */
(function () {
  try {
    var raw = localStorage.getItem('nekko.themeSnapshot');
    if (!raw) return;
    var v = JSON.parse(raw);
    var hex = /^#[0-9a-f]{6}$/i;
    if (!v || v.v !== 1 || (v.mode !== 'light' && v.mode !== 'dark') || !hex.test(v.accent) || !hex.test(v.accent2)) return;
    if (v.presetId !== undefined && typeof v.presetId !== 'string') return;
    var root = document.documentElement;
    root.setAttribute('data-theme', v.mode);
    if (v.presetId) root.setAttribute('data-preset', v.presetId);
    var vars = { paper: '--paper', surface: '--surface', surface2: '--surface-2', ink: '--ink', inkSoft: '--ink-soft', inkFaint: '--ink-faint', line: '--line' };
    var tokens = v.tokens || {};
    for (var key in vars) if (hex.test(tokens[key])) root.style.setProperty(vars[key], tokens[key]);
    var shape = v.shape || {};
    ['font', 'corners', 'density', 'panes', 'arrangement'].forEach(function (k) {
      if (typeof shape[k] === 'string' && /^[a-z0-9-]{1,24}$/.test(shape[k])) root.setAttribute('data-theme-' + k, shape[k]);
    });
    root.style.setProperty('--accent', v.accent);
    root.style.setProperty('--accent-2', v.accent2);
  } catch (e) { /* nothing saved, or unreadable: the page paints its default */ }
})();
