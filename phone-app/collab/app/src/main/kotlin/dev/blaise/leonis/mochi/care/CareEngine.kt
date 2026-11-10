package dev.blaise.leonis.mochi.care

import android.Manifest
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Environment
import android.os.PowerManager
import android.os.Process
import android.os.StatFs
import android.provider.CalendarContract
import android.util.Log
import dev.blaise.leonis.mochi.MochiPrefs
import dev.blaise.leonis.mochi.MochiService
import dev.blaise.mochi.Mood
import dev.blaise.mochi.care.CareInputs
import dev.blaise.mochi.care.NudgeKind
import dev.blaise.mochi.care.Nudges
import dev.blaise.mochi.care.Triage
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

/**
 * Mochi looking after the phone (design §6, and the §5 triage offer). Driven only by events the
 * service already receives (battery changes, unlocks, the sky alarm, which also fires at bedtime);
 * nothing polls. Every rule lives in [Nudges]; this gathers the inputs, keeps the memory and speaks.
 * Nothing here talks to the network.
 */
object CareEngine {
    enum class Trigger { BATTERY, UNLOCK, ALARM }

    private const val TAG = "Mochi"
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "mochi-care").apply { isDaemon = true } }

    fun check(context: Context, trigger: Trigger) {
        val app = context.applicationContext
        worker.execute { runCatching { run(app, trigger) }.onFailure { Log.w(TAG, "mochi: care check failed (${it.javaClass.simpleName})") } }
    }

    private fun run(ctx: Context, trigger: Trigger) {
        if (MochiPrefs(ctx).mochiOff) return
        val prefs = CarePrefs(ctx)
        // The sticky battery broadcast, the same source as the trigger (the property API can disagree with it).
        val batt = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = batt?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = batt?.getIntExtra(BatteryManager.EXTRA_SCALE, 100)?.takeIf { it > 0 } ?: 100
        val pct = if (level >= 0) level * 100 / scale else ctx.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val charging = batt?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)?.let { it != 0 } ?: ctx.getSystemService(BatteryManager::class.java).isCharging
        // Charging re-arms the low-battery line even when nobody is looking (the phone charges locked).
        prefs.memory.let { m -> Nudges.observeBattery(pct, charging, m).let { if (it != m) prefs.memory = it } }

        // Only while someone is looking: no lines into a dark pocket or over the lock screen.
        if (!ctx.getSystemService(PowerManager::class.java).isInteractive) return
        // An unlock can arrive while the keyguard still reports locked during its exit animation.
        if (trigger != Trigger.UNLOCK && ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked) return

        val settings = prefs.settings
        val now = System.currentTimeMillis()
        val t = ZonedDateTime.now()
        val dayStart = t.toLocalDate().atStartOfDay(t.zone).toInstant().toEpochMilli()
        val unlocked = trigger == Trigger.UNLOCK

        val offAt = prefs.screenOffAt
        if (unlocked) prefs.screenOffAt = 0L
        val listening = NoteStore.listener != null
        val shade = if (listening) Triage.relevant(NoteStore.notes.value, ctx.packageName) else emptyList()
        val awayMin = if (unlocked && offAt in 1..now) ((now - offAt) / 60_000).toInt() else null

        val inputs = CareInputs(
            nowMs = now,
            minuteOfDay = t.hour * 60 + t.minute,
            dayKey = t.year * 10_000 + t.monthValue * 100 + t.dayOfMonth,
            batteryPct = pct,
            charging = charging,
            freeBytes = StatFs(Environment.getDataDirectory().path).availableBytes,
            screenOnMinutesToday = if (unlocked && NudgeKind.SCREEN_TIME in settings.enabled) screenMinutes(ctx, dayStart, now) else null,
            unlockedNow = unlocked,
            awayMinutes = awayMin,
            newNotes = if (awayMin != null) shade.count { it.postedMs > offAt } else 0,
            triageLine = Triage.offerLine(shade),
            yesterdayKey = t.minusDays(1).let { y -> y.year * 10_000 + y.monthValue * 100 + y.dayOfMonth },
        )
        val (nudge, memory) = Nudges.next(inputs, settings, prefs.memory)
        prefs.memory = memory
        nudge ?: return

        val line = when (nudge.kind) {
            NudgeKind.MORNING -> morningLine(ctx, if (listening) shade.size else null, pct, now, dayStart)
            NudgeKind.TRIAGE -> "While you were away: ${nudge.line}."
            else -> nudge.line
        }
        val action = when (nudge.kind) {
            NudgeKind.TRIAGE -> BubbleAction.NOTES
            NudgeKind.MORNING -> if (shade.isNotEmpty()) BubbleAction.NOTES else BubbleAction.NONE
            NudgeKind.STORAGE -> BubbleAction.STORAGE
            else -> BubbleAction.NONE
        }
        val mood = when (nudge.kind) {
            NudgeKind.BATTERY, NudgeKind.STORAGE -> Mood.WORRIED
            NudgeKind.BEDTIME, NudgeKind.SCREEN_TIME -> Mood.SLEEPY
            NudgeKind.MORNING -> Mood.DONE
            NudgeKind.TRIAGE -> Mood.IDLE
        }
        MochiService.say(ctx, line, action, mood, keepMood = nudge.kind == NudgeKind.BEDTIME)
    }

    private fun morningLine(ctx: Context, notes: Int?, pct: Int, now: Long, dayStart: Long): String {
        val parts = mutableListOf("Good morning!")
        when (notes) {
            null -> {}
            0 -> parts += "Nothing waiting in your notifications."
            1 -> parts += "1 notification is waiting."
            else -> parts += "$notes notifications are waiting."
        }
        parts += "Battery at $pct%."
        firstEvent(ctx, now, dayStart + 24 * 3_600_000L)?.let { parts += "First up: $it." }
        return parts.joinToString(" ")
    }

    /** Today's next calendar event, "Maths at 08:00", when the person allowed Calendar. */
    private fun firstEvent(ctx: Context, from: Long, until: Long): String? {
        if (ctx.checkSelfPermission(Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) return null
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon().appendPath(from.toString()).appendPath(until.toString()).build()
        val cols = arrayOf(CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.ALL_DAY)
        return runCatching {
            ctx.contentResolver.query(uri, cols, null, null, "${CalendarContract.Instances.ALL_DAY} ASC, ${CalendarContract.Instances.BEGIN} ASC")?.use { c ->
                if (!c.moveToFirst()) return@use null
                val title = c.getString(0)?.trim().orEmpty().ifEmpty { "an event" }.take(60)
                if (c.getInt(2) == 1) "$title (all day)"
                else "$title at " + Instant.ofEpochMilli(c.getLong(1)).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("HH:mm"))
            }
        }.getOrNull()
    }

    /** Screen-on minutes since midnight, from the system's own screen on/off events; null without Usage access. */
    private fun screenMinutes(ctx: Context, from: Long, now: Long): Int? {
        val ops = ctx.getSystemService(AppOpsManager::class.java)
        if (ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName) != AppOpsManager.MODE_ALLOWED) return null
        val events = ctx.getSystemService(UsageStatsManager::class.java).queryEvents(from, now) ?: return null
        val e = UsageEvents.Event()
        var onSince: Long? = null
        var seen = false
        var total = 0L
        while (events.hasNextEvent()) {
            events.getNextEvent(e)
            when (e.eventType) {
                UsageEvents.Event.SCREEN_INTERACTIVE -> { if (onSince == null) onSince = e.timeStamp; seen = true }
                UsageEvents.Event.SCREEN_NON_INTERACTIVE -> {
                    // An "off" before any "on" means the screen was already on at midnight.
                    total += e.timeStamp - (onSince ?: if (!seen) from else e.timeStamp)
                    onSince = null; seen = true
                }
            }
        }
        onSince?.let { total += now - it }
        return (total / 60_000).toInt()
    }
}
