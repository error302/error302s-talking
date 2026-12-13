package io.error302.gateway.data

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import androidx.core.content.ContextCompat
import io.error302.gateway.BuildConfig
import io.error302.gateway.domain.GatewayCounters
import io.error302.gateway.domain.GatewayStatusSnapshot
import io.error302.gateway.domain.LocalJob
import io.error302.gateway.domain.LocalJobState
import io.error302.gateway.domain.SimInfo
import io.error302.gateway.domain.SmsDispatchPolicy
import io.error302.gateway.domain.SmsResultReceiver
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Owns gateway sending. One rule drives everything: a message id already in the
 * local ledger is never sent again, and an uncertain radio outcome stays
 * UNKNOWN instead of triggering a duplicate send.
 */
class GatewayRepository(
    private val context: Context,
    private val store: SecureGatewayStore,
) {
    private val api = ConnectApi({ store.serverUrl }) { store.deviceSecret }

    val hasSmsPermission: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED

    val hasPhoneStatePermission: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED

    fun sims(): List<SimInfo> {
        if (!hasPhoneStatePermission) return emptyList()
        val manager = context.getSystemService(SubscriptionManager::class.java) ?: return emptyList()
        return try {
            manager.activeSubscriptionInfoList.orEmpty().map { info ->
                SimInfo(
                    subscriptionId = info.subscriptionId,
                    displayName = info.displayName?.toString()?.ifBlank { "SIM ${info.simSlotIndex + 1}" } ?: "SIM ${info.simSlotIndex + 1}",
                    carrierName = info.carrierName?.toString() ?: "",
                    numberMasked = maskNumber(info.number),
                    isDefaultSmsSubscription = getDefaultSmsSubscriptionId() == info.subscriptionId,
                )
            }
        } catch (_: SecurityException) {
            emptyList()
        }
    }

    private fun getDefaultSmsSubscriptionId(): Int =
        try { SubscriptionManager.getDefaultSmsSubscriptionId() } catch (_: Exception) { -1 }

    private fun maskNumber(number: String?): String {
        val digits = number?.replace(Regex("[^0-9+]"), "") ?: return ""
        return if (digits.length <= 5) "••••" else digits.take(4) + "•••" + digits.takeLast(2)
    }

    fun networkName(): String {
        val telephony = context.getSystemService(android.telephony.TelephonyManager::class.java)
        return try {
            telephony?.networkOperatorName?.ifBlank { telephony.simOperatorName } ?: ""
        } catch (_: Exception) { "" }
    }

    fun batteryLevel(): Int? {
        val manager = context.getSystemService(BatteryManager::class.java) ?: return null
        val level = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        return level.takeIf { it in 0..100 }
    }

    fun isCharging(): Boolean {
        val manager = context.getSystemService(BatteryManager::class.java) ?: return false
        val status = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_STATUS)
        return status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
    }

    fun counters(): GatewayCounters {
        val jobs = store.allJobs()
        return GatewayCounters(
            queuedLocal = jobs.count { it.state == LocalJobState.CLAIMED_SENDING },
            submitted = jobs.count { it.state == LocalJobState.SUBMITTED },
            delivered = jobs.count { it.state == LocalJobState.DELIVERED },
            failed = jobs.count { it.state == LocalJobState.FAILED },
            unknown = jobs.count { it.state == LocalJobState.UNKNOWN },
        )
    }

    suspend fun snapshot(): GatewayStatusSnapshot = withContext(Dispatchers.IO) {
        val simList = sims()
        GatewayStatusSnapshot(
            paired = store.deviceSecret != null,
            connected = store.lastHeartbeatAtMs?.let { System.currentTimeMillis() - it < 3 * 60_000 } ?: false,
            deviceName = store.deviceDisplayName,
            serverUrl = store.serverUrl,
            selectedSubscriptionId = store.selectedSubscriptionId,
            sims = simList,
            networkName = networkName(),
            batteryLevel = batteryLevel(),
            charging = isCharging(),
            lastHeartbeatAtMs = store.lastHeartbeatAtMs,
            paused = store.paused,
            counters = counters(),
            recentErrors = store.allJobs().filter { it.state == LocalJobState.FAILED || it.state == LocalJobState.UNKNOWN }
                .takeLast(5).map { "${maskNumber(it.to)}: ${it.resultDetail.ifBlank { it.state.name }}" },
            smsPermissionGranted = hasSmsPermission,
            phoneStatePermissionGranted = hasPhoneStatePermission,
        )
    }

    /** Send one heartbeat. Returns the server's pause flag when present. */
    suspend fun sendHeartbeat(): Result<Boolean> = runCatching {
        val c = counters()
        val resp = api.heartbeat(
            batteryLevel = batteryLevel(),
            networkName = networkName(),
            simLabel = sims().firstOrNull { it.subscriptionId == store.selectedSubscriptionId }?.displayName ?: "",
            queuedLocal = c.queuedLocal, submitted = c.submitted, delivered = c.delivered, failed = c.failed,
            paused = store.paused,
            appVersion = BuildConfig.VERSION_NAME,
            subscriptionId = store.selectedSubscriptionId,
        )
        store.lastHeartbeatAtMs = System.currentTimeMillis()
        resp["paused"]?.jsonPrimitive?.booleanOrNull ?: store.paused
    }

    suspend fun refreshConfiguration(): Result<Unit> = runCatching {
        val config = api.configuration()
        val gateway = config["gateway"]?.jsonObject
        gateway?.let {
            // Server is authoritative for pause state and daily limit.
            store.paused = it["paused"]?.jsonPrimitive?.booleanOrNull ?: store.paused
            it["dailyLimit"]?.jsonPrimitive?.intOrNull?.let { limit -> store.dailyLimit = limit }
        }
    }

    /**
     * Claim a batch, send each job once through SmsManager (explicit SIM slot
     * when the device supports it), and report the radio outcome.
     */
    suspend fun pollAndDispatch(): Int {
        if (store.paused || store.deviceSecret == null) return 0
        if (!hasSmsPermission) return 0
        val jobs = try {
            api.claimJobs(5)
        } catch (e: ConnectApiException) {
            throw e
        }
        var sent = 0
        for (job in jobs) {
            val existing = store.getJob(job.id)
            if (!SmsDispatchPolicy.shouldSend(existing, job.id)) continue
            val local = LocalJob(
                messageId = job.id, to = job.to, body = job.body, claimToken = job.claimToken,
                subscriptionId = store.selectedSubscriptionId, state = LocalJobState.CLAIMED_SENDING,
                claimedAtMs = System.currentTimeMillis(),
            )
            store.putJob(local)
            dispatch(local)
            sent++
        }
        return sent
    }

    private fun dispatch(job: LocalJob) {
        val smsManager: SmsManager = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && job.subscriptionId != null) {
                context.getSystemService(SmsManager::class.java)
                    ?.createForSubscriptionId(job.subscriptionId) ?: fallbackSmsManager()
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
        } catch (_: Exception) {
            @Suppress("DEPRECATION")
            SmsManager.getDefault()
        }

        val sentIntent = resultIntent(SmsResultReceiver.ACTION_SENT, job)
        val deliveredIntent = resultIntent(SmsResultReceiver.ACTION_DELIVERED, job)
        try {
            smsManager.sendTextMessage(job.to, null, job.body, sentIntent, deliveredIntent)
        } catch (e: Exception) {
            // Radio refused before acceptance: explicit failure, safe to report FAILED.
            val detail = e.message ?: "SmsManager threw ${e.javaClass.simpleName}"
            updateLocalOutcome(job.messageId, "FAILED", detail)
        }
    }

    private fun fallbackSmsManager(): SmsManager {
        @Suppress("DEPRECATION")
        return SmsManager.getDefault()
    }

    private fun resultIntent(action: String, job: LocalJob): PendingIntent {
        val intent = Intent(context, SmsResultReceiver::class.java).apply {
            this.action = action
            putExtra(SmsResultReceiver.EXTRA_MESSAGE_ID, job.messageId)
            putExtra(SmsResultReceiver.EXTRA_CLAIM_TOKEN, job.claimToken)
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val requestCode = (job.messageId.hashCode() and 0x7fffffff) + if (action == SmsResultReceiver.ACTION_DELIVERED) 1 else 0
        return PendingIntent.getBroadcast(context, requestCode, intent, flags)
    }

    fun updateLocalOutcome(messageId: String, outcome: String, detail: String) {
        val job = store.getJob(messageId) ?: return
        val state = when (outcome.uppercase()) {
            "SUBMITTED" -> LocalJobState.SUBMITTED
            "DELIVERED" -> LocalJobState.DELIVERED
            "FAILED" -> LocalJobState.FAILED
            else -> LocalJobState.UNKNOWN
        }
        store.putJob(job.copy(state = state, resultDetail = detail))
        if (state == LocalJobState.DELIVERED || state == LocalJobState.FAILED) {
            store.clearJobBody(messageId)
        }
    }

    suspend fun reportJobOutcome(messageId: String, claimToken: String, outcome: String, detail: String) {
        runCatching {
            api.reportStatus(messageId, claimToken, outcome.uppercase(), detail)
        }
        // Even if the report fails, the local ledger keeps the job; the next poll
        // reconciles by message id (the server ignores duplicate local sends).
    }

    /**
     * Reconcile jobs whose radio result never arrived (app restart, etc.).
     * Anything still CLAIMED_SENDING after a grace period is UNKNOWN on the
     * server — reported as such, never resent.
     */
    suspend fun reconcileStaleJobs(graceMs: Long = 5 * 60_000): Int {
        var reconciled = 0
        val now = System.currentTimeMillis()
        for (job in store.allJobs()) {
            if (job.state != LocalJobState.CLAIMED_SENDING) continue
            if (now - job.claimedAtMs < graceMs) continue
            updateLocalOutcome(job.messageId, "UNKNOWN", "No radio result after restart; outcome uncertain, not resent.")
            reportJobOutcome(job.messageId, job.claimToken, "UNKNOWN", "No radio result after restart; outcome uncertain, not resent.")
            reconciled++
        }
        return reconciled
    }

    suspend fun pollLoop(onTick: () -> Unit) {
        while (true) {
            runCatching {
                sendHeartbeat().getOrThrow()
                refreshConfiguration().getOrThrow()
                if (!store.paused) pollAndDispatch()
                reconcileStaleJobs()
            }
            onTick()
            delay(20_000)
        }
    }
}
