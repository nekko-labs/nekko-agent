package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Profiles on the phone (spec/platform/profiles.md, slice 4; #3681) against
 * the golden the computer's gate is tested with
 * (`crates/nekko-remote/tests/golden/phone-profiles.json`, copied to test
 * resources; a Rust test keeps the copy identical, and the iPhone reads the
 * same cases).
 */
class ProfilesTest {
    private val text = javaClass.getResource("/phone-profiles.json")!!.readText()
    private val golden = WireJson.parseToJsonElement(text).jsonObject
    private val cases = golden["cases"]!!.jsonArray.map { it.jsonObject }

    private fun expected(e: JsonElement): PhoneProfile {
        val p = e.jsonObject
        val color = p.str("color")?.let { PhoneProfile.Color.Hex(it) } ?: p.long("color")?.let { PhoneProfile.Color.Preset(it.toInt()) }
        val icon = p["icon"].obj()?.let { i ->
            when (i.str("kind")) {
                "cat" -> PhoneProfile.Icon.Cat(i.str("id")!!)
                "image" -> PhoneProfile.Icon.Image(i.str("dataUrl")!!)
                else -> null
            }
        }
        return PhoneProfile(p.str("id")!!, p.str("name")!!, color, icon)
    }

    @Test
    fun theCopyMatchesTheGolden() {
        val root = System.getenv("NEKKO_REPO_ROOT") ?: return
        val original = File(root, "crates/nekko-remote/tests/golden/phone-profiles.json")
        if (!original.exists()) return
        assertEquals(original.readText(), text)
    }

    @Test
    fun everyCaseReadsAsTheComputerMeantIt() {
        assertTrue(cases.size >= 7)
        for (c in cases) {
            val name = c.str("name")!!
            val wire = c["wire"]!!
            val want = c["phone"]!!.jsonObject
            val profiles = PhoneProfiles.from(wire)
            assertEquals(name, want["profiles"]!!.jsonArray.map { expected(it) }, profiles.list)
            assertEquals(name, want.str("active"), profiles.activeId)
            assertEquals(name, profiles.list.size > 1, profiles.shown)
            val chats = c["summaries"]!!.jsonArray.mapNotNull { SessionSummary.from(it) }
            assertEquals("$name: every chat still reads", c["summaries"]!!.jsonArray.size, chats.size)
            val wantChats = want["chats"]!!.jsonObject
            for (chat in chats) assertEquals("$name: ${chat.id}", wantChats.str(chat.id), profiles.profileIdOfChat(chat.profileId))
            // The settings a phone already read are untouched by the new keys.
            assertTrue(name, PcSettings.from(wire).known)
        }
    }

    @Test
    fun aComputerThatSendsNoneIsOneList() {
        val older = PhoneProfiles.from(buildJsonObject { put("theme", "dark") })
        assertEquals(PhoneProfiles.SINGLE, older)
        assertFalse(older.shown)
        assertNull(older.profileIdOfChat("p_work"))
        assertEquals(PhoneProfiles.SINGLE, PhoneProfiles.from(null))
    }

    @Test
    fun aNewChatNamesItsProfileOnlyWhenAsked() {
        for (c in golden["create"]!!.jsonArray.map { it.jsonObject }) {
            val args = PhoneProfiles.createArgs(c.str("workspaceId"), c.str("profileId"))
            assertEquals(c.str("name"), c["args"]!!.jsonArray.toList(), args)
        }
    }

    @Test
    fun chatsInAProfile() {
        val first = cases.first()
        val profiles = PhoneProfiles.from(first["wire"])
        val chats = first["summaries"]!!.jsonArray.mapNotNull { SessionSummary.from(it) }
        assertEquals(listOf("s2", "s3"), profiles.chatsIn("p_personal", chats).map { it.id })
        assertEquals(listOf("s1"), profiles.chatsIn("p_9f2c4a1b7e30", chats).map { it.id })
        assertEquals("Work", profiles.active?.name)
    }
}
