package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The phone's own copy of what one computer last listed of its automations, for the map to show
 * dimmed while that computer is not the one connected. Only what the list carries: name, state,
 * times and shape. Never a step, an instruction, a command or a result.
 */
data class SavedAutomations(val savedAt: Long, val workflows: List<JsonObject>, val tasks: List<JsonObject>) {
    fun json(): JsonElement = buildJsonObject {
        put("v", VERSION)
        put("savedAt", savedAt)
        put("workflows", JsonArray(workflows))
        put("tasks", JsonArray(tasks))
    }

    companion object {
        const val VERSION = 1L

        private val WORKFLOW_KEYS = listOf("id", "name", "enabled", "lastRunAt", "lastStatus", "nextRunAt", "waitingSince", "shape", "why")
        private val TASK_KEYS = listOf("id", "title", "status", "lastRunAt", "nextRunAt", "waitingSince")

        private fun keep(list: JsonElement?, keys: List<String>): List<JsonObject> =
            list.arr().orEmpty().mapNotNull { e ->
                val o = e as? JsonObject ?: return@mapNotNull null
                if (o.str("id") == null) return@mapNotNull null
                JsonObject(o.filterKeys { it in keys })
            }

        /** What a fresh `workflows:list` and `tasks:list` leave to keep. */
        fun of(savedAt: Long, workflows: JsonElement?, tasks: JsonElement?) =
            SavedAutomations(savedAt, keep(workflows, WORKFLOW_KEYS), keep(tasks, TASK_KEYS))

        fun from(e: JsonElement?): SavedAutomations? {
            val o = e.obj() ?: return null
            if (o.long("v") != VERSION) return null
            return SavedAutomations(o.long("savedAt") ?: return null, keep(o["workflows"], WORKFLOW_KEYS), keep(o["tasks"], TASK_KEYS))
        }
    }
}
