package com.ghostprime.connector

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.RemoteInput
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build

// The working notification's buttons. Declared in the manifest as not exported, so no other app can
// hand the Assistant a task.
class TaskReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action == Notifications.ACTION_WAKE_OFF) {
            Prefs.saveWake(c, false)
            WakeService.stop(c)
            return
        }
        Engine.init(c)
        if (i.action == Notifications.ACTION_STOP) Engine.stopAll()
        else RemoteInput.getResultsFromIntent(i)?.getCharSequence(Notifications.KEY_TASK)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { if (!Engine.submit(it) && Lock.on(c)) Notifications.attention(c, Engine.UNLOCK) }
        // Posting again is what ends the reply field's spinner.
        if (Engine.running) Notifications.running(c, Engine.queue.size) else Notifications.clearRunning(c)
    }
}

enum class NotificationKind { BRIDGE, SCREEN, WAKE }

// Foreground-service notifications. minSdk 30, so channels + typed startForeground are always present.
object Notifications {
    private const val CHANNEL = "ghost_connector"
    private const val BRIDGE_ID = 1001
    private const val SCREEN_ID = 1002
    private const val REQ_NOTIF = 7002

    /** Android 13+ hides every notification until the user allows them; older versions need no prompt. */
    fun ensurePermission(act: Activity) {
        if (Build.VERSION.SDK_INT >= 33 &&
            act.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            act.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIF)
        }
    }

    private fun ensureChannel(c: Context) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Ghost-Prime Connector", NotificationManager.IMPORTANCE_LOW)
            )
        }
    }

    private fun build(c: Context, text: String): Notification {
        ensureChannel(c)
        return Notification.Builder(c, CHANNEL)
            .setContentTitle("Ghost-Prime")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent))
            .setContentIntent(openApp(c))
            .setOngoing(true)
            .build()
    }

    private const val LINK_OFF_ID = 1020

    /** The notification of the link to the laptop says what it is doing now. */
    fun link(c: Context) = (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(BRIDGE_ID, build(c, BridgeService.words))
    fun clearLink(c: Context) = (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(BRIDGE_ID)

    /** The link should be on, but Android didn't let it start from the background. Opening the app starts it. */
    fun linkOff(c: Context) {
        ensureChannel(c)
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(LINK_OFF_ID, Notification.Builder(c, CHANNEL)
            .setContentTitle("The link to your laptop is off").setContentText("Tap to turn it back on").setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent)).setContentIntent(openApp(c)).setAutoCancel(true).build())
    }

    fun clearLinkOff(c: Context) = (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(LINK_OFF_ID)

    private const val ATTENTION_CHANNEL = "ghost_attention"
    private const val ATTENTION_ID = 1003

    /** "Ghost-Prime needs you": the Assistant is waiting for an approval or an answer while
     *  another app is in front. Tapping it opens the app on the waiting card. */
    fun attention(c: Context, text: String) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(ATTENTION_CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(ATTENTION_CHANNEL, "Ghost-Prime needs you", NotificationManager.IMPORTANCE_HIGH))
        }
        val open = android.app.PendingIntent.getActivity(c, 0,
            android.content.Intent(c, MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or android.content.Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT)
        nm.notify(ATTENTION_ID, Notification.Builder(c, ATTENTION_CHANNEL)
            .setContentTitle("Ghost-Prime needs you")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build())
    }

    const val ACTION_ADD = "com.ghostprime.connector.ADD_TASK"
    const val ACTION_STOP = "com.ghostprime.connector.STOP_TASK"
    const val ACTION_WAKE_OFF = "com.ghostprime.connector.WAKE_OFF"
    const val KEY_TASK = "task"
    private const val RUNNING_ID = 1004

    /** Shown while the Assistant works in other apps: queue another task (the keyboard's mic works
     *  too) or stop, without leaving the app it is using. Silent; the replies go to TaskReceiver. */
    fun running(c: Context, queued: Int) {
        ensureChannel(c)
        fun act(action: String, code: Int, flag: Int) = android.app.PendingIntent.getBroadcast(c, code,
            Intent(action, null, c, TaskReceiver::class.java), flag or android.app.PendingIntent.FLAG_UPDATE_CURRENT)
        // The system writes the typed text into the intent, so this one has to be mutable (it only goes to this app).
        val add = act(ACTION_ADD, 1, if (Build.VERSION.SDK_INT >= 31) android.app.PendingIntent.FLAG_MUTABLE else 0)
        val stop = act(ACTION_STOP, 2, android.app.PendingIntent.FLAG_IMMUTABLE)
        val icon = android.graphics.drawable.Icon.createWithResource(c, R.drawable.ic_stat_ghost)
        val n = Notification.Builder(c, CHANNEL)
            .setContentTitle(if (Engine.offline) "Ghost-Prime is waiting for the internet" else "Ghost-Prime is working")
            .setContentText(if (queued == 0) "Add a task and it runs next" else "$queued queued")
            .setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(icon, "Add a task", add)
                .addRemoteInput(RemoteInput.Builder(KEY_TASK).setLabel("What next?").build()).build())
            .addAction(Notification.Action.Builder(icon, "Stop", stop).build())
            .build()
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(RUNNING_ID, n)
    }

    private const val WAKE_ID = 1005
    private const val ASLEEP_ID = 1006

    private fun openApp(c: Context) = android.app.PendingIntent.getActivity(c, 3,
        Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), android.app.PendingIntent.FLAG_IMMUTABLE)

    /** "Hey Ghost" is on in the settings but not listening; opening the app is what starts it. */
    fun wakeAsleep(c: Context, why: String = "Tap to turn \"Hey Ghost\" back on") {
        ensureChannel(c)
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(ASLEEP_ID, Notification.Builder(c, CHANNEL)
            .setContentTitle("Hey Ghost is off").setContentText(why).setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent)).setContentIntent(openApp(c)).setAutoCancel(true).build())
    }

    fun clearWakeAsleep(c: Context) = (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(ASLEEP_ID)

    private fun wake(c: Context): Notification {
        ensureChannel(c)
        val off = android.app.PendingIntent.getBroadcast(c, 4, Intent(ACTION_WAKE_OFF, null, c, TaskReceiver::class.java), android.app.PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(c, CHANNEL).setContentTitle("Say \"Hey Ghost\"")
            .setContentText("Listening on this phone only").setSmallIcon(R.drawable.ic_stat_ghost)
            .setColor(c.getColor(R.color.gp_accent)).setOngoing(true).setContentIntent(openApp(c))
            .addAction(Notification.Action.Builder(null, "Turn off", off).build()).build()
    }

    fun clearRunning(c: Context) {
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(RUNNING_ID)
    }

    fun clearAttention(c: Context) {
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(ATTENTION_ID)
    }

    fun startForeground(service: Service, kind: NotificationKind) {
        if (kind == NotificationKind.WAKE) return service.startForeground(WAKE_ID, wake(service), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        val (id, text, type) = when (kind) {
            NotificationKind.BRIDGE -> Triple(BRIDGE_ID, BridgeService.words, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            NotificationKind.SCREEN -> Triple(SCREEN_ID, "Screen capture ready", ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            NotificationKind.WAKE -> return // above
        }
        service.startForeground(id, build(service, text), type)
    }
}
