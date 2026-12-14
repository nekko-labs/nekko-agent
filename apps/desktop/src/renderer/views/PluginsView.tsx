import React from 'react';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import { PluginsSettings } from '../components/PluginsSettings.js';
import { hasAppChrome } from '../chrome.js';

/**
 * The Plugins page (#4666): the plugin manager from Settings › Plugins as its
 * own destination under Extras, next to Skills and Connectors.
 */
export function PluginsView() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="@container mx-auto max-w-5xl px-4 pt-3 pb-8">
        {!hasAppChrome && <h1 className="view-title">Plugins</h1>}
        <p className="mt-1 text-xs text-ink-soft">
          Themes, panels, skills and tools that change what Nekko Agent can do. Settings › Plugins shows the same list.
        </p>
        <div className="mt-5">
          <ErrorBoundary label="Plugins"><PluginsSettings /></ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
