package com.ghostprime.connector

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import java.io.IOException
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

// No internet? Then the Assistant's task waits for it and goes on where it was, instead of failing with everything it had
// done (PhoneAgent.next). shared/internet.js does the same in the other apps. "Connected" only means that there is Wi-Fi,
// so when a request gets lost this looks whether anything answers at all: if something does, it is the AI that can't be reached.
object Internet {
    const val LONGEST = 12 * 3_600_000L // then a task gives up
    private const val PLACE = "https://www.gstatic.com/generate_204" // Google's address for just this question

    /** Any answer counts, a refusal too: the way there works. [ai] is for a network that blocks Google's address.
     *  (A Wi-Fi's own login page fails here, on its certificate.) */
    fun works(ai: String) = answers(PLACE) || answers(URL(ai).let { "${it.protocol}://${it.authority}/" })

    private fun answers(url: String) = try {
        val c = AiClient.open(url)
        c.requestMethod = "HEAD"
        c.instanceFollowRedirects = false
        c.connectTimeout = 6000
        c.readTimeout = 6000
        try { c.responseCode > 0 } finally { c.disconnect() }
    } catch (e: IOException) { false }

    /** Blocks until there is internet again (true), or until it is [over] (false). Android says when a network works
     *  again. Looking now and then is for when it doesn't: some phones refuse to tell, and a check can be blocked. */
    fun await(c: Context, ai: String, over: () -> Boolean): Boolean {
        val phone = c.getSystemService(ConnectivityManager::class.java)
        val news = Semaphore(0)
        val watch = object : ConnectivityManager.NetworkCallback() {
            private var good = false
            override fun onAvailable(network: Network) { good = false }
            override fun onCapabilitiesChanged(network: Network, can: NetworkCapabilities) {
                val now = can.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                if (now && !good) news.release()
                good = now
            }
        }
        val watching = runCatching { phone.registerDefaultNetworkCallback(watch) }.isSuccess
        try {
            var looked = SystemClock.elapsedRealtime()
            var gap = 5_000L
            while (!over()) {
                val told = news.tryAcquire(300, TimeUnit.MILLISECONDS)
                if (!told && SystemClock.elapsedRealtime() - looked < gap) continue
                gap = if (told) 5_000L else minOf(gap * 2, 60_000L)
                if (works(ai)) return true
                looked = SystemClock.elapsedRealtime()
            }
            return false
        } finally { if (watching) runCatching { phone.unregisterNetworkCallback(watch) } }
    }

    /** The AI's own "now" is from before the wait: "in ten minutes" would come out wrong, and some things are too late. */
    fun note(since: Long, now: Long = System.currentTimeMillis()): String {
        fun say(form: String, t: Long) = SimpleDateFormat(form, Locale.UK).format(Date(t))
        return "[Note from Ghost-Prime, not from the user: there was no internet from ${say("HH:mm", since)} until now, ${say("HH:mm", now)} on ${say("EEEE d MMMM", now)}. " +
            "Times in the user's request (\"in ten minutes\") count from when they asked. If it is too late for something, ask before you do it. " +
            "The phone may have been used meanwhile, so look before you tap.]"
    }
}
