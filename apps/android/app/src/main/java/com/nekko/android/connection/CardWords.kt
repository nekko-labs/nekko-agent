package com.nekko.android.connection

import android.content.Context
import com.nekko.android.R
import com.nekko.protocol.LiveCardState
import com.nekko.protocol.LiveChat
import com.nekko.protocol.LiveChatState
import com.nekko.protocol.LiveHeadline
import com.nekko.protocol.LiveLevel

/**
 * What the Lock Screen card says, as [Notices.keepAlive] sets it and the
 * Settings preview draws it, so the two cannot drift: the same headline, in the
 * same order, as the iPhone's Live Activity (`LiveCardView`).
 */
data class CardWords(
    val title: String,
    val line: String,
    /** How many still work or have finished; empty when the lines above say it all. */
    val footer: String,
    /** The one button, only while something waits for the user. */
    val action: String?,
    /** The chat a tap opens; null opens the chat list. */
    val chatId: String?,
) {
    companion object {
        /** A name longer than this would push the headline off a notification's title. */
        private const val NAME = 28

        fun of(context: Context, card: LiveCardState, level: LiveLevel, now: Double): CardWords {
            fun s(id: Int, vararg args: Any) = context.getString(id, *args)
            val headline = card.headline(now)
            val chat = headline.chat
            val name = chat?.title?.takeIf { it.isNotEmpty() && level != LiveLevel.MINIMAL }
                ?.let { if (it.length > NAME) it.take(NAME - 1).trimEnd() + "…" else it }
            val working = card.count(LiveChatState.WORKING)
            val done = card.count(LiveChatState.DONE)
            val failed = card.count(LiveChatState.FAILED)
            val watching = card.count(LiveChatState.WATCHING)
            val stillWorking = if (working > 0) s(R.string.card_still_working, working) else ""
            val finished = if (done > 0) s(R.string.card_done_count, done) else ""

            /** One chat is the title; of several, the first is named with what it does. */
            fun going(n: Int): String {
                if (chat == null || level == LiveLevel.MINIMAL) return s(R.string.card_open_to_see)
                val step = words(context, chat)
                return listOfNotNull(name.takeIf { n > 1 }, step).joinToString(" · ")
            }
            return when (headline.kind) {
                LiveHeadline.Kind.NEEDS_YOU -> CardWords(
                    title = when {
                        name == null -> s(R.string.card_needs_you)
                        chat.callId == null && chat.step.isNotEmpty() && chat.step != LiveCards.generic(LiveChatState.NEEDS_YOU) -> s(R.string.card_question_named, name)
                        else -> s(R.string.card_needs_you_named, name)
                    },
                    line = when {
                        chat == null || level == LiveLevel.MINIMAL -> s(R.string.card_open_to_answer)
                        chat.callId != null -> request(context, chat.step)
                        chat.step.isEmpty() || chat.step == LiveCards.generic(LiveChatState.NEEDS_YOU) -> s(R.string.card_waiting_answer)
                        else -> chat.step
                    },
                    footer = stillWorking,
                    action = when {
                        chat == null || level == LiveLevel.MINIMAL -> s(R.string.card_open)
                        chat.callId != null -> s(R.string.card_review)
                        else -> s(R.string.card_answer)
                    },
                    chatId = chat?.id,
                )
                LiveHeadline.Kind.FAILED -> CardWords(
                    if (name != null) s(R.string.card_stopped_named, name) else s(R.string.card_stopped),
                    s(R.string.card_error_line), join(stillWorking, finished), null, chat?.id,
                )
                LiveHeadline.Kind.WORKING -> CardWords(
                    if (working == 1) name ?: s(R.string.card_working_one) else s(R.string.card_working, working),
                    going(working), join(reply(chat, level), finished), null, chat?.id,
                )
                LiveHeadline.Kind.WATCHING -> CardWords(
                    if (watching == 1) name ?: s(R.string.card_watching_one) else s(R.string.card_watching, watching),
                    going(watching), join(reply(chat, level), finished), null, chat?.id,
                )
                LiveHeadline.Kind.ALL_DONE -> CardWords(
                    s(R.string.card_all_done),
                    listOfNotNull(
                        s(R.string.card_finished_count, done).takeIf { done > 0 },
                        s(R.string.card_failed_count, failed).takeIf { failed > 0 },
                    ).joinToString(", "),
                    "", null, null,
                )
                LiveHeadline.Kind.NONE -> CardWords(s(R.string.app_name), "", "", null, null)
            }
        }

        private fun join(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(" · ")

        private fun reply(chat: LiveChat?, level: LiveLevel) = chat?.reply.orEmpty().takeIf { level == LiveLevel.DETAILED }.orEmpty()

        /** What kind of action waits, from its verb: never the command. */
        private fun request(context: Context, verb: String): String = when (verb) {
            // The engine sends complete actions for Web Tasks, not tool names.
            "Start a web task", "Spend money", "Type a password", "Send or post", "Delete or cancel",
            "Run a script in a page", "Use another site", "Save a file", "Sign in on your computer" -> verb
            "Run" -> context.getString(R.string.card_wants_run)
            "Write", "Edit" -> context.getString(R.string.card_wants_file)
            "Fetch" -> context.getString(R.string.card_wants_web)
            "Delegate" -> context.getString(R.string.card_wants_agent)
            "" -> context.getString(R.string.card_wants_approval)
            else -> context.getString(R.string.card_wants_tool, verb)
        }

        /** The generic line for a state in the phone's language. */
        private fun generic(context: Context, state: LiveChatState): String = context.getString(
            when (state) {
                LiveChatState.NEEDS_YOU -> R.string.chat_card_needs_you
                LiveChatState.WORKING -> R.string.chat_card_working
                LiveChatState.WATCHING -> R.string.chat_card_watching
                LiveChatState.DONE -> R.string.chat_card_done
                LiveChatState.FAILED -> R.string.chat_card_failed
            },
        )

        /** A step in the phone's language when it is one of [LiveCards]' own words; a tool label stays as it is. */
        private fun words(context: Context, chat: LiveChat): String = when (chat.step) {
            "" -> generic(context, chat.state)
            "Writing…" -> context.getString(R.string.chat_card_writing)
            "Thinking…" -> context.getString(R.string.chat_card_thinking)
            "Compacting context" -> context.getString(R.string.chat_compacting)
            else -> LiveChatState.entries.firstOrNull { LiveCards.generic(it) == chat.step }?.let { generic(context, it) } ?: chat.step
        }
    }
}
