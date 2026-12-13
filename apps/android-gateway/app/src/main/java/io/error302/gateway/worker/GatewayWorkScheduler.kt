package io.error302.gateway.worker

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import io.error302.gateway.data.GatewayRepository
import io.error302.gateway.data.SecureGatewayStore
import java.util.concurrent.TimeUnit

/**
 * WorkManager backstop: if the foreground service is killed (battery saver,
 * reboot), periodic work resumes polling within one interval. Reconciliation
 * of stale jobs also runs here so restarts never duplicate sends.
 */
object GatewayWorkScheduler {

    fun schedule(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<GatewayPollWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            UNIQUE_WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request,
        )
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context.applicationContext).cancelUniqueWork(UNIQUE_WORK_NAME)
    }

    const val UNIQUE_WORK_NAME = "error302-gateway-poll"
}

class GatewayPollWorker(context: Context, params: androidx.work.WorkerParameters) :
    androidx.work.CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val store = SecureGatewayStore(applicationContext)
        if (store.deviceSecret == null || store.paused) return Result.success()
        val repo = GatewayRepository(applicationContext, store)
        return runCatching {
            repo.sendHeartbeat().getOrThrow()
            repo.refreshConfiguration().getOrThrow()
            if (!store.paused) repo.pollAndDispatch()
            repo.reconcileStaleJobs()
            Result.success()
        }.getOrElse { Result.retry() }
    }
}
