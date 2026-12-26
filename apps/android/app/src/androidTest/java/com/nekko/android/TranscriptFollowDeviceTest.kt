package com.nekko.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.chat.rememberTranscriptFollow
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Following the end of a chat has to come to rest, however little room the cards under it leave (#5683). */
@RunWith(AndroidJUnit4::class)
class TranscriptFollowDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var room by mutableStateOf(400.dp)
    private var reply by mutableStateOf(300.dp)
    private val list = LazyListState()

    @Test fun restsWhenTheRoomIsSmallerThanItsPadding() {
        show()
        compose.waitForIdle()
        assertFalse(list.canScrollForward)

        // An approval card over the keyboard on a small screen: less room than the list's own padding,
        // where the end can never be reached. This never went idle.
        compose.runOnIdle { room = 60.dp }
        compose.waitForIdle()
        assertTrue("the case under test: the end is out of reach", list.canScrollForward)

        // The card goes and the reply grows: it follows again, to the end.
        compose.runOnIdle { room = 400.dp }
        compose.waitForIdle()
        assertFalse(list.canScrollForward)
        for (tall in listOf(500, 900, 1300)) {
            compose.runOnIdle { reply = tall.dp }
            compose.waitForIdle()
            assertFalse("follows a reply $tall dp tall", list.canScrollForward)
        }
    }

    private fun show() = compose.setContent {
        val follow = rememberTranscriptFollow(list, enabled = true)
        Box(Modifier.fillMaxWidth().height(room)) {
            LazyColumn(state = list, contentPadding = PaddingValues(top = 48.dp, bottom = 40.dp)) {
                items(12) { Box(Modifier.fillMaxWidth().height(80.dp)) }
                item(key = "reply") { Box(Modifier.fillMaxWidth().height(reply)) }
                // The chat's own last row is its footer, usually empty.
                item(key = "footer") { Box(Modifier.fillMaxWidth().height(0.dp)) }
            }
        }
    }
}
