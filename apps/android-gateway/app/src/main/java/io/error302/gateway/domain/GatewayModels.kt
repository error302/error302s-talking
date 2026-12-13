package io.error302.gateway.domain

/** Job lifecycle on the device. Mirrors the server states; never auto-resends UNKNOWN. */
enum class LocalJobState { CLAIMED_SENDING, SUBMITTED, DELIVERED, FAILED, UNKNOWN }

data class LocalJob(
    val messageId: String,
    val to: String,
    val body: String,
    val claimToken: String,
    val subscriptionId: Int?,
    val state: LocalJobState,
    val claimedAtMs: Long,
    val resultDetail: String = "",
)

data class SimInfo(
    val subscriptionId: Int,
    val displayName: String,
    val carrierName: String,
    val numberMasked: String,
    val isDefaultSmsSubscription: Boolean,
)

data class GatewayCounters(
    val queuedLocal: Int = 0,
    val submitted: Int = 0,
    val delivered: Int = 0,
    val failed: Int = 0,
    val unknown: Int = 0,
)

data class GatewayStatusSnapshot(
    val paired: Boolean,
    val connected: Boolean,
    val deviceName: String,
    val serverUrl: String,
    val selectedSubscriptionId: Int?,
    val sims: List<SimInfo>,
    val networkName: String,
    val batteryLevel: Int?,
    val charging: Boolean,
    val lastHeartbeatAtMs: Long?,
    val lastHeartbeatError: String = "",
    val paused: Boolean,
    val counters: GatewayCounters,
    val recentErrors: List<String>,
    val smsPermissionGranted: Boolean,
    val phoneStatePermissionGranted: Boolean,
)
