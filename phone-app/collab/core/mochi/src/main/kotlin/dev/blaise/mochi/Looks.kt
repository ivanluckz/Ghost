package dev.blaise.mochi

enum class Friend { SUN, STAR, MOON }

enum class Extra { NONE, PETALS, SNOW }

/** Everything the painter needs for one season × time-of-day: colours as 0xRRGGBB, plus the shape tweaks. */
data class MochiLook(
    val season: Season,
    val band: TimeBand,
    val skyTop: Int,
    val skyBottom: Int,
    val glow: Int,
    val bodyTop: Int,
    val bodyBottom: Int,
    val friend: Friend,
    val extra: Extra,
    /** 0..1: how flat the cloud's base sits (summer clouds are flatter). */
    val baseFlatness: Float,
    /** Radius multiplier for the puffs (winter is rounder). */
    val roundness: Float,
)

/** The spec's table (design §2): day and night per season; dawn and dusk are the halfway blend with the amber glow. */
object Looks {
    private const val GLOW = 0xFF9A2E
    private const val SUMMER_DAY_GLOW = 0xFFD36B

    private data class Row(val dayTop: Int, val dayBottom: Int, val nightTop: Int, val nightBottom: Int, val bodyTop: Int, val bodyBottom: Int, val extra: Extra, val flat: Float, val round: Float)

    private val rows = mapOf(
        Season.SPRING to Row(0x7FB7E8, 0xF2C7D9, 0x2B2347, 0x5A3A62, 0xFFF8EC, 0xFFD08A, Extra.PETALS, 0.15f, 1.0f),
        Season.SUMMER to Row(0x4FA3E8, 0xBFE3FF, 0x0F1E4D, 0x1E2F6B, 0xFFFFFF, 0xFFF2D6, Extra.NONE, 0.35f, 1.0f),
        Season.AUTUMN to Row(0xE8A868, 0xFFD9A6, 0x2E2E5C, 0x120F1E, 0xFFF6E4, 0xEE8A30, Extra.NONE, 0.15f, 1.0f),
        Season.WINTER to Row(0x9FB3D9, 0xE6EEF8, 0x241C4A, 0x3A2E6A, 0xFFFFFF, 0xFFE3A6, Extra.SNOW, 0.15f, 1.15f),
    )

    fun of(season: Season, band: TimeBand): MochiLook {
        val r = rows.getValue(season)
        val day = MochiLook(season, TimeBand.DAY, r.dayTop, r.dayBottom, if (season == Season.SUMMER) SUMMER_DAY_GLOW else GLOW, r.bodyTop, r.bodyBottom, Friend.SUN, r.extra, r.flat, r.round)
        val night = day.copy(band = TimeBand.NIGHT, skyTop = r.nightTop, skyBottom = r.nightBottom, glow = GLOW, friend = Friend.STAR)
        return when (band) {
            TimeBand.DAY -> day
            TimeBand.NIGHT -> night
            TimeBand.DAWN -> blend(night, day, 0.5f).copy(band = TimeBand.DAWN, glow = GLOW, friend = Friend.SUN)
            TimeBand.DUSK -> blend(day, night, 0.5f).copy(band = TimeBand.DUSK, glow = GLOW, friend = if (season == Season.WINTER) Friend.MOON else Friend.STAR)
        }
    }

    /** Lerps the five colours and the two floats from a to b; keeps a's season, band, friend and extra. */
    fun blend(a: MochiLook, b: MochiLook, t: Float): MochiLook = a.copy(
        skyTop = lerpColor(a.skyTop, b.skyTop, t), skyBottom = lerpColor(a.skyBottom, b.skyBottom, t), glow = lerpColor(a.glow, b.glow, t),
        bodyTop = lerpColor(a.bodyTop, b.bodyTop, t), bodyBottom = lerpColor(a.bodyBottom, b.bodyBottom, t),
        baseFlatness = a.baseFlatness + (b.baseFlatness - a.baseFlatness) * t, roundness = a.roundness + (b.roundness - a.roundness) * t,
    )

    private fun lerpColor(a: Int, b: Int, t: Float): Int {
        fun ch(shift: Int): Int { val x = (a shr shift) and 0xFF; val y = (b shr shift) and 0xFF; return (x + ((y - x) * t).toInt()).coerceIn(0, 255) }
        return (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }
}
