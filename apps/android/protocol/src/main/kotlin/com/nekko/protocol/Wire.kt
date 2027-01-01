package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * The slice of the host's IPC surface the phone uses. Channel names mirror
 * `packages/shared/src/ipc.ts` and are pinned by `WireTest` against that file.
 *
 * Decoding is deliberately hand-written over [JsonElement] narrow projections:
 * the host sends far more than the phone reads, adds fields over time, and
 * `providers:list` / `settings:get` carry secrets that must never be decoded
 * into app state.
 */
object Channels {
    const val SETTINGS_GET = "settings:get"
    /** Only the phone-settable keys (the computer's PHONE_SETTINGS_KEYS); anything else is refused. */
    const val SETTINGS_UPDATE = "settings:update"
    const val PROVIDERS_LIST = "providers:list"
    /** Whether someone is using the computer (`PHONE_ACTIVITY_VIEW`), for New chat's Automatic (2026-11-05). */
    const val ACTIVITY_STATE = "activity:state"
    const val MODELS_LIST = "models:list"
    const val SESSIONS_SUMMARIES = "sessions:summaries"
    /** What chats said, for the chat list's search (#3448, `PHONE_FINDER_VIEW`): a few chats at a time. */
    const val SESSIONS_FINDER_TEXT = "sessions:finderText"
    const val SESSION_CREATE = "session:create"
    const val SESSION_PAGE = "session:page"
    const val SESSION_GET = "session:get"
    const val SESSION_SET_OPTIONS = "session:setOptions"
    /** Put a chat in a saved mode: `[chatId, modeId]` (#5135). */
    const val SAVED_MODES_APPLY = "savedModes:apply"
    /** Change the saved list or the star: `[op]`; the computer always asks for a signed Change proof (the gate decides per call, so it is not in [CHANGE]). */
    const val SAVED_MODES_EDIT = "savedModes:edit"
    const val SESSION_DELETE = "session:delete"
    /** The computer's Nekko Voice: installed? (A phone may read it, never install or remove it.) */
    const val VOICE_STATUS = "voice:status"
    /** A mono 16 kHz 16-bit PCM WAV as a JSON array of byte values → the text. */
    const val VOICE_TRANSCRIBE = "voice:transcribe"
    /** Names picked up from the user's projects and chats: `{ learned: [{ text, from, chats? }] }`. */
    const val VOICE_WORDS = "voice:words"
    const val ENGINE_MODEL_SETUP = "engine:modelSetup"
    const val ENGINE_MODELS = "engine:models"
    /** The organizations' computers that run CI runners (decision 0064), through the paired computer. */
    const val FLEET_RUNNERS = "fleet:runners"
    /** Shows Fleet setup on the computer's screen (#5794); answers with what it showed. Carries nothing. */
    const val FLEET_OPEN_SETUP = "fleet:openSetup"
    /** Fleet's Allocation ([FleetAllocation], #6197): read, and one change to it. Agent class: logged, no proof. */
    const val FLEET_ALLOCATION = "fleet:allocation"
    const val FLEET_SET_ALLOCATION = "fleet:setAllocation"
    const val CHAT_GENERATE_IMAGE = "chat:generateImage"
    /** A Voice chat's task on the computer (Narrate, Voice over, Edit, Convert, Transcribe): Change class, signed; no path, no settings. */
    const val CHAT_VOICE_TURN = "chat:voiceTurn"
    /** The voices a chat may pick and which tasks are ready ([VoiceOptions]); read class. */
    const val VOICE_PHONE_OPTIONS = "voice:phoneOptions"
    /** One piece of a voice reply's file ([VoiceResults]); read class. */
    const val VOICE_RESULT_FETCH = "voice:resultFetch"
    /** Put a chat in a saved Voice, Photo or Video configuration: `[chatId, configId]`; the computer writes the chat's settings. */
    const val MEDIA_CONFIGURATIONS_APPLY = "mediaConfigurations:apply"
    const val MEDIA_CONFIGURATIONS_SAVE = "mediaConfigurations:save"
    const val MEDIA_CONFIGURATIONS_SET_DEFAULT = "mediaConfigurations:setDefault"
    const val MEDIA_CONFIGURATIONS_DELETE = "mediaConfigurations:delete"
    /** Read one part of a narration again / switch its version, and the same for a voice over's lines: Change class, signed. */
    const val CHAT_NARRATE_REDO = "chat:narrateRedo"
    const val CHAT_NARRATE_REDO_ALL = "chat:narrateRedoAll"
    const val CHAT_NARRATE_VERSION = "chat:narrateVersion"
    const val CHAT_VOICE_OVER_REDO = "chat:voiceOverRedo"
    const val CHAT_VOICE_OVER_REDO_ALL = "chat:voiceOverRedoAll"
    const val CHAT_VOICE_OVER_VERSION = "chat:voiceOverVersion"
    /** Shorten, speed up or let run over the lines of a voice over that run long: Change class, signed. */
    const val CHAT_VOICE_OVER_FIT = "chat:voiceOverFit"
    const val SESSION_PHOTO = "session:photo"
    const val CHAT_SEND = "chat:send"
    /** A clip from the phone in pieces (#2777): (chatId, uploadId, name, offset, total, base64 chunk). */
    const val ATTACHMENT_UPLOAD = "attachment:upload"
    const val CHAT_ABORT = "chat:abort"
    const val CHAT_QUEUE = "chat:queue"
    /** Stop the reply and start the queued prompt at an index. */
    const val CHAT_INTERRUPT_QUEUED = "chat:interruptQueued"
    const val CHAT_PENDING = "chat:pending"
    const val CHAT_ANSWER = "chat:answer"
    /** Change or remove a queued prompt, only while it still reads what the phone showed ([QueuedPrompt.edit]). */
    const val CHAT_EDIT_QUEUED = "chat:editQueued"
    /** A new chat from this one, before a prompt or after a reply: answers its id and title. */
    const val SESSION_FORK = "session:fork"
    /** `session:truncate(sessionId, messageId)`: drops that message and everything after it (Edit message). */
    const val SESSION_TRUNCATE = "session:truncate"
    /** A chat's or saved folder's files ([FilesRequest]): list, search and read; a save is a signed Change. */
    const val FILES_LIST = "files:list"
    const val FILES_SEARCH = "files:search"
    const val FILES_READ = "files:read"
    const val FILES_WRITE = "files:write"
    /** Save or forget a folder on the computer (signed Changes); forgetting never deletes files. */
    const val WORKSPACE_ADD_BY_PATH = "workspace:addByPath"
    const val WORKSPACE_REMOVE = "workspace:remove"
    /** The connected GitHub or GitLab account's repositories (read; an optional search), decision 0136. */
    const val REPOS_LIST = "repos:list"
    /** Clone, or reuse, a repository on the computer and save it as a folder (a signed Change), decision 0136. */
    const val REPOS_CLONE = "repos:clone"
    /** Set a chat's supporting folders (a signed Change); the primary is not settable from a phone. */
    const val SESSION_SET_SUPPORTING_WORKSPACES = "session:setSupportingWorkspaces"
    const val LOGS_LIST = "logs:list"
    const val LOGS_READ = "logs:read"
    const val ARTIFACT_READ = "artifact:read"
    const val PREVIEW_FETCH = "preview:fetch"
    const val PROVIDERS_SEAL_KEY = "providers:sealKey"
    const val PROVIDERS_SAVE_SEALED = "providers:saveSealed"
    const val PROVIDERS_SET_ENABLED = "providers:setEnabled"

    /** The computer's automations ([AutomationTask], [AutomationWorkflow]): read, and Run now only. */
    const val TASKS_LIST = "tasks:list"
    const val TASK_RUN_NOW = "task:runNow"
    const val WORKFLOWS_LIST = "workflows:list"
    const val WORKFLOW_RUN = "workflow:run"
    /** Runs that wait for the owner's yes, whole or with why not ([WaitingAutomation], #5806). Read class. */
    const val AUTOMATIONS_WAITING = "automations:waiting"
    /** `[runId, hash, index]`: one file of a waiting run's question, as `artifact:read` sends it. Read class. */
    const val AUTOMATIONS_FILE = "automations:file"
    /** `[workflowId]`: one automation's steps and starts and its newest runs ([AutomationFlow]); hidden values are markers. Read class. */
    const val AUTOMATIONS_FLOW = "automations:flow"
    /** `[]`: `{ allowed, asked }`, whether this phone has the owner's yes to change automations. Read class. */
    const val AUTOMATIONS_ACCESS = "automations:access"
    /** `[draft]`: make an automation (`enabled: true` to turn it on). Signed, and through the owner's yes for this phone. */
    const val WORKFLOW_CREATE = "workflow:create"
    /** `[id, patch]`: change one. Signed, and through the owner's yes for this phone. */
    const val WORKFLOW_UPDATE = "workflow:update"
    /** `[{ runId, hash, yes, text? }]`: the owner's answer. A change: signed, and only for the question it names. */
    const val WORKFLOW_ANSWER = "workflow:answer"
    /** Provider usage ([UsageSummary]) and one provider's plan limits by id ([ProviderLimits]); read only. */
    /** Next up's to-dos and notes ([Notebook]): read class. */
    const val NOTEBOOK_GET = "notebook:get"
    /** Per-item changes ([NotebookOp]); agent class: the Change switch applies, logged, no proof. Answers the notebook. */
    const val NOTEBOOK_UPDATE = "notebook:update"
    const val USAGE_SUMMARY = "usage:summary"
    const val LIMITS_GET = "limits:get"
    const val TOOL_APPROVE = "tool:approve"
    const val WORKSPACE_LIST = "workspace:list"
    const val APP_INFO = "app:info"
    /** What a computer says about itself for its page ([MachineSummary]): no paths or addresses. */
    const val MACHINE_SUMMARY = "machine:summary"
    /** The skills a chat on the computer can run: names and descriptions only, never templates. */
    const val SKILLS_RUNNABLE = "skills:runnable"
    const val TOOLS_LIST = "tools:list"
    /** What the agent changed in a chat, as a capped read-only diff ([PhoneChanges]); refused unless the computer allows it. */
    const val CHANGES_LIST = "changes:list"
    const val AUDIT_READ = "audit:read"
    /** The Monitors pane: hardware, running chats, what needs the owner, next automations ([MonitorSummary]); read class. */
    const val MONITOR_SUMMARY = "monitor:summary"
    /** The Expert monitor ([SystemStats], [GpuStats], [EngineStatus]) and a chat's context totals ([ContextUsage]); read class. */
    const val SYSTEM_STATS = "system:stats"
    const val GPU_STATS = "gpu:stats"
    const val ENGINE_STATUS = "engine:status"
    const val CONTEXT_PREVIEW = "context:preview"
    /** The suggested next message for a chat once a reply has finished ([ChatSuggestion]); read class, `channel-denied` on older computers. */
    const val CHAT_SUGGEST = "chat:suggest"
    /** A chat's durable `agent_watch`es ([AgentWatch]), for the watch rows' live chips. */
    const val SESSION_WATCHES = "session:watches"
    /** Agent class: cancels one watch of one chat (a clip's Cancel); the chat's Stop ends them all. */
    const val SESSION_CANCEL_WATCH = "session:cancelWatch"
    /** Agent class without a proof: unloading frees memory, and the next reply loads the model again. */
    const val MODEL_UNLOAD = "model:unload"
    const val MODEL_LOAD = "model:load"
    const val MODEL_RECOVER = "model:recover"
    const val ENGINE_UNLOAD_ALL = "engine:unloadAll"
    const val ENGINE_SETTINGS = "engine:settings"
    /** SK-7: a single-use step-up challenge and the kinds of method registered ([StepUpChallenge]). Read class. */
    const val SECURITY_CHALLENGE = StepUp.CHALLENGE_CHANNEL
    /**
     * SK-3 safety exits: agent class, but no switch, proof or step-up gates
     * them (decision 0018). Sign this phone out (the computer revokes and
     * kicks it), turn remote access off on the computer, quit Nekko Agent
     * there (refused `quit-disabled` unless `app:info` says `quitFromPhone`).
     */
    const val DEVICE_SIGN_OUT = "device:signOut"
    const val REMOTE_STOP = "remote:stop"
    const val APP_QUIT = "app:quit"

    /** AN-30 git on a chat's folder ([GitRequest]): reads, then Change actions (signed). */
    const val WORKSPACE_GIT_STATUS = "workspace:gitStatus"
    const val GIT_DIFF = "git:diff"
    const val GIT_LOG = "git:log"
    const val GIT_SHOW = "git:show"
    const val GIT_BRANCHES = "git:branches"
    const val GIT_COMPARE = "git:compare"
    const val GIT_STAGE = "git:stage"
    const val GIT_UNSTAGE = "git:unstage"
    const val GIT_COMMIT = "git:commit"
    /** A message for what is staged, written by the computer's model: a Change, it spends its tokens. */
    const val GIT_COMMIT_MESSAGE = "git:commitMessage"
    const val GIT_PUSH = "git:push"
    const val GIT_SWITCH = "git:switch"
    const val GIT_MERGE_ABORT = "git:mergeAbort"
    /** A chat's pull requests with their state and checks ([PullRequest]); read class. */
    const val PR_SESSION_LIST = "pr:sessionList"
    const val PR_CHECKS = "pr:checks"
    const val PR_DIFF = "pr:diff"
    /** Open a pull request from the chat's branch (pushed first when it has no upstream). */
    const val PR_CREATE = "pr:create"
    /** Approve, merge, close or reopen a pull request ([PrAction]). */
    const val PR_ACTION = "pr:action"

    /** The git channels the computer treats as Change (`PHONE_CHANGE_CHANNELS`): each one is signed. */
    val GIT_CHANGE = setOf(GIT_STAGE, GIT_UNSTAGE, GIT_COMMIT, GIT_COMMIT_MESSAGE, GIT_PUSH, GIT_SWITCH, GIT_MERGE_ABORT, PR_CREATE, PR_ACTION)

    /** Every Change channel this phone calls ([ChangeProof]). [WORKFLOW_ANSWER] is signed too, in a class of its own. */
    val CHANGE = GIT_CHANGE + TerminalChannels.CHANGE + setOf(ENGINE_MODEL_SETUP, MODEL_RECOVER, MEDIA_CONFIGURATIONS_SAVE, MEDIA_CONFIGURATIONS_SET_DEFAULT, MEDIA_CONFIGURATIONS_DELETE, CHAT_GENERATE_IMAGE, CHAT_VOICE_TURN, CHAT_NARRATE_REDO, CHAT_NARRATE_REDO_ALL, CHAT_NARRATE_VERSION, CHAT_VOICE_OVER_REDO, CHAT_VOICE_OVER_REDO_ALL, CHAT_VOICE_OVER_VERSION, CHAT_VOICE_OVER_FIT, FILES_WRITE, WORKSPACE_ADD_BY_PATH, WORKSPACE_REMOVE, REPOS_CLONE, SESSION_SET_SUPPORTING_WORKSPACES, PROVIDERS_SAVE_SEALED, PROVIDERS_SET_ENABLED) +
        setOf(ServiceChannels.UPDATE_CHECK, ServiceChannels.UPDATE_DOWNLOAD, ServiceChannels.RESTART, ServiceChannels.UPDATE_INSTALL)

    val ALL = listOf(
        ENGINE_MODEL_SETUP, ENGINE_MODELS, CHAT_GENERATE_IMAGE, CHAT_VOICE_TURN, VOICE_PHONE_OPTIONS, VOICE_RESULT_FETCH, MEDIA_CONFIGURATIONS_APPLY, MEDIA_CONFIGURATIONS_SAVE, MEDIA_CONFIGURATIONS_SET_DEFAULT, MEDIA_CONFIGURATIONS_DELETE, CHAT_NARRATE_REDO, CHAT_NARRATE_REDO_ALL, CHAT_NARRATE_VERSION, CHAT_VOICE_OVER_REDO, CHAT_VOICE_OVER_REDO_ALL, CHAT_VOICE_OVER_VERSION, CHAT_VOICE_OVER_FIT, SESSION_PHOTO, SETTINGS_GET, SETTINGS_UPDATE, SESSION_DELETE, VOICE_STATUS, VOICE_TRANSCRIBE, PROVIDERS_LIST, MODELS_LIST, SESSIONS_SUMMARIES, SESSIONS_FINDER_TEXT, SESSION_CREATE, SESSION_GET, SESSION_PAGE,
        SESSION_SET_OPTIONS, SAVED_MODES_APPLY, SAVED_MODES_EDIT, CHAT_SEND, CHAT_ABORT, CHAT_QUEUE, CHAT_PENDING, CHAT_ANSWER, TOOL_APPROVE,
        WORKSPACE_LIST, APP_INFO, ACTIVITY_STATE, FLEET_OPEN_SETUP, FLEET_ALLOCATION, FLEET_SET_ALLOCATION, MACHINE_SUMMARY, SKILLS_RUNNABLE, TOOLS_LIST, CHANGES_LIST, AUDIT_READ, MONITOR_SUMMARY,
        SYSTEM_STATS, GPU_STATS, ENGINE_STATUS, CONTEXT_PREVIEW, CHAT_SUGGEST, SESSION_WATCHES, SESSION_CANCEL_WATCH, MODEL_UNLOAD, MODEL_RECOVER,
        SECURITY_CHALLENGE, DEVICE_SIGN_OUT, REMOTE_STOP, APP_QUIT,
        FILES_LIST, FILES_SEARCH, FILES_READ, FILES_WRITE, WORKSPACE_ADD_BY_PATH, WORKSPACE_REMOVE, REPOS_LIST, REPOS_CLONE, SESSION_SET_SUPPORTING_WORKSPACES, LOGS_LIST, LOGS_READ, ARTIFACT_READ, PREVIEW_FETCH,
        PROVIDERS_SEAL_KEY, PROVIDERS_SAVE_SEALED, PROVIDERS_SET_ENABLED,
        CHAT_EDIT_QUEUED, SESSION_FORK, SESSION_TRUNCATE, TASKS_LIST, TASK_RUN_NOW, WORKFLOWS_LIST, WORKFLOW_RUN, AUTOMATIONS_WAITING, AUTOMATIONS_FILE, AUTOMATIONS_FLOW, AUTOMATIONS_ACCESS, WORKFLOW_CREATE, WORKFLOW_UPDATE, WORKFLOW_ANSWER, NOTEBOOK_GET, NOTEBOOK_UPDATE, USAGE_SUMMARY, LIMITS_GET,
        WORKSPACE_GIT_STATUS, GIT_DIFF, GIT_LOG, GIT_SHOW, GIT_BRANCHES, GIT_COMPARE,
        GIT_STAGE, GIT_UNSTAGE, GIT_COMMIT, GIT_COMMIT_MESSAGE, GIT_PUSH, GIT_SWITCH, GIT_MERGE_ABORT,
        PR_SESSION_LIST, PR_CHECKS, PR_DIFF, PR_CREATE, PR_ACTION,
    ) + TerminalChannels.ALL + ServiceChannels.ALL
}

object Events {
    const val AGENT_EVENT = "agent:event"
    /** Next up's notebook changed anywhere: the whole [Notebook]. */
    const val NOTEBOOK_CHANGED = "notebook:changed"
    /** A sign-in's plan limits were read again: `{ tokenKey, limits }`. */
    const val LIMITS_UPDATED = "limits:updated"
    /** An automation or one of its runs changed: the list, without steps or runs. */
    const val WORKFLOWS_UPDATED = "workflows:updated"
}

/** `sendChat` errors unless the session names a concrete, enabled model. */
const val AUTO_MODEL_ID = "__auto__"

val WireJson = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = false }

// ---------------------------------------------------------------------------
// Small JSON helpers
// ---------------------------------------------------------------------------

internal fun JsonElement?.obj(): JsonObject? = this as? JsonObject
internal fun JsonElement?.arr(): JsonArray? = this as? JsonArray
internal fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
internal fun JsonObject.long(k: String): Long? = (this[k] as? JsonPrimitive)?.let { it.longOrNull ?: it.doubleOrNull?.toLong() }
internal fun JsonObject.dbl(k: String): Double? = (this[k] as? JsonPrimitive)?.doubleOrNull
internal fun JsonObject.bool(k: String): Boolean = (this[k] as? JsonPrimitive)?.booleanOrNull == true
internal fun JsonObject.isSet(k: String): Boolean = this[k] != null && this[k] !is JsonNull

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

data class ToolCall(val id: String, val name: String, val input: JsonObject) {
    companion object {
        fun from(e: JsonElement?): ToolCall? {
            val o = e.obj() ?: return null
            return ToolCall(o.str("id") ?: return null, o.str("name") ?: return null, o["input"].obj() ?: JsonObject(emptyMap()))
        }
    }
}

/**
 * A tool's result. [outputChars] is the original length when the computer cut
 * the output for the phone (`truncated`), [omittedImages] the screenshots it
 * left out (see PHONE_SESSION_VIEW in packages/shared/src/phone-access.ts).
 */
data class ToolResult(
    val toolCallId: String,
    val output: String,
    val isError: Boolean,
    val outputChars: Int? = null,
    val omittedImages: Int = 0,
    /** An automation the agent drafted (#5804): a new one, or a change to one, for the person to keep or not. */
    val automation: AutomationProposal? = null,
) {
    companion object {
        fun from(e: JsonElement?): ToolResult? {
            val o = e.obj() ?: return null
            val output = when (val v = o["output"]) {
                is JsonPrimitive -> v.contentOrNull ?: ""
                null, JsonNull -> ""
                else -> v.toString()
            }
            return ToolResult(
                o.str("toolCallId") ?: return null,
                output,
                o.bool("isError"),
                outputChars = o.long("outputChars")?.toInt()?.takeIf { o.bool("truncated") && it > output.length },
                omittedImages = o.long("omittedImages")?.toInt()?.coerceAtLeast(0) ?: 0,
                automation = AutomationProposal.from(o["automation"]),
            )
        }
    }
}

data class ChatMessage(
    val id: String,
    val role: String,
    val content: String,
    val reasoning: String? = null,
    val createdAt: Long? = null,
    /** The message's photos as the computer sent them to the phone: small JPEG data URLs, `""` for one not sent. */
    val images: List<String> = emptyList(),
    val skill: Pair<String, String>? = null,
    val toolCalls: List<ToolCall> = emptyList(),
    val toolResult: ToolResult? = null,
    val interrupted: Boolean = false,
    /** The computer's persisted measurements for the turn this reply ended; null when it recorded none. */
    val turnStats: TurnStats? = null,
    /** A picture an image chat made (`generated`), for Edit under it (#2230). */
    val generated: GeneratedPicture? = null,
    /** The computer’s admitted strategy, present only on a persisted user message. */
    val turnStrategy: TurnStrategy? = null,
    val compaction: JsonObject? = null,
    /** What a Voice chat's reply made: files to play or save, the narration's parts, the transcript. */
    val voice: VoiceReply? = null,
) {
    val imageCount: Int get() = images.size

    companion object {
        fun from(e: JsonElement?): ChatMessage? {
            val o = e.obj() ?: return null
            val role = o.str("role") ?: return null
            val skill = o["skill"].obj()?.let { s -> (s.str("name") ?: return@let null) to (s.str("input") ?: "") }
            return ChatMessage(
                id = o.str("id") ?: return null,
                role = role,
                content = o.str("content") ?: "",
                reasoning = o.str("reasoning"),
                createdAt = o.long("createdAt"),
                // A saved copy keeps only how many photos a message had (`imageCount`): drawn as tiles.
                images = o["images"].arr()?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: "" }
                    ?: List(o.long("imageCount")?.toInt()?.coerceIn(0, 64) ?: 0) { "" },
                skill = skill,
                toolCalls = o["toolCalls"].arr()?.mapNotNull { ToolCall.from(it) } ?: emptyList(),
                toolResult = ToolResult.from(o["toolResult"]),
                interrupted = o.bool("interrupted"),
                turnStats = TurnStats.from(o["turnStats"]),
                generated = if (role == "assistant") GeneratedPicture.from(o["generated"]) else null,
                compaction = o["compaction"] as? JsonObject,
                voice = if (role == "assistant") VoiceReply.from(o) else null,
                turnStrategy = if (role == "user") TurnStrategy.from(o["turnStrategy"]) else null,
            )
        }
    }
}

data class Session(
    val id: String,
    val title: String,
    val providerId: String?,
    val modelId: String?,
    val workspaceId: String?,
    val messages: List<ChatMessage>,
    /** Older messages the computer kept back from the phone (only the newest are sent). */
    val omittedMessages: Int = 0,
    val queue: List<String>,
    val updatedAt: Long,
    /** The chat's effort (`EffortLevel`); null follows the computer's setting. */
    val effort: String? = null,
    /** The queue as the computer holds it: what `chat:editQueued` checks against. */
    val queued: List<QueuedPrompt> = emptyList(),
    /** The chat's own tool policy (`ChatMode`); null follows the computer's default. */
    val mode: PcSettings.ChatMode? = null,
    /** The newest prompt ids the computer has taken for this chat: a prompt listed here was delivered. */
    val clientMessageIds: List<String> = emptyList(),
    /** What the person did with each automation the chat drafted, by tool-call id (#5804). */
    val automationAnswers: Map<String, AutomationAnswer> = emptyMap(),
    /** A turn is running on the computer (`activeRun`): a prompt sent now waits in its queue. */
    val running: Boolean = false,
    /** The chat's run settings ([RunOption]). */
    val runOptions: Map<String, JsonElement> = emptyMap(),
    /** The chat that delegated this one; null for a chat of its own. */
    val parentSessionId: String? = null,
    /** `image` for an image chat; null for an ordinary one. */
    val chatType: String? = null,
    val imageParams: ImageChatParams? = null,
    val voiceParams: VoiceChatParams? = null,
    /** Files attached to the chat on the computer, as it lists them: a Voice chat offers their names again ([Uploads]). */
    val attachedPaths: List<String> = emptyList(),
    /** Whether the Configurations panel was left unfolded on this chat (`configurationsOpen`); null when it never chose. */
    val configurationsOpen: Boolean? = null,
    val executionMode: String? = null,
    val disabledTools: List<String> = emptyList(),
    /** MCP tools (`mcp__<server>__<tool>`) the user chose to always allow in this chat (decision 0054). */
    val allowedMcpTools: List<String> = emptyList(),
    /** Recipients this chat has written to through an MCP tool (decision 0063): writing to one again does not ask. */
    val knownRecipients: List<String> = emptyList(),
    /** The chat's other folders (the primary is [workspaceId]); empty when the computer sends none. */
    val supportingWorkspaceIds: List<String> = emptyList(),
    /** The agent's plan (`update_plan`), for the plan sheet over the composer (#2115). */
    val agentPlan: List<PlanStep> = emptyList(),
    /** What Claude Code last reported for a Claude Agent chat on its current model (`reportedClaudeCodeContext`); null otherwise. */
    val claudeCodeContext: ContextGauge.Reported? = null,
    /** The saved mode the chat was put in (`savedModeId`); null for one never put in a mode. */
    val savedModeId: String? = null,
    /** Auto may move a turn between local and cloud providers (`autoProviderSwitch`); null when the computer doesn't say. */
    val autoProviderSwitch: Boolean? = null,
    /** What a saved mode also pins; null when the computer doesn't send it to the phone (it then matches any). */
    val approachSkills: List<String>? = null,
    val disabledMcpServers: List<String>? = null,
    val disabledConnectors: List<String>? = null,
    val orchestrationMode: String? = null,
    /** Whether the agent may search and read the person's other chats (`readOtherChats`); null (unset) is on. */
    val readOtherChats: Boolean? = null,
    /** The saved prompts this chat's system prompt carries (`savedPromptIds`), in the order added. */
    val savedPromptIds: List<String> = emptyList(),
    /** The two languages this chat translates between while it is on (`interpret`); null for a normal chat. */
    val interpret: Interpret? = null,
    /** Why the turn that ended this chat stopped early (`turnFailure`); read it through [stoppedReply]. */
    val turnFailure: TurnFailure? = null,
    /** The notice about it was dismissed on the computer (a saved null). */
    val turnFailureDismissed: Boolean = false,
) {
    /** Whether this chat can hand a follow-up to a sub-agent (`canOfferSubagent` in shared/orchestration.ts). */
    fun canOfferSubagent(strategy: String?): Boolean =
        strategy != "solo" && chatType != "image" &&
            messages.any { it.role == "assistant" } &&
            parentSessionId == null &&
            (runOptions["incognito"] as? JsonPrimitive)?.booleanOrNull != true &&
            (runOptions["offline"] as? JsonPrimitive)?.booleanOrNull != true &&
            executionMode != "sandbox" &&
            "spawn_agent" !in disabledTools

    companion object {
        /** A follow-up the person chose to run in a sub-agent (`inSubagent` in shared/orchestration.ts). */
        fun inSubagent(text: String): String = "Do this in a subagent, then report back:\n\n$text"

        fun from(e: JsonElement?): Session? {
            val o = e.obj() ?: return null
            return Session(
                id = o.str("id") ?: return null,
                title = o.str("title") ?: "",
                providerId = o.str("providerId"),
                modelId = o.str("modelId"),
                workspaceId = o.str("workspaceId"),
                supportingWorkspaceIds = o["supportingWorkspaceIds"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty(),
                messages = o["messages"].arr()?.mapNotNull { ChatMessage.from(it) } ?: emptyList(),
                omittedMessages = o.long("omittedMessages")?.toInt()?.coerceAtLeast(0) ?: 0,
                // Queue entries may be plain strings or {text, images, skill}; a skill's shows as `/name input`.
                queue = QueuedPrompt.list(o["queue"]).map { it.shown },
                updatedAt = o.long("updatedAt") ?: 0,
                effort = o.str("effort"),
                queued = QueuedPrompt.list(o["queue"]),
                mode = PcSettings.ChatMode.of(o.str("mode")),
                clientMessageIds = o["clientMessageIds"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                automationAnswers = AutomationAnswer.map(o["automationAnswers"]),
                running = o["activeRun"].let { it != null && it !is JsonNull },
                runOptions = RunOption.values(o),
                parentSessionId = o.str("parentSessionId"),
                chatType = o.str("chatType"),
                imageParams = ImageChatParams.from(o["imageParams"]),
                voiceParams = VoiceChatParams.from(o["voiceParams"]),
                attachedPaths = o["attachedPaths"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty(),
                configurationsOpen = (o["configurationsOpen"] as? JsonPrimitive)?.booleanOrNull,
                executionMode = o.str("executionMode"),
                disabledTools = o["disabledTools"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                allowedMcpTools = o["allowedMcpTools"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                knownRecipients = o["knownRecipients"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                agentPlan = PlanStep.list(o["agentPlan"]),
                savedModeId = o.str("savedModeId"),
                autoProviderSwitch = (o["autoProviderSwitch"] as? JsonPrimitive)?.booleanOrNull,
                approachSkills = SavedModeOptions.strings(o["approachSkills"]),
                disabledMcpServers = SavedModeOptions.strings(o["disabledMcpServers"]),
                disabledConnectors = SavedModeOptions.strings(o["disabledConnectors"]),
                orchestrationMode = o.str("orchestrationMode"),
                readOtherChats = (o["readOtherChats"] as? JsonPrimitive)?.booleanOrNull,
                savedPromptIds = SavedModeOptions.strings(o["savedPromptIds"]) ?: emptyList(),
                interpret = Interpret.from(o["interpret"]),
                turnFailure = TurnFailure.from(o["turnFailure"]),
                turnFailureDismissed = o["turnFailure"] is JsonNull,
                claudeCodeContext = o["claudeCodeContext"].obj()?.takeIf { it.str("modelId") == o.str("modelId") }?.let { c ->
                    c.long("used")?.takeIf { it >= 0 }?.let { ContextGauge.Reported(it, c.long("window")?.takeIf { w -> w > 0 }) }
                },
            )
        }
    }
}

data class SessionSummary(
    val id: String,
    val title: String,
    val updatedAt: Long,
    val modelId: String?,
    val lastReplyText: String?,
    val firstUserText: String?,
    val archived: Boolean,
    val parentSessionId: String?,
    val taskId: String?,
    val trainingRunId: String?,
    val providerId: String? = null,
    /** The project folder the chat belongs to (`workspace:list` id); null for General. */
    val workspaceId: String? = null,
    /** When the chat was archived; null while it is active. */
    val archivedAt: Long? = null,
    /** Position from the desktop's old drag order; null when never dragged. Carried through saves, never sorted by (#4557). */
    val order: Double? = null,
    val activeWatchCount: Long = 0,
    /** Background tasks of its Claude Code that watch something. They wake the chat like a watch, but only Claude Code can end them. */
    val backgroundWatchCount: Long = 0,
    /** Pinned on the computer (the desktop's pin), from here or there. */
    val pinned: Boolean = false,
    val prUrls: List<String> = emptyList(),
    val transcriptTokens: Long? = null,
    val contextUsed: Long? = null,
    val contextWindow: Long? = null,
    val chatType: String? = null,
    val imageParams: ImageChatParams? = null,
    val voiceParams: VoiceChatParams? = null,
    /** Prompts sent in the chat; null when the computer doesn't say (an older one). The first-chat intro reads it. */
    val exchangeCount: Long? = null,
    /** A run is under way there (`activeRun` is set), whatever the phone saw of it. */
    val running: Boolean = false,
    /** What the chat's latest telling tool call says it is doing (`phase`: building, verifying, shipping…). */
    val phase: String? = null,
    /** When it was made (ms), when the computer says; orders a chat's sub-agents oldest first. */
    val createdAt: Long? = null,
    /** The profile it was made in (profiles, slice 4); null or unknown is the first ([PhoneProfiles]). */
    val profileId: String? = null,
    /** An incognito chat: its row wears the incognito hat. */
    val incognito: Boolean = false,
    /** Set by a computer listing a read-only synced copy, not the original. */
    val homeDeviceId: String? = null,
) {
    val isSyncedCopy: Boolean get() = !homeDeviceId.isNullOrEmpty()

    /** Everything that can still wake the chat once it has stopped (the desktop's `wakeSourcesOf`). */
    val watching: Long get() = activeWatchCount + backgroundWatchCount

    /** Real, top-level chats, active or archived: what the phone's list shows. */
    val isVisible: Boolean get() = parentSessionId == null && taskId == null && trainingRunId == null

    companion object {
        fun from(e: JsonElement?): SessionSummary? {
            val o = e.obj() ?: return null
            val archivedAt = o.long("archivedAt")?.takeIf { it != 0L }
            return SessionSummary(
                id = o.str("id") ?: return null,
                title = o.str("title") ?: "",
                updatedAt = o.long("updatedAt") ?: 0,
                modelId = o.str("modelId"),
                lastReplyText = o.str("lastReplyText"),
                firstUserText = o.str("firstUserText"),
                archived = archivedAt != null,
                parentSessionId = o.str("parentSessionId"),
                taskId = o.str("taskId"),
                trainingRunId = o.str("trainingRunId"),
                providerId = o.str("providerId"),
                workspaceId = o.str("workspaceId"),
                archivedAt = archivedAt,
                order = o.dbl("order"),
                activeWatchCount = o.long("activeWatchCount") ?: 0,
                backgroundWatchCount = o.long("backgroundWatchCount") ?: 0,
                pinned = o.bool("pinned"),
                chatType = o.str("chatType"),
                imageParams = ImageChatParams.from(o["imageParams"]),
                voiceParams = VoiceChatParams.from(o["voiceParams"]),
                prUrls = o["prUrls"].arr()?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList(),
                transcriptTokens = o.long("transcriptTokens")?.takeIf { it > 0 },
                exchangeCount = o.long("exchangeCount")?.takeIf { it >= 0 },
                running = o["activeRun"].let { it != null && it !is JsonNull },
                phase = o.str("phase"),
                createdAt = o.long("createdAt"),
                profileId = o.str("profileId"),
                incognito = o.bool("incognito"),
                homeDeviceId = o["home"].obj()?.str("deviceId")?.takeIf { it.isNotEmpty() },
                contextUsed = o["claudeCodeContext"].obj()?.takeIf { o.str("modelId") != null && it.str("modelId") == o.str("modelId") }?.long("used")?.takeIf { it >= 0 },
                contextWindow = o["claudeCodeContext"].obj()?.takeIf { o.str("modelId") != null && it.str("modelId") == o.str("modelId") }?.long("window")?.takeIf { it > 0 },
            )
        }

        /** The subagent chats [parent] delegated to (the list leaves them out), as the computer lists them. */
        fun children(list: JsonElement?, parent: String): List<SessionSummary> =
            list.arr()?.mapNotNull { from(it) }?.filter { it.parentSessionId == parent } ?: emptyList()

        /** Every top-level chat, completed ones included, newest first. */
        fun visible(list: JsonElement?): List<SessionSummary> =
            list.arr()?.mapNotNull { from(it) }?.filter { it.isVisible }?.sortedByDescending { it.updatedAt } ?: emptyList()

        /**
         * The sub-agents each chat spawned and hasn't completed, oldest first, by their parent's id:
         * the rows under a chat in the list (#2509, the iPhone's `subagents`, the desktop sidebar's
         * `childrenOf`). From the same `sessions:summaries` answer [visible] reads.
         */
        fun subagents(list: JsonElement?): Map<String, List<SessionSummary>> =
            list.arr()?.mapNotNull { from(it) }?.filter { !it.archived && it.parentSessionId != null }
                ?.groupBy { it.parentSessionId!! }
                ?.mapValues { (_, kids) -> kids.sortedBy { it.createdAt ?: it.updatedAt } } ?: emptyMap()
    }
}

/**
 * One group of the chat list, as the desktop's agent sidebar draws it
 * (apps/desktop/src/renderer/views/WorkspacesView.tsx): General for chats in
 * no known folder, then one per project folder in the computer's order.
 */
data class ChatGroup(
    /** [GENERAL] or the folder's id. */
    val key: String,
    val name: String,
    /** Active chats, most recently updated first. */
    val active: List<SessionSummary>,
    /** Archived chats, most recently archived first. */
    val archived: List<SessionSummary>,
) {
    companion object {
        const val GENERAL = "__none"

        /**
         * Split [chats] into the desktop's groups. General comes first and is
         * left out when it has nothing in it; a folder is listed even when empty,
         * as the desktop lists it ("No active agents").
         */
        fun of(chats: List<SessionSummary>, folders: List<WorkspaceFolder>): List<ChatGroup> {
            val known = folders.map { it.id }.toSet()
            val byGroup = chats.groupBy { s -> s.workspaceId?.takeIf { it in known } ?: GENERAL }
            fun group(key: String, name: String): ChatGroup {
                val all = byGroup[key].orEmpty()
                val active = all.filter { !it.archived }.sortedByDescending { it.updatedAt }
                val archived = all.filter { it.archived }.sortedByDescending { it.archivedAt ?: 0L }
                return ChatGroup(key, name, active, archived)
            }
            val general = group(GENERAL, "General")
            return buildList {
                if (general.active.isNotEmpty() || general.archived.isNotEmpty()) add(general)
                folders.forEach { add(group(it.id, it.name)) }
            }
        }
    }
}

/**
 * A provider as the phone keeps it: never the API key, base URL or token reference.
 * [account] is the Claude login behind a Claude subscription provider, when the
 * computer reports one (shared/models.ts ProviderAccount); see [ProviderAccounts]
 * for how it reads.
 */
data class PublicProvider(
    val id: String,
    val kind: String,
    val label: String,
    val enabled: Boolean,
    val account: ProviderAccount? = null,
) {
    companion object {
        fun list(e: JsonElement?): List<PublicProvider> = e.arr()?.mapNotNull { p ->
            val o = p.obj() ?: return@mapNotNull null
            PublicProvider(
                o.str("id") ?: return@mapNotNull null,
                o.str("kind") ?: "",
                o.str("label") ?: o.str("id")!!,
                o.bool("enabled"),
                ProviderAccount.from(o["account"]),
            )
        } ?: emptyList()
    }
}

/**
 * Which Claude login a Claude subscription provider is signed in as. One email can
 * have a personal plan (Pro, Max) and an organization seat (Team, Enterprise), each
 * its own provider on the computer.
 */
data class ProviderAccount(
    val signedIn: Boolean,
    /** Missing for an API-key login. */
    val email: String? = null,
    /** `personal` or `organization`; anything else is kept as sent. */
    val scope: String? = null,
    /** "Personal", or the organization's name. */
    val name: String? = null,
    /** `pro`, `max`, `team`, `enterprise`, as Claude Code printed it; may be missing. */
    val plan: String? = null,
) {
    val organization: Boolean get() = scope == "organization"

    companion object {
        fun from(e: JsonElement?): ProviderAccount? {
            val o = e.obj() ?: return null
            fun text(k: String) = o.str(k)?.trim()?.takeIf { it.isNotEmpty() }
            return ProviderAccount(o.bool("signedIn"), text("email"), text("scope"), text("name"), text("plan"))
        }
    }
}

/** The settings fields the phone reads (`settings:get` returns far more, including secrets). */
data class RemoteDefaults(
    val defaultProviderId: String? = null,
    val defaultModelId: String? = null,
    /** The computer's starred models, as `providerId::modelId` (shared/settings.ts). */
    val favoriteModels: List<String> = emptyList(),
) {
    companion object {
        fun from(e: JsonElement?): RemoteDefaults {
            val o = e.obj() ?: return RemoteDefaults()
            val favorites = o["favoriteModels"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList()
            return RemoteDefaults(o.str("defaultProviderId"), o.str("defaultModelId"), favorites)
        }
    }
}

/**
 * The computer's settings a phone may see and change (`settings:update` takes
 * exactly these keys from a phone; see packages/shared/src/phone-access.ts).
 * Each is null until the computer has answered.
 */
data class PcSettings(
    /** Tool policy for new chats: `ask`, `guardrails` or `yolo` (shared/chat.ts ChatMode). */
    val defaultChatMode: ChatMode? = null,
    /** The chat's main action: archive (wire "complete") or delete. Unset on the computer means archive. */
    val chatPaneAction: ChatAction? = null,
    /** True when the computer deletes chats without asking first. Unset means it asks. */
    val skipDeleteConfirmation: Boolean? = null,
    /** False until the computer has answered `settings:get` (or `settings:update`) on this connection. */
    val known: Boolean = false,
    /** Nekko Voice switched on in the computer's Settings (`voice.enabled`). Read only here. */
    val voiceEnabled: Boolean = false,
    /** The user's words, the picked-up names they ignored, and the commands they made (`voice.words`, `voice.ignoredWords`, `voice.commands`). */
    val voiceLists: VoiceLists = VoiceLists(),
    /** The computer lets phones read a chat's changes (`phoneChanges`). Set on the computer only. */
    val phoneChanges: Boolean = false,
    /** The prompts the user saved on the computer (`/` and the + menu offer them beside skills). */
    val prompts: List<SavedPrompt> = emptyList(),
    /** The computer's automations are paused (Settings → Automations there). */
    val automationsPaused: Boolean = false,
    /** How the computer's agents delegate (`solo`, `balanced`, `swarm`); null from a computer that doesn't say. */
    val orchestrationStrategy: String? = null,
    val effort: Effort? = null,
    /** The computer's one list of saved modes, in its order (starters included until the person saves); null from a computer that sends none. */
    val savedModes: List<SavedMode>? = null,
    /** The mode new chats start in (the star). */
    val defaultSavedModeId: String? = null,
    /** The computer's saved Voice, Photo and Video configurations and the starred one of each mode; read and applied here, never saved or deleted. */
    val mediaConfigurations: List<MediaConfiguration> = emptyList(),
    val defaultMediaConfigurations: Map<MediaMode, String> = emptyMap(),
    /** The computer's MCP servers and connected connectors (by kind), for a chat's Configurations; null from a computer that doesn't send them yet. */
    val mcpServers: List<McpServerInfo>? = null,
    val connectors: List<String>? = null,
    /** The starred folders and repositories every new chat starts with, the first as its main folder (`defaultWorkspaceIds`). */
    val defaultWorkspaceIds: List<String> = emptyList(),
    /** The computer shows Fleet (`experimental.fleet`). Read only here. */
    val fleet: Boolean = false,
    /** The computer's agent can draft and change automations. Every current version says so (`experimental.newAutomations`, from when it was a switch). */
    val newAutomations: Boolean = false,
    /** The computer downloads what a photo needs without asking (`installForFiles`). Read only here. */
    val installsForFiles: Boolean = false,
    /** The tone the computer's agents reply in (`agentTone`), by name; null from a computer that takes none from a phone. */
    val agentTone: PhoneTone? = null,
) {
    enum class ChatMode(val wire: String) {
        ASK("ask"), GUARDRAILS("guardrails"), YOLO("yolo");

        companion object {
            fun of(s: String?) = entries.firstOrNull { it.wire == s }
        }
    }

    enum class ChatAction(val wire: String) {
        // The wire value stays "complete": the desktop and older builds read it.
        ARCHIVE("complete"), DELETE("delete");

        companion object {
            fun of(s: String?) = entries.firstOrNull { it.wire == s }
        }
    }

    /** What the computer actually does when a key is unset (shared/settings.ts defaults). */
    val effectiveMode: ChatMode get() = defaultChatMode ?: ChatMode.GUARDRAILS
    val effectiveAction: ChatAction get() = chatPaneAction ?: ChatAction.ARCHIVE
    val confirmDelete: Boolean get() = skipDeleteConfirmation != true

    companion object {
        fun from(e: JsonElement?): PcSettings {
            val o = e.obj() ?: return PcSettings()
            return PcSettings(
                known = true,
                effort = Effort.parse(o.str("effort")),
                defaultChatMode = ChatMode.of(o.str("defaultChatMode")),
                chatPaneAction = ChatAction.of(o.str("chatPaneAction")),
                skipDeleteConfirmation = (o["skipDeleteConfirmation"] as? JsonPrimitive)?.booleanOrNull,
                voiceEnabled = o["voice"].obj()?.bool("enabled") == true,
                voiceLists = VoiceLists.from(o["voice"]),
                phoneChanges = o.bool("phoneChanges"),
                fleet = o["experimental"].obj()?.bool("fleet") == true,
                newAutomations = o["experimental"].obj()?.bool("newAutomations") == true,
                installsForFiles = o.bool("installForFiles"),
                agentTone = o.str("agentTone")?.let(PhoneTone::parse),
                defaultWorkspaceIds = o["defaultWorkspaceIds"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList(),
                prompts = SavedPrompt.list(o["prompts"]),
                automationsPaused = o.bool("automationsPaused"),
                orchestrationStrategy = o["orchestration"].obj()?.str("strategy"),
                savedModes = SavedMode.list(o["savedModes"]),
                defaultSavedModeId = o.str("defaultSavedModeId"),
                mediaConfigurations = MediaConfiguration.list(o["mediaConfigurations"]),
                defaultMediaConfigurations = MediaConfiguration.defaults(o["defaultMediaConfigurations"]),
                mcpServers = o["mcpServers"]?.let { McpServerInfo.list(it) },
                connectors = o["connectors"]?.let { list -> list.arr()?.mapNotNull { it.obj()?.str("kind") } ?: emptyList() },
            )
        }

        /** The `settings:update` patch for one change: never more than the phone-settable keys. */
        fun patch(mode: ChatMode? = null, action: ChatAction? = null, skipConfirm: Boolean? = null, icon: String? = null, defaultFolders: List<String>? = null, tone: PhoneTone? = null) = buildJsonObject {
            mode?.let { put("defaultChatMode", it.wire) }
            action?.let { put("chatPaneAction", it.wire) }
            skipConfirm?.let { put("skipDeleteConfirmation", it) }
            icon?.let { put("machineIcon", it) }
            tone?.let { put("agentTone", it.wire) }
            defaultFolders?.let { ids -> put("defaultWorkspaceIds", JsonArray(ids.map(::JsonPrimitive))) }
        }
    }
}

/**
 * One chat's changes as the computer shows them to a phone (`phoneChangesView`,
 * packages/shared/src/phone-changes.ts): paths cut to their last two parts,
 * secret files counted but never shown, big files summarised.
 */
data class PhoneChanges(val files: List<File>, val omittedFiles: Int = 0) {
    enum class Kind { SAME, REMOVED, ADDED }

    /** [number] is the line in the new file, or in the old one for a removed line. */
    data class Line(val kind: Kind, val text: String, val number: Int)

    data class Hunk(val oldStart: Int, val newStart: Int, val lines: List<Line>) {
        companion object {
            /** Lines as the computer sent them (`' '`, `'-'` or `'+'` first), numbered from the starts. */
            fun of(oldStart: Int, newStart: Int, raw: List<String>): Hunk {
                var o = oldStart
                var n = newStart
                val lines = raw.map { r ->
                    val text = r.drop(1)
                    when (r.firstOrNull()) {
                        '-' -> Line(Kind.REMOVED, text, o++)
                        '+' -> Line(Kind.ADDED, text, n++)
                        else -> Line(Kind.SAME, text, n).also { o++; n++ }
                    }
                }
                return Hunk(oldStart, newStart, lines)
            }
        }
    }

    sealed interface Shown {
        data object Diff : Shown
        data object Hidden : Shown
        data object Binary : Shown
        data class TooLarge(val lines: Int) : Shown
    }

    data class File(
        val path: String,
        val added: Boolean,
        val linesAdded: Int,
        val linesRemoved: Int,
        val hunks: List<Hunk>,
        val shown: Shown,
    )

    val linesAdded: Int get() = files.sumOf { it.linesAdded }
    val linesRemoved: Int get() = files.sumOf { it.linesRemoved }

    companion object {
        /** Changed lines quoted at most, so a big hunk stays a short message. */
        const val QUOTE_LINES = 12

        /** What "Ask about this change" puts in the message box: the hunk's changed lines as a diff. Never sent on its own. */
        fun quote(file: File, hunk: Hunk): String {
            val changed = hunk.lines.filter { it.kind != Kind.SAME }
            val lo = changed.minOfOrNull { it.number }
            val hi = changed.maxOfOrNull { it.number }
            val range = when { lo == null -> ""; lo == hi -> " line $lo"; else -> " lines $lo–$hi" }
            val body = changed.take(QUOTE_LINES).map { (if (it.kind == Kind.ADDED) "+" else "-") + it.text } +
                (if (changed.size > QUOTE_LINES) listOf("… ${changed.size - QUOTE_LINES} more") else emptyList())
            return "About `${file.path}`$range:\n```diff\n${body.joinToString("\n")}\n```\n\n"
        }

        /** The same for a whole file. */
        fun quote(file: File): String =
            "About `${file.path}` (${if (file.added) "new, " else ""}+${file.linesAdded} −${file.linesRemoved}):\n\n"

        fun from(e: JsonElement?): PhoneChanges {
            val o = e.obj() ?: return PhoneChanges(emptyList())
            val files = o["files"].arr()?.mapNotNull { el ->
                val f = el.obj() ?: return@mapNotNull null
                val path = f.str("path") ?: return@mapNotNull null
                val shown = when {
                    f.bool("hidden") -> Shown.Hidden
                    f.bool("binary") -> Shown.Binary
                    f.bool("tooLarge") -> Shown.TooLarge((f.long("lines") ?: 0).toInt())
                    else -> Shown.Diff
                }
                val hunks = if (shown != Shown.Diff) emptyList() else f["hunks"].arr()?.mapNotNull { h ->
                    val ho = h.obj() ?: return@mapNotNull null
                    val os = ho.long("oldStart") ?: return@mapNotNull null
                    val ns = ho.long("newStart") ?: return@mapNotNull null
                    val raw = ho["lines"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } ?: emptyList()
                    Hunk.of(os.toInt(), ns.toInt(), raw)
                } ?: emptyList()
                File(
                    path = path,
                    added = f.str("status") == "added",
                    linesAdded = (f.long("added") ?: 0).toInt(),
                    linesRemoved = (f.long("removed") ?: 0).toInt(),
                    hunks = hunks,
                    shown = shown,
                )
            } ?: emptyList()
            return PhoneChanges(files, (o.long("omittedFiles") ?: 0).toInt())
        }
    }
}

/** The part of `voice:status` the phone needs: is Whisper on the computer installed. */
data class VoiceInstall(val installed: Boolean, val installing: Boolean) {
    companion object {
        fun from(e: JsonElement?): VoiceInstall {
            val o = e.obj() ?: return VoiceInstall(installed = false, installing = false)
            return VoiceInstall(o.bool("installed"), o.bool("installing"))
        }
    }
}

/** `voice:transcribe`'s one argument: the WAV bytes as numbers 0..255, as the desktop sends them. */
fun wavArg(wav: ByteArray): JsonArray = JsonArray(wav.map { JsonPrimitive(it.toInt() and 0xFF) })

data class ModelInfo(
    val id: String,
    val providerId: String,
    val name: String,
    val loaded: Boolean,
    /** Size on disk, when the provider says (local model servers, #2950). */
    val sizeBytes: Long? = null,
    /** The context window in tokens, when the provider says. */
    val contextLength: Long? = null,
    /** Family, quantization and the like, as text (`details` on the wire). */
    val details: Map<String, String> = emptyMap(),
    /** Native effort reported for this model; null when the provider did not report it. */
    val effort: ModelEffort? = null,
    /** Only load settings intended for the model picker, never the full provider configuration. */
    val loadSettings: Map<String, String> = emptyMap(),
) {
    /** "8B", from the details a model server or the Nekko engine gives. */
    val parameters: String? get() = details["parameterSize"] ?: details["params"]

    companion object {
        fun list(e: JsonElement?): List<ModelInfo> = e.arr()?.mapNotNull { m ->
            val o = m.obj() ?: return@mapNotNull null
            val id = o.str("id") ?: return@mapNotNull null
            val details = o["details"].obj().orEmpty().mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.let { k to it } }.toMap()
            ModelInfo(
                id, o.str("providerId") ?: "", o.str("name")?.ifBlank { null } ?: id, o.bool("loaded"),
                sizeBytes = o.long("sizeBytes")?.takeIf { it > 0 },
                contextLength = o.long("contextLength")?.takeIf { it > 0 },
                details = details,
                loadSettings = o["config"].obj().orEmpty().filterKeys {
                    it in setOf("contextTokens", "gpuLayers", "kvCacheDtype", "parallelSlots", "draftModelId", "speculative")
                }.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap(),
                effort = ModelEffort.from(o["effort"]),
            )
        } ?: emptyList()
    }
}

data class WorkspaceFolder(
    val id: String,
    val name: String,
    /** Where it is on the computer, shown under Files; never sent back by the phone. */
    val path: String? = null,
    /** The repository this folder is a clone of; null for a plain folder. */
    val repo: WorkspaceRepo? = null,
) {
    /** What a chat's folder list calls it: `owner/name` for a repository, else the folder's name. */
    val label: String get() = repo?.fullName ?: name

    companion object {
        fun list(e: JsonElement?): List<WorkspaceFolder> = e.arr()?.mapNotNull { w ->
            val o = w.obj() ?: return@mapNotNull null
            WorkspaceFolder(o.str("id") ?: return@mapNotNull null, o.str("name") ?: "Folder", o.str("path"), WorkspaceRepo.from(o["repo"]))
        } ?: emptyList()
    }
}

/**
 * `app:info`. [quitFromPhone] is the computer's *Quit from a phone* switch
 * (SK-3): only then does the phone offer *Quit Nekko Agent on the computer*.
 * Absent (an older computer) reads as off.
 */
data class AppInfo(
    val version: String?,
    val platform: String?,
    val quitFromPhone: Boolean = false,
    /** The computer's icon, one of [COMPUTER_ICONS]; null when it has none, or one this app doesn't draw. */
    val machineIcon: String? = null,
    val hostname: String? = null,
    val computerName: String? = null,
    val imageGeneration: Boolean = false,
) {
    companion object {
        fun from(e: JsonElement?): AppInfo = e.obj().let {
            AppInfo(it?.str("version"), it?.str("platform"), it?.bool("quitFromPhone") == true, it?.str("machineIcon")?.takeIf { i -> i in COMPUTER_ICONS }, it?.str("hostname"), it?.str("computerName"), it?.get("capabilities").obj()?.bool("imageGeneration") == true)
        }
    }
}

/**
 * The icons a computer can have, as `COMPUTER_ICONS` in packages/shared/src/computers.ts.
 * `scripts/computer-icons.test.mjs` fails when this or the app's drawables drift from it.
 */
val COMPUTER_ICONS = listOf(
    "laptop", "desktop", "tower", "mini", "server", "rack", "cloud", "gpu",
    "chip", "home", "office", "lab", "bolt", "moon", "sun", "star",
    "flame", "leaf", "globe", "cube", "rocket", "shield", "terminal", "cat",
)

// ---------------------------------------------------------------------------
// Ask / approvals
// ---------------------------------------------------------------------------

data class AskOption(val label: String, val description: String?, val action: AskAction? = null)
data class AskQuestion(val id: String, val header: String, val question: String, val options: List<AskOption>, val multiSelect: Boolean)
data class AskRequest(
    val callId: String,
    val questions: List<AskQuestion>,
    val askedAt: Long,
    /** A paid cloud clip's choice (#3038): the same questions, drawn as one card with a total. */
    val clip: ClipOffer? = null,
) {
    companion object {
        fun from(e: JsonElement?): AskRequest? {
            val o = e.obj() ?: return null
            val qs = o["questions"].arr()?.mapNotNull { q ->
                val qo = q.obj() ?: return@mapNotNull null
                AskQuestion(
                    id = qo.str("id") ?: return@mapNotNull null,
                    header = qo.str("header") ?: "",
                    question = qo.str("question") ?: "",
                    options = qo["options"].arr()?.mapNotNull { op ->
                        op.obj()?.let { oo -> oo.str("label")?.let { AskOption(it, oo.str("description"), AskAction.from(oo["action"])) } }
                    } ?: emptyList(),
                    multiSelect = qo.bool("multiSelect"),
                )
            } ?: emptyList()
            return AskRequest(o.str("callId") ?: return null, qs, o.long("askedAt") ?: 0, ClipOffer.from(o["clip"]))
        }
    }
}

/** The label every question carries for an answer that isn't on the list (shared/ask.ts). */
const val ASK_OTHER_LABEL = "Something else"

data class AskAnswer(val questionId: String, val labels: List<String>, val note: String? = null) {
    fun toJson(): JsonObject = buildJsonObject {
        put("questionId", questionId)
        put("labels", buildJsonArray { labels.forEach { add(JsonPrimitive(it)) } })
        note?.takeIf { it.isNotBlank() }?.let { put("note", it) }
    }
}

enum class Severity { LOW, MEDIUM, HIGH;
    companion object { fun parse(s: String?) = when (s) { "high" -> HIGH; "medium" -> MEDIUM; else -> LOW } }
}

data class Approval(val call: ToolCall, val reason: String, val severity: Severity)

data class PendingInput(val sessionId: String, val approval: Approval?, val question: AskRequest?) {
    companion object {
        /** `chat:pending` → `Record<sessionId, PendingInput>`. */
        fun map(e: JsonElement?): Map<String, PendingInput> = e.obj()?.mapNotNull { (sid, v) ->
            val o = v.obj() ?: return@mapNotNull null
            val a = o["approval"].obj()?.let { ao ->
                ToolCall.from(ao["call"])?.let { Approval(it, ao.str("reason") ?: "", Severity.parse(ao.str("severity"))) }
            }
            sid to PendingInput(sid, a, AskRequest.from(o["question"]))
        }?.toMap() ?: emptyMap()
    }
}

// ---------------------------------------------------------------------------
// Agent events (shared/chat.ts AgentEvent); unknown types decode to Other.
// ---------------------------------------------------------------------------

/** Where a Claude Code compaction is (`claude_code_compacting.state`). */
enum class CompactingState {
    RUNNING, DONE, FAILED;

    companion object {
        fun parse(s: String?): CompactingState? = when (s) { "running" -> RUNNING; "done" -> DONE; "failed" -> FAILED; else -> null }
    }
}

sealed interface AgentEvent {
    val sessionId: String

    /** The chat list changes with it: a turn ended, a chat was renamed or closed, or Claude Code's background tasks came or went. */
    val changesList: Boolean
        get() = this is Done || this is SessionMeta || (this is Other && type == "claude_code_background")

    data class Text(override val sessionId: String, val delta: String) : AgentEvent
    data class Reasoning(override val sessionId: String, val delta: String) : AgentEvent
    data class ToolCallStarted(override val sessionId: String, val call: ToolCall) : AgentEvent
    data class ApprovalRequired(override val sessionId: String, val approval: Approval) : AgentEvent
    data class ToolResultReady(override val sessionId: String, val result: ToolResult) : AgentEvent
    data class Question(override val sessionId: String, val request: AskRequest) : AgentEvent
    data class QuestionResolved(override val sessionId: String, val callId: String) : AgentEvent
    data class Usage(override val sessionId: String, val outputTokens: Long, val outputMs: Long?) : AgentEvent
    data class Retry(override val sessionId: String) : AgentEvent
    /** Claude Code compacting a Claude Agent chat's context: running, then done or failed with its reason. */
    data class ClaudeCodeCompacting(override val sessionId: String, val state: CompactingState, val error: String?) : AgentEvent
    data class Done(override val sessionId: String, val messageId: String?) : AgentEvent
    data class Error(override val sessionId: String, val message: String) : AgentEvent
    data class SessionMeta(override val sessionId: String) : AgentEvent
    data class Other(override val sessionId: String, val type: String) : AgentEvent

    companion object {
        fun from(e: JsonElement?): AgentEvent? {
            val o = e.obj() ?: return null
            val sid = o.str("sessionId") ?: return null
            return when (val t = o.str("type")) {
                "text" -> Text(sid, o.str("delta") ?: "")
                "reasoning" -> Reasoning(sid, o.str("delta") ?: "")
                "tool_call" -> ToolCallStarted(sid, ToolCall.from(o["call"]) ?: return null)
                "tool_approval_required" -> ApprovalRequired(
                    sid, Approval(ToolCall.from(o["call"]) ?: return null, o.str("reason") ?: "", Severity.parse(o.str("severity"))),
                )
                "tool_result" -> ToolResultReady(sid, ToolResult.from(o["result"]) ?: return null)
                "question" -> Question(sid, AskRequest.from(o["request"]) ?: return null)
                "question_resolved" -> QuestionResolved(sid, o.str("callId") ?: return null)
                "usage" -> Usage(sid, o.long("outputTokens") ?: 0, o.long("outputMs"))
                "retry" -> Retry(sid)
                "claude_code_compacting" -> ClaudeCodeCompacting(
                    sid,
                    CompactingState.parse(o.str("state")) ?: return null,
                    o.str("error")?.takeIf { it.isNotEmpty() },
                )
                "done" -> Done(sid, o.str("messageId"))
                "error" -> Error(sid, o.str("message") ?: "Something went wrong.")
                // A message taken at the next step joined the transcript.
                "session_meta", "steered" -> SessionMeta(sid)
                null -> null
                else -> Other(sid, t)
            }
        }
    }
}

/**
 * A skill the computer can run, as `skills:runnable` gives it to a phone. The
 * computer keeps the instructions: a skill turn sends just the name and the
 * user's input, and the computer expands it the way the desktop does.
 */
data class SkillSummary(
    val name: String,
    val description: String,
    val category: String,
    /** `builtin`, `marketplace`, or the tool it was imported from (`claude`, `codex`, `gemini`, `agents`). */
    val source: String,
) {
    companion object {
        fun from(e: JsonElement?): SkillSummary? {
            val o = e.obj() ?: return null
            val name = o.str("name")?.takeIf { it.isNotBlank() } ?: return null
            return SkillSummary(name, o.str("description") ?: "", o.str("category") ?: "", o.str("source") ?: "")
        }

        fun list(e: JsonElement?): List<SkillSummary> = e.arr()?.mapNotNull { from(it) } ?: emptyList()
    }
}

/** `{ name, input }`: which skill a turn runs and the user's own text after `/name`. */
fun skillCall(name: String, input: String): JsonObject = buildJsonObject {
    put("name", name)
    put("input", input)
}

/**
 * `chat:send` argument (SendOptions). Only the fields the phone uses.
 * [images] are `data:image/jpeg;base64,…` URLs, as the iPhone app sends them.
 */
fun sendOptions(
    sessionId: String,
    providerId: String,
    modelId: String,
    text: String,
    skill: SkillSummary? = null,
    images: List<String> = emptyList(),
    /** The prompt's id: the computer runs a repeat of it once only (`Session.clientMessageIds`). */
    clientMessageId: String? = null,
    /** Carry on the reply that stopped early from the work it saved: no new message. */
    resume: Boolean = false,
): JsonObject = buildJsonObject {
    put("sessionId", sessionId)
    put("providerId", providerId)
    put("modelId", modelId)
    put("text", text)
    if (skill != null) put("skill", skillCall(skill.name, text))
    if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive)))
    if (clientMessageId != null) put("clientMessageId", clientMessageId)
    if (resume) put("resume", true)
}

/** `chat:queue` prompt: plain text, or `{ text, skill, images, clientMessageId }` (the computer expands a skill). */
fun queuePrompt(text: String, skill: SkillSummary? = null, images: List<String> = emptyList(), clientMessageId: String? = null): JsonElement =
    if (skill == null && images.isEmpty() && clientMessageId == null) JsonPrimitive(text) else buildJsonObject {
        put("text", text)
        if (skill != null) put("skill", skillCall(skill.name, text))
        if (images.isNotEmpty()) put("images", JsonArray(images.map(::JsonPrimitive)))
        if (clientMessageId != null) put("clientMessageId", clientMessageId)
    }
