package com.nekko.android.beyond

import com.nekko.android.data.Caller
import com.nekko.protocol.AutomationTask
import com.nekko.protocol.AutomationWorkflow
import com.nekko.protocol.Channels
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.RelayException
import com.nekko.protocol.UsageSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** What the Automations screen draws. */
data class AutomationsState(
    val tasks: List<AutomationTask> = emptyList(),
    val workflows: List<AutomationWorkflow> = emptyList(),
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
) {
    val isEmpty: Boolean get() = tasks.isEmpty() && workflows.isEmpty()
}

/** Whether the connected computer has any automations, for the welcome. The map reads and changes them ([AutomationMapController]). */
class AutomationsController(private val caller: Caller) {
    private val _state = MutableStateFlow(AutomationsState())
    val state: StateFlow<AutomationsState> = _state.asStateFlow()

    suspend fun load() {
        _state.update { it.copy(loading = true) }
        try {
            val (t, w) = coroutineScope {
                val t = async { caller.call(Channels.TASKS_LIST) }
                val w = async { caller.call(Channels.WORKFLOWS_LIST) }
                t.await() to w.await()
            }
            _state.update { it.copy(tasks = AutomationTask.list(t), workflows = AutomationWorkflow.list(w), error = null) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(error = e.message ?: "Couldn’t read the automations.") }
        }
        _state.update { it.copy(loading = false, loaded = true) }
    }
}
