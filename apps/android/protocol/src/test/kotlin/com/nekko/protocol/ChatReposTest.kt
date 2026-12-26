package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatReposTest {
    private fun json(s: String) = Json.parseToJsonElement(s)

    @Test fun `an option's action parses tolerantly`() {
        assertEquals(AskAction.AddFolder("/code/app"), AskAction.from(json("""{"kind":" addFolder ","path":" /code/app "}""")))
        assertEquals(AskAction.ConnectRepo, AskAction.from(json("""{"kind":"connectRepo"}""")))
        assertEquals(AskAction.PickFolder, AskAction.from(json("""{"kind":"pickFolder"}""")))
        assertNull(AskAction.from(json("""{"kind":"addFolder"}""")))
        assertNull(AskAction.from(json("""{"kind":"addFolder","path":"  "}""")))
        assertNull(AskAction.from(json("""{"kind":"addFolder","path":"${"x".repeat(4097)}"}""")))
        assertNull(AskAction.from(json("""{"kind":"deleteEverything"}""")))
        assertNull(AskAction.from(json("\"addFolder\"")))
        assertNull(AskAction.from(null))
    }

    @Test fun `a question's options carry their action and a bad one stays a plain answer`() {
        val request = AskRequest.from(json("""{"callId":"c","askedAt":1,"questions":[{"id":"q1","header":"h","question":"Where?","options":[
            {"label":"Add it","action":{"kind":"addFolder","path":"/code/app"}},
            {"label":"Connect","action":{"kind":"connectRepo"}},
            {"label":"Broken","action":{"kind":"addFolder"}},
            {"label":"Plain"}]}]}"""))!!
        val options = request.questions.single().options
        assertEquals(listOf<AskAction?>(AskAction.AddFolder("/code/app"), AskAction.ConnectRepo, null, null), options.map { it.action })
        assertEquals(listOf("Add it", "Connect", "Broken", "Plain"), options.map { it.label })
    }

    private val listReply = """{"repos":[
        {"provider":"github","id":"1","fullName":"acme/app","cloneUrl":"https://github.com/acme/app.git","webUrl":"https://github.com/acme/app","defaultBranch":"main","private":true,"description":"App","updatedAt":"2026-12-01T00:00:00Z"},
        {"provider":"gitlab","id":42,"fullName":"grp/sub/tool","cloneUrl":"https://gitlab.com/grp/sub/tool.git","webUrl":"https://gitlab.com/grp/sub/tool","defaultBranch":"main","private":false,"description":"","updatedAt":""},
        {"provider":"bitbucket","id":"3","fullName":"x/y","cloneUrl":"https://bitbucket.org/x/y.git"},
        {"provider":"github","id":"4","fullName":"x/ssh","cloneUrl":"git@github.com:x/ssh.git"},
        {"provider":"github","id":"5","fullName":"noslash","cloneUrl":"https://github.com/noslash.git"}],
        "providers":[{"kind":"github"},{"kind":"gitlab","error":"token expired"}]}"""

    @Test fun `repos list parses and drops what the computer would refuse`() {
        val l = RemoteRepoList.from(json(listReply))
        assertEquals(listOf("acme/app", "grp/sub/tool"), l.repos.map { it.fullName })
        assertEquals(listOf("GitHub", "GitLab"), l.repos.map { it.providerLabel })
        assertTrue(l.repos[0].private)
        assertEquals("42", l.repos[1].id)
        assertEquals(listOf(RemoteRepoList.Provider("github", null), RemoteRepoList.Provider("gitlab", "token expired")), l.providers)
        assertFalse(l.noProviders)
        assertNull("repositories listed, so no failure to explain", l.failure)
    }

    @Test fun `no providers and a failed provider read as their own states`() {
        val none = RemoteRepoList.from(json("""{"repos":[],"providers":[]}"""))
        assertTrue(none.noProviders)
        val failed = RemoteRepoList.from(json("""{"repos":[],"providers":[{"kind":"github","error":"rate limited"}]}"""))
        assertFalse(failed.noProviders)
        assertEquals("rate limited", failed.failure)
        assertTrue(RemoteRepoList.from(null).noProviders)
    }

    @Test fun `a repository goes back with the four fields the desktop sends`() {
        val repo = RemoteRepoList.from(json(listReply)).repos.first()
        val sent: JsonObject = repo.toJson()
        assertEquals(setOf("provider", "fullName", "cloneUrl", "webUrl"), sent.keys)
        assertEquals("acme/app", sent["fullName"]!!.jsonPrimitive.content)
        assertEquals(repo.cloneUrl, sent["cloneUrl"]!!.jsonPrimitive.content)
        // Read back it is the same repository to the computer: provider, name and addresses.
        val back = RemoteRepo.from(sent)!!
        assertEquals(listOf(repo.provider, repo.fullName, repo.cloneUrl, repo.webUrl), listOf(back.provider, back.fullName, back.cloneUrl, back.webUrl))
    }

    @Test fun `clone results`() {
        val cloned = RepoCloneResult.from(json("""{"workspaces":[{"id":"w1","name":"app","path":"/repos/app"}],"folderId":"w1","path":"/repos/app","reused":true}"""))
        assertEquals(RepoCloneResult.Cloned(listOf(WorkspaceFolder("w1", "app", "/repos/app")), "w1", "/repos/app", true), cloned)
        val fresh = RepoCloneResult.from(json("""{"workspaces":[],"folderId":null,"path":"/repos/app"}""")) as RepoCloneResult.Cloned
        assertNull(fresh.folderId)
        assertFalse(fresh.reused)
        assertEquals(RepoCloneResult.NeedsFolder("/Users/me/Repositories"), RepoCloneResult.from(json("""{"needsFolder":true,"suggested":"/Users/me/Repositories"}""")))
        assertEquals(RepoCloneResult.Sandbox, RepoCloneResult.from(json("""{"sandbox":true,"session":{"id":"s"}}""")))
        assertNull(RepoCloneResult.from(json("""{"unexpected":1}""")))
        assertNull(RepoCloneResult.from(null))
    }

    @Test fun `a session reads its supporting folders`() {
        val s = Session.from(json("""{"id":"s","workspaceId":"w1","supportingWorkspaceIds":["w2",7,"w3"],"messages":[]}"""))!!
        assertEquals(listOf("w2", "w3"), s.supportingWorkspaceIds)
        assertEquals(emptyList<String>(), Session.from(json("""{"id":"s","messages":[]}"""))!!.supportingWorkspaceIds)
    }

    @Test fun `adding a folder keeps the primary and the order`() {
        assertEquals(listOf("w2", "w3"), ChatFolders.supportingWith("w1", listOf("w2"), "w3"))
        assertEquals(listOf("w3"), ChatFolders.supportingWith(null, emptyList(), "w3"))
        assertNull("already supporting", ChatFolders.supportingWith("w1", listOf("w2"), "w2"))
        assertNull("already the primary", ChatFolders.supportingWith("w1", listOf("w2"), "w1"))
    }

    @Test fun `paths compare as the desktop does and managed checkouts are skipped`() {
        assertTrue(ChatFolders.samePath("/code/app/", "/code/app"))
        assertFalse(ChatFolders.samePath("/home/a", "/home/A"))
        assertTrue(ChatFolders.samePath("C:\\Code\\", "c:/code"))
        assertTrue(ChatFolders.isManagedCheckout("/code/app/.git/nekko-worktrees/calm-teal"))
        assertTrue(ChatFolders.isManagedCheckout("C:\\code\\app\\.git\\nekko-worktrees"))
        assertFalse(ChatFolders.isManagedCheckout("/code/app/.git"))
        assertFalse(ChatFolders.isManagedCheckout("/code/app/nekko-worktrees"))
    }

    @Test fun `choosing a folder offers the saved folders the chat lacks, checkouts left out, by name`() {
        val saved = listOf(
            WorkspaceFolder("w1", "main", "/code/main"),
            WorkspaceFolder("w2", "docs", "/code/docs"),
            WorkspaceFolder("w3", "Zebra", "/code/zebra"),
            WorkspaceFolder("w4", "api", "/code/api"),
            WorkspaceFolder("w5", "calm-teal", "/code/main/.git/nekko-worktrees/calm-teal"),
            WorkspaceFolder("w6", "no path"),
        )
        assertEquals(listOf("api", "no path", "Zebra"), ChatFolders.pickable(saved, "w1", listOf("w2")).map { it.name })
        assertEquals(6 - 1, ChatFolders.pickable(saved, null, emptyList()).size)
    }

    private val ask = AskQuestion("q1", "Where", "Which?", listOf(
        AskOption("Add it", null, AskAction.AddFolder("/code/app")), AskOption("Pick", null, AskAction.PickFolder), AskOption("Plain", null),
    ), false)

    @Test fun `the pending action is the picked option that a phone runs, once`() {
        assertEquals("Add it", ActionNotes.pending(ask, listOf("Add it"), emptyMap())?.label)
        assertEquals("pickFolder opens the folder choice", "Pick", ActionNotes.pending(ask, listOf("Pick"), emptyMap())?.label)
        assertNull(ActionNotes.pending(ask, listOf("Plain"), emptyMap()))
        assertNull("already ran", ActionNotes.pending(ask, listOf("Add it"), mapOf("q1" to ActionNotes.Done("Add it", "(note)"))))
        assertNotNull("another option picked since", ActionNotes.pending(ask, listOf("Add it"), mapOf("q1" to ActionNotes.Done("Other", "(note)"))))
    }

    @Test fun `the note names what was added and where`() {
        assertEquals("(Added the folder app to this chat's environment at /code/app. Work there by its full path.)", ActionNotes.folder("app", "/code/app"))
        assertEquals("(Added the repository acme/app to this chat's environment at /repos/app. Work there by its full path.)", ActionNotes.repo("acme/app", "/repos/app"))
        assertEquals(
            "(Added the repository acme/app to this chat's environment at this chat's sandbox, cloned there when it is set up. Work there by its full path.)",
            ActionNotes.repo("acme/app", ActionNotes.SANDBOX_PLACE),
        )
    }

    @Test fun `the note is appended to that question's answer only`() {
        val answers = listOf(AskAnswer("q1", listOf("Add it"), "typed"), AskAnswer("q2", listOf("B")), AskAnswer("q3", listOf("X")))
        val out = ActionNotes.append(answers, mapOf(
            "q1" to ActionNotes.Done("Add it", "(Added)"),
            "q2" to ActionNotes.Done("A", "(stale: another option was picked)"),
            "q3" to ActionNotes.Done("X", ""),
        ))
        assertEquals("typed (Added)", out[0].note)
        assertNull(out[1].note)
        assertNull("a skipped action adds nothing", out[2].note)
        assertEquals("(Added)", ActionNotes.append(listOf(AskAnswer("q1", listOf("Add it"))), mapOf("q1" to ActionNotes.Done("Add it", "(Added)")))[0].note)
    }

    @Test fun `repos channels are classified like the computer's`() {
        assertTrue(Channels.REPOS_CLONE in Channels.CHANGE)
        assertTrue(Channels.SESSION_SET_SUPPORTING_WORKSPACES in Channels.CHANGE)
        assertFalse("repos:list is a plain read", Channels.REPOS_LIST in Channels.CHANGE)
        assertTrue(Channels.REPOS_LIST in Channels.ALL && Channels.REPOS_CLONE in Channels.ALL)
        assertEquals("repos:list", Channels.REPOS_LIST)
        assertEquals("repos:clone", Channels.REPOS_CLONE)
        assertTrue(json("{}").jsonObject.isEmpty())
    }

    private val saved = WorkspaceFolder.list(
        kotlinx.serialization.json.Json.parseToJsonElement(
            """[{"id":"app","name":"nekko-agent","path":"/code/nekko-agent","repo":{"provider":"github","fullName":"nekko-labs/nekko-agent"}},
                {"id":"docs","name":"docs","path":"/code/docs"},{"id":"odd","name":"odd","repo":{"provider":"bitbucket","fullName":"a/b"}}]""",
        ),
    )

    @Test fun aSavedFolderSaysWhichRepositoryItIs() {
        assertEquals(listOf("nekko-labs/nekko-agent", "docs", "odd"), saved.map { it.label })
        assertEquals("github", saved[0].repo?.provider)
        assertEquals(null, saved[2].repo)
        // The list kept for offline names repositories too, and still holds no path.
        val kept = SavedChatList.from(SavedChatList(1, emptyList(), saved).json())!!.folders
        assertEquals(listOf("nekko-labs/nekko-agent", "docs", "odd"), kept.map { it.label })
        assertEquals(listOf(null, null, null), kept.map { it.path })
    }

    @Test fun newChatStartsWithTheStarredFolders() {
        val stars = listOf("docs", "gone", "app", "docs")
        fun start(d: Draft, defaults: List<String> = stars, list: List<WorkspaceFolder> = saved) = ChatFolders.forNewChat(d, defaults, list)
        assertEquals(listOf("docs", "app"), start(Draft("Hi")))
        // None starred: no folder, as before.
        assertEquals(emptyList<String>(), start(Draft(), emptyList()))
        // Picked for this chat, "no folder" included.
        assertEquals(listOf("app"), start(Draft(workspaceId = "app")))
        assertEquals(listOf("app", "docs"), start(Draft(workspaceId = "app", supportingWorkspaceIds = listOf("docs", "gone"), foldersChosen = true)))
        assertEquals(emptyList<String>(), start(Draft(foldersChosen = true)))
        // A list not read yet rules nothing picked out, and offers nothing starred.
        assertEquals(listOf("app"), start(Draft(workspaceId = "app"), list = emptyList()))
        assertEquals(emptyList<String>(), start(Draft(), list = emptyList()))
    }

    @Test fun aPickOfNoFolderStaysWithTheDraft() {
        val none = Draft(foldersChosen = true)
        assertEquals(false, none.isEmpty)
        assertEquals(none, Draft.from(none.json()))
        assertEquals(null, none.merging(Draft(workspaceId = "app")).workspaceId)
        assertEquals("app", Draft().merging(Draft(workspaceId = "app", foldersChosen = true)).workspaceId)
    }

    @Test fun theChatsFoldersComeMainFirst() {
        assertEquals(listOf("docs", "Saved folder", "nekko-labs/nekko-agent"), ChatFolders.connected(saved, "docs", listOf("gone", "app", "docs"), "Saved folder").map { it.label })
        assertEquals(listOf("docs", "gone"), PcSettings.from(kotlinx.serialization.json.Json.parseToJsonElement("""{"defaultWorkspaceIds":["docs","gone",3]}""")).defaultWorkspaceIds)
        assertEquals("""{"defaultWorkspaceIds":["docs"]}""", PcSettings.patch(defaultFolders = listOf("docs")).toString())
    }
}
