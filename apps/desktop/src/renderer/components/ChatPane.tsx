import { PROMPT_SAVE_ACTIONS, recordPromptRun, type PromptSaveKind } from '../promptReuse.js';
import { SavePromptDialog } from './SavePromptDialog.js';
import { PromptReuseTip } from './PromptReuseTip.js';
import { TurnStrategyRow } from './agent-console/TurnStrategyRow';
import { fusionEnabled, fusionLead, fusionMode, fusionStrategy, chatStrategy, isChatModel, OFFICIAL_SURFACES, skillInvocation, skillNamesOf, skillsTurnText } from '@nekko-agent/shared';
import { usePlaceOf } from '../placements.js';
import { PluginSlot } from '../mods/PluginSlot.js';
import { PillList } from './PillList.js';
import { queuedPayloadFor } from '../composerSkillSend.js';
import { hasUnfinished, UNFINISHED_BUSY, UNFINISHED_ON_FLEET, withUnfinishedChats } from '../unfinishedReview.js';
import { useChatEngine, useDropCodeModeOnClaudeAgent } from './codeModeLock.js';
import { ContextChangeNotice, showContextChangeNotice } from './ContextChangeNotice.js';
import { useClaudePlan } from '../providerAccounts.js';
import { acceptSuggestion, draftSource, editPrompt, suggestedReply, type PromptDraft, type PromptSource } from '../promptSource.js';
import { promptReport } from '../usage.js';
import { FollowUpChoices, followUpOptions } from './FollowUpChoices.js';
import { ActiveWatchChips } from './ActiveWatchChips.js';
import { computerBlock, useComputerOf } from './ComputerChip.js';
import { rememberSetup } from '../lastSetup.js';
import { canMoveChat, RunOnPicker } from './RunOnPicker.js';
import { FleetPlaced, FleetRefused, sendThroughFleet } from './FleetSend.js';
import { useFleet } from '../fleet.js';
import { earlierNote, savedCopyNote } from '../savedCopy.js';
import { liveChatOf, syncedBlock } from '../syncedComputers.js';
import { importedBlock, transcriptReadOnly } from '../importedChats.js';
import { ConnectivityNotices, mergeConnectivityNotices, rememberedConnectivityNotices } from './ConnectivityNotices.js';
import { ChatBackgroundWork, useClaudeBackgroundTasks } from './ClaudeBackgroundTasks.js';
import { CleanStartGreeting } from './CleanStartGreeting.js';
import { ScreenAccessCard } from './ScreenAccessCard.js';
import { captureFirstSend, playFirstSend } from './firstSendMotion.js';
import { firstChatGreeting, shouldShowFirstChat, shouldShowFirstPromptIntro, startersFor, usesOf } from '../firstPromptIntroGate.js';
import { PrWatchContinuation } from './PrWatchContinuation.js';
import { canOfferPrWatch } from '../prWatchContinuation.js';
import { replyBase } from '../remoteArtifact.js';
import { useAwayChat } from '../chatPlace.js';
import { chatArtifacts, type ChatArtifact } from '../chatArtifacts.js';
import { toolPaths } from '../artifactPaths.js';
import { ChatArtifacts } from './ChatArtifacts.js';
import { MarkdownSession } from './Markdown.js';
import type { ReplyCards } from '../replyCards.js';
import { SourcesRow } from './agent-console/SourcesRow.js';
import type { PartRedoHandlers } from './agent-console/PartRedo.js';
import { MarkdownRefs } from './ReplyRefChips.js';
import { onlyRepo, projectRepo, touchedFiles, type ReplyRefs } from '../replyRefs.js';
import { ChatCodeRun, type ChatCodeRunTarget } from './ChatCodeRun.js';
import { ContextMenu, ContextAction } from './ContextMenu.js';
import { measuredUsageCost } from './ChatPane.cost.js';
import { chatPaneSettings, chatModelChoice, initialChatBrain } from './ChatPane.settings.js';
import { BranchIcon, CopyIcon, ControlPanelIcon, PhotoIcon, FileIcon, FolderIcon, WandIcon } from '../icons.js';
import { attachmentName, attachmentOnlyText, isHeicPhoto, MAX_ATTACHMENT_BYTES, MAX_INLINE_CHARS, MAX_REMOTE_INLINE_CHARS, readComposerImage, pastedFileName, planAttachment } from '../composerAttachments.js';
import { CHATGPT_SIGN_IN_REQUIRED, isChatGptSignInRequired } from './providers/chatGptSignIn.js';
import { needsProviderSetup } from './providers/providerSetup.js';
import { revealEditorCaret } from './agent-console/editorCaret.js';
import React, { Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { DictationButton } from './DictationButton.js';
import { FirstChatCoach, FirstChatStarters } from './FirstPromptIntro.js';
import { interpretLabel, voiceComposer, voiceListener } from '../voiceActions.js';
import { useDictatingIn } from '../dictatingIn.js';
import { voiceTalk } from '../voiceTalk.js';
import { decideApproval, decideWebTask, type ApprovalScope } from './agent-console/approval-decision.js';
import type { WebTaskChoice } from './agent-console/WebTaskCard.js';
import { WebTaskStrip } from './agent-console/WebTaskStrip.js';
import type { PromptTemplate, AgentEvent, ChatMessage, SessionSummary, AskAnswer, AskRequest, SecretRequest, AutoQuality, Session, ContextBundle, IndexedFile, ModelInfo, ProviderConfig, SkillDef, PrInfo, QueuePayload, QueuedPrompt, SendOptions } from '@nekko-agent/shared';
import { CHAT_MODE_LABEL, chatCodeModeSavings, privacyMode, CLAUDE_CODE_PROVIDER_KIND, canOfferSubagent, subagentModelChoice, reportedClaudeCodeContext, DEFAULT_IMAGE_CHAT_PARAMS, pickAutoModel, AUTO_MODEL_ID, matchSkills, modelMediaSupport, mediaSupportNotice, mediaKindOf, estimateTokens, estimateTranscriptTokens, getSessionWorkspaceIds, extractPrUrls, collectSessionPrUrls, detectSessionWorkspace, decodeRate, accumulateDecodeMs, hasResumableProgress, isLocalProvider, cloudProviderAllowed, resolveModelAvailability, claudePlanUsageNotice, estimateCostUSD, getModelPrice, isCodingRequest, pickAcrossProviders, limitsKeyFor, queueItemPayload, queueItemText, planProgress, usageLimitResetAt } from '@nekko-agent/shared';
import { PHONE_UPLOAD, computerIdOf, parseSystemPermissionAsk, parseWebTaskAsk } from '@nekko-agent/shared';
import type { AutoProviderPick, BootedSimulator, ProviderPool, ToolResult } from '@nekko-agent/shared';
import { useShallow } from 'zustand/react/shallow';
import { approvalAfterResult } from './ChatPane.approval.js';
import { setSessionCtxEstimate } from '../ctxEstimates.js';
import { addCreatedSession, useStore, viewEnabled } from '../store.js';
import { createChatIn, foldersLike, newChatFolders } from '../newChatFolders.js';
import { notifyModelsChanged, useModelCatalogVersion } from '../modelCatalog.js';
import { SubagentBanner } from './SubagentBanner.js';
import { useGitStatus } from '../useGitStatus.js';
import { anchorLiveRun, beginResumedRun, clearLiveRun, engineLost, getLiveRun, lastHeardAt, onRunOrphaned, takeFinishedRun, useLiveRun, type LiveRun } from '../liveRuns.js';
import { dropCachedSession, getCachedSession, loadSession, putCachedSession, withSummaryFields } from '../sessionCache.js';
import { EARLIER_PAGE, isRemoteChat, keepEarlier, messageGone, uploadToChat, wholeOutput, withEarlier } from '../chatPages.js';
import { WholeOutputContext } from './agent-console/RestOfOutput.js';
import { TranscriptSkeleton } from './Skeleton.js';
import { retryUntilAnswered } from '../retryUntilAnswered.js';
import { usePaneVisible } from '../paneVisibility.js';
import { latestReviewReply, markReplyViewed, useReplyNeedsReview } from '../replyReview.js';
import { useParkedAnimations } from '../parkedAnimations.js';
import { useVisibleInterval } from '../visibleInterval.js';
import { isWatchWake, watchEventFilter } from '../agentWatches.js';
import { composerOptions, useChangedOptions } from './agent-console/continueOptions.js';
import { EditRequestContext } from './agent-console/editRequest.js';
import { ReplyChoicesChat, type ReplyChoicesChatValue } from './ReplyChoices.js';
import { AutomationProposals, type AutomationProposalsValue } from './AutomationProposalCard.js';
import { reportAgentWorking } from '../workingAgents.js';
import { useAgentEventClaim } from '../agentSubscription.js';
import { ComposerFocus } from './ComposerFocus.js';
import { ComposerPanelHead } from './ComposerPanelHead.js';
import { useAgentsView } from '../agentsView.js';
import { listenForPanelKeys, setComposerPanelHeight, startPanelResize, useComposerPanel, useComposerStyle } from '../composerPanel.js';
import { afterPaint } from '../afterPaint.js';
import { chatWelcomeState } from './agent-console/chatWelcome.js';
import { reconcileModelAfterList } from './agent-console/modelPickerInteractions.js';
import { useAllProviderLimits, useProviderLimits } from '../useLimits.js';
import { loadDraft, restoredDraftImages } from '../composerDrafts.js';
import { windowKey } from '../windowKeys.js';
import { attachHostDraft, hasLocalFrames, liveDraft, restoreHostDraft, type LiveDraft } from '../hostDraft.js';
import { indentListSelection } from '../composerLists.js';
import { atTrigger, fileSelectionEdit, promptInDraft, promptSelectionEdit, removePromptText, skillSelectionEdit, slashCommitEdit, slashStagedOnClose, slashTrigger, stagedBeforeSend, togglePromptText, type ComposerEdit } from '../composerSkills.js';
import { PickList } from './ComposerPickList.js';
import { SavedPromptPills } from './SavedPromptPills.js';
import {
  ActivityGroup, ApprovalBar, FoldThoughtsContext, MessageBubble, ModelPicker,
  ReplyStatus, useElementWidth,
} from './agent-console/index.js';
import type { PendingApproval } from './agent-console/index.js';
import { subagentModelPatch } from './SubagentModelControl.js';
import { FusionColumn, fusionStarterSettings, type FusionCatalog } from './agent-console/FusionColumn.js';
import { replyIconState } from './agent-console/ReplyStatus.js';
import { LiveTurn, producedTokens, useProducedTokens } from './agent-console/LiveTurn.js';
import { quietFor, turnActivityLabel } from './agent-console/TurnActivityStatus.js';
import { NEKKO_WORKER, useWorkingVerb } from './agent-console/workingVerbs.js';
import { liveTokenRate } from './agent-console/liveTokenRate.js';
import { MediaAgentWelcome } from './MediaAgentIntro.js';
import { ConfigurationsChip, ConfigurationsPanel, panelModeOf, useConfigurationsOpen } from './agent-console/ConfigurationsPanel.js';
import { workflowText } from './WorkflowPicker.js';
import { ChatModePicker, choosePanelMode } from './agent-console/ChatModePicker.js';
import { RUNNABLE_VOICE_TASKS, VOICE_TASKS, isRecording, mediaPathsOf, voiceParamsOf } from './agent-console/VoiceConfigurations.js';
import { convertSource, fileName as convertFileName, isConvertTarget } from './agent-console/VoiceConvert.js';
import { PhotoModelSetup } from './agent-console/PhotoModelSetup.js';
import { EditModelOffer } from './agent-console/EditModelOffer.js';
import { MAX_EDIT_PHOTOS, stageFirstPhoto, excessPhotos, editSize, photoFiles, photoSize, readPhoto } from './agent-console/photoEdit.js';
import { ImageLiveTurn } from './agent-console/ImageLiveTurn.js';
import { PictureCanvas, Pictures, type PictureActions } from './agent-console/PictureResult.js';
import { saveStageFields, stageSettings, stageWrite, awaitStage, againSize, captureFlight, clipShapeFrom, editChoice, lastPictureTime, pictureVersions, playFlight, readPictureModels, switchedParams, type PictureVersion } from './agent-console/photoStage.js';
import { ensureRecommendedOffload } from './agent-console/imageOffload.js';
import type { StagePhotos } from './agent-console/ImageModeControls.js';
import { durationText } from './engine/pictureModelText.js';
import { SubagentInheritedModelContext, SubagentParentContext } from './agent-console/SubagentCue.js';
import { WatchSessionContext } from '../agentWatches.js';
import { ChatProfileContext, useOtherProfileOf, useProfileSettings } from '../chatProfileSettings.js';
import { VirtualTranscript, type VirtualTranscriptHandle } from './agent-console/VirtualTranscript.js';
import { ChatSearchBar } from './agent-console/ChatSearchBar.js';

import { SHORTCUTS } from '../shortcuts.js';
import { seasonalHat } from '../seasonal.js';
import { MarkdownEditor, type MarkdownEditorElement } from './agent-console/MarkdownEditor.js';
import { MarkdownSandbox, safeHref } from './Markdown.js';
import { PhotoViewer } from './PhotoViewer.js';
import { canAutoLoadChatImage, ChatImages, imageFileName, loadRemoteImage, remoteImageEvidence, type ChatImageItem, type ChatImagesApi } from '../remoteImages.js';
import { CompactionSummary } from './agent-console/CompactionSummary.js';
import { promptHistory, recallPrompt, type HistoryCursor } from './agent-console/promptHistory.js';
import { PERSISTED_INTERRUPTION, shouldShowPersistedInterruption, reconcileInterruptionNotice, describeInterruption, savedTurnFailure, subagentResumeRequest, usageLimitToastContext } from './agent-console/interruption.js';
import { ContinueAtReset } from './agent-console/ContinueAtReset.js';
import { DockSignIn } from './MonitorsDock.js';
import { ClaudeSignInAgain } from './claude/ClaudeSignInAgain.js';
import { AttachedFiles } from './AttachedFiles.js';
import { VisionFile } from './VisionFile.js';
import { SUBSCRIPTION_KINDS } from './providers/AddProvider.js';
import { cutPrompt, messageCuts, type MessageCuts } from './agent-console/messageCut.js';

import { estimateRowHeight, toTranscriptRows, transcriptBeforeLiveTurn, transcriptRowStamp, type TranscriptRow } from './agent-console/transcript.js';
import { refusedDraft, unsavedPrompt, withUnsavedPrompt, type ComposerContents } from './agent-console/unsavedPrompt.js';
import { ContextGauge, EffortChipBar, EffortSection, EffortSlider, formatContextTokens } from './ChatMetrics.js';
import { useShown } from './ModeViews.js';
import { hasAppChrome } from '../chrome.js';
import { AgentMonitorButton, PlanRail } from './PlanRail.js';
import { PlanSheet } from './PlanSheet.js';
import { SubagentWaitNotice } from './SubagentWaitNotice.js';
import { ReplyStatsRow } from './agent-console/TurnStatsLine.js';
import { chatFamily, tokenRate } from '../tokenRate.js';
import { QuestionCard } from './QuestionCard.js';
import { SecretBox } from './agent-console/SecretBox.js';
import { useWallLogs } from '../wallLogs.js';
import { StatusIcon, type AgentStatus } from './WorkspaceCard.js';
import { UsageLimitsChip } from './UsageLimitsChip.js';
import { PaneActions, PaneMetadata, useInPaneFrame } from './PaneFrame.js';
import { ContextWarning } from './ContextWarning.js';
import { useCompaction, useCompactionStore } from '../compactionStatus.js';
import { CacheChip, CacheExpiredNote, CacheGapDivider, useCacheExpired } from './CacheExpiry.js';
import { cacheTtlLookup, chatCache, coldPrompts } from '../promptCache.js';
import { usePrivacyPreviewFetch } from './PrivacyShield.js';
import { draftPrivacyMarks, usePrivacyPreviews } from '../privacyMarks.js';
import { aboutIncognito } from '../incognito.js';
import { ChatControls, INCOGNITO_OFF_HINT, INCOGNITO_ON_HINT, InternetToggle, McpMenu, ToolsMenu } from './ChatControls.js';
import { useElementCompact } from './agent-console/useElementWidth.js';
import { ScheduleTaskModal } from './ScheduleTaskModal.js';
import { PrCard } from './PrCard.js';
import { NekkoAvatar } from './Mascot.js';
import { ChatMascot, type ChatMascotHandle } from './ChatMascot.js';
import { SnowLedge } from './Snow.js';
import { PixelWaveBackground, pixelWaveFor, showEmptyAgentWave } from './PixelWaveBackground.js';
import { WorktreeChip } from './WorktreeChip.js';
import { ManagedDependencies, managedDependencyCheckouts } from './ManagedDependencies.js';
import { environmentActions } from '../environmentActions.js';
import { summarizeChanges } from '../changeSummary.js';
import { AgentCompanionButtons } from './AgentCompanionButtons.js';
import { addFolderToChat, shouldAutoFile } from '../sessionFolders.js';
import { AuditTrail } from './AuditTrail.js';
import { GitHubStarAsk } from './GitHubStarAsk.js';
import { RepoFolderOffer } from './RepoFolderOffer.js';
import { starAskAfterReply } from '../starAsk.js';
import { ShieldCheckIcon } from '../icons.js';
import { PanelIcon, DownloadIcon, PlusIcon, SearchIcon, CloseIcon, IncognitoIcon, ThoughtIcon, ListIcon, TerminalIcon, WorktreeIcon, CheckIcon, TrashIcon, UndoIcon } from '../icons.js';
import { GfSendIcon, GfStopIcon } from '../gentleface-icons.js';
import { AutomationsColorIcon } from '../automationsIcon.js';
import { SimulatorStatus, useSimulatorAutoOpen } from './Simulators.js';
import { ProjectChatContext, useWasDetailed } from '../simpleMode.js';
import { NekkoUnderPage } from './agent-console/NekkoUnderPage.js';
import { OPEN_MODEL_EVENT, openFolderPicker, openRepoBrowser } from '../chatOpeners.js';
import { stableSelector } from '../selectStable.js';
import { refreshSessionsSoon } from '../sessionListRead.js';
import { tx, useTexts } from '../texts.js';

/** The wake time is read on watch events; this slow poll only covers a watch the host arms by itself. */
const WATCH_FALLBACK_POLL_MS = 60_000;

/** The provider::model keys of past chats, newest first, each once. */
export function recentModelKeys(sessions: SessionSummary[]): string[] {
  // One pass for each key's newest use, then sort the few keys: sorting every
  // chat cost a new chat's first frame with a couple of thousand of them.
  const newest = new Map<string, number>();
  for (const s of sessions) {
    if (!s.modelId || !s.providerId) continue;
    const key = `${s.providerId}::${s.modelId}`;
    const at = newest.get(key);
    if (at === undefined || s.updatedAt > at) newest.set(key, s.updatedAt);
  }
  return [...newest].sort((a, b) => b[1] - a[1]).map(([key]) => key);
}

/** The pane's own slices of the chat list, so another chat's change doesn't re-render the composer. */
const childChats = stableSelector((s: { sessions: SessionSummary[] }, id) => s.sessions.filter((c) => c.parentSessionId === id));
const recentKeysOf = new WeakMap<SessionSummary[], string[]>();
const recentKeys = stableSelector((s: { sessions: SessionSummary[] }) => {
  // Selectors run on every store write; the list is read once per list.
  let keys = recentKeysOf.get(s.sessions);
  if (!keys) recentKeysOf.set(s.sessions, (keys = recentModelKeys(s.sessions)));
  return keys;
});

const NO_SKILLS: SkillDef[] = []; // stable empty ref so the store selector doesn't churn
const NO_PRS: PrInfo[] = []; // stable empty ref so the store selector doesn't churn
// The first-chat intro brings Remotion with it, so it loads only when it shows.

/**
 * How long the store's copy of the draft (read by the Context Inspector) trails
 * the composer. Mirroring every keystroke re-rendered everything subscribed to
 * the store while you typed; a short trailing debounce keeps the inspector's
 * count current without that.
 */
const DRAFT_MIRROR_MS = 150;

function newClientMessageId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function queuedTitle(item: QueuedPrompt): string {
  const payload = queueItemPayload(item);
  const bits = [payload.text || '(no text)'];
  for (const name of skillNamesOf(payload.skill)) bits.push(`/${name}`);
  if (payload.images?.length) bits.push(`${payload.images.length} image${payload.images.length === 1 ? '' : 's'}`);
  if (payload.videos?.length) bits.push(`${payload.videos.length} video${payload.videos.length === 1 ? '' : 's'}`);
  return bits.join(' · ');
}

/**
 * How often a running turn re-reads its context bundle. Each completed step is
 * checkpointed to disk, so a preview between steps is accurate; the throttle
 * keeps a tool-heavy turn from asking on every single result.
 */
const CTX_REFRESH_MS = 1_500;

/**
 * Pane widths the layout keys off, measured on the pane itself.
 *
 * The plan rail is on by default; it only gives way when the window is about
 * as narrow as two rails side by side (`PLAN_RAIL_MIN_PANE`), where it would
 * leave the conversation no more room than itself.
 */
const PLAN_RAIL_WIDTH = 280;
const PLAN_RAIL_MIN_PANE = PLAN_RAIL_WIDTH * 2;

/**
 * The composer's height when the user has dragged it, remembered across chats.
 * Unset means "grow with what's typed", which is where every composer starts.
 */
const COMPOSER_H_KEY = 'nekko.composer.height';
/** Whether the composer's details panel is shrunk, remembered across chats. */
/** Simple says a chat is getting long from this share of its window. */
const LONG_CHAT_FRACTION = 0.85;
/** Chats whose "getting long" note was dismissed, until the app restarts. */
const LONG_DISMISSED = new Set<string>();
const COMPOSER_MIN_H = 52;
/** Drag distance (px) within which the composer snaps to its default or full size. */
const COMPOSER_SNAP = 24;
/** The conversation keeps at least this much of the pane, however tall the composer. */
const TRANSCRIPT_MIN_H = 160;

function readComposerHeight(): number | null {
  try {
    const n = Number(window.localStorage.getItem(COMPOSER_H_KEY));
    return Number.isFinite(n) && n >= COMPOSER_MIN_H ? n : null;
  } catch {
    return null;
  }
}


function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Turn a chat image into a Blob. Chat images are data URLs, and the renderer's
 * CSP has no `data:` in connect-src, so `fetch()` on one fails ("Failed to
 * fetch") — decode it by hand instead, and keep fetch only for real URLs.
 */
async function imageBlob(src: string): Promise<Blob> {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(src);
  if (!match) return fetch(src).then((r) => r.blob());
  const type = match[1] || 'image/png';
  if (!match[2]) return new Blob([decodeURIComponent(match[3])], { type });
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** Re-encode an image as PNG, the only format Chromium will put on the
 *  clipboard. Draws straight from the source URL, which already renders in the
 *  page, so no extra object URL is needed. */
function toPngBlob(src: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('Could not encode the image.'))), 'image/png');
    };
    img.onerror = () => reject(new Error('Could not read the image.'));
    img.src = src;
  });
}

/** Put a chat image on the system clipboard (as PNG, whatever it arrived as). */
async function copyImageToClipboard(src: string): Promise<void> {
  const blob = await imageBlob(src);
  const png = blob.type === 'image/png' ? blob : await toPngBlob(src);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/** Save a chat image to disk, keeping its original format. Goes through a blob
 *  URL rather than the data URL, which Chromium won't always download. */
async function downloadImage(src: string, name?: string): Promise<void> {
  const blob = await imageBlob(src);
  const ext = (/^image\/([a-z0-9.+-]+)/i.exec(blob.type)?.[1] ?? 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name ?? `nekko-agent-image.${ext === 'jpeg' ? 'jpg' : ext || 'png'}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The image's pixels as a data URL. A remote photo that has not loaded yet is
 * fetched through the host (`image:fetch`), never by the renderer, so copying
 * or saving one follows the same public-only rules as showing it.
 */
async function imageItemData(item: ChatImageItem): Promise<{ src: string; mime: string }> {
  if (item.src) return { src: item.src, mime: /^data:([^;,]+)/.exec(item.src)?.[1] ?? 'image/png' };
  if (!item.url) throw new Error('No image.');
  const image = await loadRemoteImage(item.url);
  return { src: image.dataUrl, mime: image.mime };
}

async function copyImageItem(item: ChatImageItem): Promise<void> {
  try {
    await copyImageToClipboard((await imageItemData(item)).src);
    useStore.getState().pushToast('success', tx('Image copied to the clipboard.'));
  } catch {
    useStore.getState().pushToast('error', tx("Couldn't copy that image."));
  }
}

/** Beside a chat this wide, a Photo chat's picture gets its own canvas; the chat keeps this much. */
const PICTURE_CANVAS_MIN_PANE = 960;
const PICTURE_CHAT_WIDTH = 420;

async function saveImageItem(item: ChatImageItem): Promise<void> {
  try {
    const { src, mime } = await imageItemData(item);
    await downloadImage(src, item.url ? imageFileName(item.url, mime) : undefined);
  } catch {
    useStore.getState().pushToast('error', tx("Couldn't save that image."));
  }
}

/**
 * Right-click menu for a chat image: copy it, save it, and for a photo from
 * the web, copy or open its address. A webview's native menu isn't available
 * here, so this is the app's own, placed at the pointer and flipped when it
 * would run off the edge.
 */
function ImageMenu({ x, y, item, onClose }: { x: number; y: number; item: ChatImageItem; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Close on a press *outside* the menu, tested against the element rather
    // than by stopping propagation: this menu is portalled to `body`, so a press
    // inside it reaches the document listener anyway, and closing on mousedown
    // would unmount the item before its click could fire.
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onScroll = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape dismisses the top layer only. Captured on `window`, one step
      // ahead of the viewer's own document-capture handler, so stopping
      // propagation here actually keeps the viewer open.
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const link = item.url ? safeHref(item.url) : null;
  const WIDTH = 196;
  const HEIGHT = link ? 152 : 76;
  const left = Math.min(x, Math.max(8, window.innerWidth - WIDTH - 8));
  const top = Math.min(y, Math.max(8, window.innerHeight - HEIGHT - 8));
  const row = 'flex w-full items-center rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2';
  const run = (action: () => unknown) => () => { onClose(); void action(); };

  return createPortal(
    <div
      ref={ref}
      className="card fixed w-[196px] p-2 shadow-(--shadow-float)"
      style={{ left, top, zIndex: 60 }}
      role="menu"
      aria-label={tx('Image actions')}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" className={row} onClick={run(() => copyImageItem(item))}>{tx('Copy image')}</button>
      <button role="menuitem" className={row} onClick={run(() => saveImageItem(item))}>{tx('Save image…')}</button>
      {link && <>
        <div className="my-1 border-t border-line" role="separator" />
        <button role="menuitem" className={row} onClick={run(() => navigator.clipboard.writeText(link).then(
          () => useStore.getState().pushToast('success', tx('Image address copied.')),
          () => useStore.getState().pushToast('error', tx("Couldn't copy the address.")),
        ))}>{tx('Copy image address')}</button>
        <button role="menuitem" className={row} onClick={run(() => window.nekko.openPath(link))}>{tx('Open original in browser')}</button>
      </>}
    </div>,
    document.body,
  );
}

/** The provider and model a chat opens on: its own, or the app's defaults. */
function initialBrain(s: Session | null | undefined): { providerId: string | null; modelId: string | null } {
  return initialChatBrain(s, useStore.getState());
}

/**
 * One chat conversation, fully self-contained so several can run side by side in
 * the workbench. Provider/model are chosen per-pane (independent agents); the
 * pane subscribes to agent events filtered by its own sessionId.
 */
/**
 * The chat's own chrome, wherever it happens to be.
 *
 * Inside a workspace window the frame already draws a title strip with this
 * chat's name in it, so the actions move into that strip and no second bar is
 * drawn: two bars stacked on each other, both saying the same title, was the
 * shape this replaces. Anywhere else there is no strip to join, so the chat
 * draws the header it always did.
 */
function ChatHeader({
  title,
  subAgent,
  lead,
  metadata,
  children,
  inWall = false,
}: {
  title: string;
  subAgent: boolean;
  /** At the top left, before the title: the Simple / Expert switch. */
  lead?: React.ReactNode;
  metadata?: React.ReactNode;
  children: React.ReactNode;
  /**
   * A window on the Agents wall: its strip always names the chat, so this
   * never draws a second title row, even if the frame's slot context is not
   * found (a hot-reloaded frame module gets a new context object).
   */
  inWall?: boolean;
}) {
  const framed = useInPaneFrame();
  if (framed || inWall) {
    return (
      <>
        <PaneMetadata>{lead}{metadata}</PaneMetadata>
        <PaneActions>
          {subAgent && <span className="chip shrink-0 text-2xs">{tx('sub-agent')}</span>}
          {children}
        </PaneActions>
      </>
    );
  }
  return (
    <header data-first-send-chrome className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {lead}
        <span className="truncate text-sm font-medium" title={title} dir="auto">{title}</span>
        {/* The "/" names the boundary between what this is (the title) and
            where it lives (the project and git context), so it leads that
            context rather than trailing it. */}
        {metadata && <span aria-hidden="true" className="text-ink-faint opacity-40">/</span>}
        {metadata}
        {subAgent && <span className="chip shrink-0 text-2xs">{tx('sub-agent')}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </header>
  );
}

/**
 * One transcript row: a message and the PR cards it is first to mention, a run
 * of working steps, or the trailing PR cards. Memoized, so a row re-renders
 * only when its own data does.
 */
const TranscriptRowView = memo(function TranscriptRowView({
  row, streaming, readOnly, pendingPrompt, prByUrl, sessionId, basePath, knownPaths, cuts, onEditResend, onCopyToComposer, onSplit, onDelete, onRestart, onImageClick, onImageContextMenu, partRedo,
}: {
  row: TranscriptRow;
  pendingPrompt: boolean;
  basePath?: string;
  /** The files the chat's tools named, where a relative name in a reply really is. */
  knownPaths?: readonly string[];
  streaming: boolean;
  /** An archived chat: nothing on a row may change the conversation. */
  readOnly: boolean;
  prByUrl: Map<string, PrInfo>;
  sessionId: string;
  onEditResend: (id: string, text: string) => void;
  onCopyToComposer: (id: string) => void;
  onSplit: (id: string) => void;
  /** Which rows can be taken back, and how (messageCut.ts). */
  cuts: MessageCuts;
  onDelete: (id: string) => void;
  onRestart: (id: string) => void;
  onImageClick: (src: string) => void;
  onImageContextMenu: (e: React.MouseEvent, src: string) => void;
  /** Photo chats: attach a generated picture to the composer to change it. */
  /** Voice chats: redo a narration's part and switch its versions. */
  partRedo?: PartRedoHandlers & { redoing?: string | null };
}) {
  const away = useAwayChat(sessionId);
  // A reply's file cards sit right after the paragraph that names each file, not in a pile after the reply.
  const cards = React.useMemo<ReplyCards<ChatArtifact>>(() => ({
    find: (src) => chatArtifacts(src, replyBase(sessionId, basePath, away), knownPaths),
    render: (artifacts) => <ChatArtifacts artifacts={artifacts} sessionId={sessionId} knownPaths={knownPaths} working={streaming} basePath={replyBase(sessionId, basePath, away)} />,
  }), [away, basePath, knownPaths, sessionId, streaming]);
  if (row.kind === 'strategy') return <TurnStrategyRow strategy={row.strategy} />;
  if (row.kind === 'activity') return <ActivityGroup items={row.items} />;
  if (row.kind === 'compaction') return <CompactionSummary message={row.message} latest={row.latest} />;
  if (row.kind === 'stats') return <div className="msg-ai"><ReplyStatsRow stats={row.stats} /></div>;
  if (row.kind === 'cacheGap') return <CacheGapDivider idleMs={row.idleMs} />;
  if (row.kind === 'prs') {
    // Historical milestones stay anchored to their original transcript positions.
    return <>{row.urls.map((u) => <PrCard key={`${row.event}_${u}`} url={u} info={prByUrl.get(u)} event={row.event} sessionId={sessionId} live={row.live} />)}</>;
  }
  const persisted = !row.displayOnly && row.message.id !== 'tmp' && row.message.id !== 'live';
  const editable = !readOnly && !streaming && row.message.role === 'user' && persisted;
  return (
    <>
      <MarkdownSession.Provider value={sessionId}>
      <MessageBubble
        message={row.message}
        pendingPrompt={pendingPrompt}
        voice={row.voice}
        basePath={replyBase(sessionId, basePath, away)}
        onResend={editable ? onEditResend : undefined}
        onReset={editable ? onEditResend : undefined}
        onCopyToComposer={!readOnly && persisted ? onCopyToComposer : undefined}
        onSplit={editable ? onSplit : undefined}
        onDelete={editable && cuts.deleteLast?.id === row.message.id ? onDelete : undefined}
        onRestart={!readOnly && !streaming && persisted && cuts.restart.has(row.message.id) ? onRestart : undefined}
        onImageClick={onImageClick}
        onImageContextMenu={onImageContextMenu}
        partRedo={!readOnly && !streaming && row.message.role === 'assistant' && (row.message.spoken?.parts?.some((p) => p.versions?.length) || row.message.voiceOver?.lines?.some((l) => l.versions?.length)) ? partRedo : undefined}
        chronological
        cards={row.message.role === 'assistant' ? cards : null}
      />
      </MarkdownSession.Provider>
      {/* The pages the turn read, under its reply (#4677). */}
      {row.sources && <div className="msg-ai"><SourcesRow sources={row.sources} /></div>}
      {/* A PR card right after the message that first names it. */}
      {row.prUrls.map((u) => <PrCard key={u} url={u} info={prByUrl.get(u)} event="created" sessionId={sessionId} />)}
    </>
  );
});

/**
 * Where a turn's live numbers stand against the last context bundle: what it
 * has produced that the bundle does not include yet, and what it has output
 * since the provider last reported usage. Read per frame by the small
 * components below, so the pane around them does not re-render per token.
 */
interface LiveMarks {
  /** Context tokens the current bundle already accounts for. */
  ctxMark: number;
  /** Context tokens the turn produced, kept once it ends until the bundle catches up. */
  ctxTail: number;
  /** Output tokens already priced by a usage event. */
  outMark: number;
}

/**
 * Context the running turn has added on top of the gauge's base. Against
 * Claude Code's reported figure (`reported`) that is everything the turn has
 * produced so far, and nothing once it ends: the figure saved with the turn
 * already holds it, and the bundle's marks do not apply to it.
 */
function useLiveContextTokens(sessionId: string, marks: LiveMarks, reported = false): number {
  const produced = useProducedTokens(sessionId);
  const running = !!getLiveRun(sessionId);
  if (reported) return running ? produced.context : 0;
  return Math.max(0, (running ? produced.context : marks.ctxTail) - marks.ctxMark);
}

/** The composer's context gauge, moving with the reply as it streams. */
const LiveContextGauge = memo(function LiveContextGauge({
  sessionId, marks, draft, ...gauge
}: Omit<React.ComponentProps<typeof ContextGauge>, 'liveTokens' | 'draftTokens'> & { sessionId: string; marks: LiveMarks; draft: string }) {
  const deferred = useDeferredValue(draft);
  const tokens = useMemo(() => deferred.trim() ? estimateTokens(deferred) : 0, [deferred]);
  return <ContextGauge {...gauge} draftTokens={tokens} liveTokens={useLiveContextTokens(sessionId, marks, !!gauge.reported)} />;
});

/** The "running out of room" warning, counting the reply as it streams. */
const LiveContextWarning = memo(function LiveContextWarning({
  sessionId, marks, baseUsed, ...warning
}: Omit<React.ComponentProps<typeof ContextWarning>, 'used' | 'sessionId'> & {
  sessionId: string; marks: LiveMarks; baseUsed: number;
}) {
  const live = useLiveContextTokens(sessionId, marks);
  return <ContextWarning sessionId={sessionId} {...warning} used={baseUsed + live} />;
});

/** The usage chip, pricing what has streamed since the last usage report. */
const LiveUsageChip = memo(function LiveUsageChip({
  sessionId, marks, measured, pendingIn, model, ...chip
}: Omit<React.ComponentProps<typeof UsageLimitsChip>, 'turnCost'> & {
  sessionId: string; marks: LiveMarks; measured: number; pendingIn: number; model: string | null;
}) {
  const produced = useProducedTokens(sessionId);
  const turnCost = measured + estimateCostUSD(model ?? undefined, pendingIn, Math.max(0, produced.output - marks.outMark));
  return <UsageLimitsChip {...chip} turnCost={turnCost} />;
});

/**
 * The line under the conversation, and the reply's only live status: what it
 * is doing (the observed state `turnActivityLabel` reads off the live run),
 * how long the turn has run, and how long a wait has been quiet.
 */
const LiveReplyStatus = memo(function LiveReplyStatus({
  sessionId, startedAt, backgroundTasks = 0, worker, ...status
}: Omit<React.ComponentProps<typeof ReplyStatus>, 'status' | 'elapsed' | 'quiet'> & { sessionId: string; startedAt: number; backgroundTasks?: number; worker?: string }) {
  const run = useLiveRun(sessionId, !usePaneVisible());
  const [elapsed, setElapsed] = useState(0);
  const [nextWakeAt, setNextWakeAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now);
  // The next wake time changes only when a watch is armed, cancelled or fires, so it is read on the
  // events that can do that (an `agent_watch` result, a turn's end) and, as a slow fallback for a
  // watch the host arms on its own (a PR watch), once a minute while the pane is visible.
  const refreshWake = useRef<(live: () => boolean) => void>(() => {});
  refreshWake.current = (live) => { void window.nekko.nextAgentWatchAt(sessionId).then((wake) => {
    if (live()) { setNextWakeAt(wake); setNow(Date.now()); }
  }).catch(() => { if (live()) setNextWakeAt(null); }); };
  useVisibleInterval((live) => refreshWake.current(live), WATCH_FALLBACK_POLL_MS, { immediate: 'after-paint', deps: [sessionId] });
  useEffect(() => {
    let live = true;
    const changes = watchEventFilter();
    const off = window.nekko.onAgentEvent((e) => {
      if (e.sessionId === sessionId && changes(e)) refreshWake.current(() => live);
    });
    return () => { live = false; off(); };
  }, [sessionId]);
  // A live run counts before the pane hears its first event (Claude Code's quiet start).
  const streaming = status.streaming || !!run;
  const since = startedAt || run?.startedAt || 0;
  useEffect(() => {
    if (streaming && since) setElapsed(Math.round((Date.now() - since) / 1000));
  }, [streaming, since]);
  useVisibleInterval(() => { if (since) setElapsed(Math.round((Date.now() - since) / 1000)); setNow(Date.now()); }, streaming ? 500 : null);
  const liveRate = streaming ? liveTokenRate(run) : null;
  const verb = useWorkingVerb(run?.startedAt, streaming);
  // The reply's one status line (the transcript repeats none of it): the same
  // observed state the steps report, never a guess that a quiet provider hung.
  const label = streaming && run ? turnActivityLabel(run, undefined, backgroundTasks, { worker: worker ?? NEKKO_WORKER, verb }) : '';
  const quiet = streaming ? quietFor(label, lastHeardAt(sessionId), now) : '';
  const iconState = !streaming ? 'idle' : label === 'Thinking' ? 'thinking' : replyIconState(run?.activity);
  // The chat and its sub-agents' child chats, re-read only when the family changes.
  const familyKey = useStore(s => chatFamily(sessionId, s.sessions).join(','));
  const rate = streaming && since ? tokenRate(familyKey.split(','), now, since) : null;
  return <ReplyStatus {...status} streaming={streaming} tps={liveRate?.rate ?? status.tps} estimatedRate={!!liveRate} status={label} iconState={iconState} quiet={quiet} elapsed={streaming ? elapsed : 0} nextWakeAt={nextWakeAt} now={now} rate={rate} />;
});

/** Effort, the one app piece a person can move (to the title bar). */
const EFFORT_SURFACE = OFFICIAL_SURFACES.find((s) => s.id === 'control.effort') ?? null;

/** What a voice chat says until a voice engine can run (spec/chat/chat-modes-and-configurations.md). */
/** Files a narration can read: text and markdown. */
const SCRIPT_FILE = /\.(md|markdown|mdx|txt|text|rst)$/i;
const voiceTaskNotYet = (label: string) => `${label} needs a voice model this build does not have yet. Narrate reads text aloud with this computer's voices; your ${label} settings are kept.`;

// A double click or Enter can arrive while the first model pick is pending.
const firstDraftAttempts = new Set<string>();
// Shared by every mounted pane for this chat; locked before the first await.
const recoveryAttempts = new Set<string>();
type RecoveryChoice = 'lightweight' | 'compact';

function recoveryOptions(session: Session) {
  return JSON.stringify([composerOptions(session, session.providerId ?? '', session.modelId ?? ''),
    session.autoModel, session.turnFailure, session.incognito, session.archivedAt, session.queue, session.activeRun]);
}

function sameRecoveryTranscript(before: Session, after: Session) {
  return JSON.stringify(before.messages) === JSON.stringify(after.messages);
}

function ChatPaneImpl({ sessionId, onRunningChange, readOnly = false, commandCenter = false, surface = 'full', status, selected, header, cleanStart: cleanStartWanted = false }: {
  sessionId: string;
  /** What the agent is doing (rocket, Zz, ?), drawn in the far bottom-right corner of the window's footer. */
  // A value, not an element: ChatPane is memoized, and a fresh <StatusIcon/>
  // from the wall on every render made every window re-render on every switch.
  status?: AgentStatus | 'idle';
  commandCenter?: boolean;
  /** On the Agents wall: whether this window is the selected one. Undefined off the wall. */
  selected?: boolean;
  /**
   * The wall composer's own top row (which agent it speaks for, its status and
   * dock controls). Given, it replaces the controls strip: mode and incognito
   * move to the bottom bar beside +. Automation lives in the + menu.
   */
  header?: React.ReactNode;
  /**
   * Which part of the chat this instance shows. A window on the Command
   * Center wall shows the `transcript` alone; the wall's one composer shows
   * the `composer` alone for the selected chat; everywhere else a pane is the
   * `full` chat. Two instances of the same chat may be on screen at once (a
   * wall window and the composer); both read the same live run and cache.
   */
  surface?: 'full' | 'transcript' | 'composer';
  /**
   * Focus mode's new-chat view: while the chat is still empty, show only a
   * centered composer (no header, transcript chrome, footer or monitor). The
   * first message ends it and the window becomes the full chat.
   */
  cleanStart?: boolean;
  onRunningChange?: (running: boolean) => void;
  /**
   * An archived chat, opened to be read: the transcript renders as usual, but
   * nothing can be sent, edited or split, and the composer is replaced by the
   * two things that make sense for an archived chat, restore it or delete it.
   */
  readOnly?: boolean;
}) {
  useTexts();
  // This window takes this chat's event stream (and its sub-agents') while the
  // pane is mounted, shown or kept warm (agentSubscription.ts).
  useAgentEventClaim(sessionId);
  const subagentChildren = useStore(s => childChats(s, sessionId));
  // What a delegation that names no model runs on: the saved route, else this chat's model.
  // On a wall that mixes profiles, this chat reads its own profile's settings (null: the active one).
  const otherProfile = useOtherProfileOf(sessionId);
  const delegationDefaultModel = useProfileSettings(otherProfile, s => s?.orchestration?.delegationRoute?.modelId);
  // Under an Auto sub-agent choice the engine picks per call, so a row waits for the child's own model.
  const subagentsInherit = useProfileSettings(otherProfile, s => subagentModelChoice(s?.orchestration) === 'inherit');
  const delegationStrategy = useProfileSettings(otherProfile, s => s?.orchestration?.strategy);
  const computer = useComputerOf(sessionId);
  const remoteProviders = useStore((s) => (computer ? s.computerCatalogs[computer.id]?.providers : undefined));
  const { providers: localProviders, setMascotMood, refreshSessions } = useStore(
    useShallow((s) => ({
      providers: s.providers,
      setMascotMood: s.setMascotMood,
      refreshSessions: s.refreshSessions,
    })),
  );
  // A chat on another computer picks from that computer's providers, never this one's.
  const providers = computer ? remoteProviders ?? [] : localProviders;
  const settings = useProfileSettings(otherProfile, chatPaneSettings);

  // Painted straight from the session cache when this chat was open recently;
  // the host copy is fetched regardless and replaces it (stale-while-revalidate).
  const [session, setSessionState] = useState<Session | null>(() => getCachedSession(sessionId) ?? null);
  // A chat on another computer comes newest messages first, from a read or in the reply to a change: the older
  // ones already loaded here stay.
  const setSession = useCallback((update: React.SetStateAction<Session | null>) => {
    setSessionState((held) => {
      const next = typeof update === 'function' ? update(held) : update;
      return next && next !== held ? keepEarlier(held, next) : next;
    });
  }, []);
  // Whether the host has answered for this chat yet; a chat it no longer has comes back null.
  const [fetched, setFetched] = useState(false);
  // A Claude Code sub-agent's chat is a copy to watch: Claude Code holds the real one.
  // Another computer's chat synced here through Nekko Cloud is a read-only copy (#3143): it carries on there, or here as a fork.
  const syncedHome = !computer && session?.home?.deviceId ? session.home : null;
  const copyOfAnother = useRef(false);
  copyOfAnother.current = syncedHome !== null;
  // Once its computer is connected here (paired, or found through the account, #3795), the copy
  // opens as that computer's live chat: a reply runs there, on its folder, tools and models.
  const liveId = useStore((s) => (syncedHome ? liveChatOf(sessionId, syncedHome, s.computers, s.sessions) : null));
  useEffect(() => {
    if (!liveId) return;
    useStore.getState().swapChat(sessionId, liveId);
    if (commandCenter) useStore.getState().focusChatOnWall(liveId, { keepLayout: true });
  }, [liveId, sessionId, commandCenter]);
  // A chat imported from another provider is read-only history (#2259): it carries on only as a new chat.
  const importedFrom = !computer && session?.imported ? session.imported : null;
  const remoteBlock = session?.claudeCodeSubagent ? 'This subagent runs inside its parent chat. Send your message there.'
    : computerBlock(computer) ?? (syncedHome ? syncedBlock(syncedHome) : importedFrom ? importedBlock(importedFrom) : null);
  const [continuing, setContinuing] = useState(false);
  /** Fork the copy into a chat of this computer, with the whole transcript, and open it where this one was. */
  const continueHere = async () => {
    if (continuing) return;
    setContinuing(true);
    const fork = await window.nekko.forkSession(sessionId).catch(() => null);
    // The copy has the starred folders; with none starred, the last folder used here, as any new chat.
    const last = fork && !fork.workspaceId && !fork.supportingWorkspaceIds?.length ? newChatFolders(useStore.getState())[0] : undefined;
    if (fork && last) await window.nekko.setSessionWorkspace(fork.id, last).catch(() => {});
    setContinuing(false);
    if (!fork) { useStore.getState().pushToast('error', importedFrom ? 'Could not copy this chat into a new one.' : 'Could not copy this chat to this computer.'); return; }
    await refreshSessions();
    if (commandCenter) useStore.getState().focusChatOnWall(fork.id, { keepLayout: true });
    else useStore.getState().openChatPane(fork.id);
  };
  const [liveConnectivity, setLiveConnectivity] = useState<import('@nekko-agent/shared').ConnectivityNotice[]>(() => rememberedConnectivityNotices(sessionId));
  useEffect(() => {
    const notices = rememberedConnectivityNotices(sessionId);
    setLiveConnectivity((current) => !current.length && !notices.length ? current : notices);
  }, [sessionId]);
  const claudeBackground = useClaudeBackgroundTasks(sessionId);
  // Seed the composer from whatever was parked for this chat, so an unsent
  // message survives a tab switch or a restart.
  // loadDraft parses the entire local draft store, including attachments.
  // Read one snapshot for all four initial fields, without retaining it in a hook.
  let initialDraft: ReturnType<typeof loadDraft> | undefined;
  const parkedDraft = () => initialDraft === undefined ? (initialDraft = loadDraft(sessionId)) : initialDraft;
  const [composer, setComposer] = useState<PromptDraft>(() => ({ text: parkedDraft()?.text ?? '' }));
  const draft = composer.text;
  const setDraft = useCallback((next: React.SetStateAction<string>) => {
    setComposer(prev => editPrompt(prev, typeof next === 'function' ? next(prev.text) : next));
  }, []);
  const pickSuggestion = (text: string) => setComposer(session?.id === sessionId && !session.incognito && useStore.getState().settings?.telemetry?.enabled
    ? acceptSuggestion(text) : { text });
  // Voice edits the draft as the next render will see it, so "Fix it. Nekko,
  // erase that" or "... Nekko, send it" acts on the text dictated a moment before.
  const voiceDraft = useRef(draft);
  voiceDraft.current = draft;
  const setVoiceDraft = (next: string) => { voiceDraft.current = next; setDraft(next); };
  const voiceSend = useRef<(text: string, admitted: () => void) => Promise<unknown>>(async () => false);
  // Attachments go with the voice send, so they are cleared once it really sent.
  const voiceSent = useRef<() => void>(() => {});
  // The chat whose Send waits for its last dictated words, then the chat to send.
  const voiceSendVisit = useRef(0);
  // Messages sent by voice. One said while Send waits is what that press sent: later words stay in the draft.
  const spokenSends = useRef(0);
  const [voiceDue, setVoiceDue] = useState<{ waiting: string | null; ready: { sessionId: string; visit: number } | null }>({ waiting: null, ready: null });
  const [voice] = useState(() => voiceComposer({ get: () => voiceDraft.current, set: setVoiceDraft, send: (text, admitted) => voiceSend.current(text, admitted), sent: () => voiceSent.current(), lastSent: () => latestSessionRef.current?.messages.filter((m) => m.role === 'user').at(-1)?.content.trim() ?? '' }));
  // Presentation only: never put a pending first prompt in the session cache or
  // clear its synced draft before the engine acknowledges the client message ID.
  const [starting, setStarting] = useState<{ sessionId: string; prompt: ChatMessage | null } | null>(null);
  const pending = starting?.sessionId === sessionId ? starting : null;
  const [streaming, setStreaming] = useState(false);
  // Mirrors for the long-lived agent-event listener, so a token does not set
  // state that is already set.
  const streamingRef = useRef(false);
  const thinkingRef = useRef(false);
  // The prompt sent from here until its turn saves it (agent-console/unsavedPrompt.ts).
  const [sentPrompt, setSentPrompt] = useState<ChatMessage | null>(null);
  useEffect(() => setSentPrompt(null), [sessionId]);
  /**
   * The reply that just finished, kept on screen until its persisted copy is in
   * `session`, then cleared in the same commit, so the end of a reply never
   * flashes the answer out and back in. While a turn runs the live reply comes
   * from liveRuns (see LiveTurn); this pane holds no copy of the stream.
   */
  const [held, setHeld] = useState<LiveRun | null>(null);
  const heldRef = useRef<LiveRun | null>(null);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  /**
   * The question the agent stopped to ask, when it has. Seeded from the host on
   * mount as well as from the event, so a question asked while this pane was
   * closed is still there when it opens.
   */
  const [question, setQuestion] = useState<AskRequest | null>(null);
  /** A `request_secret` call waiting on the chat's secret box (#2594). */
  const [secretAsk, setSecretAsk] = useState<SecretRequest | null>(null);
  const [ctx, setCtx] = useState<ContextBundle | null>(null);
  // Tokens this turn has produced that the last context bundle doesn't include
  // yet. Everything the agent writes (its reply, its tool calls, their results)
  // is replayed in the next request's prompt, so the window fills as the turn
  // runs; without this the gauge sat still for minutes and jumped at the end.
  // The produced count itself is read per frame from the live run (see
  // LiveMarks); these are the marks it is measured against.
  const [marks, setMarks] = useState<LiveMarks>({ ctxMark: 0, ctxTail: 0, outMark: 0 });
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const lastCtxRefresh = useRef(0);
  const [tps, setTps] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [atFiles, setAtFiles] = useState<IndexedFile[]>([]);
  const [cost, setCost] = useState(0);
  const [avoidedCosts, setAvoidedCosts] = useState<import('@nekko-agent/shared').AvoidedCosts>();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [reuseOffer, setReuseOffer] = useState<string | null>(null);
  const [savePrompt, setSavePrompt] = useState<{ kind: PromptSaveKind; body: string } | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachSection, setAttachSection] = useState<'prompts' | 'skills' | null>(null);
  const [attachInline, setAttachInline] = useState(false);
  const attachFlyTimer = useRef<number | null>(null);
  const [pendingImages, setPendingImages] = useState<string[]>(() => parkedDraft()?.images ?? []);
  const [pendingVideos, setPendingVideos] = useState<string[]>(() => parkedDraft()?.videos ?? []);
  // Files pasted or picked whose bytes the model will not read (a PDF, a photo
  // for a text-only model) still show in the strip, with the reason.
  const [attachmentNotes, setAttachmentNotes] = useState<Record<string, string>>({});
  // Files attached since the last send. The chat keeps every attached file as
  // context, but only these make a message worth sending on their own.
  const [freshPaths, setFreshPaths] = useState<string[]>(() => parkedDraft()?.paths ?? []);
  // Files the person added here just now: not a draft that came back or synced
  // from another device, so only these may open a question.
  const [addedPaths, setAddedPaths] = useState<string[]>([]);
  // The context panel toggle lives in the store so the ⌘\ shortcut and the
  // command palette's "Toggle context panel" act on this pane too.
  const ctxOpen = useStore((s) => s.contextPanelOpen);
  // The plan/sub-agent rail beside the transcript (see PlanRail). Whether there
  // is room for it depends on this pane, not on the window: the workbench splits,
  // so a viewport breakpoint would keep the rail open in a pane squeezed to a
  // third of a wide screen and drop it from a narrow window that has nothing
  // else on it.
  // Only the button opens it for a chat. Someone who was in Detailed keeps
  // Detailed's open-by-default; everyone else starts closed.
  const detailedSide = useWasDetailed();
  const planRailWanted = useStore((s) => s.planRailOpenBySession[sessionId] ?? (detailedSide && s.planRailOpen));
  const paneRef = useRef<HTMLDivElement>(null);
  const paneWidth = useElementWidth(paneRef, sessionId);
  // On the wall the plan sheet carries the Agent Monitor's sub-agents and task links, so the rail stays closed there.
  const wideEnoughForRail = paneWidth >= PLAN_RAIL_MIN_PANE && !(commandCenter && surface === 'full');
  const planRailOpen = planRailWanted && wideEnoughForRail;
  // A simulator this chat's agent started on opens the Simulator panel at the
  // top of the Agent Monitor, once per device (Simulators.tsx). The line above
  // the composer reopens it, or shows Simulator itself where there is no room.
  useSimulatorAutoOpen(sessionId);
  const showSimulator = (device: BootedSimulator) => {
    if (wideEnoughForRail && surface !== 'composer') useStore.getState().setPlanRail(sessionId, true);
    else if (device.canOpen) void window.nekko.simulatorsOpen?.(device.id).catch(() => {});
  };
  const planSteps = useMemo(() => { const p = planProgress(session?.agentPlan); return { done: p.done + p.skipped, total: p.total }; }, [session?.agentPlan]);
  // A small window (a cell on the Agent board wall, a sliver of a split)
  // folds the two control rows into one summary chip, so the transcript keeps
  // the room; the chip opens them again on demand.
  const compact = useElementCompact(paneRef) && surface !== 'composer';
  const [controlsOpen, setControlsOpen] = useState(false);
  const showControls = !compact || controlsOpen;
  // The armed skill lives in the store (per session) so the Context Inspector on
  // the right can show it and count its tokens while it's active.
  const activeSkills = useStore((s) => s.activeSkillsBySession[sessionId] ?? NO_SKILLS);
  const clearActiveSkills = () => useStore.getState().setActiveSkills(sessionId, []);
  // PRs referenced in this chat (for the header badge + inline cards).
  const prs = useStore((s) => s.prsBySession[sessionId] ?? NO_PRS);
  // Where this chat is working in git: the worktree, the branch, and the PR
  // that branch is going into. The same read the sidebar card makes (the host
  // caches it), so the header and the card never disagree.
  const git = useGitStatus(session ? `session:${session.id}` : undefined, session?.gitIsolation);
  // The photo viewer: the gallery it was opened from and where in it.
  const [viewer, setViewer] = useState<{ items: ChatImageItem[]; index: number } | null>(null);
  const setLightbox = useCallback((src: string | null) => setViewer(src ? { items: [{ src }], index: 0 } : null), []);
  // Whether this agent's command log drawer is out on the Agents wall.
  const logsOpen = useWallLogs((s) => s.sessionId === sessionId && !s.closing);
  // Right-click menu for a chat image (copy / save / link), placed at the pointer.
  const [imageMenu, setImageMenu] = useState<{ x: number; y: number; item: ChatImageItem } | null>(null);
  const [changeSummary, setChangeSummary] = useState({ files: 0, added: 0, removed: 0 });
  const [auditOpen, setAuditOpen] = useState(false);
  const [chatMenu, setChatMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
  const [doneSummary, setDoneSummary] = useState<string | null>(null);
  // What the model thinks the user will say next: the composer's ghost text.
  // Pinned to the reply it was written for (forId) so
  // a newer turn can't inherit stale suggestions.
  const [suggestions, setSuggestions] = useState<{ forId: string; next: string | null; options: string[] } | null>(null);
  // The in-chat GitHub star ask (spec/platform/github-star-ask.md), only in the
  // pane whose prompt reached the count, until the next send or a choice.
  const userPromptRef = useRef(false);
  const [starAsk, setStarAsk] = useState(false);
  const closeStarAsk = useCallback(() => setStarAsk(false), []);
  // The one-time repositories folder offer, in the chat a folder was added to.
  const repoFolderOffer = useStore((s) => (s.repoFolderOffer?.sessionId === sessionId ? s.repoFolderOffer.suggested : null));
  // A failed reply stays in the transcript with a retry, instead of vanishing
  // with the toast.
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const rejectedChatGptProvider = useRef<string | undefined>(undefined);
  // Who Claude Code signed in as from a Sign-in expired notice's Sign in again,
  // for the notice it was fixed on; a newer notice starts over (#3782).
  const [signedInAgain, setSignedInAgain] = useState<{ notice: string; who: string } | null>(null);
  // Seeded from the cached transcript when there is one, so a warm chat opens
  // with its model already chosen instead of settling a render later.
  // (A chat that is not cached waits for its own record, as it always has.)
  const [providerId, setProviderId] = useState<string | null>(() => {
    return session ? initialBrain(session).providerId : null;
  });
  const [modelId, setModelId] = useState<string | null>(() => {
    return session ? initialBrain(session).modelId : null;
  });
  useEffect(() => {
    const changed = (event: Event) => {
      const { id, session: fresh } = (event as CustomEvent<{id: string; session: Session}>).detail;
      if (id !== sessionId) return;
      putCachedSession(fresh); setSession(fresh);
      setProviderId(fresh.providerId ?? null); setModelId(fresh.autoModel ? AUTO_MODEL_ID : fresh.modelId ?? null);
    };
    window.addEventListener('nekko-session-brain', changed);
    return () => window.removeEventListener('nekko-session-brain', changed);
  }, [sessionId]);
  // A blank chat moved to another computer goes on in this same window (windowKeys.ts): take the
  // new chat up before it paints. The draft follows through hostDraft, the models through the provider.
  const [shownId, setShownId] = useState(sessionId);
  if (shownId !== sessionId) {
    const next = getCachedSession(sessionId) ?? null;
    const brain = initialBrain(next);
    setShownId(sessionId);
    setSessionState(next);
    setFetched(false);
    setProviderId(next ? brain.providerId : null);
    setModelId(next ? brain.modelId : null);
    setApproval(null);
    setQuestion(null);
    setSecretAsk(null);
    setErrorNotice(null);
  }
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [chatGptCatalogError, setChatGptCatalogError] = useState<{ providerId: string; error: string } | null>(null);
  // The user's own pick in this pane, which a re-list that cannot confirm it must not revoke.
  const pickedModel = useRef<{ sessionId: string; providerId: string; modelId: string } | null>(null);
  // Whether this pane's model list has come back yet, so the "pick a model"
  // nudge waits for the truth instead of flashing during the fetch.
  const [modelsLoaded, setModelsLoaded] = useState(false);
  // The model menu's open state lives here so the nudge below the transcript can
  // open the very picker it points at.
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const contextChangeNoticeEnabled = useStore(s => showContextChangeNotice(s.settings));
  const [contextChangeNotice, setContextChangeNotice] = useState<'model' | 'effort' | null>(null);
  const contextNoticeTrigger = useRef<HTMLElement | null>(null);
  const closeContextNotice = () => {
    setContextChangeNotice(null);
    requestAnimationFrame(() => contextNoticeTrigger.current?.focus());
  };
  // The "choose a model" tooltip is a one-shot nudge: opening the picker means
  // the point landed, so it retires for this chat instead of hanging around.
  const [modelHintDone, setModelHintDone] = useState(false);
  // The chat's saved model, when its provider's list came back without it (a
  // signed-out subscription, a local server with nothing loaded). Kept so the
  // chip can name what went missing instead of quietly reading "Choose a model".
  const [unavailableModel, setUnavailableModel] = useState<string | null>(null);
  const recentModels = useStore((s) => recentKeys(s));
  // Match the Agents row. The transcript also covers the first send before the summary refreshes.
  const openingRequest = useStore((s) => s.sessions.find((x) => x.id === sessionId)?.firstUserText);
  const codingChat = useMemo(() => isCodingRequest(openingRequest ?? session?.messages.find(m => m.role === 'user')?.content), [openingRequest, session?.messages]);
  // Live telemetry for the subtext under the chat: output tokens, elapsed
  // seconds, and a summary of the last completed reply.
  const [turnOut, setTurnOut] = useState(0);
  /**
   * What the reply now running has cost so far, at published list prices,
   * accumulated per step as the usage events arrive rather than read back from
   * the usage log after the turn ends. A long agentic turn is exactly when
   * someone wants to see the number moving. `turnCostMeasured` is what usage
   * events have reported; the chip adds an estimate for what has streamed since
   * (see LiveUsageChip).
   */
  const [turnCostMeasured, setTurnCostMeasured] = useState(0);
  /**
   * Prompt tokens of a step that has not reported usage yet, priced from the
   * context gauge's own count the instant the turn starts, so the figure is
   * never a zero that sits there while a large prompt is being processed.
   */
  const [pendingIn, setPendingIn] = useState(0);
  const [lastTurn, setLastTurn] = useState<{ out: number; tps: number; secs: number } | null>(null);
  // Keyboard state for the slash/@ menus: the highlighted row, and whether the
  // user dismissed the menu with Escape (typing re-opens it).
  const [menuSel, setMenuSel] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  // "Scroll to latest" pill: shown whenever the reader
  // has scrolled up.
  const [showJump, setShowJump] = useState(false);
  const showModel = useShown('model');
  const effortShown = useShown('effort');
  // Effort can move to the title bar (#4336): then only the active chat's
  // composer hands it there, and the composer leaves it out.
  const effortInTitleBar = usePlaceOf(EFFORT_SURFACE) === 'titlebar.end';
  const showEffort = effortShown && !effortInTitleBar;
  const chatIsActive = useStore((s) => s.activeSessionId === sessionId);
  const [titleBarEffortSlot, setTitleBarEffortSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!effortShown || !effortInTitleBar || !chatIsActive) { setTitleBarEffortSlot(null); return; }
    setTitleBarEffortSlot(document.getElementById('titlebar-effort-slot'));
  }, [effortShown, effortInTitleBar, chatIsActive]);
  const showContext = useShown('context');
  const showTools = useShown('tools');
  const showThinking = useShown('thinking');
  const showWorktree = useShown('worktree');
  const showLogs = useShown('logs');
  const showInternet = useShown('internet');
  const [, setLongDismissed] = useState(0);
  // Find in this chat. The bar sits over the transcript; each open mounts it
  // fresh (focused, empty), and closing it clears the highlights.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchEpoch, setSearchEpoch] = useState(0);
  const [searchSeed, setSearchSeed] = useState('');
  const openSearch = useCallback(() => {
    setSearchSeed('');
    setSearchOpen(true);
    setSearchEpoch((n) => n + 1);
  }, []);
  // Search chats opened this chat from a message match: open Find in this chat
  // on the words that matched, so the reader lands on them. Only a surface that
  // shows the transcript takes it; the wall's composer pane leaves it for its
  // transcript window.
  const findSeed = useStore((s) => (s.findSeed?.sessionId === sessionId ? s.findSeed : null));
  useEffect(() => {
    if (!findSeed || surface === 'composer') return;
    useStore.setState({ findSeed: null });
    setSearchSeed(findSeed.query);
    setSearchOpen(true);
    setSearchEpoch((n) => n + 1);
  }, [findSeed, surface]);
  const transcriptRef = useRef<VirtualTranscriptHandle>(null);
  const composerRef = useRef<MarkdownEditorElement>(null);
  const firstSendOrigin = useRef<ReturnType<typeof captureFirstSend>>(null);
  const firstSendMotion = useRef<ReturnType<typeof playFirstSend>>(undefined);
  const captureSendOrigin = () => {
    firstSendOrigin.current = captureFirstSend(paneRef.current, composerRef.current);
  };
  // A dragged composer height, or null to size to the draft. See COMPOSER_H_KEY.
  const [composerH, setComposerH] = useState<number | null>(readComposerHeight);
  const composerSectionRef = useRef<HTMLDivElement>(null);
  // The message box as a panel docked at the bottom (#4958), or today's card.
  const composerStyle = useComposerStyle();
  const panelState = useComposerPanel();
  // A chat open as a tab fills the page, so it is a chat page too (#4960); a window on the board is not.
  const asTab = commandCenter && useAgentsView() === 'tabs';
  const panelWanted = composerStyle === 'panel' && surface === 'full' && (!commandCenter || asTab) && !header && !readOnly;
  // A new chat's greeting keeps the card; `panel` below is the exact answer.
  const panelEarly = panelWanted && !cleanStartWanted;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const attachPanelRef = useRef<HTMLDivElement>(null);
  const attachSectionRowRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!attachMenuOpen) return;
    const place = () => {
      const panel = attachPanelRef.current;
      if (!panel) return;
      const { right, bottom } = panel.getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      // Flyout width (18rem), plus an edge gutter. Inside narrow windows,
      // expand inline instead of putting options off screen.
      setAttachInline(right + 19 * rem > window.innerWidth);
      panel.style.setProperty('--attach-space-above', `${Math.max(0, bottom - 8)}px`);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [attachMenuOpen]);
  useEffect(() => () => {
    if (attachFlyTimer.current !== null) clearTimeout(attachFlyTimer.current);
  }, []);
  const turnStart = useRef(0);
  // Milliseconds the model actually spent generating this turn's tokens, summed
  // over the reply's steps. Separate from `turnStart`, which is wall clock and
  // also covers prompt processing, tool runs, and approval waits, so dividing
  // tokens by it under-reports throughput (badly, on a tool-heavy turn).
  const turnDecodeMsRef = useRef(0);
  const turnOutRef = useRef(0);
  /**
   * Cost the provider has actually reported for this turn, summed per step.
   *
   * Kept apart from the estimate below because the two have different standing:
   * this is measured, that is a guess made while we wait for the measurement.
   */
  const turnCostRef = useRef(0);
  /**
   * The model this turn is actually running on, for pricing its usage events.
   * A ref because the agent-event listener is long-lived, and the model can be
   * resolved per send (Auto mode), so the state variable would price a turn at
   * whatever the picker shows now rather than at what ran.
   */
  const modelForCostRef = useRef<string | null>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) closeAttachMenu();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  // Track how many files the agent changed this chat (for the Changes button).
  useEffect(() => {
    let live = true;
    const load = () => window.nekko.listChanges(sessionId).then((c) => { if (live) setChangeSummary(summarizeChanges(c)); }).catch(() => {});
    const cancel = afterPaint(load);
    const off = window.nekko.onChangesUpdated((e) => { if (e.sessionId === sessionId) load(); });
    return () => { live = false; cancel(); off(); };
  }, [sessionId]);

  useEffect(() => onRunningChange?.(streaming), [streaming, onRunningChange]);

  /**
   * Pull a fresh context bundle and settle the live estimate against it.
   *
   * The agent loop appends each assistant message and tool result to the
   * session as it goes, so a mid-turn preview is real, not stale. Whatever
   * streams while the request is out stays counted (the bundle can't know about
   * it yet), which is why the mark is what had been produced when the request
   * went out rather than a reset: tokens that arrived during the round trip
   * would otherwise be dropped.
   */
  const refreshCtx = () => {
    const run = getLiveRun(sessionId);
    const mark = run ? producedTokens(run).context : marksRef.current.ctxTail;
    lastCtxRefresh.current = Date.now();
    window.nekko.previewContext(sessionId, [])
      .then((b) => {
        setCtx(b);
        setMarks((m) => ({ ...m, ctxMark: mark }));
      })
      .catch(() => setCtx(null));
  };

  const refreshCtxRef = useRef(refreshCtx);
  refreshCtxRef.current = refreshCtx;

  /** Refresh at most every CTX_REFRESH_MS, for the per-step mid-turn updates. */
  const refreshCtxThrottled = () => {
    if (Date.now() - lastCtxRefresh.current < CTX_REFRESH_MS) return;
    refreshCtx();
  };

  /** Seed provider/model from the session (or the global defaults). */
  const seedBrain = (s: Session | null) => {
    const brain = initialBrain(s);
    setProviderId(brain.providerId);
    setModelId(brain.modelId);
  };

  // Load the session. A cached copy (if any) is already on screen from the
  // first render; the host's copy replaces it when it arrives.
  useEffect(() => {
    const cached = getCachedSession(sessionId);
    let live = true;
    let stopLoad: (() => void) | undefined;
    // After the first paint: the frame (and a cached transcript) goes on
    // screen before any of this is even asked for.
    const cancel = afterPaint(() => {
      // A chat that no longer exists reads as null, so a failure means the engine.
      stopLoad = retryUntilAnswered((retried) => loadSession(sessionId).then((s) => {
        if (!live) return;
        setSession(s);
        setFetched(true);
        if (!cached) seedBrain(s);
        if (retried) refreshCtx();
      }));
      refreshCtx();
      useStore.getState().refreshSessionPrs(sessionId);
    });
    return () => { live = false; stopLoad?.(); cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // A saved copy, read while its computer was away (#5097): the live chat replaces it once that computer is back.
  const showingCopy = !!session?.savedCopy;
  const computerOnline = computer?.state === 'online';
  useEffect(() => {
    if (!showingCopy || !computerOnline) return;
    let live = true;
    loadSession(sessionId).then((s) => { if (live && s && !s.savedCopy) setSession(s); }).catch(() => {});
    return () => { live = false; };
  }, [showingCopy, computerOnline, sessionId]);

  // Whatever this pane shows is the freshest copy the renderer has, so the
  // cache follows it (optimistic messages included; the next load replaces them).
  useEffect(() => {
    if (session?.id === sessionId) putCachedSession(session);
  }, [session, sessionId]);

  // Models for this pane's provider (independent of other panes). A chat that
  // has never had a model picked is left unset on purpose: the nudge below the
  // transcript asks for a choice rather than guessing one.
  // Listed again when the catalog may have changed (a download landed, a
  // provider changed), so an open chat sees a new model without reopening.
  const activeProvider = providers.find((p) => p.id === providerId);
  const checkChatGptCatalog = !computer && !session?.offline && activeProvider?.kind === 'chatgpt' && activeProvider.enabled;
  const chatGptReconnectNeeded = chatGptCatalogError?.providerId === providerId
    && checkChatGptCatalog && isChatGptSignInRequired(activeProvider, chatGptCatalogError.error);
  const catalog = useModelCatalogVersion();
  const listedProvider = useRef<string | null>(null);
  useEffect(() => {
    setChatGptCatalogError(null);
    if (!providerId) { listedProvider.current = null; setModels([]); setModelsLoaded(false); setUnavailableModel(null); return; }
    // Only a new provider starts from "not loaded"; a refresh keeps the list it has meanwhile.
    const refresh = listedProvider.current === providerId;
    if (!refresh) setModelsLoaded(false);
    listedProvider.current = providerId;
    let live = true;
    const cancel = afterPaint(() => {
      const settle = (listed: ModelInfo[] | null) => {
        if (!live) return;
        // A refresh that failed or came back empty is no news: keep the list and the model.
        if (refresh && !listed?.length) return;
        setModels(listed ?? []);
        // Another computer's copy names a model of that computer: it isn't missing, it is there.
        if (copyOfAnother.current) { setUnavailableModel(null); setModelsLoaded(true); return; }
        const pick = pickedModel.current;
        const picked = pick?.sessionId === sessionId && pick.providerId === providerId ? pick.modelId : null;
        setModelId((cur) => {
          const next = reconcileModelAfterList(cur, listed, picked);
          setUnavailableModel(next.unavailable);
          return next.modelId;
        });
        setModelsLoaded(true);
      };
      if (checkChatGptCatalog) {
        const failed = (error?: string) => {
          if (!live) return;
          if (error === CHATGPT_SIGN_IN_REQUIRED) setChatGptCatalogError({ providerId, error });
          // Failure is not evidence that a model was removed. Keep the saved choice,
          // but never show another provider's model list after a switch.
          if (!refresh) { setModels([]); setUnavailableModel(null); }
          setModelsLoaded(true);
        };
        window.nekko.listModelsStatus(providerId).then((result) => {
          if (result.error) failed(result.error);
          else settle(result.models);
        }).catch(() => failed());
      } else {
        window.nekko.listModels(providerId).then(settle).catch(() => settle(null));
      }
    });
    return () => { live = false; cancel(); };
  }, [providerId, catalog, checkChatGptCatalog]);

  // Per-chat cost at the model's published API prices. Subscription chats are
  // priced too (listCost), so the composer can say what the chat is worth in
  // API terms rather than just "Subscription".
  useEffect(() => afterPaint(() => {
    window.nekko.getUsageSummary().then((u) => {
      const s = u.bySession[sessionId];
      setCost(s ? (s.listCost ?? s.cost ?? 0) : 0);
      setAvoidedCosts(u.bySessionAvoidedCosts?.[sessionId]);
    }).catch(() => { setCost(0); setAvoidedCosts(undefined); });
  }), [sessionId, session?.modelId, session?.messages.length, settings?.localCostBenchmark]);

  // Keep the sidebar's per-workspace context readout on the same number as the
  // composer's gauge: every included bundle item (system prompt, tools,
  // guidelines, memory, conversation) plus what the running turn has produced.
  // It used to count only the conversation, so the card read a few thousand
  // tokens under the gauge for the same chat. The unsent draft and an armed
  // skill stay out: they are not in the window until the message is sent.
  // Published whenever the bundle changes, plus a slow heartbeat while a turn
  // runs so the number creeps up between steps; cleared when the pane closes,
  // and the card falls back to its transcript estimate.
  //
  // Only a pane that draws the gauge publishes. The Agents view opens the
  // selected chat twice (its window, and again in the wall composer), and the
  // composer copy shows no gauge and drops a finished reply's tokens, so when
  // both wrote the last one won and the card read thousands under the gauge.
  // Leaving the composer out also stops it wiping the window's number when the
  // chat is deselected and the composer copy unmounts.
  const publishesContext = surface !== 'composer' && !readOnly;
  // A Claude Agent chat's gauge and card read Claude Code's own figures once
  // it has reported them for the picked model (see reportedClaudeCodeContext).
  const claudeCodeChat = providers.find((p) => p.id === providerId)?.kind === CLAUDE_CODE_PROVIDER_KIND;
  // An agent app (OpenCode, Hermes, ...) runs the chat over ACP: it keeps its own context and tools like Claude Code does.
  const agentAppProvider = providers.find((p) => p.id === providerId && p.kind === 'acp-agent');
  const workerName = claudeCodeChat ? 'Claude Code' : agentAppProvider?.label;
  // Code mode never applies on Claude Code: a chat that is on it, or moves to it, goes back to the tool list.
  useDropCodeModeOnClaudeAgent(useChatEngine(providerId), session, setSession, !readOnly);
  const claudeCodeContext = claudeCodeChat ? session?.claudeCodeContext : undefined;
  const agentAppContext = agentAppProvider ? session?.acpContext : undefined;
  const reportedCtx = useMemo(
    () => reportedClaudeCodeContext({ claudeCodeContext: claudeCodeContext ?? agentAppContext }, modelId ?? undefined),
    [claudeCodeContext, agentAppContext, modelId],
  );
  // Claude Code's `system/init` reports the specific version it resolved the
  // alias to. The chip prefers that over the generic alias so a plan chat
  // reads "Opus 4.7" instead of just "Opus", but only when the resolved entry
  // still matches the picker's current alias (switching alias clears the
  // older claim until the next init event comes in for the new one).
  const resolvedClaudeCodeModel = claudeCodeChat && claudeCodeContext?.model && claudeCodeContext.modelId === modelId
    ? claudeCodeContext.model
    : undefined;
  const latestReportedRef = useRef(reportedCtx);
  latestReportedRef.current = reportedCtx;
  const latestCtxRef = useRef(ctx);
  latestCtxRef.current = ctx;
  const latestSessionRef = useRef(session);
  latestSessionRef.current = session;
  // Older messages of a chat on another computer, a page at a time as the reader nears the first one.
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle');
  const readingEarlier = useRef(false);
  const loadEarlier = useCallback(async () => {
    const chat = latestSessionRef.current;
    const before = chat?.messages[0]?.id;
    if (!chat?.earlierPages || !chat.omittedMessages || !before || readingEarlier.current) return;
    readingEarlier.current = true;
    setEarlier('loading');
    try {
      const page = await window.nekko.getSessionPage(chat.id, before, EARLIER_PAGE);
      if (page && !page.messages.length) throw new Error('No earlier messages came back.');
      setSession((held) => (held?.id === chat.id ? withEarlier(held, page, before) : held));
      setEarlier('idle');
    } catch (e) {
      // The chat was cut or compacted over there: start again from its newest messages.
      if (messageGone(e)) {
        dropCachedSession(chat.id);
        const fresh = await loadSession(chat.id).catch(() => null);
        setSessionState((held) => (fresh && held?.id === chat.id ? fresh : held));
        setEarlier(fresh ? 'idle' : 'failed');
      } else setEarlier('failed');
    } finally {
      readingEarlier.current = false;
    }
  }, [setSession]);
  const earlierFailed = useRef(false);
  earlierFailed.current = earlier === 'failed';
  // Scrolling doesn't repeat a read that failed; the reader asks again.
  const onNearTop = useCallback(() => { if (!earlierFailed.current) void loadEarlier(); }, [loadEarlier]);
  const showWholeOutput = useCallback(async (result: ToolResult) => {
    const chat = latestSessionRef.current;
    const message = chat?.messages.find((m) => m.toolResult === result);
    if (!chat || !message) throw new Error('This output is no longer in the chat.');
    const output = await wholeOutput(chat.id, message.id);
    if (output === null) throw new Error('This output is no longer in the chat.');
    setSession((held) => held && { ...held, messages: held.messages.map((m) => (m.id === message.id && m.toolResult
      ? { ...m, toolResult: { ...m.toolResult, output, truncated: undefined, outputChars: undefined } } : m)) });
  }, [setSession]);
  const publishCtx = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!publishesContext) return;
    const publish = () => {
      const bundle = latestCtxRef.current;
      const reported = latestReportedRef.current;
      const run = getLiveRun(sessionId);
      if (reported) {
        // The gauge's own sum (useLiveContextTokens): Claude Code's figure plus the running turn.
        setSessionCtxEstimate(sessionId, reported.used + (run ? producedTokens(run).context : 0));
        return;
      }
      const base = bundle
        ? bundle.items.filter((i) => i.included).reduce((s, i) => s + i.tokens, 0)
        : estimateTranscriptTokens(latestSessionRef.current?.messages ?? []);
      const produced = run ? producedTokens(run).context : marksRef.current.ctxTail;
      const live = Math.max(0, produced - marksRef.current.ctxMark);
      setSessionCtxEstimate(sessionId, base + live);
    };
    publish();
    publishCtx.current = publish;
  }, [publishesContext, streaming, sessionId, ctx, marks, reportedCtx]);
  // While streaming, the estimate is republished every 4 s, only while the pane is on screen.
  useVisibleInterval(() => publishCtx.current?.(), publishesContext && streaming ? 4_000 : null);
  useEffect(() => {
    if (!publishesContext) return;
    return () => setSessionCtxEstimate(sessionId, null);
  }, [publishesContext, sessionId]);

  /**
   * Adopt a turn that was already running when this pane mounted.
   *
   * A pane that is not on screen may be unmounted, and a chat that is
   * mid-reply comes back to a fresh pane. The run itself never stopped
   * (liveRuns folds it for the whole app, and LiveTurn renders it from there),
   * so only this pane's own telemetry, the clock and the counts, is read back
   * here rather than waiting for the next event to say a turn is running.
   */
  useEffect(() => {
    const run = getLiveRun(sessionId);
    if (!run) return;
    turnStart.current = run.startedAt;
    turnOutRef.current = run.outputTokens;
    turnDecodeMsRef.current = run.decodeMs;
    setTurnOut(run.outputTokens);
    setTps(decodeRate(run.outputTokens, run.decodeMs));
    if (run.reasoningStartedAt) { thinkingRef.current = true; setThinking(true); }
    streamingRef.current = true;
    setStreaming(true);
    setMascotMood('thinking');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Anything this chat is already blocked on. The events below only reach a
  // mounted pane, so a question asked while you were on the board — or before
  // this pane was opened at all — would otherwise be invisible here.
  useEffect(() => {
    let live = true;
    const cancel = afterPaint(() => {
      window.nekko.pendingInput().then((pending) => {
        if (!live) return;
        const mine = pending[sessionId];
        if (mine?.question) setQuestion(mine.question);
        if (mine?.secret) setSecretAsk(mine.secret);
        if (mine?.approval) setApproval({ call: mine.approval.call, reason: mine.approval.reason, severity: mine.approval.severity, webTask: parseWebTaskAsk(mine.approval.webTask), systemPermission: parseSystemPermissionAsk(mine.approval.systemPermission) });
      }).catch(() => {});
    });
    return () => { live = false; cancel(); };
  }, [sessionId]);

  // Agent events for this session only. The streamed text itself is folded by
  // liveRuns and drawn by LiveTurn, once a frame; this listener only moves the
  // pane between states (running, blocked, done) and its per-step numbers, so
  // a token costs it nothing.
  useEffect(() => {
    const off = window.nekko.onAgentEvent((e: AgentEvent) => {
      if (e.sessionId !== sessionId) return;
      if (e.type === 'image_status') {
        void draftSync.current?.checkPhotoReceipt(async () => {
          if (isRemoteChat(sessionId)) return (await window.nekko.getSessionPage(sessionId, null, 1))?.clientMessageIds;
          return window.nekko.photoReceiptIds?.(sessionId);
        }).catch(() => {});
      }
      // A reply may start host-side (a queued follow-up, or a task-driven run):
      // reflect it as streaming even though this pane didn't call send().
      if (e.type === 'text' || e.type === 'reasoning' || e.type === 'tool_call' || e.type === 'image_status') {
        if (!streamingRef.current) {
          streamingRef.current = true;
          setStreaming(true);
          // A turn this pane did not start: nothing it produces is counted yet.
          setMarks({ ctxMark: 0, ctxTail: 0, outMark: 0 });
          // The host carried the chat on (after compacting it, say): the
          // failure that preceded it is no longer the chat's state.
          setErrorNotice(null);
        }
        if (!turnStart.current) { turnStart.current = Date.now(); setMascotMood('thinking'); }
      }
      switch (e.type) {
        case 'reasoning':
          if (!thinkingRef.current) { thinkingRef.current = true; setThinking(true); }
          break;
        case 'usage': {
          // Accumulate output tokens and decode time across the reply's steps, so
          // the rate is tokens over the time spent generating them: the same
          // figure the runtime reports, rather than tokens over the whole wait.
          turnOutRef.current += e.outputTokens;
          turnDecodeMsRef.current = accumulateDecodeMs(turnDecodeMsRef.current, e.outputTokens, e.outputMs);
          setTurnOut(turnOutRef.current);
          setTps(decodeRate(turnOutRef.current, turnDecodeMsRef.current));
          // Each step is priced as it lands, because the input tokens of a
          // multi-step turn are not one prompt counted once: every step resends
          // the transcript, and that is most of what a long turn costs.
          // Measured numbers for the step that just finished, so the estimate
          // that stood in for it is dropped rather than added to.
          turnCostRef.current += measuredUsageCost(modelForCostRef.current ?? undefined, e);
          setTurnCostMeasured(turnCostRef.current);
          setPendingIn(0);
          setMarks((m) => ({ ...m, outMark: producedTokens(getLiveRun(sessionId)).output }));
          break;
        }
        case 'tool_approval_required':
          setApproval({ call: e.call, reason: e.reason, severity: e.severity, webTask: parseWebTaskAsk(e.webTask), systemPermission: parseSystemPermissionAsk(e.systemPermission) });
          setMascotMood('thinking');
          break;
        case 'question':
          setErrorNotice(null);
          setQuestion(e.request);
          setMascotMood('thinking');
          break;
        case 'question_resolved':
          setQuestion((q) => (q?.callId === e.callId ? null : q));
          break;
        case 'secret_request':
          setErrorNotice(null);
          setSecretAsk(e.request);
          setMascotMood('thinking');
          break;
        case 'secret_resolved':
          setSecretAsk((s) => (s?.callId === e.callId ? null : s));
          break;
        case 'approval_resolved':
          setApproval((current) => approvalAfterResult(current, e.callId));
          break;
        case 'limit_reset':
          // nekkod is continuing the chat as asked, so the saved schedule is
          // spent; the notice goes when the resumed reply starts streaming.
          loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {});
          break;
        case 'tool_result':
          // Parallel work can finish while another tool is still waiting on us.
          setApproval((current) => approvalAfterResult(current, e.result.toolCallId));
          // The step just landed on disk, so the bundle can account for it (and
          // for the tool's output, which the renderer never sees in full).
          refreshCtxThrottled();
          break;
        case 'error':
          rejectedChatGptProvider.current = e.message === CHATGPT_SIGN_IN_REQUIRED ? e.providerId : undefined;
          userPromptRef.current = false;
          // The user's new message stopped this reply: the transcript says so, and nothing failed.
          if (e.interruptedByMessage) { endTurn(); break; }
          if (e.message !== 'Stopped') {
            const { providers, pushToast } = useStore.getState();
            const context = usageLimitToastContext(e, providers);
            const kind = providers.find((p) => p.id === (e.providerId ?? sessionNow.current?.providerId))?.kind;
            pushToast('error', describeInterruption(e.message || 'Something went wrong.', false, undefined, kind).reason, context && { context });
          }
          setErrorNotice(e.message || 'Something went wrong.');
          endTurn();
          break;
        case 'done':
          // A prompt sent from this pane got its reply: it counts, and the 10th
          // and 50th carry the GitHub star ask under them.
          if (userPromptRef.current) { userPromptRef.current = false; if (starAskAfterReply()) setStarAsk(true); }
          const settled = endTurn();
          refreshCtx();
          void requestSuggestions(settled);
          break;
        case 'session_meta':
          if (e.connectivityNotice) setLiveConnectivity((notices) => mergeConnectivityNotices(notices, [e.connectivityNotice!]));
          // The session record changed mid-turn (a new agent plan, or a fresh
          // title). The sidebar list is refreshed anyway, and it carries every
          // field of the chat but its transcript, so the record is updated from
          // it; only a changed transcript (the summary counts other messages
          // than this copy holds) is read back whole.
          void refreshSessionsSoon().then(() => {
            const summary = useStore.getState().sessions.find((x) => x.id === sessionId);
            const current = latestSessionRef.current;
            const merged = summary && current ? withSummaryFields(current, summary) : null;
            if (!merged) {
              loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {});
            } else if (merged !== current) {
              putCachedSession(merged);
              setSession(merged);
            }
          }).catch(() => { loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {}); });
          break;
      }
    });
    // The engine went away mid-turn (a crash or restart) and its replacement
    // has no such run: stop showing it as working and read back the reply it
    // marked interrupted on disk.
    const offOrphan = onRunOrphaned((id) => {
      if (id !== sessionId || !streamingRef.current) return;
      endTurn();
      loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {});
    });
    return () => { off(); offOrphan(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, setMascotMood]);

  const finalizingReply = useRef(false);
  const endTurn = () => {
    reportAgentWorking(sessionId, false);
    finalizingReply.current = true;
    streamingRef.current = false;
    setStreaming(false);
    // The turn is over. liveRuns has usually retired the run already (it hears
    // the event first); if this listener got there first it is retired here, so
    // the app-wide live copy never outlives the turn and a pane mounted later
    // does not show the same reply twice.
    const final = takeFinishedRun(sessionId) ?? getLiveRun(sessionId) ?? null;
    clearLiveRun(sessionId);
    takeFinishedRun(sessionId);
    heldRef.current = final;
    setHeld(final);
    // Until the bundle has been re-read, what the turn produced still counts.
    setMarks((m) => ({ ...m, ctxTail: producedTokens(final ?? undefined).context }));

    // Snapshot the reply's telemetry for the idle subtext (refs only, so this is
    // safe inside the long-lived agent-event listener closure).
    const secs = turnStart.current ? Math.round((Date.now() - turnStart.current) / 1000) : 0;
    if (turnOutRef.current > 0) {
      setLastTurn({ out: turnOutRef.current, tps: decodeRate(turnOutRef.current, turnDecodeMsRef.current), secs });
    }
    turnOutRef.current = 0;
    turnDecodeMsRef.current = 0;

    // Build a short completion summary from the tools used in this reply.
    const usedTools = final?.tools ?? [];
    if (usedTools.length > 0) {
      const unique = Array.from(new Set(usedTools.map((t) => t.name)));
      const hasEdit = unique.some((n) => n === 'edit_file' || n === 'write_file');
      const hasRead = unique.some((n) => n === 'read_file' || n === 'list_dir' || n === 'grep' || n === 'glob');
      const hasBash = unique.includes('bash');
      let summary = '';
      if (hasEdit) summary = 'Done updating those files.';
      else if (hasRead) summary = 'Done looking into that.';
      else if (hasBash) summary = 'Done running those commands.';
      else if (final?.text.trim()) summary = 'Done.';
      if (summary) {
        setDoneSummary(summary);
        setTimeout(() => setDoneSummary(null), 4000);
      }
    }

    setMascotMood('idle');
    turnStart.current = 0;

    // Hold the streamed reply on screen until its persisted copy is in state,
    // then clear the held copy in the same commit, so the end of a reply never
    // flashes the answer out and back in.
    const loaded = loadSession(sessionId);
    loaded.then((s) => {
      finalizingReply.current = false;
      setSession(s);
      if (heldRef.current === final) {
        heldRef.current = null;
        setHeld(null);
      }
    }).catch(() => { finalizingReply.current = false; });
    refreshSessions();
    // A reply may have created or updated a PR (e.g. `gh pr create`).
    useStore.getState().refreshSessionPrs(sessionId);
    // The transcript this turn ended with, for what else wants it (the suggestions), so it is read once.
    return loaded;
  };

  /**
   * Ask the model what the user might say next, then pin the answer to the
   * reply it was written for. Nice-to-have traffic: a provider hiccup, a
   * session with nothing to suggest from, or a malformed reply all just mean
   * no placeholder suggestion this turn.
   */
  const requestSuggestions = async (settled: Promise<Session | null>) => {
    try {
      // The transcript the turn's end already fetched; asking the host for it again, twice, was the rest of the cost.
      const before = await settled;
      const reply = before?.messages[before.messages.length - 1];
      if (!reply || reply.role !== 'assistant') return;
      const res = await window.nekko.suggestReplies(sessionId);
      if (!res) return;
      const options = followUpOptions(res.options, res.next);
      if (!options.length) return;
      // A turn that started while the call was in flight (a queued prompt, a
      // send from another pane) makes the suggestions stale; drop them. The pane's own
      // copy shows a prompt sent from anywhere here, and a run in flight shows the rest.
      const last = latestSessionRef.current?.messages.at(-1);
      if (streamingRef.current || getLiveRun(sessionId) || !last || last.role !== 'assistant' || last.id !== reply.id) return;
      setSuggestions({ forId: last.id, next: res.next, options });
    } catch {
      /* suggestions are nice-to-have */
    }
  };

  // The transcript follows the stream only while the reader is at the bottom
  // (VirtualTranscript owns that); scrolled up, new content offers the jump
  // pill instead of yanking them down on every token.
  const onPinnedChange = useCallback((pinned: boolean) => {
    setShowJump(!pinned);
  }, []);
  const onGrowWhileUnpinned = useCallback(() => setShowJump(true), []);

  // Ctrl/Cmd+F finds in one chat: the window that has focus. With focus
  // nowhere in a chat (e.g. after clicking transcript text or a title bar), it
  // goes to the wall's selected window, or the standalone full chat. Tiled wall
  // windows are all full chats, so surface alone cannot choose one. A legacy
  // composer-only pane hands Ctrl+F to the transcript window it drives.
  const paneShown = usePaneVisible();
  // A parked pane holds its animations; data-pane-hidden below is for the decor clock only (#712).
  useParkedAnimations(paneRef, paneShown);
  const searchTargetRef = useRef({ surface, selected, paneShown });
  searchTargetRef.current = { surface, selected, paneShown };
  useEffect(() => {
    const shown = () => {
      const pane = paneRef.current;
      return !!pane && pane.offsetParent !== null && searchTargetRef.current.paneShown && searchTargetRef.current.surface !== 'composer';
    };
    const onKey = (e: KeyboardEvent) => {
      if (!SHORTCUTS.findInChat.matches(e) || e.defaultPrevented || !shown()) return;
      const { surface: s, selected: sel } = searchTargetRef.current;
      const focusedPane = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-chat-surface]');
      const mine = focusedPane
        ? focusedPane === paneRef.current || (focusedPane.dataset.chatSurface === 'composer' && focusedPane.dataset.sessionId === sessionId)
        : sel ?? s === 'full';
      if (!mine) return;
      e.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessionId, openSearch]);
  // Finding in a chat of another computer reads the rest of it, a page at a time, while the search is open.
  const [searching, setSearching] = useState('');
  useEffect(() => {
    if (searching.trim() && session?.omittedMessages && earlier === 'idle') void loadEarlier();
  }, [searching, session?.omittedMessages, earlier, loadEarlier]);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    // Back to where typing goes, so closing search does not strand focus.
    paneRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
  }, []);
  const transcriptScroller = useCallback(() => paneRef.current?.querySelector<HTMLElement>('[data-transcript-scroll]') ?? null, []);

  // Pulled up past its end, or asked for in the command palette: read this chat again. A saved copy means its
  // computer could not be reached; the chat says so itself.
  const refreshThisChat = useCallback(async () => {
    try {
      const fresh = await loadSession(sessionId);
      if (!fresh) return false;
      setSession(fresh);
      useStore.getState().refreshSessionPrs(sessionId);
      return !fresh.savedCopy;
    } catch {
      useStore.getState().pushToast('error', tx('This chat could not be refreshed. Try again in a moment.'));
      return false;
    }
  }, [sessionId]);
  // The Nekko on the message box pulls the page shut after it.
  const nekko = useRef<ChatMascotHandle>(null);

  const jumpToLatest = () => {
    setShowJump(false);
    transcriptRef.current?.scrollToBottom('smooth');
  };

  // Grow the composer with its content. The editor is as tall as its text by
  // itself; this only sets its ceiling (half the pane, less the composer's own
  // controls, past which it scrolls) and, for a composer the user has sized,
  // its floor. Nothing here runs per keystroke: measuring and rewriting the
  // height on every key forced three layouts of the whole page per key, the
  // streaming transcript included. The ceiling follows the pane and the
  // composer's controls through a ResizeObserver, which reads after layout.
  const hasDraft = !!draft;
  // The plan floats over the transcript's foot (styles.css) instead of taking
  // a full-width row above the composer, so the conversation keeps scrolling
  // behind it. The transcript's bottom padding follows the plan's height
  // (`--chat-plan-clearance`) so its last row can still scroll clear. Only the
  // column's own children are watched: the plan mounting, folding or opening,
  // never the editor's text, so typing costs no layout here.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    const column = composerSectionRef.current?.querySelector<HTMLElement>(':scope > .composer-column');
    if (!pane || !column || surface !== 'full') return;
    let plan: HTMLElement | null = null;
    let clearance = '';
    const measure = () => {
      const next = plan ? `${Math.ceil(plan.getBoundingClientRect().height) + 16}px` : '';
      if (next === clearance) return;
      clearance = next;
      if (next) pane.style.setProperty('--chat-plan-clearance', next);
      else pane.style.removeProperty('--chat-plan-clearance');
    };
    const resize = new ResizeObserver(measure);
    const track = () => {
      const next = column.querySelector<HTMLElement>(':scope > .plan-sheet-dock');
      if (next === plan) return;
      if (plan) resize.unobserve(plan);
      plan = next;
      if (plan) resize.observe(plan);
      measure();
    };
    const children = new MutationObserver(track);
    children.observe(column, { childList: true });
    track();
    return () => { resize.disconnect(); children.disconnect(); pane.style.removeProperty('--chat-plan-clearance'); };
  }, [sessionId, surface, readOnly]);
  useLayoutEffect(() => {
    const el = composerRef.current;
    const pane = paneRef.current;
    const section = composerSectionRef.current;
    if (!el || !pane || !section || surface === 'composer') return;
    // A panel is sized as a whole (startPanelResize), not by its editor.
    if (panelEarly) {
      el.style.height = '';
      el.style.maxHeight = '';
      el.style.minHeight = '';
      return;
    }
    el.style.height = '';
    // Empty drafts already have their minimum height in CSS. Warm switching
    // should not force layout merely to rediscover that same empty-editor size.
    if (!draft && composerH === null) {
      el.style.maxHeight = '';
      el.style.minHeight = '';
      return;
    }
    // The shared wall composer uses flex sizing in CSS, including its editor.
    // Measuring and rewriting that height forces layout without affecting it.
    let fitted = '';
    const fit = () => {
      const chrome = section.getBoundingClientRect().height - el.getBoundingClientRect().height;
      const limit = Math.max(0, Math.min(window.innerHeight, pane.getBoundingClientRect().height) * 0.5 - chrome);
      const max = `${limit}px`;
      const min = composerH === null ? '' : `${Math.min(limit, composerH)}px`;
      if (fitted === max + min) return;
      fitted = max + min;
      el.style.maxHeight = max;
      el.style.minHeight = min;
      if (document.activeElement === el) revealEditorCaret(el);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    observer.observe(section);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDraft, composerH, surface, panelEarly]);

  /**
   * Drag the message box's top edge to trade room with the conversation: up
   * gives the box more room for a long prompt, down gives it back to the
   * transcript. Everything else in the composer (the controls, the attach row)
   * keeps its size, so only the text box grows, and the transcript is never
   * squeezed below TRANSCRIPT_MIN_H. Double-click the edge to go back to
   * growing with the draft.
   */
  const startComposerResize = (e: React.PointerEvent) => {
    const ta = composerRef.current;
    const pane = paneRef.current;
    const section = composerSectionRef.current;
    if (!ta || !pane || !section) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = ta.getBoundingClientRect().height;
    // Whatever in the composer is not the text box, which the drag cannot shrink.
    const chrome = section.getBoundingClientRect().height - startH;
    const maxH = Math.max(COMPOSER_MIN_H, Math.min(pane.getBoundingClientRect().height - chrome - TRANSCRIPT_MIN_H, Math.min(window.innerHeight, pane.getBoundingClientRect().height) * 0.5 - chrome));
    // Snap points: the default (content-fitted) size and full size.
    const defaultH = composerH === null ? startH : null;
    let latest: number | null = startH;
    const onMove = (ev: PointerEvent) => {
      const h = Math.round(Math.min(maxH, Math.max(COMPOSER_MIN_H, startH + (startY - ev.clientY))));
      latest = defaultH !== null && Math.abs(h - defaultH) <= COMPOSER_SNAP ? null : maxH - h <= COMPOSER_SNAP ? Math.round(maxH) : h;
      // Straight onto the editor while dragging: a React render of this whole
      // pane per pointer move was the cost. State takes it once, on release.
      ta.style.minHeight = latest === null ? '' : `${latest}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      setComposerH(latest);
      try {
        if (latest === null) window.localStorage.removeItem(COMPOSER_H_KEY);
        else window.localStorage.setItem(COMPOSER_H_KEY, String(latest));
      } catch { /* private mode */ }
    };
    document.body.style.cursor = 'row-resize';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const startPanelDrag = (e: React.PointerEvent) => {
    const box = composerSectionRef.current?.querySelector<HTMLElement>('.composer');
    const pane = paneRef.current;
    if (box && pane) startPanelResize(e, box, pane);
  };
  // Ctrl+` shows or hides the panel; typing in the chat while it is hidden brings it back.
  useEffect(() => {
    const pane = paneRef.current;
    if (!panelEarly || !pane) return;
    return listenForPanelKeys(pane, () => composerRef.current?.focus());
  }, [panelEarly]);
  const resetComposerHeight = () => {
    setComposerH(null);
    try { window.localStorage.removeItem(COMPOSER_H_KEY); } catch { /* private mode */ }
  };

  // --- Draft persistence ---
  const latestDraft = useRef<LiveDraft>({ text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths });
  const draftSync = useRef<ReturnType<typeof attachHostDraft> | null>(null);
  const editableComposer = !readOnly && surface !== 'transcript';
  const hostDraftAllowed = session?.id === sessionId ? !session.incognito && !session.syncOff : undefined;
  const applyComposerDraft = useCallback((next: LiveDraft) => {
    latestDraft.current = next;
    voiceDraft.current = next.text;
    setComposer(prev => prev.text === next.text ? prev : { text: next.text });
    setPendingImages((current) => restoredDraftImages(current, next.images));
    setPendingVideos((current) => restoredDraftImages(current, next.videos));
    setFreshPaths((current) => restoredDraftImages(current, next.paths));
  }, []);
  // This runs before attach, so the incoming layout pass can't save its old
  // render over the snapshot that attach just restored.
  useLayoutEffect(() => {
    const current = draftSync.current;
    if (!editableComposer || !current) return;
    const next = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
    latestDraft.current = next;
    current.update(next);
  }, [sessionId, draft, pendingImages, pendingVideos, freshPaths, editableComposer]);

  useLayoutEffect(() => {
    if (!editableComposer) return;
    const current = attachHostDraft(sessionId, applyComposerDraft);
    draftSync.current = current;
    const flush = () => current.flush();
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      draftSync.current = null;
      current.detach(applyComposerDraft);
    };
  }, [sessionId, editableComposer, applyComposerDraft]);

  useLayoutEffect(() => {
    if (!editableComposer) return;
    draftSync.current?.videoDraft(session?.id === sessionId && session.chatType === 'video');
    draftSync.current?.allowedOnHost(hostDraftAllowed, false);
    // The words on this computer are already in the box: asking the host for its copy waits for their frame (#1998).
    return afterPaint(() => draftSync.current?.refresh());
  }, [sessionId, editableComposer, hostDraftAllowed, session?.chatType]);

  // A response can be lost or arrive after this pane is closed. On reopen,
  // the saved receipt clears the still-parked copy, not a different draft.
  useLayoutEffect(() => {
    if (session?.id === sessionId) draftSync.current?.confirmFirstSend(session.clientMessageIds);
  }, [sessionId, session?.id, session?.clientMessageIds, editableComposer]);

  const draftFocused = editableComposer && paneShown && selected !== false;
  useEffect(() => {
    if (!draftFocused) return;
    const pane = paneRef.current;
    const refresh = () => draftSync.current?.refresh();
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && pane?.contains(event.relatedTarget))) refresh();
    };
    const cancel = afterPaint(refresh);
    pane?.addEventListener('focusin', onFocusIn);
    window.addEventListener('focus', refresh);
    return () => {
      cancel();
      pane?.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focus', refresh);
    };
  }, [sessionId, draftFocused]);

  const clearSentDraft = (sent: LiveDraft, next: LiveDraft = { text: '', images: [], videos: [], paths: [] }) => {
    const current = latestDraft.current;
    // A send can wait for queue admission or a model pick. Keep newer edits.
    if (current.text !== sent.text || current.images !== sent.images || current.videos !== sent.videos || current.paths !== sent.paths) return;
    applyComposerDraft(next);
    setAttachmentNotes({});
    draftSync.current?.update(next, sent);
    draftSync.current?.flush();
  };

  // Text and images handed over from another chat (Split here) land in this
  // composer once, on top of anything already parked for it.
  const composerSeed = useStore((s) => (s.composerSeed?.sessionId === sessionId ? s.composerSeed : null));
  useEffect(() => {
    if (!composerSeed || readOnly || surface === 'transcript') return;
    useStore.setState({ composerSeed: null });
    setDraft((d) => (d.trim() ? `${d}\n\n${composerSeed.text}` : composerSeed.text));
    if (composerSeed.images.length) setPendingImages((cur) => [...cur, ...composerSeed.images.filter((i) => !cur.includes(i))]);
  }, [composerSeed, readOnly, surface]);

  // Mirror the draft into the store so the Context Inspector on the right
  // counts what you're typing. Trailing by DRAFT_MIRROR_MS, so a keystroke
  // re-renders the composer and not every store subscriber; a cleared draft
  // (just sent) goes through at once so it is never counted twice.
  useEffect(() => {
    if (surface === 'transcript') return;
    if (!draft) {
      useStore.getState().setSessionDraft(sessionId, draft);
      return;
    }
    const t = setTimeout(() => useStore.getState().setSessionDraft(sessionId, draft), DRAFT_MIRROR_MS);
    return () => clearTimeout(t);
  }, [sessionId, draft, surface]);

  // Focus the composer when a chat opens so you can start typing straight away,
  // caret after any restored draft. Runs once per chat, and never steals focus
  // from something else you're already typing in.

  // `prompted`: someone sent this from here, so a finished reply counts toward the GitHub star ask.
  const beginTurn = (prompted = false) => {
    userPromptRef.current = prompted;
    setStarAsk(false);
    reportAgentWorking(sessionId, true);
    streamingRef.current = true;
    setStreaming(true);
    // Whatever was held from the last reply is about to be replaced.
    heldRef.current = null;
    setHeld(null);
    thinkingRef.current = false;
    setThinking(false);
    setDoneSummary(null);
    setErrorNotice(null);
    // The reply they suggested against is about to be replaced.
    setSuggestions(null);
    turnStart.current = Date.now();
    turnOutRef.current = 0;
    turnDecodeMsRef.current = 0;
    turnCostRef.current = 0;
    setTurnCostMeasured(0);
    setPendingIn((ctx?.items ?? []).filter((i) => i.included).reduce((n, i) => n + i.tokens, 0));
    setMarks({ ctxMark: 0, ctxTail: 0, outMark: 0 });
    setTurnOut(0);
    setTps(0);
    setMascotMood('thinking');
    // Sending pins the reader to the bottom for the reply.
    setShowJump(false);
    transcriptRef.current?.scrollToBottom();
  };

  // This chat's Auto profile: how hard Auto leans on capability (Cheap / Normal
  // / Quality). Per-chat, because a throwaway question and a refactor rarely
  // want the same spend.
  const autoQuality: AutoQuality = session?.autoQuality ?? 'normal';
  // Opt-in per chat: when this provider is spent, Auto may run the turn on an
  // equivalent model elsewhere. Never in offline chats, which must stay local.
  const autoSwitch = fusionEnabled(session);

  const summaryType = useStore((st) => st.sessions.find((x) => x.id === sessionId)?.chatType);
  const videoMode = (session ? session.chatType : summaryType) === 'video';
  // Earlier photos go to the model with every turn, so they count as much as the ones being sent.
  const chatHasPhotos = (!videoMode && pendingImages.length > 0) || !!session?.messages.some((m) => m.role === 'user' && m.images?.length);

  /**
   * Resolve Fusion against a prompt, with the reasoning for the chip. Across
   * every provider when the chat may switch; otherwise the same Approach and
   * model list on this chat's provider alone (#4527).
   */
  const autoPickFor = (text: string, cross = crossModels, load?: Record<string, number>, photos = chatHasPhotos): AutoProviderPick | null => {
    const favSet = new Set(settings?.favoriteModels ?? []);
    const legacy = () => {
      const favs = new Set(models.filter((m) => favSet.has(`${providerId}::${m.id}`)).map((m) => m.id));
      // Never reach for a model the plan can't serve right now: picking a
      // capped model is a turn that fails on send rather than a smarter choice.
      const pick = pickAutoModel(runnableModels, text, { quality: autoQuality, preferred: favs, tierOverrides: settings?.fusion?.modelTiers });
      return pick ? { ...pick, providerId: providerId ?? '', providerLabel: activeProvider?.label ?? providerId ?? '', switched: false } : null;
    };
    if (!providerId) return legacy();
    const pools = autoSwitch ? buildPools(cross) : activeProvider?.enabled && (!session?.cloudOnly || cloudProviderAllowed(activeProvider)) && (!session?.offline || !cloudProviderAllowed(activeProvider)) && homePool ? [{ ...homePool }] : [];
    const excluded = new Set(settings?.fusion?.excluded?.lead ?? []);
    if (load) for (const pool of pools) {
      const key = pool.subscriptionKey;
      if (key && Object.hasOwn(load, key)) pool.activeSubscriptionChats = load[key];
    }
    const fused = pickAcrossProviders(pools, text, {
      quality: autoQuality,
      preferred: favSet,
      homeProviderId: providerId,
      switchOnCapacity: true,
      strategy: fusionStrategy(settings?.fusion),
      tierOverrides: settings?.fusion?.modelTiers,
      lead: autoSwitch ? fusionLead(settings?.fusion) : undefined,
      excluded,
      primary: session?.fusionPrimary,
      photos,
    });
    // A provider whose models have no tier yet (a custom server) still answers on its own provider.
    return fused ?? (autoSwitch || !pools.length || (session?.fusionPrimary && excluded.size) ? null : legacy());
  };

  // Read account counts only when dispatching a Fusion turn, not on renders or
  // token events. Quota comes from the existing cached limits hooks.
  const autoPickForSend = async (text: string, photos = chatHasPhotos): Promise<AutoProviderPick | null> => {
    const cross = await ensureCrossModels();
    const hasSubscription = providers.some((p) => p.enabled && subscriptionKeyFor(p) && (autoSwitch || p.id === providerId));
    const load = hasSubscription && !session?.incognito
      ? await window.nekko.subscriptionLoad?.(sessionId).catch(() => undefined) : undefined;
    return autoPickFor(text, cross, load, photos);
  };

  // The provider + concrete model this turn will run on: the picked ones, or,
  // in Auto mode - the best available for the prompt (favorites break ties).
  const resolveBrain = (text: string, pick?: AutoProviderPick | null): { providerId: string; modelId: string } | null => {
    if (modelId !== AUTO_MODEL_ID) return providerId && modelId ? { providerId, modelId } : null;
    const p = pick === undefined ? autoPickFor(text) : pick;
    return p && p.providerId ? { providerId: p.providerId, modelId: p.modelId } : null;
  };

  /**
   * The provider + model this turn will run on, or null after saying what's
   * missing. Sending used to fail silently here, which read as "the send button
   * is broken": the most common way in was switching tabs, since the workbench
   * unmounts a pane and the rebuilt one can land on a provider with no models.
   */
  const requireBrain = (text: string, pick?: AutoProviderPick | null): { providerId: string; modelId: string } | null => {
    const toast = (message: string) => useStore.getState().pushToast('error', message);
    if (!providerId) {
      toast(providers.length === 0
        ? 'Add a model provider in Models first.'
        : 'This chat is still loading its model, try again in a moment.');
      return null;
    }
    const resolved = resolveBrain(text, pick);
    if (!resolved) {
      if (showChatGptReconnect) return null;
      const label = providers.find((p) => p.id === providerId)?.label ?? 'this provider';
      toast(models.length === 0
        ? `No models available from ${label}. Start it, or pick another model below the chat.`
        : 'Pick a model below the chat first.');
      // Open the picker rather than leaving them to hunt for it.
      setModelMenuOpen(true);
      return null;
    }
    // Remembered here rather than at each call site: every turn goes through
    // this gate, so this is the one place that always knows what will run.
    modelForCostRef.current = resolved.modelId;
    return resolved;
  };

  /** One image-chat turn: the prompt goes to the chat's image model, the picture comes back as the reply. */
  const [checkingImage, setCheckingImage] = useState(false);
  const foldingPhoto = useRef<AbortController | null>(null);
  const imageInFlight = useRef(false);
  const sendImage = async (prompt: string, fromDraft: boolean, admitted?: () => void, again?: PictureVersion): Promise<boolean> => {
    if (imageInFlight.current) return false;
    imageInFlight.current = true;
    try { return await runImage(prompt, fromDraft, admitted, again); }
    finally { imageInFlight.current = false; }
  };
  const runImage = async (prompt: string, fromDraft: boolean, admitted?: () => void, again?: PictureVersion): Promise<boolean> => {
    if (!session) return false;
    if (remoteBlock) {
      useStore.getState().pushToast('error', `${remoteBlock}.`);
      return false;
    }
    const excess = excessPhotos(again ? again.from : fromDraft ? pendingImages : []);
    if (excess) {
      useStore.getState().pushToast('info', tx('Remove photos before sending. Number to remove: {n}', { n: excess }));
      return false;
    }
    await awaitStage(sessionId);
    const committed = await stageSettings(sessionId);
    if (!committed || committed.chatType !== 'image') throw new Error('Choose an image chat before generating an image.');
    const kept = { ...DEFAULT_IMAGE_CHAT_PARAMS, ...committed.imageParams };
    // Again repeats the picture's own settings with a fresh seed; the chat's come back after.
    let params = again?.meta
      ? { ...kept, modelId: again.meta.modelId, steps: again.meta.steps, cfgScale: again.meta.cfgScale, seed: -1, ...againSize(again.meta) }
      : kept;
    if (!params.modelId) {
      useStore.getState().pushToast('error', tx('Pick an image model below the chat first.'));
      return false;
    }
    // Photos in the composer mean edit (decision 0067); a typed prompt alone means create.
    const sentDraft = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
    let images = again ? again.from : fromDraft ? pendingImages : [];
    let size: { width: number; height: number } | undefined;
    // The mode stays put until the picture starts.
    setCheckingImage(true);
    try {
      const [runtime, own] = await Promise.all([
        window.nekko.engineStatus(),
        window.nekko.engineImageCompanions(params.modelId),
      ]);
      if (again && (!own?.ready || (images.length && !own.capabilities?.some(c => c === 'edit' || c === 'video')))) {
        useStore.getState().pushToast('error', 'Again needs the original model. Restore it in Model Server and try again.');
        return false;
      }
      let setup = own;
      // A photo the chat's model cannot change goes to one here that can, for this turn (the stage says so);
      // with none, offer one rather than ignore the photo.
      if (images.length && !own?.capabilities?.some((c) => c === 'edit' || c === 'video')) {
        const library = await readPictureModels();
        const choice = editChoice(params.modelId, library.models, { ...library.statuses, [params.modelId]: own });
        if (choice.kind === 'none') {
          setEditOffer(true);
          return false;
        }
        if (choice.kind === 'switched') {
          await ensureRecommendedOffload(choice.model).catch(() => false);
          params = switchedParams(params, own, choice);
          setup = choice.status;
        }
      }
      if (!runtime.diffusionInstall?.binPath || (setup && !setup.ready)) {
        useStore.getState().pushToast('info', !runtime.diffusionInstall?.binPath
          ? 'Install the image generator using the setup button below. Your prompt is kept here.'
          : 'This model needs supporting files before it can create images. Click Finish image setup below. Your prompt is kept here.');
        return false;
      }
      // A video model takes a photo as its first frame.
      const can = setup?.capabilities ?? [];
      if (!images.length && setup && !can.includes('create') && !can.includes('video')) {
        useStore.getState().pushToast('info', tx('This model only changes photos. Add a photo to edit, or pick a model that makes new pictures. Your prompt is kept here.'));
        return false;
      }
      // A video model animates the first photo: the clip takes its shape, and only it is sent.
      if (images.length > 1 && can.includes('video')) {
        useStore.getState().pushToast('info', tx('A clip starts from one photo; the first is used.'));
        images = images.slice(0, 1);
      }
      // Again is made at the size the picture was, whatever the chat's shape is now.
      if (images.length) size = again?.meta ? againSize(again.meta) : editSize(await photoSize(images[0]), params);
    } catch {
      useStore.getState().pushToast('error', tx('Could not check image setup. Try again or open Model Server.'));
      return false;
    } finally {
      setCheckingImage(false);
    }
    captureSendOrigin();
    // Park the full draft before any fold write. A renderer reload cannot run a catch handler.
    const supportsOnce = await window.nekko.photoReceipts?.();
    const receipts = fromDraft && supportsOnce;
    const clientMessageId = receipts ? draftSync.current?.prepareFirstSend(sentDraft, newClientMessageId(), true) : undefined;
    if (fromDraft && !receipts) draftSync.current?.flush();
    setEditOffer(false);
    // The stage folds and its frame goes where the picture will be.
    const folds = fromDraft && configurationsOpen;
    const flight = folds ? captureFlight(paneRef.current?.querySelector('[data-stage-frame]')) : null;
    beginTurn(true);
    setPictureId(null);
    setSession((prev) => prev ? { ...prev, imageParams: params, ...(folds ? { configurationsOpen: false } : {}), messages: [...prev.messages, { id: 'tmp', role: 'user', content: prompt, createdAt: Date.now(), ...(images.length ? { images } : {}) }] } : prev);
    admitted?.();
    playFlight(flight, () => paneRef.current?.querySelector('[data-live-picture]') ?? null);
    // Saved before the turn, which saves the whole chat when it ends.
    if (folds) {
      const fold = new AbortController();
      foldingPhoto.current = fold;
      await window.nekko.setSessionOptions(sessionId, { configurationsOpen: false }).catch(() => null);
      foldingPhoto.current = null;
      if (fold.signal.aborted) {
        endTurn();
        return false;
      }
    }
    // A clip's length stays with the chat: a picture has none.
    const { videoFrames: _length, ...picture } = params;
    try {
      const result = await window.nekko.generateImageTurn({ sessionId, prompt, ...(clientMessageId ? { clientMessageId } : {}), params: { ...picture, modelId: params.modelId as string }, ...(supportsOnce || params !== kept ? { once: true } : {}), ...(images.length ? { images, size } : {}) });
      // An accepted retry emits no second event stream. Reload its saved reply.
      if (result?.duplicate && paneRef.current?.dataset.sessionId === sessionId) endTurn();
      if (fromDraft) clearSentDraft(sentDraft, { ...sentDraft, text: '', images: [] });
    } catch (e) {
      // No successful admission: leave the original draft and any newer edits intact.
      if (String(e).includes('Invalid image request: once')) throw new Error('Update Nekko Agent on the computer to use Again or a different model for one picture.');
      throw e;
    } finally {
      // Only the daemon owns one-off settings. Refresh the view without writing any snapshot back.
      if (params !== kept) {
        const saved = await window.nekko.getSession(sessionId).catch(() => null);
        if (saved) setSession((prev) => prev?.id === sessionId ? { ...prev, imageParams: saved.imageParams, modelId: saved.modelId } : prev);
      }
    }
    return true;
  };

  /**
   * One voice-chat turn: Voice over puts a spoken script on the attached video; Edit cleans up the attached recording; Narrate reads the typed text (or the attached text and
   * markdown files) aloud with the computer's voices; the recording comes back
   * as the reply. The other tasks are refused until a voice model can run them.
   */
  const sendNarration = async (override: string | undefined, admitted?: () => void): Promise<boolean> => {
    if (!session) return false;
    const params = voiceParamsOf(session);
    if (!RUNNABLE_VOICE_TASKS.has(params.task)) {
      useStore.getState().pushToast('info', voiceTaskNotYet(VOICE_TASKS.find((t) => t.value === params.task)?.label ?? 'This task'));
      return false;
    }
    if (params.task === 'convert') {
      // Convert changes the voice in the attached recording or video into the chosen voice.
      const source = convertSource(override === undefined ? sendablePaths : []);
      if ('error' in source) { useStore.getState().pushToast('info', source.error); return false; }
      if (!isConvertTarget(params.voiceId)) { useStore.getState().pushToast('info', tx('Pick the voice to convert to first.')); return false; }
      const sentDraft = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
      captureSendOrigin();
      if (override === undefined) clearSentDraft(sentDraft);
      beginTurn(true);
      setSession((prev) => prev ? { ...prev, messages: [...prev.messages, { id: 'tmp', role: 'user', content: `Convert ${convertFileName(source.path)}`, createdAt: Date.now() }] } : prev);
      admitted?.();
      await window.nekko.convertTurn({ sessionId, path: source.path, params });
      return true;
    }
    if (params.task === 'transcribe') {
      // Transcribe reads the first recording or video attached; typed words are not a request it can act on yet.
      const [media] = mediaPathsOf(sendablePaths);
      if (!media) {
        useStore.getState().pushToast('info', tx('Attach a recording or a video to transcribe.'));
        return false;
      }
      if ((override ?? draft).trim()) useStore.getState().pushToast('info', tx('Transcribe makes the transcript. Asking about it comes next, so your words were not used.'));
      const sentDraft = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
      captureSendOrigin();
      if (override === undefined) clearSentDraft(sentDraft);
      beginTurn(true);
      setSession((prev) => prev ? { ...prev, messages: [...prev.messages, { id: 'tmp', role: 'user', content: `Transcribe ${media.split(/[\\/]/).pop()}`, createdAt: Date.now() }] } : prev);
      admitted?.();
      await window.nekko.transcribeTurn({ sessionId, path: media, params });
      return true;
    }
    if (params.task === 'voiceover') {
      // Voice over puts a spoken script on the first video (or recording) attached; the typed words are the script, the brief or a translation note, by the Script setting.
      const [path] = mediaPathsOf(sendablePaths);
      if (!path) {
        useStore.getState().pushToast('info', tx('Attach a video to put a voice over on.'));
        return false;
      }
      const prompt = (override ?? draft).trim();
      const sentOver = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
      captureSendOrigin();
      if (override === undefined) clearSentDraft(sentOver);
      beginTurn(true);
      setSession((prev) => prev ? { ...prev, messages: [...prev.messages, { id: 'tmp', role: 'user', content: prompt ? `${prompt}\n\n${path.split(/[\\/]/).pop()}` : `Voice over ${path.split(/[\\/]/).pop()}`, createdAt: Date.now() }] } : prev);
      admitted?.();
      const voiceOverParams = params.script === 'translate' && params.voiceLanguage === 'auto' ? { ...params, voiceLanguage: 'en' } : params;
      await window.nekko.voiceOverTurn({ sessionId, path, ...(prompt ? { prompt } : {}), params: voiceOverParams });
      return true;
    }
    if (params.task === 'edit') {
      const path = sendablePaths.find(isRecording);
      if (!path) {
        useStore.getState().pushToast('info', tx('Attach a recording (audio or video) to edit.'));
        return false;
      }
      const prompt = (override ?? draft).trim();
      const sentEdit = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
      captureSendOrigin();
      if (override === undefined) clearSentDraft(sentEdit);
      beginTurn(true);
      setSession((prev) => prev ? { ...prev, messages: [...prev.messages, { id: 'tmp', role: 'user', content: prompt ? `${prompt}\n\n${path.split(/[\\/]/).pop()}` : `Edit ${path.split(/[\\/]/).pop()}`, createdAt: Date.now() }] } : prev);
      admitted?.();
      await window.nekko.editRecordingTurn({ sessionId, path, ...(prompt ? { prompt } : {}), params });
      return true;
    }
    let script = (override ?? draft).trim();
    const files = override === undefined ? sendablePaths.filter((p) => SCRIPT_FILE.test(p)) : [];
    if (!script && files.length) {
      try {
        const read = await Promise.all(files.map((p) => window.nekko.readFile(p)));
        script = read.map((f) => f.content.trim()).filter(Boolean).join('\n\n');
      } catch (e) {
        useStore.getState().pushToast('error', tx('Could not read that file: {error}', { error: String((e as Error).message ?? e) }));
        return false;
      }
    }
    if (!script) {
      useStore.getState().pushToast('info', tx('Type what to read aloud, or attach a text or markdown file.'));
      return false;
    }
    const sentDraft = { text: draft, images: pendingImages, videos: pendingVideos, paths: freshPaths };
    captureSendOrigin();
    if (override === undefined) clearSentDraft(sentDraft);
    beginTurn(true);
    setSession((prev) => prev ? { ...prev, messages: [...prev.messages, { id: 'tmp', role: 'user', content: script, createdAt: Date.now() }] } : prev);
    admitted?.();
    await window.nekko.narrateTurn({ sessionId, script, params });
    return true;
  };

  /**
   * Sends the draft, or `override` instead of it. False when a gate refused it (voice puts the text back then).
   * `admitted` fires once the turn has begun or been queued; the returned promise settles only when the turn ends.
   */
  const refuseSwitchedFrame = () => {
    if (videoMode || !pendingImages.length || !hasLocalFrames(sessionId)) return false;
    useStore.getState().pushToast('info', 'This first frame is private. Return to Video, or remove and reattach it to share it here.');
    return true;
  };
  const send = async (override?: string, source?: PromptSource, admitted?: () => void): Promise<boolean | undefined> => {
    if (recoveryAttempts.has(sessionId) || refuseSwitchedFrame()) return false;
    if (override !== undefined && videoMode && pendingImages.length) {
      useStore.getState().pushToast('info', 'Use Send in the composer to animate a private first frame.');
      return false;
    }
    // Saved prompts still staged in the `/` menu go into the box first; that is the whole send.
    if (override === undefined && stagedBeforeSend({ touched: slashTouched, picks: slashPicks }) === 'apply') { finishSlash(); return false; }
    // The first send ends the first chat's coach for good (a refused send is rare enough to cost it too).
    if (firstChatCoachRef.current) closeFirstChatCoach();
    if (voiceMode) {
      try { return await sendNarration(override, admitted); }
      catch (e) { turnFailed(e); return false; }
    }
    // Private frames have no host draft to restore, even in an established chat.
    const firstDraft = override === undefined && !imageMode && ((videoMode && pendingImages.length > 0)
      || (session?.messages.length === 0 && !session.omittedMessages));
    if (pending || (firstDraft && firstDraftAttempts.has(sessionId))) return false;
    if (firstDraft) firstDraftAttempts.add(sessionId);
    const attempt = override === undefined && !imageMode && !streamingRef.current ? {
      sessionId,
      prompt: firstDraft ? {
        id: 'tmp', role: 'user' as const, createdAt: Date.now(),
        content: draft.trim() || attachmentOnlyText(sendablePaths),
        images: pendingImages, videos: pendingVideos,
        skill: skillInvocation(activeSkills, draft),
      } : null,
    } : null;
    const finishStarting = () => {
      if (attempt) setStarting((current) => current === attempt ? null : current);
    };
    if (attempt) {
      if (firstDraft) captureSendOrigin();
      setStarting(attempt);
    }
    const report = session?.id === sessionId && !session.incognito && !imageMode
      ? promptReport(!session.messages.length && !session.omittedMessages ? 'prompt_first' : 'prompt_reply',
        override === undefined ? draftSource(composer) : source)
      : undefined;
    try { return await sendDraft(override, admitted, report, firstDraft, finishStarting); }
    catch (e) { turnFailed(e); return false; }
    finally {
      finishStarting();
      if (firstDraft) firstDraftAttempts.delete(sessionId);
    }
  };
  /**
   * `sendChat` settles when the turn ends, so its failure arrives after the
   * turn began. An engine that went away mid-turn is handled by
   * `onRunOrphaned`, which ends the turn and reads back the interrupted
   * reply. Anything else (a refusal such as a reply already running) ends the
   * turn here and says why, unless an `error` event already did.
   */
  const turnFailed = (e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    if (engineLost(message)) return;
    voiceTalk.stop(sessionId);
    if (streamingRef.current) endTurn();
    useStore.getState().pushToast('error', message.replace(/^chat:send: /, '') || 'The message could not be sent.');
    loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {});
  };
  /** The engine has a turn for this chat, heard from here or not. An unanswered check sends as before. */
  const [engineRun, setEngineRun] = useState<{ id: string; running: boolean | null }>();
  const runProbe = useRef(0);
  const engineRunning = engineRun?.id === sessionId ? engineRun.running : null;
  const checkEngineRun = async (live: () => boolean = () => true) => {
    const generation = ++runProbe.current;
    let running: boolean | null = null;
    try { running = (await window.nekko.runningSessions()).includes(sessionId); } catch { /* unknown is not idle */ }
    if (live() && generation === runProbe.current) {
      setEngineRun((previous) => previous?.id === sessionId && previous.running === running ? previous : { id: sessionId, running });
    }
    return running;
  };
  const canControlRun = !!session && !readOnly && !session.archivedAt && !remoteBlock && surface !== 'transcript';
  const stopAvailable = canControlRun && (streaming || engineRunning === true);
  const probeWhileWaiting = canControlRun && (engineRunning === true || !!session.activeRun || !!session.queue?.length);
  // Check on open and when activity changes. Keep checking a visible unresolved
  // chat, including silent engine runs and saved queues with no live events.
  useEffect(() => {
    if (!canControlRun || !paneShown) return;
    let live = true;
    const cancel = afterPaint(() => { void checkEngineRun(() => live); });
    return () => { live = false; cancel(); };
  }, [sessionId, canControlRun, paneShown, streaming, session?.activeRun?.afterMessageId, session?.queue?.length]);
  useVisibleInterval((live) => { void checkEngineRun(live); }, probeWhileWaiting ? 5_000 : null, { deps: [sessionId] });
  const stopReply = async () => {
    // A reply stopped by hand is not read aloud.
    voiceTalk.stop(sessionId);
    if (foldingPhoto.current) { foldingPhoto.current.abort(); return; }
    try { await window.nekko.abortChat(sessionId); }
    catch { useStore.getState().pushToast('error', tx('Could not stop this reply. Try again.')); }
    finally { void checkEngineRun(() => paneRef.current?.dataset.sessionId === sessionId); }
  };
  const sendDraft = async (override: string | undefined, admitted: (() => void) | undefined, report: (() => void) | undefined, firstDraft: boolean, finishStarting: () => void): Promise<boolean | undefined> => {
    if (remoteBlock) {
      useStore.getState().pushToast('error', `${remoteBlock}. ${tx("This message wasn't sent.")}`);
      return false;
    }
    if (session?.executionMode === 'sandbox') {
      try {
        const status = await window.nekko.sandboxStatus(session.id);
        if (status.phase !== 'configured' && status.phase !== 'ready') throw new Error(status.error ?? 'Configure Sandbox before executing.');
      } catch (e) { useStore.getState().pushToast('error', String((e as Error).message ?? e)); return false; }
    }
    const input = override ?? draft;
    if (videoMode) {
      if (pendingImages.length && computerIdOf(sessionId)) {
        useStore.getState().pushToast('info', 'Use a private first frame on the computer that owns this chat. Your draft is unchanged.');
        return false;
      }
      if (pendingImages.length > 1) {
        useStore.getState().pushToast('info', 'Choose one photo for the first frame. Remove the others before sending.');
        return false;
      }
      await awaitStage(sessionId);
      if (pendingImages[0]) {
        try {
          await stageWrite(sessionId, () => sizeFrame(pendingImages[0]));
        } catch {
          frameWarning();
          return false;
        }
      }
    }
    if (imageMode) return input.trim() ? sendImage(input.trim(), override === undefined, admitted) : false;
    // Run on > Fleet (#5130): a blank chat's first prompt goes to a computer that can handle it, as a new chat there, or waits in Fleet's queue.
    const onFleet = !!useFleet.getState().chosen[sessionId];
    if (onFleet && override === undefined && canMoveChat(session) && viewEnabled('fleet', useStore.getState().settings)) {
      if (hasUnfinished(activeSkills)) { useStore.getState().pushToast('info', tx(UNFINISHED_ON_FLEET)); return false; }
      const placed = await sendThroughFleet({
        sessionId, text: input,
        attachments: pendingImages.length + pendingVideos.length + freshPaths.length,
        clear: () => clearSentDraft({ text: input, images: pendingImages, videos: pendingVideos, paths: freshPaths }),
      });
      if (placed) report?.();
      return placed;
    }
    // Only the skills attached to this prompt join its text; the chat's saved skills are in the system prompt.
    // `attached` stays as picked: it is what gets cleared, or put back when a send is refused.
    const attached = activeSkills;
    const skills = await withUnfinishedChats(attached, session);
    const images = pendingImages;
    const videos = pendingVideos;
    const localClipFrame = videoMode ? images[0] : undefined;
    if (localClipFrame && !await window.nekko.localClipFrame?.()) {
      useStore.getState().pushToast('error', 'Update the computer to use a private first frame. Your draft is saved.');
      return false;
    }
    // A file sent on its own still says what it is.
    const typed = input.trim() || (localClipFrame && !skills.length ? 'Animate the private first frame using a local clip model.' : '') || (images.length || videos.length || override !== undefined ? '' : attachmentOnlyText(sendablePaths));
    const text = skillsTurnText(skills.map((k) => k.template), typed);
    if (!text.trim() && images.length === 0 && videos.length === 0 && !activeSkills.length) return false;
    // A follow-up never interrupts work by accident. Queue the same payload the
    // turn would have sent so attachments and skills run when their turn arrives.
    // A turn this pane has heard nothing from yet counts too: a Claude Code
    // wake-up waiting on a background sub-agent sends no events for minutes,
    // and a prompt sent then would wait unseen behind it instead of queuing.
    if ((streamingRef.current || await checkEngineRun() === true) && !imageMode) {
      if (localClipFrame) {
        useStore.getState().pushToast('info', 'Wait for the current reply before sending a first frame.');
        return false;
      }
      if (hasUnfinished(attached)) { useStore.getState().pushToast('info', tx(UNFINISHED_BUSY)); return false; }
      if (override === undefined) await queueDraft(report);
      else {
        const updated = await window.nekko.queuePrompt(sessionId, queuedPayloadFor(applyWorkflow(input), images, skills, videos));
        if (updated) {
          if (!updated.incognito) report?.();
          setSession(updated);
          refreshSessions();
        }
      }
      return;
    }

    // The `goal` skill: `/goal <condition>` starts a long-running background
    // agent that keeps working until the condition is met (not a one-off turn).
    const goalMatch = text.match(/^\/goal\s+([\s\S]+)/i);
    if (goalMatch) {
      const goal = goalMatch[1].trim();
      const brain = requireBrain(goal, modelId === AUTO_MODEL_ID ? await autoPickForSend(goal) : null);
      if (!brain) return false;
      await window.nekko.createTask({
        title: `Goal: ${goal.slice(0, 40)}`,
        kind: 'background',
        keepAlive: 'until',
        condition: goal,
        prompt: `Work autonomously toward this goal: ${goal}`,
        workspaceId: session?.workspaceId,
        providerId: brain.providerId,
        modelId: brain.modelId,
        intervalMs: 5 * 60_000,
      });
      useStore.getState().pushToast('success', tx('Goal started as a background task, track it on the Agents wall.'));
      if (override === undefined) {
        const sent = { text: input, images, videos, paths: freshPaths };
        clearSentDraft(sent, { ...sent, text: '', paths: [] });
      }
      return;
    }

    // A capacity-aware Auto pick needs the other providers' model lists; the
    // fetch resolves them fresh rather than trusting state from an old render.
    if (firstDraft) draftSync.current?.flush();
    const pick = modelId === AUTO_MODEL_ID ? await autoPickForSend(text) : null;
    const brain = requireBrain(text, pick);
    if (!brain) return false;
    if (pick?.switched) {
      // A switch that never explains itself is a silent downgrade in waiting:
      // the reason is shown once per turn that actually moves providers.
      useStore.getState().pushToast('info', pick.reason);
    }
    if (!firstDraft) captureSendOrigin();
    // What the composer held, for a send refused before its turn saved it (refusedDraft).
    const kept = override === undefined ? { text: input, images, videos, paths: freshPaths } : null;
    const skillRecord = skillInvocation(skills, input);
    const opts: SendOptions = {
      sessionId,
      providerId: brain.providerId,
      modelId: brain.modelId,
      text: applyWorkflow(text),
      ...(localClipFrame ? { localClipFrame } : images.length ? { images } : {}),
      ...(videos.length ? { videos } : {}),
      ...(skillRecord ? { skill: skillRecord } : {}),
      ...(pick ? { route: {
        quality: autoQuality,
        ...(autoSwitch ? { fusion: fusionStrategy(settings?.fusion) } : {}),
        complex: pick.complex,
        ...(pick.switched ? { switched: true } : {}),
        reason: pick.reason,
      } } : {}),
    };
    if (firstDraft && kept) {
      setReuseOffer(null);
      if (!await sendFirstDraft(opts, kept, attached, finishStarting, report)) return false;
    } else {
      finishStarting();
      const origin = draftSync.current;
      if (kept) clearSentDraft(kept);
      clearActiveSkills();
      setReuseOffer(null);
      beginTurn(true);
      const sent: ChatMessage = {
        id: 'tmp',
        role: 'user',
        content: text,
        ...(images.length ? { images } : {}),
        ...(videos.length ? { videos } : {}),
        ...(skillRecord ? { skill: skillRecord } : {}),
        createdAt: Date.now(),
      };
      setSentPrompt(sent);
      setSession((prev) => prev ? { ...prev, messages: [...prev.messages, sent] } : prev);
      admitted?.();
      // Neither a session-wide start event nor a resolved send proves this
      // prompt was saved. Check its id at turn start or, failing that, at completion.
      const clientMessageId = report ? newClientMessageId() : undefined;
      let acknowledged = false;
      const confirm = async () => {
        if (!clientMessageId || acknowledged) return;
        const fresh = await loadSession(sessionId).catch(() => null);
        if (acknowledged || !fresh?.clientMessageIds?.includes(clientMessageId)) return;
        acknowledged = true;
        if (!fresh.incognito) report?.();
      };
      const unsubscribe = report && window.nekko.onAgentEvent(event => {
        if (event.sessionId === sessionId && event.type === 'session_meta' && event.turnStarted) void confirm();
      });
      try {
        await window.nekko.sendChat(clientMessageId ? { ...opts, clientMessageId } : opts);
        if (report) await confirm();
        if (session) rememberSetup(session);
      } finally {
        // The turn is over (or was refused): its prompt is saved or was never taken.
        unsubscribe?.();
        setSentPrompt((p) => (p === sent ? null : p));
        if (kept && !origin?.finished) void putBackRefused({ ...sent, content: opts.text }, kept, attached, origin);
      }
    }

    const currentSettings = useStore.getState().settings;
    if (session && !session.incognito && override === undefined && !skills.length && !images.length && !videos.length
      && !sendablePaths.length && currentSettings && input.trim() && text === typed
      && recordPromptRun(typed, (currentSettings.prompts ?? []).map(p => p.body))) {
      setReuseOffer(typed);
    }

    // Auto-file a project-less chat under the project it's about, inferred from
    // its attachments + first prompt, so it lands in the right sidebar group.
    // A general chat (no confident match) simply stays under "General".
    // The store's copy sees folders picked in the Context Inspector before send.
    const folders = useStore.getState().sessions.find((x) => x.id === sessionId) ?? session;
    if (session && shouldAutoFile(session, folders)) {
      const workspaces = settings?.workspaces ?? [];
      const wsId = detectSessionWorkspace({ text, workspaces, attachedPaths: session.attachedPaths ?? [] });
      if (wsId) {
        const updated = await window.nekko.setSessionWorkspace(sessionId, wsId);
        if (updated) setSession(updated);
        useStore.getState().refreshSessions();
      }
    }
  };
  /** Leave the first draft on its chat until the engine confirms it saved this message. */
  const sendFirstDraft = async (opts: SendOptions, kept: LiveDraft, skills: SkillDef[], finishStarting: () => void, report?: () => void): Promise<boolean> => {
    const origin = draftSync.current;
    const id = newClientMessageId();
    const clientMessageId = origin?.prepareFirstSend(kept, id) ?? id;
    let accepted = false;
    let settled = false;
    const here = () => paneRef.current?.dataset.sessionId === sessionId;
    const confirm = async () => {
      const fresh = await loadSession(sessionId).catch(() => null);
      if (accepted || !fresh?.clientMessageIds?.includes(clientMessageId)) return;
      accepted = true;
      if (!fresh.incognito) report?.();
      rememberSetup(fresh);
      if (origin?.confirmFirstSend([clientMessageId])) {
        if (useStore.getState().activeSkillsBySession[sessionId] === skills) clearActiveSkills();
      }
      if (here()) {
        if (!settled && !streamingRef.current) beginTurn(true);
        setSession(fresh);
      }
      finishStarting();
    };
    const unsubscribe = window.nekko.onAgentEvent((event) => {
      if (event.sessionId !== sessionId) return;
      if (event.type === 'error' || event.type === 'done') settled = true;
      if (!accepted && event.type === 'session_meta' && event.turnStarted) void confirm();
    });
    try {
      await window.nekko.sendChat({ ...opts, clientMessageId });
    } finally {
      settled = true;
      unsubscribe();
      if (!accepted) await confirm();
      if (!accepted && here()) firstSendOrigin.current = null;
    }
    return accepted;
  };

  /**
   * A send the engine refused before its turn saved the prompt (an admission
   * refusal such as a provider it will not use) puts the draft back, so the
   * words are never lost. The saved chat decides: the prompt missing from it,
   * and no turn running, means it was never taken.
   */
  const putBackRefused = async (sent: ChatMessage, kept: ComposerContents, skills: SkillDef[], origin: typeof draftSync.current, beforePhoto?: ReadonlySet<string>) => {
    const fresh = await loadSession(sessionId).catch(() => null);
    if ((!fresh || fresh.savedCopy) && beforePhoto && !origin?.paused && !origin?.finished) {
      // Keep the send in this closure until the daemon can confirm whether it accepted it.
      retryUntilAnswered(async () => {
        if (origin?.paused || origin?.finished) return;
        const recovered = await loadSession(sessionId);
        if (!recovered || recovered.savedCopy) throw new Error('Waiting for the live chat');
        reconcile(recovered);
      });
      return;
    }
    if (fresh) reconcile(fresh);
    function reconcile(fresh: Session) {
      if (origin?.finished || origin?.paused) return;
      const here = paneRef.current?.dataset.sessionId === sessionId;
      const parked = loadDraft(sessionId);
      const current = liveDraft(sessionId) ?? (here ? latestDraft.current : parked && { text: parked.text, images: parked.images, videos: parked.videos, paths: parked.paths });
      const back = refusedDraft(fresh.messages, sent, kept, current, beforePhoto, !!fresh.activeRun);
      if (!back) return;
      if (skills.length && !(useStore.getState().activeSkillsBySession[sessionId]?.length)) useStore.getState().setActiveSkills(sessionId, skills);
      restoreHostDraft(sessionId, back);
    }
  };
  // A voice send sends the draft as dictated so far; voiceComposer restores it if a gate refuses.
  voiceSend.current = (text, admitted) => {
    spokenSends.current++;
    const sent = { text, images: pendingImages, videos: pendingVideos, paths: freshPaths };
    voiceSent.current = () => {
      const current = latestDraft.current;
      if (current.images !== sent.images || current.videos !== sent.videos || current.paths !== sent.paths) return;
      const next = { text: voiceDraft.current, images: [], videos: [], paths: [] };
      applyComposerDraft(next);
      setAttachmentNotes({});
      draftSync.current?.update(next, sent);
      draftSync.current?.flush();
    };
    // Voice clears the input just before calling us. Use the rendered draft
    // plus any dictation in this same event, not the now-empty voice ref.
    return send(text, draftSource(editPrompt(composer, text)), admitted);
  };

  // A parked pane stays mounted. Leaving it invalidates this press even if the user returns
  // before transcription finishes; the listener still writes the words to the original draft.
  useLayoutEffect(() => () => { voiceSendVisit.current++; }, [sessionId]);
  useLayoutEffect(() => {
    if (!paneShown || selected === false) voiceSendVisit.current++;
  }, [paneShown, selected]);

  // One press of Send while dictating ends the dictation, waits for the last words and sends.
  const sendComposer = () => {
    if (voiceDue.waiting === sessionId) return;
    if (!voiceListener.dictatingIn(sessionId)) { void send(); return; }
    const visit = voiceSendVisit.current;
    const spoken = spokenSends.current;
    setVoiceDue({ waiting: sessionId, ready: null });
    void voiceListener.finish(sessionId, () => visit === voiceSendVisit.current).then(
      (ok) => setVoiceDue({ waiting: null, ready: ok && spoken === spokenSends.current ? { sessionId, visit } : null }),
      () => setVoiceDue({ waiting: null, ready: null }),
    );
  };
  // Sent from the render that holds the last words, through the same path as a typed message.
  // A chat left meanwhile keeps them in its draft.
  useEffect(() => {
    if (!voiceDue.ready) return;
    setVoiceDue({ waiting: null, ready: null });
    if (voiceDue.ready.sessionId === sessionId && voiceDue.ready.visit === voiceSendVisit.current && paneShown && hasComposerPayload) void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceDue.ready]);

  // Queue the draft to run after the current reply (and any earlier queued
  // items). Useful for lining up follow-ups while an agent is working.
  const queueDraft = async (report?: () => void) => {
    if (refuseSwitchedFrame()) return;
    if (videoMode && pendingImages.length) {
      useStore.getState().pushToast('info', 'Wait for the current reply before sending a first frame.');
      return;
    }
    const images = pendingImages;
    const videos = pendingVideos;
    const skills = activeSkills;
    const text = draft.trim() || (images.length || videos.length ? '' : attachmentOnlyText(sendablePaths));
    if (!text && images.length === 0 && videos.length === 0 && !activeSkills.length) return;
    const updated = await window.nekko.queuePrompt(sessionId, queuedPayloadFor(applyWorkflow(text), images, skills, videos));
    if (!updated) return;
    if (!updated.incognito) report?.();
    clearSentDraft({ text: draft, images, videos, paths: freshPaths });
    clearActiveSkills();
    setSession(updated);
    refreshSessions();
  };

  const sendQueuedNow = async (index: number, interrupt: boolean) => {
    const item = session?.queue?.[index];
    if (!item) return;
    const text = queueItemText(item);
    // Resolve Auto for the queued text, not for the unsent draft. The host
    // receives a concrete provider and model before it stops the current turn.
    const pick = modelId === AUTO_MODEL_ID ? await autoPickForSend(text, chatHasPhotos || (typeof item !== 'string' && !!item.images?.length)) : null;
    const brain = requireBrain(text, pick);
    if (!brain) return;
    try {
      // IPC resolves after the turn. The host emits session_meta when it
      // consumes the queue entry so the pane updates as soon as the turn starts.
      if (interrupt) await window.nekko.interruptQueuedPrompt(sessionId, index, brain);
      else await window.nekko.sendQueuedPrompt(sessionId, index, brain);
    } catch (error) {
      const reason = error instanceof Error ? error.message.replace(/^chat:(?:interruptQueued|sendQueued): /, '') : '';
      useStore.getState().pushToast('error', reason || 'Could not send that queued message. Check the queue before retrying.');
    } finally {
      void checkEngineRun(() => paneRef.current?.dataset.sessionId === sessionId);
      const fresh = await loadSession(sessionId);
      if (fresh) setSession(fresh);
      void refreshSessions();
    }
  };

  const removeQueued = async (index: number) => {
    const updated = await window.nekko.dequeuePrompt(sessionId, index);
    if (updated) setSession(updated);
    refreshSessions();
  };

  // A comment/note routed here from the editor or design board: drop it into the
  // draft ("Add to prompt") or send it now ("Run now"). Wait for the provider to
  // be ready (a freshly-opened pane loads it async) before a run-now fires.
  const composerInbox = useStore((s) => s.composerInbox);
  useEffect(() => {
    if (!composerInbox || composerInbox.sessionId !== sessionId) return;
    if (composerInbox.run && !providerId) return;
    const { text, run } = composerInbox;
    useStore.setState({ composerInbox: null });
    if (run) void send(text);
    else { setDraft((d) => (d.trim() ? d + '\n\n' : '') + text); composerRef.current?.focus(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerInbox, sessionId, providerId, streaming]);

  const editResend = async (messageId: string, newText: string) => {
    // Rewinding to a message re-sends what you attached to it too: the images
    // are read off the original before the truncate drops it, so editing the
    // words never silently costs you the screenshots that went with them.
    const original = session?.messages.find((m) => m.id === messageId);
    const images = original?.role === 'user' ? original.images ?? [] : [];
    if (!newText.trim() && images.length === 0) return;
    const brain = requireBrain(newText, modelId === AUTO_MODEL_ID ? await autoPickForSend(newText) : null);
    if (!brain) return;
    await window.nekko.truncateSession(sessionId, messageId);
    beginTurn(true);
    setSession((prev) => {
      if (!prev) return prev;
      const idx = prev.messages.findIndex((m) => m.id === messageId);
      const kept = idx >= 0 ? prev.messages.slice(0, idx) : prev.messages;
      return {
        ...prev,
        messages: [...kept, { id: 'tmp', role: 'user', content: newText, ...(images.length ? { images } : {}), createdAt: Date.now() }],
      };
    });
    await window.nekko.sendChat({
      sessionId,
      providerId: brain.providerId,
      modelId: brain.modelId,
      text: newText,
      ...(images.length ? { images } : {}),
    });
  };

  /**
   * Copy a message into this chat's composer, text and pictures both, adding
   * to whatever is already there rather than replacing it.
   */
  const copyToComposer = (messageId: string) => {
    const m = session?.messages.find((x) => x.id === messageId);
    if (!m) return;
    const text = m.role === 'user' && m.skill ? m.skill.input : m.content;
    setDraft((d) => (d.trim() ? `${d}\n\n${text}` : text));
    if (m.images?.length) setPendingImages((cur) => [...cur, ...m.images!.filter((i) => !cur.includes(i))]);
    composerRef.current?.focus();
  };

  const [recovering, setRecovering] = useState<RecoveryChoice | null>(null);
  const latestRecovery = useRef<{ session: Session; notice: string; provider: ProviderConfig; compact: boolean } | null>(null);

  // Carry on without appending a new prompt. The alternate paths use the saved
  // route only and re-read the host before any model work and after compaction.
  const resumeRun = async (choice?: RecoveryChoice) => {
    if (recoveryAttempts.has(sessionId) || streamingRef.current || getLiveRun(sessionId)) return;
    const initial = latestRecovery.current;
    if (choice && (!initial || (choice === 'compact' && !initial.compact))) return;
    recoveryAttempts.add(sessionId);
    if (choice) setRecovering(choice);
    const finishSetup = () => {
      recoveryAttempts.delete(sessionId);
      if (choice) setRecovering(null);
    };
    let began = false;
    let resumedNotice = errorNotice;
    try {
      let brain: { providerId: string; modelId: string } | null;
      let anchor = session?.messages.at(-1)?.id;
      if (choice && initial) {
        const before = initial.session;
        const changed = () => new Error(tx('The chat changed. Review it before continuing.'));
        const options = recoveryOptions(before);
        const readIdle = async (expected: Session) => {
          const [fresh, running] = await Promise.all([window.nekko.getSession(sessionId), window.nekko.runningSessions()]);
          const current = latestRecovery.current;
          if (streamingRef.current || finalizingReply.current || getLiveRun(sessionId) || running.includes(sessionId)
            || useCompactionStore.getState().bySession[sessionId]?.state === 'running'
            || !current || current.notice !== initial.notice || current.provider !== initial.provider
            || recoveryOptions(current.session) !== options
            || (!sameRecoveryTranscript(current.session, before) && !sameRecoveryTranscript(current.session, expected))
            || !fresh || fresh.id !== sessionId || fresh.updatedAt !== expected.updatedAt || recoveryOptions(fresh) !== options || !sameRecoveryTranscript(fresh, expected)) throw changed();
          return fresh;
        };
        await readIdle(before);
        if (choice === 'compact') {
          const landed = await window.nekko.compactSession(sessionId, { preserveLastTurn: true });
          const ids = new Set(before.messages.map(m => m.id));
          const prompt = [...before.messages].reverse().find(m => m.role === 'user');
          const added = landed?.messages.filter(m => !ids.has(m.id));
          if (!landed || landed.id !== sessionId || added?.length !== 1 || !added[0].compaction || added[0].compaction.by
            || !added[0].content.trim() || landed.messages.at(-1)?.id !== anchor
            || !prompt || landed.messages.indexOf(added[0]) >= landed.messages.findIndex(m => m.id === prompt.id)
            || !sameRecoveryTranscript(before, { ...landed, messages: landed.messages.filter(m => ids.has(m.id)) })) throw changed();
          const fresh = await readIdle(landed);
          putCachedSession(fresh);
          setSession(fresh);
          refreshCtxRef.current();
          anchor = fresh.messages.at(-1)?.id;
        }
        resumedNotice = initial.notice;
        brain = { providerId: before.providerId!, modelId: before.modelId! };
        modelForCostRef.current = brain.modelId;
      } else {
        // Resolve Auto against the prompt this run is still working on.
        const text = [...(session?.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '';
        brain = requireBrain(text, modelId === AUTO_MODEL_ID ? await autoPickForSend(text) : null);
      }
      if (!brain || streamingRef.current) return;
      beginResumedRun(sessionId, anchor);
      beginTurn();
      began = true;
      // The active turn now guards against another resume and accepts queued follow-ups.
      finishSetup();
      await window.nekko.sendChat({
        sessionId, ...brain, text: '', resume: true,
        ...(choice === 'lightweight' ? { lightweightRecovery: true } : {}),
      });
    } catch (error) {
      if (began && streamingRef.current) {
        endTurn();
        setErrorNotice(current => current ?? resumedNotice);
      }
      useStore.getState().pushToast('error', tx('Could not carry on: {error}', { error: String(error) }));
    } finally {
      if (!began) finishSetup();
    }
  };

  // A Claude Code subagent's chat is a copy to watch, so it never retries: only
  // its parent's Claude Code can wake it. The request goes in the parent's
  // queue while the parent works, otherwise it starts the parent's next turn.
  const [askingParent, setAskingParent] = useState(false);
  const askParentToResume = async () => {
    const parentId = session?.parentSessionId;
    if (!parentId || !errorNotice || askingParent) return;
    const text = subagentResumeRequest(session?.title, errorNotice);
    const toast = useStore.getState().pushToast;
    setAskingParent(true);
    try {
      const running = await window.nekko.runningSessions().catch(() => [] as string[]);
      if (running.includes(parentId)) {
        if (!await window.nekko.queuePrompt(parentId, text)) throw new Error('The parent chat was not found.');
      } else {
        const parent = await window.nekko.getSession(parentId);
        if (!parent?.providerId || !parent.modelId) throw new Error('The parent chat has no model chosen.');
        // Settles when the parent's turn ends; this chat follows the subagent meanwhile.
        void window.nekko.sendChat({ sessionId: parentId, providerId: parent.providerId, modelId: parent.modelId, text })
          .catch((e) => toast('error', `Could not ask the parent chat: ${String((e as Error)?.message ?? e)}`));
      }
      setDismissedInterruption(lastMsgId ?? null);
      setErrorNotice(null);
      void window.nekko.setSessionOptions(sessionId, { turnFailure: null }).catch(() => {});
      toast('success', tx('Asked the parent chat to resume this subagent.'));
    } catch (e) {
      toast('error', `Could not ask the parent chat: ${String((e as Error)?.message ?? e)}`);
    } finally {
      setAskingParent(false);
    }
  };

  const chatMarkdown = () => {
    if (!session) return '';
    const lines = session.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => `## ${m.role === 'user' ? 'You' : 'Nekko Agent'}\n\n${m.content}`);
    return `# ${session.title}\n\n${lines.join('\n\n')}\n`;
  };
  const exportChat = () => {
    if (!session) return;
    const md = chatMarkdown();
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(session.title || 'chat').replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const approve = async (okDecision: boolean, scope: ApprovalScope = 'once') => {
    if (!approval) return;
    const saved = await decideApproval(window.nekko, sessionId, approval.call.id, okDecision, scope, { name: approval.call.name, allowed: session?.allowedMcpTools });
    if (saved.session) setSession(saved.session);
    if (saved.settings) useStore.setState({ settings: saved.settings });
    // The next prompt can be here already: a system permission's next step.
    setApproval((current) => approvalAfterResult(current, approval.call.id));
  };

  const chooseWebTask = async (choice: WebTaskChoice) => {
    if (!approval?.webTask) return;
    const saved = await decideWebTask(window.nekko, sessionId, approval.call.id, choice, approval.webTask, useStore.getState().settings?.webTaskDownloads);
    if (saved.settings) useStore.setState({ settings: saved.settings });
    setApproval(null);
  };

  /** Keep the answers available if the host rejects the request. The card
   *  owns busy/error state; a failed send must not silently discard it. */
  const answerQuestion = async (answers: AskAnswer[], source?: PromptSource) => {
    const pending = question;
    if (!pending) return;
    const report = session?.id === sessionId && !session.incognito ? promptReport('prompt_question', source) : undefined;
    const accepted = await window.nekko.answerQuestion(sessionId, pending.callId, answers);
    if (accepted === true && sessionNow.current?.id === sessionId && !sessionNow.current.incognito) report?.();
    setQuestion((current) => current?.callId === pending.callId ? null : current);
  };
  /** Hand the secret box's value to the engine, or skip it (`null`). The value
   *  lives only in this call: nothing in the pane or the store keeps it. */
  const answerSecret = async (value: string | null) => {
    const pending = secretAsk;
    if (!pending) return false;
    const ok = await window.nekko.provideSecret(sessionId, pending.callId, value);
    setSecretAsk((current) => current?.callId === pending.callId ? null : current);
    return ok;
  };
  const sessionNow = useRef(session);
  sessionNow.current = session;
  // A chat on another computer has no folders here to add.
  const questionActions = useMemo(() => computer ? undefined : environmentActions(
    sessionId,
    () => useStore.getState().sessions.find((x) => x.id === sessionId) ?? sessionNow.current,
    setSession,
  ), [computer, sessionId]);


  const hasProvider = !!computer || !needsProviderSetup(providers, modelId ?? models[0]?.id);
  const imageMode = (session ? session.chatType : summaryType) === 'image';
  // A voice chat holds its Configurations but cannot speak yet: no voice engine runs one (spec/chat/chat-modes-and-configurations.md).
  const voiceMode = (session ? session.chatType : summaryType) === 'voice';
  // Voice, Photo and Video unfold their Configurations inside the message box; Chat keeps its popover.
  const panelMode = panelModeOf(session ? session.chatType : summaryType);
  const [configurationsOpen, setConfigurationsOpen] = useConfigurationsOpen(session ?? null, setSession);
  // While the Photo setup offers its choice, the empty "Choose a model" block would only say there is none.
  const [photoSetupShown, setPhotoSetupShown] = useState(false);
  const photoReady = (s: Session) => { setSession(s); setEditOffer(false); };
  // The picture the canvas shows; the newest until one is chosen.
  const [pictureId, setPictureId] = useState<string | null>(null);
  // A photo is attached but the chat's model cannot edit: offer one that can (decision 0067).
  const [editOffer, setEditOffer] = useState(false);
  /** Photos to edit into the Photo composer: images only, scaled down, at most four in all. */
  const addPhotos = useCallback(async (sources: Array<File | string>) => {
    const toast = useStore.getState().pushToast;
    const read: string[] = [];
    for (const source of sources) {
      try {
        const photo = typeof source !== 'string' && isHeicPhoto(source)
          ? await readComposerImage(source, readImage, window.nekko.normalizeHeic) : source;
        read.push(await readPhoto(photo));
      }
      catch (e) { toast('error', (e as Error).message); }
    }
    if (!read.length) return;
    setPendingImages((current) => {
      if (excessPhotos(current)) return current;
      const next = [...current, ...read.filter((r) => !current.includes(r))];
      if (next.length > MAX_EDIT_PHOTOS) toast('info', `A picture can be edited from up to ${MAX_EDIT_PHOTOS} photos; the first ${MAX_EDIT_PHOTOS} are kept.`);
      return next.slice(0, MAX_EDIT_PHOTOS);
    });
  }, []);
  // Redo per part: the daemon reads one part again (or switches its version), rejoins the recording and answers with the reply.
  const [redoing, setRedoing] = useState<string | null>(null);
  const partRedo = useMemo<PartRedoHandlers & { redoing: string | null }>(() => {
    const settle = async (key: string, run: () => Promise<ChatMessage>) => {
      setRedoing(key);
      try {
        const message = await run();
        setSession((prev) => prev ? { ...prev, messages: prev.messages.map((m) => (m.id === message.id ? message : m)) } : prev);
      } catch (e) {
        useStore.getState().pushToast('error', (e instanceof Error ? e.message : String(e)).replace(/^chat:(narrate|voiceOver)\w+: /, ''));
        throw e;
      } finally { setRedoing(null); }
    };
    return {
      redoing,
      onRedo: (messageId, part, request, kind) => settle(`${messageId}:${part}`, () => kind === 'line'
        ? window.nekko.voiceOverRedo({ sessionId, messageId, line: part, ...request })
        : window.nekko.narrateRedo({ sessionId, messageId, part, ...request })),
      onVersion: (messageId, part, version, kind) => settle(`${messageId}:${part}`, () => kind === 'line'
        ? window.nekko.voiceOverVersion({ sessionId, messageId, line: part, version })
        : window.nekko.narrateVersion({ sessionId, messageId, part, version })).catch(() => {}),
      onFit: (messageId, fix, lines) => settle(`${messageId}:fit`, () => window.nekko.voiceOverFit({ sessionId, messageId, fix, ...(lines ? { lines } : {}) })),
      onRedoAll: (messageId, request, kind) => settle(`${messageId}:all`, () => kind === 'line'
        ? window.nekko.voiceOverRedoAll({ sessionId, messageId, ...request })
        : window.nekko.narrateRedoAll({ sessionId, messageId, ...request })),
    };
  }, [sessionId, redoing]);
  const addPhotoFiles = (files: File[]) => {
    const photos = photoFiles(files);
    if (photos.length < files.length) useStore.getState().pushToast('info', tx('Photo chats edit HEIC, PNG, JPEG and WebP pictures; other files were left out.'));
    if (photos.length) void addPhotos(photos);
  };
  const canCompose = !voiceMode || hasProvider;
  // The `/` and `@` menus read the word that ends at the caret, so they open
  // mid-draft too. null until the composer reports a caret (then the end of
  // the draft counts); -1 while a range is selected, which opens neither.
  const [caret, setCaret] = useState<number | null>(null);
  const caretAt = caret === null ? draft.length : Math.min(caret, draft.length);
  const draftNow = useRef(draft);
  draftNow.current = draft;
  const composerCaret = useCallback((): number | null => {
    const el = composerRef.current;
    const selection = window.getSelection();
    if (!el || !selection?.rangeCount || !el.contains(selection.anchorNode)) return null;
    return el.selectionStart === el.selectionEnd ? el.selectionStart : -1;
  }, []);
  // Clicks and arrow keys move the caret without an edit. Only a move that
  // changes what the menus would show re-renders the pane.
  useEffect(() => {
    const triggers = (text: string, at: number) => JSON.stringify([slashTrigger(text, at), atTrigger(text, at)]);
    const onSelection = () => {
      const next = composerCaret();
      if (next === null) return;
      setCaret((prev) => {
        const text = draftNow.current;
        const was = prev === null ? text.length : Math.min(prev, text.length);
        return triggers(text, was) === triggers(text, next) ? prev : next;
      });
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, [composerCaret]);
  /** Apply a menu pick's edit and put the caret where it says. */
  const applyComposerEdit = (edit: ComposerEdit) => {
    setDraft(edit.text);
    setCaret(edit.caret);
    const el = composerRef.current;
    el?.focus();
    requestAnimationFrame(() => el?.setSelectionRange(edit.caret, edit.caret));
  };
  const slashQuery = slashTrigger(draft, caretAt)?.query.toLowerCase() ?? null;
  // The person's own prompts, then their plugins' (#5463). A plugin's goes into a message the person reads and
  // sends; only their own can sit in a chat's system prompt (the pills below, the Mode panel).
  const ownPrompts = settings?.prompts ?? [];
  const pluginPrompts = useStore((s) => s.pluginPrompts);
  const savedPrompts: Array<PromptTemplate & { from?: string }> = pluginPrompts?.length ? [...ownPrompts, ...pluginPrompts] : ownPrompts;
  const slashMatches = slashQuery !== null ? savedPrompts.filter((p) => p.name.toLowerCase().includes(slashQuery)) : [];
  // Skills (standard agent skills + installed marketplace skills) show in the
  // `/` menu until the user types args.
  const installedSkillDefs = useStore((s) => s.installedSkillDefs);
  // Rescan skills each time the `/` menu opens (not per keystroke), so a skill
  // added to ~/.claude/skills etc. while the app is open shows up.
  const slashOpen = slashQuery !== null;
  useEffect(() => {
    if (slashOpen) void useStore.getState().refreshSkills();
  }, [slashOpen]);
  const skillMatches = slashQuery !== null && !slashQuery.includes(' ') ? matchSkills(slashQuery, installedSkillDefs) : [];
  // Every skill this chat can run, in the same order `/` offers them (built-ins
  // plus installed, highlighted first). The + menu lists these.
  const allSkills = useMemo(() => matchSkills('', installedSkillDefs), [installedSkillDefs]);
  const canSavePrompt = !!settings && !session?.incognito && !imageMode;
  const saveMatches = canSavePrompt && slashQuery !== null
    ? PROMPT_SAVE_ACTIONS.filter(action => action.label.toLowerCase().includes(slashQuery)) : [];
  const saveSkillAction = saveMatches.find(action => action.kind === 'skill');
  const savePromptAction = saveMatches.find(action => action.kind === 'prompt');
  const promptStart = skillMatches.length + Number(!!saveSkillAction);
  const slashMenuOpen = !attachMenuOpen && !menuClosed && (skillMatches.length > 0 || slashMatches.length > 0 || saveMatches.length > 0);
  const beginSavePrompt = (kind: PromptSaveKind, body: string) => {
    setMenuClosed(true);
    closeAttachMenu();
    composerRef.current?.focus();
    setSavePrompt({ kind, body });
  };

  const slashCount = skillMatches.length + slashMatches.length + saveMatches.length;
  const slashSelected = Math.min(menuSel, slashCount - 1);
  const slashOptionId = (index: number) => `slash-option-${sessionId}-${index}`;
  useEffect(() => {
    if (slashMenuOpen) document.getElementById(`slash-option-${sessionId}-${slashSelected}`)?.scrollIntoView({ block: 'nearest' });
  }, [sessionId, slashMenuOpen, slashSelected]);

  const atQuery = atTrigger(draft, caretAt)?.query ?? null;
  const atMatches =
    atQuery !== null ? atFiles.filter((f) => f.relPath.toLowerCase().includes(atQuery.toLowerCase())).slice(0, 8) : [];
  const atMenuOpen = !menuClosed && atQuery !== null && !!session?.workspaceId;

  // Reset the highlighted menu row whenever the query changes.
  useEffect(() => { setMenuSel(0); }, [slashQuery, atQuery]);

  useEffect(() => { setAtFiles((files) => files.length ? [] : files); }, [session?.workspaceId]);
  useEffect(() => {
    if (atQuery !== null && session?.workspaceId && atFiles.length === 0) {
      window.nekko.listFiles(session.workspaceId).then(setAtFiles).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atQuery, session?.workspaceId]);

  const cancelAttachFlyClose = () => {
    if (attachFlyTimer.current !== null) clearTimeout(attachFlyTimer.current);
    attachFlyTimer.current = null;
  };
  const closeAttachMenu = (refocus = false) => {
    cancelAttachFlyClose();
    setAttachMenuOpen(false);
    setAttachSection(null);
    if (refocus) attachButtonRef.current?.focus();
  };
  const leaveAttachSection = (section: 'prompts' | 'skills', element: HTMLElement) => {
    if (attachInline || element.contains(document.activeElement)) return;
    cancelAttachFlyClose();
    // Leave time to cross the seam into the side panel.
    attachFlyTimer.current = window.setTimeout(() => setAttachSection((open) => open === section ? null : open), 140);
  };
  const dismissAttachFly = () => {
    if (attachInline || attachPanelRef.current?.querySelector('[data-attach-section] :focus-visible')) return;
    cancelAttachFlyClose();
    setAttachSection(null);
  };
  // The + menu picks several skills and saved prompts before it closes: a pick toggles and the menu stays.
  // A skill is a chip above the box. A saved prompt's text goes into the box, once, at the end (and comes out
  // again when it is unpicked), as picking one always put it there.
  const toggleSkill = (sk: SkillDef) => {
    if (sk.kind === 'goal') { closeAttachMenu(); armSkill(sk); return; }
    const store = useStore.getState();
    if (activeSkills.some((k) => k.name === sk.name)) store.removeActiveSkill(sessionId, sk.name);
    else store.addActiveSkill(sessionId, sk);
  };
  const togglePrompt = (body: string) => {
    const text = togglePromptText(draft, body);
    applyComposerEdit({ text, caret: text.length });
  };

  const armSkill = (sk: SkillDef, at = draft.length) => {
    // `/goal` has no chip; any other skill joins the ones already armed.
    if (sk.kind !== 'goal') useStore.getState().addActiveSkill(sessionId, sk);
    applyComposerEdit(skillSelectionEdit(draft, sk, at));
  };

  // The `/` menu picks several too. A skill toggles its chip at once. A saved prompt is staged and its text goes
  // into the box, in pick order and once each, when the menu closes (Done, Escape, a click outside, a space, or
  // Enter on an empty query), in place of the `/query`. Until then the query stays, so the menu stays open.
  const [slashPicks, setSlashPicks] = useState<string[]>([]);
  const [slashTouched, setSlashTouched] = useState(false);
  const finishSlash = () => {
    setMenuClosed(true);
    if (slashStagedOnClose({ touched: slashTouched, explicit: true, triggerPresent: slashQuery !== null }) !== 'commit') return;
    const bodies = slashPicks.flatMap((id) => savedPrompts.find((p) => p.id === id)?.body ?? []);
    setSlashPicks([]);
    setSlashTouched(false);
    applyComposerEdit(slashCommitEdit(draft, bodies, caretAt));
  };
  // Staged picks belong to the chat they were made in.
  useEffect(() => { setSlashPicks((picks) => picks.length ? [] : picks); setSlashTouched(false); }, [sessionId]);
  const toggleSlashIndex = (i: number) => {
    const sk = skillMatches[i];
    if (sk && sk.kind !== 'goal') {
      toggleSkill(sk);
      setSlashTouched(true);
      return;
    }
    const p = i >= promptStart ? slashMatches[i - promptStart] : undefined;
    if (p) {
      if (slashPicks.includes(p.id)) setSlashPicks((ids) => ids.filter((id) => id !== p.id));
      else if (promptInDraft(draft, p.body)) applyComposerEdit({ text: removePromptText(draft, p.body), caret: caretAt });
      else setSlashPicks((ids) => [...ids, p.id]);
      setSlashTouched(true);
      return;
    }
    pickSlashIndex(i);
  };
  const slashChecked = (kind: 'skill' | 'prompt', key: string) => kind === 'skill'
    ? activeSkills.some((k) => k.name === key)
    : slashPicks.includes(key) || promptInDraft(draft, savedPrompts.find((p) => p.id === key)?.body ?? '');
  // The menu went away on its own with picks pending. Backspacing over the `/query` is a change of mind: the
  // staged prompts are dropped (skills toggled in it stay). Otherwise they wait for Done, Escape or a click outside.
  useEffect(() => {
    if (slashMenuOpen) return;
    if (slashStagedOnClose({ touched: slashTouched, explicit: false, triggerPresent: slashQuery !== null }) === 'discard') {
      setSlashPicks([]);
      setSlashTouched(false);
    }
  }, [slashMenuOpen, slashQuery]); // eslint-disable-line react-hooks/exhaustive-deps
  // A click outside the menu and the box closes it, keeping what was picked.
  useEffect(() => {
    if (!slashMenuOpen || !slashTouched) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && (document.getElementById(`slash-menu-${sessionId}`)?.contains(t) || composerRef.current?.contains(t))) return;
      finishSlash();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }); // runs each render: it reads the latest picks and draft

  // Walk each column in visual order, including its own save action.
  const pickSlashIndex = (i: number) => {
    if (i < skillMatches.length) {
      armSkill(skillMatches[i], caretAt);
      return;
    }
    const p = slashMatches[i - promptStart];
    if (p) {
      applyComposerEdit(promptSelectionEdit(draft, p.body, caretAt));
      return;
    }
    const action = i < promptStart ? saveSkillAction : savePromptAction;
    if (action) beginSavePrompt(action.kind, promptSelectionEdit(draft, '', caretAt).text.trim());
  };
  const slashSaveRow = (action: (typeof PROMPT_SAVE_ACTIONS)[number] | undefined, idx: number) => action && (
    <button type="button" role="option" tabIndex={-1} id={slashOptionId(idx)} aria-selected={idx === slashSelected}
      className={`btn btn-ghost w-full shrink-0 justify-start px-2 text-left ${idx === slashSelected ? 'bg-surface-2' : ''}`}
      onClick={() => pickSlashIndex(idx)} onMouseEnter={() => setMenuSel(idx)}>
      <span className="truncate">{action.label}</span>
    </button>
  );

  const pickFile = async (f: IndexedFile) => {
    if (!session) return;
    const next = Array.from(new Set([...(session.attachedPaths ?? []), f.path]));
    const edit = fileSelectionEdit(draft, f.relPath, caretAt);
    await window.nekko.setSessionAttachments(session.id, next);
    applyComposerEdit(edit);
    setAddedPaths((cur) => [...cur, f.path]);
    setSession(await loadSession(session.id));
    refreshCtx();
  };

  // Suggestions only count while the reply they were written for is still the
  // latest word; anything newer retires them.
  const lastMsgId = session?.messages[session.messages.length - 1]?.id;
  const liveSuggestions = suggestions && suggestions.forId === lastMsgId ? suggestions : null;
  const canContinueReply = !!errorNotice && !question && !streaming && hasResumableProgress(session?.messages ?? []);
  // A transcript that ends on a cut-off reply (the app was closed mid-run, the
  // host restarted) has no `error` event left to announce it, so the notice is
  // read off the record itself, as is a failure the host saved for the same
  // reason. Dismissing it is remembered per reply.
  const [dismissedInterruption, setDismissedInterruption] = useState<string | null>(null);
  useEffect(() => {
    if (!session) return;
    const awaitingTranscript = !!held || finalizingReply.current;
    // `activeRun`: a run started elsewhere is going even if this pane isn't streaming it.
    // A `turnFailure` of null is a saved Dismiss, which outlives this pane.
    const interrupted = session.turnFailure !== null && shouldShowPersistedInterruption(session.messages, streaming || !!session.activeRun, awaitingTranscript, !!question);
    // A stale transcript can arrive before the completed record. Retire only
    // the inferred notice, never a provider error or a user-requested stop.
    if (reconcileInterruptionNotice(errorNotice, interrupted) !== errorNotice) {
      setErrorNotice(null);
      return;
    }
    if (errorNotice || dismissedInterruption === lastMsgId) return;
    const failure = streaming || awaitingTranscript || question ? null : savedTurnFailure(session);
    if (failure) setErrorNotice(failure);
    else if (interrupted) setErrorNotice(PERSISTED_INTERRUPTION);
  }, [session, streaming, held, errorNotice, lastMsgId, dismissedInterruption, question]);
  // What the user changed in the composer since the stopped turn began: its Continue says so.
  const changedSinceTurn = useChangedOptions(sessionId, session, providerId, modelId, streaming, !!errorNotice && !streaming);
  // The model's single most likely next message, shown as the composer's
  // placeholder while the box is empty; ArrowRight types it in.
  const ghostSuggestion = !draft && !errorNotice && liveSuggestions?.next ? liveSuggestions.next : null;

  // Generated follow-ups own their destination selector; typed drafts use the composer.
  const canDelegateFollowUp = !imageMode && !remoteBlock && hasProvider && !!session
    && canOfferSubagent(session, delegationStrategy);
  const showFollowUpChoices = !readOnly && !session?.archivedAt && !draft.trim() && !streaming && !held && !errorNotice && !question && !secretAsk && !approval
    && !imageMode && !remoteBlock && hasProvider && !!liveSuggestions?.options.length;

  const onComposerKeyDown = (e: React.KeyboardEvent<MarkdownEditorElement>) => {
    if (e.nativeEvent.isComposing) return;
    const menuCount = slashMenuOpen ? slashCount : atMenuOpen ? atMatches.length : 0;
    if (slashMenuOpen || atMenuOpen) {
      // Escape closes the menu and keeps the draft; typing re-opens it.
      if (e.key === 'Escape') {
        e.preventDefault();
        if (slashMenuOpen) finishSlash(); else setMenuClosed(true);
        return;
      }
      // With picks made, a space ends the pick (the query is done), as does Enter on an empty query.
      if (slashMenuOpen && slashTouched && (e.key === ' ' || (e.key === 'Enter' && !e.shiftKey && slashQuery === ''))) {
        e.preventDefault();
        finishSlash();
        return;
      }
      // The editor keeps DOM focus; move its active descendant between columns.
      if (slashMenuOpen && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
        && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (slashSelected < promptStart && promptStart < slashCount) setMenuSel(promptStart);
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (slashSelected >= promptStart && promptStart > 0) setMenuSel(0);
          else setMenuClosed(true);
          return;
        }
      }
      if (menuCount > 0) {
        if (e.key === 'ArrowDown') { e.preventDefault(); setMenuSel((s) => (Math.min(s, menuCount - 1) + 1) % menuCount); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); setMenuSel((s) => (Math.min(s, menuCount - 1) - 1 + menuCount) % menuCount); return; }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const i = Math.min(menuSel, menuCount - 1);
          if (slashMenuOpen) toggleSlashIndex(i);
          else void pickFile(atMatches[i]);
          return;
        }
      }
    }
    // → accepts the ghost suggestion while the box is empty (the box is empty
    // whenever a ghost is showing, so the caret is already at the end).
    if (e.key === 'ArrowRight' && ghostSuggestion && !e.currentTarget.value) {
      e.preventDefault();
      const el = e.currentTarget;
      pickSuggestion(ghostSuggestion);
      requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length));
      return;
    }
    // Tab on a list line indents it (Shift+Tab outdents); anywhere else the
    // key keeps moving focus, as it does in any form.
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = e.currentTarget;
      const edit = indentListSelection(el.value, el.selectionStart, el.selectionEnd, e.shiftKey);
      if (edit) {
        e.preventDefault();
        setDraft(edit.text);
        requestAnimationFrame(() => el.setSelectionRange(edit.selectionStart, edit.selectionEnd));
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendComposer();
    }
  };

  const openItemMenu = useCallback((e: React.MouseEvent, item: ChatImageItem) => {
    e.preventDefault();
    e.stopPropagation();
    setImageMenu({ x: e.clientX, y: e.clientY, item });
  }, []);
  const openImageMenu = useCallback((e: React.MouseEvent, src: string) => openItemMenu(e, { src }), [openItemMenu]);
  // Remote photos load by themselves only when this chat has seen their URL
  // from outside the model (a tool result or the user); see remoteImages.ts.
  const imageEvidence = useMemo(() => remoteImageEvidence(session?.messages ?? []), [session?.messages]);
  const chatImages = useMemo<ChatImagesApi>(() => ({
    trusted: (url) => canAutoLoadChatImage(imageEvidence, url),
    open: (items, index) => setViewer({ items, index }),
    menu: openItemMenu,
  }), [imageEvidence, openItemMenu]);

  const providerKind = providers.find((p) => p.id === providerId)?.kind;
  const fleetSelected = useFleet(s => !!s.chosen[sessionId]);
  const allowWorkflow = !!session && session.id === sessionId && !computer && !fleetSelected && !imageMode && !voiceMode && !videoMode
    && providerKind !== CLAUDE_CODE_PROVIDER_KIND && providerKind !== 'acp-agent';
  const applyWorkflow = (text: string) => workflowText(allowWorkflow ? settings?.agentWorkflow : undefined, text);
  // What the picked model can look at. Drives the Photo / Video menu row and
  // the note under it; Auto is treated as sighted: with a photo it picks
  // a model that can see (`photos` in pickAcrossProviders).
  const activeModel = models.find((m) => m.id === modelId) ?? null;
  // A model on this computer that sees once one more file is downloaded: its
  // photos stay photos, and VisionFile offers the file.
  const needsVisionFile = activeModel?.details?.visionFile === 'missing' && !isRemoteChat(sessionId);
  const mediaSupport = useMemo(
    () => modelId === AUTO_MODEL_ID
      ? { image: 'yes' as const, video: 'unknown' as const }
      : { ...modelMediaSupport({ modelId: modelId ?? undefined, providerKind, model: activeModel }), ...((videoMode || needsVisionFile) && { image: 'yes' as const }) },
    [modelId, providerKind, activeModel, needsVisionFile, videoMode],
  );
  const modelLabel = activeModel?.name ?? modelId ?? 'This model';
  const photoNotice = mediaSupportNotice('image', mediaSupport.image, modelLabel);
  const videoNotice = mediaSupportNotice('video', mediaSupport.video, modelLabel);
  const mediaDisabled = mediaSupport.image === 'no' && mediaSupport.video === 'no';

  /** Attach paths to the chat (files on disk), remembering any notes about them. */
  const attachPaths = async (paths: Array<{ path: string; note?: string }>) => {
    if (!session || !paths.length) return;
    const chat = useStore.getState().sessions.find((x) => x.id === sessionId) ?? session;
    const next = Array.from(new Set([...(chat.attachedPaths ?? []), ...paths.map((p) => p.path)]));
    await window.nekko.setSessionAttachments(session.id, next);
    setAttachmentNotes((cur) => {
      const out = { ...cur };
      for (const p of paths) if (p.note) out[p.path] = p.note;
      return out;
    });
    setFreshPaths((cur) => Array.from(new Set([...cur, ...paths.map((p) => p.path)])));
    setAddedPaths((cur) => [...cur, ...paths.map((p) => p.path)]);
    setSession(await loadSession(session.id));
    refreshCtx();
  };

  /**
   * Every file the user hands the composer, from a paste, a drop, or the
   * picker, goes through here. Photos and videos the model can see travel with
   * the message; everything else is attached as a file, imported first when it
   * has no home on disk. Nothing is dropped without a word.
   */
  const addAttachments = async (files: File[]) => {
    // A path of this computer means nothing on the chat's own, which refuses it: the file is sent there instead.
    const remote = isRemoteChat(sessionId);
    let sent = 0;
    const send = async (file: File) => {
      if (file.size > PHONE_UPLOAD.chunkBytes) toast('info', `Sending ${file.name || 'the file'} to ${computer?.name ?? 'its computer'}…`);
      await uploadToChat(sessionId, file, pastedFileName(file).slice(-PHONE_UPLOAD.nameChars));
      sent++;
    };
    const images: string[] = [];
    const videos: string[] = [];
    const paths: Array<{ path: string; note?: string }> = [];
    const toast = useStore.getState().pushToast;
    let remaining = [...pendingImages, ...pendingVideos].reduce((n, url) => n - url.length, remote ? MAX_REMOTE_INLINE_CHARS : MAX_INLINE_CHARS);
    for (const file of files) {
      try {
        const path = window.nekko.pathForFile(file);
        const plan = planAttachment(file, path, mediaSupport);
        // A first frame must never fall back to an attachment, even when it has a path.
        const privateFrame = videoMode && (plan.kind === 'image' || file.type.startsWith('image/') || isHeicPhoto(file) || mediaKindOf(file.name) === 'image');
        if (privateFrame && plan.kind !== 'image') throw new Error('Choose a smaller supported photo for the private first frame.');
        if (remote && (plan.kind === 'path' || plan.kind === 'import')) { await send(file); continue; }
        if (plan.kind === 'path') { paths.push({ path: plan.path, note: plan.note }); continue; }
        if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Use a file under 18 MB or attach it from desktop.');
        if (plan.kind === 'image' || plan.kind === 'video') {
          // Check before allocating a video data URL. A HEIC may shrink significantly on conversion.
          const fits = isHeicPhoto(file) || Math.ceil(file.size / 3) * 4 <= remaining;
          const url = fits ? await readComposerImage(file, readImage, window.nekko.normalizeHeic) : null;
          if (!url || url.length > remaining) {
            if (privateFrame) throw new Error('Choose a smaller photo for the private first frame.');
            if (remote) { await send(file); continue; }
            if (!path) throw new Error('Send fewer photos or videos together.');
            paths.push({ path, note: 'Preview limit reached: attached as a file' });
            continue;
          }
          remaining -= url.length;
          (plan.kind === 'image' ? images : videos).push(url);
          continue;
        }
        const dataUrl = await readImage(file);
        const saved = await window.nekko.importAttachment(sessionId, pastedFileName(file), dataUrl);
        paths.push({ path: saved });
      } catch (e) {
        toast('error', `Couldn't attach ${file.name || 'file'}: ${(e as Error).message}`);
      }
    }
    if (images.length) setPendingImages((current) => [...current, ...images]);
    if (videos.length) setPendingVideos((current) => [...current, ...videos]);
    if (sent) {
      const had = new Set(session?.attachedPaths ?? []);
      const chat = await loadSession(sessionId).catch(() => null);
      if (chat) {
        const added = (chat.attachedPaths ?? []).filter((path) => !had.has(path));
        setFreshPaths((cur) => Array.from(new Set([...cur, ...added])));
        setAddedPaths((cur) => [...cur, ...added]);
        setSession(chat);
        refreshCtx();
      }
    }
    if (paths.length) {
      try { await attachPaths(paths); }
      catch (e) { toast('error', `Couldn't attach files: ${(e as Error).message}`); }
    }
    if ((images.length || videos.length) && mediaSupport.image === 'unknown') {
      toast('info', `${modelLabel} hasn't said whether it accepts photos or videos. They'll be sent; the reply will tell.`);
    }
  };

  const onPaste = (e: React.ClipboardEvent<MarkdownEditorElement>) => {
    // Files first: a copied file in Explorer or Finder also puts its name on the
    // clipboard as text, and the file is what was meant.
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      void addAttachments(files);
      return;
    }
    const blobs = Array.from(e.clipboardData.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file);
    if (blobs.length) {
      e.preventDefault();
      void addAttachments(blobs);
    }
  };

  /** Photo chats: a pasted picture is a photo to edit; text pastes as usual. */
  const onPhotoPaste = (e: React.ClipboardEvent<MarkdownEditorElement>) => {
    const files = Array.from(e.clipboardData.files).concat(
      Array.from(e.clipboardData.items).filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter((f): f is File => !!f),
    );
    const unique = files.filter((f, i) => files.findIndex((g) => g.name === f.name && g.size === f.size && g.type === f.type) === i);
    if (!unique.length) return;
    e.preventDefault();
    addPhotoFiles(unique);
  };

  // Scope drops to the editable chat under the pointer, not every mounted
  // composer. React portals (modals) and internal pane/text drags stay separate.
  const acceptsDrop = (e: React.DragEvent) => editableComposer && paneShown && canCompose && session
    && !e.defaultPrevented && e.currentTarget.contains(e.target as Node) && e.dataTransfer.types.includes('Files');
  const onDropFiles = (e: React.DragEvent) => {
    if (!acceptsDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const files = Array.from(e.dataTransfer.files);
    if (imageMode) addPhotoFiles(files);
    else void addAttachments(files);
  };

  const removeAttachedPath = async (path: string) => {
    if (!session) return;
    const chat = useStore.getState().sessions.find((x) => x.id === sessionId) ?? session;
    await window.nekko.setSessionAttachments(session.id, (chat.attachedPaths ?? []).filter((p) => p !== path));
    setAttachmentNotes((cur) => { const out = { ...cur }; delete out[path]; return out; });
    setFreshPaths((cur) => cur.filter((p) => p !== path));
    setSession(await loadSession(session.id));
    refreshCtx();
  };
  // This provider's live usage windows, and the models they still leave usable.
  const providerLimits = useProviderLimits(activeProvider);
  // A Claude Agent chat on Fable says how the plan pays for it: close to its
  // weekly cap, or on usage credits from here (Claude Code's own windows first,
  // the dated plan catalog when they say nothing). Informs; never blocks.
  const claudePlan = useClaudePlan(activeProvider);
  const planUsageNotice = claudePlan && modelId && modelId !== AUTO_MODEL_ID
    ? claudePlanUsageNotice({ modelId, subscriptionType: claudePlan, limits: providerLimits, now: Date.now() })
    : null;
  // Cost and limits is fixed hidden until it means something: this chat has a cost, or the plan is near its limit.
  const showCost = cost > 0 || !!planUsageNotice;
  const runnableModels = models.filter(
    (m) => resolveModelAvailability({ model: m, provider: activeProvider, limits: providerLimits }).status === 'ready',
  );

  const subscriptionKeyFor = (p: ProviderConfig) => p.auth === 'subscription' || p.kind === CLAUDE_CODE_PROVIDER_KIND
    ? limitsKeyFor(p) ?? undefined : undefined;

  /**
   * This chat's provider as a pool: its models, whatever live limits it
   * publishes, and whether its turns are free (local or plan-included), which
   * is what the cross-provider pick weighs against every other pool.
   */
  const homePool: ProviderPool | null = providerId
    ? {
        providerId,
        providerLabel: activeProvider?.label ?? providerId,
        models,
        limits: providerLimits,
        auth: activeProvider?.auth,
        tokenKey: activeProvider?.tokenKey,
        subscriptionKey: activeProvider && subscriptionKeyFor(activeProvider),
        local: activeProvider ? !cloudProviderAllowed(activeProvider) : undefined,
      }
    : null;

  const [crossModels, setCrossModels] = useState<Record<string, ModelInfo[]>>({});
  // Every provider's limits, read only while Auto could actually move a turn
  // off this provider.
  const crossLimits = useAllProviderLimits(providers, modelId === AUTO_MODEL_ID && autoSwitch);

  /**
   * The other providers' model lists, fetched once when the chat is in Auto
   * mode with follow-capacity on: either switch trigger (spent provider or a
   * materially cheaper same-tier model elsewhere) needs the full pool, and
   * neither can be evaluated without it. Returns the fresh map for callers
   * that cannot wait a render, since `setState` inside this closure is stale.
   */
  const ensureCrossModels = async (): Promise<Record<string, ModelInfo[]>> => {
    if (modelId !== AUTO_MODEL_ID || !autoSwitch) return crossModels;
    if (Object.keys(crossModels).length) return crossModels;
    const entries = await Promise.all(
      providers
        .filter((p) => p.enabled && p.id !== providerId && p.kind !== CLAUDE_CODE_PROVIDER_KIND && p.kind !== 'acp-agent' && (!session?.cloudOnly || cloudProviderAllowed(p)))
        .map((p) =>
          window.nekko
            .listModels(p.id)
            .then((m) => [p.id, m] as const)
            .catch(() => [p.id, [] as ModelInfo[]] as const),
        ),
    );
    const fresh = Object.fromEntries(entries);
    setCrossModels(fresh);
    return fresh;
  };
  useEffect(() => {
    if (modelId === AUTO_MODEL_ID && autoSwitch) void ensureCrossModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSwitch, modelId]);

  /** The pools a capacity-aware Auto pick can draw on: home first, then every
   *  other enabled provider whose models we have fetched. */
  const buildPools = (cross: Record<string, ModelInfo[]>): ProviderPool[] => [
    ...(homePool ? [homePool] : []),
    ...providers
      // A cloud-only chat's Auto never moves a turn onto this machine, and no
      // turn ever overflows onto a Claude Agent: rotating onto a Claude plan
      // when another account is spent is what Anthropic's terms rule out.
      .filter((p) => p.enabled && p.id !== providerId && p.kind !== CLAUDE_CODE_PROVIDER_KIND && p.kind !== 'acp-agent' && (!session?.cloudOnly || cloudProviderAllowed(p)))
      .map((p) => {
        const key = limitsKeyFor(p);
        return {
          providerId: p.id,
          providerLabel: p.label,
          models: cross[p.id] ?? [],
          limits: key ? crossLimits[key] : undefined,
          auth: p.auth,
          tokenKey: p.tokenKey,
          subscriptionKey: subscriptionKeyFor(p),
          local: !cloudProviderAllowed(p),
        };
      }),
  ];

  const isCloudModel = !providerKind || !isLocalProvider(providerKind);
  // A total of the replies held here would be wrong while older ones are not loaded.
  const codeModeTotal = useMemo(() => (session?.omittedMessages ? null : chatCodeModeSavings(session?.messages)), [session?.messages, session?.omittedMessages]);
  // A reply's `#123` and `RootView.swift:164` become chips: the repo this
  // chat's folder pushes to (else its PRs' one repo, else its project's) and the files it touched.
  const gitRepo = git?.github;
  const replyRefs = useMemo<ReplyRefs>(() => ({
    repo: gitRepo ? { owner: gitRepo.owner, repo: gitRepo.repo } : onlyRepo(prs) ?? projectRepo(session?.chatProject),
    files: touchedFiles(session?.messages),
  }), [gitRepo?.owner, gitRepo?.repo, prs, session?.chatProject, session?.messages]);
  // Privacy Shield: while it is on, keep the engine's preview of this draft
  // current, and mark in the composer each value a cloud model reads as a
  // placeholder. The Shield menu reads the same shared preview for its count.
  const defaultPrivacyMode = useProfileSettings(otherProfile, (s) => s?.privacyMode);
  const shieldOn = !imageMode && session?.chatType !== 'image' && privacyMode(session ?? undefined, { privacyMode: defaultPrivacyMode }) === 'redact';
  usePrivacyPreviewFetch(session ?? null, draft, shieldOn);
  // Privacy Shield's strip is fixed hidden, except while the shield is on in this chat: that is how its menu (what is masked, allowed values, preview) stays reachable.
  const showPrivacy = shieldOn;
  const shieldPreview = usePrivacyPreviews((s) => s.bySession[sessionId]);
  const shieldMarks = useMemo(() => draftPrivacyMarks(shieldPreview, shieldOn), [shieldPreview, shieldOn]);
  // A cloud-only chat's picker lists cloud providers only (the engine refuses the rest).
  const modelProviderFilter = useMemo(() => session?.offline ? (p: ProviderConfig) => !cloudProviderAllowed(p) : session?.cloudOnly ? cloudProviderAllowed : undefined, [session?.offline, session?.cloudOnly]);
  const selectedModelInfo = modelId && modelId !== AUTO_MODEL_ID ? models.find((m) => m.id === modelId) : undefined;

  // Auto mode: the model the next message will actually run on. Shown whether or
  // not anything is typed yet - "Auto" alone tells you nothing, and the pick
  // moves as you type, which is exactly what's worth watching.
  // Fresh files the chat still has: one removed elsewhere meanwhile is gone.
  const sendablePaths = freshPaths.filter((p) => session?.attachedPaths?.includes(p) ?? true);
  const hasComposerPayload = !!draft.trim() || pendingImages.length > 0 || pendingVideos.length > 0 || sendablePaths.length > 0 || activeSkills.length > 0;
  // While dictating, Send is there before the first words are: it ends the dictation and sends what was said.
  const dictating = useDictatingIn(sessionId);
  const finishingVoice = voiceDue.waiting === sessionId;
  const canSendVoice = dictating || finishingVoice;
  const composerStops = stopAvailable && ((!hasComposerPayload && !canSendVoice) || imageMode);
  // An empty box has nothing to send: its last slot is Talk, beside the microphone, until something is typed or attached.
  // Photo and Voice chats give no spoken reply, and a blank chat bound for Fleet moves to another computer when it is sent.
  const composerEmpty = !hasComposerPayload && !canSendVoice && !composerStops;
  const offerTalk = composerEmpty && !imageMode && !voiceMode && hasProvider && !remoteBlock && !readOnly && !fleetSelected;

  // Only Auto needs a second pane render. The gauge defers its own count.
  const deferredDraft = useDeferredValue(modelId === AUTO_MODEL_ID ? draft : '');
  const autoPick = modelId === AUTO_MODEL_ID ? autoPickFor(deferredDraft) : null;

  // Nothing picked yet, but there is something to pick from: guide the choice
  // instead of failing on send.
  const needsModel = hasProvider && modelsLoaded && !modelId;
  // What setup asked Nekko to call the person, for the welcome line.
  const userName = useStore((s) => s.settings?.userName?.trim());
  // A tooltip on the model chip, not a banner in the strip: the nudge points at
  // the control that answers it and costs no layout while it waits.
  // Inline, and only where the user is driving the chat: the wall's composer
  // (always the selected window's) or a full pane. A wall of transcript windows
  // must not each grow a popup when one provider goes away.
  const drivesChat = surface === 'transcript' ? selected === true : true;
  const modelHint =
    needsModel && !modelHintDone && drivesChat
      ? unavailableModel
        ? `${unavailableModel} is not available right now${models.length === 0 ? ' (this provider has no models loaded)' : ''}. Select a model again.`
        : models.length === 0
          ? 'This provider has no models loaded. Start it, or pick another provider.'
          : 'This chat needs a model before it can reply.'
      : null;
  // Any route into the picker counts as the nudge being read.
  const openModelMenu = (open: boolean) => {
    setModelMenuOpen(open);
    if (open) setModelHintDone(true);
  };
  // The status bar's model item opens this chat's picker.
  useEffect(() => {
    const open = (e: Event) => { if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) openModelMenu(true); };
    window.addEventListener(OPEN_MODEL_EVENT, open);
    return () => window.removeEventListener(OPEN_MODEL_EVENT, open);
  });

  const queued = session?.queue ?? [];

  /**
   * How wide the conversation and its controls run inside the pane.
   *
   * The full pane, less the transcript scroller's 30px gutter on each side: a
   * narrower centred column (first 768px, then 75%) left wide dead margins on
   * a desktop workbench pane. The transcript already starts below the floating
   * Agent Monitor toggle, so nothing sits under it.
   */
  // The floating Agent Monitor toggle only shows while the rail is closed, so
  // the open rail needs no extra inset: the same 30px gutter on both sides.
  const contentWidth = 'mx-auto w-full';

  // --- The transcript, as windowed rows ---
  const messages = session?.messages;
  // While the live run draws the newest turn (streaming, or held until its
  // persisted copy has replaced it), stop at its prompt or the saved resume
  // boundary: only the new checkpointed tail would duplicate the live steps.
  // A turn nobody sent (a Claude Code wake-up after a background sub-agent
  // reported back) has no prompt of its own: nekkod names the message it
  // follows, so the turn before it stays on screen instead of everything
  // after the last prompt. The run keeps it once known, for its held copy.
  const liveTurn = streaming || !!held;
  const runAnchor = streaming ? session?.activeRun?.afterMessageId : undefined;
  useEffect(() => { if (runAnchor) anchorLiveRun(sessionId, runAnchor); }, [sessionId, runAnchor]);
  const transcriptThroughId = (getLiveRun(sessionId) ?? held)?.transcriptThroughId ?? runAnchor;
  // A sent prompt whose turn has not saved it yet stays last, even when the
  // live turn's boundary (a wake-up's anchor, say) cuts it off.
  const preview = messages?.length === 0 ? pending?.prompt : null;
  const unsaved = preview ?? (messages ? unsavedPrompt(messages, sentPrompt) : null);
  const settled = useMemo(() => {
    const shown = messages && liveTurn ? transcriptBeforeLiveTurn(messages, transcriptThroughId) : messages;
    return shown && withUnsavedPrompt(shown, unsaved);
  }, [messages, liveTurn, transcriptThroughId, unsaved]);
  // The prompt cache (spec/models/prompt-cache-expiry.md): earlier expiries mark the transcript.
  const cacheTtlFor = useMemo(() => cacheTtlLookup(providers), [providers]);
  const coldTurns = useMemo(() => (settled ? coldPrompts(settled, cacheTtlFor) : undefined), [settled, cacheTtlFor]);
  const rows = useMemo(
    () => (settled ? toTranscriptRows(settled, extractPrUrls, collectSessionPrUrls, prs, coldTurns) : []),
    [settled, prs, coldTurns],
  );
  // The cache the last reply left, while the chat still sends to that same model (another reads none of it).
  const cache = useMemo(() => {
    const c = settled ? chatCache(settled, cacheTtlFor) : null;
    if (!c || c.providerId !== providerId) return null;
    if (!session?.autoModel && modelId && modelId !== AUTO_MODEL_ID && c.modelId !== modelId) return null;
    return c;
  }, [settled, cacheTtlFor, providerId, modelId, session?.autoModel]);
  const cacheExpired = useCacheExpired(cache);
  const reviewReply = useStore(s => latestReviewReply(s.sessions.find(chat => chat.id === sessionId)));
  const needsReview = useReplyNeedsReview(sessionId, reviewReply);
  const reviewRowKey = useMemo(() => {
    if (!needsReview || !reviewReply || !paneShown || selected === false || surface === 'composer'
      || liveTurn || session?.activeRun || session?.incognito || readOnly) return;
    return rows.find(row => row.kind === 'msg' && row.message.role === 'assistant'
      && row.message.createdAt === reviewReply.at
      && (row.message.id === reviewReply.id || row.message.id.startsWith(reviewReply.id + '_said_')))?.key;
  }, [needsReview, reviewReply, paneShown, selected, surface, liveTurn, session?.activeRun, session?.incognito, readOnly, rows]);
  const onReviewRowVisible = useCallback(() => {
    if (reviewReply) markReplyViewed(sessionId, reviewReply);
  }, [sessionId, reviewReply]);
  // Every PR the transcript mentions, scanned once per transcript: the scan is
  // a regular expression over every message, and it used to run on every
  // render of the pane, including each streaming frame.
  const prByUrl = useMemo(() => new Map(prs.map((p) => [p.url, p])), [prs]);
  const priorPrUrls = useMemo(() => rows.flatMap((row) => row.kind === 'prs' ? row.urls : []), [rows]);
  // Handlers handed to rows go through refs, so a row never re-renders because
  // this pane re-rendered.
  const editResendRef = useRef(editResend);
  editResendRef.current = editResend;
  const turnFailedRef = useRef(turnFailed);
  turnFailedRef.current = turnFailed;
  const onEditResend = useCallback((id: string, text: string) => { editResendRef.current(id, text).catch((e) => turnFailedRef.current(e)); }, []);
  const copyToComposerRef = useRef(copyToComposer);
  copyToComposerRef.current = copyToComposer;
  const onCopyToComposer = useCallback((id: string) => copyToComposerRef.current(id), []);
  const onSplit = useCallback((id: string) => { void useStore.getState().splitChat(sessionId, id); }, [sessionId]);
  // Delete / Restart from here: both cut the saved transcript at one message
  // (truncateSession) after saying what goes. Nothing is re-sent, so a message
  // the model refuses (a picture to a text-only model) can be taken back
  // without resending it, and a reply can become the end of the chat again.
  const cuts = useMemo(() => messageCuts(session?.messages ?? []), [session?.messages]);
  // Edit message on a stopped reply opens the editor of the message it answered.
  const [editRequest, setEditRequest] = useState<string | null>(null);
  const editRequestValue = useMemo(() => (editRequest ? { messageId: editRequest, taken: () => setEditRequest(null) } : null), [editRequest]);
  const editMessage = (id: string) => {
    const row = rows.find((r) => r.kind === 'msg' && r.message.id === id);
    if (!row) return;
    transcriptRef.current?.scrollToKey(row.key);
    setEditRequest(id);
  };
  const cutsRef = useRef(cuts);
  cutsRef.current = cuts;
  const takeBack = useCallback(async (kind: 'delete' | 'restart', id: string) => {
    const current = cutsRef.current;
    const cut = kind === 'delete' ? (current.deleteLast?.id === id ? current.deleteLast.cut : undefined) : current.restart.get(id);
    if (!cut || !window.confirm(cutPrompt(kind, cut))) return;
    try {
      const updated = await window.nekko.truncateSession(sessionId, cut.from);
      if (updated) { putCachedSession(updated); setSession(updated); }
      setErrorNotice(null);
      void refreshSessions();
    } catch {
      useStore.getState().pushToast('error', kind === 'delete' ? 'Could not delete that message.' : 'Could not restart from that reply.');
    }
  }, [sessionId]);
  const onDelete = useCallback((id: string) => { void takeBack('delete', id); }, [takeBack]);
  const onRestart = useCallback((id: string) => { void takeBack('restart', id); }, [takeBack]);
  // Joined so the rows keep one array (and stay memoized) until a new path is named.
  const knownKey = useMemo(() => messages ? toolPaths(messages).join('\n') : '', [messages]);
  const knownPaths = useMemo(() => (knownKey ? knownKey.split('\n') : undefined), [knownKey]);
  const artifactBasePath = session?.workspaceId ? session.gitWorktrees?.[session.workspaceId]?.path ?? settings?.workspaces.find((w) => w.id === session.workspaceId)?.path : undefined;
  // Run on a suggested command (#2595): a local chat the user can write in.
  // Sandbox work never runs on this computer's shell, so it gets no Run.
  const sandboxChat = session?.executionMode === 'sandbox';
  const codeRun = useMemo<ChatCodeRunTarget | null>(() => (readOnly || sandboxChat ? null : {
    sessionId,
    cwd: artifactBasePath,
    workspaceId: session?.workspaceId,
    share: (text: string) => {
      setDraft((d) => (d.trim() ? `${d}\n\n${text}` : text));
      composerRef.current?.focus();
    },
  }), [readOnly, sandboxChat, sessionId, artifactBasePath, session?.workspaceId]);
  // A reply's choices (#5403) send through the same path as a typed message; a chat you cannot write in only shows them.
  const sendChoicesRef = useRef<NonNullable<ReplyChoicesChatValue['send']>>(() => {});
  sendChoicesRef.current = (text, source) => { void send(text, source); };
  const choicesSendable = !readOnly && !remoteBlock && !session?.archivedAt && surface !== 'transcript';
  const replyChoices = useMemo<ReplyChoicesChatValue | null>(() => (messages ? {
    messages,
    isWake: isWatchWake,
    send: choicesSendable ? (text, source) => sendChoicesRef.current(text, source) : undefined,
  } : null), [messages, choicesSendable]);
  // An automation the agent drafted (#5804): only the person's click on its card saves it, on the computer the chat runs on.
  const proposalsAnswerable = !readOnly && !remoteBlock && !computer && !otherProfile && !session?.archivedAt;
  const automationAnswers = session?.automationAnswers;
  const automationProposals = useMemo<AutomationProposalsValue | null>(() => (messages ? {
    messages,
    answers: automationAnswers,
    // Only this answer: the computer adds it to the ones it has, which a phone may have changed meanwhile.
    answer: proposalsAnswerable ? async (callId, answer) => {
      const saved = await window.nekko.setSessionOptions(sessionId, { automationAnswers: { [callId]: answer } }, { chatOnly: true });
      if (saved) { putCachedSession(saved); setSession(saved); }
    } : undefined,
  } : null), [messages, automationAnswers, proposalsAnswerable, sessionId]);
  // An imported chat is history (#2259): its messages offer no edit, reset, split or delete.
  const rowsReadOnly = !!preview || transcriptReadOnly(readOnly, session);
  const compaction = useCompaction(sessionId);
  const hasOlderTurns = useMemo(() => {
    let prompts = 0;
    // When the active history has fewer than three turns, the existing
    // compaction planner may summarize the unfinished request itself.
    const messages = session?.messages ?? [];
    for (let i = messages.length - 1; i >= 0 && !messages[i].compaction; i--) {
      if (messages[i].role === 'user' && ++prompts === 3) return true;
    }
    return false;
  }, [session?.messages]);
  const recoveryOffer = canContinueReply && errorNotice && session?.id === sessionId && activeProvider?.enabled
    && activeProvider.kind !== CLAUDE_CODE_PROVIDER_KIND && activeProvider.kind !== 'acp-agent'
    && !!modelId && modelId !== AUTO_MODEL_ID && !session.autoModel && session.modelId === modelId && session.providerId === providerId
    && !rowsReadOnly && !computer && !remoteBlock && !otherProfile && !session.savedCopy && !session.archivedAt
    && !session.activeRun && !session.turnFailure?.continueAt && !session.queue?.length
    && !approval && !secretAsk && !held && !pending && !changedSinceTurn.length
    && !imageMode && !voiceMode && !videoMode && surface !== 'transcript'
    && (() => {
      const interruption = describeInterruption(errorNotice, true, activeProvider.label, activeProvider.kind);
      return interruption.continues && !interruption.signInExpired && !interruption.needsFolder;
    })() ? { session, notice: errorNotice, provider: activeProvider, compact: !session.incognito && hasOlderTurns } : null;
  useLayoutEffect(() => {
    latestRecovery.current = recoveryOffer;
    return () => { latestRecovery.current = null; };
  }, [recoveryOffer]);

  const renderRow = useCallback(
    (row: TranscriptRow) => (
      <TranscriptRowView
        row={row}
        pendingPrompt={row.kind === 'msg' && row.message === preview}
        basePath={artifactBasePath}
        knownPaths={knownPaths}
        streaming={streaming}
        readOnly={rowsReadOnly}
        prByUrl={prByUrl}
        sessionId={sessionId}
        onEditResend={onEditResend}
        onCopyToComposer={onCopyToComposer}
        onSplit={onSplit}
        cuts={cuts}
        onDelete={onDelete}
        onRestart={onRestart}
        onImageClick={setLightbox}
        onImageContextMenu={openImageMenu}
        partRedo={voiceMode ? partRedo : undefined}
      />
    ),
    [artifactBasePath, knownPaths, streaming, rowsReadOnly, preview, prByUrl, sessionId, onEditResend, onCopyToComposer, onSplit, cuts, onDelete, onRestart, openImageMenu, voiceMode, partRedo],
  );
  /** Whether one more photo fits with the ones already attached: none of those is dropped to make room. */
  const photoFits = (src: string): boolean => {
    if (pendingImages.length < MAX_EDIT_PHOTOS || pendingImages.includes(src)) return true;
    useStore.getState().pushToast('info', tx('There are already 4 photos below the chat. Remove the one you want to replace, then try again.'));
    return false;
  };
  /** Back to the stage: the picture moves from the reply (or the canvas) to the frame it is edited or animated in. */
  const pictureToStage = (src: string, flight: ReturnType<typeof captureFlight>, animate = false) => {
    return readPhoto(src).then((photo) => {
      // First, so the edit takes its shape and a clip starts from it.
      if (paneRef.current?.dataset.sessionId !== sessionId) return false;
      // Animate must be private before the layout effect can schedule any draft write.
      if (animate) {
        const current = latestDraft.current.images;
        if (stageFirstPhoto(current, photo) !== current) {
          if (!draftSync.current) return false;
          draftSync.current.localFrames = true;
        }
      }
      flushSync(() => setPendingImages((current) => stageFirstPhoto(current, photo)));
      if (latestDraft.current.images[0] !== photo) {
        useStore.getState().pushToast('info', tx('There are already 4 photos below the chat. Remove the one you want to replace, then try again.'));
        return false;
      }
      playFlight(flight, () => paneRef.current?.querySelector('[data-stage-frame] .stage-photo') ?? null);
      composerRef.current?.focus();
      return true;
    }).catch((e: Error) => { useStore.getState().pushToast('error', e.message); return false; });
  };
  const versions = useMemo(() => (imageMode ? pictureVersions(session?.messages ?? []) : []), [imageMode, session?.messages]);
  const versionById = useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);
  // Beside the chat only where both have room; a narrower pane keeps the picture in the reply.
  const canvasShown = imageMode && surface === 'full' && !!session?.messages.length && !readOnly && !planRailOpen && paneWidth >= PICTURE_CANVAS_MIN_PANE && (streaming || versions.length > 0);
  const pictureHandlers = useRef<Pick<PictureActions, 'onEdit' | 'onAnimate' | 'onAgain' | 'onSave'>>(null!);
  pictureHandlers.current = {
    onEdit: (v, from) => {
      if (!photoFits(v.src)) return;
      if (!configurationsOpen) setConfigurationsOpen(true);
      pictureToStage(v.src, captureFlight(from));
    },
    onAnimate: (v, from) => {
      if (!photoFits(v.src)) return;
      // Copied first: the canvas goes with Photo mode.
      const flight = captureFlight(from);
      pictureToStage(v.src, flight, true).then(async (attached) => {
        if (!attached) return;
        const s = await choosePanelMode(sessionId, 'video', session ?? undefined);
        if (!s) throw new Error('This chat could not change mode.');
        setSession(s);
      }).catch((e: Error) => useStore.getState().pushToast('error', e.message));
    },
    onAgain: (v) => { if (v.missingSource) return; void sendImage(v.prompt, false, undefined, v).catch((e) => turnFailed(e)); },
    onSave: (v) => { void saveImageItem({ src: v.src }); },
  };
  const pictureActions = useMemo<PictureActions | null>(() => imageMode ? {
    versions: versionById,
    onEdit: (v, from) => pictureHandlers.current.onEdit(v, from),
    onAnimate: (v, from) => pictureHandlers.current.onAnimate(v, from),
    onAgain: (v) => pictureHandlers.current.onAgain(v),
    onSave: (v) => pictureHandlers.current.onSave(v),
    busy: streaming || readOnly || !canCompose || !!remoteBlock,
    openIn: canvasShown ? { id: pictureId ?? versions[versions.length - 1]?.id ?? null, choose: setPictureId } : undefined,
  } : null, [imageMode, versionById, versions, streaming, readOnly, canCompose, remoteBlock, canvasShown, pictureId]);
  // The frame being filled: the turn's shape, over the photo it changes.
  const asked = streaming && imageMode ? [...(session?.messages ?? [])].reverse().find((m) => m.role === 'user') : undefined;
  const askedPhoto = asked?.images?.[0];
  const [askedPhotoSize, setAskedPhotoSize] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    if (askedPhoto) void photoSize(askedPhoto).then((s) => setAskedPhotoSize({ src: askedPhoto, ...s })).catch(() => {});
  }, [askedPhoto]);
  const shape = { width: session?.imageParams?.width ?? 1024, height: session?.imageParams?.height ?? 1024 };
  // The size asked for, not the photo's own: the engine bounds how thin a picture can be.
  const made = askedPhoto && askedPhotoSize?.src === askedPhoto ? editSize(askedPhotoSize, shape) : shape;
  const liveFrame = asked ? { photo: askedPhoto, ratio: made.width / made.height } : null;
  // With the stage open the photo is on it, so the strip above the draft holds only what the stage does not show.
  const [stageCount, setStageShown] = useState(0);
  const stagedImages = configurationsOpen && (imageMode || videoMode) ? stageCount : 0;
  // With the stage folded a clip still takes its photo's shape; open, the stage does it.
  const clipPhoto = videoMode && !configurationsOpen ? pendingImages[0] : undefined;
  const shapeNow = useRef(session);
  shapeNow.current = session;
  const frameWarning = () => useStore.getState().pushToast('error', 'Could not size the first frame. Your draft is kept. Send again to retry.');
  const sizeFrame = async (photo: string, live = () => true) => {
    const size = await photoSize(photo);
    if (!live()) return;
    if (shapeNow.current?.id !== sessionId || latestDraft.current.images[0] !== photo) throw new Error('First frame changed');
    const shape = clipShapeFrom(sessionId, photo, size);
    if (!shape) return;
    const saved = await saveStageFields(sessionId, shape, shape);
    if (!live()) return;
    if (!saved || saved.imageParams?.width !== shape.width || saved.imageParams.height !== shape.height) throw new Error('Shape not saved');
    setSession((prev) => prev?.id === sessionId ? { ...prev, imageParams: saved.imageParams } : prev);
    clipShapeFrom(sessionId, photo, size, true);
  };
  useLayoutEffect(() => {
    if (!clipPhoto) return;
    let live = true;
    void stageWrite(sessionId, () => sizeFrame(clipPhoto, () => live)).catch(() => { if (live) frameWarning(); });
    return () => { live = false; };
  }, [clipPhoto, sessionId]);
  const stagePhotos: StagePhotos = {
    photos: pendingImages,
    onShown: setStageShown,
    onAdd: () => photoInputRef.current?.click(),
    onRemove: (index) => { setPendingImages((current) => current.filter((_, i) => i !== index)); setEditOffer(false); },
    onFirst: (index) => setPendingImages((current) => [current[index], ...current.filter((_, i) => i !== index)]),
    onPreview: (src) => setLightbox(src),
    onStarter: (text) => { setDraft((d) => (d.trim() ? `${d.trimEnd()} ${text}` : text)); composerRef.current?.focus(); },
    onGetEditModel: () => setEditOffer(true),
  };
  // Width of the text column, for the height estimates of rows not yet measured.
  const columnWidth = Math.max(0, (canvasShown ? PICTURE_CHAT_WIDTH : paneWidth || 800) - 60);
  const estimate = useCallback((row: TranscriptRow) => estimateRowHeight(row, columnWidth), [columnWidth]);
  const hasLive = !!(held || getLiveRun(sessionId));
  // Not cached and not fetched yet: its messages are on the way, so show their shape rather than an empty pane.
  const transcriptMissing = !session && !fetched && !hasLive;
  // Its computer can't answer (asleep, removed this one, too old), so nothing is on the way: say so instead of a skeleton that never resolves.
  // The load keeps retrying, so the messages still arrive once it is back.
  const computerAway = !!computer && computer.state !== 'online' && computer.state !== 'connecting';
  const transcriptPending = transcriptMissing && !computerAway;
  const welcomeState = chatWelcomeState({ loaded: !!session, messages: settled?.length ?? 0, streaming, hasLive });
  const showChatGptReconnect = chatGptReconnectNeeded && welcomeState.welcome && !errorNotice && !imageMode
    && !voiceMode && !videoMode && !fleetSelected && !autoSwitch;
  const wavePreset = useStore((s) => s.resolvedPreset);
  const emptyWave = showEmptyAgentWave({ loaded: !!session, messages: session?.messages.length ?? 0, running: streaming || hasLive, readOnly: readOnly || !!session?.archivedAt, composer: surface === 'composer', enabled: settings?.backgroundAnimation !== false }) ? pixelWaveFor(wavePreset) : null;
  // A new Photo chat opens the same way, with its own model row and, until a picture model is ready, the setup in the box.
  // No provider yet still opens the new chat screen: the app's Get started bar leads to Models.
  // No model yet opens it too: the composer's model chip reads "Choose a model" (the old
  // welcome with a full model list under the greeting is gone, so every new chat looks the same).
  const cleanStart = cleanStartWanted && surface === 'full' && !readOnly && welcomeState.welcome && !!session && !question && !approval;
  // Someone's first ever new chat greets them by name, offers three starters picked in setup, and
  // shows a coach line under them until they dismiss it or send (firstPromptIntroGate.ts).
  const firstChat = useStore((s) => shouldShowFirstChat({ cleanStart: cleanStart && !imageMode, settings: s.settings, sessions: s.sessions, setupOpen: s.onboardingOpen, forced: s.devState === 'firstChat' }));
  const firstChatStarters = useStore((s) => startersFor({ uses: usesOf(s.settings), workProfile: s.settings?.workProfile }));
  const [firstChatCoachClosed, setFirstChatCoachClosed] = useState(false);
  const firstChatCoach = useStore((s) => !firstChatCoachClosed && shouldShowFirstPromptIntro({ cleanStart: cleanStart && !imageMode, settings: s.settings, sessions: s.sessions, setupOpen: s.onboardingOpen, forced: s.devState === 'firstChat' }));
  const closeFirstChatCoach = useCallback(() => {
    setFirstChatCoachClosed(true);
    // If saving fails it simply shows again next time.
    void window.nekko.updateSettings({ firstPromptIntroSeen: true }).then((next) => useStore.setState({ settings: next }), () => {});
  }, []);
  const firstChatCoachRef = useRef(false);
  firstChatCoachRef.current = firstChatCoach;
  // A local, admitted send captured the old geometry before clearing the draft.
  // Consume it in the first active layout, before paint. Navigation never arms it.
  useLayoutEffect(() => {
    if (cleanStart) return;
    const origin = firstSendOrigin.current;
    firstSendOrigin.current = null;
    if (origin && paneRef.current && paneShown && cleanStartWanted && surface === 'full' && !welcomeState.welcome) {
      firstSendMotion.current?.cancel();
      firstSendMotion.current = playFirstSend(paneRef.current, origin);
    }
  }, [cleanStart, cleanStartWanted, paneShown, surface, welcomeState.welcome]);
  useLayoutEffect(() => { firstSendMotion.current?.syncPrompt(); }, [rows]);
  useLayoutEffect(() => () => {
    firstSendOrigin.current = null;
    firstSendMotion.current?.cancel();
    firstSendMotion.current = undefined;
  }, [sessionId, paneShown, surface]);
  const onCompacted = useCallback(() => {
    refreshCtxRef.current();
    loadSession(sessionId).then((s) => { if (s) setSession(s); }).catch(() => {});
  }, [sessionId]);
  const skillTokens = useMemo(
    () => {
      return activeSkills.length ? { name: activeSkills.map((k) => k.name).join(', '), tokens: activeSkills.reduce((n, k) => n + estimateTokens(k.template), 0) } : null;
    },
    [activeSkills],
  );
  const ctxUsed = useMemo(() => (ctx ? ctx.items.filter((i) => i.included).reduce((s, i) => s + i.tokens, 0) : 0), [ctx]);

  // The nudge when a chat nears its window: what starting fresh would save.
  const conversationTokens = ctx ? ctx.items.filter((i) => i.included && i.source === 'conversation').reduce((s, i) => s + i.tokens, 0) : 0;
  const contextWindow = selectedModelInfo?.contextLength ?? 0;
  const chatLong = !readOnly && !imageMode && contextWindow > 0 && ctxUsed / contextWindow >= LONG_CHAT_FRACTION && conversationTokens > 0 && !LONG_DISMISSED.has(sessionId);

  // Two rows on one grid (#4851): the bar holds +, the chat's mode (Chat,
  // Photo, Video, Voice), then the microphone and Send; the row under it holds
  // Run on, the folder, Configurations and the model with its effort, with the
  // context meter at its right end, under Send (spec/chat/chat-modes-and-configurations.md).
  // A window on the wall with its own composer: model and Mode ride the composer's bar, no footer row.
  const wallWindow = commandCenter && surface === 'full';
  // The lone composer surface (a header in the board) carries no mode or model.
  const modeInBar = surface !== 'composer';
  const modelInRow = !imageMode && !voiceMode && surface !== 'composer';
  // A running chat in a pane (not the wall, not a new chat): the meter and the Incognito mark ride the row under the bar.
  const inChatPane = !cleanStart && !wallWindow && surface !== 'composer';
  const lastTook = useMemo(() => imageMode ? lastPictureTime(session?.messages ?? [], session?.imageParams?.modelId) : null,
    [imageMode, session?.messages, session?.imageParams?.modelId]);
  const usageGauge = showContext ? (
    <LiveContextGauge
      sessionId={sessionId}
      marks={marks}
      bundle={ctx}
      skill={skillTokens}
      draft={draft}
      contextWindow={selectedModelInfo?.contextLength}
      windowReported={!!selectedModelInfo?.contextLength}
      reported={reportedCtx}
    />
  ) : null;
  // Privacy Shield is what the strip above the box is for; hidden, the strip goes. The Mode button sits under the box.
  const stripShown = showPrivacy;
  // Without the strip (and always on the wall), Incognito and Automate ride the + menu.
  const plusCarries = !showPrivacy;
  const toggleIncognito = () => {
    window.nekko.setSessionOptions(sessionId, { incognito: !session?.incognito }).then(setSession).catch((e) => useStore.getState().pushToast('error', String(e)));
  };
  const effortProps = {
    // In Fusion the level applies to the model about to answer, so its own choices are the ones to offer.
    metadata: selectedModelInfo?.effort ?? (autoPick ? (autoPick.providerId === providerId ? models : crossModels[autoPick.providerId])?.find((m) => m.id === autoPick.modelId)?.effort : undefined),
    session, onSessionChange: setSession, modelId: autoPick?.modelId ?? (modelId === AUTO_MODEL_ID ? undefined : modelId ?? undefined),
    onChanged: () => { if (session?.messages.length && contextChangeNoticeEnabled) { contextNoticeTrigger.current = document.activeElement as HTMLElement; setContextChangeNotice('effort'); } },
  };
  const toastError = (e: unknown) => useStore.getState().pushToast('error', String(e));
  const fusionOn = (catalog: FusionCatalog) => {
    void (async () => {
      const latest = useStore.getState().settings;
      const next = fusionStarterSettings(catalog, latest?.fusion, latest?.favoriteModels ?? [], recentModels);
      if (next.excluded?.lead !== latest?.fusion?.excluded?.lead || next.excluded?.subagents !== latest?.fusion?.excluded?.subagents) {
        await window.nekko.updateSettings({ fusion: next });
        useStore.getState().refreshSettings();
      }
      const saved = await window.nekko.setSessionOptions(sessionId, { autoModel: true, autoProviderSwitch: true, ...(providerId ? { providerId } : {}) });
      if (!saved) return;
      setModelId(AUTO_MODEL_ID);
      pickedModel.current = providerId ? { sessionId, providerId, modelId: AUTO_MODEL_ID } : null;
      setSession(saved);
    })().catch(toastError);
  };
  // Off lands on a real model on this chat's provider, never back on a hidden Auto: the default when
  // it lives here, else the first model that can run now.
  const fusionOff = () => {
    const defaults = useStore.getState().settings;
    const home = defaults?.defaultProviderId === providerId ? runnableModels.find((m) => m.id === defaults?.defaultModelId) : undefined;
    const primary = session?.fusionPrimary;
    const pid = primary?.providerId ?? providerId;
    const next = primary?.modelId ?? (home ?? runnableModels.find(isChatModel) ?? models.find(isChatModel))?.id;
    if (!pid || !next) { toastError('No model on this provider to stay on. Pick one above.'); return; }
    void window.nekko.setSessionOptions(sessionId, { autoModel: false, autoProviderSwitch: false, providerId: pid, modelId: next })
      .then((s) => { if (s) { setProviderId(pid); setModelId(next); pickedModel.current = { sessionId, providerId: pid, modelId: next }; setSession(s); useStore.getState().rememberModel(pid, next); } })
      .catch(toastError);
  };
  const mode = fusionMode(session);
  const saveSettings = (patch: Parameters<typeof window.nekko.updateSettings>[0]) => {
    void window.nekko.updateSettings(patch).then(() => useStore.getState().refreshSettings()).catch(toastError);
  };
  // Prefer Local is the auto-local choice; Prefer Cloud stays on the chat's provider. Either clears a saved exact model.
  const subagentSide = subagentModelChoice(settings?.orchestration) === 'auto-same-provider' || subagentModelChoice(settings?.orchestration) === 'inherit' ? 'cloud' : 'local';
  const subagentRoute = settings?.orchestration?.delegationRoute;
  const fusionColumn = (catalog: FusionCatalog, loading: boolean) => (
    <FusionColumn
      mode={mode}
      homeLabel={activeProvider?.label ?? 'this provider'}
      next={session?.fusionPrimary ? undefined : autoPick ?? undefined}
      unavailable={session?.offline ? 'Offline chats stay on this computer' : session?.incognito ? 'Incognito chats stay on one model' : undefined}
      loading={loading}
      onClearPrimary={session?.fusionPrimary ? () => {
        void window.nekko.setSessionOptions(sessionId, { fusionPrimary: null }).then((saved) => { if (saved) setSession(saved); }).catch(toastError);
      } : undefined}
      onToggle={(on) => (on ? fusionOn(catalog) : fusionOff())}
      onAllowAll={() => fusionOn(catalog)}
      fusion={settings?.fusion}
      onFusion={(fusion) => saveSettings({ fusion })}
      subagents={subagentSide}
      onSubagents={(side) => saveSettings({ orchestration: subagentModelPatch(settings?.orchestration, side === 'local' ? 'auto-local' : 'auto-same-provider') })}
      showSubagents={!session?.parentSessionId && chatStrategy(session?.orchestrationMode, settings?.orchestration?.strategy).allowsSpawn}
      subagentNote={providerKind === CLAUDE_CODE_PROVIDER_KIND ? 'Claude Code runs its own subagents, on Claude models.'
        : subagentRoute ? `Subagents run on ${subagentRoute.modelId}, set in Settings › Agents.` : undefined}
      catalog={catalog}
      onOpenModels={() => { setModelMenuOpen(false); useStore.getState().setView('models'); }}
    />
  );
  const movePromptToNewChat = async () => {
    if (!session) throw new Error('Missing source chat');
    const created = await createChatIn(useStore.getState(), foldersLike(useStore.getState(), session));
    let next: Session;
    try {
      const saved = await window.nekko.setSessionOptions(created.id, {
        ...(providerId ? { providerId } : {}),
        ...(modelId && modelId !== AUTO_MODEL_ID ? { modelId } : {}),
        autoModel: modelId === AUTO_MODEL_ID,
        autoProviderSwitch: modelId === AUTO_MODEL_ID && autoSwitch,
        autoQuality,
        fusionPrimary: session.fusionPrimary,
        effort: session.effort,
        offline: session.offline ?? false,
        cloudOnly: session.cloudOnly ?? false,
        incognito: session.incognito ?? false,
        syncOff: session.syncOff ?? false,
        ...(session.privacy ? { privacy: session.privacy } : {}),
        executionMode: session.executionMode ?? 'unified',
        mode: session.mode,
        disabledTools: session.disabledTools ?? [],
        disabledMcpServers: session.disabledMcpServers ?? [],
        disabledConnectors: session.disabledConnectors ?? [],
        ...(session.chatType === 'image' ? { chatType: 'image', imageParams: session.imageParams } : {}),
      }, { chatOnly: true });
      if (!saved) throw new Error('Could not configure new chat');
      next = saved;
    } catch (error) {
      await window.nekko.deleteSession(created.id).catch(() => {});
      throw error;
    }
    // Transfer only unsent text. Attachments are tied to the original chat.
    // Update the flush snapshot before navigation can unmount this composer.
    const text = voiceDraft.current;
    const store = useStore.getState();
    putCachedSession(next);
    addCreatedSession(next);
    if (text.trim()) {
      store.seedComposer(next.id, text, []);
      const remaining = { ...latestDraft.current, text: '' };
      applyComposerDraft(remaining);
      draftSync.current?.update(remaining);
      draftSync.current?.flush();
    }
    setContextChangeNotice(null);
    store.showNewChat(next.id);
  };
  const chooseChatModel = (pid: string, mid: string) => {
    if (session?.messages.length && contextChangeNoticeEnabled && (pid !== pickerProviderId || mid !== pickerModelId)) {
      contextNoticeTrigger.current = paneRef.current?.querySelector('button[aria-haspopup="listbox"]') ?? null;
      setContextChangeNotice('model');
    }
    const patch = chatModelChoice(session, pid, mid);
    void window.nekko.setSessionOptions(sessionId, patch).then((saved) => {
      if (!saved) return;
      pickedModel.current = { sessionId, providerId: pid, modelId: saved.autoModel ? AUTO_MODEL_ID : mid };
      setUnavailableModel(null);
      if (!saved.autoModel) useStore.getState().rememberModel(pid, mid);
      window.dispatchEvent(new CustomEvent('nekko-session-brain', { detail: { id: sessionId, session: saved } }));
    }).catch(toastError);
  };
  const primary = mode !== 'off' ? session?.fusionPrimary : null;
  const pickerProviderId = primary?.providerId ?? providerId;
  const pickerModelId = primary?.modelId ?? modelId;
  const modelControls = (
    <div className="flex min-w-0 shrink items-center gap-2 rounded-lg">
    {(showModel || needsModel) && <ModelPicker
      providers={providers}
      filterProviders={modelProviderFilter}
      providerId={pickerProviderId}
      models={pickerProviderId === providerId ? models : []}
      modelId={pickerModelId}
      recent={recentModels}
      resolvedModelId={resolvedClaudeCodeModel}
      open={modelMenuOpen}
      onOpenChange={openModelMenu}
      needsChoice={needsModel}
      unavailableModel={needsModel ? unavailableModel : null}
      fusionActive={mode !== 'off'}
      fusionOnly={mode === 'provider' ? activeProvider?.label : undefined}
      fusionNext={autoPick ?? undefined}
      fusion={fusionColumn}
      leading={showEffort && <EffortChipBar {...effortProps} />}
      footer={<>
        {/* Effort rides the model menu, as the phone's Model and effort panel has it. */}
        {showEffort && <div className="menu-divider mt-1 shrink-0 px-1"><EffortSection {...effortProps} /></div>}
      </>}
      onProvider={() => {}}
      onModel={chooseChatModel}
    />}
    {/* The model can be hidden with effort kept: then the gauge stands alone. */}
    {!(showModel || needsModel) && showEffort && <EffortSlider {...effortProps} />}
    </div>
  );

  // On the wall, the prompt-reuse tip sits just before the right-aligned context gauge.
  const showReuseTip = !!reuseOffer && paneShown && canSavePrompt && !streaming && !slashMenuOpen && !attachMenuOpen && !savePrompt;
  const promptSuggestions = !imageMode && showReuseTip && <div className={`composer-suggestions ${wallWindow ? '' : 'shrink-0'} flex items-center gap-2 empty:hidden`} data-composer-suggestions>
    <PromptReuseTip
      onDismiss={() => { setReuseOffer(null); composerRef.current?.focus(); }}
      onSave={() => { beginSavePrompt('prompt', reuseOffer); setReuseOffer(null); }}
    />
  </div>;

  // The message box as a panel: not on a new chat's greeting.
  const panel = panelWanted && !cleanStart;
  // The box's bottom row (folder, Configurations, the model, the context meter). Under the bar on the card; in the bar of a panel.
  // Photo and Voice run on this computer and keep no folder: their row is Configurations and the model.
  const agentRow = !imageMode && !voiceMode;
  // Video keeps the folder and the chat's own model (its agent still talks); its Configurations chip replaces the Mode chip.
  const footRow = <>
                {agentRow && <FleetRefused sessionId={sessionId} onSend={() => void send()} onRestore={(text) => { setDraft(text); composerRef.current?.focus(); }} />}
                <div className="composer-foot-row flex min-w-0 items-center gap-2 px-2 pb-2 empty:hidden" data-composer-mode-row>
                  {agentRow && <>
                  <FleetPlaced sessionId={sessionId} />
                  {!videoMode && <ChatControls session={session} isCloudModel={isCloudModel} modelId={modelId} providerId={providerId} onChange={setSession} toolsInWindow only="mode" />}
                  </>}
                  {/* Photo's Configurations (shape, Advanced) and its image model; Voice's Configurations. */}
                  {panelMode && session && <ConfigurationsChip session={session} open={configurationsOpen} onToggle={() => setConfigurationsOpen(!configurationsOpen)} busy={streaming} />}
                  {modelInRow && modelControls}
                  <div className="ml-auto flex min-w-0 items-center gap-2 empty:hidden">
                    {promptSuggestions}
                    {session?.interpret && <button type="button" className="ctl-toggle whitespace-nowrap" aria-pressed="true" data-interpret-chip title={tx('Every message is translated into the other language. Click to stop.')} aria-label={tx('Translating {languages}. Stop', { languages: interpretLabel(session.interpret) })}
                      onClick={() => void window.nekko.setSessionOptions(sessionId, { interpret: null }).then((s) => { if (s) { putCachedSession(s); setSession(s); } }).catch((e) => useStore.getState().pushToast('error', String(e)))}>{interpretLabel(session.interpret)} · {tx('Stop')}</button>}
                    {inChatPane && plusCarries && session?.incognito && <span className="ctl-toggle ctl-toggle-warning whitespace-nowrap" data-incognito-on data-on title={aboutIncognito(INCOGNITO_ON_HINT, isCloudModel)}><IncognitoIcon className="h-3.5 w-3.5" /> {tx('Incognito')}</span>}
                    {(wallWindow || inChatPane) && cache && !streaming && !hasLive && <CacheChip cache={cache} tokens={ctxUsed} auth={activeProvider?.auth} />}
                    {/* A picture costs time here, not tokens. */}
                    {(wallWindow || inChatPane) && !imageMode && usageGauge}
                    {imageMode && lastTook !== null && <span className="whitespace-nowrap text-2xs text-ink-faint" title={tx('How long the last picture with this model took on this computer')} data-last-picture-time>{tx('Last one took {time}', { time: durationText(lastTook) })}</span>}
                  </div>
                </div>
              </>;

  // The chat's details: a row of the composer itself, holding the pieces
  // Settings > What shows has on. In the drawer under the card; in a panel, inside it.
  const detailsRow = !cleanStart && !imageMode && !voiceMode && surface !== 'composer' && (!wallWindow || modelHint || planUsageNotice) && (
    <div className="composer-details is-open empty:hidden" data-composer-details aria-label={tx('Chat details')}>
      {modelHint && <p role="status" data-model-note className="mb-1 flex items-center gap-2 text-xs" style={{ color: unavailableModel ? 'var(--warning)' : 'var(--accent)' }}><span aria-hidden>●</span>{modelHint}</p>}
      {!modelHint && planUsageNotice && <p role="status" data-plan-usage-note={planUsageNotice.kind} className="mb-1 flex items-center gap-2 text-xs" style={{ color: planUsageNotice.kind === 'near-limit' ? 'var(--warning)' : 'var(--ink-soft)' }}><span aria-hidden>●</span>{planUsageNotice.text}</p>}
      {/* The model sits in the bar and the context meter on the row above. */}
      {!wallWindow && <>
        {(showCost || showTools || showInternet || session?.offline) && <div className="flex min-w-0 flex-wrap items-center gap-2">
          {showCost && (
            <LiveUsageChip
              sessionId={sessionId}
              marks={marks}
              measured={turnCostMeasured}
              pendingIn={pendingIn}
              model={modelForCostRef.current}
              provider={activeProvider}
              session={session ?? undefined}
              cost={cost}
              avoidedCosts={avoidedCosts}
              running={streaming}
              unpriced={!!avoidedCosts?.unpricedTokens || (streaming && !getModelPrice(modelForCostRef.current ?? undefined))}
              codeMode={codeModeTotal}
            />
          )}
          <div className="agent-footer-reach ml-auto flex flex-wrap items-center gap-1" data-agent-footer-controls>
            {session && showTools && <>
              <ToolsMenu session={session} onChange={setSession} />
              {session?.executionMode === 'sandbox' ? <span className="text-2xs text-ink-faint">{tx('MCP unavailable in Sandbox')}</span> : <McpMenu />}
            </>}
            {(showInternet || session?.offline) && <InternetToggle session={session} cloudModel={isCloudModel} onToggle={() => { void window.nekko.setSessionOptions(sessionId, { offline: !session?.offline }).then(setSession).catch(e => useStore.getState().pushToast('error', String(e))); }} />}
          </div>
        </div>}
      </>}
    </div>
  );

  const prepareDependencies = window.nekko.prepareDependencies;
  const managedCheckouts = session && prepareDependencies && paneShown && !readOnly && !computer && !otherProfile &&
    !claudeCodeChat && !agentAppProvider ? managedDependencyCheckouts(session, settings?.dependencyProjects) : [];

  return (
    <ChatProfileContext.Provider value={otherProfile}>
    <MarkdownRefs.Provider value={replyRefs}>
    <MarkdownSandbox.Provider value={session?.executionMode === 'sandbox'}>
    <ChatCodeRun.Provider value={codeRun}>
    <ReplyChoicesChat.Provider value={replyChoices}>
    <AutomationProposals.Provider value={automationProposals}>
    <ChatImages.Provider value={chatImages}>
    <Pictures.Provider value={pictureActions}>
    {/* Portaled popups (the Mode panel and its lists) bubble here through React but are not part of the chat. */}
    <div ref={paneRef}
      onDragOver={(e) => { if (acceptsDrop(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={onDropFiles}
      onContextMenu={(e) => { if (surface === 'composer' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('a, img, textarea, [contenteditable], [data-agent-logs]')) return; e.preventDefault(); const picked = window.getSelection(); setChatMenu({ x: e.clientX, y: e.clientY, selection: picked && e.currentTarget.contains(picked.anchorNode) ? picked.toString() : '' }); }} data-session-id={sessionId} data-pane-hidden={paneShown ? undefined : ''} data-chat-surface={surface} data-clean-start={cleanStart || undefined} className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
      {savePrompt && canSavePrompt && <SavePromptDialog kind={savePrompt.kind} initialBody={savePrompt.body} onClose={() => setSavePrompt(null)} />}
      {contextChangeNotice && <ContextChangeNotice tokens={ctx ? ctxUsed : undefined} change={contextChangeNotice} hasAttachments={pendingImages.length + pendingVideos.length + freshPaths.length > 0} onClose={closeContextNotice} onMove={movePromptToNewChat} />}
      {chatMenu && <ContextMenu x={chatMenu.x} y={chatMenu.y} onClose={() => setChatMenu(null)}>
        {chatMenu.selection && <ContextAction onClick={() => { void navigator.clipboard.writeText(chatMenu.selection).catch(() => useStore.getState().pushToast('error', tx("Couldn't copy text."))); setChatMenu(null); }}><CopyIcon className="mr-2 inline h-3.5 w-3.5" />{tx('Copy')}</ContextAction>}
        <ContextAction onClick={() => { void navigator.clipboard.writeText(chatMarkdown()).catch(() => useStore.getState().pushToast('error', tx("Couldn't copy chat."))); setChatMenu(null); }}><CopyIcon className="mr-2 inline h-3.5 w-3.5" />{tx('Copy chat')}</ContextAction>
        <ContextAction onClick={() => { exportChat(); setChatMenu(null); }}><DownloadIcon className="mr-2 inline h-3.5 w-3.5" />{tx('Export as Markdown')}</ContextAction>
        <ContextAction onClick={() => { setAuditOpen(true); setChatMenu(null); }}><ShieldCheckIcon className="mr-2 inline h-3.5 w-3.5" />{tx('Audit trail')}</ContextAction>
      </ContextMenu>}
      {auditOpen && <AuditTrail sessionId={sessionId} incognito={Boolean(session?.incognito)} onClose={() => setAuditOpen(false)} />}
      <section className={`relative isolate flex min-w-0 w-full flex-1 flex-col overflow-x-hidden ${cleanStart ? 'clean-start justify-center' : ''}`} style={canvasShown ? { flex: `0 0 ${PICTURE_CHAT_WIDTH}px` } : undefined}>
        {emptyWave && <PixelWaveBackground wave={emptyWave} visible={paneShown} />}
        {/* The new-chat colour drift: three static palettes crossfaded by
            opacity alone, so the compositor does it without a repaint. */}
        {cleanStart && [1, 2, 3].map((n) => <div key={n} className="clean-start-tint" data-n={n} aria-hidden="true" />)}
        {/* One bar per window. Inside a workspace these ride in the frame's
            title strip, which already shows the chat's name; standalone, the
            chat still needs a header of its own. */}
        {surface !== 'composer' && !cleanStart && (
        <ChatHeader title={session?.title || tx('New chat')} subAgent={Boolean(session?.parentSessionId)} inWall={commandCenter}  metadata={
            session && ((git && showWorktree) || managedCheckouts.length > 0) && (
              <span className="flex min-w-0 shrink items-center gap-1 text-2xs">
                {git && showWorktree && <WorktreeChip session={session} git={git} disabled={hasLive} onChange={setSession} />}
                {prepareDependencies && managedCheckouts.length > 0 && <ManagedDependencies key={session.id} sessionId={session.id}
                  prepare={prepareDependencies} checkouts={managedCheckouts} folders={settings?.workspaces} />}
              </span>
            )}>
            {/* This agent's companions sit with its other tools (Logs) rather
                than in the wall's title bar, where they needed an agent to be
                selected first. On the wall they open beside the window; in
                the Chat view, as windows of the workspace. */}
            {wideEnoughForRail && !planRailOpen && <AgentMonitorButton sessionId={sessionId} subAgents={subagentChildren} backgroundTasks={claudeBackground} planSteps={planSteps} />}
            {/* Find in this chat: the first of the window's header icons, left
                of Changes and Files, in their exact button and icon style. */}
            <button
              type="button"
              className={`btn btn-ghost shrink-0 gap-1 px-2 py-1 text-2xs ${searchOpen ? 'font-medium text-accent' : ''}`}
              onClick={() => (searchOpen ? closeSearch() : openSearch())}
              title={`${tx('Find in this chat')} (${SHORTCUTS.findInChat.label})`}
              aria-label={tx('Find in this chat')}
              aria-pressed={searchOpen}
              data-chat-search-toggle
            >
              <SearchIcon className="h-3.5 w-3.5" />
            </button>
            <AgentCompanionButtons sessionId={sessionId} changeCount={changeSummary.files} added={changeSummary.added} removed={changeSummary.removed} commandCenter={commandCenter} compact={compact} />
            {showLogs && <button
              className="btn btn-ghost shrink-0 px-2 py-1 text-2xs"
              aria-label={tx('Open agent logs')}
              aria-expanded={commandCenter ? logsOpen : undefined}
              disabled={session?.executionMode === 'sandbox'}
              // On the Agents wall the log slides out of this window's right
              // edge as its own drawer (CommandWall lays it out and moves the
              // windows beside it); the Chat view's workbench keeps opening it
              // as a window beside the chat.
              onClick={() => {
                if (session?.executionMode === 'sandbox') return;
                commandCenter ? useWallLogs.getState().toggle(sessionId) : useStore.getState().openTerminalPane(`agent_${sessionId}`);
              }}
              title={tx("Open the agent's command log")}
            >
              {compact ? <TerminalIcon className="h-4 w-4" /> : tx('Logs')}
            </button>}
        </ChatHeader>
        )}
        {surface !== 'composer' && (session?.chatType === 'image' || session?.chatType === 'video') && <MediaAgentWelcome key={session.chatType} kind={session.chatType} />}
        {/* A sub-agent says so across the top, with a way back to the chat that spawned it. */}
        {surface !== 'composer' && !cleanStart && session?.parentSessionId && <SubagentBanner child={session} parentId={session.parentSessionId} onOpenParent={(id) => (commandCenter ? useStore.getState().focusChatOnWall(id, { keepLayout: true }) : useStore.getState().openChatPane(id))} />}

        {surface !== 'composer' && !cleanStart && (
        <div className="relative flex min-h-0 w-full flex-1">
          <ProjectChatContext.Provider value={codingChat}><FoldThoughtsContext.Provider value={!isCloudModel || !showThinking}><SubagentParentContext.Provider value={subagentChildren}><SubagentInheritedModelContext.Provider value={delegationDefaultModel ?? (subagentsInherit && modelId && modelId !== AUTO_MODEL_ID ? modelId : undefined)}><WatchSessionContext.Provider value={sessionId}><WholeOutputContext.Provider value={showWholeOutput}><EditRequestContext.Provider value={editRequestValue}><VirtualTranscript
            ref={transcriptRef}
            rows={rows}
            renderRow={renderRow}
            estimate={estimate}
            cacheKey={sessionId}
            className={`${contentWidth} transcript-column space-y-5`}
            onPinnedChange={onPinnedChange}
            onGrowWhileUnpinned={onGrowWhileUnpinned}
            onNearTop={onNearTop}
            stampOf={transcriptRowStamp}
            reviewRowKey={reviewRowKey}
            onReviewRowVisible={onReviewRowVisible}
            header={welcomeState.welcome ? (

              // On the wall the window's own reveal is the entrance; a second
              // fade here played inside it as a separate animation.
              <div className={`${commandCenter ? '' : 'fade-in '}mt-16 flex flex-col items-center gap-3 text-center`} data-chat-welcome>
                <div className="grid h-12 w-12 place-items-center rounded-2xl" style={{ background: 'var(--accent-soft)' }}><NekkoAvatar size={30} /></div>
                <div>
                  <h2 className="text-base font-semibold">
                    {imageMode ?tx('What should Nekko Agent draw?') : session?.chatType === 'video' ? tx('What story should we make?') : needsModel ? tx('Pick a model to get started') : userName ? tx('What should we work on, {name}?', { name: userName }) : tx('What should Nekko Agent work on?')}
                  </h2>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-ink-faint">
                    {imageMode
                        ? tx('Describe the picture you want: what is in it, where, the light and the style.')
                      : needsModel
                        ? tx('Choose one with the model button under the message box, or let Auto pick per message.')
                        : tx('Ask a question or hand over a task. Use / for skills and prompts, @ to attach files, + for photos, videos and folders. Paste or drop any file.')}
                  </p>
                </div>
                {imageMode && session && surface !== 'transcript' && <PhotoModelSetup session={session} onReady={photoReady} onShown={setPhotoSetupShown} />}
              </div>
            ) : transcriptPending ? <TranscriptSkeleton className="pt-5" />
              : transcriptMissing && computer ? <p data-chat-away className="mx-auto max-w-md pt-10 text-center text-sm text-ink-soft">{tx("This chat isn't saved on this computer yet. It shows here once {computer} is back online.", { computer: computer.name })}</p>
              : session?.savedCopy ? <p data-saved-copy className="mx-auto max-w-md pt-5 text-center text-xs text-ink-faint">{savedCopyNote(session.savedCopy, computer?.name)}</p>
              : session?.omittedMessages && session.earlierPages ? <p data-earlier-messages role="status" className="mx-auto max-w-md pt-5 text-center text-xs text-ink-faint">
                  {earlier === 'loading' ? 'Loading earlier messages…' : <>{earlier === 'failed' ? "Couldn't load earlier messages. " : ''}<button type="button" className="font-medium text-accent hover:underline" onClick={() => { void loadEarlier(); }}>{earlier === 'failed' ? 'Try again' : 'Load earlier messages'}</button></>}
                </p>
              : session?.omittedMessages ? <p data-earlier-messages className="mx-auto max-w-md pt-5 text-center text-xs text-ink-faint">{earlierNote(session.omittedMessages, computer?.name)}</p>
              : undefined}
            footer={
              <>
                {pending && !streaming && !hasLive && !errorNotice && !approval && !question && (
                  <p role="status" className="py-2 text-xs text-ink-soft">{pending.prompt ? tx('Starting chat…') : tx('Sending message…')}</p>
                )}
                {/* The reply being written: repaints once a frame on its own. */}
                {imageMode
                  ? <ImageLiveTurn sessionId={sessionId} streaming={streaming} frame={canvasShown ? null : liveFrame} onStop={stopAvailable ? () => void stopReply() : undefined} />
                  : <LiveTurn sessionId={sessionId} held={held} prs={prs} priorPrUrls={priorPrUrls} onImageClick={setLightbox} pendingCallId={approval?.call.id} worker={workerName} />}
                <LiveReplyStatus
                  sessionId={sessionId}
                  backgroundTasks={claudeBackground}
                  worker={workerName}
                  startedAt={turnStart.current}
                  streaming={streaming}
                  tps={tps}
                  out={turnOut}
                  last={lastTurn}
                  done={doneSummary}
                  persisted={!streaming && !![...(session?.messages ?? [])].reverse().find((m) => m.role === 'assistant')?.turnStats}
                  blocked={errorNotice ? 'Needs attention' : approval ? 'Waiting for approval' : question ? 'Waiting for your answer' : secretAsk ? `Waiting for ${secretAsk.name}` : null}
                />
                <ChatBackgroundWork tasks={claudeBackground} subAgents={subagentChildren} sessionId={sessionId} live={streaming} />
                <div role="group" aria-label={tx('Active watches')} className="empty:hidden">
                  <ActiveWatchChips sessionId={sessionId} />
                  {subagentChildren.map(child => <ActiveWatchChips key={child.id} sessionId={child.id} owner={child.title || "Sub-agent"} />)}
                </div>
                <ConnectivityNotices notices={mergeConnectivityNotices(session?.connectivityNotices, liveConnectivity)} trustChat={computer || syncedHome || importedFrom ? undefined : sessionId} />
                {remoteBlock && <div role="status" data-computer-block={syncedHome ? 'synced' : importedFrom ? 'imported' : ''} className="mx-auto mb-1 flex w-full max-w-3xl items-center gap-3 rounded-lg border px-3 py-1.5 text-xs text-ink-soft" style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}>
                  <span className="min-w-0 flex-1">{remoteBlock}</span>
                  {(syncedHome || importedFrom) && <button type="button" data-continue-here disabled={continuing} className="shrink-0 font-medium text-accent hover:underline disabled:opacity-50"
                    title={importedFrom ? tx('Copy this chat into a new one you can reply in') : tx('Copy this chat to this computer and carry it on here')} onClick={() => { void continueHere(); }}>{importedFrom ? tx('Continue in a new chat') : tx('Continue here')}</button>}
                </div>}
                {question && <div className="conversation-question" data-agent-question>
                  <QuestionCard key={question.callId} request={question} onAnswer={answerQuestion} onSkip={() => answerQuestion([])} tone="attention" actions={questionActions} />
                </div>}
                {secretAsk && <div className="conversation-question" data-agent-secret>
                  <SecretBox key={secretAsk.callId} request={secretAsk} onProvide={(v) => answerSecret(v)} onSkip={() => answerSecret(null)} />
                </div>}
                {showFollowUpChoices && <FollowUpChoices key={liveSuggestions!.forId} options={liveSuggestions!.options} canDelegate={canDelegateFollowUp} onSend={text => { void send(text, suggestedReply); }} />}
                {starAsk && !streaming && !question && !secretAsk && !approval && !errorNotice && !readOnly && <GitHubStarAsk onClose={closeStarAsk} />}
                {repoFolderOffer && !question && !secretAsk && !approval && !readOnly && <RepoFolderOffer suggested={repoFolderOffer} />}
                {/* Claude Code's background tasks (often its own PR watch) wake the chat when they finish, so the turn isn't settled yet. */}
                {!imageMode && <PrWatchContinuation sessionId={sessionId} prs={prs}
                  eligible={canOfferPrWatch(session?.messages ?? [], streaming || claudeBackground > 0 || !!held || !!errorNotice || !!question || !!secretAsk || !!approval)}
                  onContinue={async (prompt) => { await send(prompt); }} />}
                {errorNotice && !question && !streaming && (() => {
                  // A stop the user asked for is not a failure, so it doesn't wear
                  // the failure colour. Either way the run is resumable whenever it
                  // left something behind: the steps it finished are on disk, so
                  // Resume carries on rather than starting the work again.
                  const canResume = canContinueReply;
                  const claudeCode = activeProvider?.kind === CLAUDE_CODE_PROVIDER_KIND;
                  const authProvider = errorNotice === CHATGPT_SIGN_IN_REQUIRED && rejectedChatGptProvider.current
                    ? providers.find((p) => p.id === rejectedChatGptProvider.current)
                    : activeProvider;
                  const interruption = describeInterruption(errorNotice, canResume, claudeCode ? 'Claude Code' : authProvider?.label, authProvider?.kind);
                  // Signed in again from this notice: what is left is to send the message again.
                  const signedIn = interruption.signInExpired && signedInAgain?.notice === errorNotice ? signedInAgain : null;
                  // Signed in again is fixed, not failed: it stops wearing the failure colour.
                  const tone = signedIn ? 'var(--success)' : interruption.paused ? 'var(--warning)' : 'var(--danger)';
                  // A used-up usage limit with a known reset can carry on by itself then.
                  const now = Date.now();
                  // Only the parent can wake a Claude Code subagent, so its chat asks the parent instead of retrying.
                  const subagent = !!session?.claudeCodeSubagent;
                  const lastPrompt = cuts.deleteLast && session?.messages.find((m) => m.id === cuts.deleteLast!.id);
                  const editable = interruption.continues && !subagent && !rowsReadOnly && !!lastPrompt && !isWatchWake(lastPrompt.content);
                  const hasPrompt = !subagent && !!session?.messages.some((m) => m.role === 'user');
                  const resetAt = hasPrompt && !readOnly && !session?.incognito ? usageLimitResetAt(errorNotice, providerLimits, now) : null;
                  const armedAt = session?.turnFailure?.continueAt ?? null;
                  const recoverHere = settings?.recoveryChatIds?.includes(sessionId);
                  const recoveryChoice = hasPrompt && !readOnly && !otherProfile && !session?.incognito && !session?.archivedAt
                    && !approval && !secretAsk && !armedAt && (!interruption.paused || errorNotice === PERSISTED_INTERRUPTION) && !interruption.signInExpired
                    && (errorNotice === PERSISTED_INTERRUPTION || /\b(429|502|503|504|529|overloaded|rate limit|timed out|temporarily unavailable|connection lost|internet connection|terminated)\b/i.test(errorNotice));
                  const scheduleContinue = (at: number | null) => {
                    const turnFailure = { message: errorNotice, afterMessageId: lastMsgId, ...(at ? { continueAt: at } : {}) };
                    window.nekko.setSessionOptions(sessionId, { turnFailure })
                      .then((s) => { if (s) { putCachedSession(s); setSession(s); } })
                      .catch((err) => useStore.getState().pushToast('error', at ? tx('Could not schedule the continue: {error}', { error: String(err) }) : tx('Could not cancel the continue: {error}', { error: String(err) })));
                  };
                  return (
                  <div
                    className="fade-in flex flex-col gap-2 rounded-xl border px-3 py-2 text-xs"
                    style={{
                      borderColor: `color-mix(in srgb, ${tone} 35%, transparent)`,
                      background: `color-mix(in srgb, ${tone} 7%, transparent)`,
                    }}
                    role="alert"
                  >
                    {/* Message on top, actions underneath: beside a long
                        message the buttons wrapped into a ragged column. */}
                    <div className="flex items-start gap-3">
                      <span className="min-w-0 flex-1 text-ink-soft [overflow-wrap:anywhere]">
                        <span className="mr-2 font-medium" style={{ color: tone }}>{subagent ? tx('Subagent stopped') : signedIn ? tx('Signed in') : interruption.title}</span>
                        {subagent
                          ? `${interruption.reason} ${tx('Its work so far is saved; its parent chat can resume it.')}`
                          : signedIn
                            ? <span data-notice-signed-in>{signedIn.who ? tx('Claude Code is signed in as {who}.', { who: signedIn.who }) : tx('Claude Code is signed in.')} {ctx ? tx('Retry sends your message again, approximately {n} input context tokens.', { n: ctxUsed.toLocaleString() }) : tx('Retry sends your message again.')}</span>
                          : <>{interruption.detail} {ctx && !recoveryOffer && (interruption.continues ? tx('Continuing sends approximately {n} input context tokens.', { n: ctxUsed.toLocaleString() }) : tx('Retrying sends approximately {n} input context tokens.', { n: ctxUsed.toLocaleString() }))} {!recoveryOffer && tx('Provider caching and billing vary.')}</>}
                      </span>
                      <button className="shrink-0 rounded-sm p-0.5 text-ink-faint hover:text-ink" title={tx('Dismiss')} disabled={!!recovering} onClick={() => {
                        setDismissedInterruption(lastMsgId ?? null);
                        setErrorNotice(null);
                        void window.nekko.setSessionOptions(sessionId, { turnFailure: null }).catch(() => {});
                      }}>
                        <CloseIcon className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 empty:hidden">
                    {/* Retry only fails again until the sign-in is fixed, so the
                        fix sits here: the provider's own sign-in when it has one,
                        otherwise its card in Models (a key or a Claude account). */}
                    {interruption.signInExpired && !signedIn && activeProvider && !readOnly
                      && (errorNotice !== CHATGPT_SIGN_IN_REQUIRED || authProvider?.id === activeProvider.id && authProvider.enabled && authProvider.kind === 'chatgpt')
                      && (claudeCode
                      ? <ClaudeSignInAgain provider={activeProvider} onSignedIn={(who) => setSignedInAgain({ notice: errorNotice, who })} />
                      : activeProvider.auth === 'subscription' && SUBSCRIPTION_KINDS[activeProvider.kind]
                      ? <DockSignIn key={activeProvider.id} provider={activeProvider} onSignedIn={activeProvider.kind === 'chatgpt' ? notifyModelsChanged : () => {}} />
                      : <button className="btn btn-outline shrink-0 px-3 py-0.5 text-2xs" data-notice-fix-sign-in
                          title={tx('Fix the {provider} sign-in or key in Models', { provider: activeProvider.label })}
                          onClick={() => useStore.getState().setView('models')}>
                          {tx('Fix in Models')}
                        </button>)}
                    {interruption.needsFolder && !session?.workspaceId && !readOnly && (
                      <button className="btn btn-primary shrink-0 px-3 py-0.5 text-2xs" data-notice-add-folder
                        title={tx('Choose the folder this chat works in, then retry')}
                        onClick={() => openFolderPicker(sessionId)}>
                        {tx('Add folder…')}
                      </button>
                    )}
                    {hasPrompt && (
                      <button className={`btn ${interruption.signInExpired && !signedIn || interruption.needsFolder && !session?.workspaceId ? 'btn-outline' : 'btn-primary'} shrink-0 px-3 py-0.5 text-2xs`}
                        data-notice-resume disabled={!!recovering}
                        title={!interruption.continues ? tx('Retry using the saved conversation and work')
                          : changedSinceTurn.length ? tx('Continue from here with what you changed: {what}', { what: changedSinceTurn.join(', ') })
                          : tx('Continue from here')} onClick={() => void resumeRun()}>
                        {!interruption.continues ? tx('Retry') : changedSinceTurn.length ? tx('Continue with changes') : tx('Continue')}
                      </button>
                    )}
                    {recoveryOffer && (recovering || compaction?.state !== 'running') && <>
                      <button type="button" className="btn btn-ghost shrink-0" data-notice-lightweight disabled={!!recovering}
                        title={tx('Continue with up to 32,000 bytes of prior history, including message fields. Some history may be left out. The saved conversation stays intact.')}
                        onClick={() => void resumeRun('lightweight')}>{tx('Lightweight continue')}</button>
                      {recoveryOffer.compact && <button type="button" className="btn btn-ghost shrink-0" data-notice-compact disabled={!!recovering}
                        title={tx('Summarize older messages, then continue in this chat. Summarizing makes separate model requests, may incur charges, and can affect later replies.')}
                        onClick={() => void resumeRun('compact')}>{tx('Compact & Continue')}</button>}
                    </>}
                    {recoveryChoice && !settings?.automaticRecovery && (['chat', 'app'] as const).map(scope => {
                      const here = scope === 'chat';
                      if (here && recoverHere) return null;
                      return <button key={scope} type="button" disabled={!!recovering} className="btn btn-outline shrink-0 px-3 py-0.5 text-2xs"
                        title={tx('Continue now and retry future interruptions automatically. Provider charges may apply.')}
                        onClick={async (event) => {
                          const button = event.currentTarget;
                          button.disabled = true;
                          try {
                            const next = await window.nekko.updateSettings(here
                              ? { recoveryChatIds: [...(settings?.recoveryChatIds ?? []), sessionId] }
                              : { automaticRecovery: true });
                            const current = button.isConnected;
                            useStore.setState({ settings: next });
                            if (current) await resumeRun();
                          } catch (error) { button.disabled = false; toastError(error); }
                        }}>{here ? tx('Auto-recover this agent') : tx('Auto-recover all agents')}</button>;
                    })}
                    {editable && (
                      <button className="btn btn-outline shrink-0 px-3 py-0.5 text-2xs" data-notice-edit disabled={!!recovering}
                        title={tx('Edit your message and send it again; this reply is replaced')}
                        onClick={() => editMessage(lastPrompt.id)}>
                        {tx('Edit message')}
                      </button>
                    )}
                    {subagent && session?.parentSessionId && !readOnly && (
                      <button className="btn btn-primary shrink-0 px-3 py-0.5 text-2xs" data-notice-ask-parent disabled={askingParent}
                        title={tx('Ask the chat that started this subagent to wake it, so it carries on from where it stopped')}
                        onClick={() => void askParentToResume()}>
                        {tx('Ask parent to resume')}
                      </button>
                    )}
                    {!recovering && <ContinueAtReset resetAt={resetAt} armedAt={armedAt} now={now} onSchedule={scheduleContinue} />}
                    {cuts.deleteLast && !readOnly && !subagent && (
                      <button className="btn btn-outline shrink-0 px-3 py-0.5 text-2xs" data-notice-delete disabled={!!recovering}
                        title={tx('Delete your last message and anything after it, then write it again (for example without the picture)')}
                        onClick={() => onDelete(cuts.deleteLast!.id)}>
                        {tx('Delete last message')}
                      </button>
                    )}
                    </div>
                    {recovering && <span className="text-ink-soft fade-in" role="status">{recovering === 'compact' ? tx('Compacting before continuing…') : tx('Checking the chat before continuing…')}</span>}
                  </div>
                  );
                })()}
                {/* Claude Code (and any other agent app) keeps and compacts its chat's context
                    itself, so Nekko neither warns nor compacts it. */}
                {activeProvider?.kind !== CLAUDE_CODE_PROVIDER_KIND && activeProvider?.kind !== 'acp-agent' && (
                  <LiveContextWarning
                    sessionId={sessionId}
                    marks={marks}
                    baseUsed={ctxUsed}
                    windowTokens={selectedModelInfo?.contextLength ?? ctx?.contextWindow ?? 0}
                    session={session}
                    streaming={streaming || !!recovering}
                    onCompacted={onCompacted}
                  />
                )}
                {cache && cacheExpired && !streaming && !hasLive && !readOnly && (
                  <CacheExpiredNote
                    cache={cache}
                    tokens={ctxUsed}
                    conversationTokens={conversationTokens}
                    auth={activeProvider?.auth}
                    onNewChat={() => { void useStore.getState().newChat(session?.workspaceId); }}
                    onSummarize={() => {
                      void window.nekko.compactSession(sessionId, { newChat: true }).then((landed) => {
                        void useStore.getState().refreshSessions().catch(() => {});
                        if (landed.id !== sessionId) useStore.getState().openChatPane(landed.id);
                      }).catch(toastError);
                    }}
                  />
                )}

              </>
            }
          /></EditRequestContext.Provider></WholeOutputContext.Provider></WatchSessionContext.Provider></SubagentInheritedModelContext.Provider></SubagentParentContext.Provider></FoldThoughtsContext.Provider></ProjectChatContext.Provider>
          {searchOpen && (
            <ChatSearchBar
              key={searchEpoch}
              initialQuery={searchSeed}
              rows={rows}
              scrollRoot={transcriptScroller}
              transcript={transcriptRef}
              onClose={closeSearch}
              onQuery={setSearching}
              more={!!session?.earlierPages && !!session.omittedMessages && earlier !== 'failed'}
            />
          )}
          {showJump && (
            <button
              data-scroll-latest
              className="fade-in absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-line px-3 py-1 text-xs font-medium text-ink-soft shadow-(--shadow-md) hover:text-ink"
              style={{ background: 'var(--surface)' }}
              onClick={jumpToLatest}
            >
              {tx('↓ Scroll to latest')}
            </button>
          )}
          <NekkoUnderPage sessionId={sessionId} nekko={nekko} onRefresh={refreshThisChat} />
        </div>
        )}

        {/* Beside a composer the bar sits in its column, under the floating plan; without one it keeps its own row. */}
        {approval && surface !== 'composer' && (readOnly || surface === 'transcript') && <ApprovalBar approval={approval} onDecide={approve} onChooseWebTask={chooseWebTask} computerName={computer?.name} />}

        {readOnly ? (
          surface === 'transcript' ? null : <ArchivedChatBar sessionId={sessionId} contentWidth={contentWidth} archivedAt={session?.archivedAt ?? null} />
        ) : surface === 'transcript' ? null : (
        <div ref={composerSectionRef} data-composer-panel={panel ? (panelState.hidden ? 'hidden' : 'shown') : undefined} data-panel-max={(panel && panelState.maximised && !panelState.hidden) || undefined} className={`composer-section relative ${commandCenter ? '' : cleanStart ? 'px-4' : 'px-1'} pb-1 pt-1`} data-wall-composer={wallWindow || undefined}>
          {cleanStart && <CleanStartGreeting sessionId={windowKey(sessionId)} createdAt={session?.createdAt} kind={imageMode ? 'photo' : 'agent'} title={imageMode && photoSetupShown ? tx('Let’s get photo mode set up.') : imageMode && pendingImages.length ? tx('What should change?') : videoMode ? (pendingImages.length ? tx('What should move?') : tx('What happens in it?')) : firstChat ? firstChatGreeting(userName) : undefined} />}
                    <div className={`composer-column mx-auto ${commandCenter ? 'w-[min(98%,calc(100%-8px))]' : cleanStart ? 'w-[min(90%,calc(100%-8px))]' : 'w-full'}`} style={cleanStart ? undefined : commandCenter ? { width: 'min(98%, calc(100% - 8px))' } : undefined}>
            {!cleanStart && surface !== 'composer' && <WebTaskStrip key={sessionId} sessionId={sessionId} streaming={streaming} />}
            {approval && surface !== 'composer' && <ApprovalBar docked approval={approval} onDecide={approve} onChooseWebTask={chooseWebTask} computerName={computer?.name} />}
            {/* Folded away while the agent waits on the person, so it never covers the question or the approval above it (#3288). */}
            {!cleanStart && !question && !approval && (
              <PlanSheet key={sessionId + '-plan'} sessionId={sessionId} session={session} streaming={streaming} prs={prs} basePath={artifactBasePath} onOpenChild={commandCenter ? (id) => useStore.getState().focusChatOnWall(id, { keepLayout: true }) : undefined} />
            )}
            {!cleanStart && !question && !approval && (
              <SubagentWaitNotice sessionId={sessionId} onOpen={commandCenter ? (id) => useStore.getState().focusChatOnWall(id, { keepLayout: true }) : (id) => useStore.getState().openChatPane(id)} />
            )}

            {!cleanStart && <ScreenAccessCard sessionId={sessionId} />}
            {chatLong && (
              <div className="chat-long-note" role="status" data-chat-long>
                <span className="min-w-0 flex-1">{tx('This chat is getting long. Starting fresh saves about {n} tokens.', { n: formatContextTokens(conversationTokens) })}</span>
                <button type="button" className="btn btn-outline h-7 px-2.5 py-0 text-xs" onClick={() => { void useStore.getState().newChat(session?.workspaceId); }}>{tx('Start fresh')}</button>
                <button type="button" className="btn btn-ghost h-7 px-2 py-0 text-xs" aria-label={tx('Dismiss')} title={tx('Dismiss')} onClick={() => { LONG_DISMISSED.add(sessionId); setLongDismissed((n) => n + 1); }}>{tx('Not now')}</button>
              </div>
            )}
            {showChatGptReconnect && activeProvider && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 text-xs" data-chatgpt-reconnect>
                <span role="status" className="text-warning-text">{tx('Reconnect your ChatGPT account to use its models.')}</span>
                <DockSignIn key={activeProvider.id} provider={activeProvider} label={tx('Reconnect ChatGPT')} onSignedIn={notifyModelsChanged} />
              </div>
            )}
            <div className="composer relative" data-composer-style={panel ? 'panel' : undefined} style={panel && panelState.height && !panelState.hidden && !panelState.maximised ? { height: panelState.height } : undefined} data-photo-setup-open={(cleanStart && imageMode && photoSetupShown) || undefined}>
            {panel && <ComposerPanelHead queued={queued.length} hidden={panelState.hidden} maximised={panelState.maximised} />}
            {cleanStart && imageMode && session && <div data-photo-setup-slot><PhotoModelSetup session={session} onReady={photoReady} onShown={setPhotoSetupShown} /></div>}
            {/* The resize grip is part of the box: a wide invisible hit area on
                its top border, with a pill that lights up there on hover. */}
            {surface !== 'composer' && !cleanStart && <div
              className="group absolute inset-x-0 -top-2 z-10 h-3 cursor-row-resize"
              onPointerDown={panel ? startPanelDrag : startComposerResize}
              onDoubleClick={panel ? () => setComposerPanelHeight(null) : resetComposerHeight}
              role="separator"
              aria-orientation="horizontal"
              aria-label={tx('Resize the message box')}
              title={tx('Drag to resize the message box · double-click to reset')}
            >
              <span className="absolute left-1/2 top-[5px] h-1.5 w-10 -translate-x-1/2 rounded-full opacity-0 transition-opacity group-hover:opacity-100" style={{ background: 'var(--accent)' }} />
            </div>}
            {/* Winter's snow on the box, under his paws; never over the approval bar docked to the same edge. */}
            {surface === 'full' && !approval && settings?.themePreset === 'winter' && <SnowLedge />}
            {/* The per-chat Nekko peeks over the composer's left end and watches
                its caret; wall windows and the lone composer surface already
                carry their own picker, and a new chat has the greeting cat.
                While an approval waits he ducks behind the composer's edge:
                his head would sit over the approval bar's buttons, Deny
                included. */}
            {surface === 'full' && !cleanStart && <ChatMascot
              enabled={settings?.mascotEnabled ?? true}
              away={!!approval}
              ref={nekko}
              working={streaming || hasLive}
              hat={seasonalHat(settings?.themePreset)}
            />}
            {compact && !wallWindow && stripShown && (
              <div className="composer-summary">
                <button
                  className="composer-summary-chip"
                  onClick={() => setControlsOpen((o) => !o)}
                  aria-expanded={controlsOpen}
                  title={controlsOpen ? tx('Hide the model, mode and tool controls') : tx('Show the model, mode and tool controls for this chat')}
                >
                  <span className="composer-summary-model">{imageMode ? tx('Image') : modelId === AUTO_MODEL_ID ? tx('Fusion') : selectedModelInfo?.name ?? modelId ?? tx('Pick a model')}</span>
                  <span className="composer-summary-meta">
                    {!imageMode && ` \u00b7 ${CHAT_MODE_LABEL[session?.mode ?? settings?.defaultChatMode ?? 'guardrails']}`}
                    {session?.offline && ` · ${tx('Offline')}`}
                    {session?.incognito && <>{' · '}<span className="text-warning-text" data-incognito-summary>{tx('Incognito')}</span></>}
                  </span>
                  <span className="ctl-caret">{controlsOpen ? '\u25b4' : '\u25be'}</span>
                </button>
              </div>
            )}
            {header && (
              <div className="composer-head flex min-w-0 items-center gap-2 border-b border-line px-2 py-1 text-xs" data-composer-head>
                {header}
              </div>
            )}
            {showControls && !header && !wallWindow && stripShown && (<>
            {/* Chat-wide switches live at the top of the input surface; the
                model and its effort sit in the bottom bar beside Send.
                One row, never wraps: a longer mode or model label must not
                nudge the editor's height. Items that overflow clip. */}
            <div data-composer-strip className="flex min-w-0 items-center gap-1 overflow-hidden border-b border-line px-2 py-1">
              <div className="min-w-0 shrink">
              <ChatControls
                hideMode
                hidePrivacy={!showPrivacy}
                session={session}
                isCloudModel={isCloudModel}
                modelId={modelId ?? undefined}
                providerId={providerId}
                onChange={setSession}
                draft={draft}
                toolsInWindow
              />
              </div>
              {!imageMode && (<>
              {thinking ? (
                <span
                  className="ctl-toggle ctl-toggle-on whitespace-nowrap"
                  title={tx('The model streamed reasoning while writing this reply')}
                >
                  <span className={`ctl-dot ${streaming ? 'animate-pulse' : ''}`} />
                  <ThoughtIcon className="h-3 w-3" /> {tx('Thinking')}
                </span>
              ) : null}
              </>)}
            </div>
            </>)}
            {imageMode && session && editOffer && <EditModelOffer session={session} onReady={photoReady} onDismiss={() => setEditOffer(false)} />}
            {voiceMode && session && !configurationsOpen && !RUNNABLE_VOICE_TASKS.has(voiceParamsOf(session).task) && (
              <p className="px-3 pt-2 text-2xs text-ink-faint" data-voice-not-yet>{voiceTaskNotYet(VOICE_TASKS.find((t) => t.value === voiceParamsOf(session).task)?.label ?? 'This task')}</p>
            )}

            {/* Queued follow-ups expand inside the same surface as the input. */}
            <div className={`collapse-wrap ${queued.length > 0 ? '' : 'collapsed'}`} aria-hidden={queued.length === 0}>
              <div className="min-h-0 overflow-hidden">
                <div className="composer-queue border-b border-line bg-surface-2 px-3 py-2" data-composer-queue>
                  <div className="mb-1 flex items-center gap-2 text-xs text-ink-soft">
                    <ListIcon className="h-3 w-3" /> {stopAvailable ? tx('Queued · {n} waiting for the agent', { n: queued.length }) : tx('Queued · {n} waiting to run', { n: queued.length })}
                  </div>
                  <div className="space-y-1">
                    {queued.map((q, i) => {
                      const payload = queueItemPayload(q);
                      const label = queuedTitle(q);
                      return (
                      <div key={i} className="flex items-center gap-2 text-xs">
                        <span className="shrink-0 text-2xs tabular-nums text-ink-faint">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-ink-soft" title={label}>{payload.text || tx('(no text)')}</span>
                        {skillNamesOf(payload.skill).map((name) => <span key={name} className="skill-pill shrink-0 text-2xs" title={tx('Skill: {name}', { name })}><span className="skill-pill-slash">/</span>{name}</span>)}
                        {!!payload.images?.length && <span className="shrink-0 rounded-full border border-line px-2 py-px text-2xs text-ink-faint">{payload.images.length === 1 ? tx('1 image') : tx('{n} images', { n: payload.images.length })}</span>}
                        {canControlRun && (stopAvailable || engineRunning === false) && (
                          <button type="button" className="btn btn-ghost shrink-0 px-2 text-xs" title={stopAvailable ? tx('Stops the reply and sends this now') : undefined} onClick={() => void sendQueuedNow(i, stopAvailable)}>
                            {stopAvailable ? tx('Interrupt and send now') : tx('Send now')}
                          </button>
                        )}
                        <button
                          className="shrink-0 rounded-sm px-1 text-ink-faint hover:text-(--danger)"
                          title={tx('Remove from queue')}
                          onClick={() => removeQueued(i)}
                        >
                          ✕
                        </button>
                      </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            <div className="composer-editing-body relative w-full">
              {atMenuOpen && (
                <div
                  className="card absolute bottom-full left-0 z-40 mb-2 w-full max-w-md overflow-hidden p-2 shadow-(--shadow-float)"
                  id={`at-menu-${sessionId}`}
                  role="listbox"
                  aria-label={tx('Attach a file')}
                >
                  <div className="px-2 py-1 text-xs text-ink-soft">{tx('Attach a file')}</div>
                  {atMatches.length === 0 ? (
                    <div className="px-3 py-1 text-2xs text-ink-faint">{atFiles.length === 0 ? tx('Attach a project folder (+ → Folder) to mention its files.') : tx('No matching files.')}</div>
                  ) : (
                    atMatches.map((f, i) => (
                      <button
                        key={f.path}
                        role="option"
                        aria-selected={i === menuSel}
                        className={`flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left hover:bg-surface-2 ${i === menuSel ? 'bg-surface-2' : ''}`}
                        onClick={() => pickFile(f)}
                        onMouseEnter={() => setMenuSel(i)}
                      >
                        <span className="font-mono text-xs text-accent">@{f.relPath}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
              {slashMenuOpen && (
                <div
                  className="card absolute bottom-full left-0 z-40 mb-2 flex max-h-80 w-full max-w-lg flex-col p-2 shadow-(--shadow-float)"
                  id={`slash-menu-${sessionId}`}
                  role="listbox"
                  aria-label={tx('Skills and saved prompts')}
                >
                  <div className="grid min-h-0 grid-cols-2 gap-2">
                    <div role="group" aria-label={tx('Skills')} className="flex min-h-0 min-w-0 flex-col">
                      <div aria-hidden="true" className="shrink-0 px-2 py-1 text-xs text-ink-soft">{tx('Skills')}</div>
                      <div className="min-h-0 flex-1 overflow-y-auto">
                        {skillMatches.map((sk, i) => (
                          <button key={sk.id} type="button" role="option" tabIndex={-1}
                            id={slashOptionId(i)} aria-selected={i === slashSelected}
                            data-slash-skill={sk.name} data-checked={slashChecked('skill', sk.name) || undefined}
                            className={`flex w-full flex-col rounded-lg px-2 py-1 text-left hover:bg-surface-2 ${i === slashSelected ? 'bg-surface-2' : ''} ${slashChecked('skill', sk.name) ? 'bg-accent-soft' : ''}`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => toggleSlashIndex(i)} onMouseEnter={() => setMenuSel(i)} title={sk.description}>
                            <span className="w-full truncate font-mono text-xs text-ink">{slashChecked('skill', sk.name) && <span className="mr-1 text-accent" aria-label={tx('Picked')}>✓</span>}{sk.highlighted && <span className="mr-1 text-accent">★</span>}/{sk.name}</span>
                            <span className="w-full truncate text-2xs text-ink-faint">{sk.description}</span>
                          </button>
                        ))}
                        {!skillMatches.length && <p className="px-2 py-1 text-xs text-ink-faint">{tx('No matching skills')}</p>}
                      </div>
                      {slashSaveRow(saveSkillAction, skillMatches.length)}
                    </div>
                    <div role="group" aria-label={tx('Saved prompts')} className="flex min-h-0 min-w-0 flex-col">
                      <div aria-hidden="true" className="shrink-0 px-2 py-1 text-xs text-ink-soft">{tx('Saved prompts')}</div>
                      <div className="min-h-0 flex-1 overflow-y-auto">
                        {slashMatches.map((p, i) => {
                          const idx = promptStart + i;
                          return <button key={p.id} type="button" role="option" tabIndex={-1}
                            id={slashOptionId(idx)} aria-selected={idx === slashSelected}
                            data-slash-prompt={p.id} data-checked={slashChecked('prompt', p.id) || undefined}
                            className={`flex w-full flex-col rounded-lg px-2 py-1 text-left hover:bg-surface-2 ${idx === slashSelected ? 'bg-surface-2' : ''} ${slashChecked('prompt', p.id) ? 'bg-accent-soft' : ''}`}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => toggleSlashIndex(idx)} onMouseEnter={() => setMenuSel(idx)}>
                            <span className="w-full truncate font-mono text-xs text-ink">{slashChecked('prompt', p.id) && <span className="mr-1 text-accent" aria-label={tx('Picked')}>✓</span>}/{p.name}</span>
                            <span className="w-full truncate text-2xs text-ink-faint">{p.from ? `${tx('From {plugin}', { plugin: p.from })} · ` : ''}{p.body}</span>
                          </button>;
                        })}
                        {!slashMatches.length && <p className="px-2 py-1 text-xs text-ink-faint">{tx('No matching prompts')}</p>}
                      </div>
                      {slashSaveRow(savePromptAction, promptStart + slashMatches.length)}
                    </div>
                  </div>
                  <div className="mt-1 flex shrink-0 items-center justify-end gap-2 border-t border-line pt-1">
                    <span className="min-w-0 flex-1 truncate px-2 text-2xs text-ink-faint">{tx('Pick as many as you like')}</span>
                    <button type="button" data-slash-done className="rounded-lg px-3 py-1 text-xs text-accent hover:bg-surface-2"
                      onMouseDown={(e) => e.preventDefault()} onClick={finishSlash}>{tx('Done')}</button>
                  </div>
                </div>
              )}
                 <SimulatorStatus sessionId={sessionId} onOpen={showSimulator} />
                 {/* Attachments ride inside the composer, at the top, separated by
                    a hairline. Floated above it they covered the instrument
                    strip. */}
                {panelMode && session && configurationsOpen && !(cleanStart && imageMode && photoSetupShown) && <ConfigurationsPanel session={session} onChange={setSession} busy={streaming} stage={stagePhotos} onFold={() => setConfigurationsOpen(false)} />}
                {(pendingImages.length > Number(stagedImages) || pendingVideos.length > 0 || (session?.attachedPaths?.length ?? 0) > 0) && (
                  <div className="flex max-h-40 shrink-0 flex-wrap items-center gap-2 overflow-y-auto border-b border-line px-3 py-2" data-composer-attachments>
                    {pendingVideos.map((video, i) => (
                      <div key={`v-${video.slice(0, 24)}-${i}`} className="composer-media-in group relative shrink-0">
                        <video
                          src={video}
                          muted
                          playsInline
                          preload="metadata"
                          className="h-16 w-24 rounded-lg border border-line bg-black object-cover"
                          title={tx('Pending video attachment')}
                          onMouseEnter={(e) => { void e.currentTarget.play().catch(() => {}); }}
                          onMouseLeave={(e) => { e.currentTarget.pause(); e.currentTarget.currentTime = 0; }}
                        />
                        <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/60 px-1 text-xs text-white">{tx('Video')}</span>
                        <button
                          className="absolute -right-1 -top-1 hidden h-4 w-4 rounded-full bg-ink text-2xs leading-4 text-paper group-hover:block touch:block"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingVideos((current) => current.filter((_, index) => index !== i));
                          }}
                          title={tx('Remove video')}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    {pendingImages.map((image, i) => i < Number(stagedImages) ? null : (
                      <div key={`${image.slice(0, 24)}-${i}`} className="composer-media-in group relative shrink-0">
                        <img
                          src={image}
                          alt={tx('Pending attachment {n}', { n: i + 1 })}
                          className="h-16 w-16 cursor-pointer rounded-lg border border-line object-cover"
                          onClick={() => setLightbox(image)}
                          onContextMenu={(e) => openImageMenu(e, image)}
                          title={tx('Click to preview · right-click to copy or save')}
                        />
                        <button
                          className="absolute -right-1 -top-1 hidden h-4 w-4 rounded-full bg-ink text-2xs leading-4 text-paper group-hover:block touch:block"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingImages((current) => current.filter((_, index) => index !== i));
                          }}
                          title={tx('Remove image')}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    {/* Files attached to the chat, each saying what this model gets from it. */}
                    <AttachedFiles
                      paths={session?.attachedPaths ?? []}
                      added={addedPaths}
                      support={mediaSupport}
                      opensFiles={claudeCodeChat}
                      notes={attachmentNotes}
                      onRemove={(path) => { void removeAttachedPath(path); }}
                    />
                  </div>
                )}
                {needsVisionFile && <VisionFile key={activeModel.id} modelId={activeModel.id} name={modelLabel} photo={pendingImages.length > 0} />}
                {activeSkills.length > 0 && (
                  <div className="flex shrink-0 items-center gap-2 px-5 pt-2" data-composer-skill>
                    <PillList
                      noun="skill"
                      prefix="/"
                      items={activeSkills.map((k) => ({ id: k.name, label: k.name, title: k.description }))}
                      onRemove={(name) => useStore.getState().removeActiveSkill(sessionId, name)}
                    />
                    <span className="truncate text-2xs text-ink-faint">
                      {tx('Runs on send · shown in context →')}
                    </span>
                  </div>
                )}
                <SavedPromptPills sessionId={sessionId} ids={session?.savedPromptIds ?? []} prompts={ownPrompts} onSaved={setSession} />
                <div
                  className="composer-editor-wrap relative"
                >
                  {/* The → badge announces the ghost-accept key, top-right in the
                      editor's padding so it never overlaps the text. */}
                  {ghostSuggestion && (
                    <span
                      className="pointer-events-none absolute right-3 top-3 z-10 select-none rounded-md border border-line bg-surface-2 px-2 py-0.5 font-mono text-2xs leading-none text-ink-faint"
                      aria-hidden
                    >
                      →
                    </span>
                  )}
                  <MarkdownEditor
                    ref={composerRef}
                    className="relative min-h-[36px] w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-5 pb-1 pt-3 text-sm leading-[20px] text-ink caret-ink outline-hidden [scrollbar-gutter:stable] empty:before:block empty:before:truncate empty:before:content-[attr(data-placeholder)] empty:before:text-ink-faint"
                    placeholder={remoteBlock ? remoteBlock : imageMode ? (pendingImages.length ? tx('Say what to change…') : tx('Describe your picture: who or what, where, the light, the style…')) : videoMode && !streaming ? (pendingImages.length ? tx('Say what moves in this photo…') : tx('Describe the clip: what happens, how the camera moves…')) : voiceMode ? tx('Type or paste what to say, or attach a file, video or recording') : streaming ? tx('Add a message for the agent…') : ghostSuggestion ?? tx('Message Nekko Agent…  (/ for prompts, @ to attach files)')}
                    value={pending?.prompt && draft.trim() === pending.prompt.content ? '' : draft}
                    aria-expanded={slashMenuOpen || atMenuOpen}
                    aria-activedescendant={slashMenuOpen ? slashOptionId(slashSelected) : undefined}
                    aria-controls={slashMenuOpen ? `slash-menu-${sessionId}` : atMenuOpen ? `at-menu-${sessionId}` : undefined}
                    onChange={(text) => { setDraft(text); setCaret(composerCaret()); setMenuClosed(false); }}
                    onPaste={imageMode ? onPhotoPaste : onPaste}
                    onKeyDown={onComposerKeyDown}
                    disabled={!canCompose || !!pending?.prompt}
                    privacyMarks={shieldMarks}
                  />
                  <ComposerFocus target={composerRef} sessionId={sessionId} ready={canCompose && !pending?.prompt} />
                </div>
                <div className="composer-bar flex items-center gap-2 px-2 pb-2 pt-1">
                  {imageMode && (<>
                    <button
                      type="button"
                      className="action-target composer-bar-button grid place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
                      onClick={() => photoInputRef.current?.click()}
                      title={tx('Add a photo to edit')}
                      aria-label={tx('Add a photo to edit')}
                      data-photo-attach
                    >
                      <PhotoIcon className="h-4 w-4" />
                    </button>
                  </>)}
                  {(imageMode || videoMode) && (
                    <input
                      ref={photoInputRef}
                      className="hidden"
                      type="file"
                      accept="image/png,image/jpeg,image/webp,.heic,.heif"
                      multiple={imageMode}
                      onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        if (files.length) addPhotoFiles(files);
                        e.target.value = '';
                      }}
                    />
                  )}
                  {!imageMode && (<>
                  <div
                    ref={attachMenuRef}
                    className="relative"
                    onKeyDown={(e) => {
                      if (e.key !== 'Escape' || !attachMenuOpen) return;
                      e.stopPropagation();
                      // Escape closes the active flyout first, then the menu.
                      if (attachSection) {
                        cancelAttachFlyClose();
                        setAttachSection(null);
                        attachSectionRowRef.current?.focus();
                      } else closeAttachMenu(true);
                    }}
                  >
                    <button
                      ref={attachButtonRef}
                      className="action-target composer-bar-button grid place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
                      onClick={() => (attachMenuOpen ? closeAttachMenu() : setAttachMenuOpen(true))}
                      title={tx('Add a photo, video, file, folder, or skill')}
                      aria-label={tx('Add a photo, video, file, folder, or skill')}
                      aria-haspopup="menu"
                      aria-expanded={attachMenuOpen}
                    >
                      <PlusIcon className="h-4 w-4" />
                    </button>
                    {attachMenuOpen && (
                      <div ref={attachPanelRef} className={`card absolute bottom-full left-0 z-40 mb-2 w-60 p-2 shadow-(--shadow-float) ${attachInline ? 'max-h-(--attach-space-above) overflow-y-auto overscroll-contain' : ''}`} role="menu">
                        {/* Photo / Video follows the picked model: a text-only
                            model greys the row and says why, instead of taking
                            a picture it will never see. */}
                        <button
                          role="menuitem"
                          className={`flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs ${mediaDisabled ? 'cursor-not-allowed text-ink-faint' : 'hover:bg-surface-2'}`}
                          onClick={() => { if (mediaDisabled) return; closeAttachMenu(); imageInputRef.current?.click(); }}
                          onMouseEnter={dismissAttachFly}
                          aria-disabled={mediaDisabled}
                          title={mediaDisabled ? photoNotice ?? undefined : videoNotice ?? undefined}
                          data-composer-media
                        >
                          <PhotoIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="flex-1">{tx('Photo / Video')}</span>
                          {!mediaDisabled && mediaSupport.video === 'no' && <span className="text-2xs text-ink-faint">{tx('videos as files')}</span>}
                        </button>
                        {(mediaDisabled || (mediaSupport.image !== 'yes' || mediaSupport.video !== 'yes')) && (
                          <p className="px-3 pb-1 text-2xs leading-snug text-ink-faint" role="note" data-composer-media-note>
                            {mediaDisabled ? photoNotice : mediaSupport.image !== 'yes' ? photoNotice : videoNotice}
                          </p>
                        )}
                        <button
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                          onClick={() => { closeAttachMenu(); fileInputRef.current?.click(); }}
                          onMouseEnter={dismissAttachFly}
                        >
                          <FileIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="flex-1">{tx('File')}</span>
                        </button>
                        <button
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                          onClick={() => {
                            closeAttachMenu();
                            // The native picker browses this computer; a chat on another one adds that computer's folders.
                            if (computerIdOf(sessionId)) { openFolderPicker(sessionId); return; }
                            const chat = useStore.getState().sessions.find((x) => x.id === sessionId) ?? session;
                            addFolderToChat(sessionId, chat, 'include')
                              .then((s) => { if (s) setSession(s); })
                              .catch((e) => useStore.getState().pushToast('error', String(e)));
                          }}
                          onMouseEnter={dismissAttachFly}
                        >
                          <FolderIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="flex-1">{tx('Folder')}</span>
                        </button>
                        <button
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                          onClick={() => { closeAttachMenu(); openRepoBrowser(sessionId); }}
                          onMouseEnter={dismissAttachFly}
                        >
                          <BranchIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="flex-1">{tx('Repository')}</span>
                        </button>
                        {canSavePrompt && PROMPT_SAVE_ACTIONS.map(({ kind, label }) => (
                          <button key={kind} type="button" role="menuitem"
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                            onClick={() => beginSavePrompt(kind, draft)} onMouseEnter={dismissAttachFly}>
                            {kind === 'skill' ? <WandIcon className="h-3.5 w-3.5 shrink-0" /> : <FileIcon className="h-3.5 w-3.5 shrink-0" />}
                            {label}
                          </button>
                        ))}
                        {/* Simple has no strip above the box: its two switches live here. */}
                        {plusCarries && session && <>
                          <div className="my-1 border-t border-line" />
                          <button
                            role="menuitemcheckbox"
                            aria-checked={!!session.incognito}
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                            onClick={() => { closeAttachMenu(); toggleIncognito(); }}
                            onMouseEnter={dismissAttachFly}
                            title={aboutIncognito(session.incognito ? INCOGNITO_ON_HINT : INCOGNITO_OFF_HINT, isCloudModel)}
                            data-plus-incognito
                          >
                            <IncognitoIcon className="h-3.5 w-3.5 shrink-0" />
                            <span className="flex-1">{tx('Incognito')}</span>
                            {session.incognito && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-warning" />}
                          </button>
                        </>}
                        <button
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs hover:bg-surface-2"
                          onClick={() => { closeAttachMenu(); setScheduleOpen(true); }}
                          onMouseEnter={dismissAttachFly}
                          title={tx('Automate: schedule, repeat, or run in the background')}
                          data-plus-automate
                        >
                          <AutomationsColorIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="flex-1">{tx('Automate')}</span>
                        </button>
                        <div className="my-1 border-t border-line" />
                        {(['prompts', 'skills'] as const).map((section) => {
                          const isSkills = section === 'skills';
                          const label = isSkills ? 'Skills' : 'Saved prompts';
                          const count = isSkills ? allSkills.length : savedPrompts.length;
                          const open = attachSection === section;
                          const submenuId = `attach-${section}-${sessionId}`;
                          return (
                            <div key={section} data-attach-section={section}
                              onPointerEnter={(e) => {
                                if (attachInline || e.pointerType !== 'mouse') return;
                                cancelAttachFlyClose();
                                setAttachSection(section);
                              }}
                              onPointerLeave={(e) => { if (e.pointerType === 'mouse') leaveAttachSection(section, e.currentTarget); }}>
                              <button
                                ref={open ? attachSectionRowRef : undefined}
                                type="button"
                                role="menuitem"
                                className={`flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs ${open ? 'bg-surface-2' : 'hover:bg-surface-2'}`}
                                onClick={(e) => {
                                  cancelAttachFlyClose();
                                  const mouseClick = e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'mouse';
                                  setAttachSection(open && (attachInline || !mouseClick) ? null : section);
                                }}
                                aria-label={label}
                                aria-haspopup="menu"
                                aria-expanded={open}
                                aria-controls={open ? submenuId : undefined}
                              >
                                {isSkills ? <WandIcon className="h-3.5 w-3.5 shrink-0" /> : <FileIcon className="h-3.5 w-3.5 shrink-0" />}
                                <span className="flex-1">{label}</span>
                                {count > 0 && <span className="tabular-nums text-2xs text-ink-faint">{count}</span>}
                                <span aria-hidden="true" className="text-2xs text-ink-faint">{attachInline && open ? '▾' : '▸'}</span>
                              </button>
                              {open && (
                                <div id={submenuId} className={attachInline ? 'py-1 pl-3' : 'card create-menu motion-reduce:animate-none absolute bottom-0 left-full z-50 ml-2 w-72 p-2 shadow-(--shadow-float)'} role="menu" aria-label={label}>
                                  {!attachInline && <div className="px-1 pb-1 text-xs text-ink-soft">{label}</div>}
                                  <div className={`overflow-y-auto overscroll-contain ${attachInline ? 'max-h-[min(20rem,45dvh)]' : 'max-h-[min(20rem,max(2rem,calc(var(--attach-space-above)-5rem)))]'}`}>
                                    {count === 0 && (
                                      <p className="px-3 py-2 text-2xs text-ink-faint">
                                        {isSkills ? tx('No skills registered yet. Add one to run it from any chat.') : canSavePrompt ? tx('No saved prompts yet. Use Save prompt to add one.') : tx('No saved prompts yet.')}
                                      </p>
                                    )}
                                    {count > 0 && (isSkills ? (
                                      <PickList
                                        rows={allSkills.map((sk) => ({
                                          id: sk.id, title: sk.description, hint: sk.description, checked: activeSkills.some((k) => k.name === sk.name),
                                          label: <>{sk.highlighted && <span className="shrink-0 text-xs text-accent">&#9733;</span>}<span className="shrink-0 font-mono text-xs text-accent">/{sk.name}</span></>,
                                        }))}
                                        onToggle={(id) => { const sk = allSkills.find((k) => k.id === id); if (sk) toggleSkill(sk); }}
                                        onDone={() => closeAttachMenu(true)}
                                      />
                                    ) : (
                                      <PickList
                                        rows={savedPrompts.map((prompt) => ({
                                          id: prompt.id, title: prompt.name, hint: prompt.from ? `From ${prompt.from} · ${prompt.body}` : prompt.body, checked: promptInDraft(draft, prompt.body),
                                          label: <span className="min-w-0 max-w-1/2 truncate text-xs text-ink">{prompt.name}</span>,
                                        }))}
                                        onToggle={(id) => { const p = savedPrompts.find((x) => x.id === id); if (p) togglePrompt(p.body); }}
                                        onDone={() => closeAttachMenu(true)}
                                      />
                                    ))}
                                  </div>
                                  {isSkills && (
                                    <div className="mt-1 border-t border-line pt-1">
                                      <button type="button" role="menuitem"
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-1 text-left text-xs text-accent hover:bg-surface-2"
                                        onClick={() => { closeAttachMenu(); useStore.getState().setView('skills'); }}>
                                        <PlusIcon className="h-3.5 w-3.5" /> {tx('Add skill')}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <input ref={fileInputRef} className="hidden" type="file" multiple onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      if (files.length) void addAttachments(files);
                    }} />
                    <input
                      ref={imageInputRef}
                      className="hidden"
                      type="file"
                      // Videos are always offered: one the model can't watch is attached as a file
                      // (planAttachment), so the agent can still work with it.
                      accept="image/*,video/*,.heic,.heif"
                      multiple
                      onChange={(e) => {
                        const files = Array.from(e.target.files ?? []);
                        if (files.length) void addAttachments(files);
                        e.target.value = '';
                      }}
                    />
                  </div>
                  </>)}
                  {(header || wallWindow || modeInBar) && (
                    <div className="composer-foot-controls flex min-w-0 items-center gap-2" data-composer-foot>
                      {/* Where it runs comes before what it does: +, Run on, then the mode. */}
                      {modelInRow && canMoveChat(session) && <RunOnPicker chip session={session} disabled={streaming || !!pending} />}
                      {modeInBar && session && <ChatModePicker session={session} onChange={setSession} disabled={hasLive || checkingImage} />}
                      {header && !wallWindow && <ChatControls session={session} isCloudModel={isCloudModel} onChange={setSession} draft={draft} toolsInWindow only="privacy" hidePrivacy={!showPrivacy} />}
                    </div>
                  )}
                  {panel && footRow}
                  <div className="flex-1" />
                  <DictationButton key={sessionId} sessionId={sessionId} offerTalk={offerTalk}
                    onTalk={(text) => { voice.onText(text); return voice.onSend(); }}
                    onText={(text, sentence) => { voice.onText(text, sentence); composerRef.current?.focus(); }} onErase={voice.onErase} onEdit={voice.onEdit} onClear={voice.onClear} onSend={voice.onSend} lastWords={voice.lastWords} interpret={session?.interpret} onSession={(s) => { putCachedSession(s); setSession(s); }} />
                    {stopAvailable && !composerStops && (
                      <button type="button" className="composer-bar-button action-target grid shrink-0 place-items-center rounded-full" title={tx('Stop')} aria-label={tx('Stop')} onClick={() => void stopReply()}>
                        <GfStopIcon className="h-[17px] w-[17px]" />
                      </button>
                    )}
                    {!composerEmpty && (
                      <button
                        data-composer-action={composerStops ? 'stop' : 'send'}
                        className={`composer-swap ${wallWindow ? 'wall-send' : 'send-avatar'} composer-action action-target composer-bar-button grid shrink-0 place-items-center rounded-full transition-[color,opacity,transform] duration-150 disabled:opacity-40`}
                        onClick={() => composerStops ? void stopReply() : sendComposer()}
                        disabled={!composerStops && (voiceMode ? !!session && !RUNNABLE_VOICE_TASKS.has(voiceParamsOf(session).task) : finishingVoice || (imageMode ? stopAvailable || (!draft.trim() && !dictating) : (!hasComposerPayload && !dictating) || !!pending))}
                        title={composerStops ? tx('Stop') : stopAvailable ? tx('Add to the queue') : tx('Send')}
                        aria-label={composerStops ? tx('Stop') : stopAvailable ? tx('Add to queue') : tx('Send')}
                      >
                        {/* On the wall Nekko wears the window's status in its header, so Send is the gentleface paper plane. */}
                        {composerStops ? <GfStopIcon className="h-[17px] w-[17px]" /> : wallWindow ? <GfSendIcon className="h-[17px] w-[17px]" /> : <NekkoAvatar size={24} />}
                      </button>
                    )}
                </div>
              </div>
                {panel && detailsRow}
            </div>
            {/* The box's bottom row (Run on, folder, Mode, the model, the context meter) and the
                chat's details, in a drawer tucked under the card so the + / Send bar ends the card. */}
            {!panel && <div className="composer-drawer" data-composer-drawer>{footRow}{detailsRow}</div>}
            {firstChat && (
              <>
                <FirstChatStarters starters={firstChatStarters} picked={draft} onPick={(text) => { pickSuggestion(text); composerRef.current?.focus(); }} />
                {firstChatCoach && <FirstChatCoach onClose={closeFirstChatCoach} />}
              </>
            )}
          </div>
        </div>
        )}
        {/* Plugin panels placed under the chat (#4336). */}
        {surface !== 'transcript' && !cleanStart && <PluginSlot slot="chat.footer" height={160} className="shrink-0 px-4 pb-2" chatId={session?.incognito ? null : sessionId} />}
        {surface !== 'transcript' && titleBarEffortSlot && createPortal(<span data-titlebar-effort><EffortSlider {...effortProps} /></span>, titleBarEffortSlot)}
        {/* Open PRs show their status and actions on their own PR card in the
            transcript, and on the plan sheet's PR chip. */}
      </section>
      {canvasShown && pictureActions && (
        <PictureCanvas sessionId={sessionId} versions={versions} chosen={pictureId} live={liveFrame} actions={pictureActions} onChoose={setPictureId} onPreview={setLightbox} onMenu={openImageMenu} />
      )}

      {/* The work rail, in the quarter the transcript gives back. Kept inside
          the chat pane (not the workbench's right panel) because everything in
          it belongs to this one conversation. */}
      {surface !== 'composer' && planRailOpen && !cleanStart && (
        <div className="shrink-0" style={{ width: PLAN_RAIL_WIDTH }}>
          <PlanRail
            sessionId={sessionId}
            session={session}
            onMinimize={() => useStore.getState().setPlanRail(sessionId, false)}
          />
        </div>
      )}

      {scheduleOpen && (
        <ScheduleTaskModal
          workspaceId={session?.workspaceId}
          providerId={providerId ?? undefined}
          modelId={modelId && modelId !== AUTO_MODEL_ID ? modelId : undefined}
          initialPrompt={draft.trim() || undefined}
          onClose={() => setScheduleOpen(false)}
        />
      )}
      {viewer && (
        <PhotoViewer
          items={viewer.items}
          index={viewer.index}
          trusted={chatImages.trusted}
          onClose={() => setViewer(null)}
          onMenu={openItemMenu}
          onCopy={(item) => { void copyImageItem(item); }}
          onSave={(item) => { void saveImageItem(item); }}
        />
      )}
      {imageMenu && (
        <ImageMenu x={imageMenu.x} y={imageMenu.y} item={imageMenu.item} onClose={() => setImageMenu(null)} />
      )}
    </div>
    </Pictures.Provider>
    </ChatImages.Provider>
    </AutomationProposals.Provider>
    </ReplyChoicesChat.Provider>
    </ChatCodeRun.Provider>
    </MarkdownSandbox.Provider>
    </MarkdownRefs.Provider>
    </ChatProfileContext.Provider>
  );
}

/**
 * What sits where the composer would, in an archived chat: indefinite retention and
 * the two ways out. Delete forever asks first, since it is the one action in
 * the archive that cannot be taken back.
 */
function ArchivedChatBar({ sessionId, contentWidth }: { sessionId: string; contentWidth: string; archivedAt: number | null }) {
  const restoreChat = useStore((s) => s.restoreChat);
  const deleteChatForever = useStore((s) => s.deleteChatForever);
  const [busy, setBusy] = useState(false);
  return (
    <div className="border-t border-line px-4 py-3">
      <div className={`${contentWidth} flex flex-wrap items-center gap-2 rounded-xl px-3 py-2`} style={{ background: 'var(--surface-2)' }}>
        <CheckIcon className="h-4 w-4 shrink-0 text-ink-faint" />
        <p className="min-w-0 flex-1 text-xs text-ink-soft">
          {tx('Archived and read-only.')}
          <span className="text-ink-faint"> {tx('Kept until you delete it.')}</span>
        </p>
        <button
          className="btn btn-outline h-8 px-3 py-0 text-xs text-(--danger)"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await deleteChatForever(sessionId);
            setBusy(false);
          }}
        >
          <TrashIcon className="h-3.5 w-3.5" /> {tx('Delete forever')}
        </button>
        <button
          className="btn btn-primary h-8 px-3 py-0 text-xs"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await restoreChat(sessionId);
            setBusy(false);
          }}
        >
          <UndoIcon className="h-3.5 w-3.5" /> {tx('Restore chat')}
        </button>
      </div>
    </div>
  );
}

/** Memoized: the workspace around a chat re-renders for its own reasons (a status dot, a sidebar card); the chat does not follow. */
export const ChatPane = memo(ChatPaneImpl);
