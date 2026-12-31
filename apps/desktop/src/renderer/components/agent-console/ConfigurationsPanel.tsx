import React from 'react';
import type { ChatType, Session } from '@nekko-agent/shared';
import { DEFAULT_IMAGE_CHAT_PARAMS, clipSeconds } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { SlidersIcon } from '../../icons.js';
import { ImageModeControls, ShapeGlyph, imageSizeLabel, usePictureModelName, type StagePhotos } from './ImageModeControls.js';
import { VOICE_TASKS, VoiceConfigurations, configuredVoice, useVoiceList, voiceName, voiceParamsOf } from './VoiceConfigurations.js';
import { useMatchedConfiguration } from './SavedConfigurations.js';
import { convertTargetName, useConvertVoices } from './VoiceConvert.js';

/** Under this window height the panel starts folded (it would crowd the transcript out). */
export const CONFIGURATIONS_MIN_WINDOW_HEIGHT = 520;

/** The modes whose Configurations unfold inside the message box. Chat keeps its popover. */
export const panelModeOf = (chatType: ChatType | undefined): 'voice' | 'photo' | 'video' | null =>
  chatType === 'voice' ? 'voice' : chatType === 'image' ? 'photo' : chatType === 'video' ? 'video' : null;

/**
 * Whether the panel is unfolded: how the chat was left (`configurationsOpen`),
 * else open, unless the window is short.
 */
export function configurationsOpenOf(session: Pick<Session, 'configurationsOpen'> | null | undefined, windowHeight: number): boolean {
  return session?.configurationsOpen ?? windowHeight >= CONFIGURATIONS_MIN_WINDOW_HEIGHT;
}

/** Open state and its setter, kept on the chat. */
export function useConfigurationsOpen(session: Session | null, onChange: (s: Session) => void): [boolean, (open: boolean) => void] {
  const pushToast = useStore((s) => s.pushToast);
  const open = configurationsOpenOf(session, typeof window === 'undefined' ? 1000 : window.innerHeight);
  const set = (next: boolean) => {
    if (!session) return;
    window.nekko.setSessionOptions(session.id, { configurationsOpen: next }).then((s) => {
      if (!s) throw new Error('This chat could not be saved.');
      onChange(s);
    }).catch((e: Error) => pushToast('error', e.message));
  };
  return [open, set];
}

/** What the folded chip says: voice and task (Voice), or model and shape (Photo), model and length (Video). */
function useSummary(session: Session): string {
  const mode = panelModeOf(session.chatType);
  const voiceList = useVoiceList(mode === 'voice');
  const converting = mode === 'voice' && voiceParamsOf(session).task === 'convert';
  const made = useConvertVoices(converting);
  const params = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...session.imageParams };
  const model = usePictureModelName(mode === 'photo' || mode === 'video' ? params.modelId : undefined);
  if (mode === 'voice') {
    const v = voiceParamsOf(session);
    const task = VOICE_TASKS.find((t) => t.value === v.task)?.label ?? 'Narrate';
    if (v.task === 'convert') return `${convertTargetName(v.voiceId, (voiceList?.voices ?? []).filter((x) => x.engine === 'kokoro'), made?.voices ?? []) ?? 'Choose a voice'} · ${task}`;
    if (v.task !== 'narrate' && v.task !== 'voiceover') return task;
    const voice = configuredVoice(v, voiceList?.voices ?? [], !!voiceList?.kokoro);
    return `${voiceName(voiceList?.voices ?? null, voice)} · ${task}`;
  }
  if (mode === 'video') return `${model ?? 'Choose a model'} · ${clipSeconds(params.videoFrames)} s`;
  const size = `${params.width}x${params.height}`;
  const ratio = imageSizeLabel(size).split(' · ')[0];
  return `${model ?? 'Choose a model'} · ${ratio}`;
}

/** The Configurations chip in the row under the bar: it folds and unfolds the panel. */
export function ConfigurationsChip({ session, open, onToggle, busy }: { session: Session; open: boolean; onToggle: () => void; busy?: boolean }) {
  const detail = useSummary(session);
  const kind = panelModeOf(session.chatType) ?? 'voice';
  // A chat whose settings equal a saved configuration is named by it.
  const saved = useMatchedConfiguration(session, panelModeOf(session.chatType));
  const summary = saved ? saved.name : detail;
  const picture = kind !== 'voice';
  const params = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...session.imageParams };
  return (
    <button
      type="button"
      className="ctl-menu lifted-chip max-w-full"
      aria-label={`Configurations: ${summary}`}
      title={`Configurations: ${summary}`}
      aria-expanded={open}
      aria-controls={`configurations-${session.id}`}
      disabled={busy}
      data-configurations-trigger={kind}
      data-configurations-open={open || undefined}
      onClick={onToggle}
    >
      {picture && !open ? <ShapeGlyph size={`${params.width}x${params.height}`} /> : <SlidersIcon className="h-3.5 w-3.5 shrink-0 text-ink-faint" />}
      {/* The open stage says it all itself. */}
      <span className="min-w-0 truncate">{picture && open ? 'Configurations' : summary}</span>
      <span className="ctl-caret shrink-0" style={{ transform: open ? 'rotate(180deg)' : undefined }}>▾</span>
    </button>
  );
}

/** The panel for the chat's mode (Voice, Photo or Video), or nothing for Chat. */
export function ConfigurationsPanel({ session, onChange, busy, stage, onFold }: { session: Session; onChange: (s: Session) => void; busy: boolean; stage: StagePhotos; onFold: () => void }) {
  const mode = panelModeOf(session.chatType);
  if (!mode) return null;
  return (
    <div id={`configurations-${session.id}`}>
      {mode === 'voice'
        ? <VoiceConfigurations session={session} onChange={onChange} busy={busy} onFold={onFold} />
        : <ImageModeControls session={session} onChange={onChange} busy={busy} kind={mode} stage={stage} onFold={onFold} />}
    </div>
  );
}
