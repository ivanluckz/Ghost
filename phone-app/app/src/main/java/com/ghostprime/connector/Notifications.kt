package com.ghostprime.connector

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.pm.ServiceInfo

enum class NotificationKind { BRIDGE, SCREEN }

// Foreground-service notifications. minSdk 30, so channels + typed startForeground are always present.
object Notifications {
    private const val CHANNEL = "ghost_connector"
    private const val BRIDGE_ID = 1001
    private const val SCREEN_ID = 1002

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
            .setOngoing(true)
            .build()
    }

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

    fun clearAttention(c: Context) {
        (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(ATTENTION_ID)
    }

    fun startForeground(service: Service, kind: NotificationKind) {
        val (id, text, type) = when (kind) {
            NotificationKind.BRIDGE -> Triple(BRIDGE_ID, "Connected to Ghost-Prime", ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            NotificationKind.SCREEN -> Triple(SCREEN_ID, "Screen capture ready", ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        }
        service.startForeground(id, build(service, text), type)
    }
}
