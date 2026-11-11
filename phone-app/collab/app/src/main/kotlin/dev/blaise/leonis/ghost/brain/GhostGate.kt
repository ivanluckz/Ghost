package dev.blaise.leonis.ghost.brain

import android.content.Context
import dev.blaise.leonis.control.PhoneControl

/**
 * Ghost's own switch for seeing and touching the screen (design §1): independent of the PC's
 * Phone-control toggle. Open only when the user turned it on AND the accessibility service is connected.
 */
class GhostGate(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("ghost", Context.MODE_PRIVATE)

    var enabled: Boolean
        get() = sp.getBoolean("ghost_screen", false)
        set(v) = sp.edit().putBoolean("ghost_screen", v).apply()

    val serviceOn: Boolean get() = PhoneControl.service != null

    val open: Boolean get() = enabled && serviceOn

    /** Why a screen job cannot run right now, in Ghost's words, or null when it can. */
    fun refusal(): String? = when {
        !enabled -> "Ghost's screen switch is off. Turn on \"Let Ghost see and touch the screen\" in the Phone tab."
        !serviceOn -> "The Ghost accessibility service is off. Turn it on in Settings → Accessibility, then try again."
        else -> null
    }
}
