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
import { syncDocumentLanguage } from './i18n.js';
import { fadeInReloadCover, playReloadCover } from './splash.js';
import { framePainted } from './framePainted.js';
import { windowChrome } from './chrome.js';
import { isScreenWindow } from './displays.js';
import { presenterRequest, startPresenterMode } from './presenter.js';

// Presenter mode masks personal details outside Settings for recordings.
const presenter = presenterRequest();
if (presenter) startPresenterMode(presenter);

// Resolve the system preference before mounting even the loading or login UI.
useStore.getState().applyTheme();
syncDocumentLanguage();

// A quiet cover in the app's own background hides the moment before React's
// first render and lifts as soon as the app frame has painted. What is still
// loading behind it (settings, the chat list, transcripts) shows as skeletons
// in its own place, so the window is usable at once rather than held blank.
// A launch and a reload get the same cover: the zooming splash left a
// theme-coloured frame over the app on launch.
if (!isScreenWindow) {
  playReloadCover(framePainted);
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
