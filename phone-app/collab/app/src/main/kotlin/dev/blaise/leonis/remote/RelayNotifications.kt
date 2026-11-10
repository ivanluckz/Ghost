package dev.blaise.leonis.remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import dev.blaise.leonis.MainActivity

/**
 * Channels "Alerts" and "Approvals" (high importance), plus a silent "Connection" channel for the
 * foreground service's own notification. An approval notification has Deny only; tapping it
 * opens the card in the app, where Allow happens.
 */
class RelayNotifications(private val context: Context) {
    private val nm = context.getSystemService(NotificationManager::class.java)

    fun ensureChannels() {
        nm.createNotificationChannel(NotificationChannel(ALERTS, "Alerts", NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(APPROVALS, "Approvals", NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel(CONNECTION, "Connection", NotificationManager.IMPORTANCE_MIN))
    }

    fun post(n: PhoneNotification) {
        ensureChannels()
        val channel = if (n.channel == Channel.APPROVALS) APPROVALS else ALERTS
        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_TAB, if (n.channel == Channel.APPROVALS || n.tag.startsWith("answer:")) MainActivity.TAB_CHAT else MainActivity.TAB_ALERTS)
        val b = Notification.Builder(context, channel)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(n.title)
            .setContentText(n.text)
            .setStyle(Notification.BigTextStyle().bigText(n.text))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, n.tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        if (n.channel == Channel.APPROVALS && n.requestId != null && n.callId != null) {
            val deny = Intent(context, DenyReceiver::class.java)
                .putExtra(DenyReceiver.EXTRA_REQUEST, n.requestId)
                .putExtra(DenyReceiver.EXTRA_CALL, n.callId)
            val pi = PendingIntent.getBroadcast(context, n.tag.hashCode(), deny, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            b.addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Deny", pi).build())
            b.setCategory(Notification.CATEGORY_REMINDER)
        }
        try {
            nm.notify(n.tag, 0, b.build())
        } catch (e: SecurityException) {
            // POST_NOTIFICATIONS not granted: the app still shows everything on screen.
        }
    }

    fun cancel(tag: String) = nm.cancel(tag, 0)

    fun connection(): Notification {
        ensureChannels()
        val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return Notification.Builder(context, CONNECTION)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Spectre phone relay")
            .setContentText("Connected to the desktop")
            .setOngoing(true)
            .setContentIntent(PendingIntent.getActivity(context, 1, open, PendingIntent.FLAG_IMMUTABLE))
            .build()
    }

    companion object {
        const val ALERTS = "alerts"
        const val APPROVALS = "approvals"
        const val CONNECTION = "connection"
    }
}
