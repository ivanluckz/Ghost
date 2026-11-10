package dev.blaise.mochi.ghost

/**
 * Ghost-Prime colours from the kit (`ghost-prime-kit.css`, `--gp-*`), as ARGB longs so they are pure
 * and testable; the app maps them to Compose/Android colours. Crimson on near-black at night, rose on
 * near-white by day.
 */
data class GpPalette(
    val bg0: Long, val bg1: Long, val bg2: Long, val bg3: Long,
    val text1: Long, val text2: Long, val text3: Long,
    val accent: Long, val accent2: Long, val accentInk: Long, val ember: Long, val onAccent: Long,
    val auBase: Long, val au1: Long, val au2: Long, val au3: Long, val au4: Long,
    val line1: Long, val line2: Long, val glass: Long,
) {
    companion object {
        val NIGHT = GpPalette(
            bg0 = 0xFF070708, bg1 = 0xFF0A0A0C, bg2 = 0xFF0D0D0F, bg3 = 0xFF16141A,
            text1 = 0xFFF6F0F1, text2 = 0xFFC4B8BB, text3 = 0xFF918689,
            accent = 0xFFE0102F, accent2 = 0xFFC0001A, accentInk = 0xFFFF4A63, ember = 0xFFFF4D2E, onAccent = 0xFFFFFFFF,
            auBase = 0xFF050505, au1 = 0xFFC0001A, au2 = 0xFFFF1A3C, au3 = 0xFFFF4D2E, au4 = 0xFF4A0012,
            line1 = 0x14FFE4E9, line2 = 0x24FFE4E9, glass = 0x70160A0D,
        )
        val DAY = GpPalette(
            bg0 = 0xFFF6F2F3, bg1 = 0xFFFAF8F8, bg2 = 0xFFFFFFFF, bg3 = 0xFFEBE4E6,
            text1 = 0xFF1B0B0F, text2 = 0xFF4D3C41, text3 = 0xFF716267,
            accent = 0xFF927379, accent2 = 0xFF5E464C, accentInk = 0xFF6F555B, ember = 0xFFA4877D, onAccent = 0xFFFFF8F6,
            auBase = 0xFFF4EFF0, au1 = 0xFFFFB3BF, au2 = 0xFFFF8A9C, au3 = 0xFFFFC4AB, au4 = 0xFFEAD6DC,
            line1 = 0x14 shl 24 or 0x3C000E, line2 = 0x21 shl 24 or 0x3C000E, glass = 0x75FFFFFF,
        )
    }
}
