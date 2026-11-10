package dev.blaise.leonis.control

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.blaise.leonis.MainActivity
import dev.blaise.leonis.remote.ControlGate
import dev.blaise.leonis.remote.PhoneControlHandler
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * v2 P7: the app's side of phone control. Holds the [ControlGate] (the user's toggle + whether the
 * accessibility service is connected), the [PhoneControlHandler] RemoteHub plugs into the engine, and
 * the "LEONIS is controlling this phone" notification with its Stop action.
 */
object PhoneControl {
    data class Status(val enabled: Boolean = false, val serviceOn: Boolean = false, val sessionActive: Boolean = false, val stoppedByUser: Boolean = false)

    private const val PREFS = "phone_control"
    private const val KEY_ENABLED = "enabled"
    private const val CHANNEL = "control"
    private const val NOTE_TAG = "control"

    val gate = ControlGate()
    @Volatile var service: LeonisAccessibilityService? = null
        private set
    private lateinit var appContext: Context
    private val _status = MutableStateFlow(Status())
    val status: StateFlow<Status> = _status
    private val ticker = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "leonis-control").apply { isDaemon = true } }

    val handler: PhoneControlHandler = PhoneControlHandler(gate, { service }, onSession = { active -> sessionChanged(active) })

    @Synchronized
    fun init(context: Context) {
        if (::appContext.isInitialized) return
        appContext = context.applicationContext
        gate.setEnabled(appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false))
        ticker.scheduleWithFixedDelay({ handler.tick() }, 10, 10, TimeUnit.SECONDS)
        publish()
    }

    fun setEnabled(on: Boolean) {
        gate.setEnabled(on)
        appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, on).apply()
        if (!on) cancelNote()
        publish()
    }

    /** The notification's Stop: control off until the user enables it again; commands get "stopped by user". */
    fun stop() {
        gate.stop()
        appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, false).apply()
        cancelNote()
        publish()
    }

    fun serviceConnected(s: LeonisAccessibilityService) {
        init(s)
        service = s
        gate.serviceOn = true
        publish()
    }

    fun serviceDisconnected() {
        service = null
        ScreenWatch.update(null, false)
        gate.serviceOn = false
        if (::appContext.isInitialized) cancelNote()
        publish()
    }

    private fun sessionChanged(active: Boolean) {
        if (active) postNote() else cancelNote()
        publish()
    }

    private fun publish() {
        _status.value = Status(gate.enabled, gate.serviceOn, gate.sessionActive, gate.stoppedByUser)
    }

    private fun postNote() {
        if (!::appContext.isInitialized) return
        val nm = appContext.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Phone control", NotificationManager.IMPORTANCE_HIGH))
        val stop = PendingIntent.getBroadcast(appContext, 7, Intent(appContext, StopControlReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val open = PendingIntent.getActivity(
            appContext, 8,
            Intent(appContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_LINK),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(appContext, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Your laptop is controlling this phone")
            .setContentText("Ends after 2 minutes without a command. Tap Stop to end it now.")
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Stop", stop).build())
            .build()
        try {
            nm.notify(NOTE_TAG, 0, n)
        } catch (e: SecurityException) {
            // POST_NOTIFICATIONS denied: the Link tab still shows the session and has Stop.
        }
    }

    private fun cancelNote() {
        if (!::appContext.isInitialized) return
        appContext.getSystemService(NotificationManager::class.java).cancel(NOTE_TAG, 0)
    }
}

/** The notification's Stop action. */
class StopControlReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        PhoneControl.init(context)
        PhoneControl.stop()
    }
}
