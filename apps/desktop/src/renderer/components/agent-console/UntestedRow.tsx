import { useContext } from 'react';
import type { TurnStats } from '@nekko-agent/shared';
import { PhoneIcon } from '../../icons.js';
import { ReplyChoicesChat, ReplyChoicesMessage } from '../ReplyChoices.js';

const DEVICE = { ios: 'an iOS simulator', android: 'an Android emulator' } as const;

/**
 * Under a finished reply that changed a phone screen and used no simulator
 * afterwards (`turnStats.untested`). The host notices it, not the model. Test
 * it asks the agent to, and is there only while this is the chat's last word.
 */
export function UntestedRow({ untested }: { untested?: TurnStats['untested'] }) {
  const chat = useContext(ReplyChoicesChat);
  const messageId = useContext(ReplyChoicesMessage);
  if (!untested) return null;
  const last = !!messageId && chat?.messages[chat.messages.length - 1]?.id === messageId;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-soft" role="note" data-reply-untested={untested}>
      <span className="flex items-center gap-1.5"><PhoneIcon className="h-3.5 w-3.5 shrink-0 text-warning" />Screen changed, not tested on a device</span>
      {last && chat?.send && (
        <button type="button" className="btn btn-ghost px-2 text-xs" title={`Ask the agent to test it in ${DEVICE[untested]}`}
          onClick={() => chat.send!(`Test the screen you just changed in ${DEVICE[untested]}: the main path, dark mode and the largest text size. Look at each screenshot, then tell me what passed, what failed and what you could not check.`)}>Test it</button>
      )}
    </div>
  );
}
