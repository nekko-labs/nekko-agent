package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * What an `ask_user` option does when it is the answer (`AskAction` in packages/shared/src/ask.ts):
 * add a folder the agent found, add a repository, or pick a folder on the computer. Parsed as
 * tolerantly as the desktop's `normalizeAskAction`: anything unknown or malformed is no action, so
 * the option stays a plain answer.
 */
sealed interface AskAction {
    data object PickFolder : AskAction
    data class AddFolder(val path: String) : AskAction
    data object ConnectRepo : AskAction

    companion object {
        fun from(e: JsonElement?): AskAction? {
            val o = e.obj() ?: return null
            return when (o.str("kind")?.trim()) {
                "pickFolder" -> PickFolder
                "connectRepo" -> ConnectRepo
                "addFolder" -> o.str("path")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 4096 }?.let(::AddFolder)
                else -> null
            }
        }
    }
}

/** A repository the connected account can reach (`repos:list`, `RemoteRepo` in shared/workspace.ts). */
data class RemoteRepo(
    val provider: String,
    val id: String,
    val fullName: String,
    val cloneUrl: String,
    val webUrl: String,
    val defaultBranch: String,
    val private: Boolean,
    val description: String,
    val updatedAt: String,
) {
    val providerLabel: String get() = if (provider == "gitlab") "GitLab" else "GitHub"

    /**
     * Exactly the fields `repos:list` returned: the phone gate refuses any other key, and the
     * computer re-checks the clone address against the connected provider.
     */
    /** What `repos:clone` needs, as the desktop and iPhone send it: nothing a long description could get refused for. */
    fun toJson(): JsonObject = buildJsonObject {
        put("provider", provider); put("fullName", fullName); put("cloneUrl", cloneUrl); put("webUrl", webUrl)
    }

    companion object {
        /** A repository the computer described; one without a known provider, a `owner/name` or an https clone address is dropped. */
        fun from(e: JsonElement?): RemoteRepo? {
            val o = e.obj() ?: return null
            val provider = o.str("provider")?.takeIf { it == "github" || it == "gitlab" } ?: return null
            val fullName = o.str("fullName")?.takeIf { it.contains('/') } ?: return null
            val cloneUrl = o.str("cloneUrl")?.takeIf { it.startsWith("https://") } ?: return null
            return RemoteRepo(
                provider, (o["id"] as? JsonPrimitive)?.content ?: "", fullName, cloneUrl,
                o.str("webUrl") ?: "", o.str("defaultBranch") ?: "", o.bool("private"),
                o.str("description") ?: "", o.str("updatedAt") ?: "",
            )
        }
    }
}

/** `repos:list`'s reply: the repositories, and each connected provider asked with its error if listing failed. */
data class RemoteRepoList(val repos: List<RemoteRepo>, val providers: List<Provider>) {
    data class Provider(val kind: String, val error: String?)

    /** No GitHub or GitLab is connected on the computer, which a phone cannot do. */
    val noProviders: Boolean get() = providers.isEmpty()

    /** Why nothing is listed, when a provider failed and no repository came back. */
    val failure: String? get() = if (repos.isEmpty()) providers.firstNotNullOfOrNull { it.error?.takeIf(String::isNotBlank) } else null

    companion object {
        fun from(e: JsonElement?): RemoteRepoList {
            val o = e.obj() ?: return RemoteRepoList(emptyList(), emptyList())
            return RemoteRepoList(
                o["repos"].arr()?.mapNotNull { RemoteRepo.from(it) }.orEmpty(),
                o["providers"].arr()?.mapNotNull { p -> p.obj()?.let { po -> po.str("kind")?.let { Provider(it, po.str("error")) } } }.orEmpty(),
            )
        }
    }
}

/** `repos:clone`'s reply (`RepoCloneResult` in shared/workspace.ts). */
sealed interface RepoCloneResult {
    /** Cloned, or already on the computer ([reused]); [folderId] is null when it could not be saved as a folder. */
    data class Cloned(val workspaces: List<WorkspaceFolder>, val folderId: String?, val path: String, val reused: Boolean) : RepoCloneResult

    /** Nothing was cloned: no repositories folder is chosen on the computer yet (decision 0136: the phone cannot set it). */
    data class NeedsFolder(val suggested: String) : RepoCloneResult

    /** A sandbox chat: recorded for its sandbox, cloned there when it is set up. */
    data object Sandbox : RepoCloneResult

    companion object {
        fun from(e: JsonElement?): RepoCloneResult? {
            val o = e.obj() ?: return null
            if (o.bool("needsFolder")) return NeedsFolder(o.str("suggested") ?: "")
            if (o.bool("sandbox")) return Sandbox
            val path = o.str("path") ?: return null
            return Cloned(WorkspaceFolder.list(o["workspaces"]), o.str("folderId"), path, o.bool("reused"))
        }
    }
}

/** The repository a saved folder was cloned from (`WorkspaceRepo` in shared/workspace.ts): its provider (`github`, `gitlab`) and `owner/name`. */
data class WorkspaceRepo(val provider: String, val fullName: String) {
    companion object {
        /** Null for a plain folder, and for a provider this app doesn't know yet. */
        fun from(e: JsonElement?): WorkspaceRepo? {
            val o = e.obj() ?: return null
            val provider = o.str("provider")?.takeIf { it == "github" || it == "gitlab" } ?: return null
            return WorkspaceRepo(provider, o.str("fullName")?.takeIf { it.isNotEmpty() } ?: return null)
        }
    }
}

/** Which folders a chat has, and the rules for adding one from a phone. */
object ChatFolders {
    /**
     * The folders New chat starts with, main one first (#5852): the ones chosen for it, "no folder" included; otherwise
     * the computer's starred ([defaults]). One the computer no longer has is left out, once its list is known.
     */
    fun forNewChat(draft: Draft, defaults: List<String>, saved: List<WorkspaceFolder>): List<String> {
        val known = saved.mapTo(mutableSetOf()) { it.id }
        if (!draft.foldersChosen && draft.workspaceId == null) return defaults.distinct().filter { it in known }
        return (listOfNotNull(draft.workspaceId) + draft.supportingWorkspaceIds).distinct().filter { known.isEmpty() || it in known }
    }

    /** The folders and repositories in a chat, its main one first. One the computer no longer lists stays, named [unknown]. */
    fun connected(saved: List<WorkspaceFolder>, primary: String?, supporting: List<String>, unknown: String): List<WorkspaceFolder> =
        (listOfNotNull(primary) + supporting).distinct().map { id -> saved.firstOrNull { it.id == id } ?: WorkspaceFolder(id, unknown) }

    /**
     * The supporting folders after adding [id], or null when the chat already has it. The primary
     * stays: a phone cannot call `session:setWorkspace`, so a chat with no primary just gets one more
     * supporting folder.
     */
    fun supportingWith(primary: String?, supporting: List<String>, id: String): List<String>? =
        if (id == primary || id in supporting) null else supporting + id

    private val managedCheckout = Regex("""(?:^|/)\.git/nekko-worktrees(?:/|$)""")

    /** A managed checkout (a chat's worktree) is a work location, not an environment folder (the desktop's rule). */
    fun isManagedCheckout(path: String): Boolean = managedCheckout.containsMatchIn(pathKey(path).replace('\\', '/'))

    /** Comparable form of a folder path: no trailing separator, one kind of separator, case-folded for Windows paths. */
    fun pathKey(p: String): String {
        val raw = p.trim()
        val windows = Regex("""^[a-zA-Z]:([\\/]|$)""").containsMatchIn(raw) || raw.startsWith("\\\\")
        val trimmed = raw.replace(Regex("""(?<=.)[\\/]+$"""), "")
        return if (windows) trimmed.replace('/', '\\').lowercase() else trimmed
    }

    fun samePath(a: String, b: String) = pathKey(a) == pathKey(b)

    /**
     * What "Choose the folder…" (`pickFolder`) offers from the phone: the computer's saved folders
     * the chat does not have yet, managed checkouts left out, by name.
     */
    fun pickable(saved: List<WorkspaceFolder>, primary: String?, supporting: List<String>): List<WorkspaceFolder> =
        saved.filter { it.id != primary && it.id !in supporting && it.path?.let(::isManagedCheckout) != true }
            .sortedBy { it.name.lowercase() }
}

/** The lines an environment action adds to a question's answer, as the desktop's `environmentActions` words them. */
object ActionNotes {
    private fun added(what: String, path: String) = "(Added $what to this chat's environment at $path. Work there by its full path.)"
    fun folder(name: String, path: String) = added("the folder $name", path)
    fun repo(fullName: String, path: String) = added("the repository $fullName", path)

    /** Where a sandbox chat's repository goes. */
    const val SANDBOX_PLACE = "this chat's sandbox, cloned there when it is set up"

    /** What an action did for a question: the option it came from and the line the agent reads. */
    data class Done(val label: String, val note: String)

    /** The picked option whose action has not run yet. */
    fun pending(q: AskQuestion, chosen: List<String>, done: Map<String, Done>): AskOption? {
        val opt = q.options.firstOrNull { it.action != null && it.label in chosen } ?: return null
        return opt.takeIf { done[q.id]?.label != it.label }
    }

    /** Each answer with what its option's action did appended to its note. */
    fun append(answers: List<AskAnswer>, notes: Map<String, Done>): List<AskAnswer> = answers.map { a ->
        val done = notes[a.questionId]
        if (done == null || done.note.isEmpty() || done.label !in a.labels) a
        else a.copy(note = listOfNotNull(a.note?.takeIf { it.isNotEmpty() }, done.note).joinToString(" "))
    }
}
