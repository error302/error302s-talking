package io.error302.gateway.worker

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import io.error302.gateway.R
import io.error302.gateway.data.GatewayRepository
import io.error302.gateway.data.SecureGatewayStore
import io.error302.gateway.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Foreground service that polls error302 Connect for SMS jobs over outbound
 * HTTPS. Declared as dataSync; the persistent notification is the Android
 * contract for keeping this alive while the UI is closed.
 */
class GatewayPollService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
        startForegroundWithNotification("Gateway running — waiting for messages.")
        val repo = GatewayRepository(applicationContext, SecureGatewayStore(applicationContext))
        loop = scope.launch {
            repo.pollLoop {
                // Counters changed locally (e.g. radio result); refresh the notification text.
                startForegroundWithNotification("Gateway running.")
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundWithNotification("Gateway running.")
        return START_STICKY
    }

    override fun onDestroy() {
        loop?.cancel()
        scope.cancel()
        super.onDestroy()
    }

    private fun ensureChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, "error302 Gateway", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Keeps the SMS gateway polling in the background."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun startForegroundWithNotification(text: String) {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pending = PendingIntent.getActivity(
            this, 0, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_gateway_notification)
            .setContentTitle("error302 Gateway")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pending)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    companion object {
        private const val CHANNEL_ID = "gateway_poll"
        private const val NOTIFICATION_ID = 3021

        fun start(context: Context) {
            val intent = Intent(context, GatewayPollService::class.java)
            try {
                androidx.core.content.ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, GatewayPollService::class.java))
        }

        fun pushLocalOutcome(context: Context) {
            scopeRefresh(context)
        }

        private fun scopeRefresh(context: Context) {
            // Lightweight: restarting the sticky service re-reads counters on next tick.
            val intent = Intent(context, GatewayPollService::class.java)
            runCatching { context.startService(intent) }
        }
    }
}
