package io.error302.gateway

import android.app.Application
import androidx.work.Configuration
import androidx.work.WorkManager

class GatewayApplication : Application(), Configuration.Provider {
    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().build()

    override fun onCreate() {
        super.onCreate()
        // Safe: WorkManager may already be initialised by the default provider.
        runCatching { WorkManager.getInstance(this) }
    }
}
