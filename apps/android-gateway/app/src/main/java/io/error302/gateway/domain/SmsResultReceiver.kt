package io.error302.gateway.domain

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import io.error302.gateway.data.GatewayRepository
import io.error302.gateway.data.SecureGatewayStore
import io.error302.gateway.worker.GatewayPollService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Receives the radio's sent/delivery intents for jobs this device dispatched.
 * Reports the outcome to error302 Connect immediately; never retries blindly.
 */
class SmsResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val messageId = intent.getStringExtra(EXTRA_MESSAGE_ID) ?: return
        val claimToken = intent.getStringExtra(EXTRA_CLAIM_TOKEN) ?: return
        val resultCode = resultCode
        val scope = CoroutineScope(Dispatchers.IO)
        scope.launch {
            val store = SecureGatewayStore(context.applicationContext)
            val repo = GatewayRepository(context.applicationContext, store)
            val isDeliveredIntent = intent.action == ACTION_DELIVERED
            val outcome = if (isDeliveredIntent) {
                SmsDispatchPolicy.outcomeForDeliveredResult(resultCode)
            } else {
                SmsDispatchPolicy.outcomeForSentResult(resultCode)
            }
            val detail = if (isDeliveredIntent) {
                SmsDispatchPolicy.failureDetailForSentResult(resultCode, hasSim = true, hasPermission = true)
            } else {
                SmsDispatchPolicy.failureDetailForSentResult(resultCode, hasSim = true, hasPermission = true)
            }
            repo.updateLocalOutcome(messageId, outcome, detail)
            repo.reportJobOutcome(messageId, claimToken, outcome, detail)
            GatewayPollService.pushLocalOutcome(context.applicationContext)
        }
    }

    companion object {
        const val ACTION_SENT = "io.error302.gateway.SMS_SENT"
        const val ACTION_DELIVERED = "io.error302.gateway.SMS_DELIVERED"
        const val EXTRA_MESSAGE_ID = "message_id"
        const val EXTRA_CLAIM_TOKEN = "claim_token"
    }
}
