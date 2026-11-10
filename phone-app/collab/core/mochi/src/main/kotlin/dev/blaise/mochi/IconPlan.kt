package dev.blaise.mochi

/** Which launcher icon (activity-alias) a look wants, and whether switching is safe right now. */
object IconPlan {
    /** Only day and night icons exist: dawn shows the day icon, dusk the night one. */
    fun bandForIcon(band: TimeBand): TimeBand = when (band) {
        TimeBand.DAWN, TimeBand.DAY -> TimeBand.DAY
        TimeBand.DUSK, TimeBand.NIGHT -> TimeBand.NIGHT
    }

    /** ".icon.AutumnNight" style alias names, matching the manifest. */
    fun alias(season: Season, band: TimeBand): String = ".icon." + pascal(season.name) + pascal(bandForIcon(band).name)

    /**
     * Switching an alias while the app is in front closes the app (review focus 5), so only
     * switch when the names differ and the app is in the background.
     */
    fun shouldSwitch(current: String, wanted: String, appInForeground: Boolean): Boolean = current != wanted && !appInForeground

    private fun pascal(s: String) = s.lowercase().replaceFirstChar { it.uppercase() }
}
