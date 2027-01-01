package com.nekko.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

// What Advanced Configurations shows for a chat, and why a row is off: the desktop panel's rules
// (apps/desktop/src/renderer/components/ModePanel.tsx), so both phones show the same rows the same
// way. The iPhone's twin is ChatConfigurationRules.swift; change both together (#5707).

/** One MCP server the computer runs (`settings.mcpServers`, as `PHONE_MCP_SERVER_VIEW`): never its command or URL. */
data class McpServerInfo(val id: String, val name: String, val enabled: Boolean) {
    companion object {
        fun list(e: JsonElement?): List<McpServerInfo> = e.arr()?.mapNotNull { m ->
            val o = m.obj() ?: return@mapNotNull null
            val id = o.str("id") ?: return@mapNotNull null
            val name = o.str("name") ?: return@mapNotNull null
            McpServerInfo(id, name, (o["enabled"] as? JsonPrimitive)?.booleanOrNull ?: true)
        } ?: emptyList()
    }
}

/** How the chat's agents delegate (`OrchestrationStrategy`), in the desktop panel's order. */
enum class OrchestrationChoice(val wire: String) {
    SOLO("solo"), SWARM("swarm"), BALANCED("balanced");

    companion object {
        /** `chatStrategy`: the computer's No subagents is a ceiling, else the chat's choice, else the computer's, else Optimized. */
        fun effective(chat: String?, computer: String?): OrchestrationChoice {
            if (computer == SOLO.wire) return SOLO
            return entries.firstOrNull { it.wire == (chat ?: computer) } ?: BALANCED
        }
    }
}

object ChatConfigurationRules {
    /** The engine that runs a chat's turns, as far as the code mode and subagent rows care. */
    enum class Engine {
        NEKKO, CLAUDE_CODE, AGENT_APP, UNKNOWN;

        companion object {
            /** From the chat's provider kind (`chatEngine`): null while the provider list has not placed it. */
            fun of(providerKind: String?): Engine = when (providerKind) {
                null -> UNKNOWN
                "claude-code" -> CLAUDE_CODE
                "acp-agent" -> AGENT_APP
                else -> NEKKO
            }
        }
    }

    /** The facts about a chat the rows depend on. */
    data class Facts(
        val sandbox: Boolean = false,
        val incognito: Boolean = false,
        val offline: Boolean = false,
        val cloudModel: Boolean = false,
        val engine: Engine = Engine.NEKKO,
        val computerStrategy: String? = null,
        val spawnAgentOff: Boolean = false,
        /** The chat has messages: where it runs is fixed (the computer refuses to move a started chat). */
        val started: Boolean = false,
    )

    /** Why each row is off, as a key the app turns into words ([Lock]); null when it can change. */
    enum class Lock { SANDBOX_COPY, STARTED, SANDBOX, INCOGNITO_MEMORY, INCOGNITO_COMES_BACK, SANDBOX_READS_NOTHING, CLOUD_NEEDS_INTERNET, OFFLINE, CLAUDE_CODE_SUBAGENTS, AGENT_APP_SUBAGENTS, COMPUTER_SOLO, NO_SUBAGENTS_HERE, SANDBOX_TOOL_LIST, CLAUDE_CODE_TOOLS, AGENT_APP_TOOLS, CHECKING }

    fun worktreeLock(f: Facts): Lock? = when {
        f.sandbox -> Lock.SANDBOX_COPY
        f.started -> Lock.STARTED
        else -> null
    }

    fun memoryLock(f: Facts): Lock? = when {
        f.sandbox -> Lock.SANDBOX
        f.incognito -> Lock.INCOGNITO_MEMORY
        else -> null
    }

    fun readOtherChatsLock(f: Facts): Lock? = when {
        f.sandbox -> Lock.SANDBOX_READS_NOTHING
        f.incognito -> Lock.INCOGNITO_COMES_BACK
        else -> null
    }

    fun internetLock(f: Facts): Lock? = if (f.cloudModel && !f.offline) Lock.CLOUD_NEEDS_INTERNET else null

    /** Why the MCP servers and connectors are off for this chat. */
    fun outsideLock(f: Facts): Lock? = when {
        f.sandbox -> Lock.SANDBOX
        f.offline -> Lock.OFFLINE
        else -> null
    }

    fun savedPromptsLock(f: Facts): Lock? = if (f.sandbox) Lock.SANDBOX else null

    /** `delegationLock`. */
    fun orchestrationLock(f: Facts): Lock? = when {
        f.engine == Engine.CLAUDE_CODE -> Lock.CLAUDE_CODE_SUBAGENTS
        f.engine == Engine.AGENT_APP -> Lock.AGENT_APP_SUBAGENTS
        f.computerStrategy == OrchestrationChoice.SOLO.wire -> Lock.COMPUTER_SOLO
        f.sandbox || f.incognito || f.offline || f.spawnAgentOff -> Lock.NO_SUBAGENTS_HERE
        else -> null
    }

    /** `toolApproachLock`. */
    fun codeModeLock(f: Facts): Lock? = when {
        f.sandbox -> Lock.SANDBOX_TOOL_LIST
        f.engine == Engine.CLAUDE_CODE -> Lock.CLAUDE_CODE_TOOLS
        f.engine == Engine.AGENT_APP -> Lock.AGENT_APP_TOOLS
        f.engine == Engine.UNKNOWN -> Lock.CHECKING
        else -> null
    }

    /** A chat that never chose runs code mode (`effectiveToolApproach`). */
    fun codeMode(toolApproach: String?): Boolean = toolApproach != "list"

    /** [list] with [name] added at the end or taken out, in the order picked (`pickInList`). */
    fun picked(list: List<String>, name: String, on: Boolean): List<String> {
        val rest = list.filter { it != name }
        return if (on) rest + name else rest
    }

    /** A set of off switches (`disabledMcpServers`, `disabledConnectors`) with [id] on or off, sorted as the desktop writes it. */
    fun offList(off: List<String>, id: String, on: Boolean): List<String> {
        val set = off.toMutableSet()
        if (on) set.remove(id) else set.add(id)
        return set.sorted()
    }

    /** The words for a connector's kind (`CONNECTOR_CATALOG` labels); an unknown kind as itself. */
    fun connectorName(kind: String): String = when (kind) {
        "github" -> "GitHub"
        "gitlab" -> "GitLab"
        "ghe" -> "GitHub Enterprise Server"
        "gitea" -> "Gitea"
        "forgejo" -> "Forgejo"
        "bitbucket" -> "Bitbucket Cloud"
        "azure" -> "Azure DevOps"
        "linear" -> "Linear"
        "slack" -> "Slack"
        "discord" -> "Discord"
        "jira" -> "Jira"
        "teams" -> "Microsoft Teams"
        "gmail" -> "Gmail"
        "gdrive" -> "Google Drive"
        "gdocs" -> "Google Docs"
        "applenotes" -> "Apple Notes"
        "gcal" -> "Google Calendar"
        "outlook" -> "Outlook mail"
        "outlookcal" -> "Outlook calendar"
        "onedrive" -> "OneDrive"
        "trello" -> "Trello"
        "asana" -> "Asana"
        "todoist" -> "Todoist"
        "clickup" -> "ClickUp"
        "tasksfile" -> "Tasks file"
        "applereminders" -> "Apple Reminders"
        "floop" -> "Floop"
        else -> kind
    }
}
