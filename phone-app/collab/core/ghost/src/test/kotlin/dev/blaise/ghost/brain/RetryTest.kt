package dev.blaise.ghost.brain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class RetryTest {
    @Test fun busyCodesRetryThreeTimes() {
        assertTrue(Retry.shouldRetry(503, 0)); assertTrue(Retry.shouldRetry(503, 2)); assertFalse(Retry.shouldRetry(503, 3))
        assertEquals(3, Retry.WAITS_MS.size); assertEquals(2000L, Retry.WAITS_MS[0])
    }
    @Test fun keyAndQuotaErrorsNeverRetry() { assertFalse(Retry.shouldRetry(429, 0)); assertFalse(Retry.shouldRetry(403, 0)); assertFalse(Retry.shouldRetry(404, 0)) }
}
