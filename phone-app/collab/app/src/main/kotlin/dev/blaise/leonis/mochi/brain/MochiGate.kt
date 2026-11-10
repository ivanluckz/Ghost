package dev.blaise.leonis.mochi.brain

import android.content.Context
import dev.blaise.leonis.control.PhoneControl

/**
 * Mochi's own switch for seeing and touching the screen (design §1): independent of the PC's
 * Phone-control toggle. Open only when the user turned it on AND the accessibility service is connected.
 */
class MochiGate(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("mochi", Context.MODE_PRIVATE)

    var enabled: Boolean
        get() = sp.getBoolean("mochi_screen", false)
        set(v) = sp.edit().putBoolean("mochi_screen", v).apply()

    val serviceOn: Boolean get() = PhoneControl.service != null

    val open: Boolean get() = enabled && serviceOn

    /** Why a screen job cannot run right now, in Mochi's words, or null when it can. */
    fun refusal(): String? = when {
        !enabled -> "Mochi's screen switch is off. Turn on \"Let Mochi see and touch the screen\" in the Phone tab."
        !serviceOn -> "The Spectre accessibility service is off. Turn it on in Settings → Accessibility, then try again."
        else -> null
    }
}
