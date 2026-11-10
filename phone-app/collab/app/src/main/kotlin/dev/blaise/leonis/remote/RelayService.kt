package dev.blaise.leonis.remote

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log

/**
 * A `remoteMessaging` foreground service that keeps the relay stream open while a phone turn is
 * in flight: started on send (and while pairing), stopped 2 min after the last `done` with nothing
 * pending, or kept up by "Stay connected".
 */
class RelayService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var holding = false
    private var startedAt = 0L

    private val check = object : Runnable {
        override fun run() {
            val s = RemoteHub.state.value
            val idleSince = maxOf(s.lastDoneAt, startedAt)
            val busy = s.inFlight || s.phase == Phase.PAIRING
            val stop = s.phase == Phase.UNPAIRED || s.phase == Phase.REJECTED || s.phase == Phase.EXPIRED ||
                (!RemoteHub.stayConnected && !busy && System.currentTimeMillis() - idleSince >= LINGER_MS)
            if (stop) stopSelf() else handler.postDelayed(this, CHECK_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        RemoteHub.init(this)
        val n = RelayNotifications(this).connection()
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
            } else {
                startForeground(NOTIFICATION_ID, n)
            }
        } catch (e: Exception) {
            // Not allowed from the background right now: the poll job still delivers.
            Log.w(TAG, "relay: foreground service refused (${e.javaClass.simpleName})")
            stopSelf()
            return START_NOT_STICKY
        }
        startedAt = System.currentTimeMillis()
        if (!holding) {
            holding = true
            RemoteHub.hold()
        }
        handler.removeCallbacks(check)
        handler.postDelayed(check, CHECK_MS)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(check)
        if (holding) {
            holding = false
            RemoteHub.release()
        }
        super.onDestroy()
    }

    companion object {
        private const val TAG = "leonis"
        private const val NOTIFICATION_ID = 7
        private const val LINGER_MS = 2 * 60_000L
        private const val CHECK_MS = 15_000L

        fun start(context: Context) {
            try {
                context.startForegroundService(Intent(context, RelayService::class.java))
            } catch (e: Exception) {
                Log.w(TAG, "relay: could not start the relay service (${e.javaClass.simpleName})")
            }
        }
    }
}
