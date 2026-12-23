package com.nekko.android

import com.nekko.android.data.ComputersRepository
import com.nekko.protocol.Channels
import com.nekko.protocol.Events
import com.nekko.protocol.LimitLine
import com.nekko.protocol.PairingLink
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.assertEquals
import org.junit.Test

/** One reading of a provider's models and limits, shared by the chip, the limit line and the picker (the iPhone's ProviderWatchTests). */
@OptIn(ExperimentalCoroutinesApi::class)
class ProviderWatchTest {
    private var used = 40.0
    private var listFails = false
    private val remotes = FakeRemotes { c ->
        when (c.channel) {
            Channels.MODELS_LIST -> if (listFails) error("off") else buildJsonArray { add(buildJsonObject { put("id", "opus"); put("providerId", "claude"); put("name", "Opus 5.5") }) }
            Channels.LIMITS_GET -> buildJsonObject {
                putJsonArray("windows") { add(buildJsonObject { put("id", "week"); put("label", "Week"); put("usedPercent", used); put("status", "allowed") }) }
            }
            else -> FakeRemotes.defaultAnswer(c)
        }
    }

    private suspend fun TestScope.repo() = ComputersRepository(
        store = FakeStore(), remotes = remotes, scope = backgroundScope, deviceName = { "Pixel Test" },
        deriveKey = { _, _ -> ByteArray(32) { 7 } }, now = { testScheduler.currentTime },
    ).also {
        it.pair(PairingLink("wss://r", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", hostKey = "11".repeat(32)))
        remotes.last.goOnline()
        runCurrent()
    }

    private fun reads(channel: String) = remotes.last.channels().count { it == channel }
    private fun updated() = remotes.last.events.tryEmit(Events.LIMITS_UPDATED to buildJsonObject { put("tokenKey", "x") })

    @Test
    fun `two views share one read and the name arrives without the picker`() = runTest {
        val repo = repo()
        repeat(2) { backgroundScope.launch { repo.watchProvider("claude") } }
        runCurrent()
        assertEquals("Opus 5.5", repo.state.value.models["claude"]?.single()?.name)
        assertEquals(40, LimitLine.tightest(repo.state.value.limits["claude"])?.percent)
        assertEquals(1, reads(Channels.LIMITS_GET))
        repeat(5) { updated() }
        advanceTimeBy(9_000)
        assertEquals("a burst of updates inside the interval asks nothing more", 1, reads(Channels.LIMITS_GET))
    }

    @Test
    fun `an update reads once while shown and never after`() = runTest {
        val repo = repo()
        val watching = backgroundScope.launch { repo.watchProvider("claude") }
        runCurrent()
        used = 90.0
        repeat(5) { updated() }
        advanceTimeBy(11_000)
        assertEquals(LimitLine.Level.NEAR, LimitLine.tightest(repo.state.value.limits["claude"])?.level)
        assertEquals(2, reads(Channels.LIMITS_GET))
        watching.cancel()
        runCurrent()
        updated()
        advanceTimeBy(11_000)
        assertEquals("nothing on screen, nothing asked", 2, reads(Channels.LIMITS_GET))
    }

    @Test
    fun `a model list that did not come is asked for again`() = runTest {
        listFails = true
        val repo = repo()
        backgroundScope.launch { repo.watchProvider("claude") }
        runCurrent()
        assertEquals(null, repo.state.value.models["claude"])
        listFails = false
        advanceTimeBy(31_000)
        assertEquals("Opus 5.5", repo.state.value.models["claude"]?.single()?.name)
    }
}
