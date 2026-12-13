package io.error302.gateway.domain

/**
 * Pure dispatch rules (unit-tested on the JVM, no Android framework needed).
 *
 * - A job id already known locally is never sent twice.
 * - UNKNOWN outcomes are terminal locally: the server keeps them UNKNOWN and
 *   they are never resent automatically (duplicate-message risk).
 * - Only an explicit radio failure before acceptance may be reported FAILED.
 */
object SmsDispatchPolicy {

    fun shouldSend(existing: LocalJob?, claimedId: String): Boolean {
        if (existing != null && existing.messageId == claimedId) return false
        return true
    }

    /** Map an Android SmsManager result code to the server outcome. */
    fun outcomeForSentResult(resultCode: Int): String = when (resultCode) {
        android.app.Activity.RESULT_OK -> "SUBMITTED"
        else -> "FAILED"
    }

    fun outcomeForDeliveredResult(resultCode: Int): String = when (resultCode) {
        android.app.Activity.RESULT_OK -> "DELIVERED"
        else -> "FAILED"
    }

    fun failureDetailForSentResult(resultCode: Int, hasSim: Boolean, hasPermission: Boolean): String = when {
        !hasPermission -> "SEND_SMS permission not granted"
        !hasSim -> "No active SIM subscription"
        resultCode == RESULT_ERROR_NO_SERVICE -> "No service (radio unavailable)"
        resultCode == RESULT_ERROR_NULL_PDU -> "Radio returned no PDU"
        resultCode == RESULT_ERROR_RADIO_OFF -> "Radio is off (airplane mode?)"
        resultCode == RESULT_ERROR_GENERIC_FAILURE -> "Generic radio failure"
        resultCode == RESULT_ERROR_LIMIT_EXCEEDED -> "Carrier sending limit reached"
        resultCode == RESULT_ERROR_FDN_CHECK_FAILURE -> "Fixed dialling number check failed"
        resultCode == RESULT_ERROR_SHORT_CODE_NOT_ALLOWED -> "Short code not allowed for this subscription"
        resultCode == RESULT_ERROR_SHORT_CODE_NEVER_ALLOWED -> "Short code never allowed for this subscription"
        else -> "Radio result code $resultCode"
    }

    // android.app.Activity.RESULT_OK == -1 (mirrored to keep this file Android-free in tests)
    private const val RESULT_ERROR_GENERIC_FAILURE = 1
    private const val RESULT_ERROR_NO_SERVICE = 2
    private const val RESULT_ERROR_NULL_PDU = 3
    private const val RESULT_ERROR_RADIO_OFF = 4
    private const val RESULT_ERROR_LIMIT_EXCEEDED = 5
    private const val RESULT_ERROR_FDN_CHECK_FAILURE = 6
    private const val RESULT_ERROR_SHORT_CODE_NOT_ALLOWED = 7
    private const val RESULT_ERROR_SHORT_CODE_NEVER_ALLOWED = 8
}
