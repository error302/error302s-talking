package io.error302.gateway.worker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import io.error302.gateway.data.SecureGatewayStore

/** After a device reboot, resume polling if the gateway is paired and not paused. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val store = SecureGatewayStore(context.applicationContext)
        if (store.deviceSecret == null || store.paused) return
        GatewayWorkScheduler.schedule(context)
        GatewayPollService.start(context)
    }
}
