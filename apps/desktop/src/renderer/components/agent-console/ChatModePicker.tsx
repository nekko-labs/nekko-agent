import React from 'react';
import { defaultStartPatch, type ChatType, type Session } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { ChatIcon, CheckIcon, PhotoIcon, VideoIcon, WaveformIcon } from '../../icons.js';
import { PhotoMenu } from './ImageModeControls.js';
import { CONFIGURATIONS_MIN_WINDOW_HEIGHT, panelModeOf } from './ConfigurationsPanel.js';

/**
 * The chat's mode: what the next reply is made of. It leads the composer's
 * bar, where the model used to be (spec/chat/chat-modes-and-configurations.md).
 * Stored as the chat's `chatType`; an absent value is Chat.
 */
export interface ChatModeOption {
  type: ChatType;
  label: string;
  detail: string;
  Icon: (p: { className?: string }) => React.ReactElement;
}

export const CHAT_MODES: readonly ChatModeOption[] = [
  { type: 'multimodal', label: 'Chat', detail: 'An agent that talks, reads and uses tools', Icon: ChatIcon },
  { type: 'image', label: 'Photo', detail: 'Make or edit a picture', Icon: PhotoIcon },
  { type: 'video', label: 'Video', detail: 'A workspace for clips', Icon: VideoIcon },
  { type: 'voice', label: 'Voice', detail: 'Narrate, voice over, edit or convert audio', Icon: WaveformIcon },
];

/** The modes this person can pick: Voice waits behind Settings > Developer > Experimental. */
export function chatModesFor(voice: boolean, current?: ChatType): ChatModeOption[] {
  return CHAT_MODES.filter((m) => m.type !== 'voice' || voice || current === 'voice');
}

export function chatModeOf(session: Pick<Session, 'chatType'> | null | undefined): ChatModeOption {
  return CHAT_MODES.find((m) => m.type === (session?.chatType ?? 'multimodal')) ?? CHAT_MODES[0];
}

/** Switch a chat's mode. Voice, Photo and Video open their Configurations panel (unless the window is short). */
export function choosePanelMode(sessionId: string, type: ChatType, session?: Session): Promise<Session | null> {
  // A chat with no settings of its own for the mode starts with the mode's starred configuration.
  const start = defaultStartPatch(useStore.getState().settings, type, session ?? {});
  return window.nekko.setSessionOptions(sessionId, { chatType: type, ...start, ...(panelModeOf(type) ? { configurationsOpen: window.innerHeight >= CONFIGURATIONS_MIN_WINDOW_HEIGHT } : {}) });
}

export function ChatModePicker({ session, onChange, disabled }: { session: Session; onChange: (s: Session) => void; disabled?: boolean }) {
  const voice = useStore((s) => !!s.settings?.experimental?.voice);
  const pushToast = useStore((s) => s.pushToast);
  const current = chatModeOf(session);
  const choose = (type: ChatType) => {
    if (type === current.type) return;
    choosePanelMode(session.id, type, session).then((s) => {
      if (!s) throw new Error('This chat could not change mode.');
      onChange(s);
    }).catch((e: Error) => pushToast('error', e.message));
  };
  return (
    <PhotoMenu
      label={`Mode: ${current.label}`}
      role="menu"
      width={300}
      disabled={disabled}
      className="ctl-menu lifted-chip"
      triggerProps={{ 'data-chat-mode-trigger': current.type }}
      trigger={<><current.Icon className="h-3.5 w-3.5 shrink-0 text-accent" /><span className="whitespace-nowrap">{current.label}</span><span className="ctl-caret shrink-0">▾</span></>}
    >
      {(close) => <>
        {chatModesFor(voice, current.type).map((m) => {
          const on = m.type === current.type;
          return (
            <button key={m.type} type="button" role="menuitemradio" aria-checked={on} className="photo-menu-row quiet-row" data-chat-mode-option={m.type}
              onClick={() => { close(); choose(m.type); }}>
              <m.Icon className={`h-4 w-4 shrink-0 ${on ? 'text-accent' : 'text-ink-soft'}`} />
              <span className="flex min-w-0 flex-col items-start">
                <span className={`text-xs font-medium ${on ? 'text-accent' : ''}`}>{m.label}</span>
                <span className="text-2xs text-ink-faint">{m.detail}</span>
              </span>
              {on && <CheckIcon className="ml-auto h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
            </button>
          );
        })}
      </>}
    </PhotoMenu>
  );
}
