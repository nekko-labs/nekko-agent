import React from 'react';
import { ChevronDownIcon, ChevronUpIcon, MinimizeIcon } from '../icons.js';
import { hideComposerPanel, showComposerPanel, toggleComposerMaximised } from '../composerPanel.js';

/*
 * The header of the message box drawn as a panel (#4958): what it is, how many
 * messages wait, and its three controls. It takes only plain values, so typing
 * (which changes none of them) never re-renders it.
 */

const SHORTCUT = '⌃`';

export const ComposerPanelHead = React.memo(function ComposerPanelHead({ queued, hidden, maximised }: { queued: number; hidden: boolean; maximised: boolean }) {
  return (
    <div className="composer-panel-head" data-composer-panel-head>
      <span className="composer-panel-tab is-on">Message</span>
      {queued > 0 && <span className="composer-panel-tab" data-composer-panel-queue>Queue {queued}</span>}
      <span className="flex-1" />
      <button
        type="button"
        className="composer-panel-icon"
        onClick={hidden ? showComposerPanel : hideComposerPanel}
        title={hidden ? `Show the message box (${SHORTCUT})` : `Hide the message box (${SHORTCUT})`}
        aria-label={hidden ? 'Show the message box' : 'Hide the message box'}
        aria-expanded={!hidden}
        data-composer-panel-hide
      >
        <span className="composer-panel-key" aria-hidden>{SHORTCUT}</span>
        {hidden ? <ChevronUpIcon className="h-3.5 w-3.5" /> : <MinimizeIcon className="h-3.5 w-3.5" />}
      </button>
      {!hidden && (
        <button
          type="button"
          className="composer-panel-icon"
          onClick={toggleComposerMaximised}
          title={maximised ? 'Back to the chat' : 'Fill the chat with the message box'}
          aria-label={maximised ? 'Restore the message box' : 'Maximise the message box'}
          aria-pressed={maximised}
          data-composer-panel-max
        >
          {maximised ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronUpIcon className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  );
});
