package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * A live room in memory, for tests (#5722): it answers as `apps/nekko-agent-api/src/share-live.ts` does, and like it
 * holds only sealed frames. [wire] is everything that went through it.
 */
class StandInRoom : WsTransport {
    private inner class Seat(val id: String, val person: String, val name: String, var role: String, val listener: WsListener) : WsConnection {
        var here = true
        override fun send(text: String): Boolean { if (here) heard(this, text); return here }
        override fun close(code: Int, reason: String) = drop(this, code)
        fun say(message: JsonObjectBuilder.() -> Unit) { if (here) buildJsonObject(message).toString().let { wire += it; listener.onMessage(it) } }
    }
    private class Grant(val person: String, val name: String, val role: String, val resume: LiveResume?)

    private val grants = mutableMapOf<String, Grant>()
    private val seats = mutableListOf<Seat>()
    private val log = mutableListOf<Pair<Long, Pair<String, String>>>()
    private var seq = 0L
    private var next = 0
    private var epoch = "epoch-1"
    val wire = mutableListOf<String>()
    var revision = 1L
    /** Whether anyone can connect. */
    var up = true
    val here get() = seats.map { it.name }

    /** Lets someone in, as `POST /v1/s/:id/live` does. */
    fun ticket(person: String, name: String, role: String, resume: LiveResume? = null): LiveTicket {
        val t = "t${next++}"
        grants[t] = Grant(person, name, role, resume)
        return LiveTicket(t, "wss://room.invalid/v1/live", "nekko-live.v1")
    }

    override fun open(url: String, listener: WsListener): WsConnection = error("a room takes its ticket as a subprotocol")
    override fun open(url: String, protocols: List<String>, listener: WsListener): WsConnection {
        check(protocols.size == 2 && protocols[0] == "nekko-live.v1" && "t" !in url.substringAfterLast('/')) { "$url $protocols" }
        val g = grants.remove(protocols[1].removePrefix("ticket.")) ?: error("ticket")
        val seat = Seat("c${next++}", g.person, g.name, g.role, listener)
        if (!up) return seat.also { it.here = false; listener.onClosed(1006, "") }
        seats += seat
        val resumed = g.resume?.epoch == epoch
        seat.say {
            put("t", "welcome"); put("me", seat.id); put("epoch", epoch); put("role", seat.role); put("revision", revision); put("seq", seq); put("resumed", resumed)
            who()
        }
        log.filter { !resumed || it.first > g.resume.seq }.forEach { (n, f) -> seat.say { put("t", "update"); put("seq", n); put("from", f.first); put("data", f.second) } }
        seat.say { put("t", "ready"); put("seq", seq) }
        meet(seat)
        return seat
    }

    private fun JsonObjectBuilder.who() {
        put("keeper", seats.firstOrNull { it.role == "editor" }?.id)
        putJsonArray("peers") { seats.forEach { s -> addJsonObject { put("id", s.id); put("person", s.person); put("name", s.name); put("role", s.role) } } }
    }
    private fun meet(but: Seat? = null) = seats.toList().forEach { if (it !== but) it.say { put("t", "peers"); who() } }

    private fun drop(s: Seat, code: Int) {
        if (!s.here) return
        s.here = false
        seats -= s
        s.listener.onClosed(code, "")
        meet()
    }

    private fun heard(s: Seat, raw: String) {
        wire += raw
        val f = Json.parseToJsonElement(raw) as JsonObject
        fun str(k: String) = (f[k] as? JsonPrimitive)?.content.orEmpty()
        val id = (f["id"] as? JsonPrimitive)?.longOrNull
        val t = str("t")
        if (t == "pong") return
        fun refuse(why: String) = s.say { put("t", "refused"); put("error", why); put("id", id) }
        if (s.role != "editor") return refuse("view-only")
        when (t) {
            "cursor" -> seats.toList().forEach { if (it !== s) it.say { put("t", "cursor"); put("from", s.id); put("data", str("data")) } }
            "seed", "update" -> {
                if (t == "seed" && log.isNotEmpty()) return refuse("seeded")
                if (t == "update" && log.isEmpty()) return refuse("not-seeded")
                log += ++seq to (s.id to str("data"))
                s.say { put("t", "ack"); put("id", id); put("seq", seq) }
                seats.toList().forEach { if (it !== s) it.say { put("t", "update"); put("seq", seq); put("from", s.id); put("data", str("data")) } }
            }
            "snapshot" -> {
                val upto = (f["upto"] as JsonPrimitive).longOrNull!!
                log.removeAll { it.first <= upto }
                log.add(0, upto to (s.id to str("data")))
                s.say { put("t", "ack"); put("id", id); put("seq", seq) }
            }
        }
    }

    /** Someone's connection drops, or everyone's. */
    fun cut(person: String? = null, code: Int = 1006) = seats.toList().forEach { if (person == null || it.person == person) drop(it, code) }
    fun role(person: String, role: String) {
        seats.filter { it.person == person }.forEach { it.role = role; it.say { put("t", "role"); put("role", role) } }
        meet()
    }
    /** A new version was stored, [live] from this room. */
    fun saved(revision: Long, live: Boolean) {
        this.revision = revision
        seats.toList().forEach { it.say { put("t", "saved"); put("revision", revision); put("live", live) } }
    }
    fun compact() = seats.firstOrNull { it.role == "editor" }?.say { put("t", "compact") }
    /** Nekko Cloud restarts: the room is empty and has another name. */
    fun restart() {
        log.clear()
        seq = 0
        epoch = "epoch-${next++}"
        cut()
    }
}
