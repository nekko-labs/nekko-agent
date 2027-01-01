package com.nekko.android

import android.Manifest
import android.app.NotificationManager
import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.PhoneEvent
import com.nekko.android.connection.EventNotice
import com.nekko.android.connection.Notices
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.ui.settings.ConnectionSection
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.E2E
import com.nekko.protocol.RunnerAlert
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Notify me about (the iPhone's IO-30) on Android: the three switches and *Send a test
 * notification* in Settings → Connection, and a needs-you notification taken down by the
 * relay's `dismiss` for its chat's tag while a finished one stays. Screenshots under `evidence/`.
 */
@RunWith(AndroidJUnit4::class)
class NotificationControlsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app get() = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val device = InstrumentationRegistry.getArguments().getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    /** The chats' notifications (not the group summary Android adds on its own). */
    private fun chatTags() = manager.activeNotifications.mapNotNull { it.tag }.filter { it.startsWith("chat:") || it == Notices.TAG_ENDED }.toSet()

    @Before fun allow() {
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        manager.cancelAll()
    }

    @Test fun switchesAndTestNotification() {
        val prefs = PhonePrefs(object : PrefStore {
            val map = HashMap<String, String>()
            override fun getString(name: String) = map[name]
            override fun putString(name: String, value: String?) { if (value == null) map.remove(name) else map[name] = value }
        })
        Notices.migrate(prefs)
        prefs.set(Notices.FINISHED, false)
        val deps = SettingsDeps(app.computers, app.themePrefs, prefs, open = {})
        compose.setContent { NekkoTheme(dark = false) { Column(Modifier.verticalScroll(rememberScrollState())) { ConnectionSection(deps) } } }
        compose.onNodeWithTag("settings.testNotification").performScrollTo().performClick()
        compose.waitUntil(5_000) { manager.activeNotifications.any { it.tag == Notices.TAG_TEST } }
        settle()
        shot("1-settings")
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar expand-notifications").close()
        Thread.sleep(1_500)
        shot("2-test-in-shade")
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar collapse").close()
    }

    @Test fun dismissTakesDownTheNeedsYouNotificationOnly() {
        val notices = app.connection.notices
        notices.post(EventNotice.of("s1", PhoneEvent.APPROVAL, "Deploy", "Studio Mac", hideContent = false, callId = "call-1"))
        notices.post(EventNotice.of("s2", PhoneEvent.FINISHED, "Notes", "Studio Mac", hideContent = false))
        Thread.sleep(500)
        assertEquals(setOf(EventNotice.tag("s1"), Notices.TAG_ENDED), chatTags())

        // A tag nobody has, and the finished chat's: nothing goes.
        notices.dismissNeedsYou(E2E.activityTag("other"))
        notices.dismissNeedsYou(E2E.activityTag("s2"))
        Thread.sleep(300)
        assertEquals(2, chatTags().size)

        notices.dismissNeedsYou(E2E.activityTag("s1"))
        Thread.sleep(500)
        val left = chatTags()
        assertTrue("$left", EventNotice.tag("s1") !in left && Notices.TAG_ENDED in left)
        manager.cancelAll()
    }

    @Test fun finishedChatsShareOneNotificationThatCountsThem() {
        val notices = app.connection.notices
        notices.clearEnded()
        fun end(id: String, event: PhoneEvent = PhoneEvent.FINISHED) = notices.post(EventNotice.of(id, event, "Chat $id", "Studio Mac", hideContent = false))
        fun shown() = manager.activeNotifications.filter { it.tag == Notices.TAG_ENDED }.map { it.notification.extras.getCharSequence("android.title").toString() }
        end("a")
        Thread.sleep(500)
        assertEquals(listOf(app.getString(R.string.chat_notice_reply_ready)), shown())
        repeat(7) { end("b$it") }
        end("a")
        end("c", PhoneEvent.FAILED)
        Thread.sleep(1_000)
        assertEquals(listOf(app.getString(R.string.chat_notice_ended_both, 8, 1)), shown())
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar expand-notifications").close()
        Thread.sleep(1_500)
        shot("3-finished-chats")
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar collapse").close()
        notices.clearEnded()
        end("d")
        Thread.sleep(500)
        assertEquals("opening the app starts the count again", listOf(app.getString(R.string.chat_notice_reply_ready)), shown())
        manager.cancelAll()
    }

    @Test fun aRunnerAlertFromSeveralMacsShowsOnce() {
        val notices = app.connection.notices
        val alert = RunnerAlert("offline:o1/d2", "A Mac went offline mid-job", "Office mini went offline while running a CI job.")
        notices.postRunner("mac-1", alert, hideContent = false)
        notices.postRunner("mac-2", alert, hideContent = false)
        notices.postRunner("mac-1", RunnerAlert("error:o1/d2/office", "A CI runner needs attention", "CI runner office stopped with an error."), hideContent = true)
        Thread.sleep(500)
        val runners = manager.activeNotifications.filter { it.tag?.startsWith("runner:") == true }
        assertEquals(setOf("runner:${alert.tag}", "runner:${RunnerAlert.tag("error:o1/d2/office")}"), runners.map { it.tag }.toSet())
        // The app lock keeps the Mac's name off the notification.
        val locked = runners.first { it.tag != "runner:${alert.tag}" }.notification.extras.getCharSequence("android.text").toString()
        assertEquals(app.getString(R.string.chat_notice_runner_text), locked)
        // Rows posted a moment ago are still animating in after the usual 1.5 s.
        Thread.sleep(2_000)
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar expand-notifications").close()
        Thread.sleep(4_000)
        shot("3-runner-in-shade")
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar collapse").close()
        manager.cancelAll()
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(700)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        var shot: Bitmap? = null
        for (i in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot for $name")
        val dir = File(app.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "notify-$name-$device.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
