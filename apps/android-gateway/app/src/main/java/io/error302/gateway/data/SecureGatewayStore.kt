package io.error302.gateway.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import io.error302.gateway.BuildConfig
import io.error302.gateway.domain.LocalJob

/**
 * Encrypted local storage (AndroidX Security). Holds the device credential,
 * pairing state and the persistent local job ledger. SMS bodies are kept only
 * until the radio result arrives, then cleared.
 */
class SecureGatewayStore(context: Context) {
    private val appContext = context.applicationContext
    private val prefs: SharedPreferences by lazy {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, BuildConfig.CONNECT_BASE_URL) ?: BuildConfig.CONNECT_BASE_URL
        set(value) { prefs.edit().putString(KEY_SERVER_URL, value.trimEnd('/')).apply() }

    var deviceSecret: String?
        get() = prefs.getString(KEY_DEVICE_SECRET, null)
        set(value) {
            if (value.isNullOrBlank()) prefs.edit().remove(KEY_DEVICE_SECRET).apply()
            else prefs.edit().putString(KEY_DEVICE_SECRET, value).apply()
        }

    var deviceDisplayName: String
        get() = prefs.getString(KEY_DEVICE_NAME, "error302 Gateway") ?: "error302 Gateway"
        set(value) { prefs.edit().putString(KEY_DEVICE_NAME, value).apply() }

    var selectedSubscriptionId: Int?
        get() = if (prefs.contains(KEY_SUBSCRIPTION_ID)) prefs.getInt(KEY_SUBSCRIPTION_ID, -1).takeIf { it >= 0 } else null
        set(value) {
            val e = prefs.edit()
            if (value == null) e.remove(KEY_SUBSCRIPTION_ID) else e.putInt(KEY_SUBSCRIPTION_ID, value)
            e.apply()
        }

    var paused: Boolean
        get() = prefs.getBoolean(KEY_PAUSED, false)
        set(value) { prefs.edit().putBoolean(KEY_PAUSED, value).apply() }

    var dailyLimit: Int
        get() = prefs.getInt(KEY_DAILY_LIMIT, 200)
        set(value) { prefs.edit().putInt(KEY_DAILY_LIMIT, value).apply() }

    var lastHeartbeatAtMs: Long?
        get() = prefs.getLong(KEY_LAST_HEARTBEAT, 0L).takeIf { it > 0 }
        set(value) { prefs.edit().putLong(KEY_LAST_HEARTBEAT, value ?: 0L).apply() }

    // ---- Persistent local job ledger (survives restarts) ----

    fun putJob(job: LocalJob) {
        prefs.edit().putString(jobKey(job.messageId), serializeJob(job)).apply()
    }

    fun getJob(messageId: String): LocalJob? {
        val raw = prefs.getString(jobKey(messageId), null) ?: return null
        return deserializeJob(raw)
    }

    fun allJobs(): List<LocalJob> =
        prefs.all.entries
            .filter { it.key.startsWith(PREFIX_JOB) }
            .mapNotNull { (it.value as? String)?.let { raw -> deserializeJob(raw) } }
            .sortedBy { it.claimedAtMs }

    fun clearJobBody(messageId: String) {
        val job = getJob(messageId) ?: return
        putJob(job.copy(body = ""))
    }

    fun removeJob(messageId: String) { prefs.edit().remove(jobKey(messageId)).apply() }

    private fun jobKey(messageId: String) = PREFIX_JOB + messageId

    private fun serializeJob(job: LocalJob): String {
        // Tab/newline-safe: fields are escaped before joining.
        fun esc(s: String): String = s.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n")
        return listOf(
            esc(job.messageId), esc(job.to), esc(job.body), esc(job.claimToken),
            job.subscriptionId?.toString() ?: "", job.state.name, job.claimedAtMs.toString(),
            esc(job.resultDetail),
        ).joinToString("\t")
    }

    private fun deserializeJob(raw: String): LocalJob? {
        val parts = raw.split("\t")
        if (parts.size < 7) return null
        fun unesc(s: String): String = s.replace("\\n", "\n").replace("\\t", "\t").replace("\\\\", "\\")
        val state = runCatching { io.error302.gateway.domain.LocalJobState.valueOf(parts[5]) }.getOrNull() ?: return null
        return LocalJob(
            messageId = unesc(parts[0]), to = unesc(parts[1]), body = unesc(parts[2]),
            claimToken = unesc(parts[3]),
            subscriptionId = parts[4].toIntOrNull(),
            state = state, claimedAtMs = parts[6].toLongOrNull() ?: 0L,
            resultDetail = if (parts.size > 7) unesc(parts[7]) else "",
        )
    }

    companion object {
        private const val PREFS_NAME = "error302_gateway_secure"
        private const val PREFIX_JOB = "job:"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_DEVICE_SECRET = "device_secret"
        private const val KEY_DEVICE_NAME = "device_name"
        private const val KEY_SUBSCRIPTION_ID = "subscription_id"
        private const val KEY_PAUSED = "paused"
        private const val KEY_DAILY_LIMIT = "daily_limit"
        private const val KEY_LAST_HEARTBEAT = "last_heartbeat_ms"
    }
}
