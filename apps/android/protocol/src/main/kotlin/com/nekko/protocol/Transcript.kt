package com.nekko.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * One transcript model for a computer chat: saved messages plus a live overlay
 * folded from `agent:event`s while a turn runs. A port of
 * `apps/mobile/src/lib/transcript.ts`; the UI renders [Block]s only.
 */
enum class ToolStatus { RUNNING, WAITING, OK, ERROR }

sealed interface Block {
    val id: String

    /**
     * A prompt. [thumbs] holds one entry per photo: a small image data URL, or
     * `""` when the phone has no picture for it (it is on the computer).
     */
    data class User(override val id: String, val text: String, val at: Long? = null, val thumbs: List<String> = emptyList()) : Block {
        val images: Int get() = thumbs.size
    }
    data class Compaction(
        override val id: String, val summary: String, val at: Long?, val count: Long?,
        val before: Long?, val after: Long?, val estimated: Boolean,
    ) : Block
    data class Assistant(
        override val id: String,
        val text: String,
        val reasoning: String? = null,
        val streaming: Boolean = false,
        val interrupted: Boolean = false,
        /** When the computer saved it (ms); null while live. Simple's folded steps time the turn from it. */
        val at: Long? = null,
        val thumbs: List<String> = emptyList(),
        /** A picture an image chat made, not a clip: Edit under it attaches it to the next prompt (#2230). */
        val editable: Boolean = false,
        /** A Voice chat's reply: the player, save, parts and transcript. */
        val voice: VoiceReply? = null,
    ) : Block
    data class Tool(
        override val id: String,
        val name: String,
        val label: String,
        val status: ToolStatus,
        val output: String? = null,
        /** The call's arguments, for grouping calls by purpose (ToolPurpose.kt). */
        val input: JsonObject = JsonObject(emptyMap()),
        /** The tool message holding the result, for `session:photo` (a picture tool's pictures live there). */
        val resultMessageId: String? = null,
        /** How many images the result carried: read back one by one (`session:photo`) for [Transcript.makesPictures] tools. */
        val pictures: Int = 0,
    ) : Block
}

/** What a running turn has produced so far, before the session is re-read. */
data class LiveTurn(
    val running: Boolean = false,
    val blocks: List<Block> = emptyList(),
    val approval: Approval? = null,
    val question: AskRequest? = null,
    val error: String? = null,
    /** Tokens/sec of the last reply, when the host reported usage. */
    val rate: Double? = null,
    /** Claude Code is compacting the chat's context: the status says so until it ends. */
    val compacting: Boolean = false,
    /** Why Claude Code's last compaction in this turn failed, shown under the reply. */
    val compactionError: String? = null,
)

object Transcript {
    /** Saved messages → blocks. Tool results attach to the call that asked for them. */
    /**
     * The tools whose result pictures a phone may open (`session:photo` answers only these two: a
     * screenshot or any other tool's image stays on the computer). Vector (SVG) pictures stay there too.
     */
    fun makesPictures(tool: String): Boolean = tool == "generate_image" || tool == "edit_image"

    fun fromMessages(messages: List<ChatMessage>): List<Block> {
        val out = ArrayList<Block>()
        val toolIndex = HashMap<String, Int>()
        for (m in messages) {
            val result = m.compaction
            if (result != null) {
                out += Block.Compaction(
                    m.id, m.content, result.long("completedAt") ?: m.createdAt.takeIf { result.str("by") == "claude-code" },
                    result.long("summarized"), result.long("tokensBefore"), result.long("tokensAfter"), result.bool("estimated"),
                )
                continue
            }
            when (m.role) {
                "user" -> out += Block.User(
                    m.id,
                    m.skill?.let { (name, input) -> "/$name $input".trim() } ?: m.content,
                    m.createdAt,
                    m.images,
                )
                "assistant" -> {
                    if (m.content.isNotBlank() || !m.reasoning.isNullOrBlank() || m.images.isNotEmpty() || m.voice != null) {
                        out += Block.Assistant(m.id, m.content, m.reasoning?.ifEmpty { null }, interrupted = m.interrupted, at = m.createdAt, thumbs = m.images, editable = m.generated?.isClip == false && m.images.isNotEmpty(), voice = m.voice)
                    }
                    for (call in m.toolCalls) {
                        toolIndex[call.id] = out.size
                        out += Block.Tool(call.id, call.name, toolLabel(call), ToolStatus.OK, input = call.input)
                    }
                }
                "tool" -> {
                    val r = m.toolResult ?: continue
                    val i = toolIndex[r.toolCallId] ?: continue
                    val b = out[i] as Block.Tool
                    out[i] = b.copy(status = if (r.isError) ToolStatus.ERROR else ToolStatus.OK, output = if (QuestionReplies.body(b.name, r.output) != null) r.output else clip(r.output, full = r.outputChars, images = if (makesPictures(b.name)) 0 else r.omittedImages),
                        resultMessageId = m.id,
                        pictures = if (makesPictures(b.name)) r.omittedImages else 0,
                    )
                }
            }
        }
        return out
    }

    /** Fold one agent event into the live turn. Pure. */
    fun apply(turn: LiveTurn, e: AgentEvent): LiveTurn = when (e) {
        is AgentEvent.Text -> appendStream(turn) { it.copy(text = it.text + e.delta) }
        is AgentEvent.Reasoning -> appendStream(turn) { it.copy(reasoning = (it.reasoning ?: "") + e.delta) }
        is AgentEvent.ToolCallStarted -> turn.copy(
            running = true,
            blocks = settle(turn.blocks) + Block.Tool(e.call.id, e.call.name, toolLabel(e.call), ToolStatus.RUNNING, input = e.call.input),
        )
        is AgentEvent.ApprovalRequired -> turn.copy(
            running = true,
            approval = e.approval,
            blocks = upsertTool(turn.blocks, e.approval.call, ToolStatus.WAITING),
        )
        is AgentEvent.ToolResultReady -> turn.copy(
            approval = if (turn.approval?.call?.id == e.result.toolCallId) null else turn.approval,
            blocks = turn.blocks.map { b ->
                if (b is Block.Tool && b.id == e.result.toolCallId) {
                    b.copy(status = if (e.result.isError) ToolStatus.ERROR else ToolStatus.OK, output = if (QuestionReplies.body(b.name, e.result.output) != null) e.result.output else clip(e.result.output))
                } else b
            },
        )
        is AgentEvent.Question -> turn.copy(running = true, question = e.request)
        is AgentEvent.QuestionResolved -> if (turn.question?.callId == e.callId) turn.copy(question = null) else turn
        is AgentEvent.Usage -> if ((e.outputMs ?: 0) > 0 && e.outputTokens > 0) {
            turn.copy(rate = e.outputTokens.toDouble() / e.outputMs!! * 1000)
        } else turn
        is AgentEvent.Retry -> {
            // The failed call's streamed text is regenerated: drop what came after the last tool.
            turn.copy(blocks = turn.blocks.take(turn.blocks.indexOfLast { it !is Block.Assistant } + 1))
        }
        // A compaction before the turn's first call opens the live run, as on the desktop.
        is AgentEvent.ClaudeCodeCompacting -> when (e.state) {
            CompactingState.RUNNING -> turn.copy(running = true, compacting = true, compactionError = null)
            CompactingState.DONE -> turn.copy(compacting = false)
            CompactingState.FAILED -> turn.copy(compacting = false, compactionError = e.error ?: "Claude Code could not compact the conversation.")
        }
        is AgentEvent.Done -> turn.copy(running = false, compacting = false, approval = null, question = null, blocks = settle(turn.blocks))
        is AgentEvent.Error -> turn.copy(
            running = false,
            compacting = false,
            approval = null,
            question = null,
            blocks = settle(turn.blocks),
            // A user stop arrives as an error; it isn't one from the user's side.
            error = if (Regex("^(stopped|aborted)$", RegexOption.IGNORE_CASE).matches(e.message)) null else e.message,
        )
        is AgentEvent.Other -> if (e.type == "image_status") turn.copy(running = true) else turn
        is AgentEvent.SessionMeta -> turn
    }

    private fun appendStream(turn: LiveTurn, change: (Block.Assistant) -> Block.Assistant): LiveTurn {
        val blocks = turn.blocks.toMutableList()
        val last = blocks.lastOrNull() as? Block.Assistant
            ?: Block.Assistant("live-${blocks.size}", "", streaming = true).also { blocks += it }
        blocks[blocks.size - 1] = change(last).copy(streaming = true)
        return turn.copy(running = true, blocks = blocks)
    }

    private fun settle(blocks: List<Block>) = blocks.map { if (it is Block.Assistant && it.streaming) it.copy(streaming = false) else it }

    private fun upsertTool(blocks: List<Block>, call: ToolCall, status: ToolStatus): List<Block> =
        if (blocks.any { it is Block.Tool && it.id == call.id }) {
            blocks.map { if (it is Block.Tool && it.id == call.id) it.copy(status = status) else it }
        } else {
            settle(blocks) + Block.Tool(call.id, call.name, toolLabel(call), status, input = call.input)
        }

    /**
     * Saved transcript + live overlay without duplicates. Only this turn's saved
     * blocks (after our prompt) count, so a reply or call id that repeats an
     * earlier turn is never swallowed.
     */
    fun mergeLive(saved: List<Block>, live: List<Block>): List<Block> {
        if (live.isEmpty()) return saved
        val prompt = live.firstOrNull { it is Block.User } as Block.User?
        val lastUserAt = saved.indexOfLast { it is Block.User }
        val lastUser = saved.getOrNull(lastUserAt) as Block.User?
        if (prompt != null && lastUser?.text?.trim() != prompt.text.trim()) return saved + live
        val head = saved.take(lastUserAt + 1)
        val turn = saved.drop(lastUserAt + 1)
        val toolIds = turn.filterIsInstance<Block.Tool>().map { it.id }.toSet()
        val replies = turn.filterIsInstance<Block.Assistant>().map { it.text.trim() }
        val liveTools = live.filterIsInstance<Block.Tool>().associateBy { it.id }
        val extra = live.filter { b ->
            when (b) {
                is Block.User -> false
                is Block.Compaction -> false // saved markers are never live deltas
                is Block.Tool -> b.id !in toolIds
                is Block.Assistant -> b.text.isBlank() || b.text.trim() !in replies
            }
        }
        return head + turn.map { if (it is Block.Tool && it.id in liveTools) liveTools.getValue(it.id) else it } + extra
    }

    /** Short human label for a tool call: the file, command or query it acts on. */
    fun toolLabel(call: ToolCall): String {
        val detail = listOf("command", "path", "file_path", "pattern", "query", "url", "name", "prompt", "task")
            .firstNotNullOfOrNull { k -> (call.input[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.ifEmpty { null } }
        val verb = toolVerb(call)
        return if (detail != null) "$verb ${oneLine(detail, 80)}" else verb
    }

    /** What a tool call does, without what it acts on: the Lock Screen card's words for a waiting call. */
    fun toolVerb(call: ToolCall): String = TOOL_VERBS[call.name] ?: call.name.replace('_', ' ')

    private val TOOL_VERBS = mapOf(
        "read_file" to "Read", "write_file" to "Write", "edit_file" to "Edit", "list_dir" to "List",
        "glob" to "Find", "grep" to "Search", "bash" to "Run", "web_fetch" to "Fetch",
        "web_search" to "Search the web for", "spawn_agent" to "Delegate", "ask_user" to "Ask", "agent_watch" to "Watch",
    )

    private fun oneLine(s: String, max: Int): String {
        val flat = s.replace(Regex("\\s+"), " ").trim()
        return if (flat.length > max) flat.take(max - 1) + "…" else flat
    }

    /**
     * At most [max] characters of a tool's output. [full] is the original length
     * when the computer already cut it, so the count of what's missing stays
     * true; [images] notes screenshots the phone did not receive.
     */
    fun clip(s: String, max: Int = 4000, full: Int? = null, images: Int = 0): String {
        val total = maxOf(full ?: s.length, s.length)
        val shown = if (s.length > max) s.take(max) else s
        val notes = buildList {
            if (total > shown.length) add("… (${total - shown.length} more characters, on the computer)")
            if (images > 0) add(if (images == 1) "1 image, on the computer" else "$images images, on the computer")
        }
        return if (notes.isEmpty()) shown else shown + "\n" + notes.joinToString("\n")
    }

    private val NOTE = Regex("""^(… \(\d+ more characters, on the computer\)|\d+ images?, on the computer)$""")

    /** [clip]'s output split back into the tool output and its trailing notes, for display. */
    fun splitNotes(s: String): Pair<String, List<String>> {
        val lines = s.split('\n')
        var i = lines.size
        while (i > 0 && NOTE.matches(lines[i - 1])) i--
        if (i == lines.size) return s to emptyList()
        return lines.take(i).joinToString("\n") to lines.drop(i)
    }
}

/** What the chat list shows next to a computer's chat. */
enum class Activity { RUNNING, NEEDS_YOU }

object ActivityTracker {
    /** Track which chats are mid-run or waiting on the user, from the event stream. */
    fun next(activity: Map<String, Activity>, e: AgentEvent): Map<String, Activity> {
        val cur = activity[e.sessionId]
        val next: Activity? = when (e) {
            is AgentEvent.ApprovalRequired, is AgentEvent.Question -> Activity.NEEDS_YOU
            is AgentEvent.Text, is AgentEvent.Reasoning, is AgentEvent.ToolCallStarted,
            is AgentEvent.ToolResultReady, is AgentEvent.QuestionResolved -> Activity.RUNNING
            is AgentEvent.Done, is AgentEvent.Error -> null
            is AgentEvent.Other -> if (e.type == "image_status") Activity.RUNNING else return activity
            is AgentEvent.ClaudeCodeCompacting -> if (e.state == CompactingState.RUNNING) Activity.RUNNING else return activity
            else -> return activity
        }
        if (next == cur) return activity
        return if (next == null) activity - e.sessionId else activity + (e.sessionId to next)
    }
}
