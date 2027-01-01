package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The phone's own copy of one computer's chat list, kept while *Keep the chat
 * list when offline* is on (the default since OF-9). The same shape
 * as the iPhone app's `SavedChatList`: each visible chat's id, title, times,
 * folder, manual order, pin and synced-copy marker, plus the folder and repository names. Never replies, first
 * messages, models or anything a chat contains.
 */
data class SavedChatList(val savedAt: Long, val summaries: List<SessionSummary>, val folders: List<WorkspaceFolder>) {
    fun json(): JsonElement = buildJsonObject {
        put("v", VERSION)
        put("savedAt", savedAt)
        put("chats", JsonArray(summaries.map { s ->
            buildJsonObject {
                put("id", s.id)
                put("title", s.title)
                put("updatedAt", s.updatedAt)
                s.workspaceId?.let { put("workspaceId", it) }
                s.archivedAt?.let { put("archivedAt", it) }
                s.order?.let { put("order", JsonPrimitive(it)) }
                if (s.pinned) put("pinned", true)
                if (s.activeWatchCount > 0) put("activeWatchCount", s.activeWatchCount)
                if (s.backgroundWatchCount > 0) put("backgroundWatchCount", s.backgroundWatchCount)
                s.chatType?.let { put("chatType", it) }
                if (s.isSyncedCopy) put("home", buildJsonObject { put("deviceId", s.homeDeviceId) })
            }
        }))
        put("folders", buildJsonArray {
            folders.forEach { f -> add(buildJsonObject {
                put("id", f.id)
                put("name", f.name)
                f.repo?.let { r -> put("repo", buildJsonObject { put("provider", r.provider); put("fullName", r.fullName) }) }
            }) }
        })
    }

    companion object {
        /** Optional fields (such as home) are compatible with v1; incompatible shapes need a new version. */
        const val VERSION = 1L

        fun from(e: JsonElement?): SavedChatList? {
            val o = e.obj() ?: return null
            if (o.long("v") != VERSION) return null
            val savedAt = o.long("savedAt") ?: return null
            return SavedChatList(savedAt, SessionSummary.visible(o["chats"]), WorkspaceFolder.list(o["folders"]))
        }
    }
}
