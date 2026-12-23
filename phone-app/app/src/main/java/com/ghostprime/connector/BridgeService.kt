package com.ghostprime.connector

import android.app.Activity
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

// The phone-side analog of the Chrome extension: a foreground service that long-polls the bridge's
// /poll, runs each command via CommandExecutor, and POSTs the result to /result, all of it over the
// locked line (Line.kt). Identifies itself with a stable id + friendly name + kind=phone so it
// registers as a named device.
class BridgeService : Service() {
    @Volatile
    private var running = false
    private var worker: Thread? = null
    private val ui = Handler(Looper.getMainLooper())
    private var said = "" // on the notification
    private val watch = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { news.release() }
    }

    companion object {
        @Volatile
        var connected = false

        @Volatile
        var lastError: String = ""

        // True while the service is started, so the Connection tab can say Stopped vs Connecting.
        @Volatile
        var active = false

        /** The same for the notification. What only you can put right is said there too. */
        val words get() = when {
            connected -> "Connected to your laptop"
            "wrong token" in lastError -> "Pair with your laptop again"
            "too old" in lastError -> "Update Ghost-Prime on your laptop"
            lastError == AWAY -> "Waiting for your laptop's Wi-Fi"
            else -> "Looking for your laptop"
        }

        private const val AWAY = "this phone isn't in its Wi-Fi. It connects by itself when you're back."
        private const val SOON = 1_500L
        private const val SELDOM = 60_000L
        private val news = Semaphore(0)

        /** Waits so many milliseconds, or until there is news (true): a Wi-Fi came, or the app was opened. One long wait would stand still
         *  while the phone sleeps, and a minute could take half an hour. So it looks at the clock that goes on. */
        internal var pause: (Long) -> Boolean = { ms ->
            val end = SystemClock.elapsedRealtime() + ms
            var early = false
            while (!early && SystemClock.elapsedRealtime() < end) early = news.tryAcquire(minOf(ms, 2_000), TimeUnit.MILLISECONDS)
            early
        }

        /** On from now on. Only Stop ends it for good. */
        fun start(act: Activity) {
            Prefs.saveLink(act, true)
            act.startForegroundService(Intent(act, BridgeService::class.java))
            // Without this a strict phone ends it soon after the app is out of sight, and may not let it start again by itself.
            if (!act.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(act.packageName))
                runCatching { act.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${act.packageName}"))) }
        }

        /** It was on when the phone restarted, the app was updated or a battery saver ended it. If it still runs, it looks for the laptop now. */
        fun startIfWanted(c: Context) {
            news.release()
            if (active || !Prefs.link(c) || Prefs.host(c).isBlank()) return
            if (runCatching { c.startForegroundService(Intent(c, BridgeService::class.java)) }.isFailure) Notifications.linkOff(c)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android brings the service back after it had to free memory, and can then refuse to let it run as a
        // foreground service (12 and later). Stay off instead of crashing, and say so: one tap brings it back.
        if (!running) lastError = ""
        said = words
        if (runCatching { Notifications.startForeground(this, NotificationKind.BRIDGE) }.isFailure) {
            Notifications.linkOff(this)
            stopSelf()
            return START_NOT_STICKY
        }
        Notifications.clearLinkOff(this)
        active = true
        if (!running) {
            running = true
            // Any Wi-Fi or cable, not only the one Android prefers: that is never one without internet, and the laptop may be there.
            val near = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build()
            runCatching { getSystemService(ConnectivityManager::class.java).registerNetworkCallback(near, watch) }
            worker = Thread { loop() }.apply { isDaemon = true; start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        active = false
        connected = false
        runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(watch) }
        worker?.interrupt()
        Notifications.clearLink(this) // say() may have come between Android taking it away and this
        super.onDestroy()
    }

    /** Only when the words change: a notification that is sent again comes back after it was swiped away. */
    private fun say() = ui.post { if (running && said != words) { said = words; Notifications.link(this) } }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun loop() {
        val ctx = applicationContext
        val poll = "/poll?id=${enc(Prefs.deviceId(ctx))}&name=${enc(Prefs.deviceName())}&kind=phone&brand=${enc(Prefs.brand())}"
        var gap = SOON // until the next try. It grows, because every try wakes the radio, and most of the day no laptop may be there.
        while (running) {
            news.drainPermits() // from here on it may be too late for this try, so it ends the next pause
            if (Prefs.host(ctx).isBlank()) {
                connected = false
                lastError = "set the bridge host"
                sleep(SELDOM)
                continue
            }
            try {
                val answer = Line.ask(ctx, "GET", poll, null, 35000) { // longer than the server's 25 s long-poll hold
                    if (!connected) lastError = "reached ${Prefs.host(ctx)}, waiting for Ghost-Prime (the first reply can take 25 s)"
                }
                if (!running) break // stopped (or re-paired) while this poll was held: don't report or run anything
                if (answer.status != 200) throw LaptopApi.HttpError(answer.status, "poll HTTP ${answer.status}")
                connected = true
                lastError = ""
                gap = SOON
                say()
                handle(answer.body)
            } catch (e: Exception) {
                if (!running) break
                connected = false
                val away = e is IOException && Line.away(ctx)
                lastError = if (away) AWAY else e.message ?: e.toString()
                say()
                val early = if (away) rest(ctx) else sleep(gap)
                gap = if (early) SOON else minOf(gap * 2, if (MainActivity.front) 2 * SOON else SELDOM) // who looks at it doesn't wait a minute
            }
        }
    }

    private fun handle(body: String) {
        val trimmed = body.trim()
        if (trimmed.isEmpty() || trimmed == "{}") return // idle long-poll timeout
        val cmd = JSONObject(trimmed)
        val cid = cmd.optString("id", "")
        val name = cmd.optString("cmd", "")
        if (name.isEmpty()) return
        val args = cmd.optJSONObject("args") ?: JSONObject()
        val result = try {
            JSONObject().put("id", cid).put("ok", true).put("data", CommandExecutor.execute(applicationContext, name, args))
        } catch (e: Exception) {
            JSONObject().put("id", cid).put("ok", false).put("error", e.message ?: "error")
        }
        if (cid.isNotEmpty() && cid != "fire") postResult(result)
    }

    /** The laptop waits 25 seconds for this. When it is lost because the Wi-Fi is gone for a moment, the laptop takes the tap for not done
     *  and taps again, so it is sent until it arrives. Twice does no harm there. */
    private fun postResult(result: JSONObject) {
        val end = SystemClock.elapsedRealtime() + 20_000
        var gap = 500L
        do {
            try {
                Line.ask(applicationContext, "POST", "/result", result, 8000)
                return
            } catch (e: Exception) {
                if ((e as? LaptopApi.HttpError)?.code == 403 || SystemClock.elapsedRealtime() + gap > end) return
            }
            sleep(gap)
            gap *= 2
        } while (running)
    }

    /** Away from home there is nothing to knock at. Once a minute it looks at the phone's own networks, which needs no radio, for what
     *  comes without news: a hotspot, a cable. After a quarter of an hour it knocks all the same, in case that look is wrong. */
    private fun rest(ctx: Context): Boolean {
        repeat(15) { if (sleep(SELDOM) || !running || !Line.away(ctx)) return true }
        return false
    }

    private fun sleep(ms: Long) = try { pause(ms) } catch (_: InterruptedException) { false }
}
