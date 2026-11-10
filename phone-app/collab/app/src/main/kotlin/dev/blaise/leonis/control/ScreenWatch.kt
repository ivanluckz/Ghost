package dev.blaise.leonis.control

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * What is in front of the user, as the accessibility service sees it. Mochi parks over fullscreen
 * apps and the user's quiet apps. Reading the foreground package for this is the one accessibility
 * use that needs no toggle (design §1, "Parks"); everything else goes through a gate.
 */
object ScreenWatch {
    data class Front(val pkg: String?, val fullscreen: Boolean)

    private val _front = MutableStateFlow(Front(null, false))
    val front: StateFlow<Front> = _front

    fun update(pkg: String?, fullscreen: Boolean) {
        val next = Front(pkg, fullscreen)
        if (next != _front.value) _front.value = next
    }
}
