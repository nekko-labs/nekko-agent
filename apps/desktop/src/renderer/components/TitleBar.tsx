import { hasAppChrome, isMacChrome } from '../chrome.js';
import { UpdateControl } from './UpdateBanner.js';
import { DeveloperServerControls } from './DeveloperServerControls.js';
import { DevStatePill } from './developer/DevStatePill.js';
import { BrandMark } from './BrandMark.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { ResourceHud } from './ResourceMonitor.js';
import { useStore } from '../store.js';
import { useT } from '../i18n.js';

/**
 * The window's title bar, drawn by the app.
 *
 * One strip in the app's own background colour: the brand mark at the leading
 * edge, then the current view's heading, the version and the resource chip, empty space the rest
 * of the way, and the OS buttons landing in that space rather than in a frame
 * of their own. Dragging it moves the window and double-clicking it maximises,
 * both handled by Chromium through the `app-region` rules in `styles.css`.
 *
 * The mark stands alone here, carrying the name as its accessible label; the rail keeps
 * mark and wordmark for the web and phone builds, which have no strip.
 *
 * Renders nothing outside the desktop shell.
 */
export function TitleBar() {
  const view = useStore((s) => s.view);
  // A plugin's page (#4336) is headed with its own name.
  const page = useStore((s) => (s.pluginPage ? s.pluginSurfaces.find((p) => p.id === s.pluginPage) : undefined));
  const t = useT();
  if (!hasAppChrome) return null;
  return (
    <div className={`titlebar ${isMacChrome ? 'titlebar-mac' : ''}`}>
      <span className="titlebar-mark"><BrandMark size={28} title="Nekko Agent" /></span>
      <h1 className="titlebar-heading">{page ? page.label : t(`nav.${view === 'modelserver' ? 'models' : view}`)}</h1>

      <UpdateControl />
      {/* The resource chip follows the version; the Agent board's Monitors dock already shows the same. */}
      {view !== 'command' && <ErrorBoundary label="Resource monitor"><ResourceHud placement="titlebar" /></ErrorBoundary>}
      {/* Layout controls follow the heading and version in the same row. */}
      <div id="command-titlebar-slot" className="ml-4 flex min-w-0 flex-1 items-center gap-3" />
      {/* Empty, and taking no room, unless one of these is on. Effort sits first when the
          person moved it here from the message box (#4336): the active chat draws it in. */}
      <div className="titlebar-trailing no-drag">
        <div id="titlebar-effort-slot" className="flex items-center empty:hidden" />
        <DeveloperServerControls />
        <DevStatePill />
      </div>
    </div>
  );
}
