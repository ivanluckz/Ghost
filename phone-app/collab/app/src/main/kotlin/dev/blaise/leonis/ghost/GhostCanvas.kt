package dev.blaise.leonis.ghost

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas

/** Ghost in Compose: the painter's square, centred in whatever box the modifier gives it. */
@Composable
fun GhostCanvas(frame: GhostFrame, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val side = size.minDimension
        drawIntoCanvas { c ->
            val native = c.nativeCanvas
            native.save()
            native.translate((size.width - side) / 2f, (size.height - side) / 2f)
            GhostBuddyPainter.draw(native, frame, side)
            native.restore()
        }
    }
}

/** Fills the parent box (used by LiveGhost inside its own Box). */
fun Modifier.matchParentSizeCompat(): Modifier = this.fillMaxSize()
