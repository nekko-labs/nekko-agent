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
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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
 * at a time. A change shows at once and is sent once, never later; when the computer does not take it, it is taken back,
 * read or not.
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

    /** What the computer is known to have. What shows is this with the changes it has not answered yet. */
    private var saved: FleetAllocation? = null
    private val unanswered = LinkedHashMap<Int, Change>()
    private val writes = Mutex()
    private val turning = HashMap<String, Pair<Int, Job>>()

    internal fun warnIfPending(previous: FleetAllocationController) {
        if (previous.unanswered.isNotEmpty() || previous.state.value.notice == AllocationNotice.Offline) {
            _state.update { it.copy(notice = AllocationNotice.Offline) }
        }
    }

    suspend fun load() {
        if (!host.online() || unanswered.isNotEmpty()) return
        val at = changes
        try {
            val read = FleetAllocation.from(host.caller.call(Channels.FLEET_ALLOCATION))
            if (at == changes) show(read)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // A computer from before this refuses it. Any other failure keeps what was read last.
            if (refusal(e)?.code == "channel-denied") show(null)
        }
    }

    fun change(c: Change) {
        val now = _state.value.allocation ?: return
        if (!host.online()) return _state.update { it.copy(notice = AllocationNotice.Offline) }
        val number = ++changes
        val epoch = host.linkEpoch
        // Hours still being chosen would come back over a later choice of when it takes work.
        val id = (c as? Change.InHours)?.id ?: (c as? Change.Takes)?.id
        if (id != null) turning.remove(id)?.let { (before, job) -> job.cancel(); unanswered.remove(before) }
        unanswered[number] = c
        show(saved, notice = null)
        if (c is Change.InHours) {
            turning[c.id] = number to scope.launch {
                delay(settleMs)
                turning.remove(c.id)
                send(now.request(c), c, number, epoch)
            }
        } else {
            scope.launch { send(now.request(c), c, number, epoch) }
        }
    }

    private fun show(saved: FleetAllocation?, notice: AllocationNotice? = _state.value.notice) {
        this.saved = saved
        _state.value = AllocationState(unanswered.values.fold(saved) { a, c -> a?.applying(c) }, notice)
    }

    private suspend fun send(request: JsonObject, c: Change, number: Int, epoch: Long) = writes.withLock {
        if (!host.online() || epoch != host.linkEpoch) {
            unanswered.remove(number)
            show(saved, AllocationNotice.Offline)
            return@withLock
        }
        try {
            host.caller.call(Channels.FLEET_SET_ALLOCATION, request)
            unanswered.remove(number)
            show(saved?.applying(c))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            unanswered.remove(number)
            show(saved, refusal(e)?.message(computerName())?.let(AllocationNotice::Refused) ?: AllocationNotice.NotSaved)
        }
        load()
    }

    private fun refusal(e: Exception): PhoneRefusal? = (e as? RelayException)?.refusal ?: PhoneRefusal.parse(e.message)
}

/** Owned by one repository. Reopening the screen on the same link joins the same pending edits. */
class AllocationSession {
    private var current: FleetAllocationController? = null
    private var key: Pair<String?, Long>? = null

    fun forLink(id: String?, epoch: Long, create: () -> FleetAllocationController): FleetAllocationController {
        val next = id to epoch
        if (key == next) current?.let { return it }
        return create().also { replacement ->
            if (key?.first == id) current?.let { replacement.warnIfPending(it) }
            current = replacement
            key = next
        }
    }
}
