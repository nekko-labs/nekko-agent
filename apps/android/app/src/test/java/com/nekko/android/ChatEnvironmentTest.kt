package com.nekko.android

import com.nekko.android.chat.ChatEnvironment
import com.nekko.android.chat.RepoOutcome
import com.nekko.protocol.Channels
import com.nekko.protocol.RemoteRepo
import com.nekko.protocol.WorkspaceFolder
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ChatEnvironmentTest {
    private class Call(val channel: String, val args: List<JsonElement>)

    private val repo = RemoteRepo("github", "1", "acme/app", "https://github.com/acme/app.git", "https://github.com/acme/app", "main", true, "App", "2026-12-01T00:00:00Z")
    private val reads = mutableListOf<Call>()
    private val changes = mutableListOf<Call>()
    private var saved = listOf(WorkspaceFolder("w1", "main", "/code/main"))
    private var session = """{"id":"s1","workspaceId":"w1","supportingWorkspaceIds":["w2"],"messages":[]}"""
    private var replies = mutableMapOf<String, String>()

    private fun env() = ChatEnvironment(
        "s1",
        read = { channel, args ->
            reads += Call(channel, args)
            Json.parseToJsonElement(if (channel == Channels.SESSION_GET) session else replies.getValue(channel))
        },
        change = { channel, args ->
            changes += Call(channel, args)
            Json.parseToJsonElement(replies[channel] ?: "null")
        },
        folders = { saved },
        onFolders = { saved = it },
    )

    @Test fun `a search is one optional string and an empty one sends none`() = runTest {
        replies[Channels.REPOS_LIST] = """{"repos":[],"providers":[{"kind":"github"}]}"""
        env().listRepos("  ")
        env().listRepos(" tool ")
        assertEquals(0, reads[0].args.size)
        assertEquals(listOf<JsonElement>(JsonPrimitive("tool")), reads[1].args)
    }

    @Test fun `a clone is a change call that sends the repo and the session, then adds the folder as supporting`() = runTest {
        replies[Channels.REPOS_CLONE] = """{"workspaces":[{"id":"w1","name":"main","path":"/code/main"},{"id":"w9","name":"app","path":"/repos/app"}],"folderId":"w9","path":"/repos/app"}"""
        val out = env().addRepo(repo)
        assertEquals(RepoOutcome.Added("acme/app", "/repos/app"), out)
        assertEquals("(Added the repository acme/app to this chat's environment at /repos/app. Work there by its full path.)", (out as RepoOutcome.Added).note)
        assertEquals(listOf(Channels.REPOS_CLONE, Channels.SESSION_SET_SUPPORTING_WORKSPACES), changes.map { it.channel })
        assertEquals(repo.toJson(), changes[0].args[0])
        assertEquals(setOf("sessionId"), changes[0].args[1].jsonObject.keys)
        assertEquals(JsonPrimitive("s1"), changes[1].args[0])
        assertEquals(listOf("w2", "w9"), changes[1].args[1].jsonArray.map { (it as JsonPrimitive).content })
        assertEquals(listOf("w1", "w9"), saved.map { it.id })
    }

    @Test fun `a repository already in the chat sends no folder change`() = runTest {
        replies[Channels.REPOS_CLONE] = """{"workspaces":[],"folderId":"w2","path":"/repos/app","reused":true}"""
        assertEquals(RepoOutcome.Added("acme/app", "/repos/app"), env().addRepo(repo))
        assertEquals(listOf(Channels.REPOS_CLONE), changes.map { it.channel })
    }

    @Test fun `needs folder changes nothing in the chat`() = runTest {
        replies[Channels.REPOS_CLONE] = """{"needsFolder":true,"suggested":"/Users/me/Repositories"}"""
        assertEquals(RepoOutcome.NeedsFolder("/Users/me/Repositories"), env().addRepo(repo))
        assertEquals(1, changes.size)
        assertTrue(reads.isEmpty())
    }

    @Test fun `a sandbox chat records the repository for its sandbox`() = runTest {
        replies[Channels.REPOS_CLONE] = """{"sandbox":true,"session":{"id":"s1"}}"""
        val out = env().addRepo(repo) as RepoOutcome.Sandbox
        assertTrue(out.note.contains("this chat's sandbox"))
        assertEquals(1, changes.size)
    }

    @Test fun `an unreadable clone reply is an error, not a success`() = runTest {
        replies[Channels.REPOS_CLONE] = """{"nonsense":true}"""
        try { env().addRepo(repo); fail() } catch (e: IllegalStateException) { assertTrue(e.message!!.contains("acme/app")) }
    }

    @Test fun `an agent's folder is saved by path and added to the chat`() = runTest {
        replies[Channels.WORKSPACE_ADD_BY_PATH] = """[{"id":"w1","name":"main","path":"/code/main"},{"id":"w5","name":"api","path":"/code/api"}]"""
        val note = env().addFolder("/code/api/")
        assertEquals("(Added the folder api to this chat's environment at /code/api. Work there by its full path.)", note)
        assertEquals(listOf(JsonPrimitive("/code/api/")), changes[0].args)
        assertEquals(listOf("w2", "w5"), changes[1].args[1].jsonArray.map { (it as JsonPrimitive).content })
        assertEquals(2, saved.size)
    }

    @Test fun `a folder the chat has, or a managed checkout, adds nothing and notes nothing`() = runTest {
        saved = listOf(WorkspaceFolder("w1", "main", "/code/main"), WorkspaceFolder("w2", "docs", "/code/docs"))
        assertEquals("", env().addFolder("/code/docs/"))
        assertEquals("", env().addFolder("/code/main/.git/nekko-worktrees/calm-teal"))
        assertTrue(changes.isEmpty())
    }

    @Test fun `a folder the computer cannot open fails with a short message`() = runTest {
        replies[Channels.WORKSPACE_ADD_BY_PATH] = """[{"id":"w1","name":"main","path":"/code/main"}]"""
        try { env().addFolder("/nowhere"); fail() } catch (e: IllegalStateException) { assertEquals("Couldn't add /nowhere: it isn't a folder this app can open.", e.message) }
        assertEquals(listOf(Channels.WORKSPACE_ADD_BY_PATH), changes.map { it.channel })
    }

    @Test fun `choosing a folder reads the saved folders fresh and leaves out the chat's`() = runTest {
        replies[Channels.WORKSPACE_LIST] = """[{"id":"w1","name":"main","path":"/code/main"},{"id":"w2","name":"docs","path":"/code/docs"},{"id":"w3","name":"api","path":"/code/api"}]"""
        assertEquals(listOf("w3"), env().foldersToPick().map { it.id })
        assertEquals(listOf("w1", "w2", "w3"), saved.map { it.id })
        assertTrue(changes.isEmpty())
    }

    @Test fun `a saved folder is added by its id, never its path`() = runTest {
        val note = env().addSavedFolder(WorkspaceFolder("w3", "api", "/code/api"))
        assertEquals("(Added the folder api to this chat's environment at /code/api. Work there by its full path.)", note)
        assertEquals(listOf(Channels.SESSION_SET_SUPPORTING_WORKSPACES), changes.map { it.channel })
        assertEquals(listOf("w2", "w3"), changes[0].args[1].jsonArray.map { (it as JsonPrimitive).content })
    }

    @Test fun `a typed path is saved on the computer, and one the chat has is still named`() = runTest {
        replies[Channels.WORKSPACE_ADD_BY_PATH] = """[{"id":"w1","name":"main","path":"/code/main"},{"id":"w7","name":"side","path":"/code/side"}]"""
        assertEquals("(Added the folder side to this chat's environment at /code/side. Work there by its full path.)", env().addTypedFolder(" /code/side "))
        assertEquals(listOf(Channels.WORKSPACE_ADD_BY_PATH, Channels.SESSION_SET_SUPPORTING_WORKSPACES), changes.map { it.channel })
        changes.clear()
        assertEquals("(Added the folder main to this chat's environment at /code/main. Work there by its full path.)", env().addTypedFolder("/code/main/"))
        assertTrue("already in the chat: nothing to change", changes.isEmpty())
        try {
            env().addTypedFolder("  ")
            fail("an empty path is refused")
        } catch (_: IllegalArgumentException) {
        }
    }
}
