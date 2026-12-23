package com.ghostprime.connector

import android.app.Activity
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.TileService

/** Opens nothing: it only calls the floating ghost, then is gone. This is what the phone starts when
 *  Ghost-Prime is its digital assistant app (corner swipe, or holding the side or home button). */
class SummonActivity : Activity() {
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        if (!Lock.on(this)) return summon()
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = soon()
            override fun onDismissCancelled() = finish()
            override fun onDismissError() = soon() // also when it was unlocked meanwhile
        })
    }

    /** The lock may be a little later than the word of it. */
    private fun soon(left: Int = 20) { if (Lock.on(this) && left > 0) window.decorView.postDelayed({ soon(left - 1) }, 100) else summon() }

    private fun summon() {
        if (!GhostPet.summon()) startActivity(Intent(this, MainActivity::class.java)) // Accessibility is off: the app explains
        finish()
    }
}

/** "Ghost" in the quick settings panel. */
class SummonTile : TileService() {
    override fun onClick() {
        val i = Intent(this, SummonActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 5, i, PendingIntent.FLAG_IMMUTABLE))
        else @Suppress("DEPRECATION") startActivityAndCollapse(i)
    }
}
