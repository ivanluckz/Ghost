package dev.blaise.leonis.mochi

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After a reboot, Mochi comes back on its own if the user wants it. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (MochiService.wanted(context)) MochiService.start(context)
        SkyAlarm.schedule(context)
    }
}
