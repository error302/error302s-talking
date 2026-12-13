package io.error302.gateway.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.error302.gateway.BuildConfig
import io.error302.gateway.data.GatewayRepository
import io.error302.gateway.data.SecureGatewayStore
import io.error302.gateway.domain.GatewayStatusSnapshot
import io.error302.gateway.worker.GatewayPollService
import io.error302.gateway.worker.GatewayWorkScheduler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class GatewayTab { OVERVIEW, ACTIVITY, NETWORK, PAIRING, SECURITY, DIAGNOSTICS }

data class GatewayUiState(
    val snapshot: GatewayStatusSnapshot? = null,
    val tab: GatewayTab = GatewayTab.OVERVIEW,
    val busy: Boolean = false,
    val message: String = "",
    val pairingUrl: String = "",
    val pairingSecret: String = "",
    val pairingName: String = "",
    val pairingError: String = "",
    val serviceRunning: Boolean = false,
)

class GatewayViewModel(application: Application) : AndroidViewModel(application) {

    private val store = SecureGatewayStore(application)
    private val repo = GatewayRepository(application, store)

    private val _state = MutableStateFlow(GatewayUiState(pairingUrl = store.serverUrl))
    val state: StateFlow<GatewayUiState> = _state.asStateFlow()

    init {
        refresh()
    }

    fun selectTab(tab: GatewayTab) {
        _state.value = _state.value.copy(tab = tab)
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            val snap = repo.snapshot()
            _state.value = _state.value.copy(snapshot = snap, pairingUrl = store.serverUrl)
        }
    }

    fun onPairingUrlChange(value: String) {
        _state.value = _state.value.copy(pairingUrl = value)
    }

    fun onPairingSecretChange(value: String) {
        _state.value = _state.value.copy(pairingSecret = value, pairingError = "")
    }

    fun onPairingNameChange(value: String) {
        _state.value = _state.value.copy(pairingName = value)
    }

    fun savePairing() {
        val s = _state.value
        val secret = s.pairingSecret.trim()
        if (secret.isBlank()) {
            _state.value = s.copy(pairingError = "Paste the device secret from the Connect admin console.")
            return
        }
        if (s.pairingUrl.isBlank()) {
            _state.value = s.copy(pairingError = "Enter the Connect server address.")
            return
        }
        store.serverUrl = s.pairingUrl.trim()
        store.deviceSecret = secret
        if (s.pairingName.isNotBlank()) store.deviceDisplayName = s.pairingName.trim()
        _state.value = _state.value.copy(
            pairingSecret = "",
            pairingError = "",
            busy = true,
            message = "Paired. Testing the connection…",
        )
        viewModelScope.launch {
            val heartbeat = repo.sendHeartbeat()
            val running = heartbeat.isSuccess
            _state.value = _state.value.copy(
                busy = false,
                message = if (running) "Connected to error302 Connect." else "Saved, but the server did not answer. Check the address and network.",
                serviceRunning = running,
            )
            if (running) startGatewayService()
            refresh()
        }
    }

    fun unpair() {
        store.deviceSecret = null
        stopGatewayService()
        _state.value = _state.value.copy(message = "Unpaired. The device secret was removed from this phone.")
        refresh()
    }

    fun setPaused(paused: Boolean) {
        store.paused = paused
        _state.value = _state.value.copy(message = if (paused) "Gateway paused. No new messages will be claimed." else "Gateway resumed.")
        if (paused) stopGatewayService() else startGatewayService()
        refresh()
    }

    fun selectSubscription(id: Int?) {
        store.selectedSubscriptionId = id
        refresh()
    }

    fun setDailyLimit(value: Int) {
        store.dailyLimit = value.coerceIn(10, 5000)
        refresh()
    }

    fun testHeartbeat() {
        _state.value = _state.value.copy(busy = true, message = "Sending heartbeat…")
        viewModelScope.launch {
            val result = repo.sendHeartbeat()
            _state.value = _state.value.copy(
                busy = false,
                message = result.fold(
                    onSuccess = { "Heartbeat accepted by error302 Connect." },
                    onFailure = { "Heartbeat failed: ${it.message}" },
                ),
            )
            refresh()
        }
    }

    fun reconcileNow() {
        _state.value = _state.value.copy(busy = true, message = "Checking for uncertain jobs…")
        viewModelScope.launch {
            val count = withContext(Dispatchers.IO) { repo.reconcileStaleJobs() }
            _state.value = _state.value.copy(
                busy = false,
                message = if (count == 0) "No uncertain jobs found." else "Marked $count uncertain job(s) UNKNOWN. They were not resent.",
            )
            refresh()
        }
    }

    fun clearLocalJobs() {
        viewModelScope.launch(Dispatchers.IO) {
            store.allJobs().forEach { store.removeJob(it.messageId) }
        }
        _state.value = _state.value.copy(message = "Local job ledger cleared.")
        refresh()
    }

    private fun startGatewayService() {
        GatewayPollService.start(getApplication())
        GatewayWorkScheduler.schedule(getApplication())
        _state.value = _state.value.copy(serviceRunning = true)
    }

    private fun stopGatewayService() {
        GatewayPollService.stop(getApplication())
        GatewayWorkScheduler.cancel(getApplication())
        _state.value = _state.value.copy(serviceRunning = false)
    }

    fun appVersion(): String = BuildConfig.VERSION_NAME
}
