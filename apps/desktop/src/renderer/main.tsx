import './quietReactDev.js';
import React from 'react';
import { startTelemetry } from './telemetry.js';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ensureNekko } from './web-client.js';
import { CloudLogin, cloudAuthRequired } from './components/CloudLogin.js';
import { UpdateProvider } from './components/UpdateBanner.js';
import { TitleTips } from './components/TitleTips.js';
// The website's two fonts, bundled so the app never fetches them (--font-sans, --font-mono).
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { useStore } from './store.js';
import { loadTexts } from './texts.js';
import { syncDocumentLanguage } from './i18n.js';
import { setShellLanguage } from '../shellTexts.js';
import { packOf } from '../languages.js';
import { restoreLanguagePacks } from './languagePacks.js';
import { fadeInReloadCover, pageWasReloaded, playReloadCover, playSplash } from './splash.js';
import { framePainted } from './framePainted.js';
import { windowChrome } from './chrome.js';
import { isScreenWindow } from './displays.js';
import { presenterRequest, startPresenterMode } from './presenter.js';

// Presenter mode masks personal details outside Settings for recordings.
const presenter = presenterRequest();
if (presenter) startPresenterMode(presenter);

// Resolve the system preference before mounting even the loading or login UI.
useStore.getState().applyTheme();
// A plugin's language from the last run, so the first page is already in it.
restoreLanguagePacks();
syncDocumentLanguage((lang) => {
  void loadTexts(lang);
  // Notifications the page posts itself, and in the desktop app the tray and menus.
  const pack = packOf(lang)?.texts;
  void setShellLanguage(lang, pack);
  window.nekkoChrome?.reportLanguage?.(lang, pack);
});

// A launch plays the startup splash over the app: the logo builds up and zooms
// through the cat once the app frame has painted (splash.ts). A reload gets a
// quiet cover in the app's own background, which lifts as soon as the frame has
// painted. What is still loading behind either shows as skeletons in its place.
if (!isScreenWindow) {
  if (pageWasReloaded()) playReloadCover(framePainted);
  else playSplash(framePainted);
  windowChrome?.onPageReloading(fadeInReloadCover);
}

function registerServiceWorker() {
  // Web/PWA editions only (not Electron's file://).
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

function startApp(root: ReturnType<typeof createRoot>) {
  // In Electron the preload bridge already defined window.nekko; in the
  // web/Docker/Cloud editions this installs the HTTP/WS client (Cloud sends the
  // signed-in account's Bearer token). Either way the UI below is identical.
  ensureNekko();
  registerServiceWorker();
  startTelemetry();
  root.render(
    <React.StrictMode>
      <UpdateProvider>
        <App />
        <TitleTips />
      </UpdateProvider>
    </React.StrictMode>,
  );
}

async function boot() {
  const root = createRoot(document.getElementById('root')!);
  // Only the hosted (Nekko Cloud) edition gates on sign-in; everything else
  // mounts straight away.
  if (await cloudAuthRequired()) {
    root.render(<CloudLogin onAuthed={() => startApp(root)} />);
  } else {
    startApp(root);
  }
}

void boot();
