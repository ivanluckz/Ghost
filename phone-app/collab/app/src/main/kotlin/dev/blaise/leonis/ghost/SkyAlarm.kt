package dev.blaise.leonis.ghost

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Wakes at the next sky change (a band edge or midnight) to redraw the widget, switch the icon and
 * refresh the buddy, then schedules the next one. Inexact and allowed while idle: a minute late is fine.
 */
object SkyAlarm {
    private const val REQUEST = 40

    fun schedule(context: Context) {
        val minutes = SkyState.minutesToNextChange(context)
        val at = System.currentTimeMillis() + minutes * 60_000L + 5_000L // a few seconds past the edge
        val am = context.getSystemService(AlarmManager::class.java)
        am.setAndAllowWhileIdle(AlarmManager.RTC, at, pending(context))
    }

    /** Everything that shows the sky, refreshed now. */
    fun refreshAll(context: Context) {
        val look = SkyState.look(context)
        GhostWidget.updateAll(context, look)
        IconSwitcher.apply(context, look)
        if (GhostService.wanted(context)) GhostService.refresh(context)
        val care = dev.blaise.leonis.ghost.care.CarePrefs(context)
        if (!dev.blaise.ghost.care.Nudges.quiet(SkyState.minuteOfDay(System.currentTimeMillis()), care.settings)) GhostService.wake()
    }

    private fun pending(context: Context): PendingIntent = PendingIntent.getBroadcast(
        context, REQUEST, Intent(context, Receiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    class Receiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            refreshAll(context)
            schedule(context)
            // Bedtime is one of the sky's edges, so the goodnight rides on this alarm.
            dev.blaise.leonis.ghost.care.CareEngine.check(context, dev.blaise.leonis.ghost.care.CareEngine.Trigger.ALARM)
        }
    }
}
