package dev.blaise.leonis.ghost

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import dev.blaise.leonis.AppVisibility
import dev.blaise.ghost.IconPlan
import dev.blaise.ghost.GhostLook
import dev.blaise.ghost.Season
import dev.blaise.ghost.TimeBand

/** Which icons the launcher may switch between; the spec's fallback ladder for launchers that drop the shortcut. */
enum class IconMode { DAY_NIGHT, SEASON_ONLY, FIXED }

/**
 * Switches the launcher icon by enabling one activity-alias and disabling the others. Never while
 * the app is in the foreground (that closes the app), and only as far as the IconMode allows.
 */
object IconSwitcher {
    private const val TAG = "Ghost"
    private val ALL = Season.values().flatMap { s -> listOf(TimeBand.DAY, TimeBand.NIGHT).map { b -> IconPlan.alias(s, b) } }

    fun apply(context: Context, look: GhostLook) {
        val prefs = GhostPrefs(context)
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
        Log.i(TAG, "ghost: launcher icon → $wanted")
    }

    private fun component(context: Context, alias: String) = ComponentName(context, context.packageName + alias)
}
