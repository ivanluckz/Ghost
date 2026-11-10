package dev.blaise.leonis.mochi

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import dev.blaise.leonis.AppVisibility
import dev.blaise.mochi.IconPlan
import dev.blaise.mochi.MochiLook
import dev.blaise.mochi.Season
import dev.blaise.mochi.TimeBand

/** Which icons the launcher may switch between; the spec's fallback ladder for launchers that drop the shortcut. */
enum class IconMode { DAY_NIGHT, SEASON_ONLY, FIXED }

/**
 * Switches the launcher icon by enabling one activity-alias and disabling the others. Never while
 * the app is in the foreground (that closes the app), and only as far as the IconMode allows.
 */
object IconSwitcher {
    private const val TAG = "Mochi"
    private val ALL = Season.values().flatMap { s -> listOf(TimeBand.DAY, TimeBand.NIGHT).map { b -> IconPlan.alias(s, b) } }

    fun apply(context: Context, look: MochiLook) {
        val prefs = MochiPrefs(context)
        val wanted = when (prefs.iconMode) {
            IconMode.FIXED -> IconPlan.alias(Season.AUTUMN, TimeBand.NIGHT)
            IconMode.SEASON_ONLY -> IconPlan.alias(look.season, TimeBand.NIGHT)
            IconMode.DAY_NIGHT -> IconPlan.alias(look.season, look.band)
        }
        val pm = context.packageManager
        val current = ALL.firstOrNull { pm.getComponentEnabledSetting(component(context, it)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED }
            ?: IconPlan.alias(Season.AUTUMN, TimeBand.NIGHT) // the manifest default is the only one enabled="true"
        if (!IconPlan.shouldSwitch(current, wanted, AppVisibility.inFront)) return
        // One batch, the new alias first, so the launcher never sees a moment with no entry at all.
        val settings = listOf(PackageManager.ComponentEnabledSetting(component(context, wanted), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)) +
            ALL.filter { it != wanted }.map { PackageManager.ComponentEnabledSetting(component(context, it), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP) }
        pm.setComponentEnabledSettings(settings)
        Log.i(TAG, "mochi: launcher icon → $wanted")
    }

    private fun component(context: Context, alias: String) = ComponentName(context, context.packageName + alias)
}
