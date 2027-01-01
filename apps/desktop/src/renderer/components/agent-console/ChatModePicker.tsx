import React, { useEffect, useRef, useState } from 'react';
import { defaultStartPatch, type ChatType, type Session } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { ChatIcon, PhotoIcon, VideoIcon, WaveformIcon } from '../../icons.js';
import { CONFIGURATIONS_MIN_WINDOW_HEIGHT, panelModeOf } from './ConfigurationsPanel.js';
import { readPictureModels, stageOwner, stageWrite } from './photoStage.js';
import './photoStage.css';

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
  if (type === 'image') {
    return stageWrite(sessionId, async () => {
      const owner = await stageOwner(sessionId);
      // The viewer's library cannot tell us which models the owner has installed.
      if (owner) return window.nekko.setSessionOptions(sessionId, {
        chatType: type, configurationsOpen: window.innerHeight >= CONFIGURATIONS_MIN_WINDOW_HEIGHT,
      });
      const saved = await window.nekko.getSession(sessionId, { pictures: 'refs' });
      if (!saved) throw new Error('This chat could not be saved.');
      const start = defaultStartPatch(useStore.getState().settings, type, saved);
      const params = saved.imageParams ?? start.imageParams;
      const { models, statuses } = await readPictureModels();
      const stills = models.filter(({ id }) => {
        const can = statuses[id]?.capabilities;
        return can && (!can.includes('video') || can.includes('create') || can.includes('edit'));
      });
      const choice = stills.find(m => m.id === params?.modelId) ?? stills.find(m => statuses[m.id]?.ready) ?? stills[0];
      const configurationsOpen = !choice || window.innerHeight >= CONFIGURATIONS_MIN_WINDOW_HEIGHT;
      if (params && (!choice || choice.id !== params.modelId)) {
        const defaults = choice && statuses[choice.id]?.defaults;
        const sampling = defaults ? { steps: defaults.steps, cfgScale: defaults.cfgScale } : {};
        if (saved.imageParams && await window.nekko.photoFields?.()) {
          return window.nekko.setSessionOptions(sessionId, {
            chatType: type, configurationsOpen, imageFields: { modelId: choice?.id ?? null, ...sampling },
          });
        }
        const current = saved.imageParams ? await window.nekko.getSession(sessionId, { pictures: 'refs' }) : saved;
        if (!current) throw new Error('This chat could not be saved.');
        start.imageParams = { ...current.imageParams ?? params, modelId: choice?.id, ...sampling };
      }
      return window.nekko.setSessionOptions(sessionId, { chatType: type, ...start, configurationsOpen });
    });
  }
  const start = defaultStartPatch(useStore.getState().settings, type, session ?? {});
  return stageWrite(sessionId, () => window.nekko.setSessionOptions(sessionId, {
    chatType: type, ...start, ...(panelModeOf(type) ? { configurationsOpen: window.innerHeight >= CONFIGURATIONS_MIN_WINDOW_HEIGHT } : {}),
  }));
}

/**
 * The mode chip. Pressed, it opens in place into the modes themselves; picking
 * one slides the mark there and folds back to a chip. A menu to assistive
 * technology: arrows move, Enter picks, Escape or leaving closes.
 */
export function ChatModePicker({ session, onChange, disabled }: { session: Session; onChange: (s: Session) => void; disabled?: boolean }) {
  const voice = useStore((s) => !!s.settings?.experimental?.voice);
  const pushToast = useStore((s) => s.pushToast);
  const current = chatModeOf(session);
  const modes = chatModesFor(voice, current.type);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ChatType | null>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const shown = picked ?? current.type;
  const close = (focus: boolean) => { refocus.current = focus; setOpen(false); setPicked(null); };
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    else if (refocus.current) { refocus.current = false; chip.current?.focus(); }
  }, [open]);
  // The mark lands before the switch folds.
  useEffect(() => {
    if (!picked) return;
    const t = setTimeout(() => close(menu.current?.contains(document.activeElement) ?? false), 200);
    return () => clearTimeout(t);
  }, [picked]);
  useEffect(() => { if (disabled) close(false); }, [disabled]);

  const choose = (type: ChatType) => {
    setPicked(type);
    choosePanelMode(session.id, type, session).then((s) => {
      if (!s) throw new Error('This chat could not change mode.');
      onChange(s);
    }).catch((e: Error) => pushToast('error', e.message));
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    rows[(rows.indexOf(document.activeElement as HTMLElement) + step + rows.length) % rows.length]?.focus();
  };

  if (!open) {
    return (
      <button ref={chip} type="button" className="ctl-menu lifted-chip" aria-haspopup="menu" aria-expanded={false} aria-label={`Mode: ${current.label}`} title={`Mode: ${current.label}`}
        disabled={disabled} data-chat-mode-trigger={current.type} onClick={() => setOpen(true)}>
        <current.Icon className="h-3.5 w-3.5 shrink-0 text-accent" /><span className="whitespace-nowrap">{current.label}</span><span className="ctl-caret shrink-0">▾</span>
      </button>
    );
  }
  return (
    <div ref={menu} role="menu" aria-label="Mode" aria-orientation="horizontal" className="mode-switch shrink-0" data-chat-mode-switch onKeyDown={onKeyDown}
      onBlur={(e) => { if (!picked && !e.currentTarget.contains(e.relatedTarget)) close(false); }}>
      <span className="mode-switch-pill" aria-hidden="true" style={{ width: `${100 / modes.length}%`, transform: `translateX(${modes.findIndex((m) => m.type === shown) * 100}%)` }} />
      {modes.map((m) => (
        <button key={m.type} type="button" role="menuitemradio" aria-checked={m.type === shown} aria-label={m.label} title={m.detail} tabIndex={m.type === shown ? 0 : -1}
          className="mode-switch-option" data-chat-mode-option={m.type} onClick={() => choose(m.type)}>
          <m.Icon className="h-3.5 w-3.5 shrink-0" /><span>{m.label}</span>
        </button>
      ))}
    </div>
  );
}
