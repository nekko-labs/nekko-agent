package com.nekko.android

import android.app.Notification
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.connection.KeepAlive
import com.nekko.android.connection.Notices
import com.nekko.protocol.LiveCardState
import com.nekko.protocol.LiveChat
import com.nekko.protocol.LiveChatState
import com.nekko.protocol.LiveLevel
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Constructs only. Never posts, launches an activity, or asks for permission on a user device. */
@RunWith(AndroidJUnit4::class)
class StatusDashboardNotificationTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val now = 1_000.0
    private val approval = LiveChat("a", "Ship the", LiveChatState.NEEDS_YOU, step = "Run", callId = "call", title = "Ship the release", reply = "private-reply")
    private val question = LiveChat("q", "Docs", LiveChatState.NEEDS_YOU, step = "Which platform?", title = "Docs")
    private fun working(id: String, title: String) = LiveChat(id, title, LiveChatState.WORKING, step = "Edit app.ts", title = title)
    private val done = LiveChat("d", "Old", LiveChatState.DONE, finishedAt = 990.0, title = "Old")

    private fun post(level: LiveLevel, vararg chats: LiveChat, fresh: Boolean = true) =
        Notices(context).keepAlive(KeepAlive.status(5, "Fixture Mac", fresh = fresh), LiveCardState(chats.toList(), chats.firstOrNull()?.id), level, now)

    private fun Notification.title() = extras.getCharSequence(Notification.EXTRA_TITLE).toString()
    private fun Notification.line() = extras.getCharSequence(Notification.EXTRA_TEXT).toString()
    private fun Notification.expanded() = extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString()
    private fun Notification.buttons() = actions.orEmpty().map { it.title.toString() }

    @Test fun webTaskActionsStandAlone() {
        for (step in listOf(
            "Start a web task", "Spend money", "Type a password", "Send or post", "Delete or cancel",
            "Run a script in a page", "Use another site", "Save a file", "Sign in on your computer",
        )) {
            assertEquals(step, post(LiveLevel.STANDARD, approval.copy(step = step)).line())
        }
        assertEquals(context.getString(R.string.card_wants_tool, "Custom"), post(LiveLevel.STANDARD, approval.copy(step = "Custom")).line())
    }

    @Test fun oneHeadlineInOrder() {
        val a = post(LiveLevel.STANDARD, approval, working("w", "Login"), done)
        assertEquals(listOf("Ship the release needs you", "Wants to run a command"), listOf(a.title(), a.line()))
        assertEquals("Wants to run a command\n1 still working", a.expanded())
        assertEquals(listOf("Review"), a.buttons())
        val q = post(LiveLevel.STANDARD, question)
        assertEquals(listOf("Docs has a question", "Which platform?"), listOf(q.title(), q.line()))
        assertEquals(listOf("Answer"), q.buttons())
        val stopped = LiveChat("f", "Checks", LiveChatState.FAILED, finishedAt = 990.0, title = "Checks")
        assertEquals("Checks stopped", post(LiveLevel.STANDARD, stopped, working("w", "Login")).title())
        assertEquals("Login", post(LiveLevel.STANDARD, stopped.copy(seen = true), working("w", "Login")).title())
        val two = post(LiveLevel.STANDARD, working("w", "Login"), working("b", "Billing"), done)
        assertEquals(listOf("2 chats working", "Login · Edit app.ts"), listOf(two.title(), two.line()))
        assertTrue(two.expanded().endsWith("\n1 done"))
        assertEquals(emptyList<String>(), two.buttons())
        assertEquals("All done", post(LiveLevel.STANDARD, done).title())
    }

    @Test fun aHiddenLockScreenGetsNoNames() {
        for (level in listOf(LiveLevel.STANDARD, LiveLevel.DETAILED)) {
            val n = post(level, approval, working("w", "Login"))
            assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
            assertEquals("A chat needs you", n.publicVersion.title())
            assertFalse(n.publicVersion.extras.toString().contains("Ship the"))
        }
        val minimal = post(LiveLevel.MINIMAL, approval, working("w", "Login"))
        assertEquals(Notification.VISIBILITY_PUBLIC, minimal.visibility)
        assertEquals(listOf("Open"), minimal.buttons())
        for (secret in listOf("Ship the", "command", "private-reply", "Login")) assertFalse(secret, minimal.extras.toString().contains(secret))
    }

    @Test fun staleIsHonest() {
        val n = post(LiveLevel.MINIMAL, working("w", "Login"), fresh = false)
        assertTrue(n.line().startsWith("Offline or stale"))
        assertTrue(n.expanded().startsWith("Offline or stale"))
    }
}
