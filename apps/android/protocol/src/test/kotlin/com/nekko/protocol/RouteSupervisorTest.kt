package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** AN-28: which address of a computer's relay to dial. Ported from the iPhone's RouteSupervisorTests. */
class RouteSupervisorTest {
    @Test fun hostedRelayBranding() {
        assertTrue(RelayRoute.isNekkoRelay("wss://nekko-agent-relay.fly.dev/room"))
        assertTrue(RelayRoute.isNekkoRelay("wss://RELAY.NEKKOAGENT.COM:443"))
        assertFalse(RelayRoute.isNekkoRelay("wss://relay.example.com"))
        assertFalse(RelayRoute.isNekkoRelay("wss://studio.ts.net"))
        assertFalse(RelayRoute.isNekkoRelay("ws://relay.nekkoagent.com"))
    }

    private val lan = "ws://192.168.1.20:4400"
    private val tailnet = "ws://studio.tail1234.ts.net:4400"
    private val hosted = "wss://relay.example.com"
    private val t0 = 1_000_000_000L
    private val rules = RouteRules(successesToReturn = 3, failureCooldownMs = 60_000, minDwellMs = 30_000)

    private fun s(vararg routes: String, rules: RouteRules = this.rules, path: NetworkPath = NetworkPath.UNKNOWN) =
        RouteSupervisor(routes.toList(), rules, path, t0)

    @Test fun `every route kind matches the shared golden`() {
        val f = File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "crates/nekko-remote/tests/golden/relay-route.json")
        val cases = Json.parseToJsonElement(f.readText()).jsonArray
        assertTrue(cases.size > 10)
        for (c in cases) {
            val url = c.jsonObject["url"]!!.jsonPrimitive.content
            assertEquals(url, c.jsonObject["route"]!!.jsonPrimitive.content, RelayRoute.of(url).name.lowercase())
        }
    }

    @Test fun `orders the LAN first, then the tailnet, then the internet`() {
        assertEquals(listOf(lan, tailnet, hosted), RouteSupervisor.order(listOf(hosted, tailnet, lan, tailnet)))
        assertEquals(listOf(tailnet, "ws://100.101.102.103:4400"), RouteSupervisor.order(listOf(tailnet, "ws://100.101.102.103:4400")))
        assertEquals(lan, s(tailnet, lan).url)
    }

    @Test fun `one route never moves or cools`() {
        val s = s(tailnet)
        assertFalse(s.hasAlternatives)
        assertFalse(s.fallbackExists)
        assertFalse(s.failed(t0).changed)
        assertEquals(tailnet, s.routeToDial(t0))
        assertTrue(s.onBest)
    }

    @Test fun `a failure moves down at once and cools the route down`() {
        val s = s(tailnet, lan)
        assertTrue("the LAN dial gets the short open timeout", s.fallbackExists)
        assertEquals(RouteSupervisor.Failover(changed = true, ready = true), s.failed(t0))
        assertEquals(tailnet, s.url)
        assertFalse("the last resort keeps the transport's own timeout", s.fallbackExists)
        // The LAN is cooling: nothing to probe yet.
        assertNull(s.probeTarget(t0 + 59_000))
        assertEquals(0, s.probeTarget(t0 + 61_000))
        // The tailnet failing too goes back to the LAN, but it is still cooling: not at once.
        assertEquals(RouteSupervisor.Failover(changed = true, ready = false), s.failed(t0 + 1_000))
        assertEquals(lan, s.url)
    }

    @Test fun `moves back only after enough probes and the dwell`() {
        val s = s(tailnet, lan)
        s.failed(t0)
        val t = t0 + 61_000
        s.probed(0, true, t)
        s.probed(0, true, t)
        assertFalse("two successes are not enough", s.shouldMoveBack(t))
        s.probed(0, true, t)
        assertTrue(s.shouldMoveBack(t))
        // The dwell: just after a move, stay put however good the probes.
        val short = s(tailnet, lan, rules = rules.copy(failureCooldownMs = 1_000))
        short.failed(t0)
        val soon = t0 + 5_000
        repeat(5) { short.probed(0, true, soon) }
        assertFalse("30 s dwell", short.shouldMoveBack(soon))
        assertTrue(short.shouldMoveBack(t0 + 31_000))
        assertEquals(lan, short.moveBack(t0 + 31_000))
        assertTrue(short.onBest)
        val fresh = s(tailnet, lan)
        fresh.failed(t0)
        assertNull(fresh.probeTarget(t0))
    }

    @Test fun `a failed probe starts the count again and cools the route`() {
        val s = s(tailnet, lan, rules = rules.copy(minDwellMs = 0))
        s.failed(t0)
        val t = t0 + 61_000
        s.probed(0, true, t)
        s.probed(0, true, t)
        s.probed(0, false, t)
        assertNull("cooling again", s.probeTarget(t))
        val later = t + 61_000
        s.probed(0, true, later)
        s.probed(0, true, later)
        assertFalse(s.shouldMoveBack(later))
        s.probed(0, true, later)
        assertTrue(s.shouldMoveBack(later))
        // A probe of anything else is ignored.
        s.probed(1, false, later)
        assertTrue(s.shouldMoveBack(later))
    }

    @Test fun `cellular skips the LAN and a network change starts afresh`() {
        val s = s(tailnet, lan, path = NetworkPath.CELLULAR)
        assertEquals(tailnet, s.url)
        assertTrue(s.onBest)
        assertFalse("the LAN is no fallback on cellular", s.failed(t0).changed)
        // Back on Wi-Fi: the LAN first again.
        assertTrue(s.pathChanged(NetworkPath.LOCAL, t0))
        assertEquals(lan, s.url)
        // A failure on this Wi-Fi cools the LAN; joining another clears it.
        s.failed(t0)
        assertEquals(tailnet, s.url)
        assertTrue(s.pathChanged(NetworkPath.LOCAL, t0 + 1_000))
        assertEquals(lan, s.url)
        // Leaving Wi-Fi while on the LAN: the next dial takes the tailnet.
        s.pathChanged(NetworkPath.CELLULAR, t0 + 2_000)
        assertEquals(tailnet, s.routeToDial(t0 + 2_000))
    }

    @Test fun `a route the phone may not dial is kept but never chosen`() {
        val s = RouteSupervisor(listOf(tailnet, lan, hosted), rules, NetworkPath.LOCAL, t0, allowed = { !it.startsWith("ws://192.168.") })
        assertEquals(listOf(lan, tailnet, hosted), s.routes)
        assertEquals(tailnet, s.url)
        assertTrue("nothing better this phone may dial", s.onBest)
        assertNull(s.probeTarget(t0 + 120_000))
        assertTrue(s.hasAlternatives)
        assertEquals(RouteSupervisor.Failover(changed = true, ready = true), s.failed(t0))
        assertEquals(hosted, s.url)
        // The tailnet cools off first: back to it, never to the LAN.
        s.failed(t0 + 1_000)
        assertEquals(tailnet, s.url)
        assertTrue(s.pathChanged(NetworkPath.CELLULAR, t0 + 2_000).not())
        assertEquals(tailnet, s.routeToDial(t0 + 2_000))
    }

    @Test fun `the health check sits at the same address`() {
        assertEquals("http://studio.tail1234.ts.net:4400/healthz", HealthProber.healthUrl("ws://studio.tail1234.ts.net:4400/"))
        assertEquals("https://relay.example.com/healthz", HealthProber.healthUrl(" WSS://relay.example.com"))
        assertNull(HealthProber.healthUrl("http://relay.example.com"))
        assertEquals("http://192.168.1.20:4400/healthz", HealthProber.healthUrl("ws://192.168.1.20:4400"))
    }

    @Test fun `the relay fallback is the first internet route after the current one`() {
        val r = s(hosted, tailnet, lan)
        assertEquals(lan, r.url)
        assertEquals(hosted, r.relayFallback?.let { r.routes[it] })
        assertTrue(r.fallBackToRelay(t0))
        assertEquals(hosted, r.url)
        assertNull(r.relayFallback)
        assertFalse(r.fallBackToRelay(t0))
        // Nothing hosted: nothing to fall back to.
        assertNull(s(tailnet, lan).relayFallback)
        // The skipped routes don't cool down: a new network starts from the LAN again.
        val back = s(hosted, tailnet, lan)
        back.fallBackToRelay(t0)
        back.pathChanged(NetworkPath.LOCAL, t0)
        assertEquals(lan, back.url)
    }

    @Test fun `the presence URL is the relay's own with the room only`() {
        assertEquals("https://nekko-agent-relay.fly.dev/room-presence?room=ab%2Bcd", HttpRoomPresence.presenceUrl("wss://nekko-agent-relay.fly.dev", "ab+cd"))
        assertEquals("http://192.168.1.20:4400/room-presence?room=r1", HttpRoomPresence.presenceUrl("ws://192.168.1.20:4400/", "r1"))
        assertEquals("https://relay.example.com/room-presence?room=a%20b", HttpRoomPresence.presenceUrl("wss://relay.example.com//", "a b"))
        assertNull(HttpRoomPresence.presenceUrl("https://not-a-socket", "r1"))
        // Unlike the iPhone, never plain HTTP to the open internet (as for /healthz).
        assertNull(HttpRoomPresence.presenceUrl("ws://relay.example.com:4400", "r1"))
    }

    @Test fun `only a plain boolean from a 200 is a presence answer`() {
        assertEquals(true, HttpRoomPresence.parse(200, """{"online":true}"""))
        assertEquals(false, HttpRoomPresence.parse(200, """{"online":false}"""))
        assertNull(HttpRoomPresence.parse(401, """{"online":false}"""))
        assertNull("a relay without the route", HttpRoomPresence.parse(404, null))
        assertNull(HttpRoomPresence.parse(200, """{"online":"no"}"""))
        assertNull(HttpRoomPresence.parse(200, """{"online":"true"}"""))
        assertNull(HttpRoomPresence.parse(200, "not json"))
    }

    @Test fun `no plain http health check goes to the open internet`() {
        assertNull(HealthProber.healthUrl("ws://relay.example.com:4400"))
        assertNull(HealthProber.healthUrl("WS://8.8.8.8:4400"))
    }

    @Test fun `a refused route is left for good and none left says so`() {
        val sup = s(lan, tailnet)
        assertEquals(lan, sup.url)
        assertTrue(sup.refused(t0))
        assertEquals(tailnet, sup.url)
        assertFalse(sup.refused(t0 + 1))
    }

    @Test fun `route choice keeps the kinds it names, and all when none match`() {
        val all = listOf(tailnet, lan, hosted)
        assertEquals(all, RouteChoice.AUTO.filter(all))
        assertEquals(listOf(tailnet, lan), RouteChoice.DIRECT.filter(all))
        assertEquals(listOf(hosted), RouteChoice.CLOUD.filter(all))
        assertEquals(listOf(tailnet), RouteChoice.CLOUD.filter(listOf(tailnet)))
        assertEquals(listOf(hosted), RouteChoice.DIRECT.filter(listOf(hosted)))
        assertEquals(RouteChoice.AUTO, RouteChoice.parse(null))
        assertEquals(RouteChoice.CLOUD, RouteChoice.parse("cloud"))
        assertEquals(RouteChoice.DIRECT, RouteChoice.of(tailscale = true, cloud = false))
        assertEquals(RouteChoice.AUTO, RouteChoice.of(tailscale = true, cloud = true))
    }
}
