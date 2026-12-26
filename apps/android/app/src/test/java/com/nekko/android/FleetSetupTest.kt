package com.nekko.android

import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.ComputersState
import com.nekko.android.data.FleetSetupComputer.State
import com.nekko.android.data.FleetSetupShown
import com.nekko.android.data.RemoteFactory
import com.nekko.android.data.fleetSetupComputers
import com.nekko.android.data.offersFleetSetup
import com.nekko.android.data.openFleetSetup
import com.nekko.protocol.Channels
import com.nekko.protocol.PairingLink
import com.nekko.protocol.PcSettings
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.WireJson
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** *Set up now on my computer* (#5794): which computers can open Fleet setup, and asking one to. */
@OptIn(ExperimentalCoroutinesApi::class)
class FleetSetupTest {
    private val hostKeys = mapOf("aaaa" to TEST_HOST_KEY, "bbbb" to "BE4Fn5F4K5mkw+MBYHvdQT/kC5NZN9rHpVgZBu5TJjT8ZDQi5gfJoAAZUNSiXhFQAHF+CVRUTY3F9l4HofyGWbA=")
    private fun link(room: String) = PairingLink("wss://relay.example.dev", room, "00112233445566778899aabbccddeeff", hostKey = hostKeys.getValue(room))

    @Test
    fun `lists who is there, and opens setup on the computer picked without switching to it`() = runTest {
        val created = CopyOnWriteArrayList<FakeRemote>()
        var answer: () -> JsonElement = { WireJson.parseToJsonElement("""{"shown":"window"}""") }
        var n = 0
        val repo = ComputersRepository(
            store = FakeStore(),
            remotes = RemoteFactory { config, _ ->
                FakeRemote(config) { c ->
                    when (c.channel) {
                        Channels.ACTIVITY_STATE -> WireJson.parseToJsonElement("""{"userActive":${config.room == "aaaa"},"chatActive":false,"headless":false,"strain":[]}""")
                        Channels.FLEET_OPEN_SETUP -> answer()
                        else -> FakeRemotes.defaultAnswer(c)
                    }
                }.also { created += it }
            },
            scope = backgroundScope,
            deviceName = { "Pixel Test" },
            deriveKey = { _, _ -> ByteArray(32) },
            newId = { "id-${++n}" },
            now = { 1_000L },
            stayConnected = true,
        )
        val a = repo.pair(link("aaaa"))
        val b = repo.pair(link("bbbb"))
        runCurrent()
        assertTrue("nothing is connected", repo.fleetSetupComputers().none { it.ready })
        created.forEach { it.goOnline() }
        runCurrent()
        assertEquals(mapOf(a to State.IN_USE, b to State.FREE), repo.fleetSetupComputers().associate { it.computer.id to it.state })

        repo.connect(b)
        runCurrent()
        assertEquals(FleetSetupShown.WINDOW, repo.openFleetSetup(a))
        val asked = created.flatMap { r -> r.calls.filter { it.channel == Channels.FLEET_OPEN_SETUP }.map { r.config.room to it.args } }
        assertEquals("asked over its own link, with nothing", listOf("aaaa" to emptyList<JsonElement>()), asked)
        assertEquals("the active computer stays", b, repo.state.value.activeId)

        answer = { WireJson.parseToJsonElement("""{"shown":"notice"}""") }
        assertEquals(FleetSetupShown.NOTICE, repo.openFleetSetup(a))
        // Never "open" when the computer didn't say so.
        answer = { WireJson.parseToJsonElement("{}") }
        assertTrue(runCatching { repo.openFleetSetup(a) }.exceptionOrNull() is RelayException)
        // An older computer refuses the channel: said in words, and the code is kept for its row.
        answer = { throw RelayException("Not allowed", PhoneRefusal("channel-denied", Channels.FLEET_OPEN_SETUP)) }
        val refused = runCatching { repo.openFleetSetup(a) }.exceptionOrNull() as RelayException
        assertEquals("channel-denied", refused.refusal?.code)
        assertTrue(refused.message.orEmpty(), refused.message.orEmpty().contains("Update Nekko Agent"))
    }

    @Test
    fun `offered only where the computer shows Fleet`() {
        val on = PcSettings.from(WireJson.parseToJsonElement("""{"experimental":{"fleet":true}}"""))
        assertTrue(offersFleetSetup(ComputersState(pcSettings = on)))
        assertFalse(offersFleetSetup(ComputersState(pcSettings = PcSettings.from(WireJson.parseToJsonElement("{}")))))
        assertFalse(offersFleetSetup(ComputersState()))
    }
}
