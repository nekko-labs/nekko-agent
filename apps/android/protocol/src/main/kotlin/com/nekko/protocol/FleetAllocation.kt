package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Fleet's Allocation as the connected computer answers it (`fleet:allocation`, spec/automation/flow-map.md): which
 * computer takes which size of task, with which model, and where the next one goes. The iPhone's twin
 * (`FleetAllocation.swift`). The computer works all of it out; the phone shows it and sends one change at a time
 * (`fleet:setAllocation`).
 */
data class FleetAllocation(
    val preference: Preference,
    val next: Map<Size, Next>,
    val computers: List<Computer>,
    /** Whose Allocation this is on that computer: sent back with a change, which is refused once another profile is active there. */
    val profile: String? = null,
) {
    enum class Preference(val id: String) { BALANCED("Balanced"), DEDICATED("Dedicated"), PERSONAL("Personal") }
    enum class Size(val id: String) { QUICK("Quick"), STANDARD("Standard"), HEAVY("Heavy") }
    enum class When(val id: String) { ALWAYS("always"), IDLE("idle"), HOURS("hours"), OFF("off") }
    enum class Live(val id: String) {
        FREE("free"), PERSON("person"), WORKING("working"), STRAINED("strained"), HOURS("hours"), UNSET("unset"), PAUSED("paused"), OFFLINE("offline"), UNKNOWN("unknown")
    }

    /** [days]: 0 is Sunday. [from] and [to] are minutes into the day, on the clock of the computer running Fleet. */
    data class Hours(val days: Set<Int>, val from: Int, val to: Int) {
        /** It belongs to the day it starts on. */
        val overnight: Boolean get() = to < from

        internal fun json() = JsonObject(mapOf("days" to JsonArray(days.sorted().map { JsonPrimitive(it) }), "from" to JsonPrimitive(clock(from)), "to" to JsonPrimitive(clock(to))))

        companion object {
            val USUAL = Hours((0..6).toSet(), 18 * 60, 8 * 60)

            private fun clock(m: Int) = "${(m / 60).toString().padStart(2, '0')}:${(m % 60).toString().padStart(2, '0')}"

            private fun minutes(s: String?): Int? {
                val p = s.orEmpty().split(':')
                val h = p[0].toIntOrNull()?.takeIf { it in 0..23 } ?: return null
                val m = p.getOrNull(1)?.toIntOrNull()?.takeIf { it in 0..59 && p.size == 2 } ?: return null
                return h * 60 + m
            }

            internal fun from(v: JsonElement?): Hours? {
                val o = v.obj() ?: return null
                val days = o["days"].arr() ?: return null
                return Hours(days.mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }.filter { it in 0..6 }.toSet(), minutes(o.str("from")) ?: return null, minutes(o.str("to")) ?: return null)
            }
        }
    }

    data class Computer(
        val id: String,
        /** Null for the computer that answered. */
        val name: String?,
        val live: Live,
        val model: String?,
        /** Null until it says. */
        val loaded: List<String>?,
        val size: Size,
        val takes: When,
        val hours: Hours?,
        val isServer: Boolean,
    ) {
        /** What its Model menu offers: what is loaded, and the chosen one when it is not. */
        val models: List<String> get() = loaded.orEmpty().let { l -> if (model == null || model in l) l else l + model }
    }

    sealed interface Next {
        /** The next one goes to this computer. */
        data class To(val id: String) : Next
        data class Any(val computers: Int) : Next
        data object Waits : Next
        data object Nobody : Next
    }

    /** One thing a person changed. */
    sealed interface Change {
        data class Prefer(val preference: Preference) : Change
        /** Null takes the model away, so it takes no work. */
        data class Model(val id: String, val model: String?) : Change
        data class Largest(val id: String, val size: Size) : Change
        data class Takes(val id: String, val takes: When) : Change
        data class InHours(val id: String, val hours: Hours) : Change

        fun json(): JsonObject {
            fun host(id: String, vararg part: Pair<String, JsonElement>) = JsonObject(mapOf("hosts" to JsonObject(mapOf(id to JsonObject(part.toMap())))))
            return when (this) {
                is Prefer -> JsonObject(mapOf("preference" to JsonPrimitive(preference.id)))
                is Model -> host(id, "model" to JsonPrimitive(model.orEmpty()))
                is Largest -> host(id, "tier" to JsonPrimitive(size.id))
                is Takes -> host(id, "when" to JsonPrimitive(takes.id))
                is InHours -> host(id, "when" to JsonPrimitive(When.HOURS.id), "hours" to hours.json())
            }
        }
    }

    /** What is sent for a change made to this Allocation. */
    fun request(c: Change): JsonObject = profile?.let { JsonObject(c.json() + ("profile" to JsonPrimitive(it))) } ?: c.json()

    /** The change as it will read, until the computer answers with where work goes now. */
    fun applying(c: Change): FleetAllocation {
        fun edit(id: String, f: (Computer) -> Computer) = copy(computers = computers.map { if (it.id == id) f(it) else it })
        return when (c) {
            is Change.Prefer -> copy(preference = c.preference)
            is Change.Model -> edit(c.id) { it.copy(model = c.model) }
            is Change.Largest -> edit(c.id) { it.copy(size = c.size) }
            is Change.Takes -> edit(c.id) { it.copy(takes = c.takes, hours = it.hours ?: Hours.USUAL.takeIf { c.takes == When.HOURS }) }
            is Change.InHours -> edit(c.id) { it.copy(takes = When.HOURS, hours = c.hours) }
        }
    }

    companion object {
        /** Null while Fleet is off on the computer. */
        fun from(v: JsonElement?): FleetAllocation? {
            val o = v.obj() ?: return null
            val rows = o["computers"].arr() ?: return null
            val next = o["sizes"].arr().orEmpty().mapNotNull { it.obj() }.mapNotNull { s ->
                val size = Size.entries.firstOrNull { it.id == s.str("size") } ?: return@mapNotNull null
                val first = s["first"].arr().orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
                size to when {
                    first.size == 1 -> Next.To(first[0])
                    first.isNotEmpty() -> Next.Any(first.size)
                    (s.long("can") ?: 0) > 0 -> Next.Waits
                    else -> Next.Nobody
                }
            }.toMap()
            return FleetAllocation(
                Preference.entries.firstOrNull { it.id == o.str("preference") } ?: Preference.BALANCED, next,
                rows.mapNotNull { it.obj() }.mapNotNull { c ->
                    Computer(
                        id = c.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null,
                        name = c.str("name"),
                        live = Live.entries.firstOrNull { it.id == c.str("live") } ?: Live.UNKNOWN,
                        model = c.str("model")?.takeIf { it.isNotEmpty() },
                        loaded = c["loaded"].arr()?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content },
                        size = Size.entries.firstOrNull { it.id == c.str("tier") } ?: Size.STANDARD,
                        takes = When.entries.firstOrNull { it.id == c.str("when") } ?: When.IDLE,
                        hours = Hours.from(c["hours"]),
                        isServer = c.str("form") in setOf("server", "vm"),
                    )
                },
                o.str("profile"),
            )
        }
    }
}
