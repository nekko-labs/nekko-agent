package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * The computer's suggested next message for a chat (`chat:suggest`), shown as the message box's
 * placeholder once a reply has finished (the desktop's `ghostSuggestion`). It belongs to one
 * message: [messageId] is the last message of the chat when it was asked for, and it is dropped
 * once the chat is busy again or ends in another message.
 */
data class ChatSuggestion(val next: String, val options: List<String>, val messageId: String) {
    /** Still worth showing: the chat is idle and its last message is the one this was asked for. */
    fun isCurrent(running: Boolean, lastMessageId: String?): Boolean = !running && lastMessageId == messageId

    companion object {
        /** The computer's reply `{ next: string|null, options: [string] }`, pinned to [messageId]; null for no suggestion. */
        fun parse(reply: JsonElement?, messageId: String): ChatSuggestion? {
            val o = reply.obj() ?: return null
            val next = (o["next"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val options = o["options"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.trim()?.takeIf { s -> s.isNotEmpty() } }.orEmpty()
            return ChatSuggestion(next, options, messageId)
        }

        /**
         * Whether to ask: a turn has just ended (running, then idle) on an assistant message, with the
         * computer reachable, in a live chat (not an image chat, nor a saved read-only copy), as on the desktop.
         */
        fun shouldAsk(
            wasRunning: Boolean,
            running: Boolean,
            lastIsAssistant: Boolean,
            online: Boolean,
            chatType: String?,
            savedCopy: Boolean,
        ): Boolean = wasRunning && !running && lastIsAssistant && online && !savedCopy && chatType != "image"
    }
}

/** What a New chat starts: an ordinary agent, a picture or a video (the + menu's create rows, as on the desktop). */
enum class NewChatKind(val wire: String, val chatType: String?) {
    AGENT("agent", null),
    PHOTO("photo", "image"),
    VIDEO("video", "video"),
    VOICE("voice", "voice"),
    ;

    /** Pictures and videos are made on a paired computer: nothing is queued for later. */
    val needsComputer: Boolean get() = this != AGENT

    companion object {
        /** A saved or passed kind; anything unknown (or an older draft with none) is an ordinary agent. */
        fun parse(wire: String?): NewChatKind = entries.firstOrNull { it.wire == wire } ?: AGENT

        /** The kind of an open chat, by the computer's `chatType`. */
        fun ofChatType(chatType: String?): NewChatKind = entries.firstOrNull { it.chatType != null && it.chatType == chatType } ?: AGENT
    }
}
