package com.ghostprime.connector

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper

/**
 * Whether the phone is locked. Android lays the windows of an Accessibility service over the lock screen and never hides them (looked up in 11 to
 * 16: they are on layer 31, the lock screen is on 19 or 17, and it only hides what lies below it). So what floats has to go by itself, and what
 * does something for you has to ask here first: whoever holds a locked phone may be anybody. "Hey Ghost" has a screen of its own for them,
 * [WakeActivity].
 */
@SuppressLint("StaticFieldLeak") // holds the application context
internal object Lock : BroadcastReceiver() {
    private val all = ArrayList<() -> Unit>()
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var app: Context
    private var shut = false
    private var dreams = false

    private fun guard(c: Context) = c.getSystemService(KeyguardManager::class.java)

    /** Its lock screen is up, or lies behind something else. One that only wants a swipe counts too, until it is away. */
    fun on(c: Context) = guard(c).isKeyguardLocked

    /** Nothing may float now. With a PIN that begins when the screen goes dark or a screen saver comes: the phone locks itself some seconds
     *  after that, and Android doesn't tell. */
    fun hides(c: Context) = on(c) || (dreams || !Screen.on(c)) && guard(c).isDeviceSecure

    /** Calls [f] whenever that may have changed, until [forget]. Main thread only. */
    fun watch(c: Context, f: () -> Unit) {
        if (f in all) return
        app = c.applicationContext
        if (all.isEmpty()) app.registerReceiver(this, IntentFilter(Intent.ACTION_USER_PRESENT).apply {
            for (a in listOf(Intent.ACTION_SCREEN_OFF, Intent.ACTION_SCREEN_ON, Intent.ACTION_DREAMING_STARTED, Intent.ACTION_DREAMING_STOPPED)) addAction(a)
        })
        all += f
    }

    fun forget(f: () -> Unit) {
        if (!all.remove(f) || all.isNotEmpty()) return
        app.unregisterReceiver(this)
        ui.removeCallbacksAndMessages(null)
        dreams = false
    }

    private fun tell() { shut = hides(app); for (f in all.toList()) f() }

    override fun onReceive(c: Context, i: Intent) {
        dreams = i.action == Intent.ACTION_DREAMING_STARTED
        ui.removeCallbacksAndMessages(null)
        tell()
        for (ms in listOf(500L, 2000L)) ui.postDelayed(::tell, ms) // the lock itself can be a little later than the word of it
    }

    /** Another window came up: "Lock down" in the power menu locks a phone without any of those. */
    fun look() { if (all.isNotEmpty() && hides(app) != shut) tell() }
}
