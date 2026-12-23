package com.ghostprime.connector

import android.app.Service
import android.content.Intent
import android.os.IBinder
import org.json.JSONObject
import java.net.URLEncoder

// The phone-side analog of the Chrome extension: a foreground service that long-polls the bridge's
// /poll, runs each command via CommandExecutor, and POSTs the result to /result, all of it over the
// locked line (Line.kt). Identifies itself with a stable id + friendly name + kind=phone so it
// registers as a named device.
class BridgeService : Service() {
    @Volatile
    private var running = false
    private var worker: Thread? = null

    companion object {
        @Volatile
        var connected = false

        @Volatile
        var lastError: String = ""

        // True while the service is started, so the Connection tab can say Stopped vs Connecting.
        @Volatile
        var active = false
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android brings the service back after it had to free memory, and can then refuse to let it run as a
        // foreground service (12 and later). Stay off instead of crashing: Start connector works as always.
        if (runCatching { Notifications.startForeground(this, NotificationKind.BRIDGE) }.isFailure) {
            stopSelf()
            return START_NOT_STICKY
        }
        active = true
        if (!running) {
            running = true
            worker = Thread { loop() }.apply { isDaemon = true; start() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        active = false
        connected = false
        worker?.interrupt()
        super.onDestroy()
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun loop() {
        val ctx = applicationContext
        val poll = "/poll?id=${enc(Prefs.deviceId(ctx))}&name=${enc(Prefs.deviceName())}&kind=phone&brand=${enc(Prefs.brand())}"
        while (running) {
            if (Prefs.host(ctx).isBlank()) {
                connected = false
                lastError = "set the bridge host"
                sleep(1500)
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
                handle(answer.body)
            } catch (e: Exception) {
                if (!running) break
                connected = false
                lastError = e.message ?: e.toString()
                sleep(1500)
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

    private fun postResult(result: JSONObject) {
        try {
            Line.ask(applicationContext, "POST", "/result", result, 15000)
        } catch (_: Exception) {
        }
    }

    private fun sleep(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (_: InterruptedException) {
        }
    }
}
