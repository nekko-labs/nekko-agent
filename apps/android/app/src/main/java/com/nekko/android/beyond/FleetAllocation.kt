package com.nekko.android.beyond

import com.nekko.protocol.Channels
import com.nekko.protocol.FleetAllocation
import com.nekko.protocol.FleetAllocation.Change
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

sealed interface AllocationNotice {
    data object Offline : AllocationNotice
    data object NotSaved : AllocationNotice
    data class Refused(val why: String) : AllocationNotice
}

/** [allocation] is null when there is none to show: Fleet is off there, the computer is older, or it was not read yet. */
data class AllocationState(val allocation: FleetAllocation? = null, val notice: AllocationNotice? = null)

/**
 * Fleet's Allocation on the connected computer (the iPhone's twin): read while it is looked at, and changed one choice
 * at a time. A change shows at once and is sent once, never later; when the computer does not take it, what is saved
 * shows again.
 */
class FleetAllocationController(
    private val host: MapHost,
    private val computerName: () -> String,
    private val scope: CoroutineScope,
    /** Tapping days is many choices and one change. */
    private val settleMs: Long = 600,
) {
    private val _state = MutableStateFlow(AllocationState())
    val state: StateFlow<AllocationState> = _state.asStateFlow()

    /** What was read is thrown away when a change was made meanwhile: it is from before it. */
    private var changes = 0
    private var sending = 0
    private val turning = HashMap<String, Job>()

    suspend fun load() {
        if (!host.online() || sending > 0 || turning.isNotEmpty()) return
        val at = changes
        try {
            val read = FleetAllocation.from(host.caller.call(Channels.FLEET_ALLOCATION))
            if (at == changes) _state.update { it.copy(allocation = read) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // A computer from before this refuses it. Any other failure keeps what was read last.
            if (refusal(e)?.code == "channel-denied") _state.update { it.copy(allocation = null) }
        }
    }

    fun change(c: Change) {
        val now = _state.value.allocation ?: return
        if (!host.online()) return _state.update { it.copy(notice = AllocationNotice.Offline) }
        changes++
        _state.value = AllocationState(now.applying(c))
        if (c is Change.InHours) {
            turning.remove(c.id)?.cancel()
            turning[c.id] = scope.launch {
                delay(settleMs)
                turning.remove(c.id)
                send(now.request(c))
            }
        } else {
            // Hours still being chosen would come back over a later choice of when it takes work.
            if (c is Change.Takes) turning.remove(c.id)?.cancel()
            scope.launch { send(now.request(c)) }
        }
    }

    private suspend fun send(c: JsonObject) {
        sending++
        try {
            host.caller.call(Channels.FLEET_SET_ALLOCATION, c)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(notice = refusal(e)?.message(computerName())?.let(AllocationNotice::Refused) ?: AllocationNotice.NotSaved) }
        } finally {
            sending--
        }
        load()
    }

    private fun refusal(e: Exception): PhoneRefusal? = (e as? RelayException)?.refusal ?: PhoneRefusal.parse(e.message)
}
