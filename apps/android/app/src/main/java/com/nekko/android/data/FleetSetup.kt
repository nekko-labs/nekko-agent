package com.nekko.android.data

import com.nekko.protocol.Channels
import com.nekko.protocol.ComputerUse
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** Fleet is an experiment: only a computer that shows it offers its setup here. True at launch. */
const val FLEET_LAUNCHED = false

/** Whether Computers offers to set up Fleet (#5794). */
fun offersFleetSetup(s: ComputersState): Boolean = FLEET_LAUNCHED || s.pcSettings.fleet

/** One computer on *Set up on which computer?*, and what opening setup there does. */
data class FleetSetupComputer(val computer: Computer, val state: State) {
    enum class State {
        /** Nobody is using it: the window opens. */
        FREE,
        /** Someone is, or it can't tell: it gets a notification. */
        IN_USE,
        /** It answers, but didn't say whether someone is there. */
        ONLINE,
        CONNECTING,
        /** Asleep, off, or its connection is turned off here. */
        AWAY,
    }

    val ready: Boolean get() = state == State.FREE || state == State.IN_USE || state == State.ONLINE
}

/** What the computer showed when asked for Fleet setup. */
enum class FleetSetupShown { WINDOW, NOTICE }

/** Every computer of this phone, the ones that can open setup first, else in their own order. */
suspend fun ComputersRepository.fleetSetupComputers(timeoutMs: Long = 4_000): List<FleetSetupComputer> = coroutineScope {
    val s = state.value
    s.computers.map { pc ->
        async {
            val use = callerFor(pc.id)?.let { c ->
                try {
                    ComputerUse.from(c.callWithTimeout(timeoutMs, Channels.ACTIVITY_STATE))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    null
                }
            }
            val state = when (s.connOf(pc.id)) {
                RelayState.ONLINE -> when {
                    use == null -> FleetSetupComputer.State.ONLINE
                    use.userActive || use.headless -> FleetSetupComputer.State.IN_USE
                    else -> FleetSetupComputer.State.FREE
                }
                RelayState.CONNECTING -> FleetSetupComputer.State.CONNECTING
                else -> FleetSetupComputer.State.AWAY
            }
            FleetSetupComputer(pc, state)
        }
    }.awaitAll().sortedBy { if (it.ready) 0 else 1 }
}

/**
 * Has the computer show Fleet setup on its screen, over its own link: the active computer stays as
 * it is. Throws with words for the owner when it could not be shown.
 */
suspend fun ComputersRepository.openFleetSetup(id: String): FleetSetupShown {
    val name = state.value.computers.firstOrNull { it.id == id }?.name ?: DEFAULT_COMPUTER_NAME
    val caller = callerFor(id) ?: throw RelayException("$name isn’t connected.")
    val reply = try {
        // The computer waits up to 5 seconds for its app to answer.
        caller.callWithTimeout(15_000, Channels.FLEET_OPEN_SETUP)
    } catch (e: RelayException) {
        throw RelayException(e.refusal?.message(name) ?: e.message.orEmpty(), e.refusal, e.afterSend, e.fromComputer)
    }
    return when (((reply as? JsonObject)?.get("shown") as? JsonPrimitive)?.contentOrNull) {
        "window" -> FleetSetupShown.WINDOW
        "notice" -> FleetSetupShown.NOTICE
        else -> throw RelayException("$name didn’t say whether it opened. Look at its screen.")
    }
}
