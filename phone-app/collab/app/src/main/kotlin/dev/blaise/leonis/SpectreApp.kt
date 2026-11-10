package dev.blaise.leonis

import android.app.Activity
import android.app.Application
import android.os.Bundle
import dev.blaise.leonis.mochi.MochiService
import java.util.concurrent.atomic.AtomicInteger

/**
 * Counts started activities across the whole app (MainActivity, PairActivity, system screens the
 * app opens in its own task do not count, they are other packages). IconSwitcher must never switch
 * the launcher alias while any of our activities is started: disabling the task's root alias closes
 * the task. MochiService hides the buddy over our own screens for the same reason.
 */
object AppVisibility {
    private val started = AtomicInteger(0)
    val inFront: Boolean get() = started.get() > 0
    internal fun onStart() = started.incrementAndGet()
    internal fun onStop() = started.updateAndGet { (it - 1).coerceAtLeast(0) }
}

class SpectreApp : Application() {
    override fun onCreate() {
        super.onCreate()
        dev.blaise.leonis.ui.Observatory.prime(this)   // the chosen identity's colours before the first frame
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            // Every screen of ours (the tabs, the sheet, pairing) hides the buddy while it is in front.
            override fun onActivityStarted(activity: Activity) { AppVisibility.onStart(); MochiService.appInFront(true) }
            override fun onActivityStopped(activity: Activity) { AppVisibility.onStop(); MochiService.appInFront(AppVisibility.inFront) }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }
}
