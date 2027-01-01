package com.nekko.android

import com.nekko.android.data.AllChats
import com.nekko.android.data.ChatListPrefs
import com.nekko.android.data.Computer
import com.nekko.android.data.ComputersState
import com.nekko.android.data.Peer
import com.nekko.protocol.Activity
import com.nekko.protocol.ChatPlace
import com.nekko.protocol.PhoneChat
import com.nekko.protocol.PhoneMessage
import com.nekko.protocol.RelayState
import com.nekko.protocol.SessionSummary
import com.nekko.protocol.WorkspaceFolder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** One chat list across every paired computer and this phone (#2108, the iPhone's #1665 and #1741). */
class AllChatsTest {
    private fun chat(id: String, at: Long = 1) = SessionSummary(id, id.uppercase(), at, null, null, null, false, null, null, null)
    private val computers = listOf(Computer("mac", "Studio Mac", "wss://r", 1), Computer("pc", "Office PC", "wss://r", 2), Computer("nas", "NAS", "wss://r", 3))
    private val state = ComputersState(
        computers = computers,
        // The PC is active: its chats come first, then the others in pairing order.
        activeId = "pc",
        conn = RelayState.ONLINE,
        summaries = listOf(chat("p1"), chat("shared")),
        activity = mapOf("p1" to Activity.RUNNING, "shared" to Activity.NEEDS_YOU),
        workspaces = listOf(WorkspaceFolder("w1", "App")),
        peers = mapOf(
            "mac" to Peer(conn = RelayState.ONLINE, summaries = listOf(chat("m1"), chat("shared")), subagents = mapOf("m1" to listOf(chat("m1-kid"))), activity = mapOf("m1" to Activity.NEEDS_YOU, "shared" to Activity.RUNNING),
                workspaces = listOf(WorkspaceFolder("w1", "App"), WorkspaceFolder("w2", "Docs"))),
            // Asleep: its saved list still shows, as on the iPhone.
            "nas" to Peer(conn = RelayState.OFFLINE, summaries = listOf(chat("n1")), savedAt = 5),
        ),
    )
    private val phoneChat = PhoneChat("phone:1", "Quick question", "anthropic", "claude-haiku-5-5", 1, 9,
        listOf(PhoneMessage("u", "user", "Hi", 1), PhoneMessage("a", "assistant", "Hello!", 2)))

    private fun of(filter: String? = null, phone: List<PhoneChat> = emptyList(), setUp: Boolean = false, running: Set<String> = emptySet()) =
        AllChats.of(state, phone, running, setUp, filter, "This phone")

    @Test fun `every computer's chats, the active one's first, then in pairing order`() {
        val all = of()
        assertEquals(listOf("p1", "shared", "m1", "n1"), all.chats.map { it.id })
        assertEquals("a chat two computers list belongs to the first", "pc", all.owners["shared"])
        assertEquals("mac", all.owners["m1"])
        assertEquals("nas", all.owners["n1"])
        assertEquals(Activity.NEEDS_YOU, all.activity["m1"])
        assertEquals("the first place to say wins", Activity.NEEDS_YOU, all.activity["shared"])
        assertEquals(listOf("w1", "w2"), all.folders.map { it.id })
        assertEquals(listOf("Studio Mac", "Office PC", "NAS"), all.places.map { it.name })
        assertEquals(all.places, all.shown)
        assertEquals("Studio Mac", all.place("m1")?.name)
        assertEquals(listOf(0x5b8defL, 0xa57cf0L, 0x2fb7b1L), all.places.map { it.color })
        // #2509: a chat's sub-agents come along, and open on their parent's computer.
        assertEquals(listOf("m1-kid"), all.subagents["m1"]?.map { it.id })
        assertEquals("mac", all.owners["m1-kid"])
    }

    @Test fun `the original replaces the active copy together with its owner and children`() {
        val copy = chat("shared").copy(title = "Stale copy", homeDeviceId = "sync-device")
        val original = chat("shared").copy(title = "Original")
        val mac = state.peers.getValue("mac")
        val s = state.copy(
            summaries = listOf(chat("p1"), copy),
            subagents = mapOf("shared" to listOf(chat("copy-child"))),
            peers = state.peers + ("mac" to mac.copy(
                summaries = listOf(chat("m1"), original),
                subagents = mac.subagents + ("shared" to listOf(chat("original-child"))),
                activity = mac.activity - "shared",
            )),
        )
        val all = AllChats.of(s, emptyList(), emptySet(), false, null, "This phone")
        assertEquals(listOf("p1", "m1", "shared", "n1"), all.chats.map { it.id })
        assertEquals(original, all.chats.single { it.id == "shared" })
        assertEquals("mac", all.owners["shared"])
        assertEquals("mac", s.chatOwner("shared"))
        assertNull(all.activity["shared"])
        assertEquals(listOf("original-child"), all.subagents["shared"]?.map { it.id })
        assertEquals("mac", all.owners["original-child"])
        assertNull(all.owners["copy-child"])
    }

    @Test fun `same-kind candidates keep active-first order and a lone copy keeps its listing host`() {
        assertEquals("pc", state.chatOwner("shared"))
        val copy = chat("shared").copy(homeDeviceId = "different-device")
        val mac = state.peers.getValue("mac").copy(summaries = listOf(copy.copy(title = "Peer copy")))
        val s = state.copy(summaries = listOf(copy), peers = state.peers + ("mac" to mac))
        assertEquals("pc", s.chatOwner("shared"))
        val lone = s.copy(summaries = emptyList())
        val all = AllChats.of(lone, emptyList(), emptySet(), false, null, "This phone")
        assertEquals("Peer copy", all.chats.single { it.id == "shared" }.title)
        assertEquals("mac", all.owners["shared"])
        assertEquals("mac", lone.chatOwner("shared"))
        assertNull(lone.chatOwner("not-listed"))
    }

    @Test fun `filtered to one place, the list holds only its chats`() {
        val mac = of(filter = "mac")
        assertEquals(listOf("m1", "shared"), mac.chats.map { it.id })
        assertEquals(listOf("mac"), mac.shown.map { it.id })
        assertEquals(3, mac.places.size)
        assertEquals("a place no longer paired shows every place", 3, of(filter = "gone").shown.size)
    }

    @Test fun `chats on this phone follow the computers', once it has a provider or a chat`() {
        assertEquals(3, of(setUp = false).places.size)
        assertEquals(ChatPlace.PHONE, of(setUp = true).places.last().id)
        val all = of(phone = listOf(phoneChat), running = setOf("phone:1"))
        assertEquals("phone:1", all.chats.last().id)
        assertEquals(ChatPlace.PHONE, all.owners["phone:1"])
        assertEquals(Activity.RUNNING, all.activity["phone:1"])
        val row = all.chats.last()
        assertEquals("Hello!", row.lastReplyText)
        assertEquals("Hi", row.firstUserText)
        assertEquals(1L, row.exchangeCount)
        assertEquals("This phone", all.place("phone:1")?.name)
        val phoneOnly = of(filter = ChatPlace.PHONE, phone = listOf(phoneChat))
        assertEquals(listOf("phone:1"), phoneOnly.chats.map { it.id })
        assertNull(phoneOnly.owners["p1"])
    }

    @Test fun `a newer copy replaces an offline original's saved state, as the original's row`() {
        // The phone last read the NAS mid-run; it finished, synced, and went to sleep. The Mac's copy is newer.
        val running = chat("n1", at = 5).copy(title = "Fix it", running = true)
        val older = chat("n2", at = 5).copy(running = true)
        val s = state.copy(peers = state.peers + mapOf(
            "nas" to Peer(conn = RelayState.OFFLINE, savedAt = 5, summaries = listOf(running, older),
                subagents = mapOf("n1" to listOf(chat("n1-kid", at = 5).copy(running = true))),
                activity = mapOf("n1" to Activity.RUNNING, "n1-kid" to Activity.RUNNING, "n2" to Activity.RUNNING)),
            "mac" to Peer(conn = RelayState.ONLINE, summaries = listOf(
                chat("n1", at = 9).copy(title = "Fixed it", homeDeviceId = "cloud-nas"),
                chat("n2", at = 3).copy(homeDeviceId = "cloud-nas"))),
        ))
        val all = AllChats.of(s, emptyList(), emptySet(), false, null, "This phone")
        val row = all.chats.single { it.id == "n1" }
        assertEquals("Fixed it", row.title)
        assertEquals(false, row.running)
        assertEquals("still the original's row", false, row.isSyncedCopy)
        assertEquals("it opens and answers on its own computer", "nas", all.owners["n1"])
        assertNull(all.activity["n1"])
        assertNull("its sub-agents' saved state goes too", all.activity["n1-kid"])
        assertNull(all.subagents["n1"])
        assertEquals("an older copy changes nothing", Activity.RUNNING, all.activity["n2"])
        assertEquals(true, all.chats.single { it.id == "n2" }.running)
        // Answering again, the original is the truth whatever a copy says.
        val live = AllChats.of(s.copy(peers = s.peers + ("nas" to s.peers.getValue("nas").copy(conn = RelayState.ONLINE))),
            emptyList(), emptySet(), false, null, "This phone")
        assertEquals("Fix it", live.chats.single { it.id == "n1" }.title)
        assertEquals(Activity.RUNNING, live.activity["n1"])
        // That computer's own list stays as saved.
        assertEquals("Fix it", AllChats.of(s, emptyList(), emptySet(), false, "nas", "This phone").chats.single { it.id == "n1" }.title)
    }

    @Test fun `group order is kept per place shown, a single computer keeping its own`() {
        assertEquals("mac", ChatListPrefs.orderKey(listOf("mac")))
        assertEquals("*", ChatListPrefs.orderKey(listOf("mac", "pc")))
    }
}
