package com.nekko.android

import com.nekko.android.data.PhonePrefs
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundReturnTest {
    private val store = MapPrefStore()
    private var time = 42_000L
    private fun router() = BackgroundReturn(PhonePrefs(store)) { time }

    @Test fun firstLaunchAndShortReturnsLeaveNavigationAlone() {
        val route = router()
        assertFalse(route.shouldOpenNewChat(false))
        route.stopped(false)
        time += 599_999
        assertFalse(route.shouldOpenNewChat(false))
        time++
        assertFalse(route.shouldOpenNewChat(false))
    }

    @Test fun coldProcessAtExactlyTenMinutesOpensOnce() {
        router().stopped(false)
        time += 600_000
        assertTrue(router().shouldOpenNewChat(false))
        assertFalse(router().shouldOpenNewChat(false))
    }

    @Test fun explicitRouteConsumesExpiredReturn() {
        router().stopped(false)
        time += 900_000
        assertFalse(router().shouldOpenNewChat(true))
        assertFalse(router().shouldOpenNewChat(false))
    }

    @Test fun foldRecreationDoesNotStartAnAwayInterval() {
        router().stopped(changingConfiguration = true)
        time += 900_000
        assertFalse(router().shouldOpenNewChat(false))
    }
}
