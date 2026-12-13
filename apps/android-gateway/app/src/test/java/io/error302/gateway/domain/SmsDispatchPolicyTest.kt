package io.error302.gateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsDispatchPolicyTest {
    private val job = LocalJob(
        messageId = "m1", to = "+254712345678", body = "code 123456", claimToken = "t",
        subscriptionId = null, state = LocalJobState.CLAIMED_SENDING, claimedAtMs = 0L,
    )

    @Test fun neverResendsAKnownMessageId() {
        assertFalse(SmsDispatchPolicy.shouldSend(job, "m1"))
        assertTrue(SmsDispatchPolicy.shouldSend(job, "m2"))
        assertTrue(SmsDispatchPolicy.shouldSend(null, "m1"))
    }

    @Test fun sentOkIsSubmittedNeverDelivered() {
        assertEquals("SUBMITTED", SmsDispatchPolicy.outcomeForSentResult(android.app.Activity.RESULT_OK))
        assertEquals("FAILED", SmsDispatchPolicy.outcomeForSentResult(1))
    }

    @Test fun deliveryReportOkIsDelivered() {
        assertEquals("DELIVERED", SmsDispatchPolicy.outcomeForDeliveredResult(android.app.Activity.RESULT_OK))
        assertEquals("FAILED", SmsDispatchPolicy.outcomeForDeliveredResult(2))
    }

    @Test fun failureReasonsAreSpecific() {
        assertEquals("No active SIM subscription", SmsDispatchPolicy.failureDetailForSentResult(1, hasSim = false, hasPermission = true))
        assertEquals("SEND_SMS permission not granted", SmsDispatchPolicy.failureDetailForSentResult(1, hasSim = true, hasPermission = false))
    }
}
