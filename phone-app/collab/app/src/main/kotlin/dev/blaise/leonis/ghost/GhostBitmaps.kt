package dev.blaise.leonis.ghost

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Path

/** Ghost as a bitmap, for the widget and anything else that cannot draw live. */
object GhostBitmaps {
    private const val SQUIRCLE_RADIUS = 112f / 512f

    fun render(frame: GhostFrame, px: Int): Bitmap {
        val bmp = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        if (frame.sky) {
            val r = px * SQUIRCLE_RADIUS
            canvas.clipPath(Path().apply { addRoundRect(0f, 0f, px.toFloat(), px.toFloat(), r, r, Path.Direction.CW) })
        }
        GhostBuddyPainter.draw(canvas, frame, px.toFloat())
        return bmp
    }
}
