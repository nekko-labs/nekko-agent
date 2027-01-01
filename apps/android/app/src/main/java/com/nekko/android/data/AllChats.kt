package com.nekko.android.data

import com.nekko.protocol.Activity
import com.nekko.protocol.ChatPlace
import com.nekko.protocol.ComputerColors
import com.nekko.protocol.PhoneChat
import com.nekko.protocol.RelayState
import com.nekko.protocol.SessionSummary
import com.nekko.protocol.WorkspaceFolder

/**
 * The chat list across every paired computer and this phone (#2108, the iPhone's
 * `Fleet.chats(on:)` with `PhoneChats.summaries`): the active computer's chats first,
 * then each other computer's in pairing order, then the phone's.
 */
data class AllChats(
    val chats: List<SessionSummary>,
    /** Running or waiting, by chat id, from the computer contributing the row. */
    val activity: Map<String, Activity>,
    /** Project folders, each id once. */
    val folders: List<WorkspaceFolder>,
    /** Where each chat runs: a computer id or [ChatPlace.PHONE]. */
    val owners: Map<String, String>,
    /** Every place the list can show: the computers in pairing order, then the phone once it is set up. */
    val places: List<ChatPlace>,
    /** The places shown now: all of them, or the one the list is filtered to. */
    val shown: List<ChatPlace>,
    /** Each chat's running sub-agents, oldest first, by parent id (#2509); their computer is in [owners] too. */
    val subagents: Map<String, List<SessionSummary>> = emptyMap(),
) {
    fun placeOf(chat: SessionSummary): String? = owners[chat.id]

    /** A chat's place, by id, when the list holds more than one (the row says where it runs). */
    fun place(chatId: String): ChatPlace? = owners[chatId]?.let { id -> places.firstOrNull { it.id == id } }

    /** The chats on one computer, for what is asked of that computer only (PR chips). */
    fun on(placeId: String): List<SessionSummary> = chats.filter { owners[it.id] == placeId }

    companion object {
        /**
         * [filter] is a place id, or null for every place; one that no longer exists shows every place.
         * [phoneName] is this phone's name in the phone's language ("This phone").
         */
        fun of(
            s: ComputersState,
            phoneChats: List<PhoneChat>,
            phoneRunning: Set<String>,
            phoneSetUp: Boolean,
            filter: String?,
            phoneName: String,
        ): AllChats {
            val places = s.computers.mapIndexed { i, c -> ChatPlace(c.id, c.name, c.icon, ComputerColors.computer(i)) } +
                if (phoneSetUp || phoneChats.isNotEmpty()) listOf(ChatPlace(ChatPlace.PHONE, phoneName)) else emptyList()
            val shown = places.filter { it.id == filter }.ifEmpty { places }
            val wanted = shown.map { it.id }.toSet()
            val rows = LinkedHashMap<String, SessionSummary>()
            val owners = HashMap<String, String>()
            val activity = HashMap<String, Activity>()
            val folders = LinkedHashMap<String, WorkspaceFolder>()
            val subagents = HashMap<String, List<SessionSummary>>()
            val order = s.chatComputerOrder().filter { it in wanted }
            for (id in order) {
                val (list, dirs) = if (id == s.activeId) s.summaries to s.workspaces
                    else s.peers[id]?.let { it.summaries to it.workspaces } ?: continue
                for (chat in list) {
                    val first = rows[chat.id]
                    if (first != null && (!first.isSyncedCopy || chat.isSyncedCopy)) continue
                    // Move a replaced copy into the original computer's part of the list.
                    rows.remove(chat.id)
                    rows[chat.id] = chat
                    owners[chat.id] = id
                }
                dirs.forEach { folders.putIfAbsent(it.id, it) }
            }
            // An out-of-date original shows its newer copy's state, still as the original's row.
            val newer = newerCopies(s, order)
            for ((chatId, copy) in newer) {
                val row = rows[chatId] ?: continue
                if (!row.isSyncedCopy) rows[chatId] = copy.second.copy(homeDeviceId = row.homeDeviceId)
            }
            // Where a chat's state is read from: the copy's computer for one it replaced, and for
            // the sub-agents the stale original last listed under it.
            val stateFrom = HashMap<String, String>()
            for ((chatId, copy) in newer) {
                stateFrom[chatId] = copy.first
                val original = owners[chatId] ?: continue
                val kids = if (original == s.activeId) s.subagents else s.peers[original]?.subagents.orEmpty()
                kids[chatId].orEmpty().forEach { stateFrom[it.id] = copy.first }
            }
            for (id in order) {
                val kids = if (id == s.activeId) s.subagents else s.peers[id]?.subagents.orEmpty()
                kids.forEach { (parent, children) ->
                    if ((stateFrom[parent] ?: owners[parent]) == id) {
                        subagents[parent] = children
                        children.forEach { owners.putIfAbsent(it.id, id) }
                    }
                }
            }
            for (id in order) {
                val act = if (id == s.activeId) s.activity else s.peers[id]?.activity.orEmpty()
                act.forEach { (k, v) ->
                    val from = stateFrom[k] ?: owners[k]
                    if (from == null || from == id) activity.putIfAbsent(k, v)
                }
            }
            val chats = rows.values.toMutableList()
            if (ChatPlace.PHONE in wanted) {
                for (c in phoneChats.sortedByDescending { it.updatedAt }) {
                    if (owners.putIfAbsent(c.id, ChatPlace.PHONE) != null) continue
                    chats += summary(c)
                    if (c.id in phoneRunning) activity[c.id] = Activity.RUNNING
                }
            }
            return AllChats(chats, activity, folders.values.toList(), owners, places, shown, subagents)
        }

        /**
         * Chats whose original only a computer that isn't answering lists (the phone's memory of
         * it), while another computer lists a copy that changed since: the newest such copy and the
         * computer listing it. The copy heard what the saved list missed, such as a run that ended
         * after the phone last read that computer. The iPhone's `Fleet.newerCopies`.
         */
        internal fun newerCopies(s: ComputersState, order: List<String>): Map<String, Pair<String, SessionSummary>> {
            fun listed(id: String) = if (id == s.activeId) s.summaries else s.peers[id]?.summaries.orEmpty()
            val stale = HashMap<String, Long>()
            val live = HashSet<String>()
            for (id in order) for (c in listed(id)) if (!c.isSyncedCopy) {
                if (s.connOf(id) == RelayState.ONLINE) live += c.id else stale[c.id] = maxOf(stale[c.id] ?: 0, c.updatedAt)
            }
            val out = HashMap<String, Pair<String, SessionSummary>>()
            for (id in order) for (c in listed(id)) if (c.isSyncedCopy && c.id !in live) {
                val original = stale[c.id] ?: continue
                if (c.updatedAt > maxOf(original, out[c.id]?.second?.updatedAt ?: 0)) out[c.id] = id to c
            }
            return out
        }

        /** A phone chat as a row of the list. */
        fun summary(c: PhoneChat): SessionSummary = SessionSummary(
            id = c.id,
            title = c.title,
            updatedAt = c.updatedAt,
            modelId = c.modelId,
            lastReplyText = c.messages.lastOrNull { it.role == "assistant" && it.text.isNotBlank() }?.text,
            firstUserText = c.messages.firstOrNull { it.role == "user" }?.text,
            archived = false,
            parentSessionId = null,
            taskId = null,
            trainingRunId = null,
            providerId = c.providerId,
            exchangeCount = c.messages.count { it.role == "user" }.toLong(),
        )
    }
}
