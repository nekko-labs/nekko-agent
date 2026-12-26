package com.nekko.android.chat

import com.nekko.protocol.ActionNotes
import com.nekko.protocol.Channels
import com.nekko.protocol.ChatFolders
import com.nekko.protocol.RemoteRepo
import com.nekko.protocol.RemoteRepoList
import com.nekko.protocol.RepoCloneResult
import com.nekko.protocol.Session
import com.nekko.protocol.WorkspaceFolder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Where the folder picker's folders come from and go: a chat ([ChatEnvironment]), or New chat's draft. */
interface FolderSource {
    /** The computer's saved folders not chosen yet. */
    suspend fun foldersToPick(): List<WorkspaceFolder>
    suspend fun addSavedFolder(folder: WorkspaceFolder): String
    suspend fun addTypedFolder(path: String): String
}

/** What adding a repository to a chat came to. */
sealed interface RepoOutcome {
    /** On the computer at [path] (cloned or already there) and in the chat's folders. */
    data class Added(val fullName: String, val path: String) : RepoOutcome {
        val note: String get() = ActionNotes.repo(fullName, path)
    }

    /** Nothing was cloned: choose where repositories sync on the computer first (decision 0136). */
    data class NeedsFolder(val suggested: String) : RepoOutcome

    /** A sandbox chat: recorded for its sandbox. */
    data class Sandbox(val fullName: String) : RepoOutcome {
        val note: String get() = ActionNotes.repo(fullName, ActionNotes.SANDBOX_PLACE)
    }
}

/**
 * A chat's environment from the phone (#2415): repositories to list and add, and folders the agent
 * found. Reads are plain; `repos:clone`, `workspace:addByPath` and `session:setSupportingWorkspaces`
 * are signed Changes (a proof per call), so [change] is the repository's signing call. The primary
 * folder is never touched: a phone cannot call `session:setWorkspace`.
 */
class ChatEnvironment(
    private val sessionId: String,
    private val read: suspend (channel: String, args: List<JsonElement>) -> JsonElement,
    private val change: suspend (channel: String, args: List<JsonElement>) -> JsonElement,
    /** The computer's saved folders as the phone last saw them. */
    private val folders: () -> List<WorkspaceFolder>,
    /** The saved folders after a change, so Files and the chat list show them. */
    private val onFolders: (List<WorkspaceFolder>) -> Unit,
) : FolderSource {
    /** The repositories matching [query] (searched on the computer; GitLab searches its own side). */
    suspend fun listRepos(query: String = ""): RemoteRepoList {
        val q = query.trim()
        return RemoteRepoList.from(read(Channels.REPOS_LIST, if (q.isEmpty()) emptyList() else listOf(JsonPrimitive(q))))
    }

    /** Clone (or reuse) [repo] on the computer and add its folder to this chat's supporting folders. */
    suspend fun addRepo(repo: RemoteRepo): RepoOutcome {
        val options = buildJsonObject { put("sessionId", sessionId) }
        val result = RepoCloneResult.from(change(Channels.REPOS_CLONE, listOf(repo.toJson(), options)))
            ?: error("The computer didn't say where ${repo.fullName} went.")
        return when (result) {
            is RepoCloneResult.NeedsFolder -> RepoOutcome.NeedsFolder(result.suggested)
            is RepoCloneResult.Sandbox -> RepoOutcome.Sandbox(repo.fullName)
            is RepoCloneResult.Cloned -> {
                if (result.workspaces.isNotEmpty()) onFolders(result.workspaces)
                result.folderId?.let { include(it) }
                RepoOutcome.Added(repo.fullName, result.path)
            }
        }
    }

    /**
     * Save [path] on the computer and add it to this chat. Returns the line the agent reads, or ""
     * when nothing needed adding: the chat already has that folder, or it is a managed checkout.
     */
    suspend fun addFolder(path: String): String {
        if (ChatFolders.isManagedCheckout(path)) return ""
        val session = Session.from(read(Channels.SESSION_GET, listOf(JsonPrimitive(sessionId))))
        val inChat = listOfNotNull(session?.workspaceId) + session?.supportingWorkspaceIds.orEmpty()
        if (folders().any { it.id in inChat && it.path?.let { p -> ChatFolders.samePath(p, path) } == true }) return ""
        val list = WorkspaceFolder.list(change(Channels.WORKSPACE_ADD_BY_PATH, listOf(JsonPrimitive(path))))
        onFolders(list)
        val folder = list.firstOrNull { f -> f.path?.let { ChatFolders.samePath(it, path) } == true }
            ?: error("Couldn't add $path: it isn't a folder this app can open.")
        include(folder.id, session)
        return ActionNotes.folder(folder.name, folder.path ?: path)
    }

    /**
     * "Choose the folder…" (`pickFolder`): the computer's saved folders this chat does not have yet,
     * read fresh. A phone cannot browse the computer's disk (`dir:list` is never allowed), so a
     * folder not saved there is typed as a path ([addTypedFolder]).
     */
    override suspend fun foldersToPick(): List<WorkspaceFolder> {
        val saved = WorkspaceFolder.list(read(Channels.WORKSPACE_LIST, emptyList()))
        if (saved.isNotEmpty()) onFolders(saved)
        val session = Session.from(read(Channels.SESSION_GET, listOf(JsonPrimitive(sessionId))))
        return ChatFolders.pickable(saved, session?.workspaceId, session?.supportingWorkspaceIds.orEmpty())
    }

    /** Add a saved folder to this chat by its id (its path is not sent back). Returns the line the agent reads. */
    override suspend fun addSavedFolder(folder: WorkspaceFolder): String {
        include(folder.id)
        return ActionNotes.folder(folder.name, folder.path ?: folder.name)
    }

    /**
     * A path typed on the phone: saved on the computer and added to this chat, as [addFolder]. One the
     * chat already has is still named for the agent, since the user picked it.
     */
    override suspend fun addTypedFolder(path: String): String {
        val p = path.trim()
        require(p.isNotEmpty()) { "Type the folder's path on the computer." }
        return addFolder(p).ifEmpty {
            val known = folders().firstOrNull { f -> f.path?.let { ChatFolders.samePath(it, p) } == true }
            ActionNotes.folder(known?.name ?: p.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\'), known?.path ?: p)
        }
    }

    /** Take [id] out of the chat's other folders (Configurations > Folders, #5707); the main folder stays. */
    suspend fun removeFolder(id: String) {
        val session = Session.from(read(Channels.SESSION_GET, listOf(JsonPrimitive(sessionId)))) ?: return
        if (id !in session.supportingWorkspaceIds) return
        change(Channels.SESSION_SET_SUPPORTING_WORKSPACES, listOf(JsonPrimitive(sessionId), JsonArray(session.supportingWorkspaceIds.filter { it != id }.map(::JsonPrimitive))))
    }

    /** Add [id] to the chat's supporting folders, keeping the primary; nothing is sent when it is already there. */
    private suspend fun include(id: String, known: Session? = null) {
        val session = known ?: Session.from(read(Channels.SESSION_GET, listOf(JsonPrimitive(sessionId))))
        val next = ChatFolders.supportingWith(session?.workspaceId, session?.supportingWorkspaceIds.orEmpty(), id) ?: return
        change(Channels.SESSION_SET_SUPPORTING_WORKSPACES, listOf(JsonPrimitive(sessionId), JsonArray(next.map(::JsonPrimitive))))
    }
}
