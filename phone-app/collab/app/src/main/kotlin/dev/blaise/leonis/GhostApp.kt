package dev.blaise.leonis

import android.app.Activity
import android.app.Application
import android.os.Bundle
import dev.blaise.leonis.ghost.GhostService
import java.util.concurrent.atomic.AtomicInteger

/**
 * Counts started activities across the whole app (MainActivity, PairActivity, system screens the
 * app opens in its own task do not count, they are other packages). IconSwitcher must never switch
 * the launcher alias while any of our activities is started: disabling the task's root alias closes
 * the task. GhostService hides the buddy over our own screens for the same reason.
 */
object AppVisibility {
    private val started = AtomicInteger(0)
    val inFront: Boolean get() = started.get() > 0
    internal fun onStart() = started.incrementAndGet()
    internal fun onStop() = started.updateAndGet { (it - 1).coerceAtLeast(0) }
}

class GhostApp : Application() {
    override fun onCreate() {
        super.onCreate()
        LegacyPrefs.migrate(this)   // settings saved before the Mochi → Ghost rename, before anything reads them
        dev.blaise.leonis.ui.Observatory.prime(this)   // the chosen identity's colours before the first frame
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            // Every screen of ours (the tabs, the sheet, pairing) hides the buddy while it is in front.
            override fun onActivityStarted(activity: Activity) { AppVisibility.onStart(); GhostService.appInFront(true) }
            override fun onActivityStopped(activity: Activity) { AppVisibility.onStop(); GhostService.appInFront(AppVisibility.inFront) }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }
}

/**
 * Mochi and Spectre were renamed to Ghost (Nov 2026): the settings files "mochi" and "mochi_care"
 * became "ghost" and "ghost_care", and keys like "mochi_off" became "ghost_off". Copies an old file's
 * entries across once (keys renamed, the old MOCHI identity read as CLOUD), then empties it, so an
 * installed app keeps its settings. Never overwrites a value already saved under the new name.
 */
object LegacyPrefs {
    private val FILES = mapOf("mochi" to "ghost", "mochi_care" to "ghost_care")

    fun migrate(context: android.content.Context) {
        for ((oldName, newName) in FILES) {
            val old = context.getSharedPreferences(oldName, android.content.Context.MODE_PRIVATE)
            val entries = old.all
            if (entries.isEmpty()) continue
            val new = context.getSharedPreferences(newName, android.content.Context.MODE_PRIVATE)
            val e = new.edit()
            for ((k, v) in entries) {
                val key = k.replace("mochi", "ghost").replace("Mochi", "Ghost")
                if (new.contains(key)) continue
                when (v) {
                    is String -> e.putString(key, if (key == "identity" && v == "MOCHI") "CLOUD" else v)
                    is Boolean -> e.putBoolean(key, v)
                    is Int -> e.putInt(key, v)
                    is Long -> e.putLong(key, v)
                    is Float -> e.putFloat(key, v)
                    is Set<*> -> e.putStringSet(key, v.filterIsInstance<String>().toSet())
                }
            }
            if (e.commit()) old.edit().clear().apply()
        }
    }
}
