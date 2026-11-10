package dev.blaise.leonis.mochi.brain

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Environment
import android.os.StatFs
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.ContactsContract
import android.provider.Settings
import android.app.Notification
import android.app.NotificationChannel
import dev.blaise.leonis.R
import dev.blaise.mochi.brain.Jobs
import dev.blaise.mochi.brain.ToolCall
import dev.blaise.mochi.brain.ToolResult
import dev.blaise.mochi.brain.ToolRunner
import dev.blaise.leonis.mochi.care.NoteStore
import dev.blaise.mochi.care.Note
import dev.blaise.mochi.care.Triage
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Calendar

/**
 * Mochi's hands (design §5): every job in one place. A missing permission comes back as an error
 * result that names the Phone-tab switch which grants it, so Mochi can say so. Calls and messages
 * only open the dialler or the messaging app; nothing is ever sent silently.
 */
class PhoneJobs(private val context: Context, private val screen: ScreenJobs) : ToolRunner {
    private val app = context.applicationContext

    override fun run(call: ToolCall): ToolResult = try {
        if (call.name in Jobs.SCREEN) screen.run(call) else job(call)
    } catch (e: SecurityException) {
        ToolResult(call.id, call.name, "The phone would not allow that (${e.message ?: "permission"}). Check Mochi's permissions in the Phone tab.", error = true)
    } catch (e: Exception) {
        ToolResult(call.id, call.name, "That didn't work: ${e.javaClass.simpleName} ${e.message ?: ""}".trim(), error = true)
    }

    private fun job(c: ToolCall): ToolResult {
        fun str(k: String) = c.args[k]?.jsonPrimitive?.contentOrNull
        fun int(k: String) = c.args[k]?.jsonPrimitive?.intOrNull ?: c.args[k]?.jsonPrimitive?.doubleOrNull?.toInt()
        fun ok(text: String) = ToolResult(c.id, c.name, text)
        fun no(text: String) = ToolResult(c.id, c.name, text, error = true)
        return when (c.name) {
            "open_app" -> {
                val url = str("url")
                if (!url.isNullOrBlank()) { launch(Intent(Intent.ACTION_VIEW, Uri.parse(url))); ok("Opened the link.") }
                else {
                    val name = str("name") ?: return no("Which app?")
                    val pkg = findApp(name) ?: return no("No app called \"$name\" is installed. Installed apps include: ${launcherApps().keys.sorted().take(40).joinToString(", ")}")
                    val i = app.packageManager.getLaunchIntentForPackage(pkg) ?: return no("\"$name\" has no screen to open.")
                    launch(i); Thread.sleep(1200); ok("Opened $name. Read the screen to see it.")
                }
            }
            "web_search" -> { launch(Intent(Intent.ACTION_WEB_SEARCH).putExtra("query", str("query") ?: "")); ok("Searching.") }
            "flashlight" -> {
                val on = c.args["on"]?.jsonPrimitive?.booleanOrNull ?: true
                val cm = app.getSystemService(CameraManager::class.java)
                val id = cm.cameraIdList.firstOrNull { cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
                    ?: return no("This phone has no torch.")
                cm.setTorchMode(id, on); ok(if (on) "The torch is on." else "The torch is off.")
            }
            "do_not_disturb" -> {
                val nm = app.getSystemService(NotificationManager::class.java)
                if (!nm.isNotificationPolicyAccessGranted) return no("Mochi needs \"Do Not Disturb access\" first: Phone tab → Permissions → Do Not Disturb.")
                val on = c.args["on"]?.jsonPrimitive?.booleanOrNull ?: true
                nm.setInterruptionFilter(if (on) NotificationManager.INTERRUPTION_FILTER_PRIORITY else NotificationManager.INTERRUPTION_FILTER_ALL)
                val minutes = int("minutes")
                if (on && minutes != null && minutes > 0) {
                    scheduleBroadcast(DND_OFF_REQUEST, Intent(app, DndOffReceiver::class.java), minutes * 60_000L)
                    ok("Do Not Disturb is on for $minutes minutes.")
                } else ok(if (on) "Do Not Disturb is on." else "Do Not Disturb is off.")
            }
            "open_panel" -> {
                val action = when (str("which")) {
                    "wifi" -> Settings.Panel.ACTION_WIFI
                    "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS
                    "airplane" -> Settings.ACTION_AIRPLANE_MODE_SETTINGS
                    "volume" -> Settings.Panel.ACTION_VOLUME
                    else -> return no("Which panel: wifi, bluetooth, airplane or volume?")
                }
                launch(Intent(action)); ok("Opened the ${str("which")} panel; the person flips it there.")
            }
            "set_brightness" -> {
                if (!Settings.System.canWrite(app)) return no("Mochi needs \"Modify system settings\" first: Phone tab → Permissions → Brightness.")
                val pct = (int("percent") ?: 50).coerceIn(0, 100)
                Settings.System.putInt(app.contentResolver, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
                Settings.System.putInt(app.contentResolver, Settings.System.SCREEN_BRIGHTNESS, (pct * 255 / 100).coerceIn(1, 255))
                ok("Brightness set to $pct%.")
            }
            "set_volume" -> {
                val am = app.getSystemService(AudioManager::class.java)
                val stream = when (str("stream")) { "ring" -> AudioManager.STREAM_RING; "alarm" -> AudioManager.STREAM_ALARM; else -> AudioManager.STREAM_MUSIC }
                val pct = (int("percent") ?: 50).coerceIn(0, 100)
                am.setStreamVolume(stream, am.getStreamMaxVolume(stream) * pct / 100, 0)
                ok("${str("stream") ?: "media"} volume set to $pct%.")
            }
            "ringer_mode" -> {
                val am = app.getSystemService(AudioManager::class.java)
                val nm = app.getSystemService(NotificationManager::class.java)
                if (!nm.isNotificationPolicyAccessGranted && str("mode") != "normal") return no("Silencing the ringer needs \"Do Not Disturb access\": Phone tab → Permissions → Do Not Disturb.")
                am.ringerMode = when (str("mode")) { "vibrate" -> AudioManager.RINGER_MODE_VIBRATE; "silent" -> AudioManager.RINGER_MODE_SILENT; else -> AudioManager.RINGER_MODE_NORMAL }
                ok("Ringer set to ${str("mode") ?: "normal"}.")
            }
            "set_alarm" -> {
                val h = int("hour") ?: return no("What hour?"); val m = int("minute") ?: 0
                launch(Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, h).putExtra(AlarmClock.EXTRA_MINUTES, m).putExtra(AlarmClock.EXTRA_MESSAGE, str("label") ?: "Mochi").putExtra(AlarmClock.EXTRA_SKIP_UI, true))
                ok("Alarm set for %d:%02d.".format(h, m))
            }
            "set_timer" -> {
                val s = int("seconds") ?: return no("How long?")
                launch(Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, s).putExtra(AlarmClock.EXTRA_MESSAGE, str("label") ?: "Mochi").putExtra(AlarmClock.EXTRA_SKIP_UI, true))
                ok("Timer started for $s seconds.")
            }
            "add_calendar_event" -> {
                val title = str("title") ?: return no("What is the event called?")
                val start = runCatching { LocalDateTime.parse(str("startIso")).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }.getOrNull() ?: return no("I need the start time as a date and time.")
                val end = str("endIso")?.let { runCatching { LocalDateTime.parse(it).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }.getOrNull() } ?: (start + 3_600_000L)
                launch(Intent(Intent.ACTION_INSERT).setData(CalendarContract.Events.CONTENT_URI).putExtra(CalendarContract.Events.TITLE, title).putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start).putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end))
                ok("Opened the calendar with \"$title\" filled in; the person saves it.")
            }
            "remind_me" -> {
                val text = str("text") ?: return no("Remind about what?"); val minutes = (int("minutes") ?: 10).coerceAtLeast(1)
                scheduleBroadcast(REMIND_REQUEST_BASE + (System.currentTimeMillis() % 1000).toInt(), Intent(app, RemindReceiver::class.java).putExtra(RemindReceiver.EXTRA_TEXT, text), minutes * 60_000L)
                ok("I'll remind you in $minutes minutes: $text")
            }
            "call_contact" -> {
                val name = str("name") ?: return no("Who should I call?")
                val number = contactNumber(name) ?: return no("I couldn't find a number for \"$name\"." + if (!hasContacts()) " Mochi needs the Contacts permission: Phone tab → Permissions → Contacts." else "")
                launch(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$number"))); ok("The dialler is open with $name's number; the person taps to call.")
            }
            "send_message" -> {
                val name = str("name") ?: return no("Who is the message for?"); val text = str("text") ?: ""
                val number = contactNumber(name) ?: return no("I couldn't find a number for \"$name\"." + if (!hasContacts()) " Mochi needs the Contacts permission: Phone tab → Permissions → Contacts." else "")
                launch(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$number")).putExtra("sms_body", text)); ok("The message is ready for $name; the person taps Send.")
            }
            "list_notifications" -> {
                val notes = notesOrNull() ?: return no(NO_ACCESS)
                NoteStore.listed = Triage.sorted(notes); ok(Triage.forModel(notes))
            }
            "open_notification", "dismiss_notification" -> {
                val l = NoteStore.listener ?: return no(NO_ACCESS)
                if (NoteStore.listed.isEmpty()) NoteStore.listed = Triage.sorted(notesOrNull().orEmpty())
                val listed = NoteStore.listed
                val n = int("number") ?: return no("Which number? Use list_notifications first.")
                val note = listed.getOrNull(n - 1) ?: return no("There is no notification #$n; there are ${listed.size}.")
                if (NoteStore.notes.value.none { it.key == note.key }) return no("Notification #$n has already gone.")
                if (c.name == "dismiss_notification") { l.dismiss(note.key); ok("Cleared the ${note.app} notification.") }
                else if (l.open(note.key)) ok("Opened the ${note.app} notification.") else no("That notification has nothing to open.")
            }
            "phone_status" -> ok(status())
            "wait" -> { Thread.sleep(((c.args["seconds"]?.jsonPrimitive?.doubleOrNull ?: 2.0).coerceIn(0.5, 10.0) * 1000).toLong()); ok("Waited.") }
            else -> no("Mochi doesn't know the job ${c.name}.")
        }
    }

    private fun notesOrNull(): List<Note>? =
        if (NoteStore.listener == null) null else Triage.relevant(NoteStore.notes.value, app.packageName)

    private fun launch(i: Intent) { app.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }

    private fun launcherApps(): Map<String, String> {
        val pm = app.packageManager
        return pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL)
            .associate { it.loadLabel(pm).toString() to it.activityInfo.packageName }
    }

    /** Exact, then starts-with, then contains (Ghost's PhoneAgent.findApp). */
    private fun findApp(name: String): String? {
        val apps = launcherApps(); val q = name.trim().lowercase()
        return apps.entries.firstOrNull { it.key.lowercase() == q }?.value
            ?: apps.entries.firstOrNull { it.key.lowercase().startsWith(q) }?.value
            ?: apps.entries.firstOrNull { it.key.lowercase().contains(q) }?.value
            ?: apps.values.firstOrNull { it.lowercase().contains(q.replace(" ", "")) }
    }

    private fun hasContacts() = app.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    private fun contactNumber(name: String): String? {
        if (!hasContacts()) return null
        val uri = Uri.withAppendedPath(ContactsContract.CommonDataKinds.Phone.CONTENT_FILTER_URI, Uri.encode(name))
        app.contentResolver.query(uri, arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER), null, null, null)?.use { c -> if (c.moveToFirst()) return c.getString(0) }
        return null
    }

    private fun status(): String {
        val bm = app.getSystemService(BatteryManager::class.java)
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val charging = bm.isCharging
        val st = StatFs(Environment.getDataDirectory().path)
        val freeGb = st.availableBytes / 1e9
        val usage = app.getSystemService(UsageStatsManager::class.java)
        val start = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val stats = runCatching { usage.queryAndAggregateUsageStats(start, System.currentTimeMillis()) }.getOrNull()
        val screenMin = stats?.values?.sumOf { it.totalTimeInForeground }?.div(60_000)
        val screen = if (stats.isNullOrEmpty()) "screen time unknown (Mochi needs Usage access: Phone tab → Permissions → Screen time)" else "about $screenMin minutes of screen time today"
        return "Battery $pct%${if (charging) ", charging" else ""}; %.1f GB free; %s.".format(freeGb, screen)
    }

    private fun scheduleBroadcast(request: Int, intent: Intent, inMs: Long) {
        val pi = PendingIntent.getBroadcast(app, request, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        app.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + inMs, pi)
    }

    /** Turns Do Not Disturb back off after a timed request. */
    class DndOffReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val nm = context.getSystemService(NotificationManager::class.java)
            if (nm.isNotificationPolicyAccessGranted) nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_ALL)
        }
    }

    /** Mochi's reminder: a notification in its voice. */
    class RemindReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Mochi reminders", NotificationManager.IMPORTANCE_HIGH))
            val n = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_mochi_notif)
                .setContentTitle("Mochi reminds you")
                .setContentText(intent.getStringExtra(EXTRA_TEXT) ?: "You asked me to remind you.")
                .setAutoCancel(true)
                .build()
            runCatching { nm.notify(EXTRA_TEXT.hashCode() + (System.currentTimeMillis() % 10_000).toInt(), n) }
        }
        companion object { const val EXTRA_TEXT = "text"; const val CHANNEL = "mochi_reminders" }
    }

    private companion object {
        const val NO_ACCESS = "Mochi can't see notifications yet. Turn on Notification access: Phone tab → Permissions → Notifications."
        const val DND_OFF_REQUEST = 60
        const val REMIND_REQUEST_BASE = 1000
    }
}
