/* First-party language preference for the public website. */
(function () {
  'use strict';
  const languages = {
    en: ['English', 'Language', 'Automatic'],
    ja: ['日本語', '言語', '自動'],
    es: ['Español', 'Idioma', 'Automático'],
    ko: ['한국어', '언어', '자동'],
    'zh-Hans': ['简体中文', '语言', '自动'],
    'zh-Hant': ['繁體中文', '語言', '自動'],
    ru: ['Русский', 'Язык', 'Автоматически'],
    fr: ['Français', 'Langue', 'Automatique'],
    it: ['Italiano', 'Lingua', 'Automatica'],
    de: ['Deutsch', 'Sprache', 'Automatisch'],
  };
  // The one list of languages the site ships. The picker, browser and country
  // detection, the build and the coverage check all read it (the build and
  // checks import this file). Enabling a language is adding its tag here once
  // its catalog in docs/hub/translations passes the coverage check; a language
  // not listed falls back to English everywhere.
  const shipped = ['en', 'ja'];
  const key = 'nekko-website-language';
  const supported = (value) => typeof value === 'string' && shipped.includes(value);
  const manualChoices = new Set(['auto', ...shipped]);
  const localizedPath = /^\/l\/([^/]+)(?=\/|$)/;
  const plainPath = (path) => path.replace(localizedPath, '') || '/';
  const routeFor = (path, locale) => {
    const pathname = path.split(/[?#]/, 1)[0];
    const plain = plainPath(pathname);
    return (locale === 'en' ? plain : `/l/${locale}${plain === '/' ? '' : plain}`) + path.slice(pathname.length);
  };

  function browserPreference(tags) {
    for (const tag of tags) {
      try {
        const loc = new Intl.Locale(tag);
        if (loc.language === 'zh') {
          const chinese = loc.script === 'Hant' || (!loc.script && ['TW', 'HK', 'MO'].includes(loc.region)) ? 'zh-Hant' : 'zh-Hans';
          if (supported(chinese)) return chinese;
          continue;
        }
        if (supported(loc.language)) return loc.language;
      } catch { /* Ignore malformed language tags. */ }
    }
    return null;
  }

  async function automatic(tags, country) {
    const browser = browserPreference(tags);
    if (browser) return browser;
    try {
      const result = await country();
      if (supported(result)) return result;
    } catch { /* The host may not supply a country hint. */ }
    return 'en';
  }

  function format(catalog, source, values = {}) {
    const message = Object.hasOwn(catalog, source) ? catalog[source] : source;
    return message.replace(/\{([a-z][\w]*)\}/gi, (whole, name) => Object.hasOwn(values, name) ? String(values[name]) : whole);
  }

  if (typeof module !== 'undefined') {
    module.exports = { automatic, browserPreference, format, languages, routeFor, shipped, supported };
    return;
  }

  const doc = document;
  const documentLanguage = doc.documentElement.lang;
  const locale = supported(documentLanguage) ? documentLanguage : 'en';
  const explicit = localizedPath.test(location.pathname);
  const t = (source, values) => format(window.NekkoWebsiteMessages || {}, source, values);
  window.NekkoSiteLanguage = { locale, t, path: (url) => routeFor(url, locale) };
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Optional storage. */ }
  let request = 0;

  const prefs = () => navigator.languages?.length ? navigator.languages : [navigator.language];
  async function country() {
    const result = await fetch('/api/site-country', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(1200) });
    return result.ok ? (await result.json()).locale : null;
  }
  function navigate(language, replace, noStorage = false) {
    if (language === locale) return;
    const search = new URLSearchParams(location.search);
    // If storage is blocked, prevent a fresh English navigation from being
    // immediately redirected back to the browser's automatic language.
    if (noStorage && language === 'en') search.set('site-language', 'en');
    else search.delete('site-language');
    const override = search.toString();
    const query = override === new URLSearchParams(location.search).toString()
      ? location.search : override ? `?${override}` : '';
    const url = routeFor(location.pathname, language) + query + location.hash;
    if (replace) location.replace(url);
    else location.assign(url);
  }
  function choose(value, initial = false) {
    const active = ++request;
    let noStorage = false;
    if (!initial) {
      saved = value;
      try { localStorage.setItem(key, value); } catch { noStorage = true; }
    }
    if (supported(value)) { navigate(value, initial, noStorage); return; }
    const browser = browserPreference(prefs());
    if (browser) { navigate(browser, initial, noStorage); return; }
    automatic([], country).then((next) => { if (active === request) navigate(next, initial, noStorage); });
  }
  if (!explicit && new URLSearchParams(location.search).get('site-language') !== 'en') choose(saved, true);

  function init() {
    const [name, language, auto] = languages[locale];
    const header = doc.querySelector('header.nav, header.topbar, header.bar');
    const theme = header?.querySelector('.theme-toggle');
    const menu = doc.createElement('details');
    menu.className = `website-language-menu${header ? '' : ' website-language-fixed'}`;
    const toggle = doc.createElement('summary');
    toggle.setAttribute('aria-label', language);
    toggle.title = `${language}: ${name}`;
    toggle.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65"><path stroke-linecap="round" stroke-linejoin="round" d="M2 5h12M7 2h1m2 3c0 5-3 8-7 10m2-7c1 3 3 5 6 6m1 8 5-11 5 11m-8.5-3h7"/></svg>';

    const options = doc.createElement('div');
    options.className = 'website-language-options';
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', language);
    const heading = doc.createElement('span');
    heading.className = 'website-language-heading';
    heading.textContent = language;
    options.append(heading);

    let selected = explicit ? locale : manualChoices.has(saved) ? saved : 'auto';
    for (const tag of ['auto', ...shipped]) {
      const option = doc.createElement('button');
      option.type = 'button';
      option.dataset.websiteLanguage = tag;
      option.lang = tag === 'auto' ? locale : tag;
      option.textContent = tag === 'auto' ? auto : languages[tag][0];
      option.setAttribute('aria-pressed', String(tag === selected));
      option.addEventListener('click', () => {
        if (tag !== selected) {
          options.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
          option.setAttribute('aria-pressed', 'true');
          selected = tag;
        }
        close(true);
        choose(tag);
      });
      options.append(option);
    }
    function close(restoreFocus = false) {
      menu.open = false;
      if (restoreFocus) toggle.focus();
    }
    menu.append(toggle, options);
    if (theme) theme.after(menu);
    else (header || doc.body).append(menu);
    doc.addEventListener('click', (event) => { if (!menu.contains(event.target)) close(); });
    menu.addEventListener('focusout', (event) => {
      if (event.relatedTarget && !menu.contains(event.relatedTarget)) close();
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    });
  }
  doc.addEventListener('DOMContentLoaded', init, { once: true });
}());
