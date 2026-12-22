package com.ghostprime.connector

import android.app.Activity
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
