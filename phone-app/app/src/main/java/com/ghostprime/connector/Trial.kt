package com.ghostprime.connector

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock

/**
 * A way out of what kills the whole app. When a phone's graphics driver crashes over the glass, the process is gone at once, and so it is
 * when the library does that listens for "Hey Ghost". No catch ever sees that, and the next start would run into the same thing: the app
 * couldn't even be opened to switch it off.
 *
 * So the first time a process uses such a thing it writes that down before, and crosses it out if it is still alive [PROOF] later. What a
 * start finds there, the last one died of. When that has happened twice in a row, [fatal] says so.
 */
object Trial {
    const val GLASS = "glass"
    const val WAKE = "wake"
    /** A slow phone takes seconds to its first picture. */
    private const val PROOF = 8000L

    private val ui = Handler(Looper.getMainLooper())
    private val tried = HashSet<String>()
    /** How often in a row the app died of what. Null until this process has looked at what the last one left. */
    private var deaths: HashMap<String, Int>? = null
    /** When whatever starts with the app has had its time, if the last start died. */
    private var calm = 0L

    private fun notes(c: Context) = c.getSharedPreferences("ghost_trial", Context.MODE_PRIVATE)

    /** [what] is about to be used. Only the first time in a process counts. After a start that died, what goes [last] waits for the rest, or
     *  it would never come out which of them it was: not on the main thread. */
    fun begin(c: Context, what: String, last: Boolean = false) {
        if (last) while (SystemClock.uptimeMillis() < synchronized(this) { look(c); calm }) Thread.sleep(50)
        synchronized(this) {
            if (!tried.add(what)) return
            val app = c.applicationContext
            notes(app).edit().putString(what, "${look(app)[what] ?: 0}:${Process.myPid()}").commit() // apply() would come too late
            ui.postDelayed({ notes(app).edit().remove(what).apply() }, PROOF)
        }
    }

    /** True when the app died twice in a row of something that begins with [what]. It says so once: who asks leaves it alone from then on,
     *  until the user wants it back, and that starts a new count. */
    @Synchronized fun fatal(c: Context, what: String): Boolean {
        val of = look(c).filterKeys { it.startsWith(what) }
        if (of.values.none { it >= 2 }) return false
        val e = notes(c).edit()
        for (k in of.keys) { deaths!!.remove(k); e.remove(k) }
        e.apply()
        return true
    }

    private fun look(c: Context): HashMap<String, Int> = deaths ?: HashMap<String, Int>().also { found ->
        deaths = found
        val e = notes(c).edit()
        for ((what, note) in notes(c).all) {
            val (n, pid) = note.toString().split(':').map { it.toInt() }
            val died = pid != 0 && died(c, pid)
            if (died) calm = SystemClock.uptimeMillis() + PROOF + 2000
            if (n > 0 || died) found[what] = if (died) n + 1 else n
            if (what in found) e.putString(what, "${found[what]}:0") else e.remove(what)
        }
        e.apply()
    }

    /** Whether that process of ours broke down. Swiped away, out of memory, updated, stopped in Android's settings: that isn't meant. Where
     *  Android itself doesn't know, the whole phone may have gone down with it. */
    private fun died(c: Context, pid: Int): Boolean {
        val end = runCatching { c.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(c.packageName, pid, 1).firstOrNull() }.getOrNull() ?: return true
        return when (end.reason) {
            ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_ANR,
            ApplicationExitInfo.REASON_EXIT_SELF, ApplicationExitInfo.REASON_UNKNOWN -> true
            ApplicationExitInfo.REASON_SIGNALED -> end.status != Process.SIGNAL_KILL // that is how Android and battery savers end an app
            else -> false
        }
    }

    /** For tests: the next one to ask is a new process. */
    internal fun forget() { ui.removeCallbacksAndMessages(null); tried.clear(); deaths = null; calm = 0 }
}
