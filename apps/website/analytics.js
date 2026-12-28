// Consent-first analytics for nekkoagent.com. The PostHog SDK is not requested
// until a visitor explicitly accepts. Rejecting and withdrawing keep capture off.
// Global Privacy Control and Do Not Track still get the question, but cancel any
// acceptance given before the signal was on. Session recording stays disabled.
(function () {
  'use strict';

  var CONSENT_KEY = 'nekko-website-analytics-consent-v1';
  // Set when someone accepts while their browser sends GPC or DNT: that yes was given over the signal.
  var OVER_SIGNAL_KEY = 'nekko-website-analytics-consent-over-signal-v1';
  var STYLE_ID = 'nekko-privacy-controls-style';
  var PRODUCTION_HOST = 'nekkoagent.com';
  var memoryChoice = null;
  var root = null;
  var panel = null;
  var manageButton = null;
  var menuRow = null;
  var thanksTimer = 0;
  // Gentleface (MIT) 16px glyphs: hand-heart (line-round) after the question, heart (solid-round) in the thank-you.
  var HAND_HEART = 'M8.653 6.87C8.444 6.957 8.226 7 8 7C7.774 7 7.556 6.957 7.347 6.87C7.138 6.783 6.953 6.66 6.793 6.5L5.146 4.854C4.796 4.503 4.552 4.236 4.412 4.05C4.137 3.683 4 3.333 4 3C4 2.362 4.174 1.869 4.521 1.521C4.869 1.174 5.362 1 6 1C6.537 1 7.018 1.128 7.445 1.384C7.61 1.483 7.778 1.607 7.948 1.758C7.964 1.772 7.982 1.788 8 1.805C8.018 1.788 8.036 1.772 8.052 1.758C8.222 1.607 8.39 1.483 8.555 1.384C8.982 1.128 9.463 1 10 1C10.638 1 11.131 1.174 11.479 1.521C11.826 1.869 12 2.362 12 3C12 3.333 11.862 3.683 11.587 4.05C11.448 4.236 11.204 4.503 10.854 4.854L9.207 6.5C9.047 6.66 8.862 6.783 8.653 6.87ZM10.146 4.146C10.463 3.83 10.677 3.598 10.788 3.45C10.929 3.261 11 3.111 11 3C11 2.638 10.924 2.381 10.771 2.229C10.619 2.076 10.362 2 10 2C9.648 2 9.338 2.08 9.07 2.241C8.957 2.309 8.838 2.398 8.714 2.508C8.633 2.579 8.513 2.694 8.354 2.854C8.256 2.951 8.138 3 8 3C7.862 3 7.744 2.951 7.646 2.854C7.487 2.694 7.367 2.579 7.286 2.508C7.162 2.398 7.043 2.309 6.93 2.241C6.662 2.08 6.352 2 6 2C5.638 2 5.381 2.076 5.229 2.229C5.076 2.381 5 2.638 5 3C5 3.111 5.071 3.261 5.213 3.45C5.323 3.598 5.537 3.83 5.854 4.146L7.5 5.793C7.638 5.931 7.805 6 8 6C8.195 6 8.362 5.931 8.5 5.793L10.146 4.146ZM6.97 8.323C7.185 8.108 7.445 8 7.75 8L8 8C8.254 8 8.5 8.047 8.736 8.14C8.993 8.242 9.219 8.391 9.414 8.586C9.609 8.781 9.758 9.007 9.86 9.264C9.953 9.5 10 9.746 10 10C10 10.254 9.953 10.5 9.86 10.736C9.823 10.828 9.781 10.916 9.732 11L9.793 11C10.126 11 10.411 10.882 10.646 10.646L11.017 10.276C11.033 10.164 11.063 10.055 11.105 9.948C11.182 9.755 11.293 9.586 11.439 9.439C11.586 9.293 11.755 9.182 11.948 9.105C12.125 9.035 12.309 9 12.5 9C12.691 9 12.875 9.035 13.052 9.105C13.245 9.182 13.414 9.293 13.561 9.439C13.707 9.586 13.818 9.755 13.895 9.948C13.965 10.125 14 10.309 14 10.5L14 12.5C14 12.818 13.941 13.125 13.824 13.42C13.697 13.741 13.512 14.024 13.268 14.268C13.024 14.512 12.741 14.697 12.42 14.824C12.125 14.941 11.818 15 11.5 15L4.5 15C4.359 15 4.241 14.952 4.144 14.856C4.048 14.759 4 14.641 4 14.5C4 14.359 4.048 14.241 4.144 14.144C4.241 14.048 4.359 14 4.5 14L11.5 14C11.691 14 11.875 13.965 12.052 13.895C12.245 13.818 12.414 13.707 12.561 13.561C12.707 13.414 12.818 13.245 12.895 13.052C12.965 12.875 13 12.691 13 12.5L13 10.5C13 10.362 12.951 10.244 12.854 10.146C12.756 10.049 12.638 10 12.5 10C12.362 10 12.244 10.049 12.146 10.146C12.049 10.244 12 10.362 12 10.5C12 10.638 11.951 10.756 11.854 10.854L11.354 11.354C11.147 11.561 10.908 11.72 10.638 11.832C10.367 11.944 10.086 12 9.793 12L8 12C7.859 12 7.741 11.952 7.644 11.856C7.548 11.759 7.5 11.641 7.5 11.5C7.5 11.359 7.548 11.241 7.644 11.144C7.741 11.048 7.859 11 8 11C8.276 11 8.512 10.902 8.707 10.707C8.902 10.512 9 10.276 9 10C9 9.724 8.902 9.488 8.707 9.293C8.512 9.098 8.276 9 8 9L7.75 9C7.721 9 7.697 9.01 7.677 9.03L5.03 11.677C4.936 11.771 4.827 11.846 4.705 11.902C4.58 11.959 4.452 11.963 4.323 11.914C4.194 11.866 4.101 11.778 4.044 11.653C3.986 11.524 3.98 11.396 4.028 11.269C4.076 11.142 4.164 11.049 4.293 10.991C4.304 10.986 4.314 10.979 4.323 10.97L6.97 8.323ZM2.707 14.707C2.512 14.902 2.276 15 2 15C1.724 15 1.488 14.902 1.293 14.707C1.098 14.512 1 14.276 1 14L1 11C1 10.724 1.098 10.488 1.293 10.293C1.488 10.098 1.724 10 2 10C2.276 10 2.512 10.098 2.707 10.293C2.902 10.488 3 10.724 3 11L3 14C3 14.276 2.902 14.512 2.707 14.707Z';
  var HEART = 'M9.207 13.5C9.047 13.66 8.862 13.783 8.653 13.87C8.444 13.957 8.226 14 8 14C7.774 14 7.556 13.957 7.347 13.87C7.138 13.783 6.953 13.66 6.793 13.5L2.146 8.854C1.83 8.537 1.566 8.131 1.353 7.634C1.118 7.085 1 6.541 1 6C1 5.452 1.097 4.928 1.292 4.428C1.476 3.956 1.734 3.535 2.066 3.166C2.393 2.802 2.764 2.519 3.179 2.316C3.61 2.105 4.051 2 4.5 2C4.913 2 5.331 2.065 5.755 2.194C6.147 2.313 6.522 2.48 6.882 2.696C7.23 2.905 7.538 3.143 7.807 3.412C7.875 3.48 7.939 3.549 8 3.619C8.061 3.549 8.125 3.48 8.193 3.412C8.462 3.143 8.77 2.905 9.118 2.696C9.478 2.48 9.853 2.313 10.245 2.194C10.669 2.065 11.087 2 11.5 2C11.949 2 12.39 2.105 12.821 2.316C13.236 2.519 13.607 2.802 13.934 3.166C14.266 3.535 14.524 3.956 14.708 4.428C14.903 4.928 15 5.452 15 6C15 6.541 14.882 7.085 14.647 7.634C14.434 8.131 14.17 8.537 13.854 8.854L9.207 13.5Z';
  var sdkStarted = false;
  var sdkConsentActive = false;
  var posthogClient = null;

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }

  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (_) { return false; }
  }

  function storageRemove(key) {
    try { window.localStorage.removeItem(key); } catch (_) {}
  }

  function storedChoice() {
    var choice = memoryChoice || storageGet(CONSENT_KEY);
    return choice === 'accepted' || choice === 'rejected' ? choice : 'undecided';
  }

  function privacySignal() {
    if (window.navigator && window.navigator.globalPrivacyControl === true) return 'Global Privacy Control';
    var dnt = window.navigator && (window.navigator.doNotTrack || window.doNotTrack);
    return dnt === '1' || dnt === 'yes' ? 'Do Not Track' : '';
  }

  // A browser privacy signal never blocks the question, but a yes from before the signal no longer counts.
  function effectiveChoice() {
    var choice = storedChoice();
    if (choice === 'accepted' && privacySignal() && storageGet(OVER_SIGNAL_KEY) !== '1') return 'undecided';
    return choice;
  }

  function analyticsConfig() {
    var config = window.NekkoAnalyticsConfig;
    if (!config || typeof config.projectToken !== 'string' || !config.projectToken) return null;
    if (typeof config.apiHost !== 'string' || !/^https:\/\//.test(config.apiHost)) return null;
    return config;
  }

  function cleanUrl(value) {
    if (typeof value !== 'string' || !value) return value;
    try {
      var url = new URL(value, window.location.origin);
      // /go/<code> carries a discount or referral code: it never leaves the browser.
      return url.origin + (/^\/go\//.test(url.pathname) ? '/go' : url.pathname);
    } catch (_) {
      return value.split(/[?#]/)[0];
    }
  }

  function minimizeEvent(event) {
    if (!event || effectiveChoice() !== 'accepted') return false;
    var props = event.properties || (event.properties = {});
    var urlKeys = ['$current_url', '$initial_current_url', '$session_entry_url', '$referrer', '$initial_referrer'];
    for (var i = 0; i < urlKeys.length; i += 1) {
      if (props[urlKeys[i]]) props[urlKeys[i]] = cleanUrl(props[urlKeys[i]]);
    }
    for (var key in props) {
      // $pathname, $session_entry_pathname, and $pageleave's $prev_pageview_pathname.
      if (/pathname$/.test(key) && typeof props[key] === 'string' && /^\/go\//.test(props[key])) props[key] = '/go';
      if (/^\$web_vitals_[A-Z0-9]+_event$/.test(key) && props[key]) {
        // url, navigationURL and its own $current_url.
        for (var field in props[key]) {
          if (/^https?:/.test(props[key][field])) props[key][field] = cleanUrl(props[key][field]);
        }
      }
    }
    props.$geoip_disable = true;
    props.analytics_consent = 'accepted';
    props.analytics_schema_version = 2;
    return event;
  }

  function installPostHogStub() {
    if (window.posthog && window.posthog.__SV) return;
    !function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split('.');2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement('script')).type='text/javascript',p.crossOrigin='anonymous',p.async=!0,p.src=s.api_host.replace('.i.posthog.com','-assets.i.posthog.com')+'/static/array.js',(r=t.getElementsByTagName('script')[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a='posthog',u.people=u.people||[],u.toString=function(t){var e='posthog';return'posthog'!==a&&(e+='.'+a),t||(e+=' (stub)'),e},u.people.toString=function(){return u.toString(1)+'.people (stub)'},o='init capture register register_once unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset identify alias set_config'.split(' '),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
  }

  function activatePostHog(posthog) {
    if (!posthog || effectiveChoice() !== 'accepted') {
      if (posthog && typeof posthog.opt_out_capturing === 'function') posthog.opt_out_capturing();
      sdkConsentActive = false;
      return false;
    }
    if (sdkConsentActive) return true;
    posthog.opt_in_capturing();
    posthog.register({ site: 'nekkoagent.com' });
    sdkConsentActive = true;
    posthog.capture('$pageview');
    return true;
  }

  function loadPostHog() {
    if (effectiveChoice() !== 'accepted' || window.location.hostname !== PRODUCTION_HOST) return false;
    if (sdkStarted) {
      if (posthogClient) activatePostHog(posthogClient);
      return true;
    }
    var config = analyticsConfig();
    if (!config) return false;
    sdkStarted = true;
    installPostHogStub();
    window.posthog.init(config.projectToken, {
      api_host: config.apiHost,
      defaults: '2026-08-30',
      opt_out_capturing_by_default: true,
      opt_out_capturing_persistence_type: 'localStorage',
      consent_persistence_name: 'nekko-posthog-consent',
      persistence: 'localStorage+cookie',
      person_profiles: 'never',
      capture_pageview: false,
      // Closes each visit, so bounce rate and session duration are right.
      capture_pageleave: true,
      autocapture: false,
      rageclick: false,
      capture_dead_clicks: false,
      capture_heatmaps: false,
      capture_exceptions: false,
      disable_surveys: true,
      disable_session_recording: true,
      advanced_disable_flags: true,
      mask_personal_data_properties: true,
      disable_capture_url_hashes: true,
      capture_performance: {
        network_timing: false,
        web_vitals: true,
        web_vitals_allowed_metrics: ['CLS', 'FCP', 'INP', 'LCP'],
      },
      before_send: minimizeEvent,
      loaded: function (posthog) {
        posthogClient = posthog;
        activatePostHog(posthog);
      },
    });
    return true;
  }

  function forgetPostHogStorage() {
    var config = analyticsConfig();
    var token = config && config.projectToken;
    try {
      for (var i = window.localStorage.length - 1; i >= 0; i -= 1) {
        var key = window.localStorage.key(i);
        if (key && (key.indexOf('ph_') === 0 || key.indexOf('__ph') === 0 || (token && key.indexOf(token) !== -1))) {
          window.localStorage.removeItem(key);
        }
      }
    } catch (_) {}
    try {
      document.cookie.split(';').forEach(function (part) {
        var name = part.split('=')[0].trim();
        if (!name || !(name.indexOf('ph_') === 0 || name.indexOf('__ph') === 0 || (token && name.indexOf(token) !== -1))) return;
        document.cookie = name + '=; Max-Age=0; path=/; SameSite=Lax';
        document.cookie = name + '=; Max-Age=0; path=/; domain=.nekkoagent.com; SameSite=Lax';
      });
    } catch (_) {}
  }

  function stopPostHog() {
    sdkConsentActive = false;
    var posthog = posthogClient || window.posthog;
    if (posthog) {
      try { if (typeof posthog.reset === 'function') posthog.reset(true); } catch (_) {}
      try { if (typeof posthog.opt_out_capturing === 'function') posthog.opt_out_capturing(); } catch (_) {}
    }
    forgetPostHogStorage();
  }

  function setChoice(choice) {
    if (choice !== 'accepted' && choice !== 'rejected') return;
    memoryChoice = choice;
    if (choice === 'accepted' && privacySignal()) storageSet(OVER_SIGNAL_KEY, '1');
    else storageRemove(OVER_SIGNAL_KEY);
    storageSet(CONSENT_KEY, choice);
    if (choice === 'accepted') loadPostHog();
    else stopPostHog();
    var restoreFocus = panel && panel.contains(document.activeElement);
    render(false);
    if (restoreFocus && panel.hidden) {
      if (choicesInMenu()) document.querySelector('.nav > .nav-menu')?.focus();
      else manageButton.focus();
    }
    if (choice === 'accepted') thank();
  }

  function syncStoredChoice(event) {
    if (!event || (event.key !== CONSENT_KEY && event.key !== null)) return;
    memoryChoice = event.newValue === 'accepted' || event.newValue === 'rejected' ? event.newValue : null;
    if (effectiveChoice() === 'accepted') loadPostHog();
    else stopPostHog();
    render(false);
  }

  function capture(name, properties) {
    if (effectiveChoice() !== 'accepted') return false;
    loadPostHog();
    if (!window.posthog || typeof window.posthog.capture !== 'function') return false;
    try { window.posthog.capture(name, properties || {}); return true; } catch (_) { return false; }
  }

  function sectionOf(el) {
    var section = el.closest('section[id]');
    if (section) return section.id;
    if (el.closest('.nav, .topbar')) return 'nav';
    if (el.closest('footer')) return 'footer';
    return '';
  }

  function labelOf(el) {
    var text = (el.getAttribute('aria-label') || el.textContent || '').trim();
    return text.replace(/\s+/g, ' ').slice(0, 80);
  }

  function installClickCapture() {
    document.addEventListener('click', function (event) {
      var target = event.target instanceof Element ? event.target.closest('[data-cta]') : null;
      if (!target) return;
      var href = target.getAttribute('href') || '';
      var properties = {
        cta: target.getAttribute('data-cta') || '',
        section: sectionOf(target),
        label: labelOf(target),
      };
      if (href) properties.href = cleanUrl(href);
      capture('cta_click', properties);
    }, { capture: true });
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var link = document.createElement('link');
    link.id = STYLE_ID;
    link.rel = 'stylesheet';
    link.href = '/privacy-controls.css?v=3';
    document.head.appendChild(link);
  }

  function glyph(path, className) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', className);
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    p.setAttribute('fill', 'currentColor');
    svg.appendChild(p);
    return svg;
  }

  // A quick thank-you after someone turns analytics on, gone after four seconds.
  function thank() {
    if (!root) return;
    var old = root.querySelector('.privacy-thanks');
    if (old) old.remove();
    clearTimeout(thanksTimer);
    var note = document.createElement('p');
    note.className = 'privacy-thanks';
    note.setAttribute('role', 'status');
    note.appendChild(glyph(HEART, 'privacy-thanks-heart'));
    note.appendChild(document.createTextNode(t('Thank you!')));
    root.appendChild(note);
    manageButton.hidden = true;
    thanksTimer = setTimeout(function () {
      note.classList.add('privacy-thanks-out');
      setTimeout(function () { note.remove(); render(false); }, 240);
    }, 4000);
  }

  function button(label, action, primary) {
    var el = document.createElement('button');
    el.type = 'button';
    el.className = primary ? 'privacy-choice privacy-choice-primary' : 'privacy-choice';
    el.textContent = label;
    el.addEventListener('click', action);
    return el;
  }

  function closePanel() {
    if (!panel || !manageButton) return;
    panel.hidden = true;
    manageButton.hidden = false;
    // On a phone the choices live in the menu, so focus returns to the menu button.
    if (choicesInMenu()) document.querySelector('.nav > .nav-menu')?.focus();
    else manageButton.focus();
  }

  // Phones with the site menu (below 900px) reach the choices from the menu once answered, not a floating button.
  function choicesInMenu() {
    return !!menuRow && window.matchMedia('(max-width: 900px)').matches;
  }

  function openPanel() {
    if (!panel || !manageButton) return;
    manageButton.hidden = true;
    render(true);
    panel.hidden = false;
    var first = panel.querySelector('button');
    if (first) first.focus();
  }

  var t = window.NekkoSiteLanguage?.t || function (text) { return text; };

  function render(open) {
    if (!root) return;
    var choice = effectiveChoice();
    var title = panel.querySelector('[data-privacy-title]');
    var copy = panel.querySelector('[data-privacy-copy]');
    var note = panel.querySelector('[data-privacy-note]');
    var actions = panel.querySelector('[data-privacy-actions]');
    var close = panel.querySelector('[data-privacy-close]');
    note.hidden = choice === 'undecided';
    actions.textContent = '';
    close.hidden = choice === 'undecided';

    if (choice === 'accepted') {
      title.textContent = t('Analytics is on');
      copy.textContent = t('PostHog measures visits, button clicks and Core Web Vitals with a random session identity.');
      note.textContent = t('Session recording is disabled. You can withdraw now.');
      actions.appendChild(button(t('Turn analytics off'), function () { setChoice('rejected'); }));
      actions.appendChild(button(t('Keep analytics on'), closePanel));
      manageButton.textContent = t('Privacy choices · analytics on');
    } else if (choice === 'rejected') {
      title.textContent = t('Analytics is off');
      copy.textContent = t('We’re not collecting website analytics. The site works the same either way.');
      note.textContent = choicesInMenu() ? t('You can change this anytime from the menu.') : t('You can change this anytime from Privacy choices.');
      actions.appendChild(button(t('Keep off'), closePanel));
      actions.appendChild(button(t('Yes, enable analytics'), function () { setChoice('accepted'); }, true));
      manageButton.textContent = t('Privacy choices · analytics off');
    } else {
      title.textContent = t('Help the Nekko team?') + ' ';
      title.appendChild(glyph(HAND_HEART, 'privacy-title-glyph'));
      copy.textContent = t('Analytics help us understand how people use the site.') + ' ';
      var promise = document.createElement('span');
      promise.className = 'privacy-promise';
      promise.textContent = t('We never sell or share this data.');
      copy.appendChild(promise);
      note.textContent = '';
      actions.appendChild(button(t('Keep off'), function () { setChoice('rejected'); }));
      actions.appendChild(button(t('Yes, enable analytics'), function () { setChoice('accepted'); }, true));
      manageButton.textContent = t('Privacy choices');
    }

    panel.hidden = !open && choice !== 'undecided';
    // The thank-you holds the corner for its four seconds.
    manageButton.hidden = !panel.hidden || !!root.querySelector('.privacy-thanks');
    if (menuRow) {
      menuRow.hidden = choice === 'undecided';
      menuRow.querySelector('small').textContent = choice === 'accepted' ? t('Website analytics is on') : t('Website analytics is off');
      document.documentElement.classList.toggle('privacy-in-menu', !menuRow.hidden);
    }
  }

  // The privacy row in the phone menu's settings (made by site.js's navSettings, or here when site.js is not on the page).
  function mountMenuRow() {
    var links = document.querySelector('.nav > .nav-menu') && document.querySelector('.nav .nav-links');
    if (!links) return;
    var box = links.querySelector('.nav-settings');
    if (!box) { box = document.createElement('div'); box.className = 'nav-settings'; links.appendChild(box); }
    menuRow = document.createElement('div');
    menuRow.className = 'nav-setting';
    menuRow.hidden = true;
    var label = document.createElement('span');
    label.textContent = t('Privacy choices');
    label.appendChild(document.createElement('small'));
    var change = document.createElement('button');
    change.type = 'button';
    change.className = 'nav-sticker';
    change.textContent = t('Change');
    change.setAttribute('aria-label', t('Change privacy choices'));
    change.addEventListener('click', function () {
      var nav = document.querySelector('.nav.nav-open');
      if (nav) nav.querySelector('.nav-menu')?.click();
      openPanel();
    });
    menuRow.append(label, change);
    box.appendChild(menuRow);
  }

  function mountControls() {
    ensureStyles();
    root = document.createElement('div');
    root.className = 'privacy-controls ph-no-capture';
    root.innerHTML = '<section class="privacy-panel" role="region" aria-labelledby="nekko-privacy-title">' +
      '<button class="privacy-close" type="button" data-privacy-close aria-label="Close privacy choices">Close</button>' +
      '<h2 id="nekko-privacy-title" data-privacy-title></h2>' +
      '<p data-privacy-copy></p>' +
      '<p class="privacy-note" data-privacy-note></p>' +
      '<div class="privacy-actions" data-privacy-actions></div>' +
      '<a class="privacy-policy-link" href="/privacy#website-analytics">Privacy details</a>' +
      '</section>' +
      '<button class="privacy-manage" type="button" aria-haspopup="true" hidden></button>';
    document.body.appendChild(root);
    var policy = root.querySelector('.privacy-policy-link');
    policy.textContent = t('Privacy details');
    policy.href = window.NekkoSiteLanguage?.path('/privacy#website-analytics') || '/privacy#website-analytics';
    var close = root.querySelector('[data-privacy-close]');
    close.textContent = t('Close');
    close.setAttribute('aria-label', t('Close privacy choices'));
    panel = root.querySelector('.privacy-panel');
    mountMenuRow();
    manageButton = root.querySelector('.privacy-manage');
    panel.querySelector('[data-privacy-close]').addEventListener('click', closePanel);
    manageButton.addEventListener('click', openPanel);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && panel && !panel.hidden && effectiveChoice() !== 'undecided') closePanel();
    });
    render(false);
  }

  window.NekkoAnalytics = {
    accept: function () { setChoice('accepted'); },
    reject: function () { setChoice('rejected'); },
    capture: capture,
    choice: effectiveChoice,
    open: openPanel,
  };

  window.addEventListener('storage', syncStoredChoice);
  installClickCapture();
  mountControls();
  if (effectiveChoice() === 'accepted') loadPostHog();
  else if (privacySignal()) forgetPostHogStorage();
})();
