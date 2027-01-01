/** Chat / agent conversation types. */

import type { EffortLevel } from './settings.js';
import type { AutoQuality } from './model-select.js';
import type { FusionStrategy } from './fusion.js';

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * Set when an agent app ran the call (`claude-code`, or the catalog id of an
   * ACP app such as `opencode`): shown, never run by Nekko.
   */
  executedBy?: string;
}

export interface ToolResult {
  toolCallId: string;
  /** Text or JSON-serializable output shown back to the model. */
  output: string;
  /**
   * Approved screenshot PNG data URLs delivered to the selected model. In a
   * live `tool_result` event, pictures of 4 KB or more are `nekko-blob:<name>`
   * references instead (the frame stays small); the saved chat (`session:get`)
   * has them as data URLs.
   */
  images?: string[];
  isError?: boolean;
  /** `output` was cut to load a chat of another computer; `outputChars` is its whole length. Never stored. */
  truncated?: boolean;
  outputChars?: number;
  /** Claude Code denied the call itself (a Claude Agent chat), with its reason. */
  denied?: boolean;
  deniedReason?: string;
  /**
   * The call reached another profile's folder and was refused (the deny set,
   * spec/platform/profiles.md "When a model reaches across"). For the app's
   * row only: `output`, which the model reads, never names the profile.
   */
  otherProfile?: { profileId: string; root: string };
  /** `propose_automation`: the draft the chat shows as a card. For the app only: the model reads `output`. */
  automation?: import('./workflows.js').AutomationProposal;
}

/**
 * A durable `agent_watch` as the transcript shows it: what it watches, when it
 * wakes and how that went. The continuation prompt is deliberately absent; the
 * transcript already has it in the tool call that armed the watch.
 */
export interface AgentWatchView {
  id: string;
  /**
   * `clip`: a clip an agent started (`generate_video`); it wakes the chat when the clip ends.
   * `background`: a background task of the chat's Claude Code that watches something. It has no
   * deadline (0), only a name and a start, and lives as long as Claude Code does.
   */
  kind: 'timer' | 'pr' | 'clip' | 'background';
  /** Background watcher: what Claude Code calls it; empty when it gave no description. */
  name?: string;
  /** Background watcher: when it was started, ms since the epoch. */
  startedAt?: number;
  url?: string;
  status: 'active' | 'done' | 'cancelled' | 'error';
  /** Timer: when it wakes. PR: the latest it waits before waking anyway. */
  deadlineAt: number;
  nextPollAt: number;
  /** A wake-up is due but the chat has not been continued yet (busy or failing). */
  pending: boolean;
  failures: number;
  lastError?: string;
  /** Armed by Nekko itself on a PR the chat opened (Settings > Pull requests), not by the agent. */
  auto?: boolean;
  /** PR watch: the checks as last polled. Progress the host records without waking the chat. */
  checks?: 'passing' | 'failing' | 'pending' | 'none';
  /** PR watch: the PR's state as last polled (`open`, `merged`, `closed`). */
  prState?: string;
  /** Clip watch: how far the clip got (`waiting`, `loading`, `generating`, `step:3/20`). */
  clipStage?: string;
}

/** The daemon's admitted strategy, not a claim that any tool or worker ran. */
export interface TurnStrategy {
  tools: 'code' | 'list' | 'none' | 'claude-code' | 'acp-agent';
  /**
   * Code mode the chat did not choose: on by default (`default`). Turns from
   * before code mode was on for every model say `local-model` (#4764).
   */
  toolsDefault?: 'default' | 'local-model';
  orchestration: 'direct' | 'coordinator' | 'worker' | 'external';
  reason?: 'not-needed' | 'requested' | 'separable' | 'unavailable' | 'off';
  modelId?: string;
  subagentModelId?: string;
  subagentsDeferred?: boolean;
  providerId?: string;
  /** The effort the turn was admitted with, when one was set. */
  effort?: EffortLevel;
  /** Tools offered to the model (code mode's `search_tools`/`run_code` count as theirs). */
  toolCount?: number;
  /** Tools code mode put behind `run_code` instead of offering them. */
  codeTools?: number;
  /** Where the turn's tools ran. Absent on an external harness. */
  execution?: ExecutionMode;
  /** How Auto or Fusion picked the model, when one of them did. */
  route?: TurnRoute;
}

/** Auto's pick for one turn, as the sender resolved it (`SendOptions.route`). */
export interface TurnRoute {
  quality: AutoQuality;
  /** Set when Fusion could switch providers for this turn. */
  fusion?: FusionStrategy;
  /** The prompt read as complex work. */
  complex: boolean;
  /** The pick moved the turn off the chat's own provider. */
  switched?: boolean;
  /** Auto's one-sentence reason, for the tooltip. */
  reason?: string;
}

/** One attached document's text, as an import found it. */
export interface ChatAttachment {
  name: string;
  text: string;
}

/** A recording held in a message, as a data URL. */
export interface MessageAudio {
  src: string;
  mime: string;
  name: string;
}

/** One reading of a part, kept so a part can be switched between versions (voice_redo.rs). */
export interface PartVersion {
  /** 1, 2, ... in the order made; never reused, so it can stay after older ones are dropped for size. */
  n: number;
  text: string;
  voiceId?: string | null;
  speed: number;
  engine: 'system' | 'kokoro';
  /** The part's own recording, a data URL. */
  src: string;
  mime: string;
  at: number;
}

/** A part of a narration: its words, where it starts in the recording (seconds), and its kept versions. */
export interface SpokenPart {
  title: string | null;
  text: string;
  start?: number;
  /** The version the joined recording uses. */
  version?: number;
  /** Absent on a reply made before parts kept their own recordings: such a part cannot be redone. */
  versions?: PartVersion[];
}

/** How a narration was read (voice_turns.rs `narration_reply`). */
export interface SpokenMeta {
  task: VoiceTask;
  /** `system`: the computer's own voices; `kokoro`: the Kokoro voice pack; `openvoice`: a conversion. */
  engine: 'system' | 'kokoro' | 'openvoice';
  voiceId?: string | null;
  speed: number;
  /** The file written; `askedFormat` differs when the voice cannot write the one asked for. */
  format: 'mp3' | 'wav' | 'm4a' | 'mp4' | 'm4v' | 'mov' | 'mkv';
  askedFormat: 'mp3' | 'wav' | 'm4a';
  /** Each part's words, and where it starts in the recording (seconds) when known. */
  parts: SpokenPart[];
  ms: number;
  /** A Convert reply: what was converted and to whom (voice_convert.rs `convert_reply`). */
  convert?: {
    source: string;
    /** The voice it became, as named to the person (`Emma (Kokoro)` or a voice they made). */
    voice: string;
    kind: 'audio' | 'video';
    /** Where the result was saved, beside the source, when it is not inside the chat (every video, and very long recordings). */
    path?: string | null;
    seconds?: number | null;
    chunks?: number;
    device?: string;
  };
}

/** `chat:convert`: change the voice in a recording or video; the voice to convert to is `params.voiceId`. */
export interface ConvertTurnOptions {
  sessionId: string;
  /** The attached recording or video on this computer. */
  path: string;
  params: Partial<VoiceChatParams>;
}

/** What a person confirms before a voice is made: the words are the daemon's, shown as they will be stored. */
export interface VoiceConsentStatement {
  basis: 'own' | 'permission';
  statement: string;
}

/** A voice a person made to convert to (`voice:convertVoices`). Its clip and embedding stay on the computer. */
export interface MadeVoice {
  id: string;
  name: string;
  createdAt: number;
  engine: 'mine';
  speechSeconds?: number;
  consent: { basis: 'own' | 'permission'; speaker: string | null; at: number; statement: string };
}

export interface ConvertVoices {
  voices: MadeVoice[];
  consent: VoiceConsentStatement[];
  /** The OpenVoice download is installed. */
  openvoice: boolean;
  /** There is an ffmpeg to read recordings with. */
  ffmpeg: boolean;
}

/** `voice:voiceMake`: a clip chosen on this computer, or recorded in the app. */
export interface MakeVoiceOptions {
  name: string;
  clip: { path: string } | { base64: string; name?: string };
  /** What was confirmed; `speaker` is required for `permission`. */
  consent: { basis: 'own' | 'permission'; speaker?: string };
}

/** One stretch of a transcript (voice_transcribe.rs): times in seconds, the speaker when they were named. */
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
  /** Each word with its time. `filler` marks an "um" or "uh" (Whisper leaves them out of `text`); `approx` a time spread between neighbours rather than heard. */
  words?: TranscriptWord[];
}

/** One word of a transcript segment, in seconds on the recording's clock. */
export interface TranscriptWord {
  start: number;
  end: number;
  text: string;
  filler?: boolean;
  approx?: boolean;
}

/** A transcript on an assistant message: what Transcribe read, by segment and by paragraph, with its downloads. */
export interface TranscriptMeta {
  task: 'transcribe';
  engine: string;
  /** The recording or video's file name. */
  source: string;
  /** The language asked for; null when it was detected. */
  language: string | null;
  /** Seconds. */
  duration: number;
  /** How many speakers were told apart; 0 when they were not named. */
  speakers: number;
  timestamps: boolean;
  /** Whether word times were heard in the sound (English) or all spread within their stretch. */
  wordTiming?: 'heard' | 'estimated';
  /** As recognized (speaker changes split a stretch), for Voice over and Edit. */
  segments: TranscriptSegment[];
  /** Segments joined into readable paragraphs. */
  paragraphs: TranscriptSegment[];
  /** Downloads as data URLs. */
  files: { format: 'txt' | 'srt'; name: string; mime: string; src: string }[];
  ms: number;
}

/** `chat:transcribe`: turn a recording or video into a transcript in a voice chat. */
export interface TranscribeTurnOptions {
  sessionId: string;
  /** Absolute path of the recording or video on this computer. */
  path: string;
  params: Partial<VoiceChatParams>;
}

/** How an edit changed a recording (voice_edit.rs `edited_reply`). */
export interface EditedMeta {
  task: VoiceTask;
  source: string;
  /** What ran: cuts, highpass, denoise, pauses, loudness. */
  steps: ('fillers' | 'cuts' | 'highpass' | 'denoise' | 'pauses' | 'loudness')[];
  noise: 'light' | 'medium' | 'strong' | null;
  maxPause: number | null;
  format: string;
  askedFormat: string;
  video: boolean;
  /** How many ums and uhs were cut; null when they were not looked for. */
  fillers?: number | null;
  /** The H.264 encoder that re-wrote the picture of a video that lost parts. */
  encoder?: string | null;
  beforeSeconds: number;
  afterSeconds: number;
  beforeLufs: number | null;
  afterLufs: number | null;
  targetLufs: number | null;
  ms: number;
}

/** `chat:editRecording`: clean up an attached recording in a voice chat. */
export interface EditRecordingOptions {
  sessionId: string;
  path: string;
  prompt?: string;
  params: Partial<VoiceChatParams>;
  /** Ranges (seconds) to drop, for audio files. */
  cuts?: [number, number][];
}

/** One spoken line of a voice over, where it landed in the result (seconds) and the pace it was spoken at (1 is natural). */
export interface VoiceOverLine {
  start: number;
  end: number;
  text: string;
  tempo: number;
  /** Seconds after its own time that it began, when an earlier line ran over. */
  late?: number;
  /** Where its speech was in the video, when the line is timed. */
  want?: [number, number];
  /** The version in the mix; `versions` are absent on a voice over made before lines kept their own takes (no Redo). */
  version?: number;
  versions?: PartVersion[];
}

/** A line that did not fit its room: it runs `over` seconds past it, or past the end of the video (`cut`). */
export interface VoiceOverMisfit {
  line: number;
  start: number;
  text: string;
  over: number;
  cut: boolean;
}

/** How a voice over was made (voice_over.rs `reply`). */
export interface VoiceOverMeta {
  task: 'voiceover';
  source: string;
  /** The video's path on this computer, kept so a line can be redone against it. */
  sourcePath?: string;
  engine: 'system' | 'kokoro';
  voiceId?: string | null;
  words: 'mine' | 'write' | 'translate';
  /** What Runs long was set to; the reply offers fixes for `didNotFit` only on `ask`. Older replies have none. */
  runsLong?: RunsLongChoice;
  /** Said when Runs long could not do what was asked. */
  runsLongNote?: string | null;
  /** Lines (0-based) the person chose to let run over. */
  accepted?: number[];
  fastLines?: number[];
  /** The language the voice over speaks, when one was picked. */
  language?: string | null;
  /** The typed message, the video's own speech read again, or the chat's model. */
  from: 'typed' | 'speech' | 'model';
  /** Each line at its own time, or read in a row. */
  timing: 'matched' | 'continuous';
  original: 'lower' | 'mute' | 'keep';
  /** A `.srt` file came with it. */
  subtitles: boolean;
  /** What was done with them; a burn an ffmpeg could not do is `soft`, with `subtitleNote` saying why. Older replies have neither. */
  subtitleMode?: SubtitleMode;
  subtitleNote?: string | null;
  speed: number;
  format: string;
  video: boolean;
  /** The H.264 encoder used when the picture had to be converted; null when it was copied. */
  encoder: string | null;
  seconds: number;
  targetLufs: number;
  afterLufs: number | null;
  lines: VoiceOverLine[];
  didNotFit: VoiceOverMisfit[];
  files: { format: 'srt'; name: string; mime: string; src: string }[];
  /** Where the result was saved, beside the source, when it is too big to live in the chat. */
  path: string | null;
  ms: number;
}

/** `chat:voiceOver`: put a voice over on an attached video or recording in a voice chat. */
export interface VoiceOverOptions {
  sessionId: string;
  path: string;
  /** The typed message: the script (My words), a brief (Write it) or the language (Translate). */
  prompt?: string;
  params: Partial<VoiceChatParams>;
}

/** `chat:narrate`: read a script aloud in a voice chat. */
export interface NarrateTurnOptions {
  sessionId: string;
  script: string;
  params: Partial<VoiceChatParams>;
}

/**
 * `chat:narrateRedo`: read one part of a narration reply again and make it the
 * active version. A voice key that is present (null for the default) is a choice;
 * absent keeps the part's own. Answers with the updated message.
 */
export interface NarrateRedoOptions {
  sessionId: string;
  messageId: string;
  /** Index in `spoken.parts`. */
  part: number;
  voiceId?: string | null;
  speed?: number;
  /** Edited words for the part. */
  text?: string;
}

/** `chat:narrateRedoAll`: read every part again with one voice and speed (absent keeps each part's own). */
export interface NarrateRedoAllOptions {
  sessionId: string;
  messageId: string;
  voiceId?: string | null;
  speed?: number;
}

/** `chat:voiceOverRedo`: speak one line of a voice over again, fit it at its start and mix again. */
export interface VoiceOverRedoOptions {
  sessionId: string;
  messageId: string;
  /** Index in `voiceOver.lines`. */
  line: number;
  voiceId?: string | null;
  speed?: number;
  text?: string;
}

/** `chat:voiceOverRedoAll`: speak every line again with one voice and speed. */
export type VoiceOverRedoAllOptions = NarrateRedoAllOptions;

/** `chat:voiceOverVersion`: make an earlier version of a line the one in the mix. */
export interface VoiceOverVersionOptions {
  sessionId: string;
  messageId: string;
  line: number;
  version: number;
}

/** `chat:voiceOverFit`: fix lines of a voice over that run long (those it lists, or just `lines`, 0-based). */
export interface VoiceOverFitOptions {
  sessionId: string;
  messageId: string;
  fix: 'trim' | 'speed' | 'over';
  lines?: number[];
}

/** `chat:narrateVersion`: make an earlier version of a part the active one. */
export interface NarrateVersionOptions {
  sessionId: string;
  messageId: string;
  part: number;
  version: number;
}

/** A voice the computer has (`voice:systemVoices`). */
export interface SystemVoice {
  /** `kokoro:<key>` for a Kokoro voice, else the computer's voice name. */
  id: string;
  name: string;
  locale: string;
  /** A Kokoro voice's feel (Warm, Bright…) or the computer's sample line. */
  sample?: string;
  engine?: 'kokoro' | 'system';
}

/** A voice download (`voice:packs`): Kokoro, and later ffmpeg and OpenVoice. */
/** The ffmpeg Voice runs as a separate program, and where it came from. */
export interface VoiceFfmpeg {
  path: string;
  /** `setting`: chosen in Settings; `system`: found on this computer; `pack`: the downloaded LGPL build. */
  source: 'setting' | 'system' | 'pack';
}

export interface VoicePackStatus {
  id: string;
  label: string;
  version: string;
  licence: string;
  notice: string;
  bytes: number;
  installed: boolean;
  installing: boolean;
  /** 0 to 1 while it downloads. */
  progress: number;
  /** Downloaded and being set up (OpenVoice installs its libraries). */
  finishing?: boolean;
  error: string | null;
}

export interface ChatMessage {
  turnStrategy?: TurnStrategy;
  id: string;
  role: Role;
  content: string;
  /** Responses API distinction between working commentary and the final answer. */
  phase?: 'commentary' | 'final_answer';
  /**
   * Image data URLs: attached by the user on a user message, or produced by an
   * image model on an assistant message in an image-generation chat.
   */
  images?: string[];
  /**
   * Documents attached to a message in another provider's chat, brought in by an import: each
   * one's file name and the text the provider extracted from it. Shown collapsed, as plain text,
   * never rendered or run. A model is sent the text after the message (`with_attachments`).
   */
  attachments?: ChatAttachment[];
  /**
   * Video data URLs attached by the user. Only models with video input receive
   * them; for every other model they are dropped from the request and a note
   * stands in, so the model knows what it was not shown.
   */
  videos?: string[];
  /** How an assistant message's images were made, so they can be reproduced. */
  generated?: GeneratedImageMeta;
  /** Recordings on an assistant message in a voice chat (a narration). */
  audio?: MessageAudio[];
  /** How an assistant message's recording was read: the script by part and the settings used. */
  spoken?: SpokenMeta;
  /** A Transcribe reply: the transcript, its segments and its TXT and SRT files. `content` holds the text. */
  transcript?: TranscriptMeta;
  /** How an assistant message's recording was edited: the steps, length and loudness before and after. */
  edited?: EditedMeta;
  /** A Voice over reply: how the voice was put on the video (voice_over.rs `reply`). */
  voiceOver?: VoiceOverMeta;
  /** Model chain-of-thought text, when the provider streams it. */
  reasoning?: string;
  /** Whole seconds spent streaming the reasoning text. */
  reasoningSeconds?: number;
  /** Skill invoked for this user turn and the user's own input. `names` lists every skill when several ran. */
  skill?: SkillInvocation;
  /** Tool calls requested by the assistant in this message. */
  toolCalls?: ToolCall[];
  /** Tool results (for role === 'tool'). */
  toolResult?: ToolResult;
  /**
   * This reply was cut off before it finished (the stream timed out, the network
   * dropped, or the user hit stop). What the model had produced is kept rather
   * than discarded, and the chat offers to resume from here.
   */
  interrupted?: boolean;
  /**
   * This message is a compaction summary: it stands in for every message
   * before it. The earlier messages stay in the transcript so the chat can
   * still show them, but from here on a model is sent this summary and what
   * follows it, never what came before (`sinceCompaction`).
   *
   * `by: 'claude-code'` marks a compaction Claude Code made itself in a
   * Claude Agent chat: `trigger` says whether it did so on its own near the
   * window (`auto`) or for a typed `/compact` (`manual`), and `tokensBefore` /
   * `tokensAfter` are its context size either side, as it reported them.
   */
  compaction?: {
    summarized: number;
    by?: 'claude-code';
    trigger?: 'auto' | 'manual';
    tokensBefore?: number;
    tokensAfter?: number;
    /** Transcript estimates rather than provider measurements. */
    estimated?: boolean;
    /** Epoch ms. createdAt may instead be the cut point in history. */
    completedAt?: number;
  };
  /**
   * Measurements for the reply this message ends, recorded by the host when the
   * turn finishes. On the last assistant message of a turn only. Counts and
   * identifiers only, never prompt or reply text.
   */
  turnStats?: TurnStats;
  createdAt: number;
}

/**
 * What one reply cost and what produced it. Kept in the transcript so a chat
 * that switched models shows which stretch ran on which, and in the reply log
 * for later analysis.
 */
export interface TurnStats {
  providerId: string;
  modelId: string;
  /** The effort the request was sent with, after the model's own clamp. */
  effort?: import('./settings.js').EffortLevel;
  /** Summed over every model call in the reply (tool round trips included). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Decode time summed over calls, when the provider reported it. */
  outputMs?: number;
  /** Wall time from send to done, tools and approvals included. */
  wallMs: number;
  /** Model calls in the reply. */
  calls: number;
  steps?: number;
  stop?: ReplyStop;
  /** A code-mode reply's estimated savings over offering the tools as a list. */
  codeMode?: CodeModeSavings;
  /** The reply changed a phone screen and used no device after it; the kind this computer could have tested it on. */
  untested?: 'ios' | 'android';
}

/** Per-session Context Inspector preferences (which provenance items the user
 *  excluded or pinned), keyed by context item id. Persisted with the session. */
export interface ContextPrefs {
  excluded: string[];
  pinned: string[];
}

/**
 * How a chat handles tool execution:
 *  - `ask`, confirm every file write / command before it runs.
 *  - `guardrails`, run freely except where the guardrail rules say ask/deny.
 *  - `yolo`, run everything without confirming (deny rules still block).
 */
export type ChatMode = 'ask' | 'guardrails' | 'yolo';

/** What people read for each value. The values themselves are stored and sent, so they stay. */
export const CHAT_MODE_LABEL: Record<ChatMode, string> = { ask: 'Always ask', guardrails: 'Ask when it matters', yolo: 'No restrictions' };

/**
 * What a chat is for. `multimodal` (the default, and what an absent value
 * means) talks to a chat model with text and images in and text out.
 * `image` sends each prompt to a local image-generation model instead, and
 * every reply is a picture.
 * `video` is a dedicated creative workspace using the normal model/tool loop;
 * it does not imply an available video-generation backend.
 * `voice` makes audio: narration, voice-overs, edits and conversions
 * (spec/chat/chat-modes-and-configurations.md). Experimental: it has no voice
 * engine yet, so a voice chat holds its configuration and does not send.
 * The composer calls these the chat's mode: Chat, Photo, Video and Voice.
 */
export type ChatType = 'multimodal' | 'image' | 'video' | 'voice';

/** What a voice chat does with the next prompt. The attachment suggests one; the user's choice sticks. */
export type VoiceTask = 'narrate' | 'voiceover' | 'edit' | 'convert' | 'transcribe';

/** A voice chat's settings, kept per chat and shown in its Configurations panel. */
/** Voice over's subtitles: none, a .srt file, the file plus a track in the video, or drawn into the picture. */
export type SubtitleMode = 'off' | 'file' | 'soft' | 'burned';

/** The mode saved in a chat; chats from before the choice kept a switch (true was the soft track). */
export function subtitleModeOf(v: unknown): SubtitleMode {
  if (v === false) return 'off';
  return v === 'off' || v === 'file' || v === 'burned' ? v : 'soft';
}

/** Voice over's "Runs long" choices (voice_over.rs `RunsLong`). */
export type RunsLongChoice = 'ask' | 'speed' | 'trim' | 'over';

export interface VoiceChatParams {
  task: VoiceTask;
  /** A voice, once a voice engine lists them. */
  voiceId?: string;
  /** Narrate and Voice over: 0.5 to 2. */
  speed: number;
  style: 'neutral' | 'warm' | 'bright' | 'calm';
  format: 'mp3' | 'wav' | 'm4a';
  /** Narrate a file: read code blocks as one summarising sentence instead of aloud. */
  skipCode: boolean;
  pauseAtHeadings: boolean;
  /** Voice over. */
  script: 'write' | 'mine' | 'translate';
  originalSound: 'lower' | 'mute' | 'keep';
  subtitles: SubtitleMode;
  /** What to do with a line that runs past its room: ask in the reply, speed it up, shorten its words, or let it run over. */
  runsLong: RunsLongChoice;
  /** Narrate and Voice over: the language the voice speaks (a Whisper-style code), or `auto` to follow the text. Voice over's Translate target. */
  voiceLanguage: string;
  /** Edit. */
  denoise: boolean;
  removeFillers: boolean;
  shortenPauses: boolean;
  loudness: 'podcast' | 'video' | 'none';
  /** Edit: how hard background noise is reduced, the longest pause kept (seconds), and a high-pass for rumble. */
  noiseStrength: 'light' | 'medium' | 'strong';
  maxPause: number;
  highPass: boolean;
  /** Convert. */
  keepPitch: boolean;
  /** Transcribe. */
  speakers: boolean;
  timestamps: boolean;
  /** A Whisper language code (`en`, `de`), or `auto` to detect it. */
  transcribeLanguage: string;
  /** 2 to 6 speakers, or 0 to find out. */
  speakerCount: number;
  /** Which files the transcript comes with. */
  transcriptFiles: 'both' | 'txt' | 'srt';
}

export const DEFAULT_VOICE_CHAT_PARAMS: VoiceChatParams = {
  task: 'narrate', speed: 1, style: 'neutral', format: 'mp3', skipCode: true, pauseAtHeadings: true,
  script: 'write', originalSound: 'lower', subtitles: 'soft', runsLong: 'ask', voiceLanguage: 'auto',
  denoise: true, removeFillers: true, shortenPauses: true, loudness: 'podcast',
  noiseStrength: 'medium', maxPause: 1, highPass: false,
  keepPitch: true, speakers: true, timestamps: true,
  transcribeLanguage: 'auto', speakerCount: 0, transcriptFiles: 'both',
};

/** An image-generation chat's settings, kept per chat. */
export interface ImageChatParams {
  /** An engine library model with `modality: 'image'`. */
  modelId?: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  /** -1 picks a fresh random seed per image; the one used is recorded on the reply. */
  seed: number;
  /** A Video chat's clip length in frames at 16 a second (`CLIP_SECONDS`); absent means 2 seconds. */
  videoFrames?: number | null;
}

/** The clip lengths a Video chat offers, in seconds. Longer ones exist in the engine but take too long here. */
export const CLIP_SECONDS = [1, 2, 3, 4, 5] as const;
/** Wan packs four frames after the first, so a clip holds 4n + 1 frames at 16 a second. */
export const clipFrames = (seconds: number): number => seconds * 16 + 1;
export const clipSeconds = (frames: number | null | undefined): number => Math.max(1, Math.round(((frames ?? clipFrames(2)) - 1) / 16));

export const DEFAULT_IMAGE_CHAT_PARAMS: ImageChatParams = { width: 1024, height: 1024, steps: 28, cfgScale: 4.5, seed: -1 };

export interface GeneratedImageMeta {
  modelId: string;
  width: number;
  height: number;
  steps: number;
  cfgScale: number;
  /** The seed actually used, never -1. */
  seed: number;
  /** Wall time for the request, model load included when it had to load. */
  ms: number;
  /** A clip from a video model: the image is an animated WebP with this many frames at this rate. */
  video?: { frames: number; fps: number; requested?: { width: number; height: number } };
}

export interface ImageTurnOptions {
  sessionId: string;
  prompt: string;
  params: ImageChatParams & { modelId: string };
  /** Pictures to edit, as data URLs (at most 4). Without them the prompt makes a new picture. */
  images?: string[];
  /** The size to make an edit at (the photo's shape), for this turn only; the chat keeps `params`' size. */
  size?: { width: number; height: number };
  /** `params` are for this picture only: the chat keeps its own model and settings. */
  once?: boolean;
  /** Local Photo admission receipt, saved together with the user message. */
  clientMessageId?: string;
}

/** `Session.claudeCodeContext`. */
export interface ClaudeCodeContext {
  used?: number;
  window?: number;
  model?: string;
  modelId?: string;
}

/** `Session.memory`: which memory notes a chat's turns take. */
export type ChatMemory = 'all' | 'project' | 'off';

/** `Session.guidance`: how much project guidance (AGENTS.md, rule folders) a chat's turns take. */
export type GuidanceLevel = 'rules' | 'root' | 'off';

/**
 * `Session.toolApproach`: how a chat's turns reach their tools. `list` offers
 * every tool to the model as its own definition. `code` offers `search_tools`
 * and `run_code` instead: the model writes JavaScript that calls the tools in
 * a sandbox, so definitions are looked up only when needed and intermediate
 * results stay out of the context. Unset (the chat never chose) is `code` on
 * every model; only an explicit `list` turns it off. Claude Code, agent apps
 * and sandboxes never run it whatever this says.
 */
export type ToolApproach = 'list' | 'code';

/** What code mode saved over one reply, in estimated tokens (~4 characters each). */
export interface CodeModeSavings {
  /** Tools reached through `run_code` rather than offered one by one. */
  toolsWrapped: number;
  /** Definitions not sent on each model call (can be negative with very few tools). */
  schemaTokensPerCall: number;
  /** `schemaTokensPerCall` times the reply's model calls. */
  schemaTokensSaved: number;
  /** Tool results and arguments the model did not read or write, less what the runs returned. */
  resultTokensSaved: number;
  /** What `search_tools` added to the context: code mode's own cost. */
  searchTokens: number;
  /** The net: schema plus results, less search. */
  tokensSaved: number;
  /** `run_code` runs, and the tool calls they made. */
  runs: number;
  toolCalls: number;
}

/** Code mode's net savings over a whole chat: every code-mode reply's estimate, summed. */
export interface ChatCodeModeSavings {
  /** Net estimated tokens saved; negative when code mode cost more than a tool list. */
  tokensSaved: number;
  /** Replies that ran in code mode. */
  replies: number;
}

/** Sum the code-mode estimates on a chat's replies; null when no reply used code mode. */
export function chatCodeModeSavings(messages: readonly { turnStats?: TurnStats }[] | undefined): ChatCodeModeSavings | null {
  let tokensSaved = 0;
  let replies = 0;
  for (const m of messages ?? []) {
    const c = m.turnStats?.codeMode;
    if (!c) continue;
    tokensSaved += c.tokensSaved;
    replies += 1;
  }
  return replies ? { tokensSaved, replies } : null;
}

/** Display-only engine notices. Never included in model history. */
export interface ConnectivityNotice {
  id: string;
  /** `folderSettings`: a folder's own Claude Code settings were left out. */
  kind: 'lost' | 'restored' | 'resuming' | 'folderSettings';
  createdAt: number;
  content: string;
}

/** What `claude:folderTrust` answers: whose own Claude Code settings may run. */
export interface ClaudeFolderTrust {
  /** Folders with settings that were left out, and the files that could run programs. Null when the chat's folders can't be read here. */
  waiting: { folder: string; files: string[] }[] | null;
  /** Every folder the profile trusts. */
  trusted: string[];
}

/** The origin of an imported chat. Identifiers and times only, never credentials. */
export interface ImportedSource {
  provider: string;
  /** The source account, when the export names one. */
  account?: string;
  /** The chat's id in the source. */
  externalId: string;
  /** The export format the parser read, e.g. `grok-export-2026-11`. */
  format: string;
  /** One import run: undo removes a batch. */
  batchId: string;
  importedAt: number;
}

/** What `sessions:import` did with an export file. Counts only, never content. */
export interface ImportReceipt {
  provider: string;
  /** Names this import for undo. */
  batchId: string;
  imported: number;
  /** Chats already imported from the same source: left as they are. */
  duplicates: number;
  empty: number;
  unreadable: number;
  offBranchMessages: number;
  otherSenderMessages: number;
  missingAttachments: number;
  /** Attachments whose text came in on their message. Absent from a daemon older than #4097's. */
  attachmentTexts?: number;
  /** Messages with no text of their own (ChatGPT: reasoning and tool calls): left out. */
  noTextMessages: number;
  /** Archive entries refused for where they point or what they are. */
  rejectedEntries: number;
  memoriesImported: number;
  memoryDuplicates: number;
}

/** What `sessions:import` is asked to do. Kept with an import cut short, so Retry runs it again. */
export interface ImportRequest {
  path: string;
  provider?: string;
  only?: string[];
  memories?: string[];
  /** The answer to the preview's "Which account is this export from?". */
  account?: string;
}

/** A ChatGPT account signed in here, to pick as the one an export is from. */
export interface ImportConnectedAccount {
  accountId: string | null;
  email: string | null;
}

/** One chat in an export file, as a preview lists it: no message text. */
export interface ImportPreviewChat {
  externalId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** How many messages would come in. */
  messages: number;
  /** Imported before and still here: importing it again writes nothing. */
  alreadyImported: boolean;
}

/** One saved-memory entry in an export file: a proposal, never active until picked. */
export interface ImportPreviewMemory {
  externalId: string;
  title: string;
  body: string;
  updatedAt: number | null;
  alreadyImported: boolean;
}

/** What `sessions:previewImport` found in an export file. Nothing is written by a preview. */
export interface ImportPreview {
  provider: string;
  /** The account the chats will be filed under, when it is settled. */
  account: string | null;
  /** The export's account email, shown to confirm it; never written into a chat. */
  accountEmail?: string | null;
  /** No account can be settled: ask "Which account is this export from?" (ChatGPT only). */
  accountAsk?: boolean;
  /** Whether the export's account is a ChatGPT account signed in here. */
  accountMatch?: 'same' | 'different' | null;
  connectedAccounts?: ImportConnectedAccount[];
  chats: ImportPreviewChat[];
  /** Saved memory in the file, with its text so each entry can be read before it is picked. */
  memories: ImportPreviewMemory[];
  /** Memory entries with nothing in them, or too long to take. */
  memorySkipped: number;
  empty: number;
  unreadable: number;
  /** Chats the file lists a second time: shown once. */
  repeated: number;
  rejectedEntries: number;
}

/** One earlier import whose chats or notes are still here. */
export interface ImportBatch {
  batchId: string;
  provider: string;
  importedAt: number;
  chats: number;
  memories: number;
  /** Cut short and rolled back: nothing of it is here. Retry runs `request` again; undo dismisses it. */
  interrupted?: boolean;
  request?: ImportRequest;
}

/** What undoing an import did: `kept` chats were changed after the import and stay. */
export interface ImportUndoResult {
  removed: number;
  kept: number;
  memoriesRemoved: number;
  memoriesKept: number;
}

export interface Session {
  connectivityNotices?: ConnectivityNotice[];
  id: string;
  title: string;
  workspaceId?: string;
  /** Opt-in marker written only on new chats; older sessions keep their checkout. */
  executionMode?: ExecutionMode;
  sandbox?: SandboxIdentity;
  /** Repositories for this sandbox chat's sandbox, before it is set up (#2561). */
  sandboxRepos?: SandboxRepo[];
  gitIsolation?: boolean;
  /** Explicit dependent work, pinned when Continue as stacked PR is selected. */
  gitStackParent?: { workspaceId: string; url: string; branch: string; sha: string };
  gitWorktrees?: Record<string, { sourceRoot: string; root: string; path: string; branch: string; notice: string; managedProjectId?: string; followUpFrom?: unknown }>;
  /** The repository nekkod found this chat working in (`workspace:chatProject`), kept so lists and synced copies can draw it without asking. */
  chatProject?: import('./workspace.js').ChatProject;
  /** Additional context folders for this chat; workspaceId remains primary. */
  supportingWorkspaceIds?: string[];
  /**
   * When set, this session was spawned as a sub-agent by another session. The
   * workbench nests it as a sub-tab under its parent; the agent loop reports its
   * final answer back to the parent's `spawn_agent` tool call.
   */
  parentSessionId?: string;
  /** The `spawn_agent` call that started this sub-agent, in its parent's transcript. */
  spawnCallId?: string;
  /**
   * This sub-agent ran inside its parent's Claude Code session, which keeps the
   * real history. This chat is a copy to watch, so nothing can be sent to it.
   */
  claudeCodeSubagent?: boolean;
  /** When set, this chat is driven by an automation task (shown in the Tasks
   *  board, kept out of the regular chat boards/lanes). */
  taskId?: string;
  /** When set, this chat is driven by a training/goal run (shown in the
   *  Training/Goals tabs, kept out of the regular chat boards/lanes; the
   *  report_experiment tool becomes available to the agent). */
  trainingRunId?: string;
  /**
   * Set on the chat a workflow run makes. Nobody watches it: an approval it
   * would need is denied at once and it is never offered ask_user.
   */
  unattended?: boolean;
  /** The workflow run this chat belongs to. */
  workflowRunId?: string;
  /** The run's tool access (workflow-access.ts); absent means the normal tool set. */
  toolAccess?: import('./workflow-access.js').WorkflowToolAccess;
  /** The running step's allowed tools under `allowlist` access, set by the run before each step. */
  allowedTools?: string[];
  providerId?: string;
  modelId?: string;
  /**
   * A Claude Agent chat's Claude Code session id, so the next turn after an
   * idle reap or a restart continues it (`claude --resume`). Set by nekkod.
   */
  claudeCodeSessionId?: string;
  /**
   * An agent-app chat's ACP session, with the app (`acpApp`, a catalog id) and
   * folder (`acpCwd`) it belongs to, so the next turn after an idle reap or a
   * restart asks the app to bring it back. Set by nekkod.
   */
  acpSessionId?: string;
  acpApp?: string;
  acpCwd?: string;
  /** What the app reported when its session started (nekkod): its name and version, and the modes and models it offers. */
  acpInfo?: { app: string; agent?: { name?: string; version?: string }; modes?: unknown; models?: unknown };
  /** The agent app's own context figures after its last turn (`used` of `window` tokens), for the gauge. Trusted only while `modelId` matches the chat's. */
  acpContext?: { used?: number; window?: number; modelId?: string };
  /**
   * A Claude Agent chat's context as Claude Code reported it after its last
   * turn, set by nekkod. `used` is what its last main-thread model call sent
   * (input plus cache reads and writes: Claude Code's own system prompt and
   * tools included, and lower once it compacts itself); `window` its
   * `modelUsage` context window; `model` the model it resolved `modelId` (the
   * chat's alias) to. Trusted only while the chat's `modelId` still matches.
   */
  claudeCodeContext?: ClaudeCodeContext;
  /**
   * The attached files a Claude Agent chat's Claude Code session has already
   * been given, so each goes once per session. Set by nekkod; cleared when
   * Claude Code compacts, so they are given again.
   */
  claudeCodeAttached?: { session: string; paths: string[] };
  messages: ChatMessage[];
  contextPrefs?: ContextPrefs;
  /** Files explicitly attached to this chat's context (absolute paths). */
  attachedPaths?: string[];
  /** When set, the chat keeps a spec.md in the workspace updated each turn. */
  specLinked?: boolean;
  /** Spec-driven methodology id for this chat (see SPEC_METHODOLOGIES). */
  specMethodology?: string;
  /**
   * The profile this chat belongs to (spec/platform/profiles.md). Set when it is
   * made: the active profile, or a sub-agent's or fork's parent's. Unset means
   * the first profile.
   */
  profileId?: string;
  /** When set, the chat picks the best model per turn (model auto-mode). */
  autoModel?: boolean;
  /**
   * How hard Auto mode leans on capability for this chat: `cheap` always takes
   * the smallest capable model, `quality` always the strongest, `normal` (the
   * default) reads each prompt and picks between them.
   */
  autoQuality?: import('./model-select.js').AutoQuality;
  /**
   * When true, Auto mode may move a turn to an equivalent model on another
   * provider when this chat's provider is spent (its binding usage window is
   * exhausted or past the switch threshold) or when an equivalent model
   * elsewhere is materially cheaper. Off by default: the pick never
   * downgrades capability, and the reason is shown on the turn.
   */
  autoProviderSwitch?: boolean;
  /** Explicit first choice for Fusion, separate from the last model that ran. */
  fusionPrimary?: { providerId: string; modelId: string } | null;
  /** Tool-execution policy for this chat. */
  mode?: ChatMode;
  /**
   * Names of the user's saved skills this chat always has (Mode panel, Approach
   * > Skills). The daemon adds each one's template to the system prompt on every
   * turn, in this order (a name the skill library lacks adds nothing, and a
   * Sandbox chat gets none). A skill attached to a single prompt goes only with
   * that message.
   */
  approachSkills?: string[];
  /** Ids of the saved prompts (`AppSettings.prompts`) added to this chat's system prompt (Mode panel, Approach > Saved prompt). */
  savedPromptIds?: string[];
  /** Chat or image generation; absent means `multimodal`. */
  chatType?: ChatType;
  /** Settings for an image-generation chat. */
  imageParams?: ImageChatParams;
  /** Settings for a voice chat (`chatType: 'voice'`). */
  voiceParams?: Partial<VoiceChatParams>;
  /**
   * Live translation: while set, every message is what one of two people said, in either language, and
   * each reply is only its translation into the other. Stays on until it is turned off (null).
   */
  interpret?: import('./voice.js').Interpret | null;
  /** Whether the Configurations panel is unfolded in the message box (Voice, Photo and Video chats). Absent: open, unless the window is short. */
  configurationsOpen?: boolean;
  /**
   * Legacy per-chat reasoning preference, retained for saved-session compatibility.
   * Ignored by the engine. Thinking is on, with local model overrides under Expert.
   */
  thinking?: boolean;
  /** Tool names the user disabled for this chat (subset of the builtins). */
  disabledTools?: string[];
  /**
   * How hard the model works in this chat. Unset follows the app-wide
   * `AppSettings.effort`; set, it wins over it for this chat only.
   */
  effort?: EffortLevel;
  /**
   * MCP server ids switched off for this chat. Their tools are not offered to
   * this chat's turns; the servers keep running for other chats.
   */
  disabledMcpServers?: string[];
  /**
   * MCP tools (`mcp__<server>__<tool>`) the user chose "Always allow this tool"
   * for in this chat: once the chat has read untrusted content, other MCP calls
   * ask first (the egress gate, decision 0054); these run without asking.
   */
  allowedMcpTools?: string[];
  /**
   * Recipients (addresses, channels, chats, users) this chat has written to
   * through an MCP tool, each approved once: a call to one of them does not ask
   * again for its recipient (decision 0063). Saved by the engine after an
   * approval; the user can take one back from the Permissions menu.
   */
  knownRecipients?: string[];
  /** What the person did with each automation this chat proposed, by the proposing call's id. */
  automationAnswers?: Record<string, import('./workflows.js').AutomationAnswer>;
  /** This chat looks into why a run stopped (`workflow:look`): it only reads, and proposes changes to this automation alone. */
  automationFix?: { workflowId: string; runId: string };
  /** Connector kinds whose context this chat's turns do not fetch. */
  disabledConnectors?: string[];
  /**
   * Which memory notes this chat's turns take: `all` (global and its
   * folders'), `project` (its folders' only) or `off`. Unset is `all`. An
   * incognito chat takes none, whatever this says.
   */
  memory?: ChatMemory;
  /**
   * How much project guidance this chat's turns take: `rules` (the root
   * guideline files, always-on rules from the rule folders other agent tools
   * use, and an index of the scoped and on-demand ones), `root` (the root
   * files only) or `off`. Unset is `rules`.
   */
  guidance?: GuidanceLevel;
  /**
   * Whether this chat's agent may search and read the person's other saved
   * chats (`search_chats`, `read_chat`). Unset is on. An incognito chat reads
   * none whatever this says, and incognito never changes it, so turning
   * incognito off brings the choice back.
   */
  readOtherChats?: boolean;
  /** How this chat's turns reach their tools: a tool list, or code mode. Unset is code mode (`ToolApproach`). */
  toolApproach?: ToolApproach;
  /**
   * The saved mode this chat was put in (applied, saved from, or started in as
   * the starred mode). The Mode panel names the chat by it, and once the chat's
   * settings move away offers Update and Revert, rather than naming whichever
   * mode happens to match. Unset on chats from before it was recorded.
   */
  savedModeId?: string;
  /** Opt this chat into coordinating work across agents. Only true enables it. */
  orchestrate?: boolean;
  /** Overrides the delegation default for native turns. Global solo still wins. */
  orchestrationMode?: import('./orchestration.js').OrchestrationStrategy;
  /** Offline: no tool calls, no connectors/internet (local models only). */
  offline?: boolean;
  /**
   * Cloud only: turns run on cloud providers, never a model server on this
   * machine (see `cloudProviderAllowed`). The opposite of `offline`; a chat is
   * never both.
   */
  cloudOnly?: boolean;
  /** Incognito: don't persist the transcript or touch memory. */
  incognito?: boolean;
  /** Keep this chat out of Nekko Cloud sync (it stays on this computer). Unset or false: it syncs. */
  syncOff?: boolean;
  /**
   * Where this chat came from, when it was brought in from another provider's export. Imported
   * chats are read-only history: nothing can be sent to them and they are never archived for the
   * user. Unset on chats made here.
   */
  imported?: ImportedSource;
  /**
   * The computer this chat belongs to, when it is another computer's chat synced here through
   * Nekko Cloud (#3143, decision 0112): a read-only copy, carried on only there or as a fork.
   * Unset on this computer's own chats.
   */
  home?: import('./computers.js').ChatHome;
  /**
   * Set when this is the saved copy of a connected computer's chat, read while that computer is
   * away (#5097): when it was saved (ms), and how many older messages it left out. Never stored.
   */
  savedCopy?: { at: number; earlier?: number };
  /**
   * How many older messages the computer this chat was read from left out: a chat of a connected
   * computer arrives with its newest messages only. Unset when `messages` is all of them. Never stored.
   */
  omittedMessages?: number;
  /** The older messages can be read a page at a time (`session:page`). Never stored. */
  earlierPages?: boolean;
  /** Privacy Shield: what this chat hides from a cloud model (see privacy.ts). */
  privacy?: import('./privacy.js').SessionPrivacy;
  /** Pinned to the top of the chat list. */
  pinned?: boolean;
  /** Free-form tags for organizing/filtering chats. */
  tags?: string[];
  /** The user's own group for this chat ("Frontend fixes"): one name, trimmed, at most 40 characters. Unset or null means none. */
  chatGroup?: string | null;
  /** Queued prompts to run one after another when the current turn finishes. */
  queue?: QueuedPrompt[];
  /**
   * The newest `clientMessageId`s this chat has taken (`chat:send` or
   * `chat:queue`), oldest first, capped by nekkod. A repeat is
   * answered without a second turn or queue entry (exactly-once delivery from a
   * phone's outbox).
   */
  clientMessageIds?: string[];
  /**
   * Set while a turn is running, cleared when it ends. A session that still
   * carries this when the host starts was cut off by a crash or a quit, and the
   * host marks its last reply interrupted so the chat offers Continue.
   * `afterMessageId` is the last message before the turn's own: its prompt,
   * or, for a turn nobody sent (a Claude Code wake-up), the end of the turn
   * before it. A window stops the saved transcript there while it draws the
   * live reply.
   */
  activeRun?: { startedAt: number; afterMessageId?: string };
  /**
   * How the last turn failed, for a chat opened after the `error` event has gone.
   * Cleared when the next turn starts, or by Dismiss (null). It only applies
   * while `afterMessageId` is still the transcript's last message.
   * `continueAt` (epoch ms): the user asked to carry on by themselves when the
   * usage limit behind this failure resets; nekkod resumes the chat then
   * (`limit_resume.rs`). Going with the failure, it is dropped the same ways.
   * `providerId`: whose reply a Stop stopped, so Continue on the same agent app
   * carries on in its session instead of sending the prompt again.
   */
  turnFailure?: { message: string; afterMessageId?: string; continueAt?: number; providerId?: string } | null;
  /**
   * The plan the agent itself wrote for this chat, via the `update_plan` tool:
   * what it decided to do after reading the request, kept live as it works.
   */
  agentPlan?: import('./training.js').PlanStep[];
  /**
   * The title was written by the app (the prompt prefix or a summarization),
   * so a better summary may replace it. Any title the user typed flips this off.
   */
  titleAuto?: boolean;
  /** Manual sidebar position within its project (set by drag-to-reorder). */
  order?: number;
  /**
   * When the chat was archived (epoch ms). An archived chat leaves the
   * workspace list but keeps its transcript indefinitely, readable from the
   * Archived list until it is restored or explicitly deleted. Absent (or null,
   * once restored) means the chat is live.
   */
  archivedAt?: number | null;
  /** Last archive or restore decision (epoch ms), independent of transcript updates. */
  archiveChangedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** Return the primary and supporting context folders in stable, de-duplicated order. */
export function getSessionWorkspaceIds(
  session: Pick<Session, 'workspaceId' | 'supportingWorkspaceIds'>,
): string[] {
  return Array.from(new Set([
    ...(session.workspaceId ? [session.workspaceId] : []),
    ...(session.supportingWorkspaceIds ?? []).filter(Boolean),
  ]));
}

/** Time window for bulk chat deletion. */
export type ChatClearScope = 'today' | 'month' | 'all';

/** How a reply ended (see the `done` event). */
export type ReplyStop = 'complete' | 'loop' | 'runaway';

/** Streaming events emitted by the agent loop. */
/**
 * A compaction's state, as the chat shows it. `done`/`total` count the summary
 * calls: one per transcript chunk, plus a merge pass when there were several.
 * `target` says where the summary lands: this chat, or a new one it opens
 * (`newSessionId`, once that exists).
 */
export interface CompactionProgress {
  state: 'running' | 'done' | 'failed' | 'cancelled';
  done: number;
  total: number;
  target: 'here' | 'new';
  newSessionId?: string;
  error?: string;
}

export type BackgroundItemKind = 'agent' | 'command' | 'watch' | 'workflow' | 'task';
export interface BackgroundItem {
  id: string;
  kind: BackgroundItemKind;
  name: string;
  status?: 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'killed' | 'stopped';
  detail?: string;
  duration_ms?: number;
}

export type AgentEvent =
  | { type: 'text'; sessionId: string; delta: string }
  | { type: 'reasoning'; sessionId: string; delta: string }
  | { type: 'tool_call'; sessionId: string; call: ToolCall }
  | { type: 'tool_approval_required'; sessionId: string; call: ToolCall; reason: string; severity: 'low' | 'medium' | 'high'; /** What a web task's prompt is about (`web-task.ts`); check it with `parseWebTaskAsk`. */ webTask?: unknown; /** The Mac app a prompt is about (`system-permission.ts`); check it with `parseSystemPermissionAsk`. */ systemPermission?: unknown }
  | { type: 'tool_result'; sessionId: string; result: ToolResult }
  /** The agent stopped to ask before carrying on. See `ask.ts`. */
  | { type: 'question'; sessionId: string; request: import('./ask.js').AskRequest }
  /** The question was answered or dropped, so anything showing it can stop. */
  | { type: 'question_resolved'; sessionId: string; callId: string }
  /** The approval was answered or dropped; the approved tool may still run for a while. */
  | { type: 'approval_resolved'; sessionId: string; callId: string }
  /** The agent asked for a secret (`request_secret`, #2594): the chat shows its secret box. */
  | { type: 'secret_request'; sessionId: string; request: SecretRequest }
  /** The secret box was answered (`provided`) or skipped, or the turn ended. Never carries the value. */
  | { type: 'secret_resolved'; sessionId: string; callId: string; provided: boolean }
  | {
      type: 'usage';
      sessionId: string;
      inputTokens: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      outputTokens: number;
      /**
       * Milliseconds the model spent generating `outputTokens` (decode only, no
       * prompt processing and no time between responses). The chat's tok/s
       * readout divides by the sum of these rather than by the turn's wall clock,
       * which also covers tool runs and approval waits. Absent when the provider
       * gave us nothing to measure.
       */
      outputMs?: number;
    }
  /**
   * One model call's tokens, as the call streams: the live token rate in the
   * chat's activity row sums these. Every engine sends them (Claude Code only
   * reports `usage` once its turn ends), a call may arrive in parts, and none
   * is recorded: `usage` stays the turn's record.
   */
  | { type: 'call_usage'; sessionId: string; inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number }
  /** An image-generation turn moved on: loading the model, then generating. */
  | { type: 'image_status'; sessionId: string; stage: 'loading' | 'generating'; label: string }
  | {
      type: 'done';
      sessionId: string;
      messageId: string;
      /**
       * Why the reply ended: it finished, the loop detector stopped it
       * (progress.ts), or a stream collapsed into repetition. Absent from
       * older engines.
       */
      stop?: ReplyStop;
      /** Tool round trips the reply took. */
      steps?: number;
    }
  /**
   * `providerId`: the provider that handled the failed turn, when known. Older engines omit it.
   * `interruptedByMessage`: the user's new message stopped the turn, so nothing failed.
   */
  | { type: 'error'; sessionId: string; message: string; providerId?: string; interruptedByMessage?: boolean }
  /**
   * A model call failed in a way worth trying again (the provider was
   * overloaded, a stream went quiet, the network dropped) and the loop is about
   * to send it again after `delayMs`. Whatever the failed call streamed is
   * discarded and regenerated, so anything showing the live reply should drop
   * the text and reasoning since the last `tool_result` (or the turn's start).
   */
  /** `paused`: a background reply stepped aside for the person at the computer, not a failure. */
  | { type: 'retry'; sessionId: string; attempt: number; maxAttempts: number; delayMs: number; reason: string; paused?: boolean }
  /**
   * The assistant message that asks for tool calls has been appended to the
   * transcript and the tools are about to run. The host checkpoints here, so a
   * tool that never returns (or a host that dies while it runs) leaves the
   * request on disk instead of losing the whole step.
   */
  | { type: 'step'; sessionId: string; messageId: string }
  /**
   * A message the user sent while the reply ran was folded into the
   * transcript at a tool boundary (`chat:steer`); the next model call sees it.
   */
  | { type: 'steered'; sessionId: string; messageId: string }
  /** How a compaction of this chat is going (`compaction.ts` in the host). */
  | { type: 'compaction'; sessionId: string; progress: CompactionProgress }
  /**
   * The session record changed outside the event stream (its plan, its title),
   * so anything showing it should re-read it. Emitted mid-turn, which is why it
   * is an event rather than something a listener polls for.
   *
   * `summary` (added 2026-11-26) holds the record's small fields as the daemon
   * last saved them: `title`, `titleAuto`, `plan`, `updatedAt`, `pinned`,
   * `archivedAt`, `tags`, `order`, the mode, model and workspace fields, and the
   * rest of the options a user can set. A field the chat does not have is
   * `null`. Absent when the daemon has not saved the chat since it started
   * (then re-read it), and never sent to a phone. A listener may apply it to a
   * summary it already has instead of reading the list again.
   */
  | { type: 'session_meta'; sessionId: string; turnStarted?: boolean; connectivityNotice?: ConnectivityNotice; summary?: Record<string, unknown> }
  /**
   * A Claude Agent chat's Claude Code now runs `tasks` background tasks (shell
   * commands, sub-agents). It keeps working after the turn's `done` and wakes
   * on its own when one finishes, so the chat says so meanwhile.
   */
  | { type: 'claude_code_background'; sessionId: string; tasks: number; names?: string[]; items?: BackgroundItem[] }
  /**
   * What a Claude Agent chat's Claude Code is doing while it prints nothing:
   * starting up, running its session hooks, calling the model, thinking. Sent
   * once per change, so the chat can name a quiet wait.
   */
  | { type: 'claude_code_phase'; sessionId: string; phase: 'launching' | 'hooks' | 'requesting' | 'thinking' | 'finishing' }
  /**
   * Claude Code is compacting a Claude Agent chat's context (on its own near
   * the window, or for a typed `/compact`): `running` while it summarizes,
   * then `done`, or `failed` with Claude Code's reason.
   */
  | { type: 'claude_code_compacting'; sessionId: string; state: 'running' | 'done' | 'failed'; error?: string }
  /**
   * The usage limit this chat was waiting on reset, and nekkod is continuing
   * it as the user asked (`turnFailure.continueAt`). The desktop shows it as a
   * reminder.
   */
  | { type: 'limit_reset'; sessionId: string; continuing: boolean }
  /**
   * A chunk of output from a native Nekko bash call, attributed to its tool
   * call id. Emitted by the daemon while the command runs, so the transcript
   * card can stream it live. Claude Code commands emit their output once at
   * the end via `tool_result`; this event is not emitted for them.
   */
  | { type: 'tool_output_chunk'; sessionId: string; toolCallId: string; chunk: string }
  | { type: 'tool_task_started'; sessionId: string; toolCallId: string; taskId: string };

/**
 * What a session is waiting on a person for, right now.
 *
 * Kept in the host rather than in whichever component happened to see the
 * event: a question asked while you were on another screen is still a question,
 * and the board has to be able to ask "who needs me" without having watched
 * every session's event stream since it started.
 */
export interface PendingInput {
  sessionId: string;
  /** Another program started this chat (the API server), so no chat list has it: the Automations page asks instead. */
  apiCreated?: boolean;
  /** That chat's name, for the app's window and the Local Web UI. */
  title?: string;
  /** A tool call waiting on approve/deny. */
  approval?: {
    call: ToolCall;
    reason: string;
    severity: 'low' | 'medium' | 'high';
    requestedAt: number;
    /** What a web task's prompt is about (`web-task.ts`). */
    webTask?: unknown;
    /** The Mac app a prompt is about (`system-permission.ts`). */
    systemPermission?: unknown;
  };
  /** An `ask_user` call waiting on answers. */
  question?: import('./ask.js').AskRequest;
  /** A `request_secret` call waiting on the chat's secret box. */
  secret?: SecretRequest;
}

/**
 * The agent asked the user for a secret (#2594): an API key, token or
 * password its commands need. The user's answer goes to the engine on its
 * own channel (`chat:provideSecret`) and becomes the environment variable
 * `name` for the chat's commands; the agent only ever learns that it was
 * given, and output that contains it reads `[secret NAME]`.
 */
export interface SecretRequest {
  /** The `request_secret` call this answers. */
  callId: string;
  /** The environment variable the value is set as, e.g. `OPENAI_API_KEY`. */
  name: string;
  /** One line from the agent: what it is for, where to get it. */
  reason: string;
  requestedAt: number;
}

/** One thing a secure run card asks for (spec/chat/secure-run-card.md). */
export interface SecureRunField {
  kind: 'file' | 'secret' | 'text';
  name: string;
  label: string;
  /** Where to get it, always https. */
  link?: string;
  /** Fill this text field from that file field's name; `*` in the pattern is the value. */
  from?: { field: string; pattern: string };
}

/** A `secure-run` block the engine will run, with its blanks. */
export interface SecureRunCard {
  title: string;
  fields: SecureRunField[];
  command: string;
  program: string;
  input?: string;
  /** Fields the command gets as environment variables. */
  env: string[];
  /** Keys Hypergate holds for it, by service or credential id. */
  uses?: string[];
  /** Where a web tool sends the values. */
  host?: string;
}

export interface SecureRunState {
  status: 'open' | 'running' | 'worked' | 'failed' | 'stopped' | 'skipped';
  startedAt?: number;
  endedAt?: number | null;
  exitCode?: number | null;
  /** Redacted by the engine. */
  output?: string;
  /** Values a failed run left for another try, by field: never the value. */
  kept?: Record<string, { fileName?: string | null; bytes: number }>;
  /** Values are on their way to Hypergate, which may be asking for Touch ID. */
  saving?: boolean;
  /** What became of each value the person asked Hypergate to keep. */
  saved?: { label: string; error?: string | null }[];
  /** The files a run that worked used, which can go to the Trash. */
  files?: { field: string; fileName?: string | null; trashed: boolean; error?: string | null }[];
}

/** A key the card takes from Hypergate. `ask`: stored, not allowed for Nekko Agent yet. */
export interface SecureRunKey {
  use: string;
  name: string;
  state: 'ready' | 'ask' | 'missing' | 'several' | 'stopped' | 'unpaired';
}

export type SecureRunView = {
  refused: string;
  /** What to tell the agent, while the block is the agent's to fix and the person has said nothing since. */
  fix?: string | null;
} | {
  card: SecureRunCard;
  run: SecureRunState;
  keys?: SecureRunKey[];
  /** Secret fields Hypergate could keep. */
  canSave?: string[];
};

/** `path`: where the chosen file is on this computer, when the window can tell. */
export type SecureRunValue = { text: string } | { base64: string; fileName: string; path?: string };

/** A secret's request tool, as the transcript shows it. */
export const REQUEST_SECRET_TOOL = 'request_secret';

/**
 * Output tokens per second, measured over the time the model spent generating
 * them (the summed `outputMs` of a turn's usage events), not over how long the
 * user waited. A turn that generates 500 tokens in 10 seconds and then runs a
 * 40-second test suite ran at 50 tok/s, not 10.
 *
 * Returns 0 when there is nothing to divide, which the UI reads as "no rate to
 * show" rather than printing a zero.
 */
export function decodeRate(outputTokens: number, decodeMs: number): number {
  if (!Number.isFinite(outputTokens) || !Number.isFinite(decodeMs) || outputTokens <= 0 || decodeMs < 100) return 0;
  return outputTokens / (decodeMs / 1000);
}

/** -1 marks an unmeasurable turn; never pair untimed tokens with another step's time. */
export function accumulateDecodeMs(total: number, outputTokens: number, outputMs?: number): number {
  if (outputTokens <= 0) return total;
  if (total < 0 || outputMs === undefined || !Number.isFinite(outputMs) || outputMs < 100) return -1;
  return total + outputMs;
}

/**
 * Render a tokens/second rate. Local models routinely run in the single digits,
 * where rounding to a whole number hides the difference between 8.6 and 9.4, so
 * slow rates keep one decimal and fast ones stay tidy.
 */
export function formatRate(tokensPerSecond: number): string {
  return tokensPerSecond >= 10 ? String(Math.round(tokensPerSecond)) : tokensPerSecond.toFixed(1);
}

/**
 * Whether a run that stopped part-way has anything worth resuming: a completed
 * step, a tool result, or the head of a reply that was cut off. A run that broke
 * before the model said anything has nothing to carry on from, so the chat offers
 * to simply run it again instead of offering to continue from nothing.
 */
/**
 * Whether the transcript ends on a reply that was cut off: the last message of
 * the current turn is an assistant message marked `interrupted`, a tool call the
 * model asked for that never got its result, or a tool result the model never
 * answered. A chat opened on such a transcript (after a restart, say) shows the
 * interruption and offers Continue even though no `error` event is around to
 * announce it. A run still going looks the same, so callers check for one first.
 */
export function lastReplyInterrupted(history: ChatMessage[]): boolean {
  const last = history[history.length - 1];
  if (!last || last.role === 'user') return false;
  // Explicit interruption markers remain authoritative, including a partial
  // assistant reply followed by results from tools that were already running.
  let turnStart = history.length - 1;
  while (turnStart >= 0 && history[turnStart].role !== 'user') turnStart--;
  const turn = history.slice(turnStart + 1);
  const lastAssistant = [...turn].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant?.interrupted) return true;
  // An explicit successful terminal event is stronger than missing historical
  // tool bookkeeping (for example, an earlier failed/retried tool step).
  if (lastAssistant?.turnStats?.stop === 'complete') return false;
  // A finished reply ends with the model's word, never on a tool's output.
  if (last.role === 'tool') return true;
  const results = new Set(turn.flatMap((m) => m.toolResult ? [m.toolResult.toolCallId] : []));
  return turn.some((m) => m.role === 'assistant' && m.toolCalls?.some((call) => !results.has(call.id)));
}

export function hasResumableProgress(history: ChatMessage[]): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role === 'user') return false; // reached this turn's prompt, nothing after it
    if (m.role === 'tool') return true;
    if (m.role === 'assistant' && (m.content.trim() || m.toolCalls?.length || m.reasoning?.trim() || m.images?.length)) return true;
  }
  return false;
}

/**
 * A skill turn's record on a message or queued prompt. `name` is the first
 * skill and `input` the user's own words, which is all an older build wrote and
 * reads. `names` is every skill that ran, in order, when there was more than one.
 */
export interface SkillInvocation {
  name: string;
  input: string;
  names?: string[];
}

export interface QueuePayload {
  text: string;
  /** Image data URLs attached to this queued user turn. */
  images?: string[];
  /** Video data URLs attached to this queued user turn. */
  videos?: string[];
  /** Skill invoked for this queued user turn and the user's own input. `names` lists every skill when several ran. */
  skill?: SkillInvocation;
  /**
   * The sender's id for this prompt (a phone's outbox), so a resend after a
   * dropped connection is answered without queueing it twice. Never stored in
   * the queue itself: the chat remembers it in `clientMessageIds`.
   */
  clientMessageId?: string;
}

/** Queue entries are kept backwards-compatible with older string-only sessions. */
export type QueuedPrompt = string | QueuePayload;

/** A usable `clientMessageId`: a short id of letters, digits, `-` and `_` (a UUID), else undefined. */
export function clientMessageIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

export function queueItemText(item: QueuedPrompt): string {
  return typeof item === 'string' ? item : item.text;
}

export function queueItemPayload(item: QueuedPrompt): QueuePayload {
  return typeof item === 'string' ? { text: item } : item;
}

export interface SendOptions {
  /** Local clip tool only. Never part of the provider transcript. */
  localClipFrame?: string;
  sessionId: string;
  providerId: string;
  modelId: string;
  text: string;
  /** Image data URLs attached to this user turn. */
  images?: string[];
  /** Video data URLs attached to this user turn. */
  videos?: string[];
  /** Skill invoked for this user turn and the user's own input. `names` lists every skill when several ran. */
  skill?: SkillInvocation;
  /** File paths the user explicitly attached as context. */
  attachedPaths?: string[];
  /**
   * The sender's id for this prompt (a phone's outbox). A chat that already
   * took it (`Session.clientMessageIds`) answers the repeat without a second
   * turn, so a resend after a dropped connection never runs a prompt twice.
   */
  clientMessageId?: string;
  /** Re-answer the last user turn: drop trailing assistant/tool messages and
   *  don't append a new user message. */
  regenerate?: boolean;
  /**
   * Carry on from a run that stopped part-way instead of starting it again.
   * Nothing is appended to the transcript and nothing is dropped from it: the
   * agent picks up after the last thing that completed, so the steps already
   * taken (and the tool results they produced) are not repeated. `text` is
   * ignored. See `regenerate` for the destructive alternative.
   */
  resume?: boolean;
  /** With `resume: true`, send at most 32,000 characters of prior history text, with omissions marked. Does not rewrite history or cap instructions, tool definitions, or new turn output. Native model chats only. */
  lightweightRecovery?: boolean;
  /**
   * Only send the last N user-turn groups to the model (the full transcript is
   * still persisted). Used by long-running run-driven turns (Goals/Training) so
   * a loop that spans hundreds of turns doesn't replay its whole ever-growing
   * history to the model each turn. Omitted for normal chats (full history).
   */
  maxHistoryTurns?: number;
  /**
   * Offer no tool that acts (only `update_plan`): a workflow step that reads
   * untrusted text.
   */
  noTools?: boolean;
  /**
   * Started by automation, not a person (a scheduled task, a workflow or goal
   * step, an agent watch, auto-continue). A Claude Code turn needs the
   * `unattended_runs` policy row for its auth (claude-policy.ts).
   */
  unattended?: boolean;
  /** How Auto picked `modelId`, saved on the turn's strategy. Only when Auto picked it. */
  route?: TurnRoute;
}

/**
 * What the model thinks the user might say next, generated after a reply.
 * `options` are the one-click follow-ups under the transcript; `next` is the
 * fuller message shown as ghost text in the composer.
 */
export interface ReplySuggestions {
  options: string[];
  next: string | null;
}

/** Explicit execution mode is authoritative; legacy sessions retain their previous behavior. */
export type ExecutionMode = 'sandbox' | 'worktree' | 'unified';
/** A repository a sandbox chat clones into its sandbox rather than onto this computer (#2561). */
export interface SandboxRepo { provider: 'github' | 'gitlab'; fullName: string; cloneUrl: string; webUrl: string }
export interface SandboxIdentity { image: string; identity: string; configuredAt: number; sourceWorkspaceIds: string[]; sourceRepos?: SandboxRepo[] }
export interface SandboxStatus { mode: ExecutionMode; phase: 'unconfigured' | 'configured' | 'ready' | 'error'; identity?: string; image?: string; error?: string; applySupported: false }
export interface SandboxDiff { identity: string; diffId: string; changes: Array<{ path: string; before: string | null; after: { path: string; base64: string; hash: string } | null }> }
export function getExecutionMode(session?: Pick<Session, 'executionMode' | 'gitIsolation'>): ExecutionMode {
  return session?.executionMode ?? (session?.gitIsolation === false ? 'unified' : 'worktree');
}
